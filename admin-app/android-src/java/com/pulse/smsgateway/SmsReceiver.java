package com.pulse.smsgateway;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.util.Log;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Récepteur natif des SMS entrants.
 *
 * Fonctionne même application fermée : Android réveille le processus à la
 * réception d'un SMS. Chaque message est mis en file locale puis le service
 * d'envoi est relancé ; si le réseau est absent, la file attend le prochain
 * passage (aucun SMS perdu, aucun doublon).
 */
public class SmsReceiver extends BroadcastReceiver {

    private static final String TAG = "PulseSmsReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) {
            return;
        }
        try {
            SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
            if (parts == null || parts.length == 0) return;

            // Regroupe les segments d'un SMS long (même expéditeur + même horodatage).
            Map<String, StringBuilder> grouped = new LinkedHashMap<>();
            Map<String, Long> timestamps = new LinkedHashMap<>();
            Map<String, String> senders = new LinkedHashMap<>();

            for (SmsMessage part : parts) {
                if (part == null) continue;
                String sender = part.getDisplayOriginatingAddress();
                if (sender == null) sender = part.getOriginatingAddress();
                if (sender == null) continue;
                long when = part.getTimestampMillis();
                String key = sender + "#" + when;
                StringBuilder body = grouped.get(key);
                if (body == null) {
                    body = new StringBuilder();
                    grouped.put(key, body);
                    timestamps.put(key, when);
                    senders.put(key, sender);
                }
                String text = part.getMessageBody();
                if (text != null) body.append(text);
            }

            int enqueued = 0;
            for (Map.Entry<String, StringBuilder> entry : grouped.entrySet()) {
                String sender = senders.get(entry.getKey());
                String body = entry.getValue().toString();
                long receivedAt = timestamps.get(entry.getKey()) == null
                        ? System.currentTimeMillis()
                        : timestamps.get(entry.getKey());

                if (!GatewayConfig.isSenderAllowed(context, sender)) {
                    // Expéditeur hors liste blanche : rien n'est envoyé au serveur.
                    Log.i(TAG, "SMS ignoré (expéditeur non autorisé)");
                    continue;
                }
                if (SmsStore.enqueue(context, sender, body, receivedAt, false)) {
                    enqueued++;
                }
            }

            if (enqueued > 0) {
                SmsGatewayService.start(context, "sms");
            }
        } catch (Exception e) {
            Log.w(TAG, "Erreur de réception SMS", e);
        }
    }
}
