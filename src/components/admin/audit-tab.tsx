"use client";

/**
 * Onglet « Journal » du backoffice.
 *
 * Montre, heure par heure, tout ce que l'administration a fait : soldes
 * modifiés, dépôts validés, matchs supprimés, rôles accordés, tables purgées…
 * Objectif : aucun geste ne doit pouvoir être fait sans laisser de trace, et
 * une erreur doit être retrouvée en quelques secondes (pas en appelant un dev).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Filter,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCog,
} from "lucide-react";
import { cn } from "@/lib/format";

interface AuditEntry {
  id: number;
  actorId: number;
  actorLabel: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

interface AuditPage {
  entries: AuditEntry[];
  actions: { action: string; count: number }[];
  actors: { actorId: number; actorLabel: string; count: number }[];
  total: number;
  retentionDays: number;
}

const ACTION_LABELS: Record<string, string> = {
  setBalance: "Solde modifié",
  setUserStakeLimit: "Plafond de mise",
  suspendUser: "Joueur suspendu",
  restoreUser: "Joueur rétabli",
  resetUserPassword: "Mot de passe réinitialisé",
  grantAdmin: "Accès admin accordé",
  revokeAdmin: "Accès admin retiré",
  exportBackup: "Sauvegarde téléchargée",
  sendBroadcast: "Message aux joueurs",
  exportCsv: "Export CSV",
  voidBet: "Pari annulé (remboursé)",
  savePage: "Page de contenu enregistrée",
  createPromo: "Code promo créé",
  deletePromo: "Code promo supprimé",
  enablePromo: "Code promo réactivé",
  disablePromo: "Code promo désactivé",
  deletePage: "Page de contenu supprimée",
  exportSettings: "Réglages exportés",
  restoreSettings: "Réglages restaurés",
  approveDeposit: "Dépôt validé",
  rejectDeposit: "Dépôt refusé",
  approveWithdrawal: "Retrait approuvé",
  rejectWithdrawal: "Retrait refusé",
  voidMatch: "Match annulé",
  deleteMatch: "Match supprimé",
  resolveQuestion: "Pronostic réglé",
  setScenarioMode: "Mode scénario",
  forceMatchFinalScore: "Score final forcé",
  setBettingLimits: "Limites de paris",
  updateSetting: "Réglage modifié",
  purgeTable: "Table vidée",
  purgeHistory: "Purge d'historique",
};

/** Les actions qui touchent à l'argent ou aux résultats sont signalées. */
const CRITICAL = new Set([
  "setBalance",
  "approveDeposit",
  "rejectWithdrawal",
  "approveWithdrawal",
  "forceMatchFinalScore",
  "purgeTable",
  "purgeHistory",
  "grantAdmin",
  "revokeAdmin",
  "voidMatch",
  "deleteMatch",
]);

const ACTION_TINT: Record<string, string> = {
  user: "bg-sky-500/10 text-sky-700",
  admin: "bg-violet-500/10 text-violet-700",
  deposit: "bg-emerald-500/10 text-emerald-700",
  withdrawal: "bg-amber-500/10 text-amber-700",
  match: "bg-red-500/10 text-red-700",
  question: "bg-indigo-500/10 text-indigo-700",
  setting: "bg-slate-500/10 text-slate-700",
  database: "bg-rose-500/10 text-rose-700",
  platform: "bg-teal-500/10 text-teal-700",
};

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Aujourd'hui";
  if (same(d, yesterday)) return "Hier";
  return d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

/** Résumé lisible des détails (avant → après, montants…). */
function detailLine(entry: AuditEntry): string | null {
  const d = entry.details;
  if (!d) return null;
  const parts: string[] = [];
  if (typeof d.before === "number" && typeof d.after === "number") {
    parts.push(`${d.before} € → ${d.after} €`);
  }
  if (typeof d.amount === "number" && !("before" in d)) parts.push(`montant ${d.amount} €`);
  if (typeof d.days === "number") parts.push(`${d.days} jours`);
  if (typeof d.deleted === "number") parts.push(`${d.deleted} ligne(s)`);
  if (typeof d.refundedCount === "number") parts.push(`${d.refundedCount} remboursement(s)`);
  if (typeof d.until === "string" && d.until) parts.push(`jusqu'au ${d.until.slice(0, 10)}`);
  if (typeof d.key === "string") parts.push(`clé « ${d.key} »`);
  if (typeof d.mode === "string") parts.push(`mode ${d.mode}`);
  return parts.length ? parts.join(" · ") : null;
}

export function AuditTab() {
  const [page, setPage] = useState<AuditPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState("all");
  const [actorId, setActorId] = useState<number | null>(null);
  const [days, setDays] = useState(30);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "200", days: String(days), action });
      if (actorId) params.set("actorId", String(actorId));
      const res = await fetch(`/api/admin/audit?${params.toString()}`, { cache: "no-store" });
      if (res.status === 401) {
        setError("Session expirée : reconnecte-toi pour voir le journal.");
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Journal indisponible");
        return;
      }
      setPage((await res.json()) as AuditPage);
    } catch {
      setError("Connexion impossible");
    } finally {
      setLoading(false);
    }
  }, [action, actorId, days]);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo(() => {
    const rows = page?.entries ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (e) =>
        e.summary.toLowerCase().includes(q) ||
        e.actorLabel.toLowerCase().includes(q) ||
        e.targetId.toLowerCase().includes(q) ||
        (ACTION_LABELS[e.action] ?? e.action).toLowerCase().includes(q)
    );
  }, [page, query]);

  /** Regroupement par jour pour une lecture naturelle. */
  const groups = useMemo(() => {
    const map = new Map<string, AuditEntry[]>();
    for (const e of entries) {
      const key = dayLabel(e.createdAt);
      const list = map.get(key);
      if (list) list.push(e);
      else map.set(key, [e]);
    }
    return [...map.entries()];
  }, [entries]);

  return (
    <div className="space-y-3">
      <div className="glass-card rounded-2xl p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 font-display text-[14px] font-semibold text-ink">
              <History className="h-4 w-4 text-betclic-red" strokeWidth={2.3} />
              Journal d&apos;audit
            </h2>
            <p className="mt-0.5 text-[10.5px] leading-relaxed text-mist">
              {page
                ? `${page.total} action(s) sur ${days} jour(s) · conservé ${page.retentionDays} jours`
                : "Chaque action de l'administration est enregistrée ici."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-slate-700/80 px-3 text-[11px] font-medium text-white active:scale-95"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} strokeWidth={2.4} />
            Actualiser
          </button>
        </div>

        {/* Recherche */}
        <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-edge bg-elev/60 px-3">
          <Search className="h-3.5 w-3.5 text-dim" strokeWidth={2.4} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Chercher un joueur, un montant, une action…"
            className="h-10 w-full bg-transparent text-[12px] text-ink outline-none placeholder:text-dim"
          />
        </div>

        {/* Filtres */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Filter className="h-3.5 w-3.5 text-dim" strokeWidth={2.4} />
          <select
            value={action}
            onChange={(e) => setAction(e.target.value)}
            className="h-8 rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none"
          >
            <option value="all">Toutes les actions</option>
            {(page?.actions ?? []).map((a) => (
              <option key={a.action} value={a.action}>
                {ACTION_LABELS[a.action] ?? a.action} ({a.count})
              </option>
            ))}
          </select>
          <select
            value={actorId ?? 0}
            onChange={(e) => setActorId(Number(e.target.value) || null)}
            className="h-8 rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none"
          >
            <option value={0}>Tous les auteurs</option>
            {(page?.actors ?? []).map((a) => (
              <option key={a.actorId} value={a.actorId}>
                {a.actorLabel} ({a.count})
              </option>
            ))}
          </select>
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="h-8 rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none"
          >
            {[1, 7, 30, 90].map((d) => (
              <option key={d} value={d}>
                {d === 1 ? "24 h" : `${d} jours`}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error ? (
        <div className="flex items-center gap-2 rounded-xl border border-betclic-red/30 bg-betclic-red/8 px-3 py-2 text-[11px] font-medium text-betclic-red">
          <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={2.3} />
          {error}
        </div>
      ) : null}

      {loading && !page ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-dim" />
        </div>
      ) : entries.length === 0 ? (
        <div className="glass-card rounded-2xl px-4 py-8 text-center text-[11.5px] text-mist">
          Aucune action enregistrée sur cette période.
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map(([day, rows]) => (
            <div key={day}>
              <p className="mb-1.5 px-1 font-display text-[10.5px] font-semibold uppercase tracking-wider text-dim">
                {day} · {rows.length} action(s)
              </p>
              <div className="space-y-1.5">
                {rows.map((e) => {
                  const critical = CRITICAL.has(e.action);
                  const open = expanded === e.id;
                  const detail = detailLine(e);
                  return (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => setExpanded(open ? null : e.id)}
                      className={cn(
                        "w-full rounded-xl border px-3 py-2 text-left transition-colors",
                        critical
                          ? "border-amber-500/25 bg-amber-500/5"
                          : "border-edge bg-white/70",
                        open && "ring-1 ring-ink/10"
                      )}
                    >
                      <div className="flex items-start gap-2">
                        <span className="mt-0.5 shrink-0 font-display text-[10.5px] font-semibold tabular-nums text-dim">
                          {timeLabel(e.createdAt)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold",
                                ACTION_TINT[e.targetType] ?? "bg-slate-500/10 text-slate-700"
                              )}
                            >
                              {ACTION_LABELS[e.action] ?? e.action}
                            </span>
                            {critical ? (
                              <AlertTriangle className="h-3 w-3 text-amber-600" strokeWidth={2.4} />
                            ) : null}
                            {e.action === "grantAdmin" || e.action === "revokeAdmin" ? (
                              <ShieldCheck className="h-3 w-3 text-violet-600" strokeWidth={2.4} />
                            ) : null}
                          </div>
                          <p className="mt-1 text-[11.5px] leading-snug text-ink">{e.summary}</p>
                          <p className="mt-0.5 flex items-center gap-1 text-[10px] text-dim">
                            <UserCog className="h-2.5 w-2.5" strokeWidth={2.4} />
                            {e.actorLabel}
                            {detail ? <span className="text-mist"> · {detail}</span> : null}
                          </p>
                          {open && e.details ? (
                            <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg bg-slate-900/90 p-2 text-[9.5px] leading-relaxed text-slate-100">
                              {JSON.stringify(e.details, null, 2)}
                            </pre>
                          ) : null}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
