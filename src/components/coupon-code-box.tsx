"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Download, Hash, Loader2, Share2 } from "lucide-react";
import { api } from "@/lib/api";
import {
  normalizeCouponCode,
} from "@/lib/coupon-code";
import { validateLoadedCoupon } from "@/lib/coupon-load-validation";
import { triggerHaptic } from "@/lib/feedback";
import type { ComboSelection } from "./combo-slip";
import { useApp } from "./providers";
import { cn } from "@/lib/format";
import { useComboLegs, useComboStore } from "@/lib/combo-store";
import { ConfirmDialog } from "./confirm-dialog";

export function CouponCodeBox({
  variant = "compact",
  autoCheckUrlCode = false,
  className,
}: {
  variant?: "empty" | "compact";
  autoCheckUrlCode?: boolean;
  className?: string;
}) {
  const { toast, user, bettingLimits, bettingLimitsReady } = useApp();
  const comboLegs = useComboLegs();
  const loadComboLegs = useComboStore((s) => s.load);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [generatedSignature, setGeneratedSignature] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const [loadOpen, setLoadOpen] = useState(variant === "empty");
  const [codeInput, setCodeInput] = useState("");
  const [loadingCode, setLoadingCode] = useState(false);
  const [pendingDialog, setPendingDialog] = useState<
    | { kind: "unavailable"; count: number; names: string[]; replace: boolean; legs: ComboSelection[]; finalCode: string }
    | { kind: "replace"; legs: ComboSelection[]; finalCode: string }
    | null
  >(null);
  const autoLoadedRef = useRef<string | null>(null);

  const currentSignature = comboLegs
    .map((l) => `${l.uid}:${l.market}:${l.selection}`)
    .join("|");
  const activeCode =
    generatedCode && generatedSignature === currentSignature ? generatedCode : null;
  const hapticsEnabled = user?.haptics;

  const applyLegs = useCallback(
    (legs: ComboSelection[], finalCode: string, skipped: number) => {
      loadComboLegs(legs);
      triggerHaptic(hapticsEnabled, [15, 25]);
      setCodeInput("");
      setLoadOpen(false);
      setPendingDialog(null);
      toast({
        kind: "success",
        title: `Coupon ${finalCode} chargé`,
        description:
          skipped > 0
            ? `${legs.length} sélection${legs.length > 1 ? "s" : ""} ajoutée${legs.length > 1 ? "s" : ""}`
            : `${legs.length} sélection${legs.length > 1 ? "s" : ""} prête${legs.length > 1 ? "s" : ""} à miser`,
      });
    },
    [hapticsEnabled, loadComboLegs, toast]
  );

  const applyLoadedCode = useCallback(
    async (rawInput: string) => {
      const normalized = normalizeCouponCode(rawInput);
      if (!normalized || normalized.length < 5) {
        toast({
          kind: "error",
          title: "Code coupon invalide",
          description: "Entrez un code valide (ex. BX-84K2).",
        });
        return;
      }

      setLoadingCode(true);
      try {
        if (!bettingLimitsReady) throw new Error("Chargement des limites du coupon, veuillez réessayer.");
        const res = await api.loadCoupon(normalized);
        const loadedLegs = res.legs as ComboSelection[];
        const skipped = res.skippedClosedCount ?? 0;
        const finalCode = res.code;
        if (!loadedLegs.length) throw new Error("Aucune sélection disponible dans ce coupon.");
        const problem = validateLoadedCoupon(loadedLegs, bettingLimits.maxComboLegs);
        if (problem) throw new Error(problem);
        if (skipped > 0) {
          setPendingDialog({
            kind: "unavailable",
            count: skipped,
            names: (res.unavailable ?? []).map((x) => x.title),
            replace: comboLegs.length > 0,
            legs: loadedLegs,
            finalCode,
          });
          return;
        }
        if (comboLegs.length) {
          setPendingDialog({ kind: "replace", legs: loadedLegs, finalCode });
          return;
        }
        applyLegs(loadedLegs, finalCode, skipped);
      } catch (err) {
        toast({
          kind: "error",
          title: "Chargement impossible",
          description:
            err instanceof Error ? err.message : "Code coupon introuvable ou expiré.",
        });
      } finally {
        setLoadingCode(false);
      }
    },
    [applyLegs, bettingLimits, bettingLimitsReady, comboLegs.length, toast]
  );

  // Chargement automatique si l'utilisateur ouvre un lien partagé `/betslip?code=BX-84K2`
  useEffect(() => {
    if (!autoCheckUrlCode || !bettingLimitsReady || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get("code");
    if (!urlCode) return;
    const norm = normalizeCouponCode(urlCode);
    if (!norm || autoLoadedRef.current === norm) return;
    autoLoadedRef.current = norm;
    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, "", cleanUrl);
    void applyLoadedCode(norm);
  }, [autoCheckUrlCode, applyLoadedCode, bettingLimitsReady]);

  const handleGenerateCode = async () => {
    if (comboLegs.length === 0 || saving) return;
    setSaving(true);
    try {
      const { code } = await api.saveCoupon(comboLegs);
      setGeneratedCode(code);
      setGeneratedSignature(currentSignature);
      triggerHaptic(user?.haptics, [12, 22]);

      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code).catch(() => undefined);
        setCopied(true);
        setTimeout(() => setCopied(false), 2200);
      }
      toast({
        kind: "success",
        title: `Code du coupon : ${code}`,
        description: "Copié ! Partagez-le sur WhatsApp ou Telegram.",
      });
    } catch (err) {
      toast({ kind: "error", title: "Enregistrement impossible", description: err instanceof Error ? err.message : "Veuillez réessayer." });
    } finally {
      setSaving(false);
    }
  };

  const handleCopyCode = async () => {
    if (!activeCode) return;
    triggerHaptic(user?.haptics, 8);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(activeCode).catch(() => undefined);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast({ kind: "success", title: `Code ${activeCode} copié` });
  };

  const handleShareCode = async () => {
    if (!activeCode) return;
    triggerHaptic(user?.haptics, 10);
    const shareUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}/betslip?code=${encodeURIComponent(activeCode)}`
        : "";
    const shareText = `Voici mon code coupon : ${activeCode}`;

    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: `Coupon ${activeCode}`,
          text: shareText,
          ...(shareUrl ? { url: shareUrl } : {}),
        });
        return;
      } catch {
        /* annulé par l'utilisateur ou non supporté */
      }
    }

    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard
        .writeText(shareUrl ? `${shareText}\n${shareUrl}` : shareText)
        .catch(() => undefined);
    }
    toast({
      kind: "success",
      title: "Lien & code copiés",
      description: `${activeCode} prêt à coller sur WhatsApp / Telegram`,
    });
  };

  const dialogNode = pendingDialog ? (
    <ConfirmDialog
      open
      title={pendingDialog.kind === "unavailable" ? "Sélections indisponibles" : "Remplacer le coupon ?"}
      description={
        pendingDialog.kind === "unavailable"
          ? pendingDialog.count > 1
            ? `${pendingDialog.count} sélections ont déjà commencé ou ne sont plus disponibles.`
            : "1 sélection a déjà commencé ou n'est plus disponible."
          : "Le coupon chargé remplacera les sélections déjà présentes dans le Betslip."
      }
      items={pendingDialog.kind === "unavailable" ? pendingDialog.names : undefined}
      note={
        pendingDialog.kind === "unavailable"
          ? pendingDialog.replace
            ? "Les retirer du coupon chargé ? Vos sélections actuelles seront aussi remplacées."
            : "Les retirer du coupon chargé ?"
          : undefined
      }
      confirmLabel={pendingDialog.kind === "unavailable" ? "Retirer" : "Remplacer"}
      onCancel={() => setPendingDialog(null)}
      onConfirm={() =>
        applyLegs(
          pendingDialog.legs,
          pendingDialog.finalCode,
          pendingDialog.kind === "unavailable" ? pendingDialog.count : 0
        )
      }
    />
  ) : null;

  if (variant === "empty") {
    return (
      <div className="mt-5 rounded-2xl border border-edge bg-elev/55 p-3.5 text-left">
        <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-ink">
          <Hash className="h-3.5 w-3.5 text-betclic-red" strokeWidth={2.5} />
          <span className="font-display">Charger un code du coupon</span>
        </div>
        <p className="mt-0.5 text-[10px] text-mist">
          Entrez le code partagé par un ami pour importer ses sélections.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void applyLoadedCode(codeInput);
          }}
          className="mt-2.5 flex items-center gap-2"
        >
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
            placeholder="Ex. BX-84K2"
            maxLength={48}
            className="h-10 min-w-0 flex-1 rounded-xl border border-edge bg-white px-3 font-display text-[11.5px] font-medium tracking-wider text-ink uppercase outline-none placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-dim focus:border-ink"
          />
          <button
            type="submit"
            disabled={loadingCode || !codeInput.trim()}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-ink px-3.5 font-display text-[11px] font-medium text-white transition-transform active:scale-95 disabled:opacity-45"
          >
            {loadingCode ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.4} />
            ) : (
              <Download className="h-3.5 w-3.5" strokeWidth={2.3} />
            )}
            Charger
          </button>
        </form>
        {dialogNode}
      </div>
    );
  }

  return (
    <div className={cn("rounded-2xl border border-edge bg-white p-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {activeCode ? (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl bg-elev px-3 py-1.5">
            <div className="min-w-0">
              <p className="text-[9.5px] font-medium uppercase tracking-wider text-dim">
                Code du coupon
              </p>
              <p className="truncate font-display text-[12px] font-medium tracking-wider text-ink">
                {activeCode}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-edge bg-white px-2.5 font-display text-[10.5px] font-medium text-ink active:scale-95"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-win" strokeWidth={2.6} />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-mist" strokeWidth={2.2} />
                )}
                {copied ? "Copié" : "Copier"}
              </button>
              <button
                type="button"
                onClick={() => void handleShareCode()}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-betclic-red px-2.5 font-display text-[10.5px] font-medium text-white active:scale-95"
              >
                <Share2 className="h-3.5 w-3.5" strokeWidth={2.3} />
                Partager
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void handleGenerateCode()}
            disabled={saving || comboLegs.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-elev px-3 font-display text-[10.5px] font-medium text-ink transition-colors hover:bg-edge/70 active:scale-95 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-betclic-red" strokeWidth={2.4} />
            ) : (
              <Share2 className="h-3.5 w-3.5 text-betclic-red" strokeWidth={2.3} />
            )}
            Enregistrer / Code coupon
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            triggerHaptic(user?.haptics, 6);
            setLoadOpen((o) => !o);
          }}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 font-display text-[10.5px] font-medium transition-colors active:scale-95",
            loadOpen
              ? "border-ink bg-ink text-white"
              : "border-edge bg-white text-mist hover:text-ink"
          )}
        >
          <Download className="h-3.5 w-3.5" strokeWidth={2.2} />
          Charger un code
        </button>
      </div>

      {loadOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void applyLoadedCode(codeInput);
          }}
          className="mt-2.5 flex items-center gap-2 border-t border-edge/70 pt-2.5"
        >
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
            placeholder="Code coupon"
            maxLength={48}
            className="h-9.5 min-w-0 flex-1 rounded-xl border border-edge bg-elev/50 px-3 font-display text-[11px] font-medium tracking-wider text-ink uppercase outline-none placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-dim focus:border-ink focus:bg-white"
          />
          <button
            type="submit"
            disabled={loadingCode || !codeInput.trim()}
            className="inline-flex h-9.5 shrink-0 items-center gap-1 rounded-xl bg-betclic-red px-3 font-display text-[10.5px] font-medium text-white active:scale-95 disabled:opacity-45"
          >
            {loadingCode ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.4} />
            ) : (
              "Importer"
            )}
          </button>
        </form>
      )}
      {dialogNode}
    </div>
  );
}