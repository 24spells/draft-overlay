// The in-game panel (2026-11-19, test build): information during a game, never advice.
//   Draw odds: your next draw, and the chance of at least one land / spell / creature / removal in 1 and 2
//   draws, from what is left in your library (your submitted deck minus every card of yours the game has
//   shown); the exact cards left on demand.
//   Opponent's open mana: untapped lands, the colors they can make, total.
//   Likely tricks (off by default): instants and flash cards in the set that fit the opponent's shown colors
//   and open mana, most played first (17Lands games played). A list of what the mana allows, not a read.
// Blank in official / tournament events (core/board-live.ts OFFICIAL_EVENT). Win chance and threat ranking
// are NOT shown in games (policy check 2026-11-19); their code (core/eval-live.ts) is for after-game review.
// Every section can be switched off in Settings > In games; the whole panel too.

import type { BoardState } from '../core/board-live.ts';
import { drawOdds, likelyTricks, openMana, type CardLookup, type GameCard } from '../core/game-info.ts';
import { gihQuality } from '../core/eval-live.ts';
import { tagRoles, type Role } from '../coach/roles.ts';
import type { OverlayApi, SetStats } from '../core/types.ts';

export type GamePanelSettings = {
  gamePanel: boolean;
  gameDraw: boolean;
  gameMana: boolean;
  gameTricks: boolean;
  gameFolded: boolean;
  gameList: boolean;
};

export const GAME_DEFAULTS: GamePanelSettings = {
  // Off by default in 0.3.19 (2026-12-05): the board reader is still more than a card off in a few
  // archived games (core-tests/board.test.ts). Players can switch it on in settings.
  gamePanel: false,
  gameDraw: true,
  gameMana: true,
  gameTricks: false,
  gameFolded: false,
  gameList: false,
};

/** Shown in the panel's header while this is a test build (Ken's PC only). */
export const GAME_PANEL_BUILD = 'test';

type SetCard = { name: string; cost?: string | null; mv?: number; colors?: string[]; type?: string; text?: string; pt?: string | null };
type SetFacts = { set: string; lookup: CardLookup; all: [number, GameCard][]; roles: boolean };

const REMOVAL: Role[] = ['removal', 'sweeper'];
const PIP_FILL: Record<string, string> = { W: '#f3ecc8', U: '#6fb3e6', B: '#a99fa2', R: '#ef8a6b', G: '#73c48a', C: '#c9c4bd' };
const pct = (p: number) => `${Math.round(p * 100)}%`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pip(color: string, count?: number): HTMLElement {
  const p = el('span', 'gp-pip', count && count > 1 ? `${color}${count}` : color);
  p.style.background = PIP_FILL[color] ?? '#999';
  return p;
}

/** Card facts for a set from what the overlay already downloads: 17Lands stats (names, games played, GIH)
 *  and the 24spells set file (cost, type, text; roles read from the text the same way the site does). */
async function loadSetFacts(api: OverlayApi, set: string, ids: number[]): Promise<SetFacts | null> {
  const [loaded, coach] = await Promise.all([
    api.getSetStats(set, 'PremierDraft', ids).catch((): null => null),
    api.getCoachData ? api.getCoachData(set).catch((): null => null) : Promise.resolve(null),
  ]);
  const stats: SetStats | undefined = loaded?.stats;
  if (!stats) return null;
  const file = (coach?.set ?? null) as { cards?: SetCard[] } | null;
  const byName = new Map<string, SetCard>((file?.cards ?? []).map((c) => [c.name, c]));
  const loose = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const byLoose = new Map([...byName].map(([n, c]) => [loose(n), c]));
  const find = (name: string) => byName.get(name) ?? byName.get(name.split(' // ')[0]) ?? byLoose.get(loose(name)) ?? byLoose.get(loose(name.split(' // ')[0]));
  const group = stats.groups['ALL|all'];
  const mean = group && group.games ? group.wins / group.games : 0.55;
  const facts = new Map<number, GameCard>();
  for (const [key, meta] of Object.entries(stats.cards)) {
    const id = Number(key);
    const sc = find(meta.name);
    const type = (sc?.type ?? '').split('//')[0];
    const text = sc?.text ?? null;
    const block = meta.n >= 0 && group ? group.blocks[meta.n] : 0;
    let removal: boolean | null = null;
    if (sc) {
      try {
        removal = tagRoles({ name: sc.name, type: sc.type ?? '', text: sc.text ?? '', pt: sc.pt ?? null }).some((r) => REMOVAL.includes(r.role));
      } catch {
        removal = null;
      }
    }
    facts.set(id, {
      name: meta.name,
      land: sc ? /\bLand\b/.test(type) && !/Creature/.test(type) : meta.isLand,
      creature: sc ? /Creature/.test(type) : false,
      instant: sc ? /Instant/.test(type) || /(?:^|\n)Flash\b/.test(text ?? '') : false,
      mv: sc?.mv ?? meta.manaValue ?? 0,
      cost: sc?.cost ?? null,
      colors: sc?.colors ?? [...(meta.castColor ?? meta.color ?? '')].filter((c) => 'WUBRG'.includes(c)),
      text,
      removal: meta.isLand ? false : removal,
      played: block ? block[6] ?? null : null,
      q: gihQuality(block, mean),
    });
  }
  return { set, lookup: (id) => facts.get(id) ?? null, all: [...facts], roles: byName.size > 0 };
}

export function createGamePanel(api: OverlayApi, settings: GamePanelSettings, save: () => void, onLayout: () => void) {
  const root = el('section', 'game-panel');
  root.hidden = true;
  let state: BoardState | null = null;
  let facts: SetFacts | null = null;
  let factsFor = '';
  let loading: Promise<void> | null = null;

  function ensureFacts(s: BoardState): void {
    const set = s.set;
    if (!set || set === factsFor || loading) return;
    loading = loadSetFacts(api, set, [...s.deck, ...s.battlefield.map((c) => c.g)])
      .then((f) => {
        facts = f;
        factsFor = set;
      })
      .catch(() => {
        facts = null;
      })
      .finally(() => {
        loading = null;
        render();
      });
  }

  const noFacts: CardLookup = () => null;

  function header(s: BoardState, summary: string): HTMLElement {
    const head = el('button', 'gp-head');
    head.type = 'button';
    head.title = settings.gameFolded ? 'Open the in-game panel' : 'Fold the in-game panel';
    const left = el('span', 'gp-title');
    left.append(el('span', 'gp-arrow', settings.gameFolded ? '▸' : '▾'), el('span', undefined, 'In game'));
    if (s.set) left.append(el('span', 'gp-chip', s.set));
    if (GAME_PANEL_BUILD) left.append(el('span', 'gp-test', GAME_PANEL_BUILD));
    head.append(left);
    if (settings.gameFolded) head.append(el('span', 'gp-summary', summary));
    head.addEventListener('click', () => {
      settings.gameFolded = !settings.gameFolded;
      save();
      render();
    });
    return head;
  }

  function render(): void {
    const s = state;
    // Nothing outside a game, before turn 1 (the mulligan plate has that moment), after it ends, or in an
    // official event; nothing when every section is off.
    const anyOn = settings.gameDraw || settings.gameMana || settings.gameTricks;
    if (!s || !settings.gamePanel || !anyOn || s.official || s.over || s.turn < 1) {
      if (!root.hidden) {
        root.hidden = true;
        onLayout();
      }
      return;
    }
    ensureFacts(s);
    const lookup = facts && facts.set === s.set ? facts.lookup : noFacts;
    root.replaceChildren();
    const odds = drawOdds(s, lookup);
    const mana = openMana(s, lookup);
    const landRow = odds.rows.find((r) => r.key === 'land');
    const summary = [
      settings.gameDraw && landRow ? `Land ${pct(landRow.p1)}` : '',
      settings.gameMana ? `Opp ${mana.untapped} open` : '',
    ].filter(Boolean).join(' · ');
    root.append(header(s, summary));
    if (settings.gameFolded) {
      root.hidden = false;
      onLayout();
      return;
    }

    if (settings.gameDraw) {
      const sec = el('div', 'gp-section');
      sec.append(el('div', 'gp-label', 'Your draws'));
      const next = el('div', 'gp-next');
      const spellRow = odds.rows.find((r) => r.key === 'spell');
      next.append(el('span', undefined, 'Next'), el('b', undefined, landRow ? `Land ${pct(landRow.p1)}` : '-'), el('b', undefined, spellRow ? `Spell ${pct(spellRow.p1)}` : '-'));
      const table = el('table', 'gp-table');
      const thead = el('tr');
      thead.append(el('th', undefined, 'At least one'), el('th', undefined, 'In 1'), el('th', undefined, 'In 2'));
      table.append(thead);
      for (const r of odds.rows) {
        const tr = el('tr');
        const name = el('td');
        name.append(el('span', undefined, r.label), el('small', undefined, ` ${r.k} left`));
        tr.append(name, el('td', undefined, pct(r.p1)), el('td', undefined, pct(r.p2)));
        table.append(tr);
      }
      if (odds.noRoles) {
        const tr = el('tr', 'gp-dim');
        const td = el('td', undefined, 'Removal');
        const why = el('td', undefined, 'no card roles for this set yet');
        why.colSpan = 2;
        tr.append(td, why);
        table.append(tr);
      }
      sec.append(next, table);
      const notes: string[] = [`${odds.library} cards in your library`];
      if (odds.known !== odds.library) notes.push(`the deck list accounts for ${odds.known}`);
      if (odds.unknown) notes.push(`${odds.unknown} not in the card data`);
      sec.append(el('div', 'gp-note', `${notes.join('; ')}. Assumes a shuffled library.`));

      const more = el('button', 'gp-more', `${settings.gameList ? '▾' : '▸'} Cards left (${odds.known})`);
      more.type = 'button';
      more.addEventListener('click', () => {
        settings.gameList = !settings.gameList;
        save();
        render();
      });
      sec.append(more);
      if (settings.gameList) {
        const list = el('div', 'gp-list');
        let group = '';
        for (const c of odds.list) {
          if (c.group !== group) {
            group = c.group;
            const n = odds.list.filter((x) => x.group === group).reduce((t, x) => t + x.n, 0);
            list.append(el('div', 'gp-group', `${group} (${n})`));
          }
          const row = el('div', 'gp-card');
          row.append(el('span', 'gp-count', `${c.n}`), el('span', 'gp-name', c.name));
          list.append(row);
        }
        sec.append(list);
      }
      root.append(sec);
    }

    if (settings.gameMana) {
      const sec = el('div', 'gp-section');
      sec.append(el('div', 'gp-label', "Opponent's open mana"));
      const line = el('div', 'gp-mana');
      line.append(el('b', 'gp-big', String(mana.untapped)), el('span', undefined, ` untapped of ${mana.lands} land${mana.lands === 1 ? '' : 's'}`));
      const pips = el('div', 'gp-pips');
      const order = ['W', 'U', 'B', 'R', 'G', 'C'];
      for (const c of order) if (mana.colors[c]) pips.append(pip(c, mana.colors[c]));
      const unknownLands = mana.sources.filter((x) => !x.tapped && !x.colors.length).length;
      if (unknownLands) pips.append(el('span', 'gp-dim', ` +${unknownLands} unknown`));
      if (!mana.untapped) pips.append(el('span', 'gp-dim', 'none open'));
      sec.append(line, pips);
      sec.append(el('div', 'gp-note', `Lands only. ${mana.shown.length ? `Colors shown so far: ${mana.shown.join(' ')}.` : 'No colors shown yet.'} Opponent's hand: ${s.oppHand}.`));
      root.append(sec);
    }

    if (settings.gameTricks) {
      const sec = el('div', 'gp-section');
      sec.append(el('div', 'gp-label', 'Instants and flash in their colors'));
      const all = facts && facts.set === s.set ? facts.all : [];
      const tricks = likelyTricks(s, mana, all);
      if (!all.length) sec.append(el('div', 'gp-note', `No card list for ${s.set ?? 'this set'} yet.`));
      else if (!tricks.length) sec.append(el('div', 'gp-note', mana.untapped ? 'None in the set at their colors and open mana.' : 'No open mana.'));
      for (const t of tricks) {
        const row = el('div', 'gp-card');
        row.append(el('span', 'gp-count', String(t.mv)), el('span', 'gp-name', t.name));
        if (t.played !== null) row.append(el('small', 'gp-played', `${Math.round(t.played / 1000)}k games`));
        sec.append(row);
      }
      sec.append(el('div', 'gp-note', `Cards in the set at ${mana.shown.join('') || '?'} and ${mana.untapped} open mana, most played first (17Lands games played). What the mana allows, not what they hold.`));
      root.append(sec);
    }

    root.append(el('div', 'gp-foot', 'Information only. Turn sections off in Settings > In games.'));
    root.hidden = false;
    onLayout();
  }

  return {
    el: root,
    update(next: BoardState | null): void {
      state = next;
      render();
    },
    render,
  };
}
