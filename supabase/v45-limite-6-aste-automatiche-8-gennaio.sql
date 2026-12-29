-- FANTA CASTRONUOVO - Limite 6 acquisti e aste automatiche
-- dall'8 gennaio 2027 (v45, 2026-12-29)
-- Decisioni ste: massimo 6 acquisti per società (non più 5);
-- le aste programmate automaticamente dal sistema partono
-- venerdì 08/01/2027 alle 21:00, non il 1 gennaio.
-- Invariati: acquisti diretti dal 01/01/2027; aste manuali,
-- proposte e spostate dagli utenti consentite nei giorni senza
-- Serie A incluso il 01/01/2027; le aste già programmate il
-- 12/01/2027 restano; interessi e dati non vengono modificati.

-- Limite acquisti: configurazione e default a 6.
alter table public.market_settings
  alter column max_purchases_per_team set default 6;

update public.market_settings
   set max_purchases_per_team = 6
 where id = 1;

comment on column public.market_settings.max_purchases_per_team is
  'Massimo acquisti completati per società; default 6, configurabile dal SUPER ADMIN.';

create or replace function public.market_purchase_limit()
returns integer
language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select max_purchases_per_team from public.market_settings where id = 1),
    6);
$$;

-- Apertura della sola programmazione automatica: 08/01/2027
-- 00:00 Europe/Rome, così il cron del mattino crea le aste della
-- prima serata automatica (venerdì 08/01/2027 21:00).
-- market_auctions_open_at() resta 01/01/2027 per manuali/proposte.
create or replace function public.market_auto_auctions_open_at()
returns timestamptz
language sql stable security definer set search_path = public
as $$
  select '2027-01-08 00:00:00 Europe/Rome'::timestamptz;
$$;

revoke all on function public.market_auto_auctions_open_at()
  from public, anon;
grant execute on function public.market_auto_auctions_open_at()
  to authenticated;

-- Allinea scheduling automatico, preview e testo notifica apertura
-- mercato senza riscrivere i corpi: sostituzioni mirate con
-- verifica che ogni sostituzione sia avvenuta.
do $$
declare
  v_def text;
  v_new text;
begin
  -- Scheduling automatico: niente nuove aste automatiche prima
  -- dell'08/01/2027; slot mai prima di quella data.
  v_def := pg_get_functiondef(
    'public.market_schedule_auto_auction_internal(uuid,timestamptz)'::regprocedure);
  v_new := replace(v_def,
    'or p_now < public.market_auctions_open_at() then',
    'or p_now < public.market_auto_auctions_open_at() then');
  v_new := replace(v_new,
    'greatest(p_now + interval ''2 hours'', public.market_auctions_open_at())',
    'greatest(p_now + interval ''2 hours'', public.market_auto_auctions_open_at())');
  if v_new = v_def
     or position('market_auto_auctions_open_at' in v_new) = 0 then
    raise exception 'v45: patch market_schedule_auto_auction_internal non applicata';
  end if;
  execute v_new;

  -- Preview: i recuperi di aste esistenti restano alla prossima
  -- serata consentita; le nuove previsioni automatiche partono
  -- dall'08/01/2027. Espone anche auto_auctions_open_at.
  v_def := pg_get_functiondef(
    'public.market_auto_auction_preview_internal(timestamptz)'::regprocedure);
  v_new := replace(v_def,
    E'    v_slot := public.market_preview_find_auction_slot(\n      v_floor, v_occupied, null);',
    E'    v_slot := public.market_preview_find_auction_slot(\n      greatest(v_floor, public.market_auto_auctions_open_at()),\n      v_occupied, null);');
  v_new := replace(v_new,
    '''auctions_open_at'', public.market_auctions_open_at(),',
    '''auctions_open_at'', public.market_auctions_open_at(),'
      || E'\n    ''auto_auctions_open_at'', public.market_auto_auctions_open_at(),');
  v_new := replace(v_new,
    'when p_now < public.market_auctions_open_at()',
    'when p_now < public.market_auto_auctions_open_at()');
  if v_new = v_def
     or position('auto_auctions_open_at' in v_new) = 0 then
    raise exception 'v45: patch market_auto_auction_preview_internal non applicata';
  end if;
  execute v_new;

  -- Notifica apertura mercato: diretti dal 01/01, automatiche
  -- dall'08/01, limite dinamico già presente (6/6).
  v_def := pg_get_functiondef(
    'public.push_run_scheduled_checks()'::regprocedure);
  v_new := replace(v_def,
    'sono aperti gli acquisti: diretti per gli interessi ',
    'sono aperti gli acquisti diretti per gli interessi ');
  v_new := replace(v_new,
    'unici e aste per i giocatori contesi. Controlla Svincolati ',
    'unici. Le aste automatiche per i giocatori contesi partono '
      || 'venerdì 08/01/2027 alle 21:00; resta possibile proporre '
      || 'una data nei giorni senza Serie A. Controlla Svincolati ');
  if position('08/01/2027' in v_new) = 0 then
    -- Testo già allineato in una riesecuzione: nessuna azione.
    null;
  else
    execute v_new;
  end if;
end;
$$;

-- Verifiche consigliate dopo l'applicazione (sola lettura):
-- select public.market_purchase_limit();  -- atteso: 6
-- select max_purchases_per_team from public.market_settings where id = 1;
--   atteso: 6
-- select public.market_purchases_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-01 00:00:00 (diretti invariati)
-- select public.market_auctions_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-01 00:00:00 (manuali/proposte invariate)
-- select public.market_auto_auctions_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-08 00:00:00
-- select (public.market_auto_auction_preview()->>'next_predicted_at')
--          ::timestamptz at time zone 'Europe/Rome';
--   atteso: venerdì 2027-01-08 21:00:00, salvo slot occupati
--   o automazione disattivata (richiede account attivo).
-- select scheduled_at at time zone 'Europe/Rome', status, scheduling_mode
--   from public.auctions
--  where status in ('scheduled','waiting') order by scheduled_at;
--   atteso: le 2 aste del 12/01/2027 invariate; nessuna automatica
--   prima dell'08/01/2027.
