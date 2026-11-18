// Win chance and threats from the LIVE board: an adapter from core/board-live.ts to the site's evaluator
// (core/eval-model.ts, copied from draft-trainer/src/lib/eval-model.ts, models at sets/<SET>-eval.json).
//
// NOT SHOWN DURING GAMES. Policy check 2026-11-19 (research/draft/overnight-2026-11-19b/ground-rules.md): a
// live win chance or a threat ranking reads as strategy advice (Digital IPG, Outside Assistance), so the
// overlay has no setting that shows them in a game; they live in the site's after-game review. This file
// stays so the same board reading can be tested against the site, and for any future after-game use.
//
// Also: gihQuality, the 17Lands card quality the in-game panel's card facts carry (same formula as the model's).

import { boardInputs, deckInputs, predict, threats as frameThreats, type Board, type EvalModel } from './eval-model.ts';
import type { BoardState } from './board-live.ts';

const F_LAND = 64;
const F_CREATURE = 128;

/** The live board in the replay frame shape the site's evaluator reads. */
export function boardFrame(s: BoardState) {
  return {
    n: s.turn,
    a: s.active,
    l: [s.life[0], s.life[1]] as [number, number],
    bf: s.battlefield.map((c) => ({ i: c.i, g: c.g, c: c.c, f: (c.land ? F_LAND : 0) | (c.creature ? F_CREATURE : 0) })),
    h: s.hand.map((c): [number, number] => [c.i, c.g]),
    oh: Array.from({ length: s.oppHand }, (_, i) => i),
    e: [] as { k: string; w?: 0 | 1 }[],
  };
}

/** The model's inputs for the board right now. names: Arena id -> card name (for sets keyed by name). */
export function liveInputs(model: EvalModel, s: BoardState, names?: Record<string, string>): Board {
  const ctx = { model, names };
  return boardInputs(ctx, boardFrame(s), Boolean(s.onPlay), deckInputs(ctx, s.deck), s.mulligans[0]);
}

export function liveWinChance(model: EvalModel, s: BoardState, names?: Record<string, string>): number {
  return predict(model, liveInputs(model, s, names));
}

/** Per enemy creature: the change in win chance if it were gone (model counterfactual), biggest first. */
export function liveThreats(model: EvalModel, s: BoardState, names?: Record<string, string>) {
  return frameThreats({ model, names }, boardFrame(s), liveInputs(model, s, names));
}

/** 17Lands-style card quality from the overlay's stats: GIH win rate shrunk toward the set mean by k games,
 *  minus the set mean, in points (statcast CardBook.q, eval-model.ts card quality). */
export function gihQuality(block: number[] | 0 | undefined, setMean: number, k = 200): number {
  if (!block || !(block[4] > 0)) return 0;
  const rate = (block[5] + k * setMean) / (block[4] + k);
  return (rate - setMean) * 100;
}
