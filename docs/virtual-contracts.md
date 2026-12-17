# Contrats des matchs virtuels

Les nouveaux matchs virtuels durent exactement 300 secondes réelles et partent sur une grille UTC de 50 créneaux par journée : un coup d'envoi toutes les 1 728 000 ms (28 min 48 s), aligné sur minuit UTC. L'horloge affichée est un chrono `mm:ss` (`0:00` → `4:59`), puis `Terminé`. Un seul direct à la fois. La liste publique affiche au maximum 10 matchs à venir, plus le match en direct. Le moteur préprogramme 10 créneaux futurs. Les lignes virtuelles déjà engagées par un pari conservent leur affiche, leur créneau et leur durée lors de la transition.

## Vérification après déploiement

```bash
npm run test:virtual
node scripts/contract-virtual.mjs https://betting-plateform.netlify.app
```

Le script interroge `/api/matches/slim` puis `/api/matches/[id]` et vérifie :

- la taille du payload slim (< 500 Ko) et le plafond de 2 directs ;
- l'alignement des coups d'envoi sur la grille UTC de 50 créneaux par jour ;
- l'absence de doublons d'équipes en direct et de créneaux à venir expirés ;
- la présence de `finishedAt` sur les matchs terminés ;
- la cohérence de chaque réponse avec son propre `serverTime` : statut et minute dérivés de `startsAt`, jamais `upcoming` après le coup d'envoi ;
- l'accord entre le flux slim et la fiche détaillée (même match, même coup d'envoi, même statut, même score, marchés présents).

## Pourquoi la minute n'est pas comparée telle quelle entre les deux réponses

L'horloge virtuelle est un chrono réel : deux requêtes séparées de quelques secondes renvoient forcément des libellés différents (`0:03` puis `0:06`). Le contrat ne compare donc pas les deux libellés : il recalcule pour chaque réponse la minute attendue à partir de son `serverTime` et de `startsAt`, avec une tolérance de 1 seconde due à l'arrondi. Les statuts slim et fiche peuvent différer uniquement si une bascule légitime (0 s ou fin de la durée propre au match) tombe entre les deux `serverTime`. Un score divergent est confirmé par une seconde lecture du flux avant d'être signalé, car un but programmé peut tomber entre les deux requêtes.

## Règle d'API

`/api/matches/[id]` n'attend le tick que dans l'unique cas où le match virtuel demandé a dépassé son coup d'envoi sans avoir encore été basculé en direct (fenêtre de quelques secondes par minute). Le reste du temps, le moteur et les modèles restent hors du chemin de la réponse. L'hydratation des lignes projette de toute façon le statut `live` dès que le créneau UTC est ouvert, de sorte qu'aucune API ne serve « à venir » après `0:00`.
