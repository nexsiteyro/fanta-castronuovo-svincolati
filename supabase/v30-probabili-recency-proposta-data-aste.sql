-- FANTA CASTRONUOVO v30
-- 1) Probabili coerenti con recency/gerarchia recente e fonte automatica
--    Sky Sport-first (lettura programmata Muse, nessuno scraping nel
--    portale e nessuna copia integrale di testi: solo categoria, motivo
--    breve, fonte e data per i 200 giocatori in rosa).
-- 2) Proposta data asta da società interessata/partecipante o SUPER ADMIN:
--    spostamento immediato solo nei giorni senza Serie A Europe/Rome,
--    fascia 21:00-22:50, slot ogni 10 minuti, senza conflitti.
-- Idempotente. Non modifica rose, crediti, account, Comparatore o limite 5.

-- ---------------------------------------------------- Probabili: recency
alter table public.roster_player_factors
  add column if not exists last_appearance_at date,
  add column if not exists last_start_at date,
  add column if not exists recent_matches smallint,
  add column if not exists recent_appearances smallint,
  add column if not exists recent_starts smallint,
  add column if not exists recent_bench smallint,
  add column if not exists recent_minutes smallint,
  add column if not exists hierarchy_rank smallint,
  add column if not exists hierarchy_note text not null default '',
  add column if not exists recent_source_name text not null default '',
  add column if not exists recent_source_url text not null default '',
  add column if not exists recent_updated_at timestamptz,
  add column if not exists baseline_mp smallint,
  add column if not exists baseline_starts smallint,
  add column if not exists baseline_minutes smallint,
  add column if not exists baseline_at timestamptz;

alter table public.roster_player_factors
  drop constraint if exists roster_player_factors_recent_nonnegative_check;
alter table public.roster_player_factors
  add constraint roster_player_factors_recent_nonnegative_check check (
    coalesce(recent_matches, 0) >= 0 and
    coalesce(recent_appearances, 0) >= 0 and
    coalesce(recent_starts, 0) >= 0 and
    coalesce(recent_bench, 0) >= 0 and
    coalesce(recent_minutes, 0) >= 0 and
    coalesce(hierarchy_rank, 0) >= 0
  );

comment on column public.roster_player_factors.last_appearance_at is
  'Ultima presenza di campionato nota; aggiornata dal job automatico, prevale sui totali stagionali';
comment on column public.roster_player_factors.recent_starts is
  'Titolarità nelle ultime partite di club considerate dal job automatico';
comment on column public.roster_player_factors.recent_bench is
  'Panchine recenti note; per i portieri segnala la gerarchia attuale';
comment on column public.roster_player_factors.hierarchy_note is
  'Nota breve e fattuale sulla gerarchia recente di ruolo/club';

-- Baseline per delta automatici futuri dalla sync aggregata esistente.
update public.roster_player_factors
   set baseline_mp = coalesce(baseline_mp, mp),
       baseline_starts = coalesce(baseline_starts, starts),
       baseline_minutes = coalesce(baseline_minutes, minutes),
       baseline_at = coalesce(baseline_at, updated_at)
 where baseline_at is null;

-- ------------------------------------------- Probabili: fonte automatica
alter table public.lineup_status
  add column if not exists source_kind text not null default 'manual',
  add column if not exists source_checked_at timestamptz;

update public.lineup_status
   set source_kind = case
         when source_name ilike '%automatico%' or source_name ilike '%sky sport%'
           then 'automatic' else 'manual' end,
       source_checked_at = coalesce(source_checked_at, updated_at)
 where source_kind is null or source_checked_at is null;

alter table public.lineup_status
  drop constraint if exists lineup_status_status_check;
alter table public.lineup_status
  add constraint lineup_status_status_check check (
    status in ('titolare','ballottaggio','panchina','indisponibile','dati_insufficienti')
  );
alter table public.lineup_status
  drop constraint if exists lineup_status_source_kind_check;
alter table public.lineup_status
  add constraint lineup_status_source_kind_check check (
    source_kind in ('manual','automatic')
  );

comment on column public.lineup_status.source_kind is
  'manual = correzione SUPER ADMIN; automatic = categoria minima salvata dal job Sky-first/fallback';
comment on column public.lineup_status.source_checked_at is
  'Data/ora in cui la fonte Probabili è stata verificata dal job automatico';

-- Seed v30 verificato il 16/12/2026. Sky Sport non aveva ancora pubblicato
-- le probabili della 16ª giornata: fallback pubblico aggiornato quel giorno,
-- dichiarato onestamente. Nessuna percentuale viene salvata o mostrata.
-- Corvi: recency/gerarchia persistente, non solo override temporaneo.
update public.roster_player_factors
   set last_appearance_at = date '2026-10-24',
       last_start_at = date '2026-10-24',
       recent_matches = 5,
       recent_appearances = 0,
       recent_starts = 0,
       recent_bench = 5,
       recent_minutes = 0,
       hierarchy_rank = 2,
       hierarchy_note = 'Secondo portiere: Daffara titolare nelle ultime partite',
       recent_source_name = 'Verifica automatica Probabili 16/12/2026 (Sky non ancora pubblicato; fallback pubblico)',
       recent_source_url = 'https://legaf.it/probabili-formazioni-serie-a',
       recent_updated_at = '2026-12-16 18:45:00 Europe/Rome'::timestamptz
 where lower(roster_name) = 'corvi';

with seed(roster_name, status, reason) as (
  values
    ('Corvi','panchina','Secondo portiere: Daffara titolare nelle ultime partite; ultima presenza 24 ottobre.'),
    ('Martinez Jo.','ballottaggio','Ballottaggio in porta con Provedel nelle probabili aggiornate il 16/12; da ricontrollare con Sky Sport.'),
    ('Provedel','ballottaggio','Ballottaggio in porta con Martinez Jo. nelle probabili aggiornate il 16/12; da ricontrollare con Sky Sport.'),
    ('Perri','ballottaggio','Ballottaggio in porta con Mascardi nelle probabili aggiornate il 16/12; da ricontrollare con Sky Sport.'),
    ('Doekhi','ballottaggio','Ballottaggio difensivo con Leite nelle probabili aggiornate il 16/12.'),
    ('Tavares N.','ballottaggio','In vantaggio ma in ballottaggio con Pedraza nelle probabili aggiornate il 16/12.'),
    ('Tiago Gabriel','ballottaggio','Ballottaggio difensivo con Gaspar nelle probabili aggiornate il 16/12.'),
    ('Pavlovic','ballottaggio','In vantaggio ma in ballottaggio con Tomori nelle probabili aggiornate il 16/12.'),
    ('Douglas Luiz','ballottaggio','Alternative recenti di centrocampo avanti nelle probabili aggiornate il 16/12: titolarità da verificare.'),
    ('Conceicao','ballottaggio','Ballottaggio offensivo nelle probabili aggiornate il 16/12.'),
    ('Kolo Muani','ballottaggio','In vantaggio ma in ballottaggio con Conceicao nelle probabili aggiornate il 16/12.'),
    ('Chalobah T.','ballottaggio','Ballottaggio difensivo con Kempf nelle probabili aggiornate il 16/12.'),
    ('Kempf','ballottaggio','Ballottaggio difensivo con Chalobah T. nelle probabili aggiornate il 16/12.'),
    ('Fagioli','ballottaggio','Alternative di centrocampo avanti nelle probabili aggiornate il 16/12: titolarità da verificare.'),
    ('Esposito Se.','ballottaggio','Ballottaggio offensivo nelle probabili aggiornate il 16/12.'),
    ('Raimondo','ballottaggio','Bobcek avanti nelle probabili aggiornate il 16/12: titolarità da verificare.'),
    ('Basic','ballottaggio','In vantaggio ma in ballottaggio con Perez K. nelle probabili aggiornate il 16/12.'),
    ('Spinazzola','panchina','Marin R. avanti nelle probabili aggiornate il 16/12: al momento seconda scelta.'),
    ('Marin R.','ballottaggio','Gerarchia difensiva non stabile nelle probabili aggiornate il 16/12: ballottaggio.'),
    ('Baldanzi','panchina','In panchina nelle probabili aggiornate il 16/12, dopo lo spezzone recente.'),
    ('Dybala','ballottaggio','Ballottaggio offensivo con Mora nelle probabili aggiornate il 16/12.'),
    ('Konè M.','ballottaggio','Posto a centrocampo conteso nelle probabili aggiornate il 16/12.'),
    ('Celik','ballottaggio','Ballottaggio sulla fascia nelle probabili aggiornate il 16/12.')
)
insert into public.lineup_status(
  player_key, roster_name, status, reason, source_name, source_url,
  source_kind, source_checked_at, expires_at, updated_at
)
select lower(seed.roster_name), seed.roster_name, seed.status, seed.reason,
       'Aggiornamento automatico Probabili 16/12/2026 — Sky Sport non ancora pubblicato; fallback LEGAF',
       'https://legaf.it/probabili-formazioni-serie-a',
       'automatic',
       '2026-12-16 18:45:00 Europe/Rome'::timestamptz,
       '2026-12-21 00:00:00 Europe/Rome'::timestamptz,
       now()
  from seed
 where exists (
   select 1 from public.roster_players rp
    where lower(rp.name) = lower(seed.roster_name)
 )
on conflict (player_key) do update
   set roster_name = excluded.roster_name,
       status = excluded.status,
       reason = excluded.reason,
       source_name = excluded.source_name,
       source_url = excluded.source_url,
       source_kind = excluded.source_kind,
       source_checked_at = excluded.source_checked_at,
       expires_at = excluded.expires_at,
       updated_at = excluded.updated_at
 where public.lineup_status.source_kind = 'automatic'
    or public.lineup_status.expires_at is null
    or public.lineup_status.expires_at <= now();

-- ------------------------------------------------- Aste: proposta data
alter table public.auctions
  add column if not exists schedule_proposed_by uuid
    references public.profiles(id) on delete set null,
  add column if not exists schedule_proposed_by_team_name text,
  add column if not exists schedule_proposed_at timestamptz,
  add column if not exists schedule_proposal_count integer not null default 0;

alter table public.auctions
  drop constraint if exists auctions_scheduling_mode_check;
alter table public.auctions
  add constraint auctions_scheduling_mode_check check (
    scheduling_mode in ('manual','automatic','recovery','proposed')
  );
alter table public.auctions
  drop constraint if exists auctions_schedule_proposal_count_check;
alter table public.auctions
  add constraint auctions_schedule_proposal_count_check check (
    schedule_proposal_count >= 0
  );

create index if not exists auctions_open_schedule_slot_idx
  on public.auctions(scheduled_at)
  where status in ('scheduled','waiting','live','paused','awaiting_validation');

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

-- Programmazione/spostamento/ripetizione SUPER ADMIN: stesse regole
-- giorni senza Serie A e fascia serale, nessun bypass.
create or replace function public.auction_schedule(
  p_player_id uuid, p_scheduled_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_player public.players;
  v_auction public.auctions;
  v_count integer;
  v_eligible integer;
begin
  perform public.market_purchase_limit_lock();
  perform public.auction_validate_schedule_slot(p_scheduled_at, null);
  perform public.auction_lock_player(p_player_id);
  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  if v_player.market_status <> 'available' then
    raise exception 'Giocatore già acquistato: asta non programmabile.';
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
  begin
    insert into public.auctions(
      player_id, player_name, player_role, player_team, player_quotation,
      scheduled_at, original_scheduled_at, status, scheduling_mode,
      is_recovery, auto_managed, manual_override_at, created_by,
      schedule_proposed_by, schedule_proposed_by_team_name,
      schedule_proposed_at, schedule_proposal_count)
    values (v_player.id, v_player.name, v_player.role, v_player.team,
            v_player.quotation, p_scheduled_at, p_scheduled_at, 'scheduled',
            'manual', false, false, now(), v_actor.id,
            v_actor.id, v_actor.team_name, now(), 1)
    returning * into v_auction;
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
  update public.player_market_state
     set auto_schedule_suppressed_at = null, auto_schedule_suppressed_by = null
   where player_id = p_player_id;
  perform public.auction_log(v_auction.id, v_actor, 'scheduled',
    jsonb_build_object('scheduled_at', p_scheduled_at, 'participants', v_eligible,
                       'interests', v_count, 'scheduling_mode', 'manual'));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_reschedule(
  p_auction_id uuid, p_scheduled_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
  v_previous_at timestamptz;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id from public.auctions where id = p_auction_id;
  if not found or v_auction.player_id is null then
    raise exception 'Asta non trovata.';
  end if;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status not in ('scheduled','waiting') or v_auction.started_at is not null then
    raise exception 'Puoi riprogrammare solo un’asta non ancora avviata.';
  end if;
  perform public.auction_validate_schedule_slot(p_scheduled_at, p_auction_id);
  v_previous_at := v_auction.scheduled_at;
  perform public.auction_reconcile_participants(p_auction_id);
  update public.auctions
     set scheduled_at = p_scheduled_at,
         original_scheduled_at = coalesce(original_scheduled_at, scheduled_at),
         status = 'scheduled',
         scheduling_mode = 'manual',
         is_recovery = false,
         auto_managed = false,
         manual_override_at = now(),
         schedule_proposed_by = v_actor.id,
         schedule_proposed_by_team_name = v_actor.team_name,
         schedule_proposed_at = now(),
         schedule_proposal_count = schedule_proposal_count + 1
   where id = p_auction_id returning * into v_auction;
  update public.auction_participants set joined_at = null
   where auction_id = p_auction_id and status = 'active';
  delete from public.auction_presence where auction_id = p_auction_id;
  perform public.auction_log(p_auction_id, v_actor, 'rescheduled',
    jsonb_build_object('previous_scheduled_at', v_previous_at,
                       'scheduled_at', p_scheduled_at,
                       'manual_override', true));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_repeat(
  p_auction_id uuid, p_scheduled_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_old public.auctions;
  v_new public.auctions;
  v_player public.players;
  v_count integer;
  v_eligible integer;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_old.player_id from public.auctions where id = p_auction_id;
  if not found or v_old.player_id is null then
    raise exception 'Asta non trovata.';
  end if;
  perform public.auction_lock_player(v_old.player_id);
  select * into v_old from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_old.status not in ('awaiting_validation','cancelled') then
    raise exception 'Puoi ripetere solo un’asta conclusa non validata o annullata.';
  end if;
  perform public.auction_validate_schedule_slot(p_scheduled_at, null);
  select * into v_player from public.players where id = v_old.player_id for update;
  if found and v_player.market_status <> 'available' then
    raise exception 'Giocatore già acquistato: asta non ripetibile.';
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
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non ripetibile: servono almeno due società interessate.';
  end if;
  if v_eligible < 2 then
    raise exception 'Asta non ripetibile: servono almeno due società interessate con un posto acquisti libero.';
  end if;
  begin
    insert into public.auctions(
      player_id, player_name, player_role, player_team, player_quotation,
      scheduled_at, original_scheduled_at, status, parent_auction_id,
      scheduling_mode, is_recovery, auto_managed, manual_override_at, created_by,
      schedule_proposed_by, schedule_proposed_by_team_name,
      schedule_proposed_at, schedule_proposal_count)
    values (v_old.player_id,
      coalesce(v_player.name, v_old.player_name),
      coalesce(v_player.role, v_old.player_role),
      coalesce(v_player.team, v_old.player_team),
      coalesce(v_player.quotation, v_old.player_quotation),
      p_scheduled_at, p_scheduled_at, 'scheduled', v_old.id,
      'manual', false, false, now(), v_actor.id,
      v_actor.id, v_actor.team_name, now(), 1)
    returning * into v_new;
  exception when unique_violation then
    raise exception 'Esiste già un’asta aperta o da validare per questo giocatore.';
  end;
  insert into public.auction_participants(auction_id, profile_id, team_name)
  select v_new.id, p.id, p.team_name
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
     and public.market_completed_purchases(p.id) < public.market_purchase_limit();
  update public.player_market_state
     set auto_schedule_suppressed_at = null, auto_schedule_suppressed_by = null
   where player_id = v_old.player_id;
  perform public.auction_log(v_new.id, v_actor, 'repeated_from',
    jsonb_build_object('parent_auction_id', p_auction_id,
                       'scheduled_at', p_scheduled_at,
                       'participants', v_eligible, 'interests', v_count));
  return public.auction_result(v_new);
end;
$$;

revoke all on function public.auction_validate_schedule_slot(timestamptz, uuid)
  from public, anon, authenticated;
revoke all on function public.auction_propose_date(uuid, date, time)
  from public, anon;
grant execute on function public.auction_propose_date(uuid, date, time)
  to authenticated;

comment on function public.auction_propose_date(uuid, date, time) is
  'Proposta data asta: società interessata/partecipante o SUPER ADMIN; spostamento immediato solo mar/mer/gio Europe/Rome 21:00-22:50, slot 10 minuti, preavviso 2 ore, niente conflitti.';
