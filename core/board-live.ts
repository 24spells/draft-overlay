// Live board reader (2026-11-19, in-game panels): the game as it stands right now, from Arena's log.
// Fed one Player.log line at a time (log reading only, like mull-live.ts). Arena's game engine sends the
// game as a stream of state messages (changed objects, zones, players, the turn); this keeps the latest
// copy of each and hands out a snapshot for the overlay's in-game panel: both battlefields with
// power/toughness/tapped, your hand, library sizes, what is left in your library (your submitted deck
// minus every card of yours the game has shown), graveyards, exile, life, turn, whose turn, mulligans.
//
// Same message handling as the replay recorder (core/replay.ts): full states reset, diffs replace whole
// objects, deleted instance ids drop, zones are the truth for where a card is. Pure: no Node, no DOM.
// Card ids and game events only; never player names or account ids.

import { PHASE, STEP } from './replay.ts';
import { OFFICIAL, setFromEvent } from './mull-live.ts';

export const BOARD_VERSION = 1;

/**
 * Official (Premier Play) and other tournament events: the in-game panels show NOTHING in these games
 * (policy check 2026-11-19, research/draft/overnight-2026-11-19b/ground-rules.md: the Digital Infraction
 * Procedure Guide's Outside Assistance rule; live events need the organizer's approval for any tracker).
 * Matched on the event name in the log, loosely, because Wizards names these events per season:
 * Qualifier Play-In, Qualifier Weekend, Arena Championship, Arena Limited Championship, Arena Open, any
 * event whose name says Qualifier / Championship / Tournament / Competitive / Premier Play / Invitational /
 * Showdown / Open, plus Mythic Championship and MCQ from older seasons. Ladder, Premier Draft, Quick Draft,
 * Traditional Draft, Sealed and the like are not matched. A false match only hides the panel.
 */
export const OFFICIAL_EVENT = OFFICIAL;
export const isOfficialEvent = (event: string | null): boolean => Boolean(event && OFFICIAL_EVENT.test(event));

/** One permanent (or a card in your hand). c: 0 yours, 1 the opponent's (controller); o: owner. */
export type BoardCard = {
  i: number;
  g: number;
  c: 0 | 1;
  o: 0 | 1;
  land: boolean;
  creature: boolean;
  token: boolean;
  tapped: boolean;
  sick: boolean;
  attacking: boolean;
  blocking: boolean;
  p?: number;
  t?: number;
  damage?: number;
  /** Basic land types and other subtypes, without the SubType_ prefix (Plains, Forest, Elf...). */
  subtypes: string[];
  /** The card's colors as W/U/B/R/G (lands are usually colorless). */
  colors: string[];
};

/** What the log has said about a card id: its types, from any copy seen (yours or theirs, this game or earlier). */
export type LogCardInfo = { types: string[]; subtypes: string[]; colors: string[]; basic: boolean; p?: number; t?: number };

export type BoardState = {
  v: number;
  gameId: string;
  /** Set code from the event name (PremierDraft_TDM_... -> TDM), or null. */
  set: string | null;
  /** Arena's event name for this match (e.g. PremierDraft_TDM_20261113), or null when the log did not say. */
  event: string | null;
  /** An official / tournament event (isOfficialEvent): the in-game panels blank. */
  official: boolean;
  /** Arena's turn counter (counts both players' turns: 1, 2, 3...). 0 before the first turn. */
  turn: number;
  /** Whose turn: 0 you, 1 the opponent. */
  active: 0 | 1;
  step: string;
  /** Who acts now (priority or a decision): 0 you, 1 the opponent, null unknown. */
  deciding: 0 | 1 | null;
  /** You took the first turn. null until turn 1 starts. */
  onPlay: boolean | null;
  life: [number, number];
  battlefield: BoardCard[];
  hand: BoardCard[];
  oppHand: number;
  library: [number, number];
  graveyard: [number[], number[]];
  exile: [number[], number[]];
  /** Spells and abilities on the stack, top first: card id and who controls it. */
  stack: { g: number; c: 0 | 1; ability: boolean }[];
  /** Your submitted deck (Arena card ids, one entry per copy). */
  deck: number[];
  /** Card id -> copies still in your library: the deck minus every card of yours the game has shown. */
  remaining: Record<string, number>;
  /** Cards of yours outside the library the deck list does not have (a card that changed form, or a card made
   *  during the game). When remaining's total differs from library[0], the panel says so. */
  unmatched: number;
  mulligans: [number, number];
  /** Cards you have drawn this game (after the opening hand). */
  drawn: number;
  over: boolean;
  result: 'win' | 'loss' | 'draw' | null;
  /** Basic lands this log has shown (card id -> W/U/B/R/G), from the cards' own types. Arena's newest basics are in no card list. */
  basics: Record<string, string>;
  /** Types of every card id this log has shown, for library cards the set files do not cover. */
  cards: Record<string, LogCardInfo>;
};

type Obj = Record<string, any>;

const BASIC_COLOR: Record<string, string> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
const CARD_COLOR: Record<string, string> = { CardColor_White: 'W', CardColor_Blue: 'U', CardColor_Black: 'B', CardColor_Red: 'R', CardColor_Green: 'G' };
/** Your cards in these zones are out of the library. Limbo (old instance ids), Revealed (copies) and Pending are not counted. */
const OUT_OF_LIBRARY = new Set(['ZoneType_Hand', 'ZoneType_Battlefield', 'ZoneType_Graveyard', 'ZoneType_Exile', 'ZoneType_Stack', 'ZoneType_Command']);

function jsonFrom(line: string): Obj | null {
  const i = line.indexOf('{');
  if (i < 0) return null;
  try {
    return JSON.parse(line.slice(i));
  } catch {
    return null;
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const stripSub = (s: string) => s.replace('SubType_', '');

/**
 * The colors a land (or other mana source) can make, from its basic land types and, when given, its rules
 * text ("Add {G} or {W}", "Add one mana of any color"). C = colorless. Empty when nothing says.
 */
export function manaColors(subtypes: string[], text?: string | null): string[] {
  const out = new Set<string>();
  for (const s of subtypes) if (BASIC_COLOR[stripSub(s)]) out.add(BASIC_COLOR[stripSub(s)]);
  if (text) {
    for (const m of text.matchAll(/Add ([^.]*?)(?:\.|$)/gm)) {
      const words = m[1];
      if (/any color|any one color|of any type/i.test(words)) ['W', 'U', 'B', 'R', 'G'].forEach((c) => out.add(c));
      for (const sym of words.matchAll(/\{([WUBRGC])\}/g)) out.add(sym[1]);
    }
  }
  return ['W', 'U', 'B', 'R', 'G', 'C'].filter((c) => out.has(c));
}

export function createBoardWatcher() {
  let seat: number | null = null;
  let deck: number[] = [];
  const basics: Record<string, string> = {};
  const cards: Record<string, LogCardInfo> = {};
  const eventOfMatch = new Map<string, string>();
  let matchId: string | null = null;
  let gameId: string | null = null;
  let objects = new Map<number, Obj>();
  let zones = new Map<number, Obj>();
  let life: [number, number] = [20, 20];
  let turn = 0;
  let active: 0 | 1 = 0;
  let step = 'Upkeep';
  let deciding: 0 | 1 | null = null;
  let firstActive: 0 | 1 | null = null;
  let mulligans: [number, number] = [0, 0];
  let drawn = 0;
  let over = false;
  let result: BoardState['result'] = null;
  let changed = false;

  const side = (s: unknown): 0 | 1 => (s === seat ? 0 : 1);

  function learn(o: Obj): void {
    if (o.type !== 'GameObjectType_Card' && o.type !== 'GameObjectType_Token') return;
    const g = num(o.grpId);
    if (!g) return;
    const subtypes = ((o.subtypes ?? []) as string[]).map(stripSub);
    const basic = ((o.superTypes ?? []) as string[]).includes('SuperType_Basic');
    if (basic) {
      const c = subtypes.map((t) => BASIC_COLOR[t]).find(Boolean);
      if (c) basics[String(g)] = c;
    }
    if (o.type === 'GameObjectType_Card' && !cards[String(g)] && (o.cardTypes ?? []).length) {
      cards[String(g)] = {
        types: ((o.cardTypes ?? []) as string[]).map((t) => t.replace('CardType_', '')),
        subtypes,
        colors: ((o.color ?? []) as string[]).map((c) => CARD_COLOR[c]).filter(Boolean),
        basic,
        ...(o.power ? { p: num(o.power.value) ?? 0, t: num(o.toughness?.value) ?? 0 } : {}),
      };
    }
  }

  function resetGame(id: string): void {
    gameId = id;
    objects = new Map();
    zones = new Map();
    life = [20, 20];
    turn = 0;
    active = 0;
    step = 'Upkeep';
    deciding = null;
    firstActive = null;
    mulligans = [0, 0];
    drawn = 0;
    over = false;
    result = null;
  }

  function applyState(gs: Obj): void {
    const info = gs.gameInfo;
    if (info?.matchID && typeof info.gameNumber === 'number') {
      const id = `${info.matchID}-${info.gameNumber}`;
      if (id !== gameId) {
        resetGame(id);
        matchId = info.matchID;
      }
    }
    if (!gameId) return;
    if (gs.type === 'GameStateType_Full') {
      objects = new Map();
      zones = new Map();
    }
    for (const z of (gs.zones ?? []) as Obj[]) zones.set(z.zoneId, z);
    for (const o of (gs.gameObjects ?? []) as Obj[]) {
      objects.set(o.instanceId, o);
      learn(o);
    }
    for (const id of (gs.diffDeletedInstanceIds ?? []) as number[]) objects.delete(id);
    for (const p of (gs.players ?? []) as Obj[]) {
      const s = side(p.systemSeatNumber);
      if (typeof p.lifeTotal === 'number') life[s] = p.lifeTotal;
      // Arena leaves mulliganCount out when it is 0, and sends players only when something changed.
      if (typeof p.mulliganCount === 'number') mulligans[s] = p.mulliganCount;
    }
    const ti = gs.turnInfo;
    if (ti) {
      turn = num(ti.turnNumber) ?? turn;
      if (ti.activePlayer) active = side(ti.activePlayer);
      step = (ti.step && STEP[ti.step]) || (ti.phase && PHASE[ti.phase]) || step;
      const who = ti.decisionPlayer ?? ti.priorityPlayer;
      if (who) deciding = side(who);
      // The player who went first is active on odd turns (works when the log starts mid-game too).
      if (turn >= 1 && ti.activePlayer) firstActive = turn % 2 === 1 ? active : ((1 - active) as 0 | 1);
    }
    for (const a of (gs.annotations ?? []) as Obj[]) {
      if (!(a.type ?? []).includes('AnnotationType_ZoneTransfer')) continue;
      const cat = String(((a.details ?? []) as Obj[]).find((d) => d.key === 'category')?.valueString?.[0] ?? '');
      if (cat !== 'Draw') continue;
      // Draws after the opening hand only: the opening seven come in before turn 1.
      for (const id of (a.affectedIds ?? []) as number[]) if (turn >= 1 && side(objects.get(id)?.ownerSeatId) === 0) drawn++;
    }
    if (info?.stage === 'GameStage_GameOver' && Array.isArray(info.results) && !over) {
      over = true;
      const r = (info.results as Obj[]).find((x) => x.scope === 'MatchScope_Game') ?? info.results[0];
      const players = (gs.players ?? []) as Obj[];
      const mine = players.find((p) => p.systemSeatNumber === seat)?.teamId ?? seat;
      result = r?.result === 'ResultType_Draw' ? 'draw' : r?.winningTeamId === mine ? 'win' : 'loss';
    }
    changed = true;
  }

  function card(id: number): BoardCard | null {
    const o = objects.get(id);
    if (!o || (o.type !== 'GameObjectType_Card' && o.type !== 'GameObjectType_Token')) return null;
    const types: string[] = o.cardTypes ?? [];
    const creature = types.includes('CardType_Creature');
    const b: BoardCard = {
      i: id,
      g: num(o.grpId) ?? 0,
      c: side(o.controllerSeatId ?? o.ownerSeatId),
      o: side(o.ownerSeatId),
      land: types.includes('CardType_Land'),
      creature,
      token: o.type === 'GameObjectType_Token',
      tapped: Boolean(o.isTapped),
      sick: Boolean(o.hasSummoningSickness),
      attacking: o.attackState === 'AttackState_Attacking' || o.attackState === 'AttackState_Declared',
      blocking: o.blockState === 'BlockState_Blocking' || o.blockState === 'BlockState_Declared',
      subtypes: ((o.subtypes ?? []) as string[]).map(stripSub),
      colors: ((o.color ?? []) as string[]).map((c) => CARD_COLOR[c]).filter(Boolean),
    };
    if (creature && o.power) {
      b.p = num(o.power.value) ?? 0;
      b.t = num(o.toughness?.value) ?? 0;
    }
    if (o.damage) b.damage = o.damage;
    return b;
  }

  const zoneOf = (type: string, owner: number | null) => [...zones.values()].find((z) => z.type === type && (owner === null || z.ownerSeatId === owner));
  const idsIn = (z: Obj | undefined): number[] => (z?.objectInstanceIds ?? []) as number[];
  const grpsIn = (z: Obj | undefined): number[] => idsIn(z).map((id) => num(objects.get(id)?.grpId) ?? 0).filter((g) => g > 0);

  function snapshot(): BoardState | null {
    if (!gameId || seat === null) return null;
    const opp = seat === 1 ? 2 : 1;
    const battlefield = idsIn(zoneOf('ZoneType_Battlefield', null)).map(card).filter((x): x is BoardCard => !!x);
    const hand = idsIn(zoneOf('ZoneType_Hand', seat)).map(card).filter((x): x is BoardCard => !!x);
    const exIds = idsIn(zoneOf('ZoneType_Exile', null));
    const exOf = (mine: boolean) => exIds.filter((id) => objects.has(id) && (objects.get(id)!.ownerSeatId === seat) === mine).map((id) => num(objects.get(id)!.grpId) ?? 0).filter((g) => g > 0);
    const stack = idsIn(zoneOf('ZoneType_Stack', null))
      .map((id) => objects.get(id))
      .filter((o): o is Obj => !!o)
      .map((o) => ({ g: (o.type === 'GameObjectType_Ability' ? num(o.objectSourceGrpId) : num(o.grpId)) ?? 0, c: side(o.controllerSeatId ?? o.ownerSeatId), ability: o.type === 'GameObjectType_Ability' }));

    // What is left in the library: the deck minus every card of yours the game shows outside it.
    const left = new Map<number, number>();
    for (const g of deck) left.set(g, (left.get(g) ?? 0) + 1);
    let unmatched = 0;
    for (const z of zones.values()) {
      if (!OUT_OF_LIBRARY.has(z.type)) continue;
      for (const id of idsIn(z)) {
        const o = objects.get(id);
        if (!o || o.type !== 'GameObjectType_Card' || o.ownerSeatId !== seat) continue;
        const g = num(o.grpId) ?? 0;
        const n = left.get(g) ?? 0;
        if (n > 0) left.set(g, n - 1);
        else unmatched++;
      }
    }
    const remaining: Record<string, number> = {};
    for (const [g, n] of left) if (n > 0) remaining[String(g)] = n;

    const event = matchId ? eventOfMatch.get(matchId) ?? null : null;
    return {
      v: BOARD_VERSION,
      gameId,
      set: setFromEvent(event),
      event,
      official: isOfficialEvent(event),
      turn,
      active,
      step,
      deciding,
      onPlay: firstActive === null ? null : firstActive === 0,
      life: [...life],
      battlefield,
      hand,
      oppHand: idsIn(zoneOf('ZoneType_Hand', opp)).length,
      library: [idsIn(zoneOf('ZoneType_Library', seat)).length, idsIn(zoneOf('ZoneType_Library', opp)).length],
      graveyard: [grpsIn(zoneOf('ZoneType_Graveyard', seat)), grpsIn(zoneOf('ZoneType_Graveyard', opp))],
      exile: [exOf(true), exOf(false)],
      stack,
      deck: [...deck],
      remaining,
      unmatched,
      mulligans: [...mulligans],
      drawn,
      over,
      result,
      basics: { ...basics },
      cards: { ...cards },
    };
  }

  return {
    /** One log line. */
    feed(line: string): void {
      if (line.includes('"matchGameRoomStateChangedEvent"')) {
        const room = jsonFrom(line)?.matchGameRoomStateChangedEvent?.gameRoomInfo;
        const id = room?.gameRoomConfig?.matchId;
        const ev = (room?.gameRoomConfig?.reservedPlayers ?? []).map((p: Obj) => p.eventId).find((e: unknown) => typeof e === 'string');
        if (typeof id === 'string' && typeof ev === 'string') eventOfMatch.set(id, ev);
        return;
      }
      if (!line.includes('"greToClientEvent"')) return;
      const list = (jsonFrom(line)?.greToClientEvent?.greToClientMessages ?? []) as Obj[];
      for (const m of list) {
        if (m.type === 'GREMessageType_ConnectResp') {
          seat = m.systemSeatIds?.[0] ?? seat;
          const cardsIn = (m.connectResp?.deckMessage?.deckCards ?? []).filter((x: unknown) => typeof x === 'number');
          if (cardsIn.length) deck = cardsIn;
          // A new game is starting: until its first state names it, there is no board (else the old game's
          // last state would be read with the new seat and deck).
          gameId = null;
          changed = true;
          continue;
        }
        if (m.gameStateMessage) applyState(m.gameStateMessage);
      }
    },
    /** True once since the last call when something changed (the host sends a snapshot then). */
    takeChanged(): boolean {
      const c = changed;
      changed = false;
      return c;
    },
    snapshot,
    /** Arena restarted its log: forget the game (deck and basics stay: the next ConnectResp resends the deck). */
    reset(): void {
      gameId = null;
      matchId = null;
      changed = true;
    },
  };
}

export type BoardWatcher = ReturnType<typeof createBoardWatcher>;

/** Every game in a log, each as its snapshot after every state message (for tests and the preview). */
export function readBoards(text: string, every = 1): Map<string, BoardState[]> {
  const w = createBoardWatcher();
  const out = new Map<string, BoardState[]>();
  let k = 0;
  for (const line of text.split('\n')) {
    w.feed(line);
    if (!w.takeChanged()) continue;
    const s = w.snapshot();
    if (!s) continue;
    if (!out.has(s.gameId)) out.set(s.gameId, []);
    if (++k % every === 0 || s.over) out.get(s.gameId)!.push(s);
  }
  return out;
}
