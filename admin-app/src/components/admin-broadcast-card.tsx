import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Megaphone, Send } from "lucide-react-native";
import { requestJson } from "@/lib/http";
import { COLORS } from "@/theme/tokens";

/**
 * Carte « Message aux joueurs » : notification push vers les téléphones.
 * Même API que la carte web (`/api/admin/broadcast`).
 */

type Audience = "all" | "active7" | "inactive30" | "balance" | "no_deposit";

interface AudienceDef {
  id: Audience;
  label: string;
}

interface BroadcastRow {
  id: number;
  title: string;
  targeted: number;
  sent: number;
  pending: number;
  createdAt: string;
}

interface Payload {
  audiences: AudienceDef[];
  sizes: Record<string, number>;
  history: BroadcastRow[];
}

export function AdminBroadcastCard({ onSaved }: { onSaved?: (msg: string) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [audience, setAudience] = useState<Audience>("all");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await requestJson<Payload>("/api/admin/broadcast", { forceRefresh: true });
      setData(res);
    } catch {
      setError("Chargement impossible");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async () => {
    if (!title.trim() || !body.trim()) {
      setError("Titre et message obligatoires");
      return;
    }
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await requestJson<{ progress: { targeted: number; sent: number; pending: number } }>(
        "/api/admin/broadcast",
        { method: "POST", body: { action: "send", title, body, audience } }
      );
      const p = res.progress;
      setNotice(
        `Programmé pour ${p?.targeted ?? 0} appareil(s) — ${p?.sent ?? 0} envoyé(s)${
          p && p.pending > 0 ? `, ${p.pending} en cours` : ""
        }.`
      );
      onSaved?.("Message aux joueurs envoyé");
      setTitle("");
      setBody("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Envoi impossible");
    } finally {
      setSending(false);
    }
  };

  const target = data?.sizes?.[audience] ?? 0;

  return (
    <View style={styles.card}>
      <View style={styles.rowBetween}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title}>
            <Megaphone size={12} color="#0284c7" strokeWidth={2.3} /> Message aux joueurs
          </Text>
          <Text style={styles.sub}>Notification sur leur téléphone · {data?.sizes?.all ?? 0} appareil(s)</Text>
        </View>
      </View>

      {loading ? (
        <ActivityIndicator color="#0284c7" style={{ marginTop: 10 }} />
      ) : (
        <View style={{ gap: 8, marginTop: 10 }}>
          <View style={styles.chips}>
            {(data?.audiences ?? []).map((a) => {
              const active = audience === a.id;
              return (
                <Pressable
                  key={a.id}
                  onPress={() => setAudience(a.id)}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && { color: "#ffffff" }]} numberOfLines={1}>
                    {a.label} · {data?.sizes?.[a.id] ?? 0}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="Titre — ex. Bonus 100 % ce week-end"
            placeholderTextColor={COLORS.dim}
            maxLength={80}
            style={styles.input}
          />
          <TextInput
            value={body}
            onChangeText={setBody}
            placeholder="Message aux joueurs…"
            placeholderTextColor={COLORS.dim}
            multiline
            maxLength={400}
            style={[styles.input, { minHeight: 58, textAlignVertical: "top" }]}
          />
          <Text style={styles.hint}>{target} appareil(s) recevront ce message</Text>

          {error ? <Text style={styles.error}>{error}</Text> : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}

          <Pressable
            onPress={() => void send()}
            disabled={sending || !title.trim() || !body.trim()}
            style={[
              styles.sendBtn,
              (sending || !title.trim() || !body.trim()) && { opacity: 0.5 },
            ]}
          >
            {sending ? <ActivityIndicator size="small" color="#ffffff" /> : <Send size={13} color="#ffffff" strokeWidth={2.4} />}
            <Text style={styles.sendText}>{sending ? "Envoi…" : "Envoyer"}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 12,
  },
  rowBetween: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700" },
  sub: { color: COLORS.mist, fontSize: 10, marginTop: 2 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
    backgroundColor: COLORS.deep,
  },
  chipActive: { backgroundColor: COLORS.ink, borderColor: COLORS.ink },
  chipText: { color: COLORS.ink, fontSize: 9.5, fontWeight: "700" },
  input: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    backgroundColor: "#ffffff",
    color: COLORS.ink,
    fontSize: 11.5,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  hint: { color: COLORS.dim, fontSize: 9.5 },
  error: { color: COLORS.betclicRed, fontSize: 10.5, fontWeight: "600" },
  notice: { color: "#047857", fontSize: 10.5, fontWeight: "600" },
  sendBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    borderRadius: 11,
    backgroundColor: COLORS.ink,
  },
  sendText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
});
