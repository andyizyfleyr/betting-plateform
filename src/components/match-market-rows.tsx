"use client";

import { useSelectionOdds } from "@/lib/use-selection-odds";

import { useRef, useState } from "react";
import { ChevronDown, Lock } from "lucide-react";
import type { MarketGroup, MarketOutcome } from "@/lib/api";
import {
  oddsTrendTextClass,
  useOddsTrend,
  useStableOdds,
} from "@/components/odds-trend-corner";
import { cn, formatOdds } from "@/lib/format";
import { ShrinkToFit } from "./shrink-to-fit";

/** Épingle identique au prototype (`.pn`) : pleine, grise puis rouge. */
function PinIcon({
  active,
  onClick,
}: {
  active: boolean;
  onClick: () => void;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      role="button"
      aria-label={active ? "Désépingler ce marché" : "Épingler ce marché"}
      aria-pressed={active}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{
        color: active ? "#d92d3a" : "#b9bec6",
        flex: "none",
        cursor: "pointer",
      }}
      fill="currentColor"
    >
      <path d="M16 3l5 5-2 1-3 3 .5 4-2 2-3.5-3.5L6 20l-1-1 5.5-5.5L7 10l2-2 4 .5 3-3Z" />
    </svg>
  );
}

/** Une cote absente, nulle ou ≤ 1,00 n'est pas jouable : l'option est retirée. */
export function isPlayableOdds(odds: number | null | undefined): boolean {
  const n = Number(odds);
  return Number.isFinite(n) && n > 1.0001;
}

/** Vrai si le marché garde au moins une option jouable. */
export function hasPlayableOutcome(group: MarketGroup): boolean {
  const list = group.rows?.length
    ? group.rows.flatMap((r) => r.outcomes)
    : (group.outcomes ?? []);
  return list.some((o) => isPlayableOdds(o.odds));
}

/**
 * Délai avant retrait d'un marché devenu injouable. Une coupure de flux
 * (incident provider, suspension post-incident ~12 s) ne doit pas faire
 * clignoter les marchés ni vider la page pendant un match en cours.
 */
export const UNPLAYABLE_HIDE_MS = 45_000;

/**
 * Filtre stable des marchés injouables :
 * - grace period `UNPLAYABLE_HIDE_MS` : un marché injouable reste affiché
 *   (dernières cotes + cadenas via `resolveOdds`) au lieu d'apparaître/disparaître sèchement ;
 * - `keepAllWhenEmpty` (direct) : on ne vide jamais la liste complète — pas de
 *   « Aucun marché ouvert » tant que le match est en cours ;
 * - `locked` (pause, terminé) : la liste entière est conservée (comportement existant).
 */
export function filterStableMarkets(
  groups: MarketGroup[],
  opts: {
    locked: boolean;
    keepAllWhenEmpty: boolean;
    nowMs: number;
    unplayableSince: Map<string, number>;
    keyPrefix?: string;
  },
): MarketGroup[] {
  if (opts.locked) {
    opts.unplayableSince.clear();
    return groups;
  }
  const prefix = opts.keyPrefix ?? "";
  const seen = new Set<string>();
  const kept: MarketGroup[] = [];
  for (const g of groups) {
    const id = prefix + g.key;
    seen.add(id);
    if (hasPlayableOutcome(g)) {
      opts.unplayableSince.delete(id);
      kept.push(g);
      continue;
    }
    const since = opts.unplayableSince.get(id) ?? opts.nowMs;
    opts.unplayableSince.set(id, since);
    if (opts.nowMs - since < UNPLAYABLE_HIDE_MS) kept.push(g);
  }
  for (const id of Array.from(opts.unplayableSince.keys())) {
    if (!seen.has(id)) opts.unplayableSince.delete(id);
  }
  if (kept.length === 0 && opts.keepAllWhenEmpty) return groups;
  return kept;
}

/** Dernières cotes valides, pour garder un prix affiché pendant une suspension. */
const lastKnownOdds = new Map<string, number>();

function resolveOdds(
  matchId: number,
  groupKey: string,
  outcome: MarketOutcome,
): { odds: number | null; locked: boolean } {
  const key = `${matchId}:${groupKey}:${outcome.key}`;
  if (isPlayableOdds(outcome.odds)) {
    if (lastKnownOdds.size > 4000) lastKnownOdds.clear();
    lastKnownOdds.set(key, outcome.odds);
    return { odds: outcome.odds, locked: false };
  }
  return { odds: lastKnownOdds.get(key) ?? null, locked: true };
}

const LONG_PRESS_MS = 420;

function OddsCell({
  matchId,
  market,
  selection,
  label,
  odds,
  active,
  suspended,
  locked,
  oddsFormat,
  onPick,
  onLongPick,
}: {
  matchId: number;
  market: string;
  selection: string;
  label: string;
  odds: number | null;
  active: boolean;
  suspended: boolean;
  locked: boolean;
  oddsFormat: "decimal" | "fractional";
  onPick: (odds: number) => void;
  onLongPick?: (odds: number) => void;
}) {
  const canonicalOdds = useSelectionOdds(matchId, market, selection, odds ?? 0);
  const shown = useStableOdds(canonicalOdds);
  const trend = useOddsTrend(shown);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longFired = useRef(false);
  const isLocked = locked || suspended;
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  return (
    <button
      type="button"
      disabled={isLocked}
      onClick={() => {
        if (longFired.current) {
          longFired.current = false;
          return;
        }
        onPick(canonicalOdds);
      }}
      onPointerDown={() => {
        if (isLocked || !onLongPick) return;
        longFired.current = false;
        clear();
        timer.current = setTimeout(() => {
          longFired.current = true;
          onLongPick(canonicalOdds);
        }, LONG_PRESS_MS);
      }}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onContextMenu={(e) => {
        if (!onLongPick) return;
        e.preventDefault();
        longFired.current = true;
        onLongPick(canonicalOdds);
      }}
      className={cn(
        "flex h-9 items-center justify-between gap-1 rounded-[12px] border px-2.5 text-[13px] transition-transform",
        isLocked
          ? "border-[#e6e8ec] bg-[#f4f5f7] text-[#a4abb8]"
          : active
            ? "border-[#d92d3a] bg-[#d92d3a] text-white active:scale-[0.97]"
            : "border-[#e0e3e8] bg-[#eceef2] text-[#6b7280] active:scale-[0.97]",
      )}
    >
      <ShrinkToFit
        text={label}
        className={cn(
          "min-w-0 flex-1 overflow-hidden text-left",
          isLocked && "text-[#a4abb8]",
          !isLocked && active && "text-white",
        )}
      />

      {isLocked ? (
        <span className="flex shrink-0 items-center gap-1 text-[#a4abb8]">
          {odds != null ? (
            <b className="font-medium tabular-nums text-[13px]">
              {formatOdds(shown, oddsFormat)}
            </b>
          ) : null}
          <Lock className="h-[11px] w-[11px]" strokeWidth={2.6} />
        </span>
      ) : (
        <b
          className={cn(
            "shrink-0 font-medium tabular-nums text-[13px]",
            active ? "text-white" : oddsTrendTextClass(trend),
          )}
        >
          {formatOdds(shown, oddsFormat)}
          {trend === "up" ? (
            <span className="text-[9px]"> ▲</span>
          ) : trend === "down" ? (
            <span className="text-[9px]"> ▼</span>
          ) : null}
        </b>
      )}
    </button>
  );
}

export type MatchMarketCell = {
  key: string;
  label: string;
  /** Cote gelée (dernière valeur connue) ou `null` si inconnue. */
  odds: number | null;
  locked: boolean;
  outcome: MarketOutcome;
};

function cellsFor(
  group: MarketGroup,
  matchId: number,
): { cells: MatchMarketCell[]; cols: number } {
  const cells: MatchMarketCell[] = [];
  let naturalCols = 2;

  if (group.rows && group.rows.length > 0) {
    naturalCols = group.rows[0]?.outcomes.length === 3 ? 3 : 2;
    for (const row of group.rows) {
      for (const o of row.outcomes) {
        const shortLabel = o.short ?? o.label;
        // Le libellé court peut déjà porter sa ligne (« TP 2.5 », « V2 +1.5 ») : on ne
        // concatène la ligne de la rangée que s'il n'en contient aucune.
        const selfDescribing = /\d/.test(shortLabel);
        const withLine =
          row.label && !selfDescribing && !shortLabel.includes(row.label)
            ? `${shortLabel} ${row.label}`
            : shortLabel;
        const { odds, locked } = resolveOdds(matchId, group.key, o);
        cells.push({
          key: `${row.label}-${o.key}`,
          label: withLine,
          odds,
          locked,
          outcome: o,
        });
      }
    }
  } else {
    const flat = group.outcomes ?? [];
    naturalCols = flat.length === 3 ? 3 : 2;
    for (const o of flat) {
      const { odds, locked } = resolveOdds(matchId, group.key, o);
      cells.push({
        key: o.key,
        label: o.short ?? o.label,
        odds,
        locked,
        outcome: o,
      });
    }
  }

  const cols = cells.length <= 3 ? Math.max(1, cells.length) : naturalCols;
  return { cells, cols };
}

/** Liste des marchés (`.list` du prototype) : lignes blanches, grille de cotes. */
export function MatchMarketsList({
  matchId,
  groups,
  suspended,
  oddsFormat,
  isOpen,
  selected,
  comboKeys,
  pinnedKeys,
  onToggle,
  onTogglePin,
  onPick,
  onLongPick,
}: {
  /** Identifiant du match : sert à mémoriser les cotes affichées. */
  matchId: number;
  groups: MarketGroup[];
  suspended: boolean;
  oddsFormat: "decimal" | "fractional";
  isOpen: (key: string) => boolean;
  selected: { market: string; selection: string } | null;
  comboKeys?: Set<string>;
  /** Marchés épinglés : remontent en tête de liste, dans leur ordre d'origine. */
  pinnedKeys: string[];
  onToggle: (key: string) => void;
  onTogglePin: (key: string) => void;
  onPick: (group: MarketGroup, cell: MatchMarketCell) => void;
  onLongPick: (group: MarketGroup, cell: MatchMarketCell) => void;
}) {
  const pinned = new Set(pinnedKeys);
  // Aucun marché n'est masqué : les options momentanément indisponibles
  // (mi-temps, but, suspension) restent affichées avec un cadenas gris.
  const ordered = [
    ...groups.filter((g) => pinned.has(g.key)),
    ...groups.filter((g) => !pinned.has(g.key)),
  ];

  return (
    <div className="bg-[#f2f4f7] pb-[30px]">
      {ordered.map((group) => (
        <MarketRow
          key={group.key}
          matchId={matchId}
          group={group}
          suspended={suspended}
          oddsFormat={oddsFormat}
          open={isOpen(group.key)}
          pinned={pinned.has(group.key)}
          selectedKey={
            selected && selected.market === group.key
              ? selected.selection
              : null
          }
          comboKeys={comboKeys}
          onToggle={() => onToggle(group.key)}
          onTogglePin={() => onTogglePin(group.key)}
          onPick={(cell) => onPick(group, cell)}
          onLongPick={(cell) => onLongPick(group, cell)}
        />
      ))}
    </div>
  );
}

function MarketRow({
  matchId,
  group,
  suspended,
  oddsFormat,
  open,
  pinned,
  selectedKey,
  comboKeys,
  onToggle,
  onTogglePin,
  onPick,
  onLongPick,
}: {
  matchId: number;
  group: MarketGroup;
  suspended: boolean;
  oddsFormat: "decimal" | "fractional";
  open: boolean;
  pinned: boolean;
  selectedKey: string | null;
  comboKeys?: Set<string>;
  onToggle: () => void;
  onTogglePin: () => void;
  onPick: (cell: MatchMarketCell) => void;
  onLongPick: (cell: MatchMarketCell) => void;
}) {
  const { cells, cols } = cellsFor(group, matchId);

  return (
    <div className="mb-2 bg-white">
      <div
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") onToggle();
        }}
        className="flex min-h-[45px] cursor-pointer items-center gap-2 py-1.5 pl-[10px] pr-[12px] text-[14px] hover:bg-black/4 active:bg-black/4"
        style={{ minHeight: 45 }}
      >
        <span className="flex-1 leading-[1.25]">
          {group.label || group.short || group.key}
        </span>
        {open ? null : (
          <span className="text-[13px] text-[#9aa0a8] tabular-nums">
            ({cells.length})
          </span>
        )}
        <PinIcon active={pinned} onClick={onTogglePin} />
        <ChevronDown
          className={cn(
            "h-[18px] w-[18px] shrink-0 text-[#d92d3a] transition-transform duration-200",
            open && "rotate-180",
          )}
          strokeWidth={2.4}
        />
      </div>

      <div
        className="grid gap-[6px] px-2 pb-[10px]"
        style={{
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          maxHeight: open ? 900 : 0,
          opacity: open ? 1 : 0,
          overflow: "hidden",
          paddingBottom: open ? 10 : 0,
          transition: "max-height .3s ease, opacity .2s, padding .3s ease",
        }}
      >
        {cells.map((cell) => {
          const active =
            selectedKey === cell.outcome.key ||
            Boolean(comboKeys?.has(`${group.key}:${cell.outcome.key}`));
          return (
            <OddsCell
              key={cell.key}
              matchId={matchId}
              market={group.key}
              selection={cell.outcome.key}
              label={cell.label}
              odds={cell.odds}
              active={active}
              suspended={suspended}
              locked={cell.locked}
              oddsFormat={oddsFormat}
              onPick={(odds) => onPick({ ...cell, odds, outcome: { ...cell.outcome, odds } })}
              onLongPick={(odds) => onLongPick({ ...cell, odds, outcome: { ...cell.outcome, odds } })}
            />
          );
        })}
      </div>
    </div>
  );
}
