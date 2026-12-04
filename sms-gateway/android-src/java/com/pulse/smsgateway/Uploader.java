package com.pulse.smsgateway;

import android.content.Context;
import android.os.BatteryManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Envoi signé vers le serveur.
 *
 * Signature attendue par l'API :
 *   hex( HMAC-SHA256( secret, `${timestamp}.${corpsBrut}` ) )
 * transmise dans les en-têtes `x-pulse-timestamp` / `x-pulse-signature`.
 * Le corps envoyé et le corps signé sont **exactement** les mêmes octets.
 */
public final class Uploader {

    public static final class Result {
        public final boolean ok;
        public final int status;
        public final String body;
        public final String error;

        Result(boolean ok, int status, String body, String error) {
            this.ok = ok;
            this.status = status;
            this.body = body;
            this.error = error;
        }
    }

    private Uploader() {}

    public static String sign(String secret, String timestamp, String body) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] digest = mac.doFinal(
                    (timestamp + "." + body).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            return "";
        }
    }

    public static int batteryLevel(Context context) {
        try {
            BatteryManager manager =
                    (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
            if (manager == null) return -1;
            return manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        } catch (Exception e) {
            return -1;
        }
    }

    /** Envoie la file d'attente. En cas de succès, la file est purgée. */
    public static Result flush(Context context) {
        if (!GatewayConfig.isConfigured(context)) {
            return new Result(false, 0, null, "Appareil non configuré");
        }
        JSONArray queue = SmsStore.pending(context);
        if (queue.length() == 0) {
            return new Result(true, 200, null, null);
        }

        JSONArray messages = new JSONArray();
        for (int i = 0; i < queue.length(); i++) {
            JSONObject item = queue.optJSONObject(i);
            if (item == null) continue;
            try {
                JSONObject message = new JSONObject();
                message.put("sender", item.optString("sender"));
                message.put("body", item.optString("body"));
                message.put(
                        "receivedAt",
                        new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US) {{
                            setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
                        }}.format(new java.util.Date(item.optLong("receivedAt"))));
                messages.put(message);
            } catch (Exception ignored) {
                // entrée illisible : ignorée
            }
        }
        if (messages.length() == 0) {
            return new Result(true, 200, null, null);
        }

        JSONObject payload = new JSONObject();
        try {
            payload.put("messages", messages);
            payload.put("appVersion", appVersion(context));
            payload.put("batteryLevel", batteryLevel(context));
            payload.put("pendingCount", 0);
        } catch (Exception e) {
            return new Result(false, 0, null, "Corps JSON impossible");
        }

        Result result = post(context, "/api/sms-gateway/ingest", payload.toString());
        if (result.ok) {
            SmsStore.removeAll(context, queue);
            SmsStore.recordUpload(context);
        }
        return result;
    }

    /** Signal de vie : l'admin doit alerter si aucun signal pendant 5 minutes. */
    public static Result heartbeat(Context context, int pendingCount) {
        if (!GatewayConfig.isConfigured(context)) {
            return new Result(false, 0, null, "Appareil non configuré");
        }
        JSONObject payload = new JSONObject();
        try {
            payload.put("label", GatewayConfig.label(context));
            payload.put("appVersion", appVersion(context));
            payload.put("batteryLevel", batteryLevel(context));
            payload.put("pendingCount", pendingCount);
        } catch (Exception e) {
            return new Result(false, 0, null, "Corps JSON impossible");
        }
        Result result = post(context, "/api/sms-gateway/heartbeat", payload.toString());
        if (result.ok) {
            GatewayConfig.prefs(context)
                    .edit()
                    .putLong(GatewayConfig.KEY_LAST_SEEN, System.currentTimeMillis())
                    .apply();
        }
        return result;
    }

    private static Result post(Context context, String path, String body) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(GatewayConfig.endpoint(context) + path);
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            String timestamp = String.valueOf(System.currentTimeMillis());
            String signature = sign(GatewayConfig.secret(context), timestamp, body);
            if (signature.isEmpty()) {
                return new Result(false, 0, null, "Signature impossible (secret invalide)");
            }

            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(20000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("x-pulse-device", GatewayConfig.deviceId(context));
            connection.setRequestProperty("x-pulse-timestamp", timestamp);
            connection.setRequestProperty("x-pulse-signature", signature);
            connection.setFixedLengthStreamingMode(bytes.length);

            OutputStream out = connection.getOutputStream();
            out.write(bytes);
            out.flush();
            out.close();

            int status = connection.getResponseCode();
            boolean ok = status >= 200 && status < 300;
            String response = read(ok
                    ? connection.getInputStream()
                    : connection.getErrorStream());

            if (!ok) {
                SmsStore.recordError(context, "HTTP " + status + " " + truncate(response));
            }
            return new Result(ok, status, response, ok ? null : "HTTP " + status);
        } catch (Exception e) {
            String message = e.getClass().getSimpleName() + " : " + e.getMessage();
            SmsStore.recordError(context, message);
            return new Result(false, 0, null, message);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String read(java.io.InputStream stream) {
        if (stream == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader =
                     new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) sb.append(line);
        } catch (Exception ignored) {
            // ignore
        }
        return sb.toString();
    }

    private static String truncate(String value) {
        if (value == null) return "";
        return value.length() > 200 ? value.substring(0, 200) : value;
    }

    /** Version de l'application, lue dans le manifeste (le champ était figé à 1.0.0). */
    private static String appVersion(Context context) {
        try {
            android.content.pm.PackageInfo info =
                    context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            String name = info.versionName;
            return (name == null || name.isEmpty()) ? "?" : name;
        } catch (Exception e) {
            return "?";
        }
    }
}
