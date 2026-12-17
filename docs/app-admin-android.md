# Application Android d'administration (`admin-app/`)

Application Android dédiée aux administrateurs, **reproduisant l'administration
web** (11 sections) en React Native, sans embarquer aucun écran joueur.

> Distincte de l'app joueur (`mobile/`) et de l'app gateway (`sms-gateway/`).
> Les trois peuvent être installées en même temps sur le même téléphone.

## 1. Pourquoi une app séparée

| Contrainte | Décision |
|---|---|
| L'app joueur ne doit pas être modifiée | `mobile/` reste intact ; `admin-app/` est un nouveau dossier |
| Un admin ne doit pas voir l'interface joueur | aucune route joueur embarquée, garde « Accès réservé » |
| Ne pas recevoir les bundles OTA de l'app joueur | `updates.enabled = false` par défaut, `runtimeVersion` propre |
| Installable à côté de l'app joueur | package Android `app.pulsebets.admin` |

Le socle (contexte applicatif, client HTTP, thème, formatage, biométrie) est
repris de `mobile/src/` : mêmes composants, mêmes couleurs, mêmes parcours que
l'app déjà éprouvée. Seuls l'entrée (`App.tsx`, `app/`) et deux écrans sont
nouveaux.

## 2. Couverture

| Section web | Onglet natif | Nouveauté |
|---|---|---|
| Synthèse, Scores prévus, Matchs, IA & ML, Pronostics, Joueurs, Paris, Finance, Réglages | identiques à l'app mobile existante | — |
| **Paiement SMS** (`/admin/sms-payments`) | `Paiement SMS` | **nouveau** (`src/components/admin-sms-tab.tsx`) |
| **Base de données** (`/admin/database`) | `Base de données` | **nouveau** (`src/components/admin-database-tab.tsx`) |

### Onglet « Paiement SMS »

- état du canal : **armé / non armé** (`SMS_GATEWAY_SECRET`), fenêtre, limites ;
- numéros marchands et codes USSD par opérateur ;
- téléphone gateway : version, batterie, dernier SMS, **alerte > 5 min** ;
- statistiques du jour : crédits, montant local, demandes en attente, SMS non reconnus ;
- demandes ouvertes : **valider / rejeter avec motif obligatoire** ;
- historique des paiements clôturés avec motif de revue ;
- boîte SMS reçus, filtre « non reconnus ».

### Onglet « Base de données »

- base active (hôte, serveur, pooler, taille, tables, lignes) ;
- **compteur d'egress** : octets depuis le démarrage, estimation mensuelle,
  jauge sur les **5 Go/mois** de Neon Free, 5 routes les plus consommatrices,
  remise à zéro ;
- **archivage R2** : dernier passage (date, déclencheur, lignes supprimées,
  rétention) et bouton « Archiver maintenant » ;
- tables triées par taille, purge d'une table avec **confirmation par saisie du
  nom exact** ;
- purge d'historique par ancienneté (jours) ;
- **sauvegarde complète `.sql`** téléchargée puis partagée via Android ;
- **autre base de données** : test de connexion, sens `push`/`pull`, option
  « vider la cible avant copie », résultat table par table ;
- **changement de `DATABASE_URL` (production)** : test de connexion, écriture
  de la variable Vercel, puis **redéploiement automatique** (une instance
  serverless ne peut pas changer de base à chaud).

### Pourquoi passer par l'API Vercel pour la bascule

Une fonction serverless ne voit que les variables de son déploiement : changer
l'URL dans le processus courant ne toucherait que l'instance ayant traité la
requête. La bascule fiable est donc « variable Vercel + nouveau déploiement ».

| Élément | Valeur |
|---|---|
| Action API | `POST /api/admin/database` · `switch-database` puis `redeploy` |
| Prérequis serveur | `VERCEL_TOKEN` (projet `be-plateform`, accès production) |
| Confirmation | saisie exacte de `DATABASE_URL` dans l'app |
| Retour à l'app | hôte précédent → nouvel hôte, id du déploiement, jamais l'URL |
| Si token absent | `503 VERCEL_TOKEN_MISSING`, bascule manuelle dans Vercel |

## 3bis. OTA (mises à jour sans réinstallation)

| Élément | Valeur |
|---|---|
| URL | `https://betting-plateform.netlify.app/api/admin-expo` |
| Route | `src/app/api/admin-expo/route.ts` |
| Meta | `src/lib/admin-expo-meta.json` (généré) |
| Bundle | `public/admin-expo/AppEntry-*.hbc` |
| runtimeVersion | `pulse-admin-sdk52-v1` |
| Canal | `admin` |

Publication :

```bash
cd admin-app && node scripts/export-admin-ota.js
```

La route répond au protocole `expo-updates` (JSON, multipart v1, `204 no-update`
si `expo-current-update-id` est déjà à jour) et affiche une page de contrôle dans
un navigateur. Un binaire d'un autre `runtimeVersion` — app joueur comprise —
reçoit systématiquement `204` : aucun bundle ne peut être mélangé.

## 3. Installation & build

```bash
cd admin-app
npm install
npm run android          # Expo Go / appareil branché
npm run typecheck
npm run prebuild && npm run build:apk   # APK EAS (profil « apk »)
```

Variables utiles :

| Variable | Effet |
|---|---|
| `EXPO_PUBLIC_API_URL` | URL de l'API (défaut `https://betting-plateform.netlify.app`) |
| `EXPO_PUBLIC_ADMIN_EAS_PROJECT_ID` | projet EAS de l'app admin |
| `EXPO_PUBLIC_ADMIN_UPDATES_URL` | cible un autre canal OTA (défaut : `/api/admin-expo`) |

## 4. Sécurité

- Toutes les routes consommées (`/api/admin`, `/api/admin/sms-payments`,
  `/api/admin/database`, `/api/admin/settings`) vérifient `role = "admin"` côté
  serveur : le contrôle ne repose pas sur l'app.
- Aucun secret (ni `SMS_GATEWAY_SECRET`, ni `DATABASE_URL`) n'est embarqué dans
  le bundle : seuls des états dérivés (`gatewayConfigured`, hôte masqué) le sont.
- La validation manuelle d'un paiement SMS exige un motif de 3 caractères
  minimum, tracé dans `review_note`.
