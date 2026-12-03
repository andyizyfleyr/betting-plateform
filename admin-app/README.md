# PULSE ADMIN — Application Android d'administration

Application **exclusivement Android** (`platforms: ["android"]`) réservée aux
administrateurs : elle reprend les **11 sections de l'administration web**
(`src/app/(main)/admin/*`) sous forme native React Native, en consommant les
mêmes APIs Next.js.

| | App admin (`admin-app/`) | App joueur (`mobile/`) |
|---|---|---|
| Package Android | `app.pulsebets.admin` | `app.pulsebets.android` |
| Écran d'accueil | `/admin` (aucun écran joueur embarqué) | `/matchs` |
| OTA | **désactivé** par défaut (canal séparé obligatoire) | `/api/expo` canal `production` |
| Accès | compte `role = "admin"` uniquement | joueurs |

Les deux applications peuvent être installées côte à côte sur le même
téléphone : identifiants Android, runtimeVersion et canaux OTA distincts.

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
| Base de données | `/admin/database` | Base de données | ✅ (état, egress, archivage R2, purge ciblée) |
| Réglages | `/admin/settings` | Réglages | ✅ |

Restent **volontairement côté web** :

- le changement d'`DATABASE_URL` et le transfert entre deux bases
  (`/admin/database`, actions `test-target` / `transfer`) — opérations
  destructives qui n'ont pas leur place sur un téléphone ;
- la sauvegarde téléchargeable (`/api/admin/database/backup`).

## Démarrage

```bash
cd admin-app
npm install
npm run android          # Expo Go / appareil branché
```

Par défaut l'API visée est `https://be-plateform.vercel.app`. Pour une autre
cible :

```bash
EXPO_PUBLIC_API_URL=https://be-plateform.vercel.app npx expo start --android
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

## Configuration OTA

`updates.enabled = false` par défaut : l'app admin **ne partage jamais** le
canal OTA de l'app joueur (`/api/expo`), sinon elle recevrait un bundle joueur
incompatible. Pour activer des mises à jour OTA, il faut d'abord un canal
serveur dédié, puis :

```bash
EXPO_PUBLIC_ADMIN_UPDATES_URL=https://be-plateform.vercel.app/api/admin-expo
```

## Sécurité

- L'API `/api/admin*` renvoie `403` pour tout compte non administrateur ; l'app
  affiche alors « Accès réservé » et n'expose aucun écran joueur.
- Aucun secret n'est embarqué dans le bundle : uniquement l'URL publique de
  l'API.
- La biométrie (déverrouillage) et le mode « mot de passe » restent actifs
  comme dans l'app joueur.
