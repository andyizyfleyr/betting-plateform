import { useSyncExternalStore } from "react";

/**
 * Store partagé du pull-to-refresh : le geste (dans la page) écrit, l'indicateur
 * (dans la topbar du shell) lit. État = { progress0..1, refreshing }.
 * Un seul écran écrit à la fois (le geste n'est possible que sur l'écran visible).
 */
export type PtrSnapshot = {
  /** Progression du tirage0..1 (seuil à52 px). */
  progress: number;
  /** Actualisation en cours (le spinner tourne). */
  refreshing: boolean;
};

const initial: PtrSnapshot = { progress: 0, refreshing: false };
let snapshot: PtrSnapshot = initial;
const listeners = new Set<() => void>();

export function setPtr(next: Partial<PtrSnapshot>): void {
  const merged: PtrSnapshot = {
    progress: next.progress ?? snapshot.progress,
    refreshing: next.refreshing ?? snapshot.refreshing,
  };
  if (
    merged.progress === snapshot.progress &&
    merged.refreshing === snapshot.refreshing
  ) {
    return;
  }
  snapshot = merged;
  for (const l of listeners) l();
}

function subscribePtr(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getPtrSnapshot(): PtrSnapshot {
  return snapshot;
}

export function usePtr(): PtrSnapshot {
  return useSyncExternalStore(subscribePtr, getPtrSnapshot, getPtrSnapshot);
}
