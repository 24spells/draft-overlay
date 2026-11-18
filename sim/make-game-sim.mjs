// A simulated in-game state for the preview (2026-11-19, in-game panel): runs the live board reader over a
// recorded Arena log and keeps one board per half-turn (each player's main phase), plus card images.
//   node sim/make-game-sim.mjs <Player log or .log.gz> [SET] [game number in the log, default the longest]
//   -> sim-data/game-<SET>.json   (sim-data/ is not committed: it holds a real game)
// Then: node sim/serve.mjs, open http://127.0.0.1:5199/sim/index.html?set=TDM&game=1&step=10
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readBoards } from '../core/board-live.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const file = process.argv[2];
if (!file) throw new Error('usage: node sim/make-game-sim.mjs <log> [SET] [game]');
const raw = readFileSync(file);
const text = file.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
const want = process.argv[3]?.toUpperCase() ?? null;
const games = [...readBoards(text).values()].filter((states) => !want || states.at(-1).set === want);
if (!games.length) throw new Error(`no ${want ?? ''} games in that log`);
const pick = process.argv[4] ? games[Number(process.argv[4]) - 1] : games.sort((a, b) => b.at(-1).turn - a.at(-1).turn)[0];
const set = pick.at(-1).set;
// One board per half-turn: the last state of each turn's first main phase (cards have been played), and the
// end-of-game state.
const keep = [];
for (let i = 0; i < pick.length; i++) {
  const s = pick[i];
  const next = pick[i + 1];
  if (s.turn < 1) continue;
  if (s.step === 'Main1' && (!next || next.turn !== s.turn || next.step !== 'Main1')) keep.push(s);
}
// The preview shows no game ids.
const states = keep.map((s) => ({ ...s, gameId: 'sim' }));
const trainer = JSON.parse(readFileSync(path.resolve(ROOT, `../draft-trainer/public/sets/${set}.json`), 'utf8'));
const images = {};
for (const c of trainer.cards) if (c.image) images[c.name] = c.image;
mkdirSync(path.join(ROOT, 'sim-data'), { recursive: true });
writeFileSync(path.join(ROOT, 'sim-data', `game-${set}.json`), JSON.stringify({ set, states, images }));
console.log(`${set}: ${states.length} boards (turns ${states[0]?.turn}-${states.at(-1)?.turn}), ${Object.keys(images).length} images -> sim-data/game-${set}.json`);
