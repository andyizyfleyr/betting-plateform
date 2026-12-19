"use client";

import { useState, useSyncExternalStore } from "react";
import {
  formatLocalInputString,
  formatPresetChip,
  maxSpendableLocalFromEur,
  type CurrencyCode,
} from "@/lib/countries";
import { triggerHaptic } from "@/lib/feedback";
import { cn, availableBalance } from "@/lib/format";
import { BALANCE_MASK, useBalanceHidden } from "@/lib/balance-visibility";
import { useApp } from "./providers";

const MOBILE_MEDIA_QUERY = "(max-width: 1023px)";

function subscribeMobile(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
  mql.addEventListener("change", cb);
  return () => mql.removeEventListener("change", cb);
}

function getMobileSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function getServerSnapshot(): boolean {
  return false;
}

function sanitizeStakeInput(
  raw: string,
  decimals: 0 | 2,
  maxCap: number
): string | null {
  const clean = raw.replace(",", ".").replace(/[^0-9.]/g, "");
  if (decimals === 0 && clean.includes(".")) return null;
  const parts = clean.split(".");
  if (parts.length > 2) return null;
  if (parts[1] && parts[1].length > decimals) return null;
  const num = Number(clean);
  if (clean !== "" && clean !== "." && (!Number.isFinite(num) || num > maxCap)) {
    return null;
  }
  return clean;
}

function formatNumberClean(val: number, currency: CurrencyCode): string {
  return formatLocalInputString(val, currency, ".");
}

export interface TouchStakePadProps {
  id?: string;
  label?: string;
  stakeText: string;
  onChangeStakeText: (next: string) => void;
  balance: number;
  maxCap?: number;
  hasError?: boolean;
  haptics?: boolean;
  /** Sur une page longue (ex. /betslip), replie la grille 0-9 tant qu'on ne touche pas le champ */
  collapsibleOnMobile?: boolean;
  defaultExpandedOnMobile?: boolean;
}

export function TouchStakePad({
  id = "stake-input",
  label = "Votre mise",
  stakeText,
  onChangeStakeText,
  balance,
  maxCap,
  hasError = false,
  haptics = true,
}: TouchStakePadProps) {
  const { currency, currencyConfig } = useApp();
  const balanceHidden = useBalanceHidden();
  const resolvedMaxCap = maxCap ?? currencyConfig.maxInputLocal;
  const isMobile = useSyncExternalStore(
    subscribeMobile,
    getMobileSnapshot,
    getServerSnapshot
  );
  const [pristine, setPristine] = useState(true);

  const parsed = Number(stakeText.replace(",", "."));
  const numericStake =
    Number.isFinite(parsed) && parsed > 0
      ? currencyConfig.decimals === 0
        ? Math.round(parsed)
        : Math.round(parsed * 100) / 100
      : 0;

  const effectiveMax = Math.max(
    0,
    Math.min(resolvedMaxCap, maxSpendableLocalFromEur(balance, currency))
  );

  const emitChange = (next: string, markTouched = true) => {
    if (markTouched) setPristine(false);
    onChangeStakeText(next);
  };

  const handleDesktopTyping = (raw: string) => {
    const next = sanitizeStakeInput(raw, currencyConfig.decimals, resolvedMaxCap);
    if (next !== null) emitChange(next, true);
  };

  const pressPreset = (amount: number) => {
    triggerHaptic(haptics, 10);
    const capped = Math.min(resolvedMaxCap, amount);
    emitChange(formatNumberClean(capped, currency));
  };

  const pressMax = () => {
    triggerHaptic(haptics, 12);
    if (effectiveMax <= 0) {
      emitChange("0");
      return;
    }
    emitChange(formatNumberClean(effectiveMax, currency));
  };

  return (
    <div>
      <div className="flex items-center justify-between text-[10.5px]">
        <label htmlFor={id} className="font-semibold text-ink">
          {label}
        </label>
        <span className="text-dim">
          Solde disponible: <strong className="font-semibold text-ink">{balanceHidden ? BALANCE_MASK : availableBalance(balance)}</strong>
        </span>
      </div>

      {/* Zone d'affichage / saisie de la mise (sans clavier natif iOS/Android sur mobile) */}
      <div
        className={cn(
          "mt-1 flex h-10 items-center rounded-xl border bg-white px-3 shadow-[0_1px_2px_rgba(17,24,39,0.05)] transition-colors",
          hasError
            ? "border-betclic-red"
            : "border-[#e1e4ea] focus-within:border-ink"
        )}
      >
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={stakeText}
          onChange={(e) => handleDesktopTyping(e.target.value)}
          placeholder="0"
          className="w-full cursor-text bg-transparent font-display text-[15px] font-bold tabular-nums text-ink outline-none placeholder:text-dim/50"
        />

        {stakeText !== "" && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              triggerHaptic(haptics, 8);
              emitChange("");
            }}
            className="mr-2 shrink-0 rounded-lg bg-white/80 px-2 py-1 text-[10px] font-semibold text-mist ring-1 ring-edge active:bg-[#f1f3f5]"
          >
            Effacer
          </button>
        )}

        <span className="shrink-0 font-display text-[11px] font-medium text-dim">
          {currencyConfig.symbol}
        </span>
      </div>

      {/* ── MOBILE (< lg) : Jetons rapides adaptés à la devise + Pavé 0-9 repliable ── */}
      <div className="mt-1.5 space-y-1.5 lg:hidden">
        <div className="grid grid-cols-5 gap-1">
          {currencyConfig.stakePresets.map((amount) => {
            const active = numericStake === amount;
            return (
              <button
                key={amount}
                type="button"
                onClick={() => pressPreset(amount)}
                className={cn(
                  "flex h-8.5 touch-manipulation items-center justify-center rounded-xl border px-1 font-display text-[9.5px] font-semibold transition-transform active:scale-95",
                  active
                    ? "border-ink bg-ink text-white shadow-[0_4px_10px_rgba(17,24,39,0.25)]"
                    : "border-[#e1e4ea] bg-[#eef1f5] text-ink active:bg-[#e4e8ee]"
                )}
              >
                <span className="truncate">{formatPresetChip(amount, currency)}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={pressMax}
            className="flex h-8.5 touch-manipulation items-center justify-center rounded-xl border border-betclic-red/25 bg-betclic-red/12 font-display text-[10.5px] font-semibold text-betclic-red-deep transition-transform active:scale-95"
          >
            MAX
          </button>
        </div>

      </div>

      {/* ── DESKTOP (>= lg) : Mises rapides adaptées à la devise ── */}
      <div className="mt-2 hidden grid-cols-5 gap-1.5 lg:grid">
        {currencyConfig.stakePresets.map((amount) => {
          const active = numericStake === amount;
          return (
            <button
              key={amount}
              type="button"
              onClick={() => {
                onChangeStakeText(String(amount));
              }}
              className={cn(
                "h-8.5 rounded-xl border px-1 font-display text-[10px] font-semibold transition-colors active:scale-95",
                active
                  ? "border-ink bg-ink text-white shadow-[0_4px_10px_rgba(17,24,39,0.25)]"
                  : "border-[#e1e4ea] bg-[#eef1f5] text-ink hover:bg-[#e4e8ee]"
              )}
            >
              <span className="truncate">{formatPresetChip(amount, currency)}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={pressMax}
          className="h-8.5 rounded-xl border border-betclic-red/25 bg-betclic-red/12 font-display text-[10.5px] font-semibold text-betclic-red-deep hover:bg-betclic-red/18 active:scale-95"
        >
          MAX
        </button>
      </div>
    </div>
  );
}

