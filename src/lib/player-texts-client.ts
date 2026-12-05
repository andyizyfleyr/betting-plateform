"use client";

/**
 * Textes rédigés par l'administrateur (`player_texts`), lus depuis `/api/config`.
 * Un seul appel réseau pour toute la session, partagé par les composants.
 */

import { useEffect, useState } from "react";

export interface PlayerTexts {
  supportContact: string;
  depositHelp: string;
  withdrawalHelp: string;
  shareFooter: string;
}

export const EMPTY_PLAYER_TEXTS: PlayerTexts = {
  supportContact: "",
  depositHelp: "",
  withdrawalHelp: "",
  shareFooter: "",
};

let cache: PlayerTexts | null = null;
let inflight: Promise<PlayerTexts> | null = null;

function load(): Promise<PlayerTexts> {
  if (cache) return Promise.resolve(cache);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await fetch("/api/config");
      if (!res.ok) return EMPTY_PLAYER_TEXTS;
      const body = (await res.json()) as { texts?: Partial<PlayerTexts> };
      cache = { ...EMPTY_PLAYER_TEXTS, ...(body.texts ?? {}) };
      return cache;
    } catch {
      return EMPTY_PLAYER_TEXTS;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function usePlayerTexts(): PlayerTexts {
  const [texts, setTexts] = useState<PlayerTexts>(cache ?? EMPTY_PLAYER_TEXTS);
  useEffect(() => {
    if (cache) return;
    let stop = false;
    void load().then((t) => {
      if (!stop) setTexts(t);
    });
    return () => {
      stop = true;
    };
  }, []);
  return texts;
}
