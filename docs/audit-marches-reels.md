# Audit des marchés réels — état initial et limites

Cet inventaire est une photographie du catalogue statique `marketCatalog()` du projet, pas une liste des marchés disponibles chez le fournisseur. Les clés ci-dessous ne prouvent ni leur couverture, ni la justesse de leur cotation, de leur règlement ou de leurs règles chez le bookmaker. Les lignes dynamiques et sous-jeux publiés par le fournisseur ne sont pas nécessairement exhaustifs dans ce catalogue. Les matchs virtuels ne sont pas l'objet de cette modification.

## Vérifications et risques

L'audit ciblé du règlement anticipé et la procédure de revue historique sont détaillés dans [`audit-reglement-et-historique.md`](audit-reglement-et-historique.md). Deux erreurs démontrées du règlement anticipé et le traitement d'un score manquant ont été corrigés ; l'impact historique en production n'a pas encore été quantifié.

- L'application consulte les flux 1xBet déjà intégrés. Le droit d'utiliser ces points d'accès pour proposer des paris, les règles du flux et sa couverture contractuelle ne sont pas établis par cet audit. Aucune nouvelle API, clé, souscription ni garantie de disponibilité n'est ajoutée.
- En live réel, une cote de résultat publiée exige une cotation fournisseur et les contrôles de score, fraîcheur, statut et incidents existants. Le marché 1X2 ne doit pas être réputé mathématiquement décidé par la seule minute ni par un maximum supposé de buts à venir. Les contrôles de fournisseur et de placement demeurent obligatoires.
- Les lignes de handicap fournisseur autres qu'entières ou demi-entières ne sont plus proposées : leur règlement fractionné dans les paris simples et les combinés n'est pas démontré. Les tickets historiques ne sont pas recalculés par cette modification ; leur exposition éventuelle doit être auditée séparément.
- Un score ou paramètre manquant ne doit pas être converti en zéro par le parseur de flux ; un score local manquant ou invalide ne peut pas non plus valider une cotation live, même si un score est dérivé pour l’affichage. Les paramètres de handicap absents ne sont plus interprétés comme une ligne 0.
- Les lignes et sémantiques de handicaps live du fournisseur (score final ou reste du match), la source de résultats, la juridiction, les contrats et les règles de report / abandon restent à confirmer avant modification du règlement.
- Les marchés fournisseur 1X2 et total de première période distinguent désormais `45+…` de la pause ; les lignes de total, double chance et score exact cotées peuvent rester disponibles à `90+…` tant que le fournisseur et les contrôles de sécurité le permettent. Les issues définitivement tranchées sont retirées.
- Les suspensions explicites de groupes ou de lignes de totaux/handicaps du flux de liste prévalent sur les cotes détaillées plus anciennes en cache ; d'autres états ou protocoles non documentés restent à vérifier.
- Les autres marchés et filtres heuristiques de fermeture n'ont pas été intégralement corrigés. Les cotes élevées ne sont pas en elles-mêmes une preuve d'erreur. Une validation individuelle issue par issue nécessite les données brutes, la documentation du fournisseur et une source de résultats vérifiée.
- Les rapprochements de matchs rejettent les candidats ex æquo et distinguent les équipes féminines, les réserves, les catégories d'âge et les noms numériques ; ce comportement prudent peut diminuer la couverture lorsque les dénominations diffèrent.
- Les anciens tickets virtuels temporels à risque nécessitent un audit individuel. Aucun règlement historique ni opération financière n'a été modifié ici.
- L'indisponibilité fournisseur ne prouve pas une défaillance d'affichage et ne justifie pas l'invention de cotes. Il n'existe aucune garantie d'offre jusqu'au coup de sifflet final.

## Catalogue statique des marchés et issues

Les valeurs listées sont des **clés internes**, pas des cotes ni une preuve de disponibilité. Certaines familles utilisent des lignes supplémentaires dépendant du fournisseur.

Total : **116 familles, 1008 issues statiques**.

- **1x2** — `result` : `home`, `draw`, `away`
- **Double chance** — `double_chance` : `1X`, `12`, `X2`
- **Handicap** — `handicap_asian` : `ha_m1_5_home`, `ha_m1_5_away`, `ha_m1_home`, `ha_m1_away`, `ha_p1_home`, `ha_p1_away`, `ha_p1_5_home`, `ha_p1_5_away`
- **Total** — `total_ou` : `ou_0_5_over`, `ou_0_5_under`, `ou_1_over`, `ou_1_under`, `ou_1_5_over`, `ou_1_5_under`, `ou_2_over`, `ou_2_under`, `ou_2_5_over`, `ou_2_5_under`, `ou_3_over`, `ou_3_under`, `ou_3_5_over`, `ou_3_5_under`, `ou_4_5_over`, `ou_4_5_under`, `ou_5_5_over`, `ou_5_5_under`
- **Les deux équipes vont marquer** — `btts` : `oui`, `non`
- **Résultat + Total 2.5** — `result_total` : `home_over`, `draw_over`, `away_over`, `under`
- **Résultat et les deux équipes vont marquer** — `result_btts` : `home_yes`, `home_no`, `draw_yes`, `draw_no`, `away_yes`, `away_no`
- **Double chance et les deux équipes vont marquer** — `dc_btts` : `1X_yes`, `1X_no`, `12_yes`, `12_no`, `X2_yes`, `X2_no`
- **Double chance. 1ère mi-temps** — `ht_double_chance` : `ht_dc_1x`, `ht_dc_12`, `ht_dc_x2`
- **Les deux équipes vont marquer. 1ère mi-temps** — `ht_btts` : `ht_btts_oui`, `ht_btts_non`
- **Nombre exact de buts. 1ère mi-temps** — `ht_exact_goals` : `ht_eg_0`, `ht_eg_1`, `ht_eg_2`, `ht_eg_3`, `ht_eg_4`, `ht_eg_5p`
- **Pair / Impair. 1ère mi-temps** — `ht_odd_even` : `ht_oe_pair`, `ht_oe_impair`
- **Handicap. 1ère mi-temps** — `ht_handicap` : `ht_hcp_m1_home`, `ht_hcp_m1_away`, `ht_hcp_0_home`, `ht_hcp_0_away`, `ht_hcp_p1_home`, `ht_hcp_p1_away`
- **Total par équipe. 1ère mi-temps** — `ht_team_total` : `ht_tt_h_0_5_over`, `ht_tt_h_0_5_under`, `ht_tt_a_0_5_over`, `ht_tt_a_0_5_under`, `ht_tt_h_1_5_over`, `ht_tt_h_1_5_under`, `ht_tt_a_1_5_over`, `ht_tt_a_1_5_under`
- **Score exact. 1ère mi-temps** — `ht_score_exact` : `ht_sc_0_0`, `ht_sc_1_0`, `ht_sc_0_1`, `ht_sc_1_1`, `ht_sc_2_0`, `ht_sc_0_2`, `ht_sc_2_1`, `ht_sc_1_2`, `ht_sc_2_2`, `ht_sc_3_0`, `ht_sc_0_3`, `ht_sc_other`
- **Résultat + Total. 1ère mi-temps** — `ht_result_total` : `ht_rt_home_over`, `ht_rt_home_under`, `ht_rt_draw_over`, `ht_rt_draw_under`, `ht_rt_away_over`, `ht_rt_away_under`
- **Double chance + Total. 1ère mi-temps** — `ht_dc_total` : `ht_dct_1x_over`, `ht_dct_1x_under`, `ht_dct_12_over`, `ht_dct_12_under`, `ht_dct_x2_over`, `ht_dct_x2_under`
- **Buts exacts par équipe. 1ère mi-temps** — `ht_team_exact_goals` : `ht_teg_h_0`, `ht_teg_h_1`, `ht_teg_h_2p`, `ht_teg_a_0`, `ht_teg_a_1`, `ht_teg_a_2p`
- **Une équipe n'encaisse pas. 1ère mi-temps** — `ht_clean_sheet` : `ht_cs_h_oui`, `ht_cs_h_non`, `ht_cs_a_oui`, `ht_cs_a_non`
- **Les deux marquent + Total. 1ère mi-temps** — `ht_btts_total` : `ht_bt_over_oui`, `ht_bt_over_non`, `ht_bt_under_oui`, `ht_bt_under_non`
- **Une équipe gagne sans encaisser. 1ère mi-temps** — `ht_team_win_to_nil` : `ht_wtn_h_oui`, `ht_wtn_h_non`, `ht_wtn_a_oui`, `ht_wtn_a_non`
- **Total 1. 1ère mi-temps** — `ht_home_total` : `ht_ht_0_5_over`, `ht_ht_0_5_under`, `ht_ht_1_5_over`, `ht_ht_1_5_under`
- **Total 2. 1ère mi-temps** — `ht_away_total` : `ht_at_0_5_over`, `ht_at_0_5_under`, `ht_at_1_5_over`, `ht_at_1_5_under`
- **Pair / Impair par équipe. 1ère mi-temps** — `ht_team_odd_even` : `ht_toe_h_pair`, `ht_toe_h_impair`, `ht_toe_a_pair`, `ht_toe_a_impair`
- **Les deux équipes marquent dans la période** — `ht_both_teams_over` : `ht_bto_oui`, `ht_bto_non`
- **Score exact (groupes). 1ère mi-temps** — `ht_score_group` : `ht_sg_a`, `ht_sg_b`, `ht_sg_c`, `ht_sg_d`
- **Au moins N buts. 1ère mi-temps** — `ht_total_at_least` : `ht_tal_1_plus`, `ht_tal_2_plus`
- **Double chance. 2ème mi-temps** — `h2_double_chance` : `h2_dc_1x`, `h2_dc_12`, `h2_dc_x2`
- **Les deux équipes vont marquer. 2ème mi-temps** — `h2_btts` : `h2_btts_oui`, `h2_btts_non`
- **Nombre exact de buts. 2ème mi-temps** — `h2_exact_goals` : `h2_eg_0`, `h2_eg_1`, `h2_eg_2`, `h2_eg_3`, `h2_eg_4`, `h2_eg_5p`
- **Pair / Impair. 2ème mi-temps** — `h2_odd_even` : `h2_oe_pair`, `h2_oe_impair`
- **Total par équipe. 2ème mi-temps** — `h2_team_total` : `h2_tt_h_0_5_over`, `h2_tt_h_0_5_under`, `h2_tt_a_0_5_over`, `h2_tt_a_0_5_under`, `h2_tt_h_1_5_over`, `h2_tt_h_1_5_under`, `h2_tt_a_1_5_over`, `h2_tt_a_1_5_under`
- **Score exact. 2ème mi-temps** — `h2_score_exact` : `h2_sc_0_0`, `h2_sc_1_0`, `h2_sc_0_1`, `h2_sc_1_1`, `h2_sc_2_0`, `h2_sc_0_2`, `h2_sc_2_1`, `h2_sc_1_2`, `h2_sc_2_2`, `h2_sc_3_0`, `h2_sc_0_3`, `h2_sc_other`
- **Résultat + Total. 2ème mi-temps** — `h2_result_total` : `h2_rt_home_over`, `h2_rt_home_under`, `h2_rt_draw_over`, `h2_rt_draw_under`, `h2_rt_away_over`, `h2_rt_away_under`
- **Double chance + Total. 2ème mi-temps** — `h2_dc_total` : `h2_dct_1x_over`, `h2_dct_1x_under`, `h2_dct_12_over`, `h2_dct_12_under`, `h2_dct_x2_over`, `h2_dct_x2_under`
- **Buts exacts par équipe. 2ème mi-temps** — `h2_team_exact_goals` : `h2_teg_h_0`, `h2_teg_h_1`, `h2_teg_h_2p`, `h2_teg_a_0`, `h2_teg_a_1`, `h2_teg_a_2p`
- **Une équipe n'encaisse pas. 2ème mi-temps** — `h2_clean_sheet` : `h2_cs_h_oui`, `h2_cs_h_non`, `h2_cs_a_oui`, `h2_cs_a_non`
- **Les deux marquent + Total. 2ème mi-temps** — `h2_btts_total` : `h2_bt_over_oui`, `h2_bt_over_non`, `h2_bt_under_oui`, `h2_bt_under_non`
- **Une équipe gagne sans encaisser. 2ème mi-temps** — `h2_team_win_to_nil` : `h2_wtn_h_oui`, `h2_wtn_h_non`, `h2_wtn_a_oui`, `h2_wtn_a_non`
- **Total 1. 2ème mi-temps** — `h2_home_total` : `h2_ht_0_5_over`, `h2_ht_0_5_under`, `h2_ht_1_5_over`, `h2_ht_1_5_under`
- **Total 2. 2ème mi-temps** — `h2_away_total` : `h2_at_0_5_over`, `h2_at_0_5_under`, `h2_at_1_5_over`, `h2_at_1_5_under`
- **Pair / Impair par équipe. 2ème mi-temps** — `h2_team_odd_even` : `h2_toe_h_pair`, `h2_toe_h_impair`, `h2_toe_a_pair`, `h2_toe_a_impair`
- **Les deux équipes marquent dans la période** — `h2_both_teams_over` : `h2_bto_oui`, `h2_bto_non`
- **Score exact (groupes). 2ème mi-temps** — `h2_score_group` : `h2_sg_a`, `h2_sg_b`, `h2_sg_c`, `h2_sg_d`
- **Au moins N buts. 2ème mi-temps** — `h2_total_at_least` : `h2_tal_1_plus`, `h2_tal_2_plus`
- **Intervalle du 1er but** — `first_goal_interval` : `fg_none__v2`, `fg_1_15__v2`, `fg_16_30__v2`, `fg_31_45__v2`, `fg_46_60__v2`, `fg_61_75__v2`, `fg_76_90__v2`
- **Intervalle du dernier but** — `last_goal_interval` : `lg_none__v2`, `lg_1_15__v2`, `lg_16_30__v2`, `lg_31_45__v2`, `lg_46_60__v2`, `lg_61_75__v2`, `lg_76_90__v2`
- **But marqué pendant la tranche** — `goal_in_interval` : `gi_1_15_oui__v2`, `gi_1_15_non__v2`, `gi_16_30_oui__v2`, `gi_16_30_non__v2`, `gi_31_45_oui__v2`, `gi_31_45_non__v2`, `gi_46_60_oui__v2`, `gi_46_60_non__v2`, `gi_61_75_oui__v2`, `gi_61_75_non__v2`, `gi_76_90_oui__v2`, `gi_76_90_non__v2`
- **But d'une équipe pendant la tranche** — `team_goal_in_interval` : `ti_h_1_15_oui__v2`, `ti_h_1_15_non__v2`, `ti_a_1_15_oui__v2`, `ti_a_1_15_non__v2`, `ti_h_16_30_oui__v2`, `ti_h_16_30_non__v2`, `ti_a_16_30_oui__v2`, `ti_a_16_30_non__v2`, `ti_h_31_45_oui__v2`, `ti_h_31_45_non__v2`, `ti_a_31_45_oui__v2`, `ti_a_31_45_non__v2`, `ti_h_46_60_oui__v2`, `ti_h_46_60_non__v2`, `ti_a_46_60_oui__v2`, `ti_a_46_60_non__v2`, `ti_h_61_75_oui__v2`, `ti_h_61_75_non__v2`, `ti_a_61_75_oui__v2`, `ti_a_61_75_non__v2`, `ti_h_76_90_oui__v2`, `ti_h_76_90_non__v2`, `ti_a_76_90_oui__v2`, `ti_a_76_90_non__v2`
- **Équipe qui marque le n-ième but** — `nth_goal_team` : `ng1_home__v2`, `ng1_away__v2`, `ng1_none__v2`, `ng2_home__v2`, `ng2_away__v2`, `ng2_none__v2`, `ng3_home__v2`, `ng3_away__v2`, `ng3_none__v2`, `ng4_home__v2`, `ng4_away__v2`, `ng4_none__v2`, `ng5_home__v2`, `ng5_away__v2`, `ng5_none__v2`
- **Intervalle du 1er but d'une équipe** — `home_first_goal_interval` : `tfgi_h_none__v2`, `tfgi_h_1_15__v2`, `tfgi_h_16_30__v2`, `tfgi_h_31_45__v2`, `tfgi_h_46_60__v2`, `tfgi_h_61_75__v2`, `tfgi_h_76_90__v2`
- **Intervalle du dernier but d'une équipe** — `home_last_goal_interval` : `tlgi_h_none__v2`, `tlgi_h_1_15__v2`, `tlgi_h_16_30__v2`, `tlgi_h_31_45__v2`, `tlgi_h_46_60__v2`, `tlgi_h_61_75__v2`, `tlgi_h_76_90__v2`
- **Intervalle du 1er but d'une équipe** — `away_first_goal_interval` : `tfgi_a_none__v2`, `tfgi_a_1_15__v2`, `tfgi_a_16_30__v2`, `tfgi_a_31_45__v2`, `tfgi_a_46_60__v2`, `tfgi_a_61_75__v2`, `tfgi_a_76_90__v2`
- **Intervalle du dernier but d'une équipe** — `away_last_goal_interval` : `tlgi_a_none__v2`, `tlgi_a_1_15__v2`, `tlgi_a_16_30__v2`, `tlgi_a_31_45__v2`, `tlgi_a_46_60__v2`, `tlgi_a_61_75__v2`, `tlgi_a_76_90__v2`
- **Tranche du n-ième but** — `nth_goal_interval` : `ngi1_none__v2`, `ngi1_1_15__v2`, `ngi1_16_30__v2`, `ngi1_31_45__v2`, `ngi1_46_60__v2`, `ngi1_61_75__v2`, `ngi1_76_90__v2`, `ngi2_none__v2`, `ngi2_1_15__v2`, `ngi2_16_30__v2`, `ngi2_31_45__v2`, `ngi2_46_60__v2`, `ngi2_61_75__v2`, `ngi2_76_90__v2`, `ngi3_none__v2`, `ngi3_1_15__v2`, `ngi3_16_30__v2`, `ngi3_31_45__v2`, `ngi3_46_60__v2`, `ngi3_61_75__v2`, `ngi3_76_90__v2`
- **Nombre exact de buts par tranche** — `goals_by_interval_exact` : `gie_0_15_0__v2`, `gie_0_15_1__v2`, `gie_0_15_2__v2`, `gie_15_30_0__v2`, `gie_15_30_1__v2`, `gie_15_30_2__v2`, `gie_30_45_0__v2`, `gie_30_45_1__v2`, `gie_30_45_2__v2`, `gie_45_60_0__v2`, `gie_45_60_1__v2`, `gie_45_60_2__v2`, `gie_60_75_0__v2`, `gie_60_75_1__v2`, `gie_60_75_2__v2`, `gie_75_90_0__v2`, `gie_75_90_1__v2`, `gie_75_90_2__v2`
- **Score après N buts** — `score_after_goals` : `sa2_less__v2`, `sa2_0_2__v2`, `sa2_1_1__v2`, `sa2_2_0__v2`, `sa3_less__v2`, `sa3_0_3__v2`, `sa3_1_2__v2`, `sa3_2_1__v2`, `sa3_3_0__v2`, `sa4_less__v2`, `sa4_0_4__v2`, `sa4_1_3__v2`, `sa4_2_2__v2`, `sa4_3_1__v2`, `sa4_4_0__v2`
- **Résultat + Nombre exact de buts** — `result_total_exact` : `rte_home_0`, `rte_home_1`, `rte_home_2`, `rte_home_3`, `rte_home_4p`, `rte_draw_0`, `rte_draw_1`, `rte_draw_2`, `rte_draw_3`, `rte_draw_4p`, `rte_away_0`, `rte_away_1`, `rte_away_2`, `rte_away_3`, `rte_away_4p`
- **Les deux marquent + Nombre exact de buts** — `btts_total_exact` : `bte_2`, `bte_3`, `bte_4`, `bte_5`, `bte_6p`
- **Handicap européen + Total 2,5** — `handicap_total` : `hct_h_m1_tp`, `hct_h_m1_tm`, `hct_a_m1_tp`, `hct_a_m1_tm`
- **Au moins un but dans chaque mi-temps** — `goals_in_both_halves` : `gib_oui`, `gib_non`
- **Même résultat dans les deux mi-temps** — `same_result_halves` : `srh_oui`, `srh_non`
- **Même nombre de buts dans les deux mi-temps** — `same_total_halves` : `sth_oui`, `sth_non`
- **Les deux marquent dans les deux mi-temps** — `btts_both_halves` : `bbh_oui`, `bbh_non`
- **Une équipe gagne les deux mi-temps** — `team_wins_both_halves` : `twbh_h_oui`, `twbh_h_non`, `twbh_a_oui`, `twbh_a_non`
- **Une équipe gagne au moins une mi-temps** — `team_wins_a_half` : `twah_h_oui`, `twah_h_non`, `twah_a_oui`, `twah_a_non`
- **Buts par mi-temps (0 · 1 · 2+)** — `halves_total_combo` : `htc_0_0`, `htc_0_1`, `htc_0_2`, `htc_1_0`, `htc_1_1`, `htc_1_2`, `htc_2_0`, `htc_2_1`, `htc_2_2`
- **Pair/Impair + Total 2,5** — `odd_even_total_combo` : `oet_pair_tp`, `oet_pair_tm`, `oet_impair_tp`, `oet_impair_tm`
- **Au moins N buts** — `total_at_least` : `tal_1_plus`, `tal_2_plus`, `tal_3_plus`, `tal_4_plus`
- **Les deux marquent et une équipe gagne** — `btts_and_win` : `bw_home`, `bw_draw`, `bw_away`
- **Une équipe marque N buts ou plus** — `team_scores_at_least` : `ts2_h_oui`, `ts2_h_non`, `ts2_a_oui`, `ts2_a_non`, `ts3_h_oui`, `ts3_h_non`, `ts3_a_oui`, `ts3_a_non`
- **Double chance + Total** — `dc_total` : `dct_1_5_1x`, `dct_1_5_12`, `dct_1_5_x2`, `dct_2_5_1x`, `dct_2_5_12`, `dct_2_5_x2`
- **Résultat + Pair/Impair** — `result_odd_even` : `roe_home_pair`, `roe_home_impair`, `roe_draw_pair`, `roe_draw_impair`, `roe_away_pair`, `roe_away_impair`
- **Pair / Impair par équipe** — `team_total_odd_even` : `ttoe_h_pair`, `ttoe_h_impair`, `ttoe_a_pair`, `ttoe_a_impair`
- **Les deux équipes dépassent la ligne** — `both_teams_over_line` : `btol_0_5_oui`, `btol_0_5_non`, `btol_1_5_oui`, `btol_1_5_non`
- **Écart de buts** — `goal_diff` : `gd_0`, `gd_p1`, `gd_p2`, `gd_p3p`, `gd_m1`, `gd_m2`, `gd_m3p`
- **Marge de victoire** — `win_margin` : `wm_draw`, `wm_h1`, `wm_h2p`, `wm_a1`, `wm_a2p`
- **Une équipe dépasse la ligne** — `team_over_line` : `bto_h_0_5_oui`, `bto_h_0_5_non`, `bto_a_0_5_oui`, `bto_a_0_5_non`, `bto_h_1_5_oui`, `bto_h_1_5_non`, `bto_a_1_5_oui`, `bto_a_1_5_non`
- **Une équipe marque dans les deux mi-temps** — `team_scores_both_halves` : `tsbh_h_oui`, `tsbh_h_non`, `tsbh_a_oui`, `tsbh_a_non`
- **Total (Plus / Exact / Moins)** — `total_three_way` : `t3_1_p`, `t3_1_e`, `t3_1_m`, `t3_2_p`, `t3_2_e`, `t3_2_m`, `t3_3_p`, `t3_3_e`, `t3_3_m`, `t3_4_p`, `t3_4_e`, `t3_4_m`
- **Nombre exact de buts par équipe** — `team_total_exact` : `tt_h_0`, `tt_h_1`, `tt_h_2`, `tt_h_3`, `tt_h_4p`, `tt_a_0`, `tt_a_1`, `tt_a_2`, `tt_a_3`, `tt_a_4p`
- **Les deux équipes marquent + Total** — `btts_total_lines` : `bt_1_5_p_oui`, `bt_1_5_p_non`, `bt_1_5_m_oui`, `bt_1_5_m_non`, `bt_2_5_p_oui`, `bt_2_5_p_non`, `bt_2_5_m_oui`, `bt_2_5_m_non`, `bt_3_5_p_oui`, `bt_3_5_p_non`, `bt_3_5_m_oui`, `bt_3_5_m_non`, `bt_4_5_p_oui`, `bt_4_5_p_non`, `bt_4_5_m_oui`, `bt_4_5_m_non`
- **Bande de buts par équipe** — `team_goal_band` : `tgb_h_0_1_oui`, `tgb_h_0_1_non`, `tgb_h_2_3_oui`, `tgb_h_2_3_non`, `tgb_h_4p_oui`, `tgb_h_4p_non`, `tgb_a_0_1_oui`, `tgb_a_0_1_non`, `tgb_a_2_3_oui`, `tgb_a_2_3_non`, `tgb_a_4p_oui`, `tgb_a_4p_non`
- **Score exact — pari groupe** — `score_group` : `sg_a`, `sg_b`, `sg_c`, `sg_d`, `sg_e`, `sg_f`, `sg_g`, `sg_h`, `sg_i`
- **Match nul avec buts** — `draw_with_goals` : `oui`, `non`
- **Résultat + Total** — `result_total_lines` : `rt_v1_1_5_tp_oui`, `rt_v1_1_5_tp_non`, `rt_v1_1_5_tm_oui`, `rt_v1_1_5_tm_non`, `rt_v1_2_5_tp_oui`, `rt_v1_2_5_tp_non`, `rt_v1_2_5_tm_oui`, `rt_v1_2_5_tm_non`, `rt_v1_3_5_tp_oui`, `rt_v1_3_5_tp_non`, `rt_v1_3_5_tm_oui`, `rt_v1_3_5_tm_non`, `rt_v1_4_5_tp_oui`, `rt_v1_4_5_tp_non`, `rt_v1_4_5_tm_oui`, `rt_v1_4_5_tm_non`, `rt_v1_5_5_tp_oui`, `rt_v1_5_5_tp_non`, `rt_v1_5_5_tm_oui`, `rt_v1_5_5_tm_non`, `rt_1x_1_5_tp_oui`, `rt_1x_1_5_tp_non`, `rt_1x_1_5_tm_oui`, `rt_1x_1_5_tm_non`, `rt_1x_2_5_tp_oui`, `rt_1x_2_5_tp_non`, `rt_1x_2_5_tm_oui`, `rt_1x_2_5_tm_non`, `rt_1x_3_5_tp_oui`, `rt_1x_3_5_tp_non`, `rt_1x_3_5_tm_oui`, `rt_1x_3_5_tm_non`, `rt_1x_4_5_tp_oui`, `rt_1x_4_5_tp_non`, `rt_1x_4_5_tm_oui`, `rt_1x_4_5_tm_non`, `rt_1x_5_5_tp_oui`, `rt_1x_5_5_tp_non`, `rt_1x_5_5_tm_oui`, `rt_1x_5_5_tm_non`, `rt_v2_1_5_tp_oui`, `rt_v2_1_5_tp_non`, `rt_v2_1_5_tm_oui`, `rt_v2_1_5_tm_non`, `rt_v2_2_5_tp_oui`, `rt_v2_2_5_tp_non`, `rt_v2_2_5_tm_oui`, `rt_v2_2_5_tm_non`, `rt_v2_3_5_tp_oui`, `rt_v2_3_5_tp_non`, `rt_v2_3_5_tm_oui`, `rt_v2_3_5_tm_non`, `rt_v2_4_5_tp_oui`, `rt_v2_4_5_tp_non`, `rt_v2_4_5_tm_oui`, `rt_v2_4_5_tm_non`, `rt_v2_5_5_tp_oui`, `rt_v2_5_5_tp_non`, `rt_v2_5_5_tm_oui`, `rt_v2_5_5_tm_non`, `rt_2x_1_5_tp_oui`, `rt_2x_1_5_tp_non`, `rt_2x_1_5_tm_oui`, `rt_2x_1_5_tm_non`, `rt_2x_2_5_tp_oui`, `rt_2x_2_5_tp_non`, `rt_2x_2_5_tm_oui`, `rt_2x_2_5_tm_non`, `rt_2x_3_5_tp_oui`, `rt_2x_3_5_tp_non`, `rt_2x_3_5_tm_oui`, `rt_2x_3_5_tm_non`, `rt_2x_4_5_tp_oui`, `rt_2x_4_5_tp_non`, `rt_2x_4_5_tm_oui`, `rt_2x_4_5_tm_non`, `rt_2x_5_5_tp_oui`, `rt_2x_5_5_tp_non`, `rt_2x_5_5_tm_oui`, `rt_2x_5_5_tm_non`
- **1x2. 1ère mi-temps** — `ht_result` : `home`, `draw`, `away`
- **Total. 1ère mi-temps** — `ht_total_ou` : `ht_ou_0_5_over`, `ht_ou_0_5_under`, `ht_ou_1_over`, `ht_ou_1_under`, `ht_ou_1_5_over`, `ht_ou_1_5_under`, `ht_ou_2_over`, `ht_ou_2_under`, `ht_ou_2_5_over`, `ht_ou_2_5_under`, `ht_ou_3_over`, `ht_ou_3_under`, `ht_ou_3_5_over`, `ht_ou_3_5_under`
- **Mi-temps avec le plus de buts** — `highest_scoring_half` : `h1`, `equal`, `h2`
- **Nombre de buts** — `goal_range` : `0_1`, `2_3`, `4_5`, `6p`
- **Nombre exact de buts** — `total_exact` : `0`, `1`, `2`, `3`, `4`, `5+`
- **Total Pair / Impair** — `odd_even` : `pair`, `impair`
- **1er but** — `first_team_to_score` : `home`, `none`, `away`
- **Total 1** — `home_total` : `h_0_5_over`, `h_0_5_under`, `h_1_over`, `h_1_under`, `h_1_5_over`, `h_1_5_under`, `h_2_over`, `h_2_under`, `h_2_5_over`, `h_2_5_under`
- **Total 2** — `away_total` : `a_0_5_over`, `a_0_5_under`, `a_1_over`, `a_1_under`, `a_1_5_over`, `a_1_5_under`, `a_2_over`, `a_2_under`, `a_2_5_over`, `a_2_5_under`
- **Équipe 1 va gagner sans encaisser de but** — `home_to_nil` : `oui`, `non`
- **Équipe 2 va gagner sans encaisser de but** — `away_to_nil` : `oui`, `non`
- **Équipe 1 n'encaissera pas de but** — `home_clean_sheet` : `oui`, `non`
- **Équipe 2 n'encaissera pas de but** — `away_clean_sheet` : `oui`, `non`
- **MT-Fin** — `ht_ft` : `1_1`, `X_1`, `2_1`, `1_X`, `X_X`, `2_X`, `1_2`, `X_2`, `2_2`
- **Score exact** — `score_exact` : `0_0`, `1_0`, `0_1`, `2_0`, `1_1`, `0_2`, `3_0`, `2_1`, `1_2`, `0_3`, `4_0`, `3_1`, `2_2`, `1_3`, `0_4`, `5_0`, `4_1`, `3_2`, `2_3`, `1_4`, `0_5`, `5_1`, `4_2`, `3_3`, `2_4`, `1_5`, `5_2`, `4_3`, `3_4`, `2_5`, `5_3`, `4_4`, `3_5`, `5_4`, `4_5`, `5_5`, `other`
- **2ème mi-temps** — `h2_result` : `home`, `draw`, `away`
- **Total 2ème mi-temps** — `h2_total_ou` : `h2_ou_0_5_over`, `h2_ou_0_5_under`, `h2_ou_1_over`, `h2_ou_1_under`, `h2_ou_1_5_over`, `h2_ou_1_5_under`, `h2_ou_2_over`, `h2_ou_2_under`, `h2_ou_2_5_over`, `h2_ou_2_5_under`, `h2_ou_3_over`, `h2_ou_3_under`, `h2_ou_3_5_over`, `h2_ou_3_5_under`, `h2_ou_4_5_over`, `h2_ou_4_5_under`
- **Total corners** — `corners_total_ou` : `co_5_5_over`, `co_5_5_under`, `co_6_over`, `co_6_under`, `co_6_5_over`, `co_6_5_under`, `co_7_over`, `co_7_under`, `co_7_5_over`, `co_7_5_under`, `co_8_over`, `co_8_under`, `co_8_5_over`, `co_8_5_under`, `co_9_over`, `co_9_under`, `co_9_5_over`, `co_9_5_under`, `co_10_over`, `co_10_under`, `co_10_5_over`, `co_10_5_under`, `co_11_over`, `co_11_under`, `co_11_5_over`, `co_11_5_under`, `co_12_over`, `co_12_under`, `co_12_5_over`, `co_12_5_under`, `co_13_over`, `co_13_under`, `co_13_5_over`, `co_13_5_under`
- **Handicap corners** — `corners_handicap` : `cha_m2_5_home`, `cha_m2_5_away`, `cha_m2_home`, `cha_m2_away`, `cha_m1_5_home`, `cha_m1_5_away`, `cha_m1_home`, `cha_m1_away`, `cha_m0_5_home`, `cha_m0_5_away`, `cha_p0_5_home`, `cha_p0_5_away`, `cha_p1_home`, `cha_p1_away`, `cha_p1_5_home`, `cha_p1_5_away`, `cha_p2_home`, `cha_p2_away`, `cha_p2_5_home`, `cha_p2_5_away`
- **Total cartons jaunes** — `cards_total_ou` : `cd_1_5_over`, `cd_1_5_under`, `cd_2_over`, `cd_2_under`, `cd_2_5_over`, `cd_2_5_under`, `cd_3_over`, `cd_3_under`, `cd_3_5_over`, `cd_3_5_under`, `cd_4_over`, `cd_4_under`, `cd_4_5_over`, `cd_4_5_under`, `cd_5_over`, `cd_5_under`, `cd_5_5_over`, `cd_5_5_under`
- **Total tirs cadrés** — `shots_on_target_total_ou` : `sot_5_5_over`, `sot_5_5_under`, `sot_6_over`, `sot_6_under`, `sot_6_5_over`, `sot_6_5_under`, `sot_7_over`, `sot_7_under`, `sot_7_5_over`, `sot_7_5_under`, `sot_8_over`, `sot_8_under`, `sot_8_5_over`, `sot_8_5_under`, `sot_9_over`, `sot_9_under`, `sot_9_5_over`, `sot_9_5_under`, `sot_10_over`, `sot_10_under`, `sot_10_5_over`, `sot_10_5_under`, `sot_11_over`, `sot_11_under`, `sot_11_5_over`, `sot_11_5_under`, `sot_12_over`, `sot_12_under`, `sot_12_5_over`, `sot_12_5_under`, `sot_13_over`, `sot_13_under`, `sot_13_5_over`, `sot_13_5_under`, `sot_14_over`, `sot_14_under`, `sot_14_5_over`, `sot_14_5_under`
- **Total fautes** — `fouls_total_ou` : `fl_16_5_over`, `fl_16_5_under`, `fl_17_over`, `fl_17_under`, `fl_17_5_over`, `fl_17_5_under`, `fl_18_over`, `fl_18_under`, `fl_18_5_over`, `fl_18_5_under`, `fl_19_over`, `fl_19_under`, `fl_19_5_over`, `fl_19_5_under`, `fl_20_over`, `fl_20_under`, `fl_20_5_over`, `fl_20_5_under`, `fl_21_over`, `fl_21_under`, `fl_21_5_over`, `fl_21_5_under`, `fl_22_over`, `fl_22_under`, `fl_22_5_over`, `fl_22_5_under`, `fl_23_over`, `fl_23_under`, `fl_23_5_over`, `fl_23_5_under`, `fl_24_over`, `fl_24_under`, `fl_24_5_over`, `fl_24_5_under`
- **Total tirs** — `shots_total_ou` : `st_25_5_over`, `st_25_5_under`, `st_26_over`, `st_26_under`, `st_26_5_over`, `st_26_5_under`, `st_27_over`, `st_27_under`, `st_27_5_over`, `st_27_5_under`, `st_28_over`, `st_28_under`, `st_28_5_over`, `st_28_5_under`, `st_29_over`, `st_29_under`, `st_29_5_over`, `st_29_5_under`, `st_30_over`, `st_30_under`, `st_30_5_over`, `st_30_5_under`, `st_31_over`, `st_31_under`, `st_31_5_over`, `st_31_5_under`
- **Handicap 2ème mi-temps** — `h2_handicap` : `h2h_m1_5_home`, `h2h_m1_5_away`, `h2h_m1_home`, `h2h_m1_away`, `h2h_p1_home`, `h2h_p1_away`, `h2h_p1_5_home`, `h2h_p1_5_away`
- **Handicap cartons jaunes** — `cards_handicap` : `cdh_m1_5_home`, `cdh_m1_5_away`, `cdh_m0_5_home`, `cdh_m0_5_away`, `cdh_p0_5_home`, `cdh_p0_5_away`, `cdh_p1_5_home`, `cdh_p1_5_away`
- **Handicap tirs cadrés** — `shots_on_target_handicap` : `soth_m5_5_home`, `soth_m5_5_away`, `soth_m4_5_home`, `soth_m4_5_away`, `soth_m3_5_home`, `soth_m3_5_away`, `soth_m2_5_home`, `soth_m2_5_away`, `soth_m1_5_home`, `soth_m1_5_away`, `soth_p1_5_home`, `soth_p1_5_away`, `soth_p2_5_home`, `soth_p2_5_away`
- **Handicap tirs** — `shots_total_handicap` : `sth_m8_5_home`, `sth_m8_5_away`, `sth_m7_5_home`, `sth_m7_5_away`, `sth_m6_5_home`, `sth_m6_5_away`, `sth_m5_5_home`, `sth_m5_5_away`, `sth_m4_5_home`, `sth_m4_5_away`, `sth_m3_5_home`, `sth_m3_5_away`, `sth_m2_5_home`, `sth_m2_5_away`, `sth_m1_5_home`, `sth_m1_5_away`, `sth_p1_5_home`, `sth_p1_5_away`, `sth_p2_5_home`, `sth_p2_5_away`
- **Handicap fautes** — `fouls_handicap` : `flh_m3_5_home`, `flh_m3_5_away`, `flh_m2_5_home`, `flh_m2_5_away`, `flh_m1_5_home`, `flh_m1_5_away`, `flh_p1_5_home`, `flh_p1_5_away`, `flh_p2_5_home`, `flh_p2_5_away`, `flh_p3_5_home`, `flh_p3_5_away`
- **Total hors-jeu** — `offsides_total_ou` : `of_1_5_over`, `of_1_5_under`, `of_2_over`, `of_2_under`, `of_2_5_over`, `of_2_5_under`, `of_3_over`, `of_3_under`, `of_3_5_over`, `of_3_5_under`, `of_4_over`, `of_4_under`, `of_4_5_over`, `of_4_5_under`, `of_5_over`, `of_5_under`, `of_5_5_over`, `of_5_5_under`
- **Handicap hors-jeu** — `offsides_handicap` : `ofh_m2_5_home`, `ofh_m2_5_away`, `ofh_m1_5_home`, `ofh_m1_5_away`, `ofh_p1_5_home`, `ofh_p1_5_away`, `ofh_p2_5_home`, `ofh_p2_5_away`
