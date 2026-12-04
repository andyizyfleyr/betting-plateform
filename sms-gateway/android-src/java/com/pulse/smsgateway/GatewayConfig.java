package com.pulse.smsgateway;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * Réglages persistants du téléphone marchand.
 * Le secret HMAC vit uniquement ici (stockage privé de l'application), jamais
 * dans un fichier lisible par d'autres applications.
 */
public final class GatewayConfig {

    public static final String PREFS = "pulse_sms_gateway";

    public static final String KEY_ENDPOINT = "endpoint";
    public static final String KEY_SECRET = "secret";
    public static final String KEY_DEVICE_ID = "deviceId";
    public static final String KEY_LABEL = "label";
    public static final String KEY_ALLOWED_SENDERS = "allowedSenders";
    public static final String KEY_QUEUE = "queue";
    public static final String KEY_HISTORY = "history";
    public static final String KEY_SENT_HASHES = "sentHashes";
    public static final String KEY_LAST_UPLOAD = "lastUploadAt";
    public static final String KEY_LAST_ERROR = "lastError";
    public static final String KEY_LAST_SEEN = "lastSeenAt";
    public static final String KEY_SERVICE_RUNNING = "serviceRunning";

    /**
     * Expéditeurs acceptés au premier lancement (modifiables dans l'app).
     *
     * Liste volontairement stricte : seuls les émetteurs de confirmations de
     * transfert. Les anciens alias larges (« Moov », « MTN », « MOMO »)
     * laissaient passer les SMS publicitaires, les forfaits, les points de
     * fidélité, les notifications de carte et — surtout — les codes à usage
     * unique, qui n'ont rien à faire sur le serveur.
     */
    public static final String DEFAULT_SENDERS =
            "Moov Money,MoovMoney,MTN MoMo,MTNMoMo,Celtiis Cash,CeltiisCash";

    private GatewayConfig() {}

    public static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String endpoint(Context context) {
        String value = prefs(context).getString(KEY_ENDPOINT, "");
        return value == null ? "" : value.replaceAll("/+$", "");
    }

    public static String secret(Context context) {
        String value = prefs(context).getString(KEY_SECRET, "");
        return value == null ? "" : value.trim();
    }

    public static String deviceId(Context context) {
        String value = prefs(context).getString(KEY_DEVICE_ID, "");
        return value == null ? "" : value.trim();
    }

    public static String label(Context context) {
        String value = prefs(context).getString(KEY_LABEL, "Téléphone marchand");
        return (value == null || value.isEmpty()) ? "Téléphone marchand" : value;
    }

    public static String allowedSenders(Context context) {
        String value = prefs(context).getString(KEY_ALLOWED_SENDERS, DEFAULT_SENDERS);
        return (value == null || value.isEmpty()) ? DEFAULT_SENDERS : value;
    }

    public static boolean isConfigured(Context context) {
        return !endpoint(context).isEmpty()
                && secret(context).length() >= 16
                && !deviceId(context).isEmpty();
    }

    /** Comparaison insensible à la casse, aux espaces et à la ponctuation. */
    private static String normalizeSender(String value) {
        if (value == null) return "";
        return value.trim().toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z0-9]", "");
    }

    /**
     * Cet expéditeur fait-il partie de la liste blanche locale ?
     *
     * Comparaison par égalité normalisée (« MOOV MONEY » = « moov money ») et
     * non plus par inclusion : « Moov » ne doit plus capter « MoovFidelis »,
     * « MOOVAFRICA » ou « MoovForfait », et « MTN » ne doit plus capter
     * « MTNBUSINESS ».
     */
    public static boolean isSenderAllowed(Context context, String sender) {
        String normalized = normalizeSender(sender);
        if (normalized.isEmpty()) return false;
        for (String entry : allowedSenders(context).split(",")) {
            String candidate = normalizeSender(entry);
            if (candidate.isEmpty()) continue;
            if (normalized.equals(candidate)) return true;
        }
        return false;
    }
}
