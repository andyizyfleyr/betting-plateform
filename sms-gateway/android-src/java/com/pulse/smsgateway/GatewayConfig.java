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

    /** Expéditeurs acceptés au premier lancement (modifiables dans l'app). */
    public static final String DEFAULT_SENDERS = "Moov Money,MoovMoney,Moov,MTN MoMo,MOMO,MTN,Celtiis Cash,Celtiis";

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

    /** Cet expéditeur fait-il partie de la liste blanche locale ? */
    public static boolean isSenderAllowed(Context context, String sender) {
        if (sender == null) return false;
        String normalized = sender.trim().toLowerCase();
        for (String entry : allowedSenders(context).split(",")) {
            String candidate = entry.trim().toLowerCase();
            if (candidate.isEmpty()) continue;
            if (normalized.equals(candidate)
                    || normalized.contains(candidate)
                    || candidate.contains(normalized)) {
                return true;
            }
        }
        return false;
    }
}
