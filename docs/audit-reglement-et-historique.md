# Audit ciblé : règlement anticipé et historique

## Périmètre et méthode

Audit du code des paris sportifs simples et sélections de combinés, réels (`manual`) et virtuels, de leur règlement anticipé et du règlement final sur score. Pas d'accès aux tickets de production dans cet environnement : aucun nombre de clients ou de paris affectés ne peut être affirmé. Aucune écriture ni correction automatique de ticket historique n'a été faite. Les règles contractuelles du bookmaker, la source officielle des résultats, les cas d'abandon/report et les conventions applicables restent à confirmer ; cet audit compare les décisions à la sémantique actuelle du code et ne prouve pas leur conformité réglementaire ou contractuelle.

## Résultats

| Constat | Gravité | Preuve et correction |
| --- | --- | --- |
| `result_btts` et `dc_btts` : une sélection `_no` pouvait être marquée perdante dès que les deux équipes avaient marqué et que le résultat provisoire correspondait. | Critique : un score futur peut inverser le résultat et les deux chemins simple/combiné utilisent ce moteur. | Par exemple `result_btts/home_no` perdait dès 2–1, mais gagne selon la règle actuelle si le match finit 2–2. Les six variantes `_no` restent désormais en attente du résultat final. |
| `score_exact/other` pouvait être gagné dès 4 buts pour une équipe. | Critique : la grille comporte tous les scores de 0–0 à 5–5 ; cela pouvait créditer prématurément des simples et classer des sélections de combiné. | À 4–0 ou 5–0, `other` n'est pas acquis ; il ne l'est que si une équipe atteint au moins 6 buts. |
| Un score persistant absent ou invalide pouvait être remplacé par zéro lors du règlement. | Critique : risque d'inventer un score ou un premier but en direct, ou de régler un match terminé comme 0–0. | Le règlement simple, y compris le traitement par lot des matchs terminés, et les sélections de combiné restent en attente d'un score valide. Une annulation explicite `VOIDED` reste remboursable sans score. |
| Totaux de première période et totaux entiers au règlement anticipé. | Délai, pas erreur de push démontrée. | Le parseur anticipé ne reconnaît actuellement que les clés décimales (par ex. `ht_ou_1_5_over`) et laisse les entiers (`ht_ou_1_over`) en attente ; le règlement final contient une règle de remboursement sur égalité. Ne pas interpréter cette attente comme une perte ni modifier les conventions historiques sans examen. |
| Handicap asiatique fractionné. | Important, non résolu. | Les lignes quarts fournisseur ont été retirées des nouvelles offres ; la présence éventuelle de tickets historiques et leur règlement simple/combiné doivent être examinés individuellement. Le sens du handicap live fournisseur reste non confirmé. |
| Marchés temporels virtuels anciens. | Important, non résolu. | Des clés historiques ont pu être réglées par des versions différentes des bornes temporelles. Reconstituer version, affichage, chronologie et règle du ticket avant toute action. |

Les deux premières anomalies existaient déjà dans le code visible à la racine d'historique disponible (`02f9181`) ; cela ne prouve ni la date de première mise en production ni l'existence de tickets réellement affectés. Les correctifs modifient le traitement à venir des tickets encore en attente, sans rouvrir ni recalculer les tickets déjà réglés ou encaissés.

## Tests reproductibles

- `npx tsx scripts/test-early-settlement-audit.ts` : pour 14 familles, compare chaque décision anticipée produite à des scores finaux accessibles, sur les moteurs réel et virtuel. 124 528 comparaisons lors de l'audit ; exploration finie, pas preuve exhaustive de tous les marchés, chronologies ou incidents.
- `npx tsx scripts/test-early-settlement-periods.ts` : 6 448 comparaisons de scores possibles de mi-temps et de fin pour quatre familles réelles et virtuelles, avec chronologies synthétiques complètes.
- `npx tsx scripts/test-early-settlement-routes.ts` : exécute les fonctions réellement appelées par un pari simple et par une sélection de combiné, y compris scores manquants, invalides et annulation explicite.
- `node --import tsx scripts/test-settlement-missing-score.cjs` : base PGlite locale, règlement en lot ; score absent laissé en attente, score valide réglé et annulation explicite remboursée. Aucun accès à la production.
- `node scripts/test-early-settlement-audit-sql.cjs` : vérifie la requête d'inventaire ci-dessous sur une base locale synthétique.

## Revue historique en lecture seule

`scripts/audit-early-settlement-candidates.sql` est une requête **agrégée et en lecture seule** destinée à être exécutée par un opérateur habilité sur une copie cohérente ou une connexion PostgreSQL de production en lecture seule. Elle classe uniquement les trois familles concernées, sépare simples/sélections de combinés et source réelle/virtuelle, et ne renvoie ni identité utilisateur, ni mise, ni solde. Elle signale les statuts différents du résultat calculé avec le score actuellement stocké, ainsi que les dates compatibles avec un règlement avant la fin. Elle ne modifie ni compte, ni ticket, ni solde. Elle peut dépasser son délai sur une grande base ; privilégier un instantané et contrôler la charge.

**Un résultat divergent est un candidat, pas une preuve ni un montant à payer.** Les matchs supprimés, scores corrigés, annulations, rachats, règles applicables à la date du pari, données manquantes et sélection de combiné déjà classée peuvent rendre la comparaison incomplète. La date d'un combiné est celle du ticket, non celle de chaque sélection. À l'inverse, un résultat concordant ne prouve pas l'absence d'un règlement anticipé injustifié. Les données individuelles et le grand livre doivent être examinés de façon sécurisée par les personnes habilitées ; toute régularisation nécessite sa propre validation et sa traçabilité, jamais l'exécution automatique de cette requête.

La requête n'a pas été exécutée contre la production : le connecteur de déploiement disponible ne fournit pas d'accès SQL à la base et aucun accès base de données n'est configuré dans cet espace. Les règles fournisseur et la revue individuelle des tickets restent donc ouvertes.
