-- Lecture seule : candidats à une revue humaine, PAS une preuve d'erreur ni un ordre de paiement.
-- Deux anomalies de règlement anticipé : result_btts/dc_btts *_no et score_exact other.
-- Résultats agrégés uniquement ; aucune donnée personnelle ou financière n'est exportée.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

WITH candidates AS (
  SELECT 'simple'::text AS ticket_type, b.market, b.selection, b.status AS recorded,
         b.settled_at, m.source, m.status AS match_status, m.home_score, m.away_score,
         m.feed_status_note, m.finished_at
  FROM bets b LEFT JOIN matches m ON m.id = b.match_id
  WHERE (b.market IN ('result_btts', 'dc_btts') AND b.selection IN
           ('home_no','draw_no','away_no','1X_no','12_no','X2_no'))
     OR (b.market = 'score_exact' AND b.selection = 'other')
  UNION ALL
  SELECT 'selection_combine', leg->>'market', leg->>'selection', leg->>'status',
         cb.settled_at, m.source, m.status, m.home_score, m.away_score,
         m.feed_status_note, m.finished_at
  FROM combo_bets cb
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(cb.legs) = 'array' THEN cb.legs ELSE '[]'::jsonb END) AS leg
  LEFT JOIN matches m ON m.id = CASE WHEN leg->>'matchId' ~ '^[0-9]{1,10}$'
    THEN (leg->>'matchId')::bigint ELSE NULL END
  WHERE leg->>'kind' = 'sport' AND (
    (leg->>'market' IN ('result_btts','dc_btts') AND leg->>'selection' IN
      ('home_no','draw_no','away_no','1X_no','12_no','X2_no'))
    OR (leg->>'market' = 'score_exact' AND leg->>'selection' = 'other')
  )
), classified AS (
  SELECT *, CASE
    WHEN match_status IS NULL OR home_score IS NULL OR away_score IS NULL
      OR home_score < 0 OR away_score < 0 THEN 'donnees_insuffisantes'
    WHEN match_status <> 'finished' OR feed_status_note = 'VOIDED' THEN 'non_comparable'
    WHEN recorded NOT IN ('won','lost') OR recorded IS NULL THEN 'autre_statut'
    WHEN market = 'score_exact' THEN
      CASE WHEN (recorded = 'won') = (home_score > 5 OR away_score > 5)
        THEN 'concordant' ELSE 'divergent_a_revoir' END
    WHEN market = 'result_btts' AND selection IN ('home_no','draw_no','away_no') THEN
      CASE WHEN (recorded = 'won') = NOT (home_score > 0 AND away_score > 0 AND
        CASE selection WHEN 'home_no' THEN home_score > away_score
          WHEN 'away_no' THEN away_score > home_score ELSE home_score = away_score END)
        THEN 'concordant' ELSE 'divergent_a_revoir' END
    WHEN market = 'dc_btts' AND selection IN ('1X_no','12_no','X2_no') THEN
      CASE WHEN (recorded = 'won') = NOT (home_score > 0 AND away_score > 0 AND
        CASE selection WHEN '1X_no' THEN home_score >= away_score
          WHEN '12_no' THEN home_score <> away_score ELSE away_score >= home_score END)
        THEN 'concordant' ELSE 'divergent_a_revoir' END
    ELSE 'selection_inconnue'
  END AS classification
  FROM candidates
)
SELECT ticket_type, COALESCE(source, 'inconnue') AS source, market, classification,
       count(*) AS nombre,
       count(*) FILTER (WHERE settled_at IS NOT NULL AND finished_at IS NOT NULL
                         AND settled_at < finished_at) AS dates_compatibles_anticipation
FROM classified
GROUP BY ticket_type, COALESCE(source, 'inconnue'), market, classification
ORDER BY ticket_type, source, market, classification;
COMMIT;
