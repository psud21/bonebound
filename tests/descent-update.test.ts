import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { D } from '../src/engine/bignum';
import { createInitialState } from '../src/engine/state';
import { simulateOffline } from '../src/engine/offline';
import { BACKUP_KEY, SAVE_KEY, SaveStore, decodeSave, encodeSave } from '../src/engine/save';
import { GameRuntime } from '../src/game';
import { dealDamage, enterFloor, enemyMaxHp } from '../src/systems/descent';
import { armyDps } from '../src/systems/army';
import { siphon } from '../src/systems/siphon';
import { updateEvents, interceptCourier } from '../src/systems/events';
import { rebirth } from '../src/systems/prestige';
import { bonesMultiplier } from '../src/systems/modifiers';
import { buildView } from '../src/ui/viewModel';
import { LAYERS } from '../src/content/layers';
import { foeArt, guardianArt } from '../src/ui/art';

const fresh = () => createInitialState(0, 1);

describe('Opening and progression', () => {
  it('raises the first victim once and displays fractional Bones', () => {
    const s = fresh();
    for (let i = 0; i < 12; i++) siphon(s);
    expect(armyDps(s).eq(0)).toBe(true);
    siphon(s);
    expect(buildView(s).bones).toBe('0.67');
    expect(s.army.minions.skeletonWarrior!.owned).toBe(1);
    expect(siphon(s).damage.eq(5)).toBe(true);
    for (let i = 0; i < 25; i++) siphon(s);
    expect(s.army.minions.skeletonWarrior!.owned).toBe(1);
    expect(s.upgrades.purchased).toEqual(['bonyKnuckles']);
  });

  it('includes milestone gains and keeps the preview side-effect free', () => {
    const s = fresh();
    s.army.minions.skeletonWarrior!.owned = 9;
    const before = encodeSave(s);
    const view = buildView(s);
    expect(view.minions[0]!.dpsGain).toBe('11');
    expect(view.minions[0]!.eta).toMatch(/^~/);
    expect(encodeSave(s)).toBe(before);
  });

  it('applies the selected formation and preserves it on reload', () => {
    const s = fresh();
    s.army.minions.skeletonWarrior!.owned = 1;
    s.formation = 'siege';
    expect(armyDps(s).toNumber()).toBeCloseTo(0.8);
    expect(armyDps(s, true).toNumber()).toBeCloseTo(1.25);
    s.formation = 'harvest';
    expect(bonesMultiplier(s)).toBeCloseTo(1.35);
    expect(armyDps(s).toNumber()).toBeCloseTo(0.85);
    expect(decodeSave(encodeSave(s)).formation).toBe('harvest');
  });

  it('awards trophies once and preserves the last five runs', () => {
    const s = fresh();
    for (let i = 0; i < 6; i++) {
      enterFloor(s, 10);
      dealDamage(s, enemyMaxHp(10));
      enterFloor(s, 100 + i);
      s.meta.playTimeSeconds += 120;
      expect(rebirth(s, 0)).toBeGreaterThan(0);
    }
    const restored = decodeSave(encodeSave(s));
    expect(restored.trophies).toEqual([10]);
    expect(restored.runs).toHaveLength(5);
    expect(restored.runs[0]).toMatchObject({ floor: 105, seconds: 120, kind: 'Rebirth' });
  });

  it('imports v6 progress without awarding the unbeaten guardian', () => {
    const s = fresh();
    s.version = 6;
    enterFloor(s, 100);
    const migrated = decodeSave(encodeSave(s));
    expect(migrated.trophies).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90]);
    expect(migrated.runs).toEqual([]);
  });

  it('allows a single courier reward and no offline spawns', () => {
    const s = fresh();
    s.unlocks.souls = true;
    s.events.courierCooldown = 1;
    updateEvents(s, 5, true);
    expect(s.events.courierTime).toBe(0);
    updateEvents(s, 2, false);
    expect(interceptCourier(s)).toBeTruthy();
    expect(interceptCourier(s)).toBeNull();
    expect(s.loot.dust).toBe(1);
    expect(s.resources.bones.gte(30)).toBe(true);
  });

  it('maps every named guardian and regular enemy to its own sprite', () => {
    const sprites = LAYERS.flatMap((layer) => [
      ...layer.enemies.map((foe) => foeArt(layer.fromFloor, foe.name, false)),
      ...Object.keys(layer.bosses).map((floor) => guardianArt(Number(floor))),
    ]);
    expect(new Set(sprites.map((s) => s.sheet + ':' + s.index)).size).toBe(sprites.length);
    for (const { sheet, index } of sprites) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(16);
      expect(existsSync('public/art/' + sheet + '.webp')).toBe(true);
    }
  });
});

describe('Offline and storage regressions', () => {
  it('applies the offline floor cap to auto-cast Bone Spear', () => {
    const s = fresh();
    enterFloor(s, 39);
    s.descent.killsOnFloor = 4;
    s.unlocks.essence = true;
    s.magic.essence = 100;
    s.prestige.pact = ['autoCast'];
    s.magic.autoCast = true;
    s.army.minions.boneMage!.owned = 5;
    const result = simulateOffline(s, 1);
    expect(s.stats.spellsCast).toBeGreaterThan(0);
    expect(result.kills).toBeGreaterThan(0);
    expect(s.descent.maxFloor).toBe(39);
  });

  it('preserves a restored backup and the last save time when writing fails', () => {
    const good = encodeSave(fresh());
    const files = new Map([
      [SAVE_KEY, 'broken'],
      [BACKUP_KEY, good],
    ]);
    const store = new SaveStore({
      getItem: (key) => files.get(key) ?? null,
      setItem: (key, data) => {
        if (key === SAVE_KEY) throw new Error('Quota exceeded');
        files.set(key, data);
      },
      removeItem: (key) => files.delete(key),
    });
    const s = store.load().state;
    expect(store.save(s, 300)).toBe(false);
    expect(s.meta.lastSavedAt).toBe(0);
    expect(store.load().source).toBe('backup');
    expect(files.get(BACKUP_KEY)).toBe(good);
  });

  it('keeps the current run if an import cannot be persisted', () => {
    const runtime = new GameRuntime({
      getItem: () => null,
      setItem: () => {
        throw new Error('Blocked');
      },
      removeItem: () => {},
    });
    runtime.state.resources.bones = D(101);
    expect(runtime.importSave(encodeSave(fresh()))).toContain('Could not save');
    expect(runtime.state.resources.bones.eq(101)).toBe(true);
  });
});
