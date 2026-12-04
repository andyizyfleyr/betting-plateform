# Notifications push — application Pulse Admin

L'app admin possède **son propre pipeline push**, totalement séparé de l'app joueur.

| | App joueur | App admin |
|---|---|---|
| Table appareils | `push_devices` | `admin_push_devices` |
| File d'envoi | `push_outbox` | `admin_push_outbox` |
| Route d'inscription | `POST /api/push-devices` | `POST /api/admin/push` |
| Réglages qui filtrent | préférences joueur + réglages admin | aucun filtre joueur |
| Canal Android | `default` | `admin-alerts` |

Conséquence : un téléphone admin **ne reçoit jamais** les notifications de paris, et
désactiver les notifications joueur ne coupe **jamais** les alertes d'exploitation.

## Alertes envoyées

| Événement | Déclencheur | Clé (anti-doublon) |
|---|---|---|
| `sms:review:<id>` | dépôt SMS au statut `review` (validation manuelle) | par paiement |
| `sms:gateway:<device>:offline:<YYYYMMDDHH>` | dernier heartbeat > 5 min (et < 6 h) | par appareil et par heure |
| `admin:test:<ts>` | bouton « Envoyer un test » | unique |

Le balayage tourne :

1. dans `/api/cron/tick` (modes light et complet) ;
2. à chaque `GET /api/admin/push` ;
3. à chaque ouverture de l'onglet SMS (`GET /api/admin/sms-payments`) ;
4. **à chaque heartbeat de la passerelle SMS** (~1 min) — c'est le déclencheur
   nominal des dépôts à valider ;
5. **sur le flux public des matchs**, throttlé à 2 minutes : filet de sécurité
   quand la passerelle est muette (le cas qu'on veut justement détecter).

Ces deux derniers points rendent les alertes indépendantes d'un cron externe —
le workflow GitHub historique de heartbeat n'est plus opérationnel.

## État validé le 2026-12-04

| Élément | Valeur |
|---|---|
| APK | profil `apk`, commit `5259076`, fingerprint `29862c8` (google-services inclus) |
| OTA | `447b49cb-973f-4553-a653-29dad32897f0` |
| Serveur | `fcmConfigured: true`, `fcmSource: FCM_SERVICE_ACCOUNT_JSON` |
| Test réel | notification « Pulse Admin · test » reçue sur le téléphone ✔ |

## Routes serveur

| Route | Rôle |
|---|---|
| `GET /api/admin/push` | état (appareils, file, dernier envoi) + balayage |
| `POST /api/admin/push` | enregistre `{ token, platform }` |
| `DELETE /api/admin/push` | oublie l'appareil |
| `POST /api/admin/push/test` | envoie un test immédiat |

Toutes exigent une session dont `app_user.role = 'admin'`.

## Transport : FCM en direct (clé Firebase déjà fournie)

Le serveur peut envoyer **directement à FCM HTTP v1**, sans passer par les
identifiants FCM du projet Expo. Il suffit de la clé de service Firebase déjà
utilisée par Pulse Bet, dans une variable d'environnement Vercel :

```
FCM_SERVICE_ACCOUNT_JSON = { "type": "service_account", "project_id": "...",
  "client_email": "...", "private_key": "-----BEGIN PRIVATE KEY-----\n..." }
```

- présent → les jetons **Firebase bruts** (obtenus par l'app) sont servis par FCM ;
- absent → les jetons Firebase restent en file, et les jetons **Expo** éventuels
  partent par `exp.host`.

L'app demande d'abord un jeton Firebase (`getDevicePushTokenAsync`), et ne
retombe sur un jeton Expo que si Firebase n'est pas disponible.

### Ce qu'aucune clé ne remplace

Le téléphone doit connaître la configuration Firebase de **son** paquet
(`app.pulsebets.admin`) : sans `google-services.json` dans le build, Android ne
génère aucun jeton. Une seule reconstruction est donc nécessaire.

## Prérequis Android : Firebase (FCM)

`expo-notifications` est déjà compilé dans l'APK, **mais** Android exige des
identifiants Firebase pour obtenir un jeton push. Sans eux, l'app affiche :
« Push Android non configuré : le fichier Firebase (google-services.json) et la
clé FCM V1 doivent être ajoutés au projet Expo ».

Mise en place (une seule fois, ~5 min) :

1. **Firebase** — console.firebase.google.com → projet existant (celui de Pulse Bet)
   ou nouveau → *Ajouter une application* → **Android**, package
   `app.pulsebets.admin`.
2. **Clé FCM V1** — ⚙ *Paramètres du projet* → *Comptes de service* →
   *Générer une nouvelle clé privée* (JSON).
3. **Expo** — expo.dev → `pulseadmin-android` → *Credentials* → *Android* →
   **FCM V1 service account key** → coller le JSON.
4. **Reconstruire l'APK** — *Builds → Build from GitHub*, ref `main`, profil `apk`.
   EAS injecte `google-services.json` à partir de la clé FCM V1.
5. Ouvrir l'app → onglet **Paiement SMS** → carte **Alertes push administrateur** →
   *Activer sur cet appareil* → *Envoyer un test*.

Si EAS n'injecte pas le fichier, télécharger `google-services.json` depuis
Firebase, le déposer dans `admin-app/` et ajouter dans `app.json` :

```json
"android": { "googleServicesFile": "./google-services.json" }
```

puis relancer un build.

## Vérifier que la clé est bien prise en compte

```
GET /api/admin/push            → { devices, pending, lastSentAt, fcmConfigured }
```

`fcmConfigured: true` signifie que le serveur a lu `FCM_SERVICE_ACCOUNT_JSON` et
signe déjà ses jetons OAuth. `false` : la variable est absente ou le JSON est
invalide (les logs Vercel affichent `[fcm] FCM_SERVICE_ACCOUNT_JSON illisible`).

## Vérifications

```bash
# jetons enregistrés
psql "$DATABASE_URL" -c "select platform, created_at, updated_at from admin_push_devices"

# file et historique
psql "$DATABASE_URL" -c "select id, event_key, sent_at, attempts from admin_push_outbox order by id desc limit 10"
```

Un jeton qui renvoie `DeviceNotRegistered` est supprimé automatiquement de
`admin_push_devices` — l'appareil devra réactiver les alertes après réinstallation.
