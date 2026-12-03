# Neon — relevés de consommation (plan Free)

Relevés faits à la main depuis **Neon Console → projet `pulsebet` → Monitoring / Usage**.
À comparer d'un relevé à l'autre pour savoir si un changement de code a réellement
fait baisser le transfert réseau.

Rappel des quotas Free : **100 CU-heures/mois**, **1 Go de stockage/projet** (20 Go cumulés),
**5 Go de transfert réseau/projet/mois**. Projet : AWS US East 2 (Ohio), PostgreSQL 18,
compute 0,25 ↔ 2 CU, rétention d'historique 6 h, scale-to-zero après 5 min.

## Relevé n°1 — 03/12/2026

| Champ | Valeur affichée |
|---|---|
| Date et heure de la capture | **03/12/2026, 17:59** (horloge de l'écran) ≈ **17 h 00 UTC** |
| Période de facturation | **depuis le 1er décembre 2026** → ~65 h écoulées |
| Compute | **0,46 CU-h** |
| Stockage | **34,03 MB** |
| Historique (WAL, 6 h) | **8,45 MB** |
| **Transfert réseau** | **3,95 MB** |
| Stockage objet Neon | 0 kB |
| Branches | 1 (`production`) |

### Projection sur le mois

| Poste | Mesuré (65 h) | Extrapolé / mois | Part du quota |
|---|---|---|---|
| Transfert réseau | 3,95 MB | **≈ 44 MB** | **0,9 % de 5 Go** |
| Compute | 0,46 CU-h | ≈ 5,2 CU-h | 5 % de 100 CU-h |
| Stockage | 34,03 MB | stable (archivage R2 actif) | 3,4 % de 1 Go |

À ce rythme, le quota de 5 Go de transfert serait atteint en **~110 mois**.

**Réserve importante** : ces 3,95 MB couvrent le 1er, le 2 et le 3 décembre — c'est-à-dire
**avant** les deux déploiements d'optimisation du 03/12 (PR #269 vers 16 h 19 UTC et
PR #270 vers 16 h 52 UTC). Le relevé n°2 donnera donc la vraie vitesse « après ».

### Relevé n°2 — à faire dans 24 à 48 h

Comparer avec :

```
Transfert réseau attendu : < 44 MB  (idéalement 15–25 MB)
Compute attendu         : < 0,9 CU-h sur la période de 48 h
```

Pour savoir **quelle route** coûte, ouvrir Admin → Base de données → « Transfert réseau par
route » : la colonne « /h » donne le débit de chaque route pour l'instance courante, et la
projection mensuelle se compare directement au relevé Neon.

Si le transfert dépasse ~150 MB sur ces 48 h, c'est que le trafic réel est plus élevé que
l'estimation : prochain levier = ne réconcilier que les matchs en direct + la fenêtre
proche (voir `docs/egress-neon.md`).

## Historique des optimisations appliquées

| Date | Changement | Effet attendu |
|---|---|---|
| 03/12/2026 | PR #269 : TTL 30–60 s, projection légère, plus de `SELECT *`, `markets` plus écrit par le moteur | −85 % de lectures SQL |
| 03/12/2026 | PR #270 : panneau admin en cache 10 s / IA 60 s, historique 30 s, compaction des matchs > 120 j | −70 % sur les deux plus gros postes |
