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
- purge d'historique par ancienneté (jours).

Restent web uniquement (opérations destructives) : changement de
`DATABASE_URL`, transfert entre deux bases, téléchargement de sauvegarde.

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
| `EXPO_PUBLIC_API_URL` | URL de l'API (défaut `https://be-plateform.vercel.app`) |
| `EXPO_PUBLIC_ADMIN_EAS_PROJECT_ID` | projet EAS de l'app admin |
| `EXPO_PUBLIC_ADMIN_UPDATES_URL` | active l'OTA **uniquement** sur un canal dédié |

## 4. Sécurité

- Toutes les routes consommées (`/api/admin`, `/api/admin/sms-payments`,
  `/api/admin/database`, `/api/admin/settings`) vérifient `role = "admin"` côté
  serveur : le contrôle ne repose pas sur l'app.
- Aucun secret (ni `SMS_GATEWAY_SECRET`, ni `DATABASE_URL`) n'est embarqué dans
  le bundle : seuls des états dérivés (`gatewayConfigured`, hôte masqué) le sont.
- La validation manuelle d'un paiement SMS exige un motif de 3 caractères
  minimum, tracé dans `review_note`.
