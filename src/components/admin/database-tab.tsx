"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Download,
  DownloadCloud,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  ServerCog,
  Trash2,
  Upload,
  UploadCloud,
} from "lucide-react";
import { cn } from "@/lib/format";
import { ExportCard } from "@/components/admin/export-card";

interface TableRow {
  name: string;
  rows: number;
  sizeBytes: number;
  timestampColumn: string | null;
}

interface ArchiveStatus {
  at: string;
  retentionDays: number;
  totalRows: number;
  totalDeleted: number;
  remaining: Record<string, number>;
  tables: Array<{ table: string; rows: number; deleted: number; error?: string }>;
  trigger?: string;
}

interface EgressRoute {
  route: string;
  queries: number;
  rows: number;
  bytes: number;
  bytesPerHour: number;
  share: number;
  windowBytes: number;
  windowQueries: number;
}

interface DbEgress {
  startedAt: string;
  uptimeMs: number;
  windowMs: number;
  totalQueries: number;
  totalRows: number;
  totalBytes: number;
  bytesPerHour: number;
  monthlyEstimateBytes: number;
  routeEnters?: number;
  hintAttributions?: number;
  routes: EgressRoute[];
}

interface DbInfo {
  host: string;
  database: string;
  serverVersion: string;
  usesPooler: boolean;
  sizeBytes: number;
  tables: TableRow[];
  purgeable: string[];
  archive: ArchiveStatus | null;
  egress?: DbEgress;
}

function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 o";
  const units = ["o", "Ko", "Mo", "Go"];
  let v = value;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function count(value: number): string {
  return new Intl.NumberFormat("fr-FR").format(value);
}

export function DatabaseTab() {
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [purgeDays, setPurgeDays] = useState(90);
  const [confirmTable, setConfirmTable] = useState<string | null>(null);
  const [confirmHistory, setConfirmHistory] = useState(false);
  const [historyText, setHistoryText] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [test, setTest] = useState<
    | null
    | { ok: boolean; error?: string; host?: string; version?: string; tables?: number; hasSchema?: boolean }
  >(null);
  const [transfer, setTransfer] = useState<
    | null
    | {
        ok: boolean;
        error?: string;
        targetHost?: string;
        sourceHost?: string;
        direction?: "push" | "pull";
        copied: Array<{ table: string; rows: number; error?: string }>;
        skipped: string[];
      }
  >(null);
  const [replaceTarget, setReplaceTarget] = useState(false);
  const [direction, setDirection] = useState<"push" | "pull">("push");

  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((n) => n + 1), []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await fetch("/api/admin/database", {
          credentials: "include",
          cache: "no-store",
        });
        const data = await res.json();
        if (!active) return;
        if (!res.ok) throw new Error(data?.error ?? "Chargement impossible");
        setInfo(data as DbInfo);
      } catch (err) {
        if (active) {
          setNotice({
            kind: "error",
            text: err instanceof Error ? err.message : "Chargement impossible",
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const act = async (payload: Record<string, unknown>, key: string): Promise<Record<string, unknown> | null> => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/database", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Action impossible");
      return data as Record<string, unknown>;
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Action impossible" });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const backupAll = () => {
    window.location.href = "/api/admin/database/backup";
  };

  /* ── Réglages : export / restauration ── */
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const restoreSettings = async (file: File) => {
    setRestoreBusy(true);
    setRestoreMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { settings?: Record<string, unknown> };
      const payload = parsed.settings ?? (parsed as unknown as Record<string, unknown>);
      const res = await fetch("/api/admin/settings/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: payload }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        applied?: string[];
        rejected?: string[];
        unknown?: string[];
        error?: string;
      };
      if (!res.ok) {
        setRestoreMsg({ kind: "err", text: body.error ?? "Restauration refusée" });
        return;
      }
      const applied = body.applied?.length ?? 0;
      const rejected = (body.rejected?.length ?? 0) + (body.unknown?.length ?? 0);
      setRestoreMsg({
        kind: applied ? "ok" : "err",
        text: applied
          ? `${applied} réglage(s) restauré(s)${rejected ? `, ${rejected} ignoré(s) car invalide(s)` : ""}.`
          : "Aucun réglage reconnu dans ce fichier.",
      });
    } catch {
      setRestoreMsg({ kind: "err", text: "Fichier illisible (JSON attendu)" });
    } finally {
      setRestoreBusy(false);
    }
  };

  const testConnection = async () => {
    setTest(null);
    setTransfer(null);
    const data = await act({ action: "test-target", url: targetUrl }, "test");
    if (data) setTest(data as typeof test);
  };

  const runTransfer = async () => {
    setTransfer(null);
    const data = await act(
      { action: "transfer", url: targetUrl, replace: replaceTarget, direction },
      "transfer"
    );
    if (data) {
      setTransfer(data as typeof transfer);
      setNotice({
        kind: data.ok ? "ok" : "error",
        text: data.ok ? "Transfert terminé" : String(data.error ?? "Transfert incomplet"),
      });
      reload();
    }
  };

  const archiveNow = async () => {
    const data = await act({ action: "archive-now" }, "archive");
    if (data) {
      setNotice({
        kind: data.ok ? "ok" : "error",
        text: data.ok
          ? `Archivage terminé · ${count(Number(data.totalRows ?? 0))} ligne(s)`
          : String(data.error ?? data.reason ?? "Archivage incomplet"),
      });
      reload();
    }
  };

  const resetEgress = async () => {
    const data = await act({ action: "reset-egress" }, "egress-reset");
    if (data) {
      setNotice({ kind: "ok", text: "Compteur de transfert remis à zéro" });
      reload();
    }
  };

  const purgeHistory = async (table: TableRow) => {
    if (!table.timestampColumn) return;
    const data = await act(
      {
        action: "purge-history",
        table: table.name,
        column: table.timestampColumn,
        days: purgeDays,
      },
      `history-${table.name}`
    );
    if (data) {
      setNotice({
        kind: "ok",
        text: `${count(Number(data.deleted ?? 0))} ligne(s) supprimée(s) dans ${table.name}`,
      });
      reload();
    }
  };

  const purgeAll = async () => {
    const data = await act({ action: "purge-history-all", days: purgeDays }, "purge-all");
    if (data) {
      setNotice({
        kind: "ok",
        text: `${count(Number(data.total ?? 0))} ligne(s) de plus de ${purgeDays} jours supprimées`,
      });
      setConfirmHistory(false);
      setHistoryText("");
      reload();
    }
  };

  const purgeFull = async () => {
    if (!confirmTable) return;
    const data = await act(
      { action: "purge-table", table: confirmTable, confirm: confirmText },
      `purge-${confirmTable}`
    );
    if (data) {
      setNotice({
        kind: "ok",
        text: `${count(Number(data.deleted ?? 0))} ligne(s) supprimées dans ${confirmTable}`,
      });
      setConfirmTable(null);
      setConfirmText("");
      reload();
    }
  };

  return (
    <div className="space-y-3">
      <section className="glass-card rounded-xl p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-1.5 font-display text-[14px] font-bold text-ink">
              <Database className="h-4 w-4 text-betclic-red" strokeWidth={2.3} />
              Base de données
            </h1>
            <p className="mt-0.5 text-[10.5px] text-mist">
              Sauvegarde, transfert vers une autre base et nettoyage de l&apos;historique.
            </p>
          </div>
          <button
            type="button"
            onClick={reload}
            disabled={loading}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-elev px-2.5 font-display text-[10.5px] font-medium text-ink active:bg-edge disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} strokeWidth={2.2} />
            Actualiser
          </button>
        </div>

        {info && (
          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[
              ["Serveur", info.host],
              ["Base", info.database],
              ["Taille", bytes(info.sizeBytes)],
              ["Tables", count(info.tables.length)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-elev px-2.5 py-1.5">
                <p className="text-[9px] font-medium uppercase tracking-wider text-dim">{label}</p>
                <p className="truncate font-display text-[11px] font-medium text-ink" title={value}>
                  {value}
                </p>
              </div>
            ))}
          </div>
        )}
        {info && (
          <p className="mt-2 text-[10px] leading-relaxed text-dim">
            {info.serverVersion}
            {info.usesPooler ? " · connexion poolée" : ""} · URL lue depuis la variable Vercel{" "}
            <code className="rounded bg-elev px-1 py-0.5 text-[9.5px]">DATABASE_URL</code>
          </p>
        )}
      </section>

      {notice && (
        <p
          className={cn(
            "rounded-xl px-3 py-2 text-[10.5px] font-medium",
            notice.kind === "ok"
              ? "bg-emerald-500/10 text-emerald-800"
              : "bg-betclic-red/10 text-betclic-red"
          )}
        >
          {notice.text}
        </p>
      )}

      {/* ── Sauvegarde ── */}
      <section className="glass-card rounded-xl p-4">
        <h2 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
          <HardDriveDownload className="h-4 w-4 text-betclic-red" strokeWidth={2.2} />
          Sauvegarde complète
        </h2>
        <p className="mt-1 text-[10.5px] leading-relaxed text-mist">
          Télécharge un fichier SQL contenant toutes les données (joueurs, paris, dépôts, retraits,
          réglages…). Le fichier se restaure sur une base où l&apos;application a déjà créé ses
          tables.
        </p>
        <button
          type="button"
          onClick={backupAll}
          className="mt-2.5 inline-flex h-10 items-center gap-1.5 rounded-xl bg-betclic-red px-4 font-display text-[11px] font-medium text-white active:scale-[0.99]"
        >
          <Download className="h-4 w-4" strokeWidth={2.4} />
          Télécharger la sauvegarde (.sql)
        </button>

        <div className="mt-3 border-t border-edge pt-3">
          <p className="text-[10.5px] font-semibold text-ink">Réglages (plus léger, rejouable en un clic)</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-mist">
            Exporte tes réglages dans un petit fichier JSON : bonus, marges, maintenance, paiement
            SMS, textes… Le restaurer remet tout en place. Les valeurs douteuses sont ignorées.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <a
              href="/api/admin/settings/export"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-edge bg-white px-3 font-display text-[10.5px] font-semibold text-ink active:scale-[0.99]"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={2.4} />
              Exporter les réglages
            </a>
            <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-edge bg-white px-3 font-display text-[10.5px] font-semibold text-ink active:scale-[0.99]">
              {restoreBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" strokeWidth={2.4} />
              )}
              Restaurer depuis un fichier
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void restoreSettings(f);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          {restoreMsg ? (
            <p
              className={cn(
                "mt-2 rounded-lg px-2.5 py-1.5 text-[10.5px] font-medium",
                restoreMsg.kind === "ok"
                  ? "bg-emerald-500/12 text-emerald-700"
                  : "bg-betclic-red/10 text-betclic-red"
              )}
            >
              {restoreMsg.text}
            </p>
          ) : null}
        </div>
      </section>

      {/* ── Exports comptables ── */}
      <ExportCard />

      {/* ── Autre base : test + transfert ── */}
      <section className="glass-card rounded-xl p-4">
        <h2 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
          <ServerCog className="h-4 w-4 text-betclic-red" strokeWidth={2.2} />
          Autre base de données
        </h2>
        <p className="mt-1 text-[10.5px] leading-relaxed text-mist">
          Colle l&apos;URL d&apos;une autre base PostgreSQL pour la tester, puis copier les données dans
          un sens ou dans l&apos;autre. L&apos;URL n&apos;est jamais enregistrée. Pour que le site
          utilise cette base, remplace ensuite{" "}
          <code className="rounded bg-elev px-1 py-0.5 text-[9.5px]">DATABASE_URL</code> dans les
          variables d&apos;environnement Vercel, puis redéploie.
        </p>
        <input
          type="text"
          value={targetUrl}
          onChange={(e) => {
            setTargetUrl(e.target.value);
            setTest(null);
            setTransfer(null);
          }}
          placeholder="postgresql://user:motdepasse@host:5432/base"
          spellCheck={false}
          autoComplete="off"
          className="mt-2.5 h-10 w-full rounded-xl border border-edge bg-white px-3 font-mono text-[10.5px] text-ink outline-none focus:border-ink"
        />
        <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-xl bg-elev p-1">
          {(
            [
              { id: "push" as const, label: "Base active → cette URL" },
              { id: "pull" as const, label: "Cette URL → base active" },
            ]
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setDirection(opt.id);
                setTransfer(null);
              }}
              className={cn(
                "h-8 rounded-lg font-display text-[10px] font-medium transition",
                direction === opt.id ? "bg-white text-ink shadow-sm" : "text-mist"
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void testConnection()}
            disabled={!targetUrl.trim() || busy === "test"}
            className="inline-flex h-9 items-center gap-1 rounded-xl bg-elev px-3 font-display text-[10.5px] font-medium text-ink active:bg-edge disabled:opacity-40"
          >
            {busy === "test" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Tester la connexion
          </button>
          <button
            type="button"
            onClick={() => void runTransfer()}
            disabled={!targetUrl.trim() || busy === "transfer"}
            className="inline-flex h-9 items-center gap-1 rounded-xl bg-betclic-red px-3 font-display text-[10.5px] font-medium text-white disabled:opacity-40"
          >
            {busy === "transfer" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : direction === "pull" ? (
              <DownloadCloud className="h-3.5 w-3.5" />
            ) : (
              <UploadCloud className="h-3.5 w-3.5" />
            )}
            {direction === "pull" ? "Importer dans la base active" : "Copier vers cette base"}
          </button>
          <a
            href="https://vercel.com/ltds2/be-plateform/settings/environment-variables"
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-1 rounded-xl border border-edge px-3 font-display text-[10.5px] font-medium text-ink"
          >
            Variables Vercel
          </a>
        </div>

        <label className="mt-2 flex items-center gap-2 text-[10.5px] text-mist">
          <input
            type="checkbox"
            checked={replaceTarget}
            onChange={(e) => setReplaceTarget(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-edge"
          />
          Vider les tables de la base de destination avant le transfert
        </label>

        {test && (
          <div
            className={cn(
              "mt-2.5 rounded-xl px-3 py-2 text-[10.5px] leading-relaxed",
              test.ok ? "bg-emerald-500/10 text-emerald-900" : "bg-betclic-red/10 text-betclic-red"
            )}
          >
            {test.ok
              ? `Connexion réussie · ${test.host} · ${test.version} · ${test.tables} table(s)${test.hasSchema ? " · schéma Pulse détecté" : " · schéma Pulse ABSENT"}`
              : test.error}
          </div>
        )}

        {transfer && (
          <div className="mt-2.5 rounded-xl bg-elev px-3 py-2 text-[10.5px] text-ink">
            <p className="font-medium">
              {transfer.ok ? "Transfert effectué" : "Transfert incomplet"} ·{" "}
              {transfer.sourceHost ?? "base active"} → {transfer.targetHost}
            </p>
            <p className="mt-0.5 text-mist">
              {count(transfer.copied.reduce((s, c) => s + (c.rows ?? 0), 0))} ligne(s) copiée(s) sur{" "}
              {transfer.copied.length} table(s).
            </p>
            {transfer.error && <p className="mt-1 text-betclic-red">{transfer.error}</p>}
            {transfer.copied.some((c) => c.error) && (
              <ul className="mt-1 space-y-0.5 text-[10px] text-betclic-red">
                {transfer.copied
                  .filter((c) => c.error)
                  .map((c) => (
                    <li key={c.table}>
                      · {c.table} : {c.error}
                    </li>
                  ))}
              </ul>
            )}
            {transfer.skipped.length > 0 && (
              <p className="mt-1 text-[10px] text-amber-800">
                Reportées (temps limite) : {transfer.skipped.join(", ")} — relance le transfert.
              </p>
            )}
          </div>
        )}
      </section>

      {/* ── Archivage R2 ── */}
      <section className="glass-card rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
            <Archive className="h-4 w-4 text-betclic-red" strokeWidth={2.2} />
            Archivage automatique
          </h2>
          <button
            type="button"
            onClick={() => void archiveNow()}
            disabled={busy === "archive"}
            className="inline-flex h-8 items-center gap-1 rounded-xl bg-elev px-2.5 font-display text-[10px] font-medium text-ink active:bg-edge disabled:opacity-40"
          >
            {busy === "archive" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Archive className="h-3.5 w-3.5" />
            )}
            Archiver maintenant
          </button>
        </div>
        <p className="mt-1 text-[10.5px] leading-relaxed text-mist">
          Chaque nuit, les paris réglés de plus de {info?.archive?.retentionDays ?? 365} jours sont
          chiffrés sur R2 puis supprimés de la base. Une ligne n&apos;est effacée qu&apos;après
          vérification du fichier.
        </p>
        {info?.archive ? (
          <p className="mt-2 text-[10.5px] text-ink">
            Dernier passage ·{" "}
            {new Date(info.archive.at).toLocaleString("fr-FR", {
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })}{" "}
            · {count(info.archive.totalRows)} ligne(s) archivée(s) ·{" "}
            {Object.entries(info.archive.remaining)
              .map(([table, n]) => `${table} ${n < 0 ? "?" : count(n)}`)
              .join(" · ")}
          </p>
        ) : (
          <p className="mt-2 text-[10.5px] text-mist">Aucun passage encore exécuté.</p>
        )}
        {info?.archive?.tables?.some((t) => t.error) && (
          <p className="mt-1 text-[10px] text-betclic-red">
            {info.archive.tables
              .filter((t) => t.error)
              .map((t) => `${t.table} : ${t.error}`)
              .join(" · ")}
          </p>
        )}
      </section>

      {/* ── Transfert réseau par route ── */}
      <section className="glass-card rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
            <Activity className="h-4 w-4 text-betclic-red" strokeWidth={2.2} />
            Transfert réseau par route
          </h2>
          <button
            type="button"
            onClick={() => void resetEgress()}
            disabled={busy === "egress-reset"}
            className="inline-flex h-8 items-center gap-1 rounded-xl bg-elev px-2.5 font-display text-[10px] font-medium text-ink active:bg-edge disabled:opacity-40"
          >
            {busy === "egress-reset" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Remettre à zéro
          </button>
        </div>
        <p className="mt-1 text-[10.5px] leading-relaxed text-mist">
          Octets réellement renvoyés par PostgreSQL, mesurés à la sortie du pool et attribués à la
          route qui a déclenché la requête. Quota Neon Free : 5 Go par mois. Chiffres de cette
          instance uniquement (la mémoire repart à zéro au redémarrage).
        </p>

        {info?.egress ? (
          <>
            <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl bg-elev px-3 py-2">
                <p className="text-[9.5px] uppercase tracking-wide text-mist">Depuis</p>
                <p className="mt-0.5 text-[11.5px] font-medium text-ink">
                  {count(Math.round(info.egress.uptimeMs / 60_000))} min
                </p>
              </div>
              <div className="rounded-xl bg-elev px-3 py-2">
                <p className="text-[9.5px] uppercase tracking-wide text-mist">Octets lus</p>
                <p className="mt-0.5 text-[11.5px] font-medium text-ink">
                  {bytes(info.egress.totalBytes)}
                </p>
              </div>
              <div className="rounded-xl bg-elev px-3 py-2">
                <p className="text-[9.5px] uppercase tracking-wide text-mist">Par heure</p>
                <p className="mt-0.5 text-[11.5px] font-medium text-ink">
                  {bytes(info.egress.bytesPerHour)}
                </p>
              </div>
              <div className="rounded-xl bg-elev px-3 py-2">
                <p className="text-[9.5px] uppercase tracking-wide text-mist">Projection / mois</p>
                <p className="mt-0.5 text-[11.5px] font-medium text-ink">
                  {bytes(info.egress.monthlyEstimateBytes)}
                </p>
                <p className="text-[9px] text-mist">
                  {info.egress.monthlyEstimateBytes > 0
                    ? `${Math.round((info.egress.monthlyEstimateBytes / (5 * 1024 ** 3)) * 1000) / 10} % des 5 Go`
                    : "—"}
                </p>
              </div>
            </div>

            <p className="mt-2 text-[10px] text-mist">
              {count(info.egress.totalQueries)} requête(s) · {count(info.egress.totalRows)} ligne(s) ·
              fenêtre glissante {Math.round(info.egress.windowMs / 60_000)} min ·
              attribution : {count(info.egress.routeEnters ?? 0)} appel(s) de route tracé(s)
              {info.egress.hintAttributions
                ? ` · ${count(info.egress.hintAttributions)} requête(s) attribuée(s) par repli`
                : ""}
            </p>
            {(info.egress.routeEnters ?? 0) === 0 && (
              <p className="mt-1 text-[10px] text-amber-800">
                Aucun handler n&apos;a encore déclaré sa route sur cette instance : les requêtes des
                routes instrumentées apparaîtront après la première visite (rafraîchis cette page
                puis navigue sur l&apos;accueil).
              </p>
            )}

            {info.egress.routes.length === 0 ? (
              <p className="mt-2 text-[10.5px] text-mist">Aucune requête mesurée pour le moment.</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-[10.5px]">
                  <thead>
                    <tr className="text-[9.5px] uppercase tracking-wide text-mist">
                      <th className="py-1 pr-2 font-medium">Route</th>
                      <th className="py-1 pr-2 text-right font-medium">Req.</th>
                      <th className="py-1 pr-2 text-right font-medium">Lignes</th>
                      <th className="py-1 pr-2 text-right font-medium">Lus</th>
                      <th className="py-1 pr-2 text-right font-medium">/h</th>
                      <th className="py-1 text-right font-medium">Part</th>
                    </tr>
                  </thead>
                  <tbody>
                    {info.egress.routes.slice(0, 15).map((r) => (
                      <tr key={r.route} className="border-t border-edge/60">
                        <td className="py-1 pr-2 font-mono text-[10px] text-ink">{r.route}</td>
                        <td className="py-1 pr-2 text-right text-mist">{count(r.queries)}</td>
                        <td className="py-1 pr-2 text-right text-mist">{count(r.rows)}</td>
                        <td className="py-1 pr-2 text-right text-ink">{bytes(r.bytes)}</td>
                        <td className="py-1 pr-2 text-right text-mist">{bytes(r.bytesPerHour)}</td>
                        <td className="py-1 text-right text-mist">{r.share} %</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-1.5 text-[9.5px] leading-relaxed text-mist">
              La mention « (non attribué) » regroupe les requêtes déclenchées hors des routes
              instrumentées (tâches de fond, amorçage du schéma). Les octets sont une estimation de
              la taille utile des lignes, sans l&apos;en-tête du protocole. Quand le contexte
              asynchrone n&apos;est pas transmis par le serveur, la requête est rattachée à la
              dernière route déclarée il y a moins d&apos;une seconde (colonne identique, pas de
              doublon).
            </p>
          </>
        ) : (
          <p className="mt-2 text-[10.5px] text-mist">Compteur indisponible sur cette instance.</p>
        )}
      </section>

      {/* ── Données ── */}
      <section className="glass-card rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
            <Database className="h-4 w-4 text-betclic-red" strokeWidth={2.2} />
            Données & historique
          </h2>
          <label className="flex items-center gap-1.5 text-[10px] text-mist">
            Avant
            <input
              type="number"
              min={1}
              value={purgeDays}
              onChange={(e) => setPurgeDays(Math.max(1, Number(e.target.value) || 1))}
              className="h-8 w-16 rounded-lg border border-edge bg-white px-2 text-center text-[10.5px] text-ink outline-none"
            />
            jours
          </label>
        </div>

        <button
          type="button"
          onClick={() => {
            setConfirmHistory(true);
            setHistoryText("");
          }}
          className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-xl border border-betclic-red/40 px-3 font-display text-[10.5px] font-medium text-betclic-red active:bg-betclic-red/5"
        >
          <Trash2 className="h-3.5 w-3.5" strokeWidth={2.3} />
          Purger l&apos;historique de plus de {purgeDays} jours
        </button>

        {confirmHistory && (
          <div className="mt-2 rounded-xl border border-betclic-red/30 bg-betclic-red/5 p-3">
            <p className="text-[10.5px] font-medium text-ink">
              Supprimer l&apos;historique de plus de {purgeDays} jours ?
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-mist">
              Concerné : paris réglés, paris combinés et pronostics terminés, journaux techniques
              (webhooks, clés d&apos;idempotence), coupons enregistrés et jetons de réinitialisation
              expirés. Les joueurs, les soldes, les dépôts et les retraits ne sont pas touchés.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                value={historyText}
                onChange={(e) => setHistoryText(e.target.value.toUpperCase())}
                placeholder="PURGER"
                className="h-8 min-w-0 flex-1 rounded-lg border border-edge bg-white px-2 font-mono text-[10.5px] text-ink outline-none"
              />
              <button
                type="button"
                onClick={() => void purgeAll()}
                disabled={historyText !== "PURGER" || busy === "purge-all"}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-betclic-red px-3 text-[10px] font-medium text-white disabled:opacity-40"
              >
                {busy === "purge-all" && <Loader2 className="h-3 w-3 animate-spin" />}
                Purger
              </button>
              <button
                type="button"
                onClick={() => setConfirmHistory(false)}
                className="h-8 rounded-lg bg-elev px-3 text-[10px] font-medium text-ink"
              >
                Annuler
              </button>
            </div>
          </div>
        )}

        {loading && !info ? (
          <p className="mt-3 flex items-center gap-1.5 text-[10.5px] text-mist">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Inventaire en cours…
          </p>
        ) : (
          <div className="mt-2.5 overflow-hidden rounded-xl border border-edge">
            <table className="w-full text-left">
              <thead className="bg-elev">
                <tr className="text-[9px] uppercase tracking-wider text-dim">
                  <th className="px-2.5 py-1.5 font-medium">Table</th>
                  <th className="px-2 py-1.5 text-right font-medium">Lignes</th>
                  <th className="hidden px-2 py-1.5 text-right font-medium lg:table-cell">Taille</th>
                  <th className="px-2 py-1.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(info?.tables ?? []).map((table) => {
                  const purgeable = info?.purgeable.includes(table.name) ?? false;
                  return (
                    <tr key={table.name} className="border-t border-edge/70">
                      <td className="px-2.5 py-1.5 font-mono text-[10px] text-ink">{table.name}</td>
                      <td className="px-2 py-1.5 text-right text-[10px] tabular-nums text-ink">
                        {count(table.rows)}
                      </td>
                      <td className="hidden px-2 py-1.5 text-right text-[10px] tabular-nums text-mist lg:table-cell">
                        {bytes(table.sizeBytes)}
                      </td>
                      <td className="px-2 py-1.5">
                        {purgeable ? (
                          <div className="flex items-center justify-end gap-1">
                            {table.timestampColumn && table.rows > 0 && (
                              <button
                                type="button"
                                onClick={() => void purgeHistory(table)}
                                disabled={busy === `history-${table.name}`}
                                className="inline-flex h-7 items-center gap-1 rounded-lg bg-elev px-2 text-[9.5px] font-medium text-ink active:bg-edge disabled:opacity-50"
                                title={`Supprimer les lignes de plus de ${purgeDays} jours`}
                              >
                                {busy === `history-${table.name}` ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3 w-3" />
                                )}
                                &gt; {purgeDays} j
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmTable(table.name);
                                setConfirmText("");
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-lg bg-betclic-red/10 px-2 text-[9.5px] font-medium text-betclic-red"
                            >
                              <Trash2 className="h-3 w-3" />
                              Vider
                            </button>
                          </div>
                        ) : (
                          <p className="text-right text-[9.5px] text-dim">protégée</p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <p className="mt-2 flex items-start gap-1.5 text-[9.5px] leading-relaxed text-dim">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600" strokeWidth={2.2} />
          Les tables des joueurs, du solde et des réglages ne sont jamais vidables ici. Les
          suppressions sont définitives : télécharge une sauvegarde avant.
        </p>

        {confirmTable && (
          <div className="mt-2.5 rounded-xl border border-betclic-red/30 bg-betclic-red/5 p-3">
            <p className="text-[10.5px] font-medium text-ink">
              Vider <span className="font-mono">{confirmTable}</span> ? Toutes ses lignes seront
              supprimées définitivement.
            </p>
            <p className="mt-1 text-[10px] text-mist">
              Saisis <span className="font-mono text-ink">{confirmTable}</span> pour confirmer.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={confirmTable}
                className="h-8 min-w-0 flex-1 rounded-lg border border-edge bg-white px-2 font-mono text-[10.5px] text-ink outline-none"
              />
              <button
                type="button"
                onClick={() => void purgeFull()}
                disabled={confirmText !== confirmTable || busy === `purge-${confirmTable}`}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-betclic-red px-3 text-[10px] font-medium text-white disabled:opacity-40"
              >
                {busy === `purge-${confirmTable}` && <Loader2 className="h-3 w-3 animate-spin" />}
                Vider la table
              </button>
              <button
                type="button"
                onClick={() => setConfirmTable(null)}
                className="h-8 rounded-lg bg-elev px-3 text-[10px] font-medium text-ink"
              >
                Annuler
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
