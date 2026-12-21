import { fromJson, mergeDefaults, toJson } from './serialize';
import { migrate, SaveVersionError, type RawSave } from './migrations';
import { createInitialState, type BuyAmount, type GameState, type Item, type ItemAffix } from './state';
import { EQUIP_SLOTS, ITEM_KINDS, RARITIES, SETS_BY_ID, kindForSlot, type EquipSlot, type ItemKind, type Rarity } from '../content/loot';
import { FEATS_BY_ID } from '../content/achievements';
import { COVENS_BY_ID } from '../content/covens';
import { ELITES_BY_ID } from '../content/elites';
import { RESEARCH_BY_ID } from '../content/research';
import { CURSES_BY_ID, LICH_POWERS_BY_ID } from '../content/endgame';
import { SOCKETS, parseGem } from '../content/gems';
import { riftEnemyHp } from '../systems/rifts';
import { PACT_BY_ID } from '../content/pact';
import { SPELLS_BY_ID, type SpellId } from '../content/spells';
import type { Notation } from './format';
import { enemyMaxHp, killsForFloor } from '../systems/descent';
import { bossTimerSeconds } from '../systems/modifiers';

const SAVE_PREFIX = 'BB1:';
export const SAVE_KEY = 'bonebound.save';
export const BACKUP_KEY = 'bonebound.save.backup';

export class SaveError extends Error {}

/** Minimal storage interface so tests can pass a fake and the browser passes localStorage. */
export type SaveStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(b64: string): string {
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Serializes the game into a portable string (used for storage and export). */
export function encodeSave(state: GameState): string {
  return SAVE_PREFIX + toBase64(toJson(state));
}

/** Parses, migrates and fills defaults. Throws SaveError if the string isn't a valid save. */
export function decodeSave(text: string): GameState {
  const trimmed = text.trim();
  if (!trimmed.startsWith(SAVE_PREFIX)) throw new SaveError('Not a Bonebound save.');
  let raw: unknown;
  try {
    raw = fromJson(fromBase64(trimmed.slice(SAVE_PREFIX.length)));
  } catch {
    throw new SaveError('Save data is corrupted.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SaveError('Save data is corrupted.');
  }
  const migrated = migrate(raw as RawSave);
  const defaults = createInitialState(Date.now());
  return sanitize(mergeDefaults(defaults, migrated), migrated);
}

const BUY_AMOUNTS: readonly BuyAmount[] = [1, 10, 100, 'max'];
const NOTATIONS: readonly Notation[] = ['short', 'scientific', 'engineering'];

/** Fixes fields that mergeDefaults can't check by type alone (unions, ranges). */
function sanitize(state: GameState, raw: RawSave): GameState {
  if (!['march', 'harvest', 'siege'].includes(state.formation)) state.formation = 'march';
  state.trophies = Array.isArray(state.trophies)
    ? [...new Set(state.trophies.filter(f => Number.isSafeInteger(f) && f > 0 && f % 10 === 0))]
    : [];
  state.runs = Array.isArray(state.runs) ? state.runs.filter(r => r &&
    (r.kind === 'Rebirth' || r.kind === 'Ascension') &&
    Number.isSafeInteger(r.floor) && r.floor > 0 && Number.isFinite(r.seconds) && r.seconds >= 0 &&
    Number.isFinite(r.reward) && r.reward >= 0).slice(0, 5) : [];
  state.events.courierTime = Math.min(12, cleanAmount(state.events.courierTime));
  state.events.courierCooldown = Math.min(360, cleanAmount(state.events.courierCooldown));
  const rawSettings = (raw.settings ?? {}) as Record<string, unknown>;
  const buy = rawSettings.buyAmount as BuyAmount;
  state.settings.buyAmount = BUY_AMOUNTS.includes(buy) ? buy : 1;
  if (!NOTATIONS.includes(state.settings.notation)) state.settings.notation = 'short';
  state.settings.sound = state.settings.sound !== false;
  state.settings.hints = state.settings.hints !== false;
  state.settings.reduceMotion = state.settings.reduceMotion === true;
  const vol = state.settings.volume;
  state.settings.volume = typeof vol === 'number' && Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 0.5;
  state.tutorial.seen = Array.isArray(state.tutorial.seen)
    ? [...new Set(state.tutorial.seen.filter((id): id is string => typeof id === 'string'))]
    : [];

  const d = state.descent;
  if (!Number.isFinite(d.floor) || d.floor < 1) d.floor = 1;
  d.floor = Math.floor(d.floor);
  d.maxFloor = Math.max(d.floor, Number.isFinite(d.maxFloor) ? Math.floor(d.maxFloor) : 1);
  if (!Number.isFinite(d.killsOnFloor) || d.killsOnFloor < 0 || d.killsOnFloor >= killsForFloor(d.floor)) {
    d.killsOnFloor = 0;
  }
  const maxHp = enemyMaxHp(d.floor);
  const rawDescent = (raw.descent ?? {}) as Record<string, unknown>;
  if (!('enemyHp' in rawDescent) || d.enemyHp.lte(0) || d.enemyHp.gt(maxHp)) d.enemyHp = maxHp;
  if (!Number.isFinite(d.bossTimeLeft) || d.bossTimeLeft <= 0) d.bossTimeLeft = bossTimerSeconds(state);

  for (const [id, entry] of Object.entries(state.army.minions)) {
    if (typeof entry !== 'object' || entry === null) {
      state.army.minions[id] = { owned: 0 };
    } else {
      entry.owned = cleanCount(entry.owned);
    }
  }

  for (const [id, entry] of Object.entries(state.crypt.graveworks)) {
    if (typeof entry !== 'object' || entry === null) {
      state.crypt.graveworks[id] = { owned: 0, progress: 0, running: false, warden: false };
      continue;
    }
    entry.owned = cleanCount(entry.owned);
    if (!Number.isFinite(entry.progress) || entry.progress < 0 || entry.progress >= 1) entry.progress = 0;
    entry.running = entry.running === true;
    entry.warden = entry.warden === true;
  }

  state.upgrades.purchased = Array.isArray(state.upgrades.purchased)
    ? [...new Set(state.upgrades.purchased.filter((id): id is string => typeof id === 'string'))]
    : [];

  state.log = Array.isArray(state.log)
    ? state.log.filter((e) => e && typeof e.text === 'string' && typeof e.at === 'number')
    : [];

  const ev = state.events;
  const soul = ev.soul as unknown;
  if (soul !== null) {
    const s = soul as Record<string, unknown>;
    const valid = typeof s === 'object' && [s.timeLeft, s.x, s.y].every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!valid) ev.soul = null;
  }
  if (!Number.isFinite(ev.soulCooldown) || ev.soulCooldown < 0) ev.soulCooldown = 0;
  for (const [id, left] of Object.entries(ev.buffs)) {
    if (typeof left !== 'number' || !Number.isFinite(left) || left <= 0) delete ev.buffs[id as keyof typeof ev.buffs];
  }

  for (const [id, value] of Object.entries(state.unlocks)) {
    if (value !== true) delete state.unlocks[id];
  }

  // Loot: drop anything that isn't a well-formed item.
  const loot = state.loot;
  loot.inventory = Array.isArray(loot.inventory) ? loot.inventory.filter(isItem).map(normalizeItem) : [];
  const equipped: Partial<Record<EquipSlot, Item>> = {};
  for (const slot of EQUIP_SLOTS) {
    const item = (loot.equipped as Record<string, unknown>)[slot];
    if (isItem(item) && item.kind === kindForSlot(slot)) equipped[slot] = normalizeItem(item);
  }
  loot.equipped = equipped;
  const maxId = Math.max(0, ...loot.inventory.map((i) => i.id), ...Object.values(equipped).map((i) => i!.id));
  loot.nextId = Math.max(cleanCount(loot.nextId), maxId + 1);
  loot.dust = cleanCount(loot.dust);
  loot.unseen = cleanCount(loot.unseen);
  if (!['none', ...RARITIES].includes(loot.autoSalvage)) loot.autoSalvage = 'none';

  // Magic
  const magic = state.magic;
  if (!Number.isFinite(magic.essence) || magic.essence < 0) magic.essence = 0;
  for (const [id, left] of Object.entries(magic.cooldowns)) {
    if (!SPELLS_BY_ID[id as SpellId] || typeof left !== 'number' || !Number.isFinite(left) || left <= 0) {
      delete magic.cooldowns[id as SpellId];
    }
  }
  for (const school of Object.values(magic.schools)) {
    school.level = cleanCount(school.level);
    if (!Number.isFinite(school.xp) || school.xp < 0) school.xp = 0;
  }
  magic.autoCast = magic.autoCast === true;

  // Prestige
  const p = state.prestige;
  p.shards = cleanCount(p.shards);
  p.shardsEarned = Math.max(cleanCount(p.shardsEarned), p.shards);
  p.rebirths = cleanCount(p.rebirths);
  p.pact = Array.isArray(p.pact) ? [...new Set(p.pact.filter((id): id is string => typeof id === 'string' && !!PACT_BY_ID[id]))] : [];
  p.autoBuy = p.autoBuy === true;
  p.bestFloor = Math.max(cleanCount(p.bestFloor), d.maxFloor, 1);
  if (!Number.isFinite(p.runStartedAt) || p.runStartedAt < 0) p.runStartedAt = 0;
  if (typeof p.coven !== 'string' || !COVENS_BY_ID[p.coven]) p.coven = null;

  // Corpses and Elites
  state.resources.corpses = cleanAmount(state.resources.corpses);
  const elites: Record<string, number> = {};
  for (const id of Object.keys(ELITES_BY_ID)) elites[id] = cleanCount(state.army.elites[id]);
  state.army.elites = elites;

  // Library
  const lib = state.library;
  lib.lore = cleanAmount(lib.lore);
  lib.loreEarned = Math.max(cleanAmount(lib.loreEarned), lib.lore);
  lib.completed = Array.isArray(lib.completed)
    ? [...new Set(lib.completed.filter((id): id is string => typeof id === 'string' && !!RESEARCH_BY_ID[id]))]
    : [];
  lib.active = Array.isArray(lib.active)
    ? lib.active.filter(
        (a, i, all) =>
          typeof a === 'object' &&
          a !== null &&
          !!RESEARCH_BY_ID[a.id] &&
          !lib.completed.includes(a.id) &&
          typeof a.remaining === 'number' &&
          Number.isFinite(a.remaining) &&
          all.findIndex((b) => b.id === a.id) === i,
      )
    : [];

  state.feats = Array.isArray(state.feats)
    ? [...new Set(state.feats.filter((id): id is string => typeof id === 'string' && !!FEATS_BY_ID[id]))]
    : [];
  state.stats.legendariesFound = cleanCount(state.stats.legendariesFound);
  state.stats.corpsesEarned = cleanAmount(state.stats.corpsesEarned);

  // Gems (M4)
  const gems: Record<string, number> = {};
  for (const [key, n] of Object.entries(loot.gems ?? {})) {
    const count = cleanCount(n);
    if (parseGem(key) && count > 0) gems[key] = count;
  }
  loot.gems = gems;
  const eliteGems: Record<string, string | null> = {};
  for (const id of Object.keys(ELITES_BY_ID)) {
    const key = (state.army.eliteGems ?? {})[id];
    eliteGems[id] = typeof key === 'string' && parseGem(key) ? key : null;
  }
  state.army.eliteGems = eliteGems;

  // Rifts
  const r = state.rift;
  r.keys = cleanCount(r.keys);
  r.best = cleanCount(r.best);
  r.active = r.active === true;
  r.depth = Math.max(1, cleanCount(r.depth));
  if (!Number.isFinite(r.timeLeft) || r.timeLeft <= 0) r.active = false;
  if (!r.active) r.timeLeft = 0;
  if (r.enemyHp.lte(0) || r.enemyHp.gt(riftEnemyHp(state, r.depth))) r.enemyHp = riftEnemyHp(state, r.depth);

  // Curses and Lichdom
  const curses = (list: unknown) =>
    Array.isArray(list) ? [...new Set(list.filter((id): id is string => typeof id === 'string' && !!CURSES_BY_ID[id]))] : [];
  p.curses = curses(p.curses);
  p.nextCurses = curses(p.nextCurses);
  const l = state.lich;
  l.dread = cleanCount(l.dread);
  l.dreadEarned = Math.max(cleanCount(l.dreadEarned), l.dread);
  l.ascensions = cleanCount(l.ascensions);
  l.powers = Array.isArray(l.powers)
    ? [...new Set(l.powers.filter((id): id is string => typeof id === 'string' && !!LICH_POWERS_BY_ID[id]))]
    : [];
  l.darkLevel = cleanCount(l.darkLevel);
  l.darkXp = cleanAmount(l.darkXp);
  state.stats.riftsRun = cleanCount(state.stats.riftsRun);
  state.stats.gemsFound = cleanCount(state.stats.gemsFound);
  return state;
}

/** Fills fields added after the item was saved. */
function normalizeItem(item: Item): Item {
  const set = typeof item.set === 'string' && SETS_BY_ID[item.set] ? item.set : null;
  const gems = Array.isArray(item.gems)
    ? item.gems.filter((k): k is string => typeof k === 'string' && !!parseGem(k)).slice(0, SOCKETS[item.rarity])
    : [];
  return { ...item, set, gems, empowered: cleanCount(item.empowered) };
}

/** A non-negative finite number (fractions allowed). */
function cleanAmount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function isItem(value: unknown): value is Item {
  if (typeof value !== 'object' || value === null) return false;
  const i = value as Record<string, unknown>;
  const affixOk = (a: unknown) =>
    typeof a === 'object' && a !== null && typeof (a as ItemAffix).stat === 'string' && typeof (a as ItemAffix).roll === 'number';
  return (
    typeof i.id === 'number' &&
    ITEM_KINDS.includes(i.kind as ItemKind) &&
    RARITIES.includes(i.rarity as Rarity) &&
    typeof i.level === 'number' &&
    typeof i.name === 'string' &&
    affixOk(i.implicit) &&
    Array.isArray(i.affixes) &&
    i.affixes.every(affixOk) &&
    (i.legendary === null || typeof i.legendary === 'string') &&
    (i.set === undefined || i.set === null || typeof i.set === 'string') &&
    (typeof i.empowered === 'number' || i.empowered === undefined)
  );
}

function cleanCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export type LoadSource = 'main' | 'backup' | 'new';

export interface LoadResult {
  state: GameState;
  source: LoadSource;
  /** Set when a save existed but couldn't be read. */
  error?: string;
}

export class SaveStore {
  constructor(private readonly storage: SaveStorage) {}

  /** Writes the save, keeping the previous one as a backup. Returns false if storage failed. */
  save(state: GameState, now: number = Date.now()): boolean {
    try {
      const encoded = encodeSave({ ...state, meta: { ...state.meta, lastSavedAt: now } });
      const previous = this.storage.getItem(SAVE_KEY);
      if (previous) {
        // A damaged primary must never displace a recoverable backup.
        let valid = false;
        try {
          decodeSave(previous);
          valid = true;
        } catch (err) {
          if (err instanceof SaveVersionError) return false;
        }
        if (valid) this.storage.setItem(BACKUP_KEY, previous);
      }
      this.storage.setItem(SAVE_KEY, encoded);
      state.meta.lastSavedAt = now;
      return true;
    } catch {
      return false;
    }
  }

  load(): LoadResult {
    const errors: string[] = [];
    for (const [key, source] of [
      [SAVE_KEY, 'main'],
      [BACKUP_KEY, 'backup'],
    ] as const) {
      let text: string | null = null;
      try {
        text = this.storage.getItem(key);
      } catch {
        errors.push('Browser storage is unavailable.');
        break;
      }
      if (!text) continue;
      try {
        return { state: decodeSave(text), source, error: errors[0] };
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    return { state: createInitialState(), source: 'new', error: errors[0] };
  }

  clear(): void {
    try {
      this.storage.removeItem(SAVE_KEY);
      this.storage.removeItem(BACKUP_KEY);
    } catch {
      // Nothing to do: storage is unavailable.
    }
  }
}
