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
3. à chaque ouverture de l'onglet SMS (`GET /api/admin/sms-payments`), en tâche de fond.

Ainsi les alertes partent même si le déclencheur planifié est indisponible.

## Routes serveur

| Route | Rôle |
|---|---|
| `GET /api/admin/push` | état (appareils, file, dernier envoi) + balayage |
| `POST /api/admin/push` | enregistre `{ token, platform }` |
| `DELETE /api/admin/push` | oublie l'appareil |
| `POST /api/admin/push/test` | envoie un test immédiat |

Toutes exigent une session dont `app_user.role = 'admin'`.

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

## Vérifications

```bash
# jetons enregistrés
psql "$DATABASE_URL" -c "select platform, created_at, updated_at from admin_push_devices"

# file et historique
psql "$DATABASE_URL" -c "select id, event_key, sent_at, attempts from admin_push_outbox order by id desc limit 10"
```

Un jeton qui renvoie `DeviceNotRegistered` est supprimé automatiquement de
`admin_push_devices` — l'appareil devra réactiver les alertes après réinstallation.
