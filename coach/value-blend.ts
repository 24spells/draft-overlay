// COPIED from draft-trainer/src/coach/value-blend.ts by scripts/sync-coach.mjs. Do not edit here;
// change the trainer and rerun the sync.

// VALUE in today's pick coach (overnight 2026-11-19b, research/draft/overnight-2026-11-19b/blend-prereg.md, LAB-020).
// Self-contained (engine + stats only) so the Arena overlay can copy it with scripts/sync-coach.mjs.
// Nothing here runs unless a caller opts in: the switch is DECK_SCORE_V2.blend / .tiebreak in coach/deckscore-v2.ts (off).
//   Arm A (passed LAB-020): withValueBlend, today's card values mixed with VALUE, w per set (TDM 0.25, FRA 0.75).
//   Arm B (failed LAB-020): withValueTiebreak, VALUE orders near-ties only.

import { BASICS } from '../core/stats.ts';
import { DRAFT_TUNING, withBombCredit, type CoachModel } from './engine.ts';

/** The per-set VALUE weights LAB-020 froze on tune drafts and passed on held-out drafts (use only via the switch). */
export const VALUE_BLEND_TESTED: Record<string, number> = { TDM: 0.25, FRA: 0.75 };

/** What the blend reads from a deck score model file (<SET>-deckscore.json `cards`); structural, so the overlay needs no deckscore.ts. */
export type ValueModel = { cards: Record<string, { value: number; hasValue?: boolean; gihGames?: number } | undefined> };

const isLandType = (type: string) => /\bLand\b/.test(type);
/** The model's name for a card: exact, else the front face of a split/MDFC name (as deckscore-v2.ts modelKey). */
const keyOf = (model: ValueModel, name: string) => (model.cards[name] ? name : model.cards[name.split(' // ')[0]] ? name.split(' // ')[0] : name);

/**
 * VALUE (the model's in-deck card value, win-rate points per copy) on the coach's win-rate-in-hand scale, per card index:
 * a linear map per set that matches mean and SD of today's shrunk GIH (`plain.gih`, before bomb credit) over the spells
 * with a VALUE and 500+ GIH games (the same card set withDeckScoreV2 scales on). NaN = no VALUE (lands, basics, thin cards).
 */
export function valueOnGihScale(plain: CoachModel, model: ValueModel): { v: number[]; a: number; b: number; n: number } {
  const entry = (ix: number) => model.cards[keyOf(model, plain.cards[ix].name)];
  const valued = (ix: number) => {
    const c = plain.cards[ix];
    const e = entry(ix);
    return !isLandType(c.type) && !BASICS.has(c.name) && Boolean(e && e.hasValue);
  };
  const xs: number[] = [];
  const gs: number[] = [];
  plain.cards.forEach((_, ix) => {
    const e = entry(ix);
    if (valued(ix) && (e!.gihGames ?? 0) >= 500) { xs.push(e!.value); gs.push(plain.gih[ix]); }
  });
  const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;
  const sd = (v: number[]) => { const m = mean(v); return Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / v.length); };
  const ok = xs.length > 10 && sd(xs) > 0;
  const b = ok ? sd(gs) / sd(xs) : 0;
  const a = ok ? mean(gs) - b * mean(xs) : 0;
  const v = plain.cards.map((_, ix) => (ok && valued(ix) ? a + b * entry(ix)!.value : NaN));
  return { v, a, b, n: xs.length };
}

/**
 * Arm A, the blended pick coach: today's coach (buildCoachModel + draft bomb credit) with every card value it reads mixed
 * with VALUE: gih and each pair's gihPair become (1 - w) x today's + w x VALUE (on the GIH scale, valueOnGihScale); a splash
 * card's splash value moves by the same amount as its gih (its measured splash discount kept). Cards without a VALUE,
 * lands, basics, the filler level, splash gates, color odds and shape prices are today's. Bomb credit +2 on top, as live.
 * `plain` = buildCoachModel's output (no bomb credit); `bomb` = per card, A- or better.
 */
export function withValueBlend(plain: CoachModel, model: ValueModel, w: number, bomb: boolean[]): CoachModel {
  const { v } = valueOnGihScale(plain, model);
  const mix = (today: number, ix: number) => (Number.isNaN(v[ix]) ? today : (1 - w) * today + w * v[ix]);
  const gih = plain.gih.map((g, ix) => mix(g, ix));
  const gihPair = Object.fromEntries(Object.entries(plain.gihPair).map(([k, row]) => [k, row.map((g, ix) => mix(g, ix))]));
  const splashQ = plain.splashQ.map((row) => row.map((q, ix) => (Number.isNaN(q) || Number.isNaN(v[ix]) ? q : q + w * (v[ix] - plain.gih[ix]))));
  const spellGihSorted = plain.cards.map((c, i) => (/Land/.test(c.type) || BASICS.has(c.name) ? null : gih[i])).filter((g): g is number => g !== null).sort((a, b) => a - b);
  // shown: the real win rates stay available for text that says "wins X% when in hand" (the blend only ranks).
  return { ...withBombCredit({ ...plain, gih, gihPair, splashQ, spellGihSorted }, bomb, DRAFT_TUNING.bombCredit), shown: { gih: plain.gih, gihPair: plain.gihPair } };
}

/**
 * Arm B, the tiebreak: `coach` (today's live coach) unchanged, except that cards evaluated within `window` points of the
 * top card are ordered by VALUE on the GIH scale (cards without a VALUE by today's shrunk GIH), highest first.
 */
export function withValueTiebreak(coach: CoachModel, plain: CoachModel, model: ValueModel, window = 1): CoachModel {
  const { v } = valueOnGihScale(plain, model);
  return { ...coach, tiebreak: { window, key: v.map((x, ix) => (Number.isNaN(x) ? plain.gih[ix] : x)) } };
}
