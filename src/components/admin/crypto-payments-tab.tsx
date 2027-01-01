"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Coins,
  Copy,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
} from "lucide-react";
import { cn } from "@/lib/format";

interface CryptoConfig {
  enabled: boolean;
  windowMinutes: number;
  maxOpenPerUser: number;
  maxSubmitsPerHour: number;
  maxAttemptsPerDeposit: number;
  minUsdt: number;
  maxUsdt: number;
  usdtEurRate: number;
  requiredConfirmations: number;
}

interface CryptoDepositRow {
  ref: string;
  userId: number;
  status: string;
  amountUsdt: number;
  amountEur: number;
  creditedAmountEur: number | null;
  txHash: string | null;
  failCode: string | null;
  attempts: number;
  createdAt: string;
}

interface CryptoOverview {
  config: CryptoConfig;
  settingsEnabled: boolean;
  addressConfigured: boolean;
  receivingAddress: string | null;
  enabled: boolean;
  stats: {
    awaitingTransfer: number;
    verifying: number;
    detected: number;
    creditedCount: number;
    creditedTotalEur: number;
  };
  deposits: CryptoDepositRow[];
}

const STATUS_LABEL: Record<string, { label: string; className: string }> = {
  awaiting_transfer: { label: "En attente du transfert", className: "bg-elev text-mist" },
  verifying: { label: "Vérification en cours", className: "bg-amber-50 text-amber-700" },
  detected: { label: "Détectée — confirmations", className: "bg-amber-50 text-amber-700" },
  credited: { label: "Crédité", className: "bg-win/12 text-win" },
  invalid: { label: "Invalide", className: "bg-betclic-red/10 text-betclic-red" },
  already_used: { label: "TXID déjà utilisé", className: "bg-betclic-red/10 text-betclic-red" },
  expired: { label: "Expiré", className: "bg-elev text-dim" },
  failed: { label: "Échec définitif", className: "bg-betclic-red/10 text-betclic-red" },
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function eur(value: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(value)} €`;
}

export function CryptoPaymentsTab() {
  const [data, setData] = useState<CryptoOverview | null>(null);
  const [config, setConfig] = useState<CryptoConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        const res = await fetch("/api/admin/crypto-payments", {
          credentials: "include",
          cache: "no-store",
        });
        const json = await res.json();
        if (!active) return;
        if (!res.ok) throw new Error(json?.error ?? "Chargement impossible");
        const overview = json as CryptoOverview;
        setData(overview);
        setConfig(overview.config);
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
    };
    void run();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const act = async (payload: Record<string, unknown>, key: string): Promise<CryptoOverview | null> => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/crypto-payments", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Action impossible");
      const overview = json as CryptoOverview;
      setData(overview);
      setConfig(overview.config);
      return overview;
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Action impossible" });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const saveConfig = async () => {
    if (!config) return;
    const res = await act({ action: "saveConfig", config }, "config");
    if (res) setNotice({ kind: "ok", text: "Configuration enregistrée" });
  };

  const runTick = async () => {
    const res = await act({ action: "tick" }, "tick");
    if (res) setNotice({ kind: "ok", text: "Surveillance relancée : transferts synchronisés et demandes re-vérifiées" });
  };

  const setNum = (key: keyof CryptoConfig, value: string) => {
    setConfig((prev) => (prev ? { ...prev, [key]: Number(value) } : prev));
  };

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-dim" />
      </div>
    );
  }

  const stats = data?.stats;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="mt-0.5 text-[10.5px] text-mist">
          USDT sur TRON (TRC20) · vérification on-chain du TXID via TronGrid
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy === "tick"}
            onClick={() => void runTick()}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-elev px-3 font-display text-[10px] font-medium text-ink hover:bg-edge disabled:opacity-50"
          >
            {busy === "tick" ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
            Relancer la surveillance
          </button>
          <button
            type="button"
            onClick={() => setReloadKey((n) => n + 1)}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-elev px-3 font-display text-[10px] font-medium text-ink hover:bg-edge"
          >
            <RefreshCw className={cn("h-3 w-3", busy === "reload" && "animate-spin")} />
            Rafraîchir
          </button>
        </div>
      </div>

      {notice ? (
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-[10.5px] font-medium",
            notice.kind === "ok" ? "bg-win/10 text-win" : "bg-betclic-red/10 text-betclic-red"
          )}
        >
          {notice.text}
        </p>
      ) : null}

      {!data?.addressConfigured ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[10.5px] text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Adresse de réception absente ou invalide : définissez la variable d’environnement{" "}
            <code className="font-semibold">CRYPTO_TRON_RECEIVING_ADDRESS</code> avec une adresse
            TRON valide (Base58, commence par « T ») sur Vercel, puis <b>redéployez</b>. Sans elle,
            le moyen de paiement reste masqué pour les joueurs, même si l’interrupteur ci-dessous
            est activé.
          </span>
        </div>
      ) : data?.enabled ? (
        <div className="flex items-start gap-2 rounded-xl border border-win/30 bg-win/10 px-3 py-2 text-[10.5px] text-win">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">
            Canal actif : l’option « USDT (TRON) » est visible dans l’écran de dépôt.
            Adresse de réception :{" "}
            <code className="break-all font-semibold">{data.receivingAddress}</code>{" "}
            <button
              type="button"
              onClick={() => {
                if (!data.receivingAddress) return;
                void navigator.clipboard.writeText(data.receivingAddress).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1_800);
                });
              }}
              className="ml-1 inline-flex items-center gap-1 rounded-md bg-white/70 px-1.5 py-0.5 font-display text-[9.5px] font-semibold text-win"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? "Copié" : "Copier"}
            </button>
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-xl border border-edge bg-elev/60 px-3 py-2 text-[10.5px] text-mist">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Adresse configurée, mais canal désactivé : activez l’interrupteur ci-dessous
            (et vérifiez le taux EUR/USDT) pour afficher l’option aux joueurs.
          </span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="En vérification" value={String((stats?.verifying ?? 0) + (stats?.detected ?? 0))} sub="TXID soumis" />
        <Stat label="En attente d’envoi" value={String(stats?.awaitingTransfer ?? 0)} sub="demandes ouvertes" />
        <Stat label="Crédités" value={String(stats?.creditedCount ?? 0)} sub={eur(stats?.creditedTotalEur ?? 0)} tone="win" />
        <Stat label="Taux actuel" value={config ? `${config.usdtEurRate} €/USDT` : "—"} sub="figé par demande" />
      </div>

      {config ? (
        <section className="glass-card rounded-2xl p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 font-display text-[11px] font-semibold text-ink">
              <Coins className="h-3.5 w-3.5 text-mist" />
              Configuration
            </h3>
            <button
              type="button"
              disabled={busy === "config"}
              onClick={() => void saveConfig()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-betclic-red px-3 font-display text-[10px] font-medium text-white disabled:opacity-50"
            >
              {busy === "config" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              Enregistrer
            </button>
          </div>

          <label className="mt-3 flex items-center gap-2 text-[10.5px] text-ink">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
              className="h-3.5 w-3.5 accent-[#dc1026]"
            />
            Activer le dépôt USDT (TRON) pour les joueurs
            {data?.settingsEnabled && !config.enabled ? (
              <span className="text-[9.5px] text-mist">(activé via l’ancienne case des moyens de paiement)</span>
            ) : null}
          </label>

          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
            <NumField label="Taux EUR / USDT" value={config.usdtEurRate} step="0.001" onChange={(v) => setNum("usdtEurRate", v)} />
            <NumField label="Minimum (USDT)" value={config.minUsdt} step="0.01" onChange={(v) => setNum("minUsdt", v)} />
            <NumField label="Maximum (USDT)" value={config.maxUsdt} step="1" onChange={(v) => setNum("maxUsdt", v)} />
            <NumField label="Confirmations requises" value={config.requiredConfirmations} step="1" onChange={(v) => setNum("requiredConfirmations", v)} />
            <NumField label="Fenêtre de validité (min)" value={config.windowMinutes} step="60" onChange={(v) => setNum("windowMinutes", v)} />
            <NumField label="Demandes ouvertes max / joueur" value={config.maxOpenPerUser} step="1" onChange={(v) => setNum("maxOpenPerUser", v)} />
            <NumField label="Soumissions max / heure" value={config.maxSubmitsPerHour} step="1" onChange={(v) => setNum("maxSubmitsPerHour", v)} />
            <NumField label="Vérifications max / demande" value={config.maxAttemptsPerDeposit} step="1" onChange={(v) => setNum("maxAttemptsPerDeposit", v)} />
          </div>

          <p className="mt-2 text-[9.5px] leading-relaxed text-dim">
            Le taux est figé sur chaque demande à sa création : le changer n’affecte que les
            nouvelles demandes. L’adresse de réception ne se règle pas ici (variable
            d’environnement{" "}
            <code>CRYPTO_TRON_RECEIVING_ADDRESS</code>, rotation par redéploiement).
          </p>
        </section>
      ) : null}

      <section className="glass-card rounded-2xl p-3">
        <h3 className="font-display text-[11px] font-semibold text-ink">Demandes récentes</h3>
        {data && data.deposits.length > 0 ? (
          <div className="mt-2 flex flex-col gap-1.5">
            {data.deposits.map((d) => {
              const st = STATUS_LABEL[d.status] ?? { label: d.status, className: "bg-elev text-mist" };
              return (
                <div key={d.ref} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge-soft bg-surface px-2.5 py-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-semibold text-ink">
                      <span className="font-mono">{d.ref}</span>
                      <span className={cn("rounded-full px-1.5 py-0.5 text-[8.5px] font-semibold", st.className)}>
                        {st.label}
                      </span>
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[9px] text-mist">
                      Joueur #{d.userId} · {d.amountUsdt} USDT ({eur(d.amountEur)})
                      {d.txHash ? ` · TX ${d.txHash.slice(0, 10)}…` : ""}
                      {d.failCode ? ` · ${d.failCode}` : ""} · {d.attempts} essai(s)
                    </p>
                  </div>
                  <span className="text-[9.5px] text-dim">{when(d.createdAt)}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-2 text-[10.5px] text-mist">Aucune demande pour le moment.</p>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "win" | "warn" }) {
  return (
    <div className="glass-card rounded-2xl p-3">
      <p className="text-[9px] font-semibold uppercase tracking-wider text-dim">{label}</p>
      <p className={cn("mt-1 font-display text-[16px] font-bold tabular-nums", tone === "win" ? "text-win" : tone === "warn" ? "text-amber-600" : "text-ink")}>
        {value}
      </p>
      {sub ? <p className="mt-0.5 text-[9.5px] text-mist">{sub}</p> : null}
    </div>
  );
}

function NumField({
  label,
  value,
  step,
  onChange,
}: {
  label: string;
  value: number;
  step: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[9.5px] font-semibold uppercase tracking-wider text-dim">{label}</span>
      <input
        type="number"
        inputMode="decimal"
        step={step}
        min={0}
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-lg border border-edge bg-white px-2.5 font-display text-[12px] font-semibold tabular-nums text-ink outline-none focus:border-betclic-red"
      />
    </label>
  );
}
