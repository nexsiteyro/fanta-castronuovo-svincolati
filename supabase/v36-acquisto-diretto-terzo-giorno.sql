-- FANTA CASTRONUOVO - Acquisto diretto dal terzo giorno (v36, 2026-12-24)
-- Migrazione idempotente da eseguire DOPO mercato-aste-2027.sql,
-- acquisti-limite-5.sql e v30-probabili-recency-proposta-data-aste.sql.
--
-- Regola aggiornata da ste il 2026-12-24: con un solo interesse
-- l'acquisto diretto a 1 credito è possibile già al terzo giorno,
-- cioè dopo 2 giorni dal più tardo tra:
--   * 2027-01-01 00:00 Europe/Rome (apertura acquisti);
--   * il momento in cui l'interesse è diventato unico;
--   * l'eventuale reset da revoca SUPER ADMIN.
-- Quindi gli interessi già unici a dicembre sono acquistabili dal
-- 03/01/2027 (1 gennaio = giorno 1, 2 gennaio = giorno 2,
-- 3 gennaio = terzo giorno).
-- Invariati: prezzo 1 credito, blocco se arriva un secondo interesse,
-- countdown che riparte quando l'interesse torna unico, revoca
-- SUPER ADMIN, limite 5 acquisti, aste automatiche.

create or replace function public.market_direct_eligible_at(
  p_state public.player_market_state
) returns timestamptz
language sql stable security definer set search_path = public
as $$
  select case
    when p_state.interest_count <> 1 or p_state.single_since is null then null
    else greatest(
      public.market_purchases_open_at(),
      p_state.single_since,
      coalesce(p_state.direct_reset_at, '-infinity'::timestamptz)
    ) + interval '2 days'
  end;
$$;

-- Allinea i messaggi d'errore delle funzioni esistenti che citano la
-- vecchia attesa di 10 giorni, senza riscrivere i corpi delle funzioni:
-- auction_schedule / auction_propose_date e simili restano identiche
-- a parte il testo della regola.
do $$
declare
  v_fn record;
  v_def text;
begin
  for v_fn in
    select p.oid
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosrc like '%dopo 10 giorni%'
  loop
    v_def := pg_get_functiondef(v_fn.oid);
    v_def := replace(
      v_def,
      'dopo 10 giorni',
      'dal terzo giorno (dopo 2 giorni)'
    );
    execute v_def;
  end loop;
end;
$$;
