import { Decimal } from '../engine/bignum';
import type { GameState } from '../engine/state';
import { BALANCE } from '../content/balance';
import { armyDps } from './army';
import { dealDamage, onBossFloor, type DamageResult } from './descent';
import { addLog } from './log';
import { chance } from '../engine/rng';
import { hasLegendary } from './gear';
import { damageRift } from './rifts';
import { allDamageMultiplier, clickDpsPercent, clickFlatBonus, clickMultiplier } from './modifiers';

export function clickDamage(state: GameState): Decimal {
  const flat = (BALANCE.BASE_CLICK_DAMAGE + clickFlatBonus(state)) * allDamageMultiplier(state);
  const percent = clickDpsPercent(state);
  const fromDps = percent > 0 ? armyDps(state, onBossFloor(state)).mul(percent / 100) : new Decimal(0);
  return fromDps.add(flat).mul(clickMultiplier(state));
}

export interface SiphonResult extends DamageResult {
  damage: Decimal;
  crit: boolean;
}

/** The player clicks the current enemy. */
export function siphon(state: GameState): SiphonResult {
  state.stats.totalClicks += 1;
  let damage = clickDamage(state);
  let crit = false;
  for (const e of hasLegendary(state, 'clickCrit')) {
    if (chance(state.rng, e.chance)) {
      damage = damage.mul(e.mult);
      crit = true;
    }
  }
  if (state.rift.active) {
    damageRift(state, damage);
    return { kills: 0, bones: new Decimal(0), floorsCleared: 0, bossesDefeated: 0, damage, crit };
  }
  const first = state.stats.totalKills === 0;
  const result = dealDamage(state, damage);
  const skeleton = state.army.minions.skeletonWarrior!;
  if (first && result.kills && !skeleton.owned && !state.prestige.rebirths && !state.lich.ascensions) {
    skeleton.owned = 1;
    if (!state.upgrades.purchased.includes('bonyKnuckles')) state.upgrades.purchased.push('bonyKnuckles');
    addLog(state, 'story', 'Your first victim rises as a Skeleton Warrior. It fights while you sleep. Bony Knuckles grants +4 Siphon damage.');
  }
  return { ...result, damage, crit };
}
