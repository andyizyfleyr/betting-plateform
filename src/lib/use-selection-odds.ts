"use client";
import { useCallback, useSyncExternalStore } from "react";
import { selectionId, selectionOddsStore } from "@/lib/selection-odds-store";

export function useSelectionOdds(matchId: number, market: string, selection: string, fallback: number): number {
  const id = selectionId(matchId, market, selection);
  const subscribe = useCallback((notify: () => void) => selectionOddsStore.subscribe(id, notify), [id]);
  const getSnapshot = useCallback(() => selectionOddsStore.get(id) ?? fallback, [id, fallback]);
  const getServerSnapshot = useCallback(() => fallback, [fallback]);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
