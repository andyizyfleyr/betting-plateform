package com.pulse.smsgateway;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * File d'attente locale des SMS, persistée dans les SharedPreferences privées.
 *
 * - Déduplication par empreinte SHA-256 (expéditeur|corps|horodatage) : renvoyer
 *   la file après une coupure réseau ne crée jamais de doublon côté serveur.
 * - Plafond de 500 SMS pour borner la mémoire du téléphone.
 * - Historique des 25 derniers envois réels, affiché dans l'écran de l'app.
 */
public final class SmsStore {

    private static final int MAX_QUEUE = 500;
    private static final int MAX_HISTORY = 25;
    /**
     * Empreintes des SMS déjà transmis au serveur. Elles empêchent une
     * relecture de la boîte SMS (`SmsInboxImport`) de remettre en file un
     * message déjà parti.
     */
    private static final int MAX_SENT_HASHES = 500;

    private SmsStore() {}

    public static String fingerprint(String sender, String body, long receivedAt) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update((sender + "|" + body + "|" + receivedAt).getBytes("UTF-8"));
            byte[] bytes = digest.digest();
            StringBuilder sb = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException | java.io.UnsupportedEncodingException e) {
            return String.valueOf((sender + body + receivedAt).hashCode());
        }
    }

    public static synchronized boolean enqueue(
            Context context, String sender, String body, long receivedAt, boolean test) {
        SharedPreferences prefs = GatewayConfig.prefs(context);
        JSONArray queue = readArray(prefs, GatewayConfig.KEY_QUEUE);
        String hash = fingerprint(sender, body, receivedAt);

        for (int i = 0; i < queue.length(); i++) {
            JSONObject existing = queue.optJSONObject(i);
            if (existing != null && hash.equals(existing.optString("hash"))) {
                return false; // déjà en file : renvoi sans doublon
            }
        }
        if (containsHash(readArray(prefs, GatewayConfig.KEY_SENT_HASHES), hash)) {
            return false; // déjà transmis au serveur : ne pas le refaire
        }

        JSONObject entry = new JSONObject();
        try {
            entry.put("hash", hash);
            entry.put("sender", sender);
            entry.put("body", body);
            entry.put("receivedAt", receivedAt);
            if (test) entry.put("test", true);
        } catch (JSONException ignored) {
            return false;
        }

        JSONArray next = new JSONArray();
        next.put(entry);
        for (int i = 0; i < queue.length() && next.length() < MAX_QUEUE; i++) {
            next.put(queue.optJSONObject(i));
        }
        prefs.edit().putString(GatewayConfig.KEY_QUEUE, next.toString()).apply();
        return true;
    }

    public static synchronized JSONArray pending(Context context) {
        return readArray(GatewayConfig.prefs(context), GatewayConfig.KEY_QUEUE);
    }

    public static synchronized int pendingCount(Context context) {
        return pending(context).length();
    }

    /** Retire de la file les SMS confirmés par le serveur (réponse 2xx). */
    public static synchronized void removeAll(Context context, JSONArray sent) {
        SharedPreferences prefs = GatewayConfig.prefs(context);
        JSONArray queue = readArray(prefs, GatewayConfig.KEY_QUEUE);
        JSONArray remaining = new JSONArray();
        for (int i = 0; i < queue.length(); i++) {
            JSONObject item = queue.optJSONObject(i);
            if (item == null) continue;
            String hash = item.optString("hash");
            boolean wasSent = false;
            for (int j = 0; j < sent.length(); j++) {
                JSONObject done = sent.optJSONObject(j);
                if (done != null && hash.equals(done.optString("hash"))) {
                    wasSent = true;
                    break;
                }
            }
            if (!wasSent) remaining.put(item);
        }
        prefs.edit().putString(GatewayConfig.KEY_QUEUE, remaining.toString()).apply();

        // Journal des envois réussis (affiché dans l'app).
        JSONArray history = readArray(prefs, GatewayConfig.KEY_HISTORY);
        JSONArray nextHistory = new JSONArray();
        long now = System.currentTimeMillis();
        for (int j = 0; j < sent.length(); j++) {
            JSONObject done = sent.optJSONObject(j);
            if (done == null) continue;
            try {
                JSONObject item = new JSONObject(done.toString());
                item.put("sentAt", now);
                nextHistory.put(item);
            } catch (JSONException ignored) {
                // ignore
            }
        }
        for (int i = 0; i < history.length() && nextHistory.length() < MAX_HISTORY; i++) {
            JSONObject previous = history.optJSONObject(i);
            if (previous != null) nextHistory.put(previous);
        }
        prefs.edit().putString(GatewayConfig.KEY_HISTORY, nextHistory.toString()).apply();

        // Mémoire des empreintes transmises (plafonnée, la plus récente d'abord).
        JSONArray previousHashes = readArray(prefs, GatewayConfig.KEY_SENT_HASHES);
        JSONArray nextHashes = new JSONArray();
        for (int j = 0; j < sent.length(); j++) {
            JSONObject done = sent.optJSONObject(j);
            if (done == null) continue;
            String hash = done.optString("hash");
            if (hash == null || hash.isEmpty()) continue;
            if (!containsHash(nextHashes, hash)) nextHashes.put(hash);
        }
        for (int i = 0; i < previousHashes.length() && nextHashes.length() < MAX_SENT_HASHES; i++) {
            String previous = previousHashes.optString(i);
            if (previous == null || previous.isEmpty()) continue;
            if (!containsHash(nextHashes, previous)) nextHashes.put(previous);
        }
        prefs.edit().putString(GatewayConfig.KEY_SENT_HASHES, nextHashes.toString()).apply();
    }

    private static boolean containsHash(JSONArray array, String hash) {
        for (int i = 0; i < array.length(); i++) {
            if (hash.equals(array.optString(i))) return true;
        }
        return false;
    }

    public static synchronized JSONArray history(Context context) {
        return readArray(GatewayConfig.prefs(context), GatewayConfig.KEY_HISTORY);
    }

    public static synchronized void recordError(Context context, String error) {
        GatewayConfig.prefs(context)
                .edit()
                .putString(GatewayConfig.KEY_LAST_ERROR, error == null ? "" : error)
                .apply();
    }

    public static synchronized void recordUpload(Context context) {
        GatewayConfig.prefs(context)
                .edit()
                .putLong(GatewayConfig.KEY_LAST_UPLOAD, System.currentTimeMillis())
                .putString(GatewayConfig.KEY_LAST_ERROR, "")
                .apply();
    }

    private static JSONArray readArray(SharedPreferences prefs, String key) {
        String raw = prefs.getString(key, "[]");
        if (raw == null || raw.isEmpty()) return new JSONArray();
        try {
            return new JSONArray(raw);
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
}
