# Pulse SMS — application Android du téléphone marchand

> **Optionnel depuis l'intégration du relais SMS dans l'app admin** : le même
> module natif (permissions, `SmsReceiver`, `SmsGatewayService`, file, envoi
> signé, relecture de l'inbox) est embarqué dans `admin-app/` — les sources de
> `android-src/` y sont **dupliquées** (l'app admin doit builder seule sur EAS).
> Toute correction ici doit être reportée dans `admin-app/android-src/`.
> Cette application reste utile pour un téléphone dédié au marchand, sans accès
> au back-office.

Application Android (React Native / Expo) qui **lit les SMS de confirmation Mobile Money**
reçus sur la SIM du compte marchand et les transmet au serveur Pulse, signés.

> Ce canal ne dépend d'aucun agrégateur : le téléphone est la source de vérité.

## Ce que fait l'application

| Fonction | Détail |
| --- | --- |
| Réception SMS app fermée | `SmsReceiver` (BroadcastReceiver natif `SMS_RECEIVED`) |
| Service au premier plan | `SmsGatewayService`, notification permanente, cycle de 60 s |
| Démarrage automatique | `BootReceiver` sur `BOOT_COMPLETED` |
| Filtrage local | n'envoie **que** les SMS des expéditeurs de sa liste blanche |
| File d'attente hors ligne | file persistée (max 500), dédoublonnée par empreinte SHA-256 |
| Envois signés | HMAC-SHA256 `${timestamp}.${corps}` + en-têtes `x-pulse-*` |
| Relecture de la boîte SMS | bouton « Resynchroniser la boîte SMS » : relit l'inbox des 30 derniers jours (`READ_SMS`) et transmet les SMS arrivés app arrêtée |
| Écran simple | état du service, dernier envoi, file locale, boutons « Tester la connexion » et « Resynchroniser la boîte SMS » |

## Installation

```bash
cd sms-gateway
npm install

# Génère le projet Android avec le module natif (permissions, receiver, service)
npm run prebuild

# APK de test à installer directement sur le téléphone
npm run build:apk        # EAS Build (profil « apk »)
# ou, en local, avec le SDK Android installé :
npx expo run:android --variant release
```

`Expo Go` ne fonctionne **pas** : le récepteur SMS est un module natif.

## Configuration sur le téléphone

1. Ouvrir l'application → renseigner :
   - **Adresse du serveur** : `https://betting-plateform.netlify.app`
   - **Secret partagé** : la valeur exacte de `SMS_GATEWAY_SECRET` sur Vercel
   - **Identifiant** : généré automatiquement (`PHONE-XXXXXXXX`), modifiable
   - **Expéditeurs autorisés** : noms exacts affichés par la messagerie
     (ex. `Moov Money`, `MTN MoMo`, `Celtiis Cash`)
2. Autoriser les SMS : l'application ouvre elle-même le dialogue Android
   (« Autoriser Pulse SMS à envoyer et consulter les SMS ») au premier lancement.
   S'il a été refusé, la ligne **Réception des SMS** passe au rouge → bouton
   **Autoriser** (ou « Ouvrir » pour les réglages système). Sans cette permission
   l'application ne capte **aucun** SMS, même si le service tourne.
3. Appuyer sur **Batterie sans restriction** → « Autoriser ».
4. Appuyer sur **Tester la connexion** : le serveur doit répondre et l'admin
   afficher le téléphone « En ligne ».
5. Après un téléphone éteint, un « arrêt forcé » ou une permission refusée, appuyer sur
   **Resynchroniser la boîte SMS** : l'application relit les SMS des 30 derniers jours et
   transmet ceux qui n'étaient jamais partis (les doublons sont ignorés par le serveur).

## Sécurité

- Le secret HMAC est stocké dans `expo-secure-store` (Keystore Android) et dans
  les préférences privées de l'application pour le service natif.
- Toutes les requêtes passent en HTTPS strict (`cleartextTrafficPermitted=false`).
- Un SMS d'un expéditeur inconnu n'est **jamais** transmis.
- Le serveur refuse tout envoi dont l'horodatage s'écarte de plus de 5 minutes.

## Dépannage

| Symptôme | Cause probable |
| --- | --- |
| « En ligne » jamais affiché | secret différent de `SMS_GATEWAY_SECRET`, ou horloge du téléphone décalée |
| SMS absents de l'admin | expéditeur non listé, ou permission SMS refusée (ligne rouge → **Autoriser**) |
| SMS arrivé téléphone éteint | appuyer sur « Resynchroniser la boîte SMS » (relit 30 jours d'inbox) |
| File locale qui grossit | pas de réseau, ou réponse 401/503 du serveur (voir « Dernière erreur ») |
| Service arrêté après quelques heures | optimisation de batterie encore active (bouton « Batterie sans restriction ») |
