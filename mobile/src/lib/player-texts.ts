import { useEffect, useState } from "react";
import { api } from "@/lib/api";

/**
 * Textes rédigés par l'administrateur (`player_texts`), lus une seule fois
 * depuis `/api/config` puis partagés dans toute l'app.
 */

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

export function loadPlayerTexts(): Promise<PlayerTexts> {
  if (cache) return Promise.resolve(cache);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = (await api.config()) as { texts?: Partial<PlayerTexts> };
      cache = { ...EMPTY_PLAYER_TEXTS, ...(res.texts ?? {}) };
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
    void loadPlayerTexts().then((t) => {
      if (!stop) setTexts(t);
    });
    return () => {
      stop = true;
    };
  }, []);
  return texts;
}
