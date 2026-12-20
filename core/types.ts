export type DraftFormat = 'PremierDraft' | 'QuickDraft' | 'TraditionalDraft';

export type CardMeta = {
  /** Index into SetStats.names, or -1 for cards with no stats (basics). */
  n: number;
  name: string;
  rarity: string;
  /** 17Lands' color identity (counts mana symbols in rules text). Used for the stats, not for sorting. */
  color: string;
  /** 0.3.13: the color you pay for, WUBRG order (24spells adds it from Scryfall). Arena sorts the pack by this. */
  castColor?: string;
  /** 0.3.13: what Arena adds beside its enlarged card: 1 = a token it makes, 2 = keyword rules panels. */
  zoom?: number;
  manaValue: number;
  isLand: boolean;
};

/** Copy-weighted [games, wins] pairs: OH, GD, GIH, GP, GNS. */
export type Block = number[];

export type PickStat = [ata: number, taken: number, alsa: number, seen: number];

export type StatGroup = {
  games: number;
  wins: number;
  blocks: (Block | 0)[];
};

export type SetStats = {
  set: string;
  format: string;
  source: {
    games: number;
    drafts: number;
    firstGame: string;
    lastGame: string;
    fileDate: string | null;
    /** Built from the 17Lands website before public files exist: limited, labeled, refreshed daily. */
    early?: boolean;
    /** No 17Lands data at all: the file holds card facts and 24spells' own day-zero letters (estimates). */
    estimated?: boolean;
  };
  names: string[];
  cards: Record<string, CardMeta>;
  /** Keyed "<deck>|<players>", for example "ALL|all" or "UB|top". */
  groups: Record<string, StatGroup>;
  /** Keyed by players group. */
  picks: Record<string, (PickStat | 0)[]>;
  /** Day-zero letters by card name, guessed from the card alone (24spells LAB-023). Never a win rate, and never
   *  shown as one: plates mark them "est.". pct = share of the set's cards the guess ranks below it. */
  estimates?: Record<string, { letter: string; pct: number }>;
};

export type DraftView = {
  setCode: string | null;
  format: DraftFormat;
  draftId: string | null;
  packNumber: number;
  pickNumber: number;
  cardIds: number[];
  pickedCardIds: number[];
};

export type LoadedStats = { stats: SetStats; note: string | null };

/**
 * The web trainer's files for one set (from the 24spells site), for the coach
 * hint: the set file (cards with text, plus stats), the flow baseline, and
 * the measured deck-shape prices, and what is worth splashing per color pair.
 * Flow, prices and splash data may be missing (new sets).
 */
/** statline: the card slash line from 24spells (sets/<SET>-statline.json): lean (fast vs slow games) and Lift when cast. */
/** value (2026-11-19): Value in decks from 24spells (sets/<SET>-value.json), only where the new deck grade is live.
 *  null = the site has no file for the set; undefined = a cache from before the file existed. */
export type CoachData = {
  set: unknown;
  flow: unknown | null;
  builds: unknown | null;
  splash?: unknown | null;
  statline?: StatLineFile | null;
  value?: CardValueFile | null;
  /** Exact card values for the blended pick coach (site sets/<SET>-coachvalue.json, TDM and FRA). */
  coachValue?: { cards: Record<string, { value: number; hasValue?: boolean; gihGames?: number }> } | null;
};

/** The site's src/lib/statline.ts file shape (only what the hover reads). */
export type StatLine = { wpa?: number; wpaP?: number; lean?: number };
export type StatLineFile = { set: string; replay: boolean; stats: Record<string, StatLine> };

/** The site's src/lib/card-value.ts file shape: v = win-rate points per copy vs an average card (missing under the
 *  floor of deck games), n = deck games, p = percentile among the set's valued nonland cards, l = 1 for lands (not valued). */
export type CardValue = { v?: number; n: number; p?: number; l?: 1 };
export type CardValueFile = { set: string; version: number; floor: number; cards: Record<string, CardValue> };

/** Everything the overlay needs from its host: the real app or the preview. */
export type OverlayApi = {
  /** 0.3.15: the cursor in overlay coordinates, polled by the host (works when Windows blocks forwarded mouse moves). */
  onCursor?: (callback: (x: number, y: number) => void) => () => void;
  /** 0.3.15: one-line note for the visibility log (which mouse path is live). */
  mouseNote?: (text: string) => void;
  /** 2026-11-16: Arena's mulligan prompt (first seven, deck, play or draw, set) and when it clears. */
  onMulligan?: (callback: (event: import('./mull-live.ts').MullEvent) => void) => () => void;
  /** 2026-11-19: the live game board (core/board-live.ts), once per batch of log lines; null outside a game. */
  onBoard?: (callback: (state: import('./board-live.ts').BoardState | null) => void) => () => void;
  /** The keep-or-mulligan model for a set (sets/<SET>-mull.json on 24spells), or null. */
  getMullModel?: (setCode: string) => Promise<import('./mulligan.ts').MullModel | null>;
  onDraftView: (callback: (view: DraftView | null) => void) => () => void;
  getSetStats: (
    setCode: string | null,
    format: DraftFormat,
    cardIds: number[],
  ) => Promise<LoadedStats | null>;
  onToggleHidden: (callback: () => void) => () => void;
  setInteractive: (interactive: boolean) => void;
  /** The trainer's coach files for a set, or null (offline, or no such set on the site). */
  getCoachData?: (setCode: string) => Promise<CoachData | null>;
  /** The current draft from Arena's log: each pick's pack and the card taken (Review in 24spells). */
  getReview?: () => Promise<ReviewData | null>;
  /** Opens a 24spells link in the browser (only that site). */
  openReview?: (url: string) => Promise<boolean>;
  /** The newest recorded Arena run, when the overlay is connected to 24spells (its records survive Arena's log resets). */
  getLatestRun?: () => Promise<{ set: string | null; course: string; at?: number | null } | null>;
  /** The newest sealed pool in Arena's logs, as a 24spells link (2026-11-14). */
  getSealedPool?: () => Promise<{ set: string; event: string; at: number | null; cards: number; unknown: number; url: string } | null>;
  /** Whether this PC sends its Arena games to a 24spells account (0.3.9: the Connect button shows only when not). */
  getAccount?: () => Promise<AccountState | null>;
  onAccount?: (callback: (account: AccountState) => void) => () => void;
  /** Opens 24spells to sign in and link this PC. */
  connectAccount?: () => Promise<void>;
};

/** connected: the 24spells name, or null. pairing: the sign-in page was opened and not finished yet. */
export type AccountState = { connected: string | null; pairing: boolean };

export type ReviewData = {
  setCode: string | null;
  format: DraftFormat | null;
  picks: { pack: number; pick: number; cards: number[]; taken: number | null }[];
  /** 0.3.14: the 40 you submitted after this draft, as [arena id, copies]; null until you build it. */
  deck?: [number, number][] | null;
};
