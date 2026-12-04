package com.pulse.smsgateway;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Log;

/**
 * Service au premier plan : garde le téléphone « armé » en permanence.
 *
 * Toutes les 60 secondes :
 *  - vide la file locale des SMS vers l'API (avec signature HMAC) ;
 *  - envoie un signal de vie, qui alimente l'alerte « hors ligne > 5 min ».
 *
 * `START_STICKY` + `BootReceiver` + notification permanente rendent le service
 * résilient aux fermetures par le système. L'utilisateur doit en plus désactiver
 * l'optimisation de batterie (bouton dédié dans l'application).
 */
public class SmsGatewayService extends Service {

    private static final String TAG = "PulseSmsService";
    private static final String CHANNEL_ID = "pulse_sms_gateway";
    private static final int NOTIFICATION_ID = 4711;
    private static final long TICK_MS = 60_000L;

    private HandlerThread thread;
    private Handler handler;
    private volatile boolean running = false;

    public static void start(Context context, String reason) {
        Intent intent = new Intent(context, SmsGatewayService.class);
        intent.putExtra("reason", reason);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception e) {
            Log.w(TAG, "Démarrage du service impossible", e);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        startForeground(NOTIFICATION_ID, buildNotification(0));
        thread = new HandlerThread("pulse-sms-gateway");
        thread.start();
        handler = new Handler(thread.getLooper());
        running = true;
        GatewayConfig.prefs(this)
                .edit()
                .putBoolean(GatewayConfig.KEY_SERVICE_RUNNING, true)
                .apply();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Un SMS vient d'arriver : on tente un envoi immédiat.
        handler.removeCallbacks(tick);
        handler.post(tick);
        return START_STICKY;
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            try {
                if (GatewayConfig.isConfigured(SmsGatewayService.this)) {
                    Uploader.Result flush = Uploader.flush(SmsGatewayService.this);
                    if (!flush.ok && flush.status != 0) {
                        Log.w(TAG, "Envoi différé : " + flush.error);
                    }
                    Uploader.heartbeat(SmsGatewayService.this, SmsStore.pendingCount(SmsGatewayService.this));
                }
                updateNotification(SmsStore.pendingCount(SmsGatewayService.this));
            } catch (Exception e) {
                Log.w(TAG, "Cycle d'envoi en erreur", e);
            } finally {
                if (running) handler.postDelayed(this, TICK_MS);
            }
        }
    };

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Paiement par SMS",
                NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Relaye les SMS de confirmation Mobile Money au serveur");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification(int pending) {
        Intent open = new Intent(this, getMainActivityClass());
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                0,
                open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        return builder
                .setContentTitle("Pulse · relais SMS actif")
                .setContentText(pending > 0
                        ? pending + " SMS en attente d'envoi"
                        : "En attente des SMS de confirmation Mobile Money")
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pendingIntent)
                .build();
    }

    private void updateNotification(int pending) {
        try {
            NotificationManager manager =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification(pending));
        } catch (Exception ignored) {
            // notification non critique
        }
    }

    @SuppressWarnings("unchecked")
    private Class<? extends android.app.Activity> getMainActivityClass() {
        try {
            String packageName = getPackageName();
            Class<?> cls = Class.forName(packageName + ".MainActivity");
            return (Class<? extends android.app.Activity>) cls;
        } catch (Exception e) {
            return android.app.Activity.class;
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        GatewayConfig.prefs(this)
                .edit()
                .putBoolean(GatewayConfig.KEY_SERVICE_RUNNING, false)
                .apply();
        if (handler != null) handler.removeCallbacks(tick);
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
