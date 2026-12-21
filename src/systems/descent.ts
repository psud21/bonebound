import { D, Decimal } from '../engine/bignum';
import type { GameState } from '../engine/state';
import { BALANCE } from '../content/balance';
import { enemyName, isBossFloor, layerForFloor } from '../content/layers';
import { rollGemDrop } from './gems';
import { gainDarkXp } from './lichdom';
import { maybeGrantKey } from './rifts';
import { addLog } from './log';
import { bossTimerSeconds, guardianShred } from './modifiers';
import { gainCorpses } from './elites';
import { gainLore, guardianLore, rollTomes } from './library';
import { regenRate } from './hazards';
import { chance } from '../engine/rng';
import { hasLegendary } from './gear';
import { rollDrops } from './loot';
import { gainBones } from './resources';

/** HP of a normal enemy on this floor. Growth slows below the Ossuary Crypts. */
export function floorBaseHp(floor: number): Decimal {
  const shallow = Math.min(floor, BALANCE.DEEP_FROM_FLOOR);
  const deep = Math.max(0, floor - BALANCE.DEEP_FROM_FLOOR);
  return D(BALANCE.FLOOR_HP_BASE)
    .mul(Decimal.pow(BALANCE.FLOOR_HP_GROWTH, shallow))
    .mul(Decimal.pow(BALANCE.DEEP_HP_GROWTH, deep));
}

/** HP of the enemy (or boss) on this floor. */
export function enemyMaxHp(floor: number): Decimal {
  const hp = floorBaseHp(floor);
  return isBossFloor(floor) ? hp.mul(BALANCE.BOSS_HP_MULT) : hp;
}

export function killsForFloor(floor: number): number {
  if (isBossFloor(floor)) return 1;
  const mod = layerForFloor(floor).modifier;
  return mod.kind === 'swarm' ? mod.kills : BALANCE.KILLS_PER_FLOOR;
}

/** Base Bones per kill, before the global Bones multiplier. */
export function bonesPerKill(floor: number): Decimal {
  return enemyMaxHp(floor).mul(bonesPerHp(floor));
}

/** Bones earned per point of damage dealt on this floor. */
export function bonesPerHp(floor: number): number {
  const shallow = Math.min(floor, BALANCE.DEEP_FROM_FLOOR) - 1;
  const deep = Math.max(0, floor - BALANCE.DEEP_FROM_FLOOR);
  return BALANCE.BONES_PER_HP * BALANCE.BONES_PER_HP_DECAY ** shallow * BALANCE.DEEP_BONES_PER_HP_DECAY ** deep;
}

/** A boss floor the player hasn't beaten yet (the deepest floor reached is a boss). */
export function isUnbeatenBoss(state: GameState, floor: number): boolean {
  return isBossFloor(floor) && floor >= state.descent.maxFloor;
}

export function onBossFloor(state: GameState): boolean {
  return isBossFloor(state.descent.floor);
}

export function currentEnemyName(state: GameState): string {
  return enemyName(state.descent.floor, state.descent.killsOnFloor);
}

/** Moves to a floor with a fresh enemy. */
export function enterFloor(state: GameState, floor: number): void {
  const d = state.descent;
  d.floor = Math.max(1, floor);
  d.killsOnFloor = 0;
  d.enemyHp = enemyMaxHp(d.floor);
  if (d.floor > d.maxFloor) gainDarkXp(state, d.floor);
  d.maxFloor = Math.max(d.maxFloor, d.floor);
  state.prestige.bestFloor = Math.max(state.prestige.bestFloor, d.maxFloor);
  if (isBossFloor(d.floor)) {
    d.bossTimeLeft = bossTimerSeconds(state);
    // Banshees scream first.
    const shred = guardianShred(state);
    if (shred > 0) d.enemyHp = d.enemyHp.mul(1 - shred);
  }
}

/** Drowned Catacombs: a wounded enemy heals over time. */
export function updateRegen(state: GameState, dt: number): void {
  const rate = regenRate(state);
  if (rate <= 0) return;
  const d = state.descent;
  const max = enemyMaxHp(d.floor);
  if (d.enemyHp.gte(max)) return;
  const healed = d.enemyHp.add(max.mul(rate * dt));
  d.enemyHp = healed.gt(max) ? max : healed;
}

export interface DamageOptions {
  /**
   * Highest floor the army may advance to. Once there, it keeps farming that floor.
   * Offline progress uses this so it never pushes new floors.
   */
  floorCap?: number;
}

export interface DamageResult {
  kills: number;
  bones: Decimal;
  floorsCleared: number;
  bossesDefeated: number;
}

/**
 * Applies damage to the current enemy. Overkill carries over to the next enemies,
 * and full-HP enemies on the same floor are killed in one batch so big hits stay cheap.
 */
export function dealDamage(state: GameState, amount: Decimal, options: DamageOptions = {}): DamageResult {
  const result: DamageResult = { kills: 0, bones: new Decimal(0), floorsCleared: 0, bossesDefeated: 0 };
  const d = state.descent;
  let remaining = D(amount);

  // Each iteration finishes at most one floor, so this bound is generous.
  for (let guard = 0; guard < 100_000 && remaining.gt(0); guard++) {
    if (remaining.lt(d.enemyHp)) {
      d.enemyHp = d.enemyHp.sub(remaining);
      break;
    }

    remaining = remaining.sub(d.enemyHp);
    const floor = d.floor;
    const maxHp = enemyMaxHp(floor);
    const perFloor = killsForFloor(floor);
    const canAdvance = d.autoAdvance && (options.floorCap === undefined || floor < options.floorCap);
    const enemiesLeft = canAdvance ? perFloor - d.killsOnFloor - 1 : Number.POSITIVE_INFINITY;
    const extra = Math.max(0, Math.min(enemiesLeft, remaining.div(maxHp).floor().toNumber()));
    const kills = 1 + extra;
    remaining = remaining.sub(maxHp.mul(extra));

    const bones = gainBones(state, bonesPerKill(floor).mul(kills));
    result.bones = result.bones.add(bones);
    result.kills += kills;
    state.stats.totalKills += kills;

    rollDrops(state, floor, kills, isBossFloor(floor));
    gainCorpses(state, kills, isBossFloor(floor));

    if (isBossFloor(floor)) {
      state.stats.bossesDefeated += kills;
      result.bossesDefeated += kills;
      if (canAdvance) {
        if (!state.trophies.includes(floor)) state.trophies.push(floor);
        // A guardian's first fall this run leaves Lore behind.
        if (floor >= d.maxFloor) {
          gainLore(state, guardianLore(floor));
          maybeGrantKey(state, floor);
        }
        rollGemDrop(state, floor);
        addLog(state, 'boss', `${enemyName(floor, 0)} has fallen. Floor ${floor} is yours.`);
      }
    } else {
      rollTomes(state, floor, kills);
    }

    if (canAdvance) {
      d.killsOnFloor += kills;
      if (d.killsOnFloor >= perFloor) {
        enterFloor(state, floor + 1);
        result.floorsCleared += 1;
        // Striders of the Deep: sometimes the next floor falls too.
        if (options.floorCap === undefined) {
          for (const e of hasLegendary(state, 'floorSkip')) {
            if (chance(state.rng, e.chance)) result.floorsCleared += skipFloors(state, 1);
          }
        }
        continue;
      }
    } else {
      d.killsOnFloor = (d.killsOnFloor + kills) % perFloor;
    }
    d.enemyHp = maxHp;
  }

  return result;
}

/** Counts down the boss timer. Losing pushes the army back a floor and stops auto-advance. */
export function updateBossTimer(state: GameState, dt: number): void {
  if (!onBossFloor(state)) return;
  const d = state.descent;
  d.bossTimeLeft -= dt;
  if (d.bossTimeLeft > 0) return;
  const name = currentEnemyName(state);
  state.stats.bossesFailed += 1;
  d.autoAdvance = false;
  enterFloor(state, d.floor - 1);
  addLog(state, 'boss', `${name} drove your army back. Grow stronger, then challenge it again.`);
}

/** Resumes descending after a boss loss. */
export function challengeBoss(state: GameState): void {
  const d = state.descent;
  d.autoAdvance = true;
  if (d.floor < d.maxFloor) enterFloor(state, d.floor + 1);
}

/** Highest floor offline progress may farm: never an unbeaten boss. */
export function offlineFloorCap(state: GameState): number {
  const max = state.descent.maxFloor;
  return isBossFloor(max) ? max - 1 : max;
}

/**
 * Instantly clears up to `count` floors (Grave Rush), awarding their Bones.
 * Stops before an unbeaten boss. Returns floors skipped.
 */
export function skipFloors(state: GameState, count: number): number {
  let skipped = 0;
  for (let i = 0; i < count; i++) {
    const d = state.descent;
    if (isUnbeatenBoss(state, d.floor) || isUnbeatenBoss(state, d.floor + 1)) break;
    const remaining = killsForFloor(d.floor) - d.killsOnFloor;
    gainBones(state, bonesPerKill(d.floor).mul(remaining));
    state.stats.totalKills += remaining;
    enterFloor(state, d.floor + 1);
    skipped++;
  }
  return skipped;
}
