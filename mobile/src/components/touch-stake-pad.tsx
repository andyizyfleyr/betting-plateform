import React from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useApp } from "@/context/app-context";
import {
  formatLocalInputString,
  formatPresetChip,
  maxSpendableLocalFromEur,
} from "@/lib/countries";
import { COLORS, triggerHaptic } from "@/theme/tokens";

export function TouchStakePad({
  value: valueProp,
  stakeText,
  onChange: onChangeProp,
  onChangeStakeText,
  balance,
  maxCap,
  isLoggedIn = true,
  label,
  compact = false,
  dark = false,
}: {
  value?: string;
  stakeText?: string;
  onChange?: (next: string) => void;
  onChangeStakeText?: (next: string) => void;
  balance: number;
  maxCap?: number;
  isLoggedIn?: boolean;
  label?: string;
  hasError?: boolean;
  collapsibleOnMobile?: boolean;
  defaultExpandedOnMobile?: boolean;
  defaultExpanded?: boolean;
  compact?: boolean;
  dark?: boolean;
}) {
  const { currency, currencyConfig } = useApp();
  const resolvedLabel = label ?? `Mise (${currencyConfig.symbol})`;
  const resolvedMaxCap = maxCap ?? currencyConfig.maxInputLocal;
  const value = valueProp ?? stakeText ?? "";
  const onChange = onChangeProp ?? onChangeStakeText ?? (() => {});

  const numericValue = parseFloat((value || "0").replace(",", ".")) || 0;
  const maxBalance = Math.min(
    resolvedMaxCap,
    maxSpendableLocalFromEur(balance, currency)
  );

  // Saisie via le clavier numérique NATIF (plus de pavé custom dans le sheet)
  const handleChange = (raw: string) => {
    const cleaned = raw.replace(/[^\d.,]/g, "").replace(/\./g, ",");
    const parts = cleaned.split(",");
    const intLen = Math.max(
      currencyConfig.maxInputDigits,
      Math.floor(resolvedMaxCap).toString().length
    );
    let next = parts[0].slice(0, intLen);
    if (parts.length > 1 && currencyConfig.decimals > 0) {
      next += "," + parts[1].slice(0, currencyConfig.decimals);
    }
    const num = parseFloat(next.replace(",", "."));
    if (Number.isFinite(num) && num > resolvedMaxCap) return;
    onChange(next);
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.topRow}>
        <Text style={[styles.label, dark && { color: "rgba(255,255,255,0.72)" }]}>
          {resolvedLabel}
        </Text>
        <View style={styles.chipsRow}>
          {currencyConfig.stakePresets.map((amt) => {
            const active = Math.abs(numericValue - amt) < 0.005;
            return (
              <Pressable
                key={amt}
                onPress={() => {
                  triggerHaptic("light");
                  onChange(
                    formatLocalInputString(
                      Math.min(resolvedMaxCap, amt),
                      currency,
                      ","
                    )
                  );
                }}
                style={[
                  styles.chip,
                  dark ? styles.chipDark : styles.chipLight,
                  active && styles.chipActive,
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.chipText,
                    dark && { color: "#ffffff" },
                    active && styles.chipTextActive,
                  ]}
                >
                  {formatPresetChip(amt, currency)}
                </Text>
              </Pressable>
            );
          })}
          {isLoggedIn && maxBalance > 0 ? (
            <Pressable
              onPress={() => {
                triggerHaptic("light");
                onChange(formatLocalInputString(maxBalance, currency, ","));
              }}
              style={[
                styles.chip,
                dark ? styles.chipDark : styles.chipLight,
                Math.abs(numericValue - maxBalance) < 0.01 && styles.chipActive,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  dark && { color: "#ffffff" },
                  Math.abs(numericValue - maxBalance) < 0.01 &&
                    styles.chipTextActive,
                ]}
              >
                MAX
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <View
        style={[
          styles.displayBox,
          compact && { height: 38 },
          dark ? styles.displayBoxDark : styles.displayBoxLight,
        ]}
      >
        <TextInput
          value={value}
          onChangeText={handleChange}
          keyboardType="decimal-pad"
          placeholder="0"
          placeholderTextColor={
            dark ? "rgba(255,255,255,0.4)" : COLORS.dim
          }
          selectionColor={COLORS.betclicRed}
          returnKeyType="done"
          style={[
            styles.displayVal,
            dark && { color: value ? "#ffffff" : "rgba(255,255,255,0.4)" },
          ]}
        />
        <View style={styles.displayRight}>
          <Text
            style={[
              styles.euroSign,
              dark && { color: "rgba(255,255,255,0.65)" },
            ]}
          >
            {currencyConfig.symbol}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 6,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  label: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.mist,
  },
  chipsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  chip: {
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  chipLight: {
    backgroundColor: "#eef1f5",
    borderWidth: 1,
    borderColor: "#e1e4ea",
  },
  chipDark: {
    backgroundColor: "rgba(255,255,255,0.10)",
  },
  chipActive: {
    backgroundColor: COLORS.ink,
    shadowColor: "#111827",
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  chipText: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  chipTextActive: {
    color: "#ffffff",
  },
  displayBox: {
    height: 42,
    borderRadius: 11,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderWidth: 1.5,
  },
  displayBoxLight: {
    backgroundColor: "#ffffff",
    borderColor: "#e1e4ea",
    shadowColor: "#111827",
    shadowOpacity: 0.05,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  displayBoxDark: {
    backgroundColor: "rgba(255,255,255,0.08)",
    borderColor: "rgba(255,255,255,0.16)",
  },
  displayVal: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
    padding: 0,
  },
  displayRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  euroSign: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.mist,
  },
});
