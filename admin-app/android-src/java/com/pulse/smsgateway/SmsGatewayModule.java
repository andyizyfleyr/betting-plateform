package com.pulse.smsgateway;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Pont JS ↔ natif de l'application « Paiement par SMS ».
 * Le JS ne fait qu'afficher l'état : toute la mécanique (réception, file,
 * signature, envoi) vit côté natif pour fonctionner app fermée.
 */
public class SmsGatewayModule extends ReactContextBaseJavaModule {

    public static final String NAME = "SmsGateway";

    public SmsGatewayModule(ReactApplicationContext reactContext) {
        super(reactContext);
    }

    @Override
    public String getName() {
        return NAME;
    }

    /** Enregistre l'appareil (secret HMAC + endpoint + expéditeurs autorisés). */
    @ReactMethod
    public void configure(ReadableMap config, Promise promise) {
        try {
            Context context = getReactApplicationContext();
            GatewayConfig.prefs(context)
                    .edit()
                    .putString(GatewayConfig.KEY_ENDPOINT, stringOr(config, "endpoint", ""))
                    .putString(GatewayConfig.KEY_SECRET, stringOr(config, "secret", ""))
                    .putString(GatewayConfig.KEY_DEVICE_ID, stringOr(config, "deviceId", ""))
                    .putString(GatewayConfig.KEY_LABEL, stringOr(config, "label", "Téléphone marchand"))
                    .putString(
                            GatewayConfig.KEY_ALLOWED_SENDERS,
                            stringOr(config, "allowedSenders", GatewayConfig.DEFAULT_SENDERS))
                    .apply();
            promise.resolve(statusMap());
        } catch (Exception e) {
            promise.reject("configure_failed", e);
        }
    }

    /** Démarre le service au premier plan (relais permanent). */
    @ReactMethod
    public void start(String reason, Promise promise) {
        try {
            SmsGatewayService.start(getReactApplicationContext(), reason == null ? "manual" : reason);
            promise.resolve(true);
        } catch (Exception e) {
            promise.reject("start_failed", e);
        }
    }

    @ReactMethod
    public void stop(Promise promise) {
        try {
            getReactApplicationContext().stopService(
                    new Intent(getReactApplicationContext(), SmsGatewayService.class));
            promise.resolve(true);
        } catch (Exception e) {
            promise.reject("stop_failed", e);
        }
    }

    /** Force un envoi immédiat de la file + un signal de vie (bouton « Tester »). */
    @ReactMethod
    public void flushNow(Promise promise) {
        new Thread(() -> {
            try {
                Context context = getReactApplicationContext();
                Uploader.Result flush = Uploader.flush(context);
                Uploader.Result heartbeat = Uploader.heartbeat(context, SmsStore.pendingCount(context));
                WritableMap result = Arguments.createMap();
                result.putBoolean("ok", flush.ok);
                result.putInt("status", flush.status);
                result.putString("error", flush.error == null ? heartbeat.error : flush.error);
                result.putInt("pending", SmsStore.pendingCount(context));
                promise.resolve(result);
            } catch (Exception e) {
                promise.reject("flush_failed", e);
            }
        }).start();
    }

    /**
     * Relit la boîte SMS du téléphone (`days` derniers jours, 30 par défaut) et
     * remet en file les messages d'opérateur jamais transmis — pour les SMS
     * arrivés téléphone éteint, application arrêtée ou permission absente.
     */
    @ReactMethod
    public void importInbox(Integer days, Promise promise) {
        new Thread(() -> {
            try {
                Context context = getReactApplicationContext();
                if (!SmsInboxImport.hasReadPermission(context)) {
                    promise.reject(
                            "permission_denied",
                            "Autorisez les SMS dans les réglages de l'application.");
                    return;
                }
                SmsInboxImport.Result imported =
                        SmsInboxImport.importRecent(context, days == null ? 30 : days);
                if (imported.error != null) {
                    promise.reject("import_failed", imported.error);
                    return;
                }
                Uploader.Result flush = Uploader.flush(context);
                Uploader.Result heartbeat =
                        Uploader.heartbeat(context, SmsStore.pendingCount(context));
                WritableMap result = Arguments.createMap();
                result.putInt("scanned", imported.scanned);
                result.putInt("allowed", imported.allowed);
                result.putInt("queued", imported.queued);
                result.putInt("already", imported.already);
                result.putInt("ignored", imported.ignoredSender);
                result.putBoolean("ok", flush.ok);
                result.putInt("status", flush.status);
                result.putString("error", flush.error == null ? heartbeat.error : flush.error);
                result.putInt("pending", SmsStore.pendingCount(context));
                promise.resolve(result);
            } catch (Exception e) {
                promise.reject("import_failed", e);
            }
        }).start();
    }

    /** État complet affiché par l'écran principal. */
    @ReactMethod
    public void getStatus(Promise promise) {
        try {
            promise.resolve(statusMap());
        } catch (Exception e) {
            promise.reject("status_failed", e);
        }
    }

    /** Ouvre l'écran système permettant de désactiver l'optimisation de batterie. */
    @ReactMethod
    public void requestBatteryExemption(Promise promise) {
        try {
            Context context = getReactApplicationContext();
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName())) {
                promise.resolve(true);
                return;
            }
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            promise.resolve(false);
        } catch (Exception e) {
            // Repli : liste générale des applications.
            try {
                Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getReactApplicationContext().startActivity(intent);
                promise.resolve(false);
            } catch (Exception inner) {
                promise.reject("battery_failed", inner);
            }
        }
    }

    /** Ouvre les réglages de l'application (permissions SMS, batterie, notifications). */
    @ReactMethod
    public void openAppSettings(Promise promise) {
        try {
            Context context = getReactApplicationContext();
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            promise.resolve(true);
        } catch (Exception e) {
            promise.reject("settings_failed", e);
        }
    }

    @ReactMethod
    public void addListener(String eventName) {
        // requis par NativeEventEmitter (aucun événement natif émis pour l'instant)
    }

    @ReactMethod
    public void removeListeners(Integer count) {
        // idem
    }

    private WritableMap statusMap() {
        Context context = getReactApplicationContext();
        WritableMap map = Arguments.createMap();
        map.putBoolean("configured", GatewayConfig.isConfigured(context));
        map.putString("endpoint", GatewayConfig.endpoint(context));
        map.putString("deviceId", GatewayConfig.deviceId(context));
        map.putString("label", GatewayConfig.label(context));
        map.putString("allowedSenders", GatewayConfig.allowedSenders(context));
        map.putInt("pending", SmsStore.pendingCount(context));
        map.putBoolean(
                "serviceRunning",
                GatewayConfig.prefs(context).getBoolean(GatewayConfig.KEY_SERVICE_RUNNING, false));
        map.putDouble(
                "lastUploadAt",
                GatewayConfig.prefs(context).getLong(GatewayConfig.KEY_LAST_UPLOAD, 0));
        map.putDouble(
                "lastSeenAt",
                GatewayConfig.prefs(context).getLong(GatewayConfig.KEY_LAST_SEEN, 0));
        map.putString(
                "lastError",
                GatewayConfig.prefs(context).getString(GatewayConfig.KEY_LAST_ERROR, ""));
        map.putBoolean("smsPermission", hasSmsPermission());
        map.putBoolean("readSmsPermission", SmsInboxImport.hasReadPermission(context));
        map.putBoolean("batteryExempt", isBatteryExempt());
        map.putInt("batteryLevel", Uploader.batteryLevel(context));
        map.putArray("history", arrayFrom(SmsStore.history(context)));
        map.putArray("queue", arrayFrom(SmsStore.pending(context)));
        return map;
    }

    private boolean hasSmsPermission() {
        try {
            return getReactApplicationContext().checkSelfPermission(
                            Manifest.permission.RECEIVE_SMS)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean isBatteryExempt() {
        try {
            PowerManager pm = (PowerManager)
                    getReactApplicationContext().getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(
                    getReactApplicationContext().getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    private WritableArray arrayFrom(JSONArray array) {
        WritableArray result = Arguments.createArray();
        for (int i = 0; i < array.length(); i++) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) continue;
            WritableMap map = Arguments.createMap();
            map.putString("sender", item.optString("sender"));
            map.putString("body", item.optString("body"));
            map.putDouble("receivedAt", item.optLong("receivedAt"));
            map.putDouble("sentAt", item.optLong("sentAt"));
            result.pushMap(map);
        }
        return result;
    }

    private String stringOr(ReadableMap map, String key, String fallback) {
        if (map == null || !map.hasKey(key)) return fallback;
        String value = map.getString(key);
        return value == null ? fallback : value.trim();
    }
}
