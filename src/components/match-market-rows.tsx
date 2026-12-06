"use client";

import { useState } from "react";
import { ChevronDown, Lock } from "lucide-react";
import type { MarketGroup, MarketOutcome } from "@/lib/api";
import { oddsTrendTextClass, useOddsTrend } from "@/components/odds-trend-corner";
import { cn, formatOdds } from "@/lib/format";

/** Épingle identique au prototype (`.pn`). */
function PinIcon({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      role="button"
      aria-label="Épingler ce marché"
      onClick={onClick}
      style={{ color: active ? "#d92d3a" : "#b9bec6", flex: "none", cursor: "pointer" }}
      fill="currentColor"
    >
      <path d="M16 3l5 5-2 1-3 3 .5 4-2 2-3.5-3.5L6 20l-1-1 5.5-5.5L7 10l2-2 4 .5 3-3Z" />
    </svg>
  );
}

function OddsCell({
  label,
  odds,
  active,
  suspended,
  oddsFormat,
  onPick,
  onLongPress,
}: {
  label: string;
  odds: number;
  active: boolean;
  suspended: boolean;
  oddsFormat: "decimal" | "fractional";
  onPick: () => void;
  onLongPress?: () => void;
}) {
  const trend = useOddsTrend(odds);
  const [pressing, setPressing] = useState(false);

  return (
    <button
      type="button"
      disabled={suspended}
      onClick={onPick}
      onContextMenu={(e) => {
        if (!onLongPress) return;
        e.preventDefault();
        onLongPress();
      }}
      className={cn(
        "flex h-9 items-center justify-between gap-1.5 rounded-[12px] border px-2.5 text-[13px] transition-transform active:scale-[0.97]",
        active
          ? "border-[#d92d3a] bg-[#d92d3a] text-white"
          : "border-[#e0e3e8] bg-[#eceef2] text-[#6b7280]",
        suspended && "opacity-50"
      )}
      style={pressing ? { transform: "scale(0.97)" } : undefined}
      onPointerDown={() => setPressing(true)}
      onPointerUp={() => setPressing(false)}
      onPointerLeave={() => setPressing(false)}
    >
      <span className="truncate">{label}</span>
      {suspended ? (
        <Lock className="h-3 w-3 shrink-0" strokeWidth={2.4} />
      ) : (
        <b
          className={cn(
            "shrink-0 font-medium tabular-nums",
            active ? "text-white" : "text-[#111]",
            !active && oddsTrendTextClass(trend)
          )}
        >
          {formatOdds(odds, oddsFormat)}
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
  odds: number;
  outcome: MarketOutcome;
};

function cellsFor(group: MarketGroup): { cells: MatchMarketCell[]; cols: number } {
  if (group.rows && group.rows.length > 0) {
    const cols = group.rows[0]?.outcomes.length === 3 ? 3 : 2;
    const cells: MatchMarketCell[] = [];
    for (const row of group.rows) {
      for (const o of row.outcomes) {
        const shortLabel = o.short ?? o.label;
        const withLine =
          row.label && !shortLabel.includes(row.label)
            ? `${shortLabel} ${row.label}`
            : shortLabel;
        cells.push({
          key: `${row.label}-${o.key}`,
          label: withLine,
          odds: o.odds,
          outcome: o,
        });
      }
    }
    return { cells, cols };
  }
  const flat = group.outcomes ?? [];
  return {
    cells: flat.map((o) => ({
      key: o.key,
      label: o.short ?? o.label,
      odds: o.odds,
      outcome: o,
    })),
    cols: flat.length === 3 ? 3 : 2,
  };
}

export function MatchMarketsList({
  groups,
  suspended,
  oddsFormat,
  isOpen,
  selected,
  comboKeys,
  onToggle,
  onPick,
}: {
  groups: MarketGroup[];
  suspended: boolean;
  oddsFormat: "decimal" | "fractional";
  isOpen: (key: string) => boolean;
  selected: { market: string; selection: string } | null;
  comboKeys?: Set<string>;
  onToggle: (key: string) => void;
  onPick: (group: MarketGroup, cell: MatchMarketCell) => void;
}) {
  return (
    <div className="bg-[#f2f4f7] pb-[30px]">
      {groups.map((group) => (
        <MarketRow
          key={group.key}
          group={group}
          suspended={suspended}
          oddsFormat={oddsFormat}
          open={isOpen(group.key)}
          selectedKey={
            selected && selected.market === group.key ? selected.selection : null
          }
          comboKeys={comboKeys}
          onToggle={() => onToggle(group.key)}
          onPick={(cell) => onPick(group, cell)}
        />
      ))}
    </div>
  );
}

function MarketRow({
  group,
  suspended,
  oddsFormat,
  open,
  selectedKey,
  comboKeys,
  onToggle,
  onPick,
}: {
  group: MarketGroup;
  suspended: boolean;
  oddsFormat: "decimal" | "fractional";
  open: boolean;
  selectedKey: string | null;
  comboKeys?: Set<string>;
  onToggle: () => void;
  onPick: (cell: MatchMarketCell) => void;
}) {
  const [pinned, setPinned] = useState(false);
  const { cells, cols } = cellsFor(group);

  return (
    <div className="mb-2 bg-white">
      <div
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") onToggle();
        }}
        className="flex cursor-pointer items-center gap-2 py-[5px] pl-[10px] pr-[12px] text-[14px] hover:bg-black/4 active:bg-black/4"
        style={{ minHeight: 45 }}
      >
        <span className="flex-1 leading-[1.25]">{group.label}</span>
        {open ? null : (
          <span className="text-[13px] text-[#9aa0a8] tabular-nums">
            ({cells.length})
          </span>
        )}
        <PinIcon
          active={pinned}
          onClick={() => {
            setPinned((v) => !v);
          }}
        />
        <ChevronDown
          className={cn(
            "h-[18px] w-[18px] shrink-0 text-[#d92d3a] transition-transform duration-200",
            open && "rotate-180"
          )}
          strokeWidth={2.4}
        />
      </div>

      <div
        className="grid gap-[6px] px-2"
        style={{
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          maxHeight: open ? 900 : 0,
          opacity: open ? 1 : 0,
          overflow: "hidden",
          paddingBottom: open ? 10 : 0,
          transition:
            "max-height .3s ease, opacity .2s, padding .3s ease",
        }}
      >
        {cells.map((cell) => {
          const active =
            selectedKey === cell.outcome.key ||
            Boolean(comboKeys?.has(`${group.key}:${cell.outcome.key}`));
          return (
            <OddsCell
              key={cell.key}
              label={cell.label}
              odds={cell.odds}
              active={active}
              suspended={suspended}
              oddsFormat={oddsFormat}
              onPick={() => onPick(cell)}
            />
          );
        })}
      </div>
    </div>
  );
}
