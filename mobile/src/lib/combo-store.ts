import { useCallback } from "react";
/**
 * Store Zustand du coupon combiné (mobile).
 *
 * État client global extrait de l'`AppContext` : les sélecteurs garantissent
 * que SEULS les composants qui lisent le coupon se re-rendent quand il change.
 *
 * Persistance identique à l'implémentation précédente :
 * AsyncStorage["pulse_android_combo_v2"] — les SÉLECTIONS sont persistées,
 * jamais les cotes (remises à 0 à la restauration, rechargées avant validation).
 */
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { MAX_COMBO_LEGS } from "@/lib/combo-math";
import { roundOdds2, type OddsChangedLegDetail } from "@/lib/http";
import { triggerHaptic } from "@/theme/tokens";
// Types seulement (éliminés à la compilation) : aucun cycle runtime avec le
// contexte qui consomme ce store.
import type { ComboSelection, ComboToggleResult } from "@/context/app-context";

export const COMBO_STORAGE_KEY = "pulse_android_combo_v2";
export type { ComboSelection, ComboToggleResult };

// Persiste les sélections, jamais les cotes ; elles sont rechargées avant validation.
function serializeComboSelections(legs: ComboSelection[]): string {
  return JSON.stringify(legs.map((leg) => ({ ...leg, odds: 0 })));
}

interface ComboState {
  legs: ComboSelection[];
  open: boolean;
  quickMode: boolean;
  maxLegs: number;
  haptics: boolean;

  hydrate: () => Promise<void>;
  setMaxLegs: (n: number) => void;
  setHaptics: (v: boolean) => void;

  toggle: (leg: ComboSelection) => ComboToggleResult;
  isIn: (uid: string, market: string, selection: string) => boolean;
  remove: (uid: string) => void;
  clear: () => void;
  load: (legs: ComboSelection[]) => void;
  applyOddsUpdates: (updates?: OddsChangedLegDetail[]) => void;
  syncLiveOddsFromFeed: (list: Array<{ id: number; status?: string; markets?: unknown[]; oddsHome?: number; oddsDraw?: number | null; oddsAway?: number }> | null) => void;

  setOpen: (v: boolean) => void;
  openSheet: () => void;
  closeSheet: () => void;
  setQuickMode: (v: boolean) => void;
}

function persist(legs: ComboSelection[]): void {
  void AsyncStorage.setItem(COMBO_STORAGE_KEY, serializeComboSelections(legs)).catch(
    () => {}
  );
}

export const useComboStore = create<ComboState>((set, get) => ({
  legs: [],
  open: false,
  quickMode: false,
  maxLegs: MAX_COMBO_LEGS,
  haptics: true,

  hydrate: async () => {
    try {
      const raw = await AsyncStorage.getItem(COMBO_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ComboSelection[];
      if (!Array.isArray(parsed)) return;
      const restored = parsed
        .slice(0, MAX_COMBO_LEGS)
        .map((leg) => ({ ...leg, odds: 0 }));
      set({ legs: restored });
      persist(restored);
    } catch {
      /* silencieux */
    }
  },

  setMaxLegs: (n) => {
    if (Number.isFinite(n) && n > 0 && n !== get().maxLegs) set({ maxLegs: n });
  },

  setHaptics: (v) => set({ haptics: v }),

  toggle: (leg) => {
    const { legs, maxLegs, haptics } = get();

    const exactIdx = legs.findIndex(
      (l) => l.uid === leg.uid && l.market === leg.market && l.selection === leg.selection
    );
    if (exactIdx !== -1) {
      const next = legs.filter((_, i) => i !== exactIdx);
      persist(next);
      set({ legs: next });
      triggerHaptic("light", haptics);
      return "removed";
    }

    // Interdit le mélange Match réel ("manual") + Match virtuel ("virtual")
    if (leg.kind === "sport" && leg.matchSource) {
      const otherSport = legs.filter(
        (l) => l.kind === "sport" && l.uid !== leg.uid && l.matchSource
      );
      if (otherSport.some((l) => l.matchSource !== leg.matchSource)) {
        triggerHaptic("error", haptics);
        return "source_conflict";
      }
    }

    const sameEventIdx = legs.findIndex((l) => l.uid === leg.uid);
    if (sameEventIdx !== -1) {
      const next = [...legs];
      next[sameEventIdx] = leg;
      persist(next);
      set({ legs: next });
      triggerHaptic("light", haptics);
      return "replaced";
    }

    if (legs.length >= maxLegs) {
      triggerHaptic("warning", haptics);
      return "full";
    }

    const next = [...legs, leg];
    persist(next);
    set({ legs: next });
    triggerHaptic("light", haptics);
    return "added";
  },

  isIn: (uid, market, selection) =>
    get().legs.some(
      (l) => l.uid === uid && l.market === market && l.selection === selection
    ),

  remove: (uid) => {
    const next = get().legs.filter((l) => l.uid !== uid);
    persist(next);
    set({ legs: next });
    triggerHaptic("light", get().haptics);
  },

  clear: () => {
    persist([]);
    set({ legs: [] });
  },

  load: (legs) => {
    const next = legs.slice(0, MAX_COMBO_LEGS);
    persist(next);
    set({ legs: next });
  },

  applyOddsUpdates: (updates) => {
    if (!updates || updates.length === 0) return;
    const legs = get().legs;
    const next = legs.map((leg) => {
      const found = updates.find((u) =>
        leg.kind === "sport"
          ? u.kind === "sport" &&
            u.matchId === leg.matchId &&
            u.market === leg.market &&
            u.selection === leg.selection
          : u.kind === "prediction" &&
            u.questionId === leg.questionId &&
            u.selection === leg.selection
      );
      return found ? { ...leg, odds: roundOdds2(found.currentOdds) } : leg;
    });
    persist(next);
    set({ legs: next });
  },

  syncLiveOddsFromFeed: (list) => {
    if (!list || list.length === 0) return;
    const prevLegs = get().legs;
    if (prevLegs.length === 0) return;
    const byId = new Map(list.map((m) => [m.id, m]));
    let changed = false;
    const next = prevLegs.map((leg) => {
      if (leg.kind !== "sport" || leg.matchId == null) return leg;
      const m = byId.get(leg.matchId);
      if (!m || m.status === "finished") return leg;
      let liveOdds: number | null = null;
      for (const g of (m.markets ?? []) as Array<{
        key?: string;
        outcomes?: Array<{ key?: string; odds?: number }>;
        rows?: Array<{ outcomes: Array<{ key?: string; odds?: number }> }>;
      }>) {
        if (g.key !== leg.market && !(leg.market === "result" && g.key === "1x2")) {
          continue;
        }
        for (const o of g.outcomes ?? []) {
          if (o.key === leg.selection && Number.isFinite(o.odds) && (o.odds as number) > 1) {
            liveOdds = roundOdds2(o.odds as number);
            break;
          }
        }
        if (liveOdds == null) {
          for (const r of g.rows ?? []) {
            for (const o of r.outcomes) {
              if (o.key === leg.selection && Number.isFinite(o.odds) && (o.odds as number) > 1) {
                liveOdds = roundOdds2(o.odds as number);
                break;
              }
            }
            if (liveOdds != null) break;
          }
        }
      }
      if (liveOdds == null && (leg.market === "result" || leg.market === "1x2")) {
        if ((leg.selection === "home" || leg.selection === "V1") && (m.oddsHome ?? 0) > 1) {
          liveOdds = roundOdds2(m.oddsHome as number);
        } else if ((leg.selection === "draw" || leg.selection === "X") && m.oddsDraw != null && m.oddsDraw > 1) {
          liveOdds = roundOdds2(m.oddsDraw);
        } else if ((leg.selection === "away" || leg.selection === "V2") && (m.oddsAway ?? 0) > 1) {
          liveOdds = roundOdds2(m.oddsAway as number);
        }
      }
      const nextIsLive = m.status === "live";
      const nextOdds = liveOdds ?? leg.odds;
      if (Math.abs(nextOdds - leg.odds) >= 0.005 || Boolean(leg.isLive) !== nextIsLive) {
        changed = true;
        return { ...leg, odds: nextOdds, isLive: nextIsLive };
      }
      return leg;
    });
    if (!changed) return;
    persist(next);
    set({ legs: next });
  },

  setOpen: (v) => set({ open: v }),
  openSheet: () => set({ open: true }),
  closeSheet: () => set({ open: false }),
  setQuickMode: (v) => set({ quickMode: v }),
}));

/* ---------------------------------------------------------------------------
 * Hooks sélecteurs : chaque consumer ne se re-rend que sur sa tranche.
 * ------------------------------------------------------------------------- */

export function useComboLegs(): ComboSelection[] {
  return useComboStore((s) => s.legs);
}

export function useComboLegsCount(): number {
  return useComboStore((s) => s.legs.length);
}

export function useComboOpen(): boolean {
  return useComboStore((s) => s.open);
}

export function useComboQuickMode(): boolean {
  return useComboStore((s) => s.quickMode);
}

export function useComboIsIn(): (
  uid: string,
  market: string,
  selection: string
) => boolean {
  // DÉPEND de `legs` : sinon le rouge « sélection » n'apparaît qu'au prochain
  // re-render externe (sélecteur-fonction stable → aucune notification).
  const legs = useComboStore((s) => s.legs);
  return useCallback(
    (uid, market, selection) =>
      legs.some(
        (l) => l.uid === uid && l.market === market && l.selection === selection
      ),
    [legs]
  );
}

export function useComboActions() {
  return useComboStore(
    useShallow((s) => ({
      toggle: s.toggle,
      remove: s.remove,
      clear: s.clear,
      load: s.load,
      applyOddsUpdates: s.applyOddsUpdates,
      setOpen: s.setOpen,
      openSheet: s.openSheet,
      closeSheet: s.closeSheet,
      setQuickMode: s.setQuickMode,
    }))
  );
}
