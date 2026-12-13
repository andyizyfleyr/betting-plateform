import type { ClientMatch } from "@/lib/api";

export function selectionId(matchId: number, market: string, selection: string): string {
  return JSON.stringify([matchId, market === "1x2" ? "result" : market, selection]);
}

type Quote = { value: number; version: number };
type Listener = () => void;

/** Prices are indexed by the same composite identity used for bet placement.
 * Availability remains in the market payload; a remembered price never opens a market. */
export class SelectionOddsStore {
  private quotes = new Map<string, Quote>();
  private listeners = new Map<string, Set<Listener>>();

  get(id: string): number | undefined { return this.quotes.get(id)?.value; }

  subscribe(id: string, listener: Listener): () => void {
    let group = this.listeners.get(id);
    if (!group) this.listeners.set(id, group = new Set());
    group.add(listener);
    return () => {
      group!.delete(listener);
      if (!group!.size) this.listeners.delete(id);
    };
  }

  ingest(matches: readonly ClientMatch[], serverTime?: string): void {
    const version = serverTime ? Date.parse(serverTime) : NaN;
    const changed = new Set<string>();
    const seen = new Set<string>();
    const update = (id: string, value: number | null | undefined) => {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 1 || seen.has(id)) return;
      seen.add(id);
      const previous = this.quotes.get(id);
      if (previous && (!Number.isFinite(version) ||
          (Number.isFinite(previous.version) && version <= previous.version))) return;
      if (!previous || previous.value !== value) changed.add(id);
      this.quotes.set(id, { value, version });
    };
    for (const match of matches) {
      if (match.status === "finished") continue;
      // Detailed result outcomes take precedence over the convenience fields.
      for (const group of match.markets ?? []) {
        for (const outcome of group.outcomes ?? []) {
          update(selectionId(match.id, group.key, outcome.key), outcome.odds);
        }
        for (const row of group.rows ?? []) {
          for (const outcome of row.outcomes) {
            update(selectionId(match.id, group.key, outcome.key), outcome.odds);
          }
        }
      }
      // A live payload without a result market does not supply playable 1X2
      // prices. Its headline fields can be a model fallback; never publish them.
      const hasResult = match.markets?.some((group) => group.key === "result" || group.key === "1x2");
      if (!hasResult && match.status !== "live") {
        update(selectionId(match.id, "result", "home"), match.oddsHome);
        update(selectionId(match.id, "result", "draw"), match.oddsDraw);
        update(selectionId(match.id, "result", "away"), match.oddsAway);
      }
    }
    for (const id of changed) {
      for (const listener of this.listeners.get(id) ?? []) listener();
    }
  }
}

export const selectionOddsStore = new SelectionOddsStore();
