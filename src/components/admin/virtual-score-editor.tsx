"use client";

import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { useAdmin } from "@/components/admin/admin-provider";

type Event = { type: string; team: string; minute: number; player?: string; atSecond?: number };
type Match = { id: number; status: string; homeTeam: string; awayTeam: string; homeScore: number | null; awayScore: number | null; events: Event[] | null };

export function VirtualScoreEditor({ target, onClose }: { target: { kind: "sport" | "combo"; betId: number }; onClose: () => void }) {
  const { load } = useAdmin();
  const [matches, setMatches] = useState<Match[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [home, setHome] = useState("");
  const [away, setAway] = useState("");
  const [homeMinutes, setHomeMinutes] = useState("");
  const [awayMinutes, setAwayMinutes] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const match = matches.find(m => m.id === selected);

  const applyMatch = useCallback((m: Match | undefined) => {
    setSelected(m?.id ?? null);
    setHome(m?.homeScore == null ? "" : String(m.homeScore));
    setAway(m?.awayScore == null ? "" : String(m.awayScore));
    setHomeMinutes((m?.events ?? []).filter(e => e.type === "goal" && e.team === "home").map(e => e.minute).join(", "));
    setAwayMinutes((m?.events ?? []).filter(e => e.type === "goal" && e.team === "away").map(e => e.minute).join(", "));
    setError("");
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/admin/bets/virtual-score?kind=${target.kind}&id=${target.betId}`, { cache: "no-store", signal: ctrl.signal })
      .then(async r => { const data = await r.json(); if (!r.ok) throw new Error(data.error ?? "Erreur de chargement"); return data; })
      .then(data => { setMatches(data.matches); if (data.matches.length === 1) applyMatch(data.matches[0]); })
      .catch(e => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "Erreur"); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [target.kind, target.betId, applyMatch]);

  const submit = async () => {
    if (!match || sending) return;
    const validScore = (s: string) => /^\d+$/.test(s) && Number(s) <= 30;
    const parseMinutes = (s: string, team: "home" | "away") => {
      if (!s.trim()) return [];
      return s.split(",").map(x => ({ team, minute: /^\d+$/.test(x.trim()) ? Number(x.trim()) : NaN }));
    };
    if (!validScore(home) || !validScore(away)) { setError("Saisissez deux scores entiers de 0 à 30."); return; }
    const goals = [...parseMinutes(homeMinutes, "home"), ...parseMinutes(awayMinutes, "away")].sort((a, b) => a.minute - b.minute);
    if (goals.length !== Number(home) + Number(away) || goals.filter(g => g.team === "home").length !== Number(home) || goals.filter(g => g.team === "away").length !== Number(away) || goals.some((g, i) => !Number.isInteger(g.minute) || g.minute < 1 || g.minute > 90 || (i > 0 && g.minute === goals[i - 1].minute))) {
      setError("Indiquez la minute de chaque but, entre 1 et 90, sans doublon."); return;
    }
    if (reason.trim().length < 10) { setError("Indiquez une raison d'au moins 10 caractères."); return; }
    if (!window.confirm(`Corriger le score de ${match.homeTeam} – ${match.awayTeam} en ${home}–${away} et régulariser les paris liés ?`)) return;
    setSending(true); setError("");
    try {
      const res = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "correctVirtualScore", matchId: match.id, homeScore: Number(home), awayScore: Number(away), goals, reason, expectedHome: match.homeScore, expectedAway: match.awayScore, expectedEvents: JSON.stringify(match.events ?? []) }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Correction impossible");
      void load(false);
      setSuccess(`Score corrigé. ${data.result.simple} pari(s) simple(s) et ${data.result.combos} combiné(s) vérifiés ; ${data.result.cashouts} cash-out(s) conservé(s).`);
    } catch (e) { setError(e instanceof Error ? e.message : "Correction impossible"); }
    finally { setSending(false); }
  };

  const inputClass = "mt-1 w-full rounded-lg border border-edge bg-white px-3 py-2 text-sm text-ink";
  return <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/50 p-3 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="virtual-score-title">
    <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4 shadow-xl">
      <div className="flex items-center justify-between"><h2 id="virtual-score-title" className="font-semibold text-ink">Corriger le score virtuel</h2><button type="button" onClick={onClose} disabled={sending} aria-label="Fermer"><X className="h-5 w-5" /></button></div>
      {loading && <p className="mt-3 text-sm">Chargement…</p>}
      {!loading && !error && !matches.length && <p className="mt-3 text-sm">Ce ticket ne contient aucun match virtuel disponible.</p>}
      {matches.length > 1 && !success && <label className="mt-3 block text-sm">Match<select className={inputClass} value={selected ?? ""} onChange={e => applyMatch(matches.find(m => m.id === Number(e.target.value)))}><option value="">Choisir un match</option>{matches.map(m => <option key={m.id} value={m.id}>{m.homeTeam} – {m.awayTeam}</option>)}</select></label>}
      {match && !success && <div className="mt-3 space-y-3">
        <p className="text-sm font-semibold">{match.homeTeam} – {match.awayTeam} · {match.homeScore}–{match.awayScore}</p>
        {match.status !== "finished" ? <p className="text-sm text-red-700">Seuls les matchs virtuels terminés peuvent être corrigés ici.</p> : <>
          <p className="text-xs text-mist">La correction concerne tous les tickets liés, pas seulement celui-ci. Les gains et soldes sont régularisés ; les cash-outs restent inchangés. Certains cas nécessitent une revue manuelle.</p>
          <div className="grid grid-cols-2 gap-3"><label className="text-xs">Score {match.homeTeam}<input className={inputClass} inputMode="numeric" value={home} onChange={e => setHome(e.target.value)} /></label><label className="text-xs">Score {match.awayTeam}<input className={inputClass} inputMode="numeric" value={away} onChange={e => setAway(e.target.value)} /></label></div>
          <p className="text-xs text-mist">Indiquez les minutes exactes des buts, séparées par des virgules. Ne renseignez pas de but inventé.</p>
          <label className="block text-xs">Minutes des buts · {match.homeTeam}<input className={inputClass} value={homeMinutes} onChange={e => setHomeMinutes(e.target.value)} placeholder="Ex. 12, 73" /></label>
          <label className="block text-xs">Minutes des buts · {match.awayTeam}<input className={inputClass} value={awayMinutes} onChange={e => setAwayMinutes(e.target.value)} placeholder="Ex. 54" /></label>
          <label className="block text-xs">Motif de la correction<textarea className={inputClass} maxLength={400} value={reason} onChange={e => setReason(e.target.value)} /></label>
          <button type="button" disabled={sending} onClick={() => void submit()} className="w-full rounded-lg bg-betclic-red px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{sending ? "Régularisation…" : "Corriger et recalculer les gains"}</button>
        </>}
      </div>}
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {success && <p role="status" className="mt-3 rounded-lg bg-green-50 p-3 text-sm text-green-700">{success}</p>}
    </div>
  </div>;
}
