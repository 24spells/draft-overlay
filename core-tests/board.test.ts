// The live board reader (core/board-live.ts) and the in-game numbers (core/game-info.ts, core/eval-live.ts).
// Fixture: one recorded TDM Premier Draft game (Arena game-engine lines only; match id replaced, no names).
// Optional: every archived log on this PC (%APPDATA%/Draft Overlay/arena-logs), skipped when absent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createBoardWatcher, isOfficialEvent, manaColors, readBoards, type BoardState } from '../core/board-live.ts';
import { readReplays } from '../core/replay.ts';
import { atLeastOne, drawOdds, likelyTricks, openMana, payable, pips, type GameCard } from '../core/game-info.ts';
import { gihQuality, liveInputs, liveThreats, liveWinChance } from '../core/eval-live.ts';
import type { EvalModel } from '../core/eval-model.ts';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'game-tdm.log.gz');
const text = gunzipSync(readFileSync(FIXTURE)).toString('utf8');
const libraryTotal = (s: BoardState) => Object.values(s.remaining).reduce((a, b) => a + b, 0);

test('board: one recorded game, read live line by line', () => {
  const games = readBoards(text);
  assert.equal(games.size, 1);
  const states = [...games.values()][0];
  const last = states[states.length - 1];
  assert.equal(last.set, 'TDM');
  assert.equal(last.event, 'PremierDraft_TDM_20261113');
  assert.equal(last.official, false);
  assert.equal(last.over, true);
  assert.equal(last.result, 'win');
  assert.equal(last.deck.length, 40);
  assert.equal(last.onPlay, true);
  // Every state during play: what is left by the deck list matches Arena's library count.
  for (const s of states) if (s.turn >= 1 && !s.over) assert.equal(libraryTotal(s), s.library[0], `turn ${s.turn}`);
  // Turn order and life only move forward / stay sane.
  let turn = 0;
  for (const s of states) {
    assert.ok(s.turn >= turn);
    turn = s.turn;
    assert.ok(s.library[0] >= 0 && s.library[1] >= 0);
  }
});

test('board: agrees with the replay recorder at the end of the game', () => {
  const last = [...readBoards(text).values()][0].at(-1)!;
  const rep = [...readReplays(text).values()][0];
  const f = rep.frames.at(-1)!;
  assert.deepEqual(last.life, f.l);
  assert.deepEqual(last.library, f.lib);
  assert.equal(last.hand.length, f.h.length);
  assert.equal(last.oppHand, f.oh.length);
  assert.deepEqual(last.battlefield.map((c) => c.i).sort(), f.bf.filter((o) => !((o.f ?? 0) & 32)).map((o) => o.i).sort());
  const tapped = new Set(f.bf.filter((o) => (o.f ?? 0) & 1).map((o) => o.i));
  for (const c of last.battlefield) assert.equal(c.tapped, tapped.has(c.i));
});

test('board: a new game (ConnectResp) clears the old board until it starts', () => {
  const w = createBoardWatcher();
  for (const line of text.split('\n')) w.feed(line);
  assert.ok(w.snapshot());
  w.feed(JSON.stringify({ greToClientEvent: { greToClientMessages: [{ type: 'GREMessageType_ConnectResp', systemSeatIds: [2], connectResp: { deckMessage: { deckCards: [1, 2, 3] } } }] } }));
  assert.equal(w.snapshot(), null);
});

test('official events blank the panels; ladder and draft events do not', () => {
  for (const e of ['Qualifier_PlayIn_TDM_20261201', 'QualifierWeekend_Day1_TDM', 'Arena_Championship_13', 'ArenaChampionship_Day2', 'ArenaLimitedChampionship_Draft', 'ArenaOpen_Day1_Draft_TDM', 'Some_Tournament_Event', 'PremierPlay_Test'])
    assert.equal(isOfficialEvent(e), true, e);
  for (const e of ['PremierDraft_TDM_20261113', 'QuickDraft_TRK_20261110', 'TradDraft_FRA_20261001', 'Sealed_TDM_20261113', 'Ladder', 'Play', 'Traditional_Ladder', 'ColorChallenge_Node5_B', 'Spark_Alchemy_Ladder', 'DualColorPrecons', null])
    assert.equal(isOfficialEvent(e), false, String(e));
});

test('hypergeometric: at least one hit', () => {
  assert.equal(atLeastOne(30, 0, 2), 0);
  assert.equal(atLeastOne(30, 30, 1), 1);
  assert.ok(Math.abs(atLeastOne(30, 12, 1) - 12 / 30) < 1e-12);
  assert.ok(Math.abs(atLeastOne(30, 12, 2) - (1 - (18 / 30) * (17 / 29))) < 1e-12);
  assert.equal(atLeastOne(2, 1, 2), 1);
});

test('mana: colors from land types and text; pips and paying', () => {
  assert.deepEqual(manaColors(['Forest']), ['G']);
  assert.deepEqual(manaColors(['Plains', 'Island']), ['W', 'U']);
  assert.deepEqual(manaColors([], '{T}: Add {B} or {R}.'), ['B', 'R']);
  assert.deepEqual(manaColors([], '{T}: Add one mana of any color.'), ['W', 'U', 'B', 'R', 'G']);
  assert.deepEqual(manaColors([], '{T}: Add {C}.'), ['C']);
  assert.deepEqual(pips('{1}{W}{W}').need, { W: 2 });
  assert.deepEqual(pips('{2}{G/U}').hybrid, [['G', 'U']]);
  const open = { lands: 3, untapped: 3, colors: { W: 2, B: 1 }, sources: [] as never[], shown: ['W', 'B'] };
  assert.equal(payable('{1}{W}{W}', 3, open), true);
  assert.equal(payable('{B}{B}', 2, open), false);
  assert.equal(payable('{3}{W}', 4, open), false);
});

/** A lookup from the fixture's own log types (no set files in the test). */
function logLookup(s: BoardState) {
  return (id: number): GameCard | null => {
    const c = s.cards[String(id)];
    if (!c) return null;
    return { name: `#${id}`, land: c.types.includes('Land'), creature: c.types.includes('Creature'), instant: c.types.includes('Instant'), mv: 1, cost: null, colors: c.colors, text: null, removal: false, played: id, q: 0 };
  };
}

test('draw odds and open mana from a mid-game board', () => {
  const states = [...readBoards(text).values()][0].filter((s) => s.turn >= 5 && !s.over);
  const s = states[0];
  const odds = drawOdds(s, logLookup(s));
  assert.equal(odds.library, s.library[0]);
  assert.equal(odds.known, s.library[0]);
  const land = odds.rows.find((r) => r.key === 'land')!;
  const spell = odds.rows.find((r) => r.key === 'spell')!;
  // Every remaining card is a land or a spell once the log has shown each card id (unknown ones count as neither).
  assert.equal(land.k + spell.k + odds.unknown, odds.library);
  assert.ok(land.p2 >= land.p1);
  assert.equal(odds.list.reduce((t, c) => t + c.n, 0), odds.known);
  const mana = openMana(s, logLookup(s));
  assert.equal(mana.lands, s.battlefield.filter((c) => c.c === 1 && c.land).length);
  assert.equal(mana.untapped, s.battlefield.filter((c) => c.c === 1 && c.land && !c.tapped).length);
});

test('likely tricks: only instants in their colors at their open mana, most played first', () => {
  const s = [...readBoards(text).values()][0].filter((x) => x.turn >= 5 && !x.over)[0];
  const open = { lands: 3, untapped: 2, colors: { G: 2 }, sources: [] as never[], shown: ['G'] };
  const card = (name: string, cost: string, mv: number, colors: string[], played: number, instant = true): GameCard => ({ name, land: false, creature: !instant, instant, mv, cost, colors, text: null, removal: false, played, q: 0 });
  const list = likelyTricks(s, open, [
    [1, card('Giant Growth', '{G}', 1, ['G'], 500)],
    [2, card('Big Growth', '{2}{G}', 3, ['G'], 900)],
    [3, card('Shock', '{R}', 1, ['R'], 999)],
    [4, card('Bear', '{1}{G}', 2, ['G'], 999, false)],
    [5, card('Pounce', '{1}{G}', 2, ['G'], 800)],
  ]);
  assert.deepEqual(list.map((t) => t.name), ['Pounce', 'Giant Growth']);
});

test('eval adapter (not shown in games): the live board through the site evaluator', () => {
  const s = [...readBoards(text).values()][0].filter((x) => x.turn >= 8 && !x.over)[0];
  // A one-split toy model on cre_diff: more creatures than the opponent = higher.
  const model = {
    v: 1, set: 'TDM', kind: 'set', quality: true, trainedOn: [], cards: {},
    features: ['cre_diff', 'life_diff'], base: 0,
    trees: [{ f: [0, 0, 0], t: [0, 0, 0], l: [1, 0, 0], r: [2, 0, 0], v: [0, -0.5, 0.5], leaf: [0, 1, 1], nl: [0, 0, 0] }],
  } as unknown as EvalModel;
  const x = liveInputs(model, s);
  assert.equal(x.life_u, s.life[0]);
  assert.equal(x.t, Math.ceil(s.turn / 2));
  assert.equal(x.cre_o, s.battlefield.filter((c) => c.c === 1 && c.creature).length);
  assert.equal(x.lands_u, s.battlefield.filter((c) => c.c === 0 && c.land && !c.creature).length);
  const p = liveWinChance(model, s);
  assert.ok(p > 0 && p < 1);
  const t = liveThreats(model, s);
  assert.equal(t.length, x.cre_o);
  for (const th of t) assert.ok(th.swing >= 0);
  assert.equal(gihQuality(0, 0.55), 0);
  assert.ok(gihQuality([0, 0, 0, 0, 1000, 650, 0, 0, 0, 0], 0.55) > 0);
});

const ARCHIVE = path.join(process.env.APPDATA ?? '', 'Draft Overlay', 'arena-logs');
test('board: every archived log on this PC keeps the library count (deck minus seen)', { skip: !existsSync(ARCHIVE) }, () => {
  let checked = 0;
  let off = 0;
  for (const name of readdirSync(ARCHIVE).filter((n) => n.endsWith('.log.gz'))) {
    const log = gunzipSync(readFileSync(path.join(ARCHIVE, name))).toString('utf8');
    for (const states of readBoards(log).values()) {
      for (const s of states) {
        if (s.turn < 1 || s.over || !s.deck.length) continue;
        checked++;
        if (Math.abs(libraryTotal(s) - s.library[0]) > 1) off++;
      }
    }
  }
  // A card that changes form can leave the deck list one card off for a while; more than that is a bug.
  assert.equal(off, 0, `${off} of ${checked} states more than one card off`);
});
