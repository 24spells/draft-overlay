// Arena's event names use its own set codes, and a few differ from the code 17Lands, Scryfall and 24spells use.
// Everything past the log (stats files, coach files, records) goes by the second one.
const ARENA_TO_SET: Record<string, string> = { DAR: 'DOM' }; // Dominaria (2018), Arena flashback 2026-12

/** The set code our files use for a code read from Arena's log. */
export function setFromArena(code: string): string {
  const upper = code.toUpperCase();
  return ARENA_TO_SET[upper] ?? upper;
}
