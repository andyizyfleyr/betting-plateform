package com.pulse.smsgateway;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * Relance le service après un redémarrage du téléphone.
 * Sans cela, le relais resterait muet jusqu'à la prochaine ouverture de l'app.
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            Log.i("PulseSmsBoot", "Redémarrage détecté : relance du relais SMS");
            SmsGatewayService.start(context, "boot");
        }
    }
}
