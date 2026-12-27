-- FANTA CASTRONUOVO - Aste spostate alla settimana successiva (v37, 2026-12-27)
-- Migrazione idempotente da eseguire DOPO mercato-aste-2027.sql,
-- acquisti-limite-5.sql, aste-automatiche-previsioni.sql,
-- v30-probabili-recency-proposta-data-aste.sql e
-- v36-acquisto-diretto-terzo-giorno.sql.
--
-- Regola aggiornata da ste il 2026-12-27: le aste sono spostate alla
-- settimana successiva perché nella settimana del 5/7 gennaio si gioca.
-- Prima sessione: martedì 12/01/2027 alle 21:00 Europe/Rome, poi
-- giovedì 14/01/2027 e seguenti martedì/giovedì 21:00-22:50.
-- Invariati: acquisti diretti dal terzo giorno (03/01/2027 per gli
-- interessi di dicembre), mercato/interessi, limite 5 acquisti,
-- recovery mercoledì / martedì successivo, proposta data mar/mer/gio.
--
-- market_auctions_open_at() restituisce le 00:00 del 12/01/2027 così
-- l'automazione del mattino del 12 crea già le aste della sera; gli
-- slot restano 21:00-22:50 e nessuna asta può svolgersi prima di
-- martedì 12/01/2027 alle 21:00.

create or replace function public.market_auctions_open_at()
returns timestamptz
language sql stable security definer set search_path = public
as $$
  select '2027-01-12 00:00:00 Europe/Rome'::timestamptz;
$$;

revoke all on function public.market_auctions_open_at() from public, anon;
grant execute on function public.market_auctions_open_at() to authenticated;

-- Sposta l'apertura delle sole funzioni asta da
-- market_purchases_open_at() (01/01/2027, resta per gli acquisti
-- diretti) a market_auctions_open_at() (12/01/2027), senza riscrivere
-- i corpi delle funzioni. direct_purchase_internal e
-- market_direct_eligible_at NON sono toccate.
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
       and p.proname in (
         'market_find_auction_slot',
         'market_schedule_auto_auction_internal',
         'market_run_auction_automation_internal',
         'market_interest_transition_trigger',
         'market_profile_transition_trigger',
         'auction_schedule',
         'auction_reschedule',
         'auction_start',
         'auction_admin_repeat',
         'market_preview_find_auction_slot',
         'auction_validate_schedule_slot'
       )
       and p.prosrc like '%market_purchases_open_at%'
  loop
    v_def := pg_get_functiondef(v_fn.oid);
    v_def := replace(
      v_def,
      'public.market_purchases_open_at()',
      'public.market_auctions_open_at()'
    );
    v_def := replace(
      v_def,
      'Le aste possono essere programmate solo dal 01/01/2027.',
      'Le aste possono essere programmate solo dal 12/01/2027 (prima sessione martedì 12/01/2027 alle 21:00).'
    );
    v_def := replace(
      v_def,
      'Le aste aprono il 01/01/2027.',
      'Le aste aprono martedì 12/01/2027 alle 21:00.'
    );
    execute v_def;
  end loop;
end;
$$;

-- Preview automatica: floor e stato before_opening sulle aste (12/01),
-- mantenendo purchases_open_at (01/01) nel payload e aggiungendo
-- auctions_open_at.
do $$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'market_auto_auction_preview_internal';

  if v_def is not null then
    v_def := replace(
      v_def,
      E'v_floor := greatest(\n    p_now + interval ''2 hours'',\n    public.market_purchases_open_at()\n  );',
      E'v_floor := greatest(\n    p_now + interval ''2 hours'',\n    public.market_auctions_open_at()\n  );'
    );
    v_def := replace(
      v_def,
      'when p_now < public.market_purchases_open_at()',
      'when p_now < public.market_auctions_open_at()'
    );
    if position('auctions_open_at' in v_def) = 0 then
      v_def := replace(
        v_def,
        '''purchases_open_at'', public.market_purchases_open_at(),',
        '''purchases_open_at'', public.market_purchases_open_at(), ''auctions_open_at'', public.market_auctions_open_at(),'
      );
    end if;
    execute v_def;
  end if;
end;
$$;

-- Eventuali aste già programmate prima della nuova apertura vengono
-- spostate, in ordine, nei primi slot liberi dal 12/01/2027 21:00.
-- (Al 27/12/2026 non risultano aste visibili: in quel caso è un no-op.)
do $$
declare
  v_auction record;
  v_slot timestamptz;
begin
  perform public.market_slot_lock();
  for v_auction in
    select *
      from public.auctions
     where status in ('scheduled', 'waiting')
       and started_at is null
       and scheduled_at < '2027-01-12 21:00:00 Europe/Rome'::timestamptz
     order by scheduled_at, created_at
     for update
  loop
    v_slot := public.market_find_auction_slot(
      public.market_auctions_open_at(), v_auction.id, null);
    update public.auctions
       set scheduled_at = v_slot,
           status = 'scheduled',
           updated_at = now()
     where id = v_auction.id;
    insert into public.auction_events(auction_id, actor_team_name, action, details)
    values (v_auction.id, 'Sistema', 'rescheduled_auctions_opening_v37',
      jsonb_build_object(
        'previous_scheduled_at', v_auction.scheduled_at,
        'scheduled_at', v_slot));
  end loop;
end;
$$;

-- Verifiche consigliate dopo l'applicazione (sola lettura):
-- select public.market_auctions_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-12 00:00:00
-- select public.market_purchases_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-01 00:00:00 (acquisti diretti invariati)
-- select (public.market_auto_auction_preview()->>'next_predicted_at')
--          ::timestamptz at time zone 'Europe/Rome';
--   atteso: martedì 2027-01-12 21:00:00 (se ci sono giocatori con
--   almeno due interessi eleggibili e automazione attiva)
-- select count(*) from public.auctions
--  where status in ('scheduled','waiting','live','paused','awaiting_validation')
--    and scheduled_at < '2027-01-12 21:00:00 Europe/Rome'::timestamptz;
--   atteso: 0
