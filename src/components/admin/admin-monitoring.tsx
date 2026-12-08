"use client";
import { useEffect, useState } from "react";
import { Activity, BellRing, Clock3, CreditCard, Wallet, CircleAlert } from "lucide-react";
const metrics = [
  { key:"deposits_review", label:"Dépôts à vérifier", icon:CreditCard },
  { key:"deposits_stale", label:"Dépôts en attente > 24 h", icon:Clock3 },
  { key:"deposits_failed", label:"Dépôts en échec · 7 j", icon:CircleAlert },
  { key:"withdrawals_stale", label:"Retraits en attente > 24 h", icon:Wallet },
  { key:"push_failed", label:"Notifications en échec", icon:BellRing },
  { key:"unsettled_bets", label:"Paris à régler", icon:Activity },
];
export function AdminMonitoring() {
  const [data, setData] = useState<Record<string, number> | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try { const r = await fetch("/api/admin/monitoring", { cache: "no-store" }); if (!r.ok) throw new Error(); const v = await r.json(); if (active) { setData(v.monitoring); setError(false); } }
      catch { if (active) setError(true); }
    };
    void load(); const timer = setInterval(() => void load(), 30000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  return (
    <section className="glass-card rounded-2xl p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 font-display text-[12px] font-semibold text-ink">
            <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-betclic-red" />
            Surveillance de la plateforme
          </h2>
          <p className="mt-0.5 text-[10px] leading-relaxed text-mist">
            Paiements, paris et notifications · actualisation toutes les 30 s
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-elev px-2 py-0.5 font-display text-[9.5px] font-semibold text-mist">
          Direct
        </span>
      </div>
      {error && (
        <p className="mt-2.5 text-[11px] text-betclic-red">
          Actualisation impossible. Les dernières valeurs peuvent être anciennes.
        </p>
      )}
      {!data && !error && <p className="py-3 text-[11px] text-mist">Chargement…</p>}
      {data && (
        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {metrics.map(({key,label,icon:Icon}) => {const n=Number(data[key] ?? 0);return (
            <div key={key} className="rounded-xl bg-elev/70 p-3">
              <div className="flex items-center justify-between">
                <Icon size={15} className={n ? "text-betclic-red" : "text-mist"}/>
                <span className={`font-display text-[17px] font-medium tabular-nums ${n ? "text-betclic-red" : "text-ink"}`}>{n}</span>
              </div>
              <p className="mt-2 text-[10px] leading-4 text-mist">{label}</p>
            </div>
          );})}
        </div>
      )}
    </section>
  );
}
