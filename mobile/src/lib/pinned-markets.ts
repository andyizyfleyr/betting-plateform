import AsyncStorage from "@react-native-async-storage/async-storage";

const PINNED_MARKETS_KEY = "pulse:pinned-markets";

/** Marchés épinglés par l'utilisateur (clés de marché, conservées entre les sessions). */
export async function loadPinnedMarkets(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(PINNED_MARKETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((k): k is string => typeof k === "string").slice(0, 40);
  } catch {
    return [];
  }
}

export async function savePinnedMarkets(keys: string[]): Promise<void> {
  try {
    await AsyncStorage.setItem(PINNED_MARKETS_KEY, JSON.stringify(keys));
  } catch {
    /* stockage indisponible : on garde l'état en mémoire */
  }
}
