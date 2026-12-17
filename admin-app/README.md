# PULSE ADMIN — Application Android d'administration

Application **exclusivement Android** (`platforms: ["android"]`) réservée aux
administrateurs : elle reprend les **11 sections de l'administration web**
(`src/app/(main)/admin/*`) sous forme native React Native, en consommant les
mêmes APIs Next.js.

| | App admin (`admin-app/`) | App joueur (`mobile/`) |
|---|---|---|
| Package Android | `app.pulsebets.admin` | `app.pulsebets.android` |
| Écran d'accueil | `/admin` (aucun écran joueur embarqué) | `/matchs` |
| OTA | `/api/admin-expo` (canal `admin`, runtimeVersion dédié) | `/api/expo` canal `production` |
| Accès | compte `role = "admin"` uniquement | joueurs |

Les deux applications peuvent être installées côte à côte sur le même
téléphone : identifiants Android, runtimeVersion et canaux OTA distincts.

## Relais SMS intégré (remplace « Pulse SMS »)

L'app admin embarque le **module natif du relais SMS** (mêmes sources Java que
`sms-gateway/android-src/`, copiées dans `android-src/` et installées par
`plugins/with-sms-gateway.js`). Le téléphone qui reçoit les SMS Mobile Money
n'a donc plus besoin d'une troisième application :

| Élément | Détail |
| --- | --- |
| Réception | `SmsReceiver` (`SMS_RECEIVED`, app fermée comprise) |
| File locale + envoi signé | `SmsStore` + `Uploader` (HMAC SHA-256, file de 500) |
| Service permanent | `SmsGatewayService` (foreground, relancé au démarrage) |
| Relecture de l'inbox | bouton **Resynchroniser la boîte SMS** (30 derniers jours) |
| Réglages | stockés dans `expo-secure-store` + préférences privées de l'app |

Configuration (une seule fois) : onglet **Paiement SMS** → carte « Relais SMS de
ce téléphone » → adresse du serveur (préremplie), `SMS_GATEWAY_SECRET`,
identifiant `PHONE-XXXXXXXX`, expéditeurs autorisés → *Enregistrer et démarrer*.
Android demande alors l'autorisation SMS : acceptez, puis lancez une
resynchronisation pour récupérer les SMS déjà reçus.

⚠️ Le module est **natif** : il n'existe qu'à partir de l'APK `1.1.0 (2)` /
runtime `pulse-admin-sdk52-v2`. Sur une version antérieure, la carte affiche
« module indisponible ». Les deux apps peuvent tourner en même temps sur le même
téléphone : le serveur dédoublonne (empreinte du SMS + référence de transfert).

## Parité avec l'administration web

| Section web | Route web | Onglet natif | État |
|---|---|---|---|
| Synthèse | `/admin/dashboard` | Synthèse | ✅ |
| Scores prévus | `/admin/forecasts` | Scores prévus | ✅ |
| Matchs | `/admin/matches` | Matchs | ✅ |
| IA & ML | `/admin/ml` | IA & ML | ✅ |
| Pronostics | `/admin/questions` | Pronostics | ✅ |
| Joueurs | `/admin/users` | Joueurs | ✅ |
| Paris | `/admin/bets` | Paris | ✅ |
| Finance (dépôts/retraits) | `/admin/deposits` | Finance | ✅ |
| Paiement SMS | `/admin/sms-payments` | Paiement SMS | ✅ (état du canal, téléphone marchand, validation/rejet motivé, boîte SMS) |
| Base de données | `/admin/database` | Base de données | ✅ (état, egress, archivage R2, purge ciblée, **sauvegarde .sql**, **transfert entre bases**, **bascule DATABASE_URL + redéploiement**) |
| Réglages | `/admin/settings` | Réglages | ✅ |

Tout l'admin web est donc disponible sur le téléphone. Les trois opérations
sensibles ont leurs garde-fous côté app **et** côté serveur :

| Opération | Garde-fou |
|---|---|
| Sauvegarde `.sql` | fichier écrit dans le cache puis partagé (Drive, e-mail…) ; aucun secret dans le fichier |
| Transfert entre bases | URL jamais persistée, test de connexion préalable, case « vider la cible » explicite, résultats table par table |
| Bascule `DATABASE_URL` | connexion testée avant écriture, confirmation textuelle `DATABASE_URL`, redéploiement automatique, hôte seul renvoyé à l'app (jamais l'URL) |

## Démarrage

```bash
cd admin-app
npm install
npm run android          # Expo Go / appareil branché
```

Par défaut l'API visée est `https://betting-plateform.netlify.app`. Pour une autre
cible :

```bash
EXPO_PUBLIC_API_URL=https://betting-plateform.netlify.app npx expo start --android
```

## Build APK (EAS)

```bash
cd admin-app
npm run prebuild         # génère android/ (gitignoré)
npm run build:apk        # profil EAS « apk »
```

Le projet EAS doit être créé une première fois (`npx eas init`) puis son
identifiant exporté dans `EXPO_PUBLIC_ADMIN_EAS_PROJECT_ID` (ou laissé à
`eas-link-project.js`, qui le lit depuis l'environnement du build).

## Builder l'APK sans la file d'attente EAS

| Solution | Compte | File | Signature |
| --- | --- | --- | --- |
| **GitHub Actions** (`.github/workflows/admin-apk.yml`) | dépôt GitHub | aucune | debug, ou keystore EAS via secrets |
| Bitrise / CircleCI | compte gratuit | courte | keystore à importer |
| Machine locale (Android Studio + JDK 17) | aucun | aucune | debug par défaut |

### GitHub Actions (recommandé)

Actions → **APK Pulse Admin (manuel)** → *Run workflow* → APK dans les artifacts du run (~12 min).
Déclenchement manuel uniquement : aucun build ne part sur un push.

Pour que l'APK s'installe **par-dessus** l'app existante, ajoutez ces secrets au dépôt
(Settings → Secrets and variables → Actions) :

| Secret | Contenu |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 keystore.jks` du keystore EAS (`npx eas-cli credentials -p android` → *Download existing keystore*) |
| `ANDROID_KEYSTORE_PASSWORD` | mot de passe du keystore |
| `ANDROID_KEY_ALIAS` | alias de la clé |
| `ANDROID_KEY_PASSWORD` | mot de passe de la clé |

Sans ces secrets, l'APK est signé en debug : **désinstallez l'ancienne app** avant de
l'installer (session admin à ressaisir, le relais se reconfigure en une fois).

### Machine locale

```bash
cd admin-app && npm ci
npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease   # Windows : gradlew.bat assembleRelease
# → app/build/outputs/apk/release/app-release.apk
```

Prérequis : JDK 17 et Android SDK (Android Studio). Le workflow GitHub fait exactement
ces étapes, avec en plus un contrôle que `RECEIVE_SMS` / `READ_SMS` sont bien présents
dans l'APK produit.

## OTA (mises à jour sans réinstallation)

L'OTA est **activé** et pointe sur le canal dédié `/api/admin-expo` (jamais
`/api/expo`, réservé à l'app joueur) :

| Élément | Valeur |
|---|---|
| URL OTA | `https://betting-plateform.netlify.app/api/admin-expo` |
| Projet EAS | `pulseadmin-android` · `50f060f9-1590-483a-810b-61770a24146c` (owner `andyizyfleur`) |
| runtimeVersion | `pulse-admin-sdk52-v1` |
| Canal (`expo-channel-name`) | `admin` |
| Vérification | `ON_LOAD` (à chaque démarrage) |

Publier une mise à jour (depuis `admin-app/`) :

```bash
node scripts/export-admin-ota.js   # bundle + public/admin-expo/ + src/lib/admin-expo-meta.json
git add ../public/admin-expo ../src/lib/admin-expo-meta.json && git commit -m "OTA admin" && git push
```

Après le déploiement Vercel, l'app installée télécharge la mise à jour au
prochain lancement. Contrôle du canal : ouvrir
`https://betting-plateform.netlify.app/api/admin-expo` dans un navigateur.

Un APK d'un autre `runtimeVersion` (app joueur incluse) reçoit `204 no-update` :
aucun mélange de bundles n'est possible.

Pour viser un autre canal (préversion), `EXPO_PUBLIC_ADMIN_UPDATES_URL`.

## Sécurité

- L'API `/api/admin*` renvoie `403` pour tout compte non administrateur ; l'app
  affiche alors « Accès réservé » et n'expose aucun écran joueur.
- Aucun secret n'est embarqué dans le bundle : uniquement l'URL publique de
  l'API. Le `SMS_GATEWAY_SECRET` du relais est saisi par l'administrateur et
  stocké dans le `SecureStore` du téléphone (jamais dans le JS publié).
- La bascule `DATABASE_URL` exige `VERCEL_TOKEN` côté serveur (token Vercel
  limité au projet `be-plateform`, accès production). Sans ce token, l'app
  affiche « Vercel non connecté » et la bascule reste manuelle dans Vercel.
- La biométrie (déverrouillage) et le mode « mot de passe » restent actifs
  comme dans l'app joueur.

## Premier APK (build EAS reussi)

| Element | Valeur |
|---|---|
| Date | 2026-12-04 |
| Plateforme | Android · profil `apk` (`buildType: apk`, distribution interne) |
| Commit | `68d23bc` (merge PR #279, tip de `main`) |
| Runtime version | `pulse-admin-sdk52-v1` |
| Version | `1.0.0 (1)` |
| Fingerprint | `6f04088` |
| Canal OTA servi | `/api/admin-expo` · update `e8be7517-4ff6-4add-a546-cd2ad48d5452` |

Le keystore est gere par EAS (« Generate new keystore › » au premier build) : ne pas le
regenerer, sinon les mises a jour de l'APK exigent une desinstallation.

Mise a jour OTA sans recompilation :

```bash
cd admin-app && node scripts/export-admin-ota.js
```

(ecrit `public/admin-expo/` + `src/lib/admin-expo-meta.json`, puis commit/deploy)
