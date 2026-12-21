import { Decimal } from '../src/engine/bignum';
import { createInitialState, type GameState } from '../src/engine/state';
import { GRAVEWORKS, GRAVEWORKS_BY_ID } from '../src/content/graveworks';
import { MINIONS } from '../src/content/minions';
import { armyDps, buyMinion, ownedCount, purchaseCost } from '../src/systems/army';
import {
  buyGraveworks,
  cycleSeconds,
  graveworksOwned,
  graveworksPurchaseCost,
  graveworksRate,
  hireWarden,
  startCycle,
} from '../src/systems/crypt';
import { challengeBoss, enemyMaxHp } from '../src/systems/descent';
import { catchSoul } from '../src/systems/events';
import { armyIncome } from '../src/systems/income';
import { bossTimerSeconds } from '../src/systems/modifiers';
import { clickDamage, siphon } from '../src/systems/siphon';
import { availableUpgrades, buyUpgrade } from '../src/systems/upgrades';
import { update } from '../src/systems/tick';
import { nextFloat } from '../src/engine/rng';
import { PACT_NODES } from '../src/content/pact';
import { ELITES } from '../src/content/elites';
import { COVENS } from '../src/content/covens';
import { RESEARCH } from '../src/content/research';
import { equipBest } from '../src/systems/loot';
import { CAST_ORDER, castSpell } from '../src/systems/magic';
import { eliteCost, raiseElite } from '../src/systems/elites';
import { canStartResearch, startResearch } from '../src/systems/library';
import { chooseCoven, covensUnlocked } from '../src/systems/covens';
import { LICH_POWERS } from '../src/content/endgame';
import { ELITES as ELITE_DEFS } from '../src/content/elites';
import { parseGem } from '../src/content/gems';
import { simulateOffline } from '../src/engine/offline';
import { combineAll, setEliteGem, socketCount, socketGem } from '../src/systems/gems';
import { buyLichPower, canAscend, canBuyLichPower, pendingDread } from '../src/systems/lichdom';
import { canOpenRift, openRift } from '../src/systems/rifts';
import { cursesUnlocked } from '../src/systems/curses';
import { ascend } from '../src/systems/prestige';
import { buyPact, canBuyPact, canRebirth, rebirth } from '../src/systems/prestige';

export interface SimOptions {
  seconds: number;
  /** Simulated clicks per second (0 = fully idle). */
  clicksPerSecond: number;
  /** How often the player checks the Crypt to restart manual cycles, in seconds. */
  attentionSeconds: number;
  /** Chance the player catches each Wandering Soul. */
  soulCatchRate: number;
  /** Simulation step in seconds. */
  dt: number;
  /** How often the player makes purchase decisions, in seconds. */
  decideEvery: number;
  seed: number;
  /** Record a CSV sample every N simulated seconds. */
  sampleEvery: number;
  floorMilestones: readonly number[];
  /** Rebirth once the deepest floor hasn't improved for this long (0 = never). */
  rebirthAfterStall: number;
  /** Stop rebirthing after this many. */
  maxRebirths: number;
  /** Equip gear (for measuring how much loot contributes). */
  useGear: boolean;
  /** Cast spells manually (auto-cast still works after the Dark Pact node). */
  useSpells: boolean;
  /** Coven to swear to once covens unlock. */
  coven: string;
  /** Hours of active play per day; the rest is simulated as time away (0 = always active). */
  activeHoursPerDay: number;
  /** Ascend once a Lichdom Ascension would grant at least this much Dread (0 = never). */
  ascendAtDread: number;
  /** Curses to take on every run once they unlock. */
  curses: readonly string[];
}

export const DEFAULT_SIM_OPTIONS: SimOptions = {
  seconds: 2 * 3600,
  clicksPerSecond: 5,
  attentionSeconds: 4,
  soulCatchRate: 0.8,
  dt: 0.25,
  decideEvery: 1,
  seed: 1,
  sampleEvery: 60,
  floorMilestones: [10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100, 125, 150, 175, 200, 225, 250, 275, 300, 350, 400, 450, 500, 550, 600, 700, 800],
  rebirthAfterStall: 0,
  maxRebirths: 3,
  useGear: true,
  useSpells: true,
  coven: COVENS[0]!.id,
  activeHoursPerDay: 0,
  ascendAtDread: 2,
  curses: [],
};

/** Highest tier first; damage gems before others. */
function gemRank(key: string): number {
  const g = parseGem(key);
  if (!g) return 0;
  const typeRank = { ruby: 3, diamond: 2, emerald: 1, amethyst: 0 }[g.type];
  return g.tier * 10 + typeRank;
}

/** Combines gems, then fills empty sockets on worn relics and Elites with the best ones. */
function manageGems(state: GameState): void {
  combineAll(state);
  const best = () => Object.keys(state.loot.gems).sort((a, b) => gemRank(b) - gemRank(a))[0];
  for (const item of Object.values(state.loot.equipped)) {
    if (!item) continue;
    for (let i = item.gems.length; i < socketCount(item); i++) {
      const key = best();
      if (!key) return;
      socketGem(state, item.id, key);
    }
  }
  for (const e of ELITE_DEFS) {
    const held = state.army.eliteGems[e.id];
    const key = best();
    if (key && (!held || gemRank(key) > gemRank(held))) setEliteGem(state, e.id, key);
  }
}

export interface Milestone {
  label: string;
  seconds: number;
}

export interface SimSample {
  seconds: number;
  floor: number;
  bones: string;
  lifetimeBones: string;
  dps: string;
  income: string;
  owned: Record<string, number>;
}

export interface SimResult {
  /** Seconds simulated as time away. */
  offlineSeconds: number;
  state: GameState;
  milestones: Milestone[];
  samples: SimSample[];
  bossFails: number;
}

/**
 * Income the simulated player expects: army income plus Crypt income, with manual
 * graveworks discounted by how often the player restarts them.
 */
export function estimatedIncome(state: GameState, attentionSeconds: number): Decimal {
  let total = armyIncome(state);
  for (const g of GRAVEWORKS) {
    if (graveworksOwned(state, g.id) <= 0) continue;
    const e = state.crypt.graveworks[g.id]!;
    const cycle = cycleSeconds(state, g.id);
    const efficiency = e.warden ? 1 : cycle / (cycle + attentionSeconds / 2);
    total = total.add(graveworksRate(state, g.id).mul(efficiency));
  }
  return total;
}

interface Candidate {
  label: string;
  cost: Decimal;
  gain: Decimal;
  buy: () => boolean;
}

/** Every purchase the player could make, with its estimated income gain. */
function candidates(state: GameState, attention: number): Candidate[] {
  const base = estimatedIncome(state, attention);
  const list: Candidate[] = [];
  const measure = (apply: () => void, revert: () => void): Decimal => {
    apply();
    const after = estimatedIncome(state, attention);
    revert();
    return after.sub(base);
  };

  for (const m of MINIONS) {
    const entry = state.army.minions[m.id]!;
    list.push({
      label: m.name,
      cost: purchaseCost(state, m.id, 1),
      gain: measure(
        () => entry.owned++,
        () => entry.owned--,
      ),
      buy: () => buyMinion(state, m.id, 1) > 0,
    });
  }

  if (state.unlocks.crypt) {
    for (const g of GRAVEWORKS) {
      const entry = state.crypt.graveworks[g.id]!;
      list.push({
        label: g.name,
        cost: graveworksPurchaseCost(state, g.id, 1),
        gain: measure(
          () => entry.owned++,
          () => entry.owned--,
        ),
        buy: () => buyGraveworks(state, g.id, 1) > 0,
      });
      if (state.unlocks.wardens && entry.owned > 0 && !entry.warden) {
        list.push({
          label: g.warden.name,
          cost: new Decimal(GRAVEWORKS_BY_ID[g.id]!.warden.cost),
          gain: measure(
            () => (entry.warden = true),
            () => (entry.warden = false),
          ),
          buy: () => hireWarden(state, g.id),
        });
      }
    }
  }

  for (const u of availableUpgrades(state)) {
    const purchased = state.upgrades.purchased;
    let gain = measure(
      () => purchased.push(u.id),
      () => purchased.pop(),
    );
    // Upgrades that don't raise income (boss timer, click power, soul rate) still matter:
    // value them as if they gave 3% more income.
    if (gain.lte(0)) gain = base.mul(0.03).add(0.01);
    list.push({ label: u.name, cost: new Decimal(u.cost), gain, buy: () => buyUpgrade(state, u.id) });
  }
  return list;
}

/**
 * Greedy strategy: pick the purchase with the shortest "wait + payback" time.
 * Buys it if affordable; otherwise saves for it. Returns labels of first purchases.
 */
export function makePurchases(state: GameState, attention: number, onBuy: (label: string) => void): void {
  for (let guard = 0; guard < 500; guard++) {
    const income = Decimal.max(estimatedIncome(state, attention), 0.1);
    let best: { c: Candidate; score: number } | null = null;
    for (const c of candidates(state, attention)) {
      if (c.gain.lte(0)) continue;
      const wait = Decimal.max(c.cost.sub(state.resources.bones), 0).div(income).toNumber();
      const payback = c.cost.div(c.gain).toNumber();
      const score = wait + payback;
      if (!best || score < best.score) best = { c, score };
    }
    if (!best || state.resources.bones.lt(best.c.cost)) return;
    if (!best.c.buy()) return;
    onBuy(best.c.label);
  }
}

export function runSimulation(partial: Partial<SimOptions> = {}): SimResult {
  const opts: SimOptions = { ...DEFAULT_SIM_OPTIONS, ...partial };
  const state = createInitialState(0, opts.seed);
  const milestones: Milestone[] = [];
  const samples: SimSample[] = [];
  const pendingFloors = [...opts.floorMilestones];
  const seen = new Set<string>();
  let clickDebt = 0;
  let nextSample = 0;
  let nextDecision = 0;
  let nextAttention = 0;
  let lastChallenge = 0;
  let soulDecided = false;
  let nextGear = 0;
  let bestSeen = 1;
  let bestSeenAt = 0;
  state.loot.autoSalvage = 'common';
  const run = () => state.prestige.rebirths + 1;

  const mark = (label: string, t: number) => {
    if (seen.has(label)) return;
    seen.add(label);
    milestones.push({ label, seconds: t });
  };

  const record = (t: number) => {
    samples.push({
      seconds: t,
      floor: state.descent.floor,
      bones: state.resources.bones.toString(),
      lifetimeBones: state.stats.lifetimeBones.toString(),
      dps: armyDps(state).toString(),
      income: estimatedIncome(state, opts.attentionSeconds).toString(),
      owned: Object.fromEntries([
        ...MINIONS.map((m) => [m.id, ownedCount(state, m.id)] as const),
        ...GRAVEWORKS.map((g) => [g.id, graveworksOwned(state, g.id)] as const),
      ]),
    });
  };

  let offlineSeconds = 0;
  const day = 86400;
  for (let t = 0; t <= opts.seconds; t += opts.dt) {
    // Daily rhythm: after the active hours, the player is away until the next day.
    if (opts.activeHoursPerDay > 0 && t % day >= opts.activeHoursPerDay * 3600) {
      const away = day - (t % day);
      simulateOffline(state, away);
      offlineSeconds += away;
      t += away - opts.dt;
      // Coming back resets the stall clock: an unattended army never pushes deeper.
      bestSeenAt = t;
      lastChallenge = t;
      challengeBoss(state);
      continue;
    }
    if (t >= nextSample) {
      record(t);
      nextSample += opts.sampleEvery;
    }

    clickDebt += opts.clicksPerSecond * opts.dt;
    while (clickDebt >= 1) {
      const first = state.stats.totalKills === 0;
      const hit = siphon(state);
      if (first && hit.kills > 0) {
        mark('First Skeleton Warrior', t);
        mark('First Bony Knuckles', t);
      }
      clickDebt -= 1;
    }

    if (t >= nextAttention) {
      for (const g of GRAVEWORKS) startCycle(state, g.id);
      nextAttention += opts.attentionSeconds;
    }

    // Souls: decide once per appearance whether the player notices it.
    if (state.events.soul) {
      if (!soulDecided) {
        soulDecided = true;
        if (nextFloat({ state: (opts.seed * 7919 + state.stats.soulsCaught * 31 + Math.floor(t)) >>> 0 }) < opts.soulCatchRate) {
          catchSoul(state);
          mark('First Wandering Soul caught', t);
        }
      }
    } else {
      soulDecided = false;
    }

    update(state, opts.dt);

    // After losing to a boss, challenge again once the army looks strong enough (or every 2 min).
    if (!state.descent.autoAdvance) {
      const next = state.descent.floor + 1;
      const burst = armyDps(state, true).add(clickDamage(state).mul(opts.clicksPerSecond));
      const ready = burst.mul(bossTimerSeconds(state) * 0.9).gte(enemyMaxHp(next));
      if (ready || t - lastChallenge > 120) {
        challengeBoss(state);
        lastChallenge = t;
      }
    }

    if (t >= nextDecision) {
      makePurchases(state, opts.attentionSeconds, (label) => {
        if (run() === 1) mark(`First ${label}`, t);
      });
      // An active player casts whatever is ready, buffs first.
      if (opts.useSpells) for (const id of CAST_ORDER) castSpell(state, id);
      // Elites: always raise the cheapest one that's affordable.
      for (let guard = 0; guard < 100; guard++) {
        const next = ELITES.map((e) => e.id).sort((a, b) => eliteCost(state, a) - eliteCost(state, b));
        if (!next.some((id) => raiseElite(state, id))) break;
      }
      // Research: start the cheapest available project whenever a desk is free.
      for (const r of [...RESEARCH].sort((a, b) => a.cost - b.cost)) {
        if (canStartResearch(state, r.id)) startResearch(state, r.id);
      }
      if (covensUnlocked(state) && !state.prestige.coven) chooseCoven(state, opts.coven);
      nextDecision += opts.decideEvery;
    }

    if (opts.useGear && t >= nextGear) {
      equipBest(state);
      manageGems(state);
      nextGear += 30;
    }

    while (pendingFloors.length > 0 && state.descent.maxFloor >= pendingFloors[0]!) {
      mark(`Run ${run()}: floor ${pendingFloors.shift()}`, t);
    }

    if (state.descent.maxFloor > bestSeen) {
      bestSeen = state.descent.maxFloor;
      bestSeenAt = t;
    }
    // A stalled player spends Rift Keys while they wait.
    if (canOpenRift(state) && t - bestSeenAt >= 120) {
      openRift(state);
      mark(`First Rift`, t);
    }
    if (cursesUnlocked(state) && opts.curses.length > 0 && state.prestige.nextCurses.length === 0) {
      state.prestige.nextCurses = [...opts.curses];
    }
    // Lichdom: ascend once it pays enough Dread and the run has stalled.
    if (
      opts.ascendAtDread > 0 &&
      !state.rift.active &&
      canAscend(state) &&
      pendingDread(state) >= opts.ascendAtDread &&
      t - bestSeenAt >= opts.rebirthAfterStall
    ) {
      const depth = state.descent.maxFloor;
      const dread = ascend(state, 0);
      mark(`Ascension ${state.lich.ascensions} at floor ${depth} (+${dread} Dread)`, t);
      for (let guard = 0; guard < 50; guard++) {
        const next = LICH_POWERS.filter((p) => canBuyLichPower(state, p.id)).sort((a, b) => a.cost - b.cost)[0];
        if (!next || !buyLichPower(state, next.id)) break;
      }
      pendingFloors.splice(0, pendingFloors.length, ...opts.floorMilestones);
      bestSeen = state.descent.maxFloor;
      bestSeenAt = t;
      continue;
    }
    if (
      opts.rebirthAfterStall > 0 &&
      state.prestige.rebirths < opts.maxRebirths &&
      !state.rift.active &&
      canRebirth(state) &&
      t - bestSeenAt >= opts.rebirthAfterStall
    ) {
      const depth = state.descent.maxFloor;
      const gained = rebirth(state, 0);
      mark(`Run ${run() - 1} ended at floor ${depth} (+${gained} shards)`, t);
      // Spend shards: cheapest available node first, repeatedly.
      for (let guard = 0; guard < 50; guard++) {
        const next = PACT_NODES.filter((n) => canBuyPact(state, n.id)).sort((a, b) => a.cost - b.cost)[0];
        if (!next || !buyPact(state, next.id)) break;
      }
      state.prestige.autoBuy = true;
      state.magic.autoCast = true;
      pendingFloors.splice(0, pendingFloors.length, ...opts.floorMilestones);
      bestSeen = state.descent.maxFloor;
      bestSeenAt = t;
    }
  }

  return { state, milestones, samples, bossFails: state.stats.bossesFailed, offlineSeconds };
}

export function samplesToCsv(samples: readonly SimSample[]): string {
  const ids = [...MINIONS.map((m) => m.id), ...GRAVEWORKS.map((g) => g.id)];
  const header = ['seconds', 'floor', 'bones', 'lifetimeBones', 'dps', 'income', ...ids].join(',');
  const rows = samples.map((s) =>
    [s.seconds.toFixed(0), s.floor, s.bones, s.lifetimeBones, s.dps, s.income, ...ids.map((id) => s.owned[id] ?? 0)].join(
      ',',
    ),
  );
  return [header, ...rows].join('\n') + '\n';
}
