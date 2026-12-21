import { formatNumber } from '../engine/format';
import { Decimal } from '../engine/bignum';
import { nextFloat, weightedPick } from '../engine/rng';
import type { GameState } from '../engine/state';
import { BALANCE } from '../content/balance';
import {
  BONE_SHOWER_MINIMUM,
  BONE_SHOWER_SECONDS,
  BUFFS,
  GRAVE_RUSH_FLOORS,
  SOUL_REWARDS,
  type BuffId,
  type SoulReward,
} from '../content/events';
import { skipFloors } from './descent';
import { totalIncome } from './income';
import { addLog } from './log';
import { soulBoosted, soulFrequencyMultiplier } from './modifiers';
import { addBones } from './resources';

export function soulsUnlocked(state: GameState): boolean {
  return state.unlocks.souls === true;
}

function rollSoulDelay(state: GameState): number {
  const span = BALANCE.SOUL_MAX_DELAY - BALANCE.SOUL_MIN_DELAY;
  const delay = BALANCE.SOUL_MIN_DELAY + nextFloat(state.rng) * span;
  return delay / soulFrequencyMultiplier(state);
}

export function spawnSoul(state: GameState): void {
  state.events.soul = {
    timeLeft: BALANCE.SOUL_LIFETIME,
    // Keep away from the edges so it's always reachable.
    x: 8 + nextFloat(state.rng) * 84,
    y: 15 + nextFloat(state.rng) * 70,
  };
}

/** Ticks buffs down; spawns and expires Wandering Souls (only while playing, not offline). */
export function updateEvents(state: GameState, dt: number, offline: boolean): void {
  const ev = state.events;
  for (const id of Object.keys(ev.buffs) as BuffId[]) {
    const left = (ev.buffs[id] ?? 0) - dt;
    if (left > 0) ev.buffs[id] = left;
    else delete ev.buffs[id];
  }

  if (offline || !soulsUnlocked(state)) return;
  // The courier competes for attention only while the player is present.
  if (ev.courierTime > 0) {
    ev.courierTime = Math.max(0, ev.courierTime - dt);
  } else if (!state.rift.active && !ev.soul) {
    ev.courierCooldown -= dt;
    if (ev.courierCooldown <= 0) {
      ev.courierTime = 12;
      ev.courierCooldown = 180 + nextFloat(state.rng) * 180;
    }
  }

  if (ev.soul) {
    ev.soul.timeLeft -= dt;
    if (ev.soul.timeLeft <= 0) {
      ev.soul = null;
      ev.soulCooldown = rollSoulDelay(state);
    }
    return;
  }

  ev.soulCooldown -= dt;
  if (ev.soulCooldown <= 0) spawnSoul(state);
}

export function applyBuff(state: GameState, id: BuffId, fromSoul = false): void {
  const current = state.events.buffs[id] ?? 0;
  const seconds = BUFFS[id].seconds * (fromSoul && soulBoosted(state) ? 2 : 1);
  state.events.buffs[id] = Math.max(current, seconds);
}

export interface SoulOutcome {
  reward: SoulReward;
  message: string;
}

/** The player clicked the Wandering Soul. */
export function catchSoul(state: GameState, forced?: SoulReward): SoulOutcome | null {
  if (!state.events.soul) return null;
  state.events.soul = null;
  state.events.soulCooldown = rollSoulDelay(state);
  state.stats.soulsCaught += 1;

  const reward = forced ?? weightedPick(state.rng, SOUL_REWARDS);
  let message: string;
  switch (reward) {
    case 'soulFrenzy':
    case 'bloodMoon': {
      applyBuff(state, reward, true);
      const b = BUFFS[reward];
      const seconds = Math.round(state.events.buffs[reward] ?? b.seconds);
      message = `${b.name}! ${b.description.replace(/\.$/, '')} for ${seconds} seconds.`;
      break;
    }
    case 'graveRush': {
      const skipped = skipFloors(state, GRAVE_RUSH_FLOORS);
      message =
        skipped > 0
          ? `Grave Rush! Your army surges down ${skipped} floor${skipped === 1 ? '' : 's'}.`
          : 'Grave Rush! But a guardian blocks the way. The soul scatters into Bones instead.';
      if (skipped === 0) addBones(state, showerAmount(state));
      break;
    }
    case 'boneShower': {
      addBones(state, showerAmount(state));
      message = 'Bone Shower! The soul bursts into a rain of Bones.';
      break;
    }
  }
  addLog(state, 'event', message);
  return { reward, message };
}

/** A fleeing courier drops a cache worth half a minute of production plus Bone Dust. */
export function interceptCourier(state: GameState): string | null {
  if (state.events.courierTime <= 0) return null;
  state.events.courierTime = 0;
  const dust = Math.max(1, Math.floor(state.descent.maxFloor / 10));
  const bones = Decimal.max(30, totalIncome(state).mul(30));
  addBones(state, bones);
  state.loot.dust += dust;
  const message = `Grave courier caught! +${formatNumber(bones, state.settings.notation)} Bones and +${dust} Bone Dust.`;
  addLog(state, 'loot', message);
  return message;
}

function showerAmount(state: GameState): Decimal {
  return Decimal.max(totalIncome(state).mul(BONE_SHOWER_SECONDS), BONE_SHOWER_MINIMUM);
}
