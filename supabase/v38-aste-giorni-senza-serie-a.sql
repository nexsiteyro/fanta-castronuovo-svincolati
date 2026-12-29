-- FANTA CASTRONUOVO - Aste nei giorni senza Serie A e acquisti
-- diretti dal 01/01/2027 (v38, 2026-12-29)
-- Migrazione idempotente da eseguire DOPO mercato-aste-2027.sql,
-- acquisti-limite-5.sql, aste-automatiche-previsioni.sql,
-- v30-probabili-recency-proposta-data-aste.sql,
-- v36-acquisto-diretto-terzo-giorno.sql e
-- v37-aste-dal-12-gennaio.sql.
--
-- Decisione ste 2026-12-29: limitare le aste a martedì/giovedì è
-- scomodo. Le aste sono disponibili nei giorni in cui NON si gioca
-- in Serie A, includendo il 1 gennaio 2027. Calendario Serie A
-- verificato: partite 2-3, 5-7, 9-11, 15-18, 22-25 gennaio 2027;
-- 22ª giornata nominale 31 gennaio (anticipi/posticipi non ancora
-- ufficiali, probabile 29 gennaio-1 febbraio). Giorni abilitati:
-- 1, 4, 8, 12, 13, 14, 19, 20, 21, 26, 27, 28 gennaio e 2, 3
-- febbraio 2027. Dopo il 3 febbraio 2027, finché il calendario non
-- viene aggiornato, restano consentiti martedì, mercoledì e giovedì
-- (regola dichiarata, nessun calendario inventato): per estendere
-- la lista basta sostituire market_auction_day_allowed().
--
-- Aste automatiche: prima serata consentita dal 01/01/2027 21:00
-- Europe/Rome, poi serate consentite successive, slot 21:00-22:50
-- ogni 10 minuti, massimo 12 per sera, overflow alla prossima
-- serata consentita, recupero alla prossima serata consentita se
-- l'asta non è avviata entro le 23:59. Proposte/spostamenti/
-- programmazione manuale: solo giorni consentiti, preavviso minimo
-- 2 ore, slot invariati; il SUPER ADMIN ha gli stessi giorni.
-- Le aste già programmate il 12/01/2027 restano valide (giorno
-- consentito) e NON vengono spostate: la preview tiene conto degli
-- slot già occupati.
--
-- Acquisti diretti: spostati dal 03/01 al 01/01/2027 per gli
-- interessi già unici a dicembre. Chi diventa unico dopo il
-- 01/01/2027 attende 2 giorni (come la revoca SUPER ADMIN).
-- Invariati: prezzo 1 credito, limite 5 acquisti, revoca,
-- mercato/interessi.

-- Apertura aste: 01/01/2027 00:00 Europe/Rome, così l'automazione
-- del mattino crea già le aste della sera (prima sessione venerdì
-- 01/01/2027 alle 21:00, giorno senza Serie A).
create or replace function public.market_auctions_open_at()
returns timestamptz
language sql stable security definer set search_path = public
as $$
  select '2027-01-01 00:00:00 Europe/Rome'::timestamptz;
$$;

revoke all on function public.market_auctions_open_at() from public, anon;
grant execute on function public.market_auctions_open_at() to authenticated;

-- Giorni consentiti per le aste (data Europe/Rome).
create or replace function public.market_auction_day_allowed(p_date date)
returns boolean
language sql immutable security definer set search_path = public
as $$
  select case
    when p_date is null then false
    when p_date < date '2027-01-01' then false
    when p_date <= date '2027-02-03' then p_date in (
      date '2027-01-01', date '2027-01-04', date '2027-01-08',
      date '2027-01-12', date '2027-01-13', date '2027-01-14',
      date '2027-01-19', date '2027-01-20', date '2027-01-21',
      date '2027-01-26', date '2027-01-27', date '2027-01-28',
      date '2027-02-02', date '2027-02-03'
    )
    else extract(isodow from p_date)::integer in (2, 3, 4)
  end;
$$;

revoke all on function public.market_auction_day_allowed(date)
  from public, anon;
grant execute on function public.market_auction_day_allowed(date)
  to authenticated;

-- Acquisto diretto: interessi già unici a dicembre acquistabili dal
-- 01/01/2027 00:00 Europe/Rome; chi diventa unico dopo l'apertura
-- attende 2 giorni, come il reset da revoca SUPER ADMIN.
create or replace function public.market_direct_eligible_at(
  p_state public.player_market_state
) returns timestamptz
language sql stable security definer set search_path = public
as $$
  select case
    when p_state.interest_count <> 1 or p_state.single_since is null then null
    else greatest(
      public.market_purchases_open_at(),
      (case
         when p_state.single_since < public.market_purchases_open_at()
           then public.market_purchases_open_at() - interval '2 days'
         else p_state.single_since
       end) + interval '2 days',
      coalesce(p_state.direct_reset_at, '-infinity'::timestamptz)
        + interval '2 days'
    )
  end;
$$;

-- Allocazione slot reale: serate consentite (giorni senza Serie A),
-- 21:00 Europe/Rome, slot ogni 10 minuti, massimo 12 per sera.
-- Recupero: prossima serata consentita dopo il giorno previsto.
create or replace function public.market_find_auction_slot(
  p_not_before timestamptz,
  p_exclude_auction_id uuid default null,
  p_recovery_from date default null
) returns timestamptz
language plpgsql stable security definer set search_path = public
as $$
declare
  v_floor timestamptz := greatest(
    coalesce(p_not_before, now()),
    public.market_auctions_open_at()
  );
  v_start_date date := (v_floor at time zone 'Europe/Rome')::date;
  v_date date;
  v_slot timestamptz;
  v_i integer;
  v_offset integer;
begin
  if p_recovery_from is not null
     and v_start_date <= p_recovery_from then
    v_start_date := p_recovery_from + 1;
  end if;
  v_offset := 0;
  while v_offset < 400 loop
    v_date := v_start_date + v_offset;
    if public.market_auction_day_allowed(v_date) then
      for v_i in 0..11 loop
        v_slot := ((v_date::timestamp + time '21:00')
                     at time zone 'Europe/Rome')
          + (v_i * interval '10 minutes');
        if v_slot >= v_floor
           and public.market_auction_slot_available(
                 v_slot, p_exclude_auction_id) then
          return v_slot;
        end if;
      end loop;
    end if;
    v_offset := v_offset + 1;
  end loop;
  raise exception 'Nessuno slot asta disponibile nel calendario consentito.';
end;
$$;

-- Stessa costruzione delle date per la preview in sola lettura,
-- sugli slot simulati (aste esistenti + recuperi/previsioni già
-- allocati, incluse le aste già programmate il 12/01/2027).
create or replace function public.market_preview_find_auction_slot(
  p_not_before timestamptz,
  p_occupied timestamptz[] default '{}'::timestamptz[],
  p_recovery_from date default null
) returns timestamptz
language plpgsql stable security definer set search_path = public
as $$
declare
  v_floor timestamptz := greatest(
    coalesce(p_not_before, now()),
    public.market_auctions_open_at()
  );
  v_start_date date := (v_floor at time zone 'Europe/Rome')::date;
  v_date date;
  v_slot timestamptz;
  v_i integer;
  v_offset integer;
begin
  if p_recovery_from is not null
     and v_start_date <= p_recovery_from then
    v_start_date := p_recovery_from + 1;
  end if;
  v_offset := 0;
  while v_offset < 400 loop
    v_date := v_start_date + v_offset;
    if public.market_auction_day_allowed(v_date) then
      for v_i in 0..11 loop
        v_slot := ((v_date::timestamp + time '21:00')
                     at time zone 'Europe/Rome')
          + (v_i * interval '10 minutes');
        if v_slot >= v_floor
           and public.market_preview_slot_available(v_slot, p_occupied) then
          return v_slot;
        end if;
      end loop;
    end if;
    v_offset := v_offset + 1;
  end loop;
  raise exception 'Nessuno slot asta disponibile nel calendario consentito.';
end;
$$;

-- Validazione slot per proposte/spostamenti/programmazione manuale:
-- solo giorni consentiti, fascia 21:00-22:50 ogni 10 minuti,
-- preavviso 2 ore, nessun conflitto, massimo 12 per sera.
create or replace function public.auction_validate_schedule_slot(
  p_scheduled_at timestamptz,
  p_exclude_auction_id uuid default null
) returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_local timestamp;
  v_evening_count integer;
begin
  if p_scheduled_at is null then
    raise exception 'Scegli la data dell’asta.';
  end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 01/01/2027 (prima sessione venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A).';
  end if;
  if p_scheduled_at < now() + interval '2 hours' then
    raise exception 'Serve un preavviso minimo di 2 ore per spostare un’asta.';
  end if;
  v_local := p_scheduled_at at time zone 'Europe/Rome';
  if not public.market_auction_day_allowed(v_local::date) then
    raise exception 'Data non consentita: le aste si svolgono solo nei giorni senza Serie A (1, 4, 8, 12, 13, 14, 19, 20, 21, 26, 27 e 28 gennaio, 2 e 3 febbraio 2027; dopo il 3 febbraio martedì, mercoledì o giovedì).';
  end if;
  if extract(hour from v_local)::integer < 21
     or extract(hour from v_local)::integer > 22
     or extract(minute from v_local)::integer % 10 <> 0
     or extract(second from v_local) <> 0 then
    raise exception 'Orario non consentito: scegli uno slot serale dalle 21:00 alle 22:50, ogni 10 minuti.';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('fanta-auction-slot:' || to_char(v_local, 'YYYY-MM-DD'), 0)
  );

  if exists (
    select 1 from public.auctions a
     where a.status in ('scheduled','waiting','live','paused','awaiting_validation')
       and (p_exclude_auction_id is null or a.id <> p_exclude_auction_id)
       and a.scheduled_at > p_scheduled_at - interval '10 minutes'
       and a.scheduled_at < p_scheduled_at + interval '10 minutes'
  ) then
    raise exception 'Slot già occupato da un’altra asta: scegli un altro orario serale o un altro giorno senza Serie A.';
  end if;

  select count(*) into v_evening_count
    from public.auctions a
   where a.status in ('scheduled','waiting','live','paused','awaiting_validation')
     and (p_exclude_auction_id is null or a.id <> p_exclude_auction_id)
     and (a.scheduled_at at time zone 'Europe/Rome')::date = v_local::date;
  if v_evening_count >= 12 then
    raise exception 'Serata completa: massimo 12 aste. Scegli un altro giorno senza Serie A.';
  end if;
end;
$$;

create or replace function public.auction_propose_date(
  p_player_id uuid,
  p_date date,
  p_time time default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_actor();
  v_player public.players;
  v_auction public.auctions;
  v_previous_at timestamptz;
  v_scheduled_at timestamptz;
  v_slot integer;
  v_count integer;
  v_eligible integer;
  v_is_interested boolean;
  v_created boolean := false;
begin
  perform public.market_purchase_limit_lock();
  if p_player_id is null or p_date is null then
    raise exception 'Scegli giocatore e data dell’asta.';
  end if;
  if not public.market_auction_day_allowed(p_date) then
    raise exception 'Data non consentita: le aste si svolgono solo nei giorni senza Serie A (1, 4, 8, 12, 13, 14, 19, 20, 21, 26, 27 e 28 gennaio, 2 e 3 febbraio 2027; dopo il 3 febbraio martedì, mercoledì o giovedì).';
  end if;
  if p_time is not null and (
       p_time < time '21:00' or p_time > time '22:50'
       or extract(minute from p_time)::integer % 10 <> 0
       or extract(second from p_time) <> 0) then
    raise exception 'Orario non consentito: scegli uno slot dalle 21:00 alle 22:50, ogni 10 minuti, oppure lascia il primo slot libero.';
  end if;

  perform public.auction_lock_player(p_player_id);
  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  if v_player.market_status <> 'available' then
    raise exception 'Giocatore già acquistato: asta non programmabile.';
  end if;

  select exists (
    select 1 from public.interests i
     where i.player_id = p_player_id and i.admin_id = v_actor.id
  ) or exists (
    select 1
      from public.auctions a
      join public.auction_participants ap on ap.auction_id = a.id
     where a.player_id = p_player_id
       and a.status in ('scheduled','waiting')
       and ap.profile_id = v_actor.id
       and ap.status = 'active'
  ) into v_is_interested;

  if v_actor.role <> 'super_admin' and not v_is_interested then
    raise exception 'Solo una società interessata/partecipante o il SUPER ADMIN può proporre la data di questa asta.'
      using errcode = '42501';
  end if;

  select count(distinct i.admin_id),
         count(distinct i.admin_id) filter (
           where public.market_occupied_purchase_slots(p.id) <
                 public.market_purchase_limit()
             and public.market_completed_purchases(p.id) <
                 public.market_purchase_limit())
    into v_count, v_eligible
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';

  if v_count < 2 then
    raise exception 'Asta non programmabile: servono almeno due società interessate. Con un solo interesse vale la regola dell’acquisto diretto a 1 credito dal 01/01/2027 (interessi di dicembre) o dopo 2 giorni da quando l’interesse è diventato unico.';
  end if;
  if v_eligible < 2 then
    raise exception 'Asta non programmabile: servono almeno due società interessate con un posto acquisti libero.';
  end if;

  select * into v_auction
    from public.auctions
   where player_id = p_player_id
     and status in ('scheduled','waiting','live','paused','awaiting_validation')
   order by created_at desc
   limit 1
   for update;

  if found and (v_auction.status not in ('scheduled','waiting')
                or v_auction.started_at is not null) then
    raise exception 'Asta già iniziata o conclusa: la data non può più essere spostata.';
  end if;
  v_previous_at := v_auction.scheduled_at;

  if p_time is not null then
    v_scheduled_at := (p_date + p_time) at time zone 'Europe/Rome';
    perform public.auction_validate_schedule_slot(v_scheduled_at, v_auction.id);
  else
    v_scheduled_at := null;
    for v_slot in 0..11 loop
      begin
        perform public.auction_validate_schedule_slot(
          ((p_date + time '21:00') + (v_slot * interval '10 minutes'))
            at time zone 'Europe/Rome',
          v_auction.id
        );
        v_scheduled_at :=
          ((p_date + time '21:00') + (v_slot * interval '10 minutes'))
            at time zone 'Europe/Rome';
        exit;
      exception when others then
        if v_slot = 11 then raise; end if;
      end;
    end loop;
  end if;

  if v_auction.id is null then
    begin
      insert into public.auctions(
        player_id, player_name, player_role, player_team, player_quotation,
        scheduled_at, original_scheduled_at, status, scheduling_mode,
        is_recovery, auto_managed, manual_override_at, created_by,
        schedule_proposed_by, schedule_proposed_by_team_name,
        schedule_proposed_at, schedule_proposal_count)
      values (
        v_player.id, v_player.name, v_player.role, v_player.team,
        v_player.quotation, v_scheduled_at, v_scheduled_at, 'scheduled',
        'proposed', false, false, now(), v_actor.id,
        v_actor.id, v_actor.team_name, now(), 1)
      returning * into v_auction;
      v_created := true;
    exception when unique_violation then
      raise exception 'Esiste già un’asta aperta o da validare per questo giocatore.';
    end;
    insert into public.auction_participants(auction_id, profile_id, team_name)
    select v_auction.id, p.id, p.team_name
      from public.interests i
      join public.profiles p on p.id = i.admin_id
     where i.player_id = p_player_id and p.active = true and p.role = 'admin'
       and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
       and public.market_completed_purchases(p.id) < public.market_purchase_limit();
  else
    perform public.auction_reconcile_participants(v_auction.id);
    update public.auctions
       set scheduled_at = v_scheduled_at,
           original_scheduled_at = coalesce(original_scheduled_at, scheduled_at),
           status = 'scheduled',
           scheduling_mode = 'proposed',
           is_recovery = false,
           auto_managed = false,
           manual_override_at = now(),
           schedule_proposed_by = v_actor.id,
           schedule_proposed_by_team_name = v_actor.team_name,
           schedule_proposed_at = now(),
           schedule_proposal_count = schedule_proposal_count + 1
     where id = v_auction.id
     returning * into v_auction;
    update public.auction_participants
       set joined_at = null
     where auction_id = v_auction.id and status = 'active';
    delete from public.auction_presence where auction_id = v_auction.id;
  end if;

  update public.player_market_state
     set auto_schedule_suppressed_at = null,
         auto_schedule_suppressed_by = null
   where player_id = p_player_id;

  perform public.auction_log(
    v_auction.id, v_actor,
    case when v_created then 'date_proposed_created' else 'date_proposed' end,
    jsonb_build_object(
      'previous_scheduled_at', v_previous_at,
      'scheduled_at', v_scheduled_at,
      'proposed_by', v_actor.team_name,
      'participants', v_eligible,
      'interests', v_count,
      'scheduling_mode', 'proposed'
    )
  );
  perform public.log_activity(
    v_actor.id, 'auction_date_proposed',
    v_actor.team_name || ' ha proposto/spostato l’asta di ' || v_player.name ||
      ' a ' || to_char(v_scheduled_at at time zone 'Europe/Rome',
                         'DD/MM/YYYY HH24:MI'),
    jsonb_build_object('auction_id', v_auction.id, 'player_id', p_player_id,
                       'previous_scheduled_at', v_previous_at,
                       'scheduled_at', v_scheduled_at)
  );
  return public.auction_result(v_auction) || jsonb_build_object(
    'proposed_by', v_actor.team_name,
    'previous_scheduled_at', v_previous_at,
    'created', v_created
  );
end;
$$;

-- Allinea i messaggi d'errore delle altre funzioni esistenti
-- (programmazione manuale, avvio, acquisto diretto) senza
-- riscriverne i corpi.
do $$
declare
  v_fn record;
  v_def text;
  v_new text;
begin
  for v_fn in
    select p.oid
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and (p.prosrc like '%12/01/2027%'
            or p.prosrc like '%terzo giorno (dopo 2 giorni)%')
  loop
    v_def := pg_get_functiondef(v_fn.oid);
    v_new := v_def;
    v_new := replace(v_new,
      'Le aste possono essere programmate solo dal 12/01/2027 (prima sessione martedì 12/01/2027 alle 21:00).',
      'Le aste possono essere programmate solo dal 01/01/2027 (prima sessione venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A).');
    v_new := replace(v_new,
      'Le aste aprono martedì 12/01/2027 alle 21:00.',
      'Le aste aprono venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A.');
    v_new := replace(v_new,
      'acquisto diretto dal terzo giorno (dopo 2 giorni)',
      'acquisto diretto a 1 credito dal 01/01/2027 (interessi di dicembre) o dopo 2 giorni da quando l’interesse è diventato unico');
    v_new := replace(v_new,
      'acquisto diretto a 1 credito dal terzo giorno (dopo 2 giorni)',
      'acquisto diretto a 1 credito dal 01/01/2027 (interessi di dicembre) o dopo 2 giorni da quando l’interesse è diventato unico');
    if v_new <> v_def then
      execute v_new;
    end if;
  end loop;
end;
$$;

-- Nessuno spostamento delle aste già programmate: il 12/01/2027 è
-- un giorno consentito e gli slot occupati restano occupati.

-- Verifiche consigliate dopo l'applicazione (sola lettura):
-- select public.market_auctions_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-01 00:00:00
-- select public.market_purchases_open_at() at time zone 'Europe/Rome';
--   atteso: 2027-01-01 00:00:00
-- select d::date, public.market_auction_day_allowed(d::date)
--   from generate_series(date '2027-01-01', date '2027-02-10',
--                        interval '1 day') d order by 1;
--   atteso: true solo 1,4,8,12,13,14,19,20,21,26,27,28 gennaio,
--   2,3 febbraio; dal 4 febbraio true martedì/mercoledì/giovedì
--   (4, 9, 10 febbraio 2027).
-- select min(public.market_direct_eligible_at(s))
--          at time zone 'Europe/Rome'
--   from public.player_market_state s where s.interest_count = 1;
--   atteso: 2027-01-01 00:00:00 (se ci sono interessi unici di
--   dicembre)
-- select (public.market_auto_auction_preview()->>'next_predicted_at')
--          ::timestamptz at time zone 'Europe/Rome';
--   atteso: venerdì 2027-01-01 21:00:00, salvo slot già occupati
--   quel giorno o automazione disattivata.
-- select scheduled_at at time zone 'Europe/Rome', status
--   from public.auctions
--  where status in ('scheduled','waiting')
--    and (scheduled_at at time zone 'Europe/Rome')::date
--        = date '2027-01-12'
--  order by scheduled_at;
--   atteso: le aste già programmate il 12/01/2027, invariate.
