"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Copy, Inbox, Loader2, MessageSquare, Radio, RefreshCw, Save, Send, Smartphone, ThumbsDown, Trash2 } from "lucide-react";
import { cn } from "@/lib/format";

interface SmsAccount {
  operator: "mtn" | "moov" | "celtiis";
  label: string;
  number: string;
  ussd: string;
  senders: string[];
}

interface SmsOverview {
  config: {
    enabled: boolean;
    accounts: SmsAccount[];
    senderWhitelist: string[];
    windowMinutes: number;
    maxOpenPerUser: number;
    maxSubmitsPerHour: number;
    gatewayConfigured: boolean;
  };
  stats: {
    todayCredited: number;
    todayAmountLocal: number;
    pending: number;
    unmatchedSms: number;
    unrecognizedSms: number;
  };
  device: {
    deviceId: string;
    label: string | null;
    appVersion: string | null;
    batteryLevel: number | null;
    pendingCount: number;
    lastSeenAt: string | null;
    lastSmsAt: string | null;
    smsCount: number;
    online: boolean;
    minutesOffline: number | null;
  } | null;
  payments: Array<{
    id: number;
    ref: string;
    user: string;
    userId: number;
    operator: string;
    amountLocal: number;
    status: "awaiting_transfer" | "submitted" | "credited" | "rejected" | "expired";
    clientTxnRef: string | null;
    attempts: number;
    failReason: string | null;
    reviewNote: string | null;
    createdAt: string;
    expiresAt: string;
    smsId: number | null;
  }>;
  inbox: Array<{
    id: number;
    sender: string;
    body: string;
    receivedAt: string;
    parseStatus: string;
    parsedAmount: number | null;
    parsedTxnRef: string | null;
    parsedOperator: string | null;
    parsedSenderName: string | null;
    matchResult: string | null;
    matchNote: string | null;
    matchedPaymentId: number | null;
  }>;
}

const STATUS_LABEL: Record<string, { label: string; className: string }> = {
  awaiting_transfer: { label: "En attente du transfert", className: "bg-elev text-mist" },
  submitted: { label: "ID soumis", className: "bg-amber-50 text-amber-700" },
  credited: { label: "Crédité", className: "bg-win/12 text-win" },
  rejected: { label: "Refusé", className: "bg-betclic-red/10 text-betclic-red" },
  expired: { label: "Expiré", className: "bg-elev text-dim" },
};

const MATCH_LABEL: Record<string, string> = {
  matched: "Rapproché",
  amount_mismatch: "Montant différent",
  txn_mismatch: "ID différent",
  expired: "Hors fenêtre",
  duplicate_use: "Déjà utilisé",
  ambiguous: "Ambigu",
  none: "Non rapproché",
};

function money(value: number): string {
  return new Intl.NumberFormat("fr-FR").format(Math.round(value)) + " FCFA";
}

function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function SmsCard({ sms }: { sms: SmsOverview["inbox"][number] }) {
  const match = MATCH_LABEL[sms.matchResult ?? "none"] ?? sms.matchResult;
  const pending = !sms.matchedPaymentId;
  return (
    <div
      className={cn(
        "rounded-lg border p-2.5",
        pending ? "border-amber-200 bg-amber-50/60" : "border-edge-soft bg-surface"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-display text-[10.5px] font-semibold text-ink">
          <span className="font-mono text-[9.5px] text-mist">{sms.sender}</span>
          <span className="rounded-full bg-win/12 px-1.5 py-0.5 text-[9px] font-semibold text-win">
            Analysé
          </span>
        </p>
        <span className="text-[9px] text-mist">{when(sms.receivedAt)}</span>
      </div>
      <p className="mt-0.5 font-mono text-[9px] text-mist">
        {sms.parsedAmount != null ? money(sms.parsedAmount) : "Montant illisible"} · ID :{" "}
        {sms.parsedTxnRef ?? "—"} · {match ?? "—"}
      </p>
      <p className="mt-1 whitespace-pre-wrap break-words text-[9.5px] leading-relaxed text-ink/80">
        {sms.body}
      </p>
      {sms.matchNote ? (
        <p className={cn("mt-1 text-[9px]", pending ? "text-amber-800" : "text-mist")}>
          {sms.matchNote}
        </p>
      ) : null}
    </div>
  );
}

export function SmsPaymentsTab() {
  const [data, setData] = useState<SmsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [showAllSms, setShowAllSms] = useState(false);

  // Formulaire de configuration (brouillon local).
  const [config, setConfig] = useState<SmsOverview["config"] | null>(null);
  const [noteById, setNoteById] = useState<Record<number, string>>({});
  const [testSender, setTestSender] = useState("Moov Money");
  const [testBody, setTestBody] = useState("");

  const reload = useCallback(() => setReloadKey((n) => n + 1), []);

  useEffect(() => {
    let active = true;
    const load = async (silent: boolean) => {
      try {
        const res = await fetch("/api/admin/sms-payments", {
          credentials: "include",
          cache: "no-store",
        });
        const json = await res.json();
        if (!active) return;
        if (!res.ok) throw new Error(json?.error ?? "Chargement impossible");
        const overview = json as SmsOverview;
        setData(overview);
        if (!silent) setConfig(overview.config);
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
    void load(false);
    // Rafraîchissement silencieux : l'état du téléphone doit être frais.
    const id = setInterval(() => void load(true), 10_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [reloadKey]);

  const act = async (payload: Record<string, unknown>, key: string): Promise<SmsOverview | null> => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/sms-payments", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Action impossible");
      if (json && typeof json === "object" && "payments" in json) {
        const overview = json as SmsOverview;
        setData(overview);
        return overview;
      }
      reload();
      return null;
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Action impossible" });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const pendingPayments = useMemo(
    () => (data?.payments ?? []).filter((p) => p.status === "submitted" || p.status === "awaiting_transfer"),
    [data?.payments]
  );
  const historyPayments = useMemo(
    () => (data?.payments ?? []).filter((p) => p.status !== "submitted" && p.status !== "awaiting_transfer"),
    [data?.payments]
  );
  // Seuls les SMS réellement analysés par le moteur de parsing sont affichés ;
  // les « unrecognized » (promos opérateur, formats inconnus) restent en base
  // pour l'analyse mais ne polluent plus l'écran.
  const analysedSms = useMemo(
    () => (data?.inbox ?? []).filter((s) => s.parseStatus === "parsed"),
    [data?.inbox]
  );

  useEffect(() => {
    if (!showAllSms) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowAllSms(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showAllSms]);

  const device = data?.device;
  const offlineAlert = !device || !device.online;

  const saveConfig = async () => {
    if (!config) return;
    const res = await act({ action: "saveConfig", config }, "config");
    if (res) {
      setConfig(res.config);
      setNotice({ kind: "ok", text: "Configuration enregistrée" });
    }
  };

  const validate = async (paymentId: number, smsId?: number | null) => {
    const note = (noteById[paymentId] ?? "").trim();
    if (note.length < 3) {
      setNotice({ kind: "error", text: "Indiquez un motif de validation (3 caractères minimum)" });
      return;
    }
    const res = await act(
      { action: "validate", paymentId, note, smsId: smsId ?? null },
      `validate-${paymentId}`
    );
    if (res) {
      const credited = (res as unknown as { creditedLocal?: number }).creditedLocal;
      setNotice({
        kind: "ok",
        text:
          typeof credited === "number"
            ? `Paiement validé — ${money(credited)} crédités`
            : "Paiement validé et solde crédité",
      });
    }
  };

  const reject = async (paymentId: number) => {
    const note = (noteById[paymentId] ?? "").trim();
    if (note.length < 3) {
      setNotice({ kind: "error", text: "Indiquez un motif de refus (3 caractères minimum)" });
      return;
    }
    const res = await act({ action: "reject", paymentId, note }, `reject-${paymentId}`);
    if (res) setNotice({ kind: "ok", text: "Paiement refusé" });
  };

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-dim" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* En-tête */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-[13px] font-bold text-ink">Paiement par SMS</h2>
          <p className="mt-0.5 text-[10.5px] text-mist">
            Mobile Money Bénin · validation par les SMS de confirmation du téléphone marchand
          </p>
        </div>
        <button
          type="button"
          onClick={reload}
          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-elev px-3 font-display text-[10px] font-medium text-ink hover:bg-edge"
        >
          <RefreshCw className={cn("h-3 w-3", busy === "reload" && "animate-spin")} />
          Rafraîchir
        </button>
      </div>

      {notice ? (
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-[10.5px] font-medium",
            notice.kind === "ok"
              ? "bg-win/10 text-win"
              : "bg-betclic-red/10 text-betclic-red"
          )}
        >
          {notice.text}
        </p>
      ) : null}

      {/* Alertes */}
      {!data?.config.gatewayConfigured ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[10.5px] text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Canal non armé : ajoutez la variable d&apos;environnement <code>SMS_GATEWAY_SECRET</code>{" "}
            (32 caractères ou plus) sur Vercel, puis redéployez. Le téléphone ne pourra pas envoyer
            de SMS avant.
          </span>
        </div>
      ) : null}
      {offlineAlert ? (
        <div className="flex items-start gap-2 rounded-xl border border-betclic-red/30 bg-betclic-red/8 px-3 py-2 text-[10.5px] text-betclic-red">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {device
              ? `Téléphone hors ligne depuis ${device.minutesOffline ?? "?"} min (dernier signal : ${when(device.lastSeenAt)}). Les SMS ne remontent plus.`
              : "Aucun téléphone n'a encore envoyé de signal de vie. Installez l'application sur le téléphone marchand et connectez-le."}
          </span>
        </div>
      ) : null}

      {/* Tuiles de statistiques */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Crédités aujourd'hui" value={String(data?.stats.todayCredited ?? 0)} sub={money(data?.stats.todayAmountLocal ?? 0)} tone="win" />
        <Stat label="En attente" value={String(data?.stats.pending ?? 0)} sub="transfert ou ID" />
        <Stat label="SMS non rapprochés" value={String(data?.stats.unmatchedSms ?? 0)} sub="à vérifier" tone={data?.stats.unmatchedSms ? "warn" : undefined} />
        <Stat label="SMS analysés" value={String(analysedSms.length)} sub="lus et compris" tone="win" />
      </div>

      {/* État du téléphone */}
      <section className="glass-card rounded-xl p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-display text-[11.5px] font-bold text-ink">
            <Smartphone className="h-3.5 w-3.5 text-mist" />
            Téléphone marchand
          </h3>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9.5px] font-semibold",
              device?.online ? "bg-win/12 text-win" : "bg-betclic-red/10 text-betclic-red"
            )}
          >
            <Radio className="h-2.5 w-2.5" />
            {device?.online ? "En ligne" : "Hors ligne"}
          </span>
        </div>
        {device ? (
          <div className="mt-2 grid grid-cols-2 gap-2 text-[10px] lg:grid-cols-4">
            <Info label="Appareil" value={device.label ?? device.deviceId} />
            <Info label="Dernier signal" value={when(device.lastSeenAt)} />
            <Info
              label="Batterie"
              value={device.batteryLevel != null ? `${device.batteryLevel} %` : "—"}
            />
            <Info label="File locale" value={`${device.pendingCount} SMS`} />
            <Info label="Dernier SMS" value={when(device.lastSmsAt)} />
            <Info label="SMS traités" value={String(device.smsCount)} />
            <Info label="Version" value={device.appVersion ?? "—"} />
            <Info
              label="Seuil d'alerte"
              value="5 min sans signal"
            />
          </div>
        ) : (
          <p className="mt-2 text-[10.5px] text-mist">
            Aucun appareil enregistré. Voir <code>docs/paiement-sms.md</code> pour l&apos;installation
            de l&apos;application Android.
          </p>
        )}
      </section>

      {/* Configuration */}
      {config ? (
        <section className="glass-card rounded-xl p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-[11.5px] font-bold text-ink">Configuration</h3>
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

          <label className="mt-2 flex items-center gap-2 text-[10.5px] text-ink">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--betclic-red,#e11d2e)]"
            />
            Afficher « Paiement par SMS » dans l&apos;écran de dépôt
          </label>

          <div className="mt-2.5 space-y-2">
            {config.accounts.map((account, index) => (
              <div key={account.operator} className="rounded-lg border border-edge bg-white p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[10.5px] font-semibold text-ink">
                    {account.label}
                  </span>
                  <code className="rounded bg-elev px-1.5 py-0.5 text-[9px] uppercase text-mist">
                    {account.operator}
                  </code>
                </div>
                <div className="mt-1.5 grid grid-cols-1 gap-1.5 lg:grid-cols-3">
                  <Field
                    label="Numéro qui reçoit"
                    value={account.number}
                    placeholder="+229 01 XX XX XX XX"
                    onChange={(v) =>
                      setConfig({
                        ...config,
                        accounts: config.accounts.map((a, i) =>
                          i === index ? { ...a, number: v } : a
                        ),
                      })
                    }
                  />
                  <Field
                    label="Code USSD"
                    value={account.ussd}
                    placeholder="*855#"
                    onChange={(v) =>
                      setConfig({
                        ...config,
                        accounts: config.accounts.map((a, i) =>
                          i === index ? { ...a, ussd: v } : a
                        ),
                      })
                    }
                  />
                  <Field
                    label="Expéditeurs SMS (séparés par des virgules)"
                    value={account.senders.join(", ")}
                    placeholder="Moov Money, MoovMoney"
                    onChange={(v) =>
                      setConfig({
                        ...config,
                        accounts: config.accounts.map((a, i) =>
                          i === index
                            ? {
                                ...a,
                                senders: v
                                  .split(",")
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              }
                            : a
                        ),
                      })
                    }
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-2.5 grid grid-cols-1 gap-1.5 lg:grid-cols-4">
            <Field
              label="Expéditeurs supplémentaires"
              value={config.senderWhitelist.join(", ")}
              placeholder="MOMO, 880"
              onChange={(v) =>
                setConfig({
                  ...config,
                  senderWhitelist: v
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
            <Field
              label="Fenêtre de validité (jours)"
              value={String(Math.round((config.windowMinutes / 1440) * 100) / 100)}
              placeholder="30"
              onChange={(v) => {
                const days = Number(String(v).replace(",", "."));
                const safe = Number.isFinite(days) && days > 0 ? days : 30;
                setConfig({
                  ...config,
                  windowMinutes: Math.min(30 * 24 * 60, Math.round(safe * 1440)),
                });
              }}
              numeric
            />
            <Field
              label="Paiements ouverts / joueur"
              value={String(config.maxOpenPerUser)}
              onChange={(v) => setConfig({ ...config, maxOpenPerUser: Number(v) || 3 })}
              numeric
            />
            <Field
              label="Soumissions / heure / joueur"
              value={String(config.maxSubmitsPerHour)}
              onChange={(v) => setConfig({ ...config, maxSubmitsPerHour: Number(v) || 6 })}
              numeric
            />
          </div>
        </section>
      ) : null}

      {/* Paiements en attente */}
      <section className="glass-card rounded-xl p-3">
        <h3 className="flex items-center gap-1.5 font-display text-[11.5px] font-bold text-ink">
          <MessageSquare className="h-3.5 w-3.5 text-mist" />
          Paiements en attente ({pendingPayments.length})
        </h3>
        {pendingPayments.length === 0 ? (
          <p className="mt-2 text-[10.5px] text-mist">Aucun paiement en attente de SMS.</p>
        ) : (
          <div className="mt-2 space-y-2">
            {pendingPayments.map((p) => (
              <div key={p.id} className="rounded-lg border border-edge bg-white p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-display text-[11px] font-semibold text-ink">
                      {money(p.amountLocal)} · {p.user}
                    </p>
                    <p className="mt-0.5 font-mono text-[9.5px] text-mist">
                      {p.ref} · ID : {p.clientTxnRef ?? "non soumis"} · {p.operator.toUpperCase()}
                    </p>
                  </div>
                  <span className={cn("rounded-full px-2 py-0.5 text-[9px] font-semibold", STATUS_LABEL[p.status]?.className)}>
                    {STATUS_LABEL[p.status]?.label ?? p.status}
                  </span>
                </div>
                {p.failReason ? (
                  <p className="mt-1 text-[9.5px] text-betclic-red">{p.failReason}</p>
                ) : null}
                <p className="mt-1 text-[9.5px] text-dim">
                  Créé le {when(p.createdAt)} · expire le {when(p.expiresAt)} · {p.attempts} tentative(s)
                </p>
                <div className="mt-2 flex flex-col gap-1.5 lg:flex-row">
                  <input
                    type="text"
                    value={noteById[p.id] ?? ""}
                    onChange={(e) => setNoteById((m) => ({ ...m, [p.id]: e.target.value }))}
                    placeholder="Motif obligatoire (ex. SMS vérifié sur le téléphone)"
                    className="h-8 flex-1 rounded-lg border border-edge bg-elev/40 px-2 text-[10px] text-ink outline-none focus:border-betclic-red"
                  />
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={busy === `validate-${p.id}`}
                      onClick={() => void validate(p.id, p.smsId)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-win px-3 font-display text-[10px] font-medium text-white disabled:opacity-50"
                    >
                      {busy === `validate-${p.id}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                      Valider
                    </button>
                    <button
                      type="button"
                      disabled={busy === `reject-${p.id}`}
                      onClick={() => void reject(p.id)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-elev px-3 font-display text-[10px] font-medium text-betclic-red disabled:opacity-50"
                    >
                      <ThumbsDown className="h-3 w-3" />
                      Refuser
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* SMS analysés (5 max + « Voir tout » en bottom sheet) */}
      <section className="glass-card rounded-xl p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-display text-[11.5px] font-bold text-ink">
            <MessageSquare className="h-3.5 w-3.5 text-mist" />
            SMS analysés ({analysedSms.length})
          </h3>
          <span className="rounded-full bg-win/12 px-2 py-0.5 text-[9.5px] font-semibold text-win">
            Reconnus par le parseur
          </span>
        </div>
        {analysedSms.length === 0 ? (
          <p className="mt-2 text-[10.5px] text-mist">
            Aucun SMS analysé pour le moment.
          </p>
        ) : (
          <>
            <div className="mt-2 space-y-2">
              {analysedSms.slice(0, 5).map((s) => (
                <SmsCard key={s.id} sms={s} />
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowAllSms(true)}
              className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-full bg-elev px-3 font-display text-[10px] font-medium text-ink hover:bg-edge"
            >
              <Inbox className="h-3.5 w-3.5" />
              Voir tout
              <span className="text-mist">({analysedSms.length})</span>
            </button>
          </>
        )}
      </section>

      {/* Historique */}
      <section className="glass-card rounded-xl p-3">
        <h3 className="font-display text-[11.5px] font-bold text-ink">
          Historique ({historyPayments.length})
        </h3>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[10px]">
            <thead className="text-[9px] uppercase tracking-wide text-mist">
              <tr>
                <th className="pb-1.5 pr-2 font-medium">Référence</th>
                <th className="pb-1.5 pr-2 font-medium">Joueur</th>
                <th className="pb-1.5 pr-2 font-medium">Montant</th>
                <th className="pb-1.5 pr-2 font-medium">Statut</th>
                <th className="pb-1.5 pr-2 font-medium">Motif</th>
                <th className="pb-1.5 font-medium">Date</th>
              </tr>
            </thead>
            <tbody>
              {historyPayments.slice(0, 40).map((p) => (
                <tr key={p.id} className="border-t border-edge/60">
                  <td className="py-1.5 pr-2 font-mono text-[9.5px]">{p.ref}</td>
                  <td className="py-1.5 pr-2">{p.user}</td>
                  <td className="py-1.5 pr-2 tabular-nums">{money(p.amountLocal)}</td>
                  <td className="py-1.5 pr-2">
                    <span className={cn("rounded-full px-1.5 py-0.5 text-[9px]", STATUS_LABEL[p.status]?.className)}>
                      {STATUS_LABEL[p.status]?.label ?? p.status}
                    </span>
                  </td>
                  <td className="max-w-[200px] truncate py-1.5 pr-2 text-mist">{p.reviewNote ?? "—"}</td>
                  <td className="py-1.5 text-mist">{when(p.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {historyPayments.length === 0 ? (
            <p className="py-2 text-[10.5px] text-mist">Aucun paiement traité.</p>
          ) : null}
        </div>
      </section>

      {/* Outil de test */}
      <section className="glass-card rounded-xl p-3">
        <h3 className="flex items-center gap-1.5 font-display text-[11.5px] font-bold text-ink">
          <Send className="h-3.5 w-3.5 text-mist" />
          Simuler un SMS (test du moteur de rapprochement)
        </h3>
        <p className="mt-0.5 text-[10px] text-mist">
          Injecte un SMS comme s&apos;il venait du téléphone. Le SMS reste tracé avec l&apos;appareil{" "}
          <code>admin-console</code>.
        </p>
        <div className="mt-2 grid grid-cols-1 gap-1.5">
          <Field label="Expéditeur" value={testSender} onChange={setTestSender} placeholder="Moov Money" />
          <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
            Message
            <textarea
              value={testBody}
              onChange={(e) => setTestBody(e.target.value)}
              rows={3}
              placeholder="Vous avez reçu 1 000 FCFA de ... Ref : 123456789. Merci d'utiliser Moov Money."
              className="mt-0.5 block w-full rounded-lg border border-edge bg-white px-2 py-1.5 font-mono text-[10px] text-ink outline-none focus:border-betclic-red"
            />
          </label>
        </div>
        <button
          type="button"
          disabled={busy === "test" || !testBody.trim()}
          onClick={async () => {
            const res = await act({ action: "simulateSms", sender: testSender, body: testBody }, "test");
            if (res) {
              setNotice({ kind: "ok", text: "SMS de test injecté et analysé" });
              setTestBody("");
            }
          }}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-full bg-elev px-3 font-display text-[10px] font-medium text-ink disabled:opacity-50"
        >
          {busy === "test" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
          Injecter le SMS
        </button>
      </section>

      {/* Purge des ID de test */}
      <section className="glass-card rounded-xl p-3">
        <h3 className="flex items-center gap-1.5 font-display text-[11.5px] font-bold text-ink">
          <Trash2 className="h-3.5 w-3.5 text-betclic-red" />
          Purger les ID de test
        </h3>
        <p className="mt-0.5 text-[10px] leading-relaxed text-mist">
          Un ID de transaction ne peut servir qu&apos;une seule fois. Cette purge archive les SMS
          non rattachés à un paiement crédité (l&apos;anti-rejeu est conservé), supprime les demandes
          encore en attente et efface l&apos;ID saisi sur les demandes <b>déjà créditées</b> — les
          dépôts, soldes et bonus restent intacts. À n&apos;utiliser que pour des essais.
        </p>
        <button
          type="button"
          disabled={busy === "reset"}
          onClick={async () => {
            const ok = window.confirm(
              "Purger les ID de test ?\n\n• SMS non crédités archivés\n• Demandes en attente supprimées\n• IDs des demandes créditées libérés\n\nLes soldes et dépôts ne changent pas."
            );
            if (!ok) return;
            const res = await act({ action: "resetSmsTest" }, "reset");
            if (res) {
              const r = (res as unknown as {
                report?: {
                  inboxArchived: number;
                  pendingDeleted: number;
                  creditedRefsFreed: number;
                };
              }).report;
              setNotice({
                kind: "ok",
                text: r
                  ? `Purge effectuée : ${r.inboxArchived} SMS archivé(s), ${r.pendingDeleted} demande(s) supprimée(s), ${r.creditedRefsFreed} ID libéré(s)`
                  : "Purge effectuée",
              });
            }
          }}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-full bg-betclic-red/10 px-3 font-display text-[10px] font-medium text-betclic-red disabled:opacity-50"
        >
          {busy === "reset" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
          Purger les ID déjà utilisés
        </button>
      </section>

      <p className="px-1 text-[9.5px] leading-relaxed text-dim">
        <Copy className="mr-1 inline h-2.5 w-2.5" />
        Un ID de transaction ne peut servir qu&apos;une seule fois, le montant doit être strictement
        identique et le SMS doit dater de moins de la fenêtre configurée — il peut avoir été reçu
        avant la création de la demande (transfert déclaré après coup). Les envois du téléphone sont
        signés (HMAC SHA-256 + horodatage) ; un envoi non signé est rejeté. Si un SMS manque
        (téléphone éteint ou application arrêtée à son arrivée), appuyez sur « Resynchroniser la
        boîte SMS » dans l&apos;app Pulse Admin (onglet « Paiement SMS ») ou dans l&apos;application
        Pulse SMS : elle relit les 30 derniers jours et renvoie les messages jamais transmis.
      </p>

      {/* Bottom sheet : liste complète des SMS analysés */}
      {showAllSms ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          <button
            type="button"
            aria-label="Fermer"
            onClick={() => setShowAllSms(false)}
            className="absolute inset-0 bg-black/45 backdrop-blur-[1px]"
          />
          <div className="relative flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl border border-edge bg-surface shadow-2xl">
            <div className="border-b border-edge px-4 pb-3 pt-2.5">
              <div className="mx-auto h-1 w-10 rounded-full bg-edge" />
              <div className="mt-2.5 flex items-center justify-between gap-3">
                <h3 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
                  <Inbox className="h-3.5 w-3.5 text-mist" />
                  SMS analysés
                  <span className="rounded-full bg-elev px-2 py-0.5 text-[9.5px] font-semibold text-mist">
                    {analysedSms.length}
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAllSms(false)}
                  className="inline-flex h-7 items-center rounded-full border border-edge bg-elev px-3 font-display text-[10px] font-medium text-ink hover:bg-edge"
                >
                  Fermer
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-3">
              <div className="space-y-2">
                {analysedSms.map((s) => (
                  <SmsCard key={s.id} sms={s} />
                ))}
              </div>
              {analysedSms.length === 0 ? (
                <p className="py-3 text-center text-[10.5px] text-mist">Aucun SMS analysé.</p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "win" | "warn";
}) {
  return (
    <div className="glass-card rounded-xl p-2.5">
      <p className="text-[9px] uppercase tracking-wide text-mist">{label}</p>
      <p
        className={cn(
          "mt-0.5 font-display text-[15px] font-bold tabular-nums",
          tone === "win" ? "text-win" : tone === "warn" ? "text-amber-600" : "text-ink"
        )}
      >
        {value}
      </p>
      {sub ? <p className="text-[9px] text-dim">{sub}</p> : null}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-elev/60 px-2 py-1.5">
      <p className="text-[9px] text-mist">{label}</p>
      <p className="truncate text-[10px] font-medium text-ink">{value}</p>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  numeric,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  numeric?: boolean;
}) {
  return (
    <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
      {label}
      <input
        type={numeric ? "number" : "text"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="mt-0.5 block h-8 w-full rounded-lg border border-edge bg-white px-2 text-[10px] font-normal normal-case tracking-normal text-ink outline-none focus:border-betclic-red"
      />
    </label>
  );
}
