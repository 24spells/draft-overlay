// COPIED from draft-trainer/src/lib/eval-model.ts (2026-11-19). Do not edit here; change the trainer and copy again.
// In the overlay this is NOT shown during games (policy check 2026-11-19); it is here so after-game review
// and any future offline use read the board exactly as the site does. Live board adapter: core/eval-live.ts.

// Win chance from the board (LAB-002, retrained per set in LAB-022). A gradient-boosted model trained on
// 17Lands public replay data (end-of-turn snapshots), exported by scripts/statcast/eval_live.py to
// public/sets/<SET>-eval.json. Pure: no site imports, so the overlay can copy this file as is.
//
// Inputs are only what the overlay can also read live from Arena's log. Exact definitions (they must
// match the Python training rows, see eval_live.py and extract_replay.py):
//   t          that player's own turn count: ceil(Arena turn number / 2)
//   side       0 = the snapshot is the end of YOUR turn, 1 = the end of the opponent's turn
//   on_play    1 if you took the first turn
//   life_u/o   life totals; hand_u/o cards in hand; hand_q_u sum of card quality in your hand
//   lands_u/o  lands on the battlefield (land, not a creature)
//   cre_u/o    creatures on the battlefield; pow/tou_u/o sum of PRINTED power / toughness (card table)
//   creq_u/o   sum of creature quality; nonc_u/o other permanents (not land, creature or ability), noncq their quality
//   deck_q     mean quality of your main-deck nonland cards (cards in the table only); deck_lands lands in your deck
//   mull_u     your mulligans this game
//   derived    life/hand/land/pow/tou/cre/creq differences (yours minus theirs), clock_u = their life / max(1, your power),
//              clock_o = your life / max(1, their power)
// Card quality = 17Lands win rate in hand, shrunk toward the set mean by 200 games, minus the set mean, in points.
// Card table: Arena id (or, for a set with no 17Lands card list, the card's name) -> [quality, power, toughness, land].
// Unknown cards: quality 0, power 0, toughness 0.

export type EvalTree = { f: number[]; t: number[]; l: number[]; r: number[]; v: number[]; leaf: number[]; nl: number[] };
export type EvalBooster = { features: string[]; base: number; trees: EvalTree[] };
export type EvalRow = [number, number, number, number];
export type EvalTested = { n: number; auc: number; mace: number; worst: number; logloss: number; base_logloss?: number; mean_p: number; mean_y: number };
export type EvalModel = EvalBooster & {
  v: number;
  set: string;
  /** 'set': trained on this set's own replays; 'general': trained on other sets (checked on sets it never saw). */
  kind: 'set' | 'general';
  quality: boolean;
  trainedOn: string[];
  cards: Record<string, EvalRow>;
  byName?: Record<string, EvalRow>;
  tested?: EvalTested | Record<string, EvalTested>;
};

/** Minimal replay shapes (same as the overlay's core/replay.ts v2 and the site's lib/replay.ts). */
type Obj = { i: number; g: number; c: 0 | 1; f?: number };
type Frame = { n: number; a: 0 | 1; l: [number, number]; bf: Obj[]; h: [number, number][]; oh: number[]; e: { k: string; w?: 0 | 1 }[] };
const F_LAND = 64;
const F_CREATURE = 128;
const F_ABILITY = 32;
const BASIC_NAMES = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
/** Arena basic land ids missing from card lists (same list as the overlay's mulligan reader). */
export const KNOWN_BASICS = new Set([106895, 106897, 106899, 106901, 106903, 106531, 106533, 96180, 96182, 96185, 96188, 96191]);

export type EvalCtx = { model: EvalModel; names?: Record<string, string> };

function row(ctx: EvalCtx, id: number): EvalRow | null {
  const r = ctx.model.cards[String(id)];
  if (r) return r;
  const name = ctx.names?.[String(id)];
  if (name && ctx.model.byName) return ctx.model.byName[name] ?? ctx.model.byName[name.split(' // ')[0]] ?? null;
  return null;
}
const isBasic = (ctx: EvalCtx, id: number) => KNOWN_BASICS.has(id) || BASIC_NAMES.has(ctx.names?.[String(id)] ?? '');

/** Deck inputs from your 40 (Arena ids). Cards not in the table are left out, basics count as lands. */
export function deckInputs(ctx: EvalCtx, deck: number[]): { deck_q: number; deck_lands: number } {
  let lands = 0;
  let q = 0;
  let spells = 0;
  for (const id of deck) {
    const r = row(ctx, id);
    if ((r && r[3]) || (!r && isBasic(ctx, id))) lands++;
    else if (r) {
      q += r[0];
      spells++;
    }
  }
  return { deck_q: spells ? q / spells : 0, deck_lands: lands };
}

export type Board = Record<string, number>;

/** The derived inputs (same formulas as eval_live.py derive). */
export function derive(c: Board): Board {
  return {
    ...c,
    life_diff: c.life_u - c.life_o, hand_diff: c.hand_u - c.hand_o, land_diff: c.lands_u - c.lands_o,
    pow_diff: c.pow_u - c.pow_o, tou_diff: c.tou_u - c.tou_o, cre_diff: c.cre_u - c.cre_o, creq_diff: c.creq_u - c.creq_o,
    clock_u: c.life_o / Math.max(c.pow_u, 1), clock_o: c.life_u / Math.max(c.pow_o, 1),
  };
}

/** The board inputs for one moment (any frame; the model was trained on end-of-turn moments). */
export function boardInputs(ctx: EvalCtx, f: Frame, onPlay: boolean, deck: { deck_q: number; deck_lands: number }, mulligans: number): Board {
  const c: Board = {
    t: Math.ceil(f.n / 2), side: f.a, on_play: onPlay ? 1 : 0, life_u: f.l[0], life_o: f.l[1], hand_u: f.h.length, hand_o: f.oh.length,
    hand_q_u: 0, lands_u: 0, lands_o: 0, cre_u: 0, cre_o: 0, pow_u: 0, pow_o: 0, tou_u: 0, tou_o: 0, creq_u: 0, creq_o: 0,
    nonc_u: 0, nonc_o: 0, noncq_u: 0, noncq_o: 0, deck_q: deck.deck_q, deck_lands: deck.deck_lands, mull_u: mulligans,
  };
  for (const [, g] of f.h) c.hand_q_u += row(ctx, g)?.[0] ?? 0;
  for (const o of f.bf) {
    const fl = o.f ?? 0;
    if (fl & F_ABILITY) continue;
    const s = o.c === 0 ? 'u' : 'o';
    const r = row(ctx, o.g);
    if (fl & F_CREATURE) {
      c[`cre_${s}`]++;
      c[`pow_${s}`] += r?.[1] ?? 0;
      c[`tou_${s}`] += r?.[2] ?? 0;
      c[`creq_${s}`] += r?.[0] ?? 0;
    } else if (fl & F_LAND) c[`lands_${s}`]++;
    else {
      c[`nonc_${s}`]++;
      c[`noncq_${s}`] += r?.[0] ?? 0;
    }
  }
  return derive(c);
}

export function vector(b: EvalBooster, x: Board): number[] {
  return b.features.map((n) => x[n] ?? NaN);
}

/** Win chance (0-1) for one input vector, in the model's feature order. */
export function predictVec(b: EvalBooster, x: number[]): number {
  let raw = b.base;
  for (const t of b.trees) {
    let i = 0;
    while (!t.leaf[i]) {
      const v = x[t.f[i]];
      i = Number.isNaN(v) ? (t.nl[i] ? t.l[i] : t.r[i]) : v <= t.t[i] ? t.l[i] : t.r[i];
    }
    raw += t.v[i];
  }
  return 1 / (1 + Math.exp(-raw));
}

export const predict = (b: EvalBooster, x: Board) => predictVec(b, vector(b, x));

/** One point of the win-chance line: the end of a turn. at = the frame index of that moment. */
export type EvalPoint = { n: number; a: 0 | 1; at: number; p: number; x: Board };

/** Win chance at the end of every finished turn of a replay (the turn that ended the game has no point, as in training). */
export function winLine(ctx: EvalCtx, frames: Frame[], deck: number[]): EvalPoint[] {
  const first = frames.find((f) => f.n >= 1);
  if (!first) return [];
  const onPlay = first.a === 0;
  const d = deckInputs(ctx, deck);
  const offered = frames.reduce((s, f) => s + f.e.filter((e) => e.k === 'mulligan' && e.w === 0).length, 0);
  const mull = Math.max(0, offered - 1);
  const out: EvalPoint[] = [];
  for (let i = 0; i < frames.length - 1; i++) {
    const f = frames[i];
    if (f.n < 1 || frames[i + 1].n === f.n) continue;
    if (f.l[0] <= 0 || f.l[1] <= 0) continue;
    const x = boardInputs(ctx, f, onPlay, d, mull);
    out.push({ n: f.n, a: f.a, at: i, p: predict(ctx.model, x), x });
  }
  return out;
}

/** Threats: how much your win chance would rise if each enemy creature were gone (same model, counterfactual). */
export function threats(ctx: EvalCtx, f: Frame, x: Board): { i: number; g: number; swing: number }[] {
  const now = predict(ctx.model, x);
  return f.bf
    .filter((o) => o.c === 1 && (o.f ?? 0) & F_CREATURE && !((o.f ?? 0) & F_ABILITY))
    .map((o) => {
      const r = row(ctx, o.g);
      const cf = derive({ ...x, cre_o: x.cre_o - 1, pow_o: x.pow_o - (r?.[1] ?? 0), tou_o: x.tou_o - (r?.[2] ?? 0), creq_o: x.creq_o - (r?.[0] ?? 0) });
      return { i: o.i, g: o.g, swing: predict(ctx.model, cf) - now };
    })
    .sort((a, b) => b.swing - a.swing);
}

const cache = new Map<string, Promise<EvalModel | null>>();

/** The set's model, or null (no model for this set yet). base = the site root that holds sets/ (ends with a slash). */
export function loadEval(set: string, base = '/'): Promise<EvalModel | null> {
  if (!cache.has(set)) {
    const get = (p: string) => fetch(`${base}sets/${p}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    cache.set(
      set,
      get(`${set}-eval.json`).then(async (m) => {
        if (!m) return null;
        if (m.model) {
          const g = await get(m.model);
          if (!g) return null;
          return { ...g, ...m, features: g.features, base: g.base, trees: g.trees, tested: g.tested, trainedOn: g.trainedOn } as EvalModel;
        }
        return m as EvalModel;
      }),
    );
  }
  return cache.get(set)!;
}
