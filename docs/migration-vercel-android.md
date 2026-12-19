# Migration de Netlify vers Vercel

L'origine prévue pour le site et les nouvelles versions des applications est `https://be-plateform.vercel.app`. Les nouvelles compilations Android utilisent `/api/expo` pour l'application client et `/api/admin-expo` pour l'application admin sur cette origine.

## Appareils déjà installés

L'URL Expo Updates est intégrée à la configuration native des APK existants. Modifier `app.json` ou publier un bundle sur Vercel ne change pas à lui seul l'URL native des APK déjà installés. Pour une migration durable, compiler puis distribuer de nouveaux APK client et admin avec les mêmes identifiants d'application et une signature compatible avec les versions installées. Vérifier la mise à niveau et les mises à jour OTA sur des appareils réels avant de retirer l'ancien service. Si la signature diffère, Android peut refuser la mise à niveau ; désinstaller une application peut effacer ses données locales.

Un appareil peut continuer à interroger l'ancien serveur OTA avant l'installation du nouvel APK, même si du code JavaScript mis à jour pointe déjà vers Vercel. Conserver temporairement l'ancien service si nécessaire pour ne pas couper les appareils non migrés ; ne pas le supprimer sans confirmation du propriétaire.

## Configuration externe à vérifier

- Les variables de build `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_UPDATES_URL`, `EXPO_PUBLIC_ADMIN_UPDATES_URL` et les profils EAS ou Codemagic peuvent remplacer les valeurs du dépôt.
- La variable GitHub Actions `PULSE_ORIGIN`, si elle est définie, remplace les valeurs par défaut des workflows.
- Sur Vercel, vérifier l'origine publique, la base de données, les secrets, les tâches planifiées et les intégrations nécessaires avant de couper l'ancien hébergement. Ne pas copier de secrets dans le dépôt.
- Vérifier les paramètres et la connectivité du relais SMS et le Worker temps réel après déploiement. Le relais SMS existant peut posséder une URL enregistrée localement qui ne change pas avec le code.
- Vérifier le manifeste OTA et le bundle effectivement servis par Vercel, puis le téléchargement et l'exécution sur les deux applications ; la publication du bundle seule ne prouve pas sa réception.
