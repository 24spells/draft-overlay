// In-game information (2026-11-19): draw odds, the opponent's open mana, and the instant-speed cards their
// colors and mana allow. Information only, never advice: no "play around", no "attack", just counts and odds.
// Pure: a board snapshot (core/board-live.ts) plus a card lookup in, numbers out.

import { manaColors, type BoardCard, type BoardState } from './board-live.ts';

/** What the overlay knows about one card id (built by the panel from the set files: 17Lands stats + 24spells text). */
export type GameCard = {
  name: string;
  land: boolean;
  creature: boolean;
  /** Instant, or a card with flash. */
  instant: boolean;
  mv: number;
  /** Mana cost as {1}{W}{W}, or null when unknown. */
  cost: string | null;
  colors: string[];
  /** Rules text (24spells' Scryfall copy), or null. */
  text: string | null;
  /** Kills or exiles a creature, or a board wipe (24spells' card roles). null when the roles are unknown. */
  removal: boolean | null;
  /** Games 17Lands decks played it in (all decks, Premier Draft). null without stats. */
  played: number | null;
  /** In-hand quality: win-rate points vs the set (17Lands' GIH, shrunk toward the set average). 0 without stats. */
  q: number;
};
export type CardLookup = (id: number) => GameCard | null;

/** Chance at least one of K hits shows up in n draws from N cards (no replacement). */
export function atLeastOne(N: number, K: number, n: number): number {
  if (N <= 0 || K <= 0 || n <= 0) return 0;
  if (K >= N || n > N - K) return 1;
  let miss = 1;
  for (let i = 0; i < n; i++) miss *= (N - K - i) / (N - i);
  return 1 - miss;
}

export type DrawRow = { key: 'land' | 'spell' | 'creature' | 'removal'; label: string; k: number; p1: number; p2: number };
export type LeftCard = { id: number; name: string; n: number; group: 'Lands' | 'Creatures' | 'Other spells' | 'Unknown'; mv: number };
export type DrawOdds = {
  /** Cards in your library (Arena's count, the truth). */
  library: number;
  /** Cards the deck list accounts for. Differs from library when a card changed form, or the log missed a step. */
  known: number;
  rows: DrawRow[];
  list: LeftCard[];
  /** Cards in the library with no card facts (counted in "spell" only when known not to be lands). */
  unknown: number;
  /** The removal row is missing: 24spells' card roles have not loaded for this set. */
  noRoles: boolean;
};

const BASIC_NAME: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };

/** Facts for a library card: the set files first, then what the log said (basics, card types). */
function factsFor(state: BoardState, lookup: CardLookup, id: number): { name: string; land: boolean | null; creature: boolean | null; removal: boolean | null; mv: number } {
  const f = lookup(id);
  if (f) return { name: f.name, land: f.land, creature: f.creature, removal: f.removal, mv: f.mv };
  const basic = state.basics[String(id)];
  if (basic) return { name: BASIC_NAME[basic], land: true, creature: false, removal: false, mv: 0 };
  const seen = state.cards[String(id)];
  if (seen) return { name: `Card ${id}`, land: seen.types.includes('Land'), creature: seen.types.includes('Creature'), removal: null, mv: 0 };
  return { name: `Card ${id}`, land: null, creature: null, removal: null, mv: 0 };
}

export function drawOdds(state: BoardState, lookup: CardLookup): DrawOdds {
  const N = state.library[0];
  let known = 0;
  let unknown = 0;
  const count = { land: 0, spell: 0, creature: 0, removal: 0 };
  let withRoles = 0;
  const list: LeftCard[] = [];
  for (const [key, n] of Object.entries(state.remaining)) {
    const id = Number(key);
    const f = factsFor(state, lookup, id);
    known += n;
    if (f.land === null) unknown += n;
    if (f.land) count.land += n;
    if (f.land === false) count.spell += n;
    if (f.creature) count.creature += n;
    if (f.removal) count.removal += n;
    if (f.land === false && f.removal !== null) withRoles += n;
    list.push({ id, name: f.name, n, mv: f.mv, group: f.land === null ? 'Unknown' : f.land ? 'Lands' : f.creature ? 'Creatures' : 'Other spells' });
  }
  // The deck list and the library disagree (rare): odds use Arena's library size, hits capped to it.
  const cap = (k: number) => Math.min(k, N);
  const row = (key: DrawRow['key'], label: string, k: number): DrawRow => ({ key, label, k: cap(k), p1: atLeastOne(N, cap(k), 1), p2: atLeastOne(N, cap(k), 2) });
  const rows = [row('land', 'Land', count.land), row('spell', 'Spell', count.spell), row('creature', 'Creature', count.creature)];
  const noRoles = count.spell > 0 && withRoles === 0;
  if (!noRoles) rows.push(row('removal', 'Removal', count.removal));
  const order = ['Lands', 'Creatures', 'Other spells', 'Unknown'];
  list.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.mv - b.mv || a.name.localeCompare(b.name));
  return { library: N, known, rows, list, unknown, noRoles };
}

export type ManaSource = { id: number; name: string; tapped: boolean; colors: string[] };
export type OpenMana = {
  lands: number;
  untapped: number;
  /** Untapped sources per color (a dual counts for both of its colors). */
  colors: Record<string, number>;
  sources: ManaSource[];
  /** Every color the opponent has shown: their lands (tapped too) and their cards' colors. */
  shown: string[];
};

const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G', 'C'];

/** The opponent's lands, which are untapped, and the colors those can make. Lands only (not mana creatures). */
export function openMana(state: BoardState, lookup: CardLookup): OpenMana {
  const mine = state.battlefield.filter((c) => c.c === 1);
  const sources: ManaSource[] = mine
    .filter((c) => c.land)
    .map((c) => {
      const f = lookup(c.g);
      const basic = state.basics[String(c.g)];
      const colors = manaColors(c.subtypes, f?.text ?? null);
      if (!colors.length && basic) colors.push(basic);
      return { id: c.i, name: f?.name ?? (basic ? BASIC_NAME[basic] : 'Land'), tapped: c.tapped, colors };
    });
  const colors: Record<string, number> = {};
  for (const s of sources) if (!s.tapped) for (const c of s.colors) colors[c] = (colors[c] ?? 0) + 1;
  const shown = new Set<string>();
  for (const s of sources) for (const c of s.colors) if (c !== 'C') shown.add(c);
  const theirs = (c: BoardCard) => c.o === 1 && !c.land;
  for (const c of state.battlefield.filter(theirs)) for (const x of c.colors) shown.add(x);
  for (const g of [...state.graveyard[1], ...state.exile[1], ...state.stack.filter((s) => s.c === 1 && !s.ability).map((s) => s.g)]) {
    for (const x of lookup(g)?.colors ?? state.cards[String(g)]?.colors ?? []) shown.add(x);
  }
  return {
    lands: sources.length,
    untapped: sources.filter((s) => !s.tapped).length,
    colors,
    sources,
    shown: COLOR_ORDER.filter((c) => shown.has(c)),
  };
}

/** Colored pips in a cost: {1}{W}{W} -> { W: 2 }. Hybrid pips count for each side as "either". */
export function pips(cost: string | null): { need: Record<string, number>; hybrid: string[][] } {
  const need: Record<string, number> = {};
  const hybrid: string[][] = [];
  for (const m of (cost ?? '').matchAll(/\{([^}]+)\}/g)) {
    const sym = m[1];
    if (/^[WUBRG]$/.test(sym)) need[sym] = (need[sym] ?? 0) + 1;
    else if (/^[WUBRG]\/[WUBRG]$/.test(sym)) hybrid.push(sym.split('/'));
    else if (/^[WUBRG]\/P$/.test(sym)) continue; // Phyrexian: life works too
  }
  return { need, hybrid };
}

/** Could this cost be paid from these untapped sources? Approximate: a dual counts for both colors. */
export function payable(cost: string | null, mv: number, open: OpenMana): boolean {
  if (mv > open.untapped) return false;
  const { need, hybrid } = pips(cost);
  for (const [c, n] of Object.entries(need)) if ((open.colors[c] ?? 0) < n) return false;
  for (const h of hybrid) if (!h.some((c) => (open.colors[c] ?? 0) > 0)) return false;
  return true;
}

export type Trick = { id: number; name: string; mv: number; cost: string | null; played: number | null; seen: boolean };

/**
 * Instants and flash cards in the set that fit the opponent's shown colors and open mana, most played first
 * (games 17Lands decks played them in). Information: what the mana allows, not what they have.
 */
export function likelyTricks(state: BoardState, open: OpenMana, setCards: [number, GameCard][], limit = 8): Trick[] {
  if (!open.shown.length || open.untapped <= 0) return [];
  const seenIds = new Set([...state.graveyard[1], ...state.exile[1], ...state.battlefield.filter((c) => c.o === 1).map((c) => c.g)]);
  const byName = new Map<string, Trick>();
  for (const [id, f] of setCards) {
    if (!f.instant || f.land) continue;
    if (!f.colors.every((c) => open.shown.includes(c))) continue;
    if (!payable(f.cost, f.mv, open)) continue;
    const t: Trick = { id, name: f.name, mv: f.mv, cost: f.cost, played: f.played, seen: seenIds.has(id) };
    const had = byName.get(f.name);
    if (!had || (t.played ?? -1) > (had.played ?? -1)) byName.set(f.name, t);
  }
  return [...byName.values()].sort((a, b) => (b.played ?? -1) - (a.played ?? -1) || a.mv - b.mv).slice(0, limit);
}
