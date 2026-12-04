package com.pulse.smsgateway;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.Telephony;
import android.util.Log;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Relecture de la boîte SMS du téléphone (« resynchronisation »).
 *
 * Le relais ne voit que les SMS captés par le broadcast {@code SMS_RECEIVED},
 * c'est-à-dire ceux qui arrivent pendant que l'application est vivante. Un SMS
 * reçu téléphone éteint, application en « arrêt forcé » ou permission refusée
 * restait donc invisible pour la plateforme.
 *
 * Cette classe relit {@link Telephony.Sms.Inbox} sur une période bornée et
 * remet en file les messages des expéditeurs autorisés. Le dédoublonnage est
 * assuré à trois niveaux :
 *  - file locale ({@link SmsStore}, empreinte expéditeur|corps|horodatage) ;
 *  - serveur ({@code sms_hash} unique) ;
 *  - serveur (référence de transfert déjà reçue, quel que soit l'horodatage).
 */
public final class SmsInboxImport {

    private static final String TAG = "PulseSmsInbox";

    /** Plafond de lecture : borne le temps de parcours et la taille de la file. */
    private static final int MAX_ROWS = 400;

    private SmsInboxImport() {}

    public static final class Result {
        public int scanned;
        public int allowed;
        public int queued;
        public int already;
        public int ignoredSender;
        public String error;
    }

    /** La permission READ_SMS est-elle accordée ? */
    public static boolean hasReadPermission(Context context) {
        try {
            return context.checkSelfPermission(Manifest.permission.READ_SMS)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Met en file les SMS des {@code days} derniers jours (30 par défaut).
     * Ne lève pas d'exception : l'erreur éventuelle est renvoyée dans le résultat.
     */
    public static Result importRecent(Context context, int days) {
        Result result = new Result();
        int span = days <= 0 ? 30 : Math.min(days, 90);
        long since = System.currentTimeMillis() - span * 24L * 60L * 60L * 1000L;

        ContentResolver resolver = context.getContentResolver();
        Cursor cursor = null;
        try {
            cursor = resolver.query(
                    Telephony.Sms.Inbox.CONTENT_URI,
                    new String[] {"_id", "address", "body", "date"},
                    "date >= ?",
                    new String[] {String.valueOf(since)},
                    "date DESC, _id ASC");
            if (cursor == null) {
                result.error = "Boîte SMS illisible";
                return result;
            }

            int idxAddress = cursor.getColumnIndex("address");
            int idxBody = cursor.getColumnIndex("body");
            int idxDate = cursor.getColumnIndex("date");
            if (idxAddress < 0 || idxBody < 0 || idxDate < 0) {
                result.error = "Colonnes SMS inattendues";
                return result;
            }

            // Regroupe les segments d'un SMS long : même expéditeur + même
            // horodatage (l'ordre des `_id` restitue l'ordre du texte).
            Map<String, StringBuilder> grouped = new LinkedHashMap<>();
            Map<String, Long> stamps = new LinkedHashMap<>();
            Map<String, String> senders = new LinkedHashMap<>();

            while (result.scanned < MAX_ROWS && cursor.moveToNext()) {
                result.scanned++;
                String address = cursor.getString(idxAddress);
                String body = cursor.getString(idxBody);
                long date = cursor.getLong(idxDate);
                if (address == null || body == null || body.isEmpty() || date <= 0) continue;
                String key = address + "#" + date;
                StringBuilder buffer = grouped.get(key);
                if (buffer == null) {
                    buffer = new StringBuilder();
                    grouped.put(key, buffer);
                    stamps.put(key, date);
                    senders.put(key, address);
                }
                buffer.append(body);
            }
            cursor.close();
            cursor = null;

            for (Map.Entry<String, StringBuilder> entry : grouped.entrySet()) {
                String sender = senders.get(entry.getKey());
                if (!GatewayConfig.isSenderAllowed(context, sender)) {
                    result.ignoredSender++;
                    continue;
                }
                result.allowed++;
                Long stamp = stamps.get(entry.getKey());
                long receivedAt = stamp == null ? System.currentTimeMillis() : stamp;
                if (SmsStore.enqueue(context, sender, entry.getValue().toString(), receivedAt, false)) {
                    result.queued++;
                } else {
                    result.already++;
                }
            }
            return result;
        } catch (Exception e) {
            Log.w(TAG, "Relecture de la boîte SMS impossible", e);
            result.error = e.getMessage() == null ? "Relecture impossible" : e.getMessage();
            return result;
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Exception ignored) {
                    // rien à faire
                }
            }
        }
    }
}
