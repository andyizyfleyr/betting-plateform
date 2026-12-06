import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChevronDown, Lock, Pin } from "lucide-react-native";
import type { MarketGroup, MarketOutcome } from "@/lib/api";
import { useOddsTrend } from "@/components/odds-trend-corner";
import { formatOdds } from "@/lib/format";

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
  label,
  odds,
  active,
  suspended,
  oddsFormat,
  onPick,
}: {
  label: string;
  odds: number;
  active: boolean;
  suspended: boolean;
  oddsFormat: "decimal" | "fractional";
  onPick: () => void;
}) {
  const trend = useOddsTrend(odds);

  return (
    <Pressable
      disabled={suspended}
      onPress={onPick}
      style={({ pressed }) => [
        styles.cell,
        active ? styles.cellActive : styles.cellIdle,
        suspended && { opacity: 0.5 },
        pressed && !suspended && { transform: [{ scale: 0.97 }] },
      ]}
    >
      <Text
        maxFontSizeMultiplier={1}
        numberOfLines={1}
        style={[styles.cellLabel, active && styles.cellLabelActive]}
      >
        {label}
      </Text>
      {suspended ? (
        <Lock size={12} color="#6b7280" strokeWidth={2.4} />
      ) : (
        <Text
          maxFontSizeMultiplier={1}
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
          {formatOdds(odds, oddsFormat)}
          {trend === "up" ? " ▲" : trend === "down" ? " ▼" : ""}
        </Text>
      )}
    </Pressable>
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

/** Liste des marchés (`.list` du prototype) : lignes blanches, grille de cotes. */
export function MatchMarketsList({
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
}: {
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
}) {
  const pinned = new Set(pinnedKeys);
  const ordered = [
    ...groups.filter((g) => pinned.has(g.key)),
    ...groups.filter((g) => !pinned.has(g.key)),
  ];

  return (
    <View style={styles.list}>
      {ordered.map((group) => (
        <MarketRow
          key={group.key}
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
        />
      ))}
    </View>
  );
}

function MarketRow({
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
}: {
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
}) {
  const { cells, cols } = cellsFor(group);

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
        <Text maxFontSizeMultiplier={1} numberOfLines={1} style={styles.title}>
          {group.label}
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
                      label={cell.label}
                      odds={cell.odds}
                      active={active}
                      suspended={suspended}
                      oddsFormat={oddsFormat}
                      onPick={() => onPick(cell)}
                    />
                  </View>
                );
              })}
              {row.length < cols
                ? Array.from({ length: cols - row.length }).map((_, k) => (
                    <View key={`sp-${k}`} style={{ flex: 1 }} />
                  ))
                : null}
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
    height: 45,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 12,
    paddingVertical: 0,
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
