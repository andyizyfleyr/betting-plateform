"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, Loader2, X } from "lucide-react";
import { StatusBadge } from "@/components/admin/admin-shared";

/* ============================================================================
 * Éditeur de sélection d'un pari joueur (admin) — matchs réels uniquement.
 *
 * Affiche TOUS les marchés du match avec leurs cotes d'AVANT MATCH (même si le
 * match est terminé), laisse choisir la nouvelle sélection, puis déclenche le
 * re-règlement du pari avec ajustement du solde. La cote du ticket est conservée.
 * ========================================================================== */

interface EditorOutcome {
  key: string;
  label: string;
  short: string;
  odds: number;
}

interface EditorRow {
  label: string;
  outcomes: EditorOutcome[];
}

interface EditorGroup {
  key: string;
  label: string;
  short: string;
  outcomes: EditorOutcome[];
  rows?: EditorRow[];
}

interface EditorLeg {
  legIndex: number;
  kind: string;
  title: string;
  homeTeam: string | null;
  awayTeam: string | null;
  homeScore: number | null;
  awayScore: number | null;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  status: string;
  matchId: number | null;
  matchStatus: string | null;
  editable: boolean;
  reason?: string;
}

interface EditorResponse {
  bet: {
    id: number;
    kind: string;
    userId: number;
    userName: string;
    status: string;
    stake: number;
    odds: number;
    potentialWin: number;
  };
  current?: {
    legIndex: number | null;
    market: string;
    selection: string;
    selectionLabel: string;
    odds: number;
  };
  legs?: EditorLeg[];
  match?: {
    id: number;
    league: string;
    homeTeam: string;
    awayTeam: string;
    homeScore: number | null;
    awayScore: number | null;
    status: string;
    minute?: string | null;
  };
  groups?: EditorGroup[];
}

/** Score affichable « 2–1 » quand les deux buts sont connus. */
function scoreText(home: number | null, away: number | null): string | null {
  return home != null && away != null ? `${home}–${away}` : null;
}

function eur(n: number): string {
  return `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

export function BetSelectionEditor({
  open,
  onClose,
  kind,
  betId,
  busy,
  act,
}: {
  open: boolean;
  onClose: () => void;
  kind: "sport" | "combo";
  betId: number;
  busy: Record<string, boolean>;
  act: (payload: Record<string, unknown>, key: string, okMsg: string) => Promise<boolean>;
}) {
  const [data, setData] = useState<EditorResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [legIndex, setLegIndex] = useState<number | null>(null);
  const [picked, setPicked] = useState<{ market: string; selection: string; label: string; odds: number } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const busyKey = `editSel-${kind}-${betId}`;

  const load = useCallback(
    async (withLegIndex: number | null) => {
      setLoading(true);
      setErr(null);
      setPicked(null);
      try {
        const params = new URLSearchParams({ kind, id: String(betId) });
        if (withLegIndex != null) params.set("legIndex", String(withLegIndex));
        const res = await fetch(`/api/admin/bets/selection-editor?${params.toString()}`, {
          cache: "no-store",
        });
        const json = (await res.json().catch(() => ({}))) as EditorResponse & { error?: string };
        if (!res.ok) throw new Error(json.error ?? "Impossible de charger les marchés");
        setData(json);
        setLegIndex(withLegIndex);
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Erreur de chargement");
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [kind, betId],
  );

  useEffect(() => {
    if (!open) return;
    setConfirming(false);
    setSaved(null);
    void load(null);
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const busyNow = busy[busyKey] === true;
  const currentKey = data?.current ? `${data.current.market}:${data.current.selection}` : null;

  const onConfirm = async () => {
    if (!picked || !data) return;
    setConfirming(false);
    const editedLabel = picked.label;
    const ok = await act(
      {
        action: "editBetSelection",
        kind,
        id: betId,
        ...(kind === "combo" && legIndex != null ? { legIndex } : {}),
        market: picked.market,
        selection: picked.selection,
      },
      busyKey,
      `Sélection modifiée : ${editedLabel} — pari re-réglié`,
    );
    if (ok) {
      // Le modal reste OUVERT pour enchaîner une autre modification :
      // combiné → retour à la liste des sélections, simple → catalogue rafraîchi.
      setSaved(`Sélection « ${editedLabel} » enregistrée : pari re-réglié et solde ajusté.`);
      setPicked(null);
      void load(kind === "combo" ? null : legIndex);
    }
  };

  const renderOutcome = (o: EditorOutcome, groupKey: string) => {
    const isCurrent = currentKey === `${groupKey}:${o.key}`;
    const isPicked = picked != null && picked.market === groupKey && picked.selection === o.key;
    return (
      <button
        key={o.key}
        type="button"
        onClick={() => {
          setSaved(null);
          setPicked({ market: groupKey, selection: o.key, label: o.label, odds: o.odds });
        }}
        className={
          isPicked
            ? "flex items-center justify-between gap-2 rounded-xl border border-betclic-red bg-betclic-red px-2.5 py-2 text-left text-white active:scale-[0.98]"
            : isCurrent
              ? "flex items-center justify-between gap-2 rounded-xl border border-betclic-red bg-betclic-red/10 px-2.5 py-2 text-left text-betclic-red active:scale-[0.98]"
              : "flex items-center justify-between gap-2 rounded-xl border border-edge bg-white px-2.5 py-2 text-left text-ink active:scale-[0.98]"
        }
      >
        <span className="min-w-0 truncate text-[10.5px] font-semibold">
          {o.label}
          {isCurrent && !isPicked && (
            <span className="ml-1 rounded bg-betclic-red/15 px-1 py-0.5 text-[8.5px] font-bold uppercase">
              Actuel
            </span>
          )}
        </span>
        <span
          className={
            isPicked
              ? "shrink-0 rounded-lg bg-white/20 px-1.5 py-0.5 text-[11px] font-bold tabular-nums"
              : "shrink-0 rounded-lg bg-elev px-1.5 py-0.5 text-[11px] font-bold tabular-nums"
          }
        >
          {o.odds.toFixed(2)}
        </span>
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 backdrop-blur-[2px] sm:items-center">
      <div className="glass-card flex max-h-[88vh] w-full max-w-xl flex-col rounded-t-2xl p-4 sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-display text-[13px] font-semibold text-ink">Modifier la sélection</p>
            <p className="mt-0.5 text-[10.5px] text-dim">
              Matchs réels · la cote du ticket est conservée · le pari est re-réglié et le solde ajusté
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-dim active:scale-95" title="Fermer">
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading && (
          <div className="flex items-center justify-center gap-2 py-10 text-dim">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span className="text-[11px]">Chargement des marchés…</span>
          </div>
        )}

        {!loading && err && (
          <div className="mt-3 rounded-xl border border-betclic-red/30 bg-betclic-red/8 p-3 text-[11px] text-betclic-red">
            {err}
          </div>
        )}

        {!loading && !err && data && (
          <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
            {/* Résumé du ticket */}
            <div className="rounded-xl border border-edge bg-elev/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-[11px] font-semibold text-ink">
                  {data.bet.userName}
                  {data.match ? ` · ${data.match.homeTeam} – ${data.match.awayTeam}` : ""}
                </p>
                <StatusBadge status={data.bet.status} />
              </div>
              <p className="mt-1 text-[10px] text-mist">
                Mise {eur(data.bet.stake)} · Cote conservée {data.bet.odds.toFixed(2)} · Gain potentiel{" "}
                {eur(data.bet.potentialWin)}
                {data.match && scoreText(data.match.homeScore, data.match.awayScore)
                  ? ` · Score ${scoreText(data.match.homeScore, data.match.awayScore)}${
                      data.match.status === "finished"
                        ? " (terminé)"
                        : data.match.status === "live"
                          ? ` (en direct${data.match.minute ? ` ${data.match.minute}` : ""})`
                          : ""
                    }`
                  : ""}
              </p>
            </div>

            {/* Confirmation de la dernière modification (le modal reste ouvert) */}
            {saved && (
              <div className="flex items-start justify-between gap-2 rounded-xl border border-win/30 bg-win/10 p-2.5">
                <p className="text-[10.5px] font-semibold text-win">{saved}</p>
                <button
                  type="button"
                  onClick={onClose}
                  className="shrink-0 rounded-lg border border-edge bg-white px-2 py-1 text-[9.5px] font-semibold text-ink active:scale-[0.98]"
                >
                  Fermer
                </button>
              </div>
            )}

            {/* Étape 1 — combiné : choisir la sélection à modifier */}
            {kind === "combo" && legIndex == null && data.legs && (
              <div className="flex flex-col gap-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-mist">
                  Sélections du combiné
                </p>
                {data.legs.map((l) => (
                  <button
                    key={l.legIndex}
                    type="button"
                    disabled={!l.editable}
                    onClick={() => {
                      setSaved(null);
                      void load(l.legIndex);
                    }}
                    className={
                      l.editable
                        ? "flex items-center justify-between gap-2 rounded-xl border border-edge bg-white px-2.5 py-2 text-left active:scale-[0.99]"
                        : "flex items-center justify-between gap-2 rounded-xl border border-edge bg-elev/50 px-2.5 py-2 text-left opacity-60"
                    }
                    title={l.reason}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[10.5px] font-semibold text-ink">
                        {l.homeTeam && l.awayTeam ? `${l.homeTeam} – ${l.awayTeam}` : l.title}
                        {scoreText(l.homeScore, l.awayScore)
                          ? ` · ${scoreText(l.homeScore, l.awayScore)}`
                          : ""}
                      </span>
                      <span className="block truncate text-[9.5px] text-dim">
                        {l.selectionLabel} @ {l.odds.toFixed(2)}
                        {!l.editable && l.reason ? ` · ${l.reason}` : ""}
                      </span>
                    </span>
                    <StatusBadge status={l.status} />
                  </button>
                ))}
              </div>
            )}

            {/* Étape 2 — catalogue pré-match */}
            {data.groups && data.current && (
              <>
                {kind === "combo" && (
                  <button
                    type="button"
                    onClick={() => void load(null)}
                    className="flex w-fit items-center gap-1 text-[10px] font-semibold text-dim active:scale-[0.98]"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    Toutes les sélections
                  </button>
                )}
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-mist">
                    Tous les marchés · cotes d&apos;avant match
                  </p>
                  <p className="rounded-lg bg-elev px-1.5 py-0.5 text-[9.5px] font-semibold text-mist">
                    Actuel : {data.current.selectionLabel} @ {data.current.odds.toFixed(2)}
                  </p>
                </div>
                {data.groups.map((g) => (
                  <div key={g.key} className="rounded-xl border border-edge bg-white p-2.5">
                    <p className="text-[10.5px] font-semibold text-outerSpace">{g.label}</p>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {g.outcomes.map((o) => renderOutcome(o, g.key))}
                    </div>
                    {(g.rows ?? []).map((r) => (
                      <div key={r.label} className="mt-2">
                        <p className="text-[9.5px] font-semibold text-dim">{r.label}</p>
                        <div className="mt-1 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                          {r.outcomes.map((o) => renderOutcome(o, g.key))}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </>
            )}

            {/* Confirmation */}
            {picked && data.groups && data.current && (
              <div className="sticky bottom-0 rounded-xl border border-betclic-red/30 bg-white p-2.5 shadow-lg">
                <p className="text-[10.5px] text-ink">
                  Nouveau choix : <span className="font-semibold text-betclic-red">{picked.label}</span> ·
                  cote du ticket conservée ({data.current.odds.toFixed(2)}) · le solde du joueur sera
                  ajusté de la différence de règlement.
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyNow}
                    onClick={() => setConfirming(true)}
                    className="flex items-center gap-1.5 rounded-xl bg-betclic-red px-3 py-2 text-[11px] font-semibold text-white active:scale-[0.98] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {busyNow ? "Application…" : "Confirmer la modification"}
                  </button>
                  <button
                    type="button"
                    disabled={busyNow}
                    onClick={() => setPicked(null)}
                    className="rounded-xl border border-edge bg-white px-3 py-2 text-[11px] font-semibold text-ink active:scale-[0.98]"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Double confirmation */}
        {confirming && picked && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-ink/50 p-6">
            <div className="w-full max-w-sm rounded-2xl border border-edge bg-white p-4">
              <p className="text-[12px] font-semibold text-ink">Confirmer la modification ?</p>
              <p className="mt-1.5 text-[10.5px] text-mist">
                La sélection deviendra « {picked.label} ». Le pari sera re-réglié immédiatement si le
                match est terminé, et le solde de {data?.bet.userName} ajusté en conséquence. Cette
                action est journalisée.
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyNow}
                  onClick={() => void onConfirm()}
                  className="rounded-xl bg-betclic-red px-3 py-2 text-[11px] font-semibold text-white active:scale-[0.98] disabled:opacity-50"
                >
                  Oui, modifier et re-régler
                </button>
                <button
                  type="button"
                  disabled={busyNow}
                  onClick={() => setConfirming(false)}
                  className="rounded-xl border border-edge px-3 py-2 text-[11px] font-semibold text-ink active:scale-[0.98]"
                >
                  Retour
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
