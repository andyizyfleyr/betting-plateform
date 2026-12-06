"use client";

const PINNED_MARKETS_KEY = "pulse:pinned-markets";
const MAX_PINNED = 40;

/** Marchés épinglés par l'utilisateur (clés de marché, conservées entre les sessions). */
export function loadPinnedMarkets(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PINNED_MARKETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((k): k is string => typeof k === "string")
      .slice(0, MAX_PINNED);
  } catch {
    return [];
  }
}

export function savePinnedMarkets(keys: string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PINNED_MARKETS_KEY,
      JSON.stringify(keys.slice(0, MAX_PINNED)),
    );
  } catch {
    /* stockage indisponible : on garde l'état en mémoire */
  }
}
