/**
 * Store Zustand du coupon combiné (web).
 *
 * État client global extrait de l'`AppContext` : les sélecteurs garantissent
 * que SEULS les composants qui lisent le coupon se re-rendent quand il change
 * (l'ancien Context re-rendait tous ses consommateurs à chaque sélection).
 *
 * La persistance reste identique à l'implémentation précédente :
 * `sessionStorage["pulsebet_combo_v1"]`, tri chronologique, plafond MAX_COMBO_LEGS.
 */
import { useCallback } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { ComboSelection } from "@/components/combo-slip";
import {
  MAX_COMBO_LEGS,
  sortSlipSelectionsChronologically,
} from "@/lib/combo-math";
import type { OddsChangedLegDetail } from "@/lib/odds-lock";
import { playUiSound, triggerHaptic } from "@/lib/feedback";

export const COMBO_STORAGE_KEY = "pulsebet_combo_v1";

export type ComboToggleResult =
  | "added"
  | "replaced"
  | "removed"
  | "full"
  | "source_conflict";

interface ComboFeedbackPrefs {
  haptics?: boolean;
  /** Préférence « sons d'interface » de l'utilisateur (`user.sound`). */
  sound?: boolean;
}

interface ComboState {
  legs: ComboSelection[];
  open: boolean;
  quickMode: boolean;
  /** Plafond de sélections (depuis les limites de mise, sinon MAX_COMBO_LEGS). */
  maxLegs: number;
  feedback: ComboFeedbackPrefs;

  /** Lit le coupon persisté (appelé une fois au montage côté client). */
  hydrate: () => void;
  setMaxLegs: (n: number) => void;
  setFeedback: (prefs: ComboFeedbackPrefs) => void;

  toggle: (sel: ComboSelection) => ComboToggleResult;
  isIn: (uid: string, market: string, selection: string) => boolean;
  remove: (uid: string) => void;
  clear: () => void;
  load: (legs: ComboSelection[]) => void;
  applyOddsUpdates: (updates: OddsChangedLegDetail[]) => void;
  /** Synchronise les cotes live des sélections à partir d'un snapshot de liste. */
  syncLiveOddsFromFeed: (list: Array<{ id: number; status?: string; markets?: unknown[]; oddsHome?: number; oddsDraw?: number | null; oddsAway?: number }> | null) => void;

  setOpen: (v: boolean) => void;
  openSheet: () => void;
  closeSheet: () => void;
  setQuickMode: (v: boolean) => void;
}

function persist(legs: ComboSelection[]): void {
  try {
    sessionStorage.setItem(COMBO_STORAGE_KEY, JSON.stringify(legs));
  } catch {
    /* silencieux */
  }
}

function commit(legs: ComboSelection[]): ComboSelection[] {
  const ordered = sortSlipSelectionsChronologically(legs);
  persist(ordered);
  return ordered;
}

export const useComboStore = create<ComboState>((set, get) => ({
  legs: [],
  open: false,
  quickMode: false,
  maxLegs: MAX_COMBO_LEGS,
  feedback: {},

  hydrate: () => {
    try {
      const raw = sessionStorage.getItem(COMBO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ComboSelection[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          set({
            legs: sortSlipSelectionsChronologically(
              parsed.slice(0, MAX_COMBO_LEGS)
            ),
          });
        }
      }
    } catch {
      /* silencieux */
    }
  },

  setMaxLegs: (n) => {
    if (Number.isFinite(n) && n > 0 && n !== get().maxLegs) set({ maxLegs: n });
  },

  setFeedback: (prefs) => set({ feedback: prefs }),

  toggle: (sel) => {
    const { legs, maxLegs, feedback } = get();
    triggerHaptic(feedback.haptics ?? true, 10);
    playUiSound(feedback.sound, "tap");

    const existingIdx = legs.findIndex((l) => l.uid === sel.uid);
    if (existingIdx >= 0) {
      const existing = legs[existingIdx];
      if (existing.market === sel.market && existing.selection === sel.selection) {
        const next = commit(legs.filter((l) => l.uid !== sel.uid));
        set({ legs: next, quickMode: next.length === 0 ? false : get().quickMode });
        return "removed";
      }
      const replaced = [...legs];
      replaced[existingIdx] = sel;
      set({ legs: commit(replaced) });
      return "replaced";
    }

    // Interdiction absolue de mélanger un match réel ("manual") et virtuel ("virtual")
    if (sel.kind === "sport" && sel.matchSource) {
      const hasConflict = legs.some(
        (l) =>
          l.kind === "sport" &&
          l.matchSource != null &&
          l.matchSource !== sel.matchSource
      );
      if (hasConflict) return "source_conflict";
    }

    if (legs.length >= maxLegs) return "full";
    set({ legs: commit([...legs, sel]) });
    return "added";
  },

  isIn: (uid, market, selection) =>
    get().legs.some(
      (l) => l.uid === uid && l.market === market && l.selection === selection
    ),

  remove: (uid) => {
    const { legs, feedback } = get();
    triggerHaptic(feedback.haptics, 10);
    const next = commit(legs.filter((l) => l.uid !== uid));
    set({ legs: next, quickMode: next.length === 0 ? false : get().quickMode });
  },

  clear: () => set({ legs: commit([]), quickMode: false }),

  load: (legs) => set({ legs: commit(legs.slice(0, MAX_COMBO_LEGS)) }),

  applyOddsUpdates: (updates) => {
    if (!updates || updates.length === 0) return;
    const legs = get().legs;
    const next = legs.map((leg) => {
      const hit = updates.find((u) =>
        leg.kind === "sport"
          ? u.kind === "sport" &&
            u.matchId === leg.matchId &&
            u.market === leg.market &&
            u.selection === leg.selection
          : u.kind === "prediction" &&
            u.questionId === leg.questionId &&
            u.selection === leg.selection
      );
      return hit ? { ...leg, odds: hit.currentOdds } : leg;
    });
    set({ legs: commit(next) });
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
        if (
          g.key !== leg.market &&
          !(leg.market === "result" && g.key === "1x2")
        ) {
          continue;
        }
        for (const o of g.outcomes ?? []) {
          if (
            o.key === leg.selection &&
            Number.isFinite(o.odds) &&
            (o.odds as number) > 1
          ) {
            liveOdds = Math.round((o.odds as number) * 100) / 100;
            break;
          }
        }
        if (liveOdds == null) {
          for (const r of g.rows ?? []) {
            for (const o of r.outcomes) {
              if (
                o.key === leg.selection &&
                Number.isFinite(o.odds) &&
                (o.odds as number) > 1
              ) {
                liveOdds = Math.round((o.odds as number) * 100) / 100;
                break;
              }
            }
            if (liveOdds != null) break;
          }
        }
      }
      if (
        liveOdds == null &&
        (leg.market === "result" || leg.market === "1x2")
      ) {
        if ((leg.selection === "home" || leg.selection === "V1") && (m.oddsHome ?? 0) > 1) {
          liveOdds = Math.round((m.oddsHome as number) * 100) / 100;
        } else if (
          (leg.selection === "draw" || leg.selection === "X") &&
          m.oddsDraw != null &&
          m.oddsDraw > 1
        ) {
          liveOdds = Math.round(m.oddsDraw * 100) / 100;
        } else if (
          (leg.selection === "away" || leg.selection === "V2") &&
          (m.oddsAway ?? 0) > 1
        ) {
          liveOdds = Math.round((m.oddsAway as number) * 100) / 100;
        }
      }
      const nextIsLive = m.status === "live";
      const nextOdds = liveOdds ?? leg.odds;
      if (
        Math.abs(nextOdds - leg.odds) >= 0.005 ||
        Boolean(leg.isLive) !== nextIsLive
      ) {
        changed = true;
        return { ...leg, odds: nextOdds, isLive: nextIsLive };
      }
      return leg;
    });
    if (!changed) return;
    set({ legs: commit(next) });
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
  // DÉPEND de `legs` : une fonction stable retournée tel quel (sélecteur sur
  // `s.isIn`) ne notifie JAMAIS le composant → le rouge « sélection »
  // n'apparaissait qu'au prochain re-render externe. Ici, tout changement du
  // coupon re-rend immédiatement les boutons concernés.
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
  // useShallow : l'objet d'actions garde la même référence (actions stables
  // dans le store) → aucun re-render inutile des consumers.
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
