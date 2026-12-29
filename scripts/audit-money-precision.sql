-- Audit préalable en LECTURE SEULE avant migration doublePrecision -> numeric(18, 6).
-- Aucune écriture, aucune donnée personnelle exposée (agrégats uniquement).
-- À exécuter sur une copie cohérente ou une connexion PostgreSQL en lecture seule.

SELECT
  'app_user.balance' AS column_name,
  COUNT(*)::int AS total_rows,
  COUNT(*) FILTER (WHERE balance IS NULL OR balance = 'NaN'::float8 OR balance IN ('Infinity'::float8, '-Infinity'::float8))::int AS invalid_float,
  COUNT(*) FILTER (WHERE balance < 0)::int AS negative_rows,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN balance IS NULL OR balance = 'NaN'::float8 OR balance IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE balance <> ROUND(balance::numeric, 6)::float8
    END
  )::int AS over_6_decimals
FROM app_user
UNION ALL
SELECT
  'app_user.bonus_locked',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE bonus_locked IS NULL OR bonus_locked = 'NaN'::float8 OR bonus_locked IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE bonus_locked < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN bonus_locked IS NULL OR bonus_locked = 'NaN'::float8 OR bonus_locked IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE bonus_locked <> ROUND(bonus_locked::numeric, 6)::float8
    END
  )::int
FROM app_user
UNION ALL
SELECT
  'bets.stake',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE stake IS NULL OR stake = 'NaN'::float8 OR stake IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE stake < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN stake IS NULL OR stake = 'NaN'::float8 OR stake IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE stake <> ROUND(stake::numeric, 6)::float8
    END
  )::int
FROM bets
UNION ALL
SELECT
  'bets.potential_win',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE potential_win IS NULL OR potential_win = 'NaN'::float8 OR potential_win IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE potential_win < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN potential_win IS NULL OR potential_win = 'NaN'::float8 OR potential_win IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE potential_win <> ROUND(potential_win::numeric, 6)::float8
    END
  )::int
FROM bets
UNION ALL
SELECT
  'prediction_bets.stake',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE stake IS NULL OR stake = 'NaN'::float8 OR stake IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE stake < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN stake IS NULL OR stake = 'NaN'::float8 OR stake IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE stake <> ROUND(stake::numeric, 6)::float8
    END
  )::int
FROM prediction_bets
UNION ALL
SELECT
  'combo_bets.stake',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE stake IS NULL OR stake = 'NaN'::float8 OR stake IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE stake < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN stake IS NULL OR stake = 'NaN'::float8 OR stake IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE stake <> ROUND(stake::numeric, 6)::float8
    END
  )::int
FROM combo_bets
UNION ALL
SELECT
  'deposits.amount',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE amount IS NULL OR amount = 'NaN'::float8 OR amount IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE amount < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN amount IS NULL OR amount = 'NaN'::float8 OR amount IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE amount <> ROUND(amount::numeric, 6)::float8
    END
  )::int
FROM deposits
UNION ALL
SELECT
  'withdrawals.amount',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE amount IS NULL OR amount = 'NaN'::float8 OR amount IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE amount < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN amount IS NULL OR amount = 'NaN'::float8 OR amount IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE amount <> ROUND(amount::numeric, 6)::float8
    END
  )::int
FROM withdrawals
UNION ALL
SELECT
  'wallet_adjustments.amount',
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE amount IS NULL OR amount = 'NaN'::float8 OR amount IN ('Infinity'::float8, '-Infinity'::float8))::int,
  COUNT(*) FILTER (WHERE amount < 0)::int,
  COUNT(*) FILTER (
    WHERE CASE
      WHEN amount IS NULL OR amount = 'NaN'::float8 OR amount IN ('Infinity'::float8, '-Infinity'::float8) THEN false
      ELSE amount <> ROUND(amount::numeric, 6)::float8
    END
  )::int
FROM wallet_adjustments;
