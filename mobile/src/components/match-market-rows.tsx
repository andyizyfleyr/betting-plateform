import { useSelectionOdds } from "@/lib/use-selection-odds";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChevronDown, Lock, Pin } from "lucide-react-native";
import { useApp } from "@/context/app-context";
import type { MarketGroup, MarketOutcome } from "@/lib/api";
import { useOddsTrend, useStableOdds } from "@/components/odds-trend-corner";
import { formatOdds } from "@/lib/format";
import { triggerHaptic } from "@/theme/tokens";

/** Épingle identique au prototype (`.pn`) : pleine, grise puis rouge. */
function PinIcon({ active, onPress }: { active: boolean; onPress: () => void }) {
  const color = active ? "#d92d3a" : "#b9bec6";
  return (
    <Pressable onPress={onPress} hitSlop={10} style={styles.pin}>
      <Pin size={17} color={color} fill={color} strokeWidth={1.4} />
    </Pressable>
  );
}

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
  onLongPick: (odds: number) => void;
}) {
  const canonicalOdds = useSelectionOdds(matchId, market, selection, odds ?? 0);
  const shown = useStableOdds(canonicalOdds);
  const trend = useOddsTrend(shown);
  const { hapticsEnabled } = useApp();
  // Libellés longs : `adjustsFontSizeToFit` réduit la police pour tenir sur
  // une seule ligne — jamais de troncature en « … ».
  const isLocked = locked || suspended;

  return (
    <Pressable
      disabled={isLocked}
      onPress={() => {
        triggerHaptic("light", hapticsEnabled);
        onPick(canonicalOdds);
      }}
      onLongPress={() => {
        triggerHaptic("medium", hapticsEnabled);
        onLongPick(canonicalOdds);
      }}
      delayLongPress={260}
      style={({ pressed }) => [
        styles.cell,
        isLocked
          ? styles.cellLocked
          : active
            ? styles.cellActive
            : styles.cellIdle,
        pressed && !isLocked && { transform: [{ scale: 0.97 }] },
      ]}
    >
      <Text
        maxFontSizeMultiplier={1}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.65}
        ellipsizeMode="clip"
        style={[
          styles.cellLabel,
          isLocked && styles.cellLabelLocked,
          !isLocked && active && styles.cellLabelActive,
        ]}
      >
        {label}
      </Text>

      {isLocked ? (
        <View style={styles.lockWrap}>
          {odds != null ? (
            <Text
              maxFontSizeMultiplier={1}
              numberOfLines={1}
              style={[styles.cellOdds, styles.cellOddsLocked]}
            >
              {formatOdds(shown, oddsFormat)}
            </Text>
          ) : null}
          <Lock size={11} color="#9ca3af" strokeWidth={2.6} />
        </View>
      ) : (
        <Text
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          style={[
            styles.cellOdds,
            active
              ? { color: "#ffffff" }
              : trend === "up"
                ? { color: "#16a34a" }
                : trend === "down"
                  ? { color: "#dc2626" }
                  : { color: "#111111" },
          ]}
        >
          {odds != null ? formatOdds(shown, oddsFormat) : "—"}
          {trend === "up" ? " ▲" : trend === "down" ? " ▼" : ""}
        </Text>
      )}
    </Pressable>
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

/** Dernières cotes valides, pour garder un prix affiché pendant une suspension. */
const lastKnownOdds = new Map<string, number>();

function resolveOdds(
  matchId: number,
  groupKey: string,
  outcome: MarketOutcome
): { odds: number | null; locked: boolean } {
  const key = `${matchId}:${groupKey}:${outcome.key}`;
  if (isPlayableOdds(outcome.odds)) {
    if (lastKnownOdds.size > 4000) lastKnownOdds.clear();
    lastKnownOdds.set(key, outcome.odds);
    return { odds: outcome.odds, locked: false };
  }
  return { odds: lastKnownOdds.get(key) ?? null, locked: true };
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

function cellsFor(
  group: MarketGroup,
  matchId: number
): { cells: MatchMarketCell[]; cols: number } {
  const cells: MatchMarketCell[] = [];
  let naturalCols = 2;

  if (group.rows && group.rows.length > 0) {
    naturalCols = group.rows[0]?.outcomes.length === 3 ? 3 : 2;
    for (const row of group.rows) {
      for (const o of row.outcomes) {
        const shortLabel = o.short ?? o.label;
        const withLine =
          row.label && !shortLabel.includes(row.label)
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
    <View style={styles.list}>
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
            selected && selected.market === group.key ? selected.selection : null
          }
          comboKeys={comboKeys}
          onToggle={() => onToggle(group.key)}
          onTogglePin={() => onTogglePin(group.key)}
          onPick={(cell) => onPick(group, cell)}
          onLongPick={(cell) => onLongPick(group, cell)}
        />
      ))}
    </View>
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

  const rows: MatchMarketCell[][] = [];
  for (let i = 0; i < cells.length; i += cols) {
    rows.push(cells.slice(i, i + cols));
  }

  return (
    <View style={styles.row}>
      <Pressable
        onPress={onToggle}
        style={({ pressed }) => [styles.header, pressed && styles.headerPressed]}
      >
        <Text maxFontSizeMultiplier={1} style={styles.title}>
          {group.label || group.short || group.key}
        </Text>
        {open ? null : (
          <Text maxFontSizeMultiplier={1} style={styles.count}>
            ({cells.length})
          </Text>
        )}
        <PinIcon active={pinned} onPress={onTogglePin} />
        <ChevronDown
          size={18}
          color="#d92d3a"
          strokeWidth={2.4}
          style={open ? { transform: [{ rotate: "180deg" }] } : undefined}
        />
      </Pressable>

      {open ? (
        <View style={styles.body}>
          {rows.map((row, idx) => (
            <View key={idx} style={styles.gridRow}>
              {row.map((cell) => {
                const active =
                  selectedKey === cell.outcome.key ||
                  Boolean(comboKeys?.has(`${group.key}:${cell.outcome.key}`));
                return (
                  <View key={cell.key} style={{ flex: 1 }}>
                    <OddsCell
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
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    backgroundColor: "#f2f4f7",
    paddingBottom: 30,
  },
  row: {
    backgroundColor: "#ffffff",
    marginBottom: 8,
  },
  header: {
    minHeight: 45,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 12,
    paddingVertical: 6,
  },
  headerPressed: {
    backgroundColor: "rgba(0,0,0,0.04)",
  },
  title: {
    flex: 1,
    fontSize: 14,
    lineHeight: 18,
    color: "#111111",
  },
  count: {
    fontSize: 13,
    color: "#9aa0a8",
    fontVariant: ["tabular-nums"],
  },
  pin: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    paddingHorizontal: 8,
    paddingBottom: 10,
    gap: 6,
  },
  gridRow: {
    flexDirection: "row",
    gap: 6,
  },
  cell: {
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
  },
  cellLocked: {
    backgroundColor: "#f4f5f7",
    borderColor: "#e6e8ec",
  },
  cellLabelLocked: {
    color: "#a4abb8",
  },
  cellOddsLocked: {
    color: "#a4abb8",
  },
  lockWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  cellIdle: {
    backgroundColor: "#eceef2",
    borderColor: "#e0e3e8",
  },
  cellActive: {
    backgroundColor: "#d92d3a",
    borderColor: "#d92d3a",
  },
  cellLabel: {
    flex: 1,
    fontSize: 13,
    color: "#6b7280",
  },
  cellLabelActive: {
    color: "#ffffff",
  },
  cellOdds: {
    fontSize: 13,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
});
