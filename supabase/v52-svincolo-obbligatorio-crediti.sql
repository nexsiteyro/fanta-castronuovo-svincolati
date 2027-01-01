-- v52: svincolo obbligatorio stesso ruolo, rosa e crediti aggiornati.
-- Recupero: 100% costo acquisto se andato all'estero; altrimenti 50%
-- arrotondato per eccesso. Saldo: -prezzo acquisto +recupero.
begin;
alter table public.players drop constraint if exists players_market_status_check;
alter table public.players add constraint players_market_status_check
 check (market_status in ('available','acquired','departed'));
alter table public.direct_purchases
 add column if not exists release_roster_player_id uuid,
 add column if not exists release_name text,
 add column if not exists release_role text,
 add column if not exists release_club text,
 add column if not exists release_purchase_cost numeric(10,2),
 add column if not exists release_current_quotation numeric(10,2),
 add column if not exists release_abroad boolean,
 add column if not exists release_recovery_credits numeric(10,2),
 add column if not exists credits_delta numeric(10,2),
 add column if not exists release_player_id uuid references public.players(id) on delete set null,
 add column if not exists release_snapshot jsonb,
 add column if not exists release_applied_at timestamptz;
alter table public.auctions
 add column if not exists release_roster_player_id uuid,
 add column if not exists release_name text,
 add column if not exists release_role text,
 add column if not exists release_club text,
 add column if not exists release_purchase_cost numeric(10,2),
 add column if not exists release_current_quotation numeric(10,2),
 add column if not exists release_abroad boolean,
 add column if not exists release_recovery_credits numeric(10,2),
 add column if not exists credits_delta numeric(10,2),
 add column if not exists release_player_id uuid references public.players(id) on delete set null,
 add column if not exists release_snapshot jsonb,
 add column if not exists release_chosen_at timestamptz,
 add column if not exists release_applied_at timestamptz;

create or replace function public.market_player_key(p_name text) returns text
language sql immutable as $$
 select trim(regexp_replace(lower(translate(coalesce(p_name,''),
 'àáâãäåèéêëìíîïòóôõöùúûüýÿñçøðßæœ','aaaaaaeeeeiiiiooooouuuuyynco dssaeoe')),
 '[^a-z0-9 ]',' ','g'));
$$;

create or replace function public.market_release_recovery(p_cost numeric,p_abroad boolean)
returns numeric language sql immutable as $$
 select case when p_abroad then coalesce(p_cost,0)
 else ceil(coalesce(p_cost,0)/2) end;
$$;

create or replace function public.market_apply_roster_swap(
 p_profile_id uuid,p_acquired public.players,p_price integer,
 p_release_roster_id uuid,p_abroad boolean,p_now timestamptz)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
 v_release public.roster_players; v_factor public.roster_player_factors;
 v_avail public.player_availability; v_lineup jsonb; v_credits public.team_credits;
 v_available numeric; v_recovery numeric; v_delta numeric; v_current numeric;
 v_released_player public.players; v_existing boolean:=false;
 v_acq_factor public.roster_player_factors; v_acq_avail public.player_availability;
 v_stats public.free_agent_stats; v_snapshot jsonb;
begin
 if p_release_roster_id is null or p_abroad is null then
  raise exception 'Scegli il giocatore da svincolare e indica se è andato all’estero.';
 end if;
 select * into v_release from public.roster_players
  where id=p_release_roster_id and profile_id=p_profile_id for update;
 if not found then raise exception 'Giocatore da svincolare non presente nella tua rosa.'; end if;
 if v_release.role<>p_acquired.role then
  raise exception 'Lo svincolo deve essere dello stesso ruolo (%).',p_acquired.role;
 end if;
 if exists(select 1 from public.roster_players where profile_id=p_profile_id
   and lower(btrim(name))=lower(btrim(p_acquired.name))) then
  raise exception 'Il giocatore acquistato è già nella rosa.';
 end if;
 select * into v_factor from public.roster_player_factors
  where player_key=public.market_player_key(v_release.name);
 select * into v_avail from public.player_availability
  where player_key=public.market_player_key(v_release.name);
 select to_jsonb(l) into v_lineup from public.lineup_status l
  where l.player_key=public.market_player_key(v_release.name);
 v_current:=coalesce(v_factor.current_quotation,v_release.quotation);
 v_recovery:=public.market_release_recovery(v_release.quotation,p_abroad);
 v_delta:=v_recovery-p_price;
 select * into v_credits from public.team_credits where profile_id=p_profile_id for update;
 if not found then raise exception 'Crediti società non caricati: acquisto bloccato.'; end if;
 v_available:=case when v_credits.current_credits is not null
  then v_credits.current_credits+coalesce(v_credits.january_bonus,100)
  else v_credits.credits end;
 if v_available+v_delta<0 then
  raise exception 'Crediti insufficienti: disponibili %, prezzo %, recupero %, saldo %.',
   v_available,p_price,v_recovery,v_available+v_delta;
 end if;
 select * into v_acq_factor from public.roster_player_factors
  where player_key=public.market_player_key(p_acquired.name);
 select * into v_acq_avail from public.player_availability
  where player_key=public.market_player_key(p_acquired.name);
 select * into v_stats from public.free_agent_stats where player_id=p_acquired.id;
 v_snapshot:=jsonb_build_object(
  'release_roster',to_jsonb(v_release),'release_factor',to_jsonb(v_factor),
  'release_availability',to_jsonb(v_avail),'release_lineup',v_lineup,
  'acquired_factor_before',to_jsonb(v_acq_factor),
  'acquired_availability_before',to_jsonb(v_acq_avail),
  'credits_before',to_jsonb(v_credits),'available_before',v_available,
  'recovery',v_recovery,'delta',v_delta,'abroad',p_abroad);
 -- crediti
 if v_credits.current_credits is not null then
  update public.team_credits set current_credits=current_credits+v_delta,
   credits=current_credits+v_delta+coalesce(january_bonus,100),updated_at=p_now
   where profile_id=p_profile_id;
 else
  update public.team_credits set credits=credits+v_delta,updated_at=p_now
   where profile_id=p_profile_id;
 end if;
 -- rosa: fuori svincolato, dentro acquistato (costo = prezzo pagato)
 delete from public.roster_players where id=v_release.id;
 insert into public.roster_players(profile_id,name,role,club,quotation)
 values(p_profile_id,p_acquired.name,p_acquired.role,p_acquired.team,p_price);
 -- fattori acquistato dalle statistiche svincolati se presenti
 insert into public.roster_player_factors(
  player_key,roster_name,matched_name,club,mp,starts,minutes,goals,assists,
  yellow,red,clean_sheets,saves,goals_against,stats_present,source_name,source_url,
  fantamedia,media_voto,partite_voto,current_quotation,updated_at)
 values(public.market_player_key(p_acquired.name),p_acquired.name,p_acquired.name,
  p_acquired.team,coalesce(v_stats.partite_voto,0),0,0,coalesce(v_stats.goals_for,0),
  coalesce(v_stats.assists,0),coalesce(v_stats.yellow_cards,0),
  coalesce(v_stats.red_cards,0),0,coalesce(v_stats.penalties_saved,0),
  coalesce(v_stats.goals_against,0),v_stats.player_id is not null,
  coalesce(v_stats.source_name,''),coalesce(v_stats.source_url,''),
  v_stats.fantamedia,v_stats.media_voto,v_stats.partite_voto,p_acquired.quotation,p_now)
 on conflict(player_key) do update set roster_name=excluded.roster_name,
  matched_name=excluded.matched_name,club=excluded.club,
  current_quotation=excluded.current_quotation,updated_at=p_now;
 insert into public.player_availability(player_key,roster_name,updated_at)
 values(public.market_player_key(p_acquired.name),p_acquired.name,p_now)
 on conflict(player_key) do update set roster_name=excluded.roster_name,updated_at=p_now;
 delete from public.roster_player_factors
  where player_key=public.market_player_key(v_release.name);
 delete from public.player_availability
  where player_key=public.market_player_key(v_release.name);
 delete from public.lineup_status
  where player_key=public.market_player_key(v_release.name);
 -- svincolato: disponibile se resta, departed se estero
 select * into v_released_player from public.players
  where lower(btrim(name))=lower(btrim(v_release.name))
  order by (lower(btrim(team))=lower(btrim(v_release.club))) desc limit 1 for update;
 v_existing:=found;
 if v_existing and v_released_player.market_status='acquired'
    and v_released_player.id<>p_acquired.id then
  raise exception 'Lo svincolato risulta già acquistato da un’altra società.';
 end if;
 if v_existing then
  v_snapshot:=v_snapshot||jsonb_build_object('released_player_before',to_jsonb(v_released_player),
   'released_player_created',false);
  update public.players set role=v_release.role,team=v_release.club,
   quotation=v_current,market_status=case when p_abroad then 'departed' else 'available' end,
   acquired_at=null,acquired_by_profile_id=null,acquired_team_name=null,
   acquisition_type=null,acquisition_price=null,acquisition_auction_id=null,updated_at=p_now
   where id=v_released_player.id returning * into v_released_player;
 else
  insert into public.players(name,role,team,quotation,market_status)
  values(v_release.name,v_release.role,v_release.club,v_current,
   case when p_abroad then 'departed' else 'available' end)
  returning * into v_released_player;
  v_snapshot:=v_snapshot||jsonb_build_object('released_player_created',true);
 end if;
 delete from public.interests where player_id=v_released_player.id;
 perform public.market_recalculate_player_state(v_released_player.id,p_now,false,false);
 if not p_abroad then
  insert into public.free_agent_stats(player_id,partite_voto,media_voto,fantamedia,
   goals_for,goals_against,assists,yellow_cards,red_cards,source_name,source_url,updated_at)
  values(v_released_player.id,v_factor.partite_voto,v_factor.media_voto,v_factor.fantamedia,
   v_factor.goals,v_factor.goals_against,v_factor.assists,v_factor.yellow,v_factor.red,
   coalesce(v_factor.source_name,''),coalesce(v_factor.source_url,''),p_now)
  on conflict(player_id) do update set partite_voto=excluded.partite_voto,
   media_voto=excluded.media_voto,fantamedia=excluded.fantamedia,
   goals_for=excluded.goals_for,goals_against=excluded.goals_against,
   assists=excluded.assists,yellow_cards=excluded.yellow_cards,
   red_cards=excluded.red_cards,updated_at=p_now;
 end if;
 return v_snapshot||jsonb_build_object(
  'release_roster_player_id',v_release.id,'release_name',v_release.name,
  'release_role',v_release.role,'release_club',v_release.club,
  'release_purchase_cost',v_release.quotation,'release_current_quotation',v_current,
  'release_player_id',v_released_player.id,'available_after',v_available+v_delta);
end; $$;
revoke all on function public.market_apply_roster_swap(uuid,public.players,integer,uuid,boolean,timestamptz) from public,anon,authenticated;

create or replace function public.market_reverse_roster_swap(
 p_profile_id uuid,p_acquired_name text,p_snapshot jsonb,p_now timestamptz)
returns void language plpgsql security definer set search_path=public as $$
declare v_rel jsonb:=p_snapshot->'release_roster'; v_before jsonb;
begin
 if p_snapshot is null then return; end if;
 delete from public.roster_players where profile_id=p_profile_id
  and lower(btrim(name))=lower(btrim(p_acquired_name));
 insert into public.roster_players(id,profile_id,name,role,club,quotation,created_at,updated_at)
 values((v_rel->>'id')::uuid,p_profile_id,v_rel->>'name',v_rel->>'role',
  coalesce(v_rel->>'club',''),(v_rel->>'quotation')::numeric,
  coalesce((v_rel->>'created_at')::timestamptz,p_now),p_now)
 on conflict(id) do nothing;
 -- crediti: inversione delta
 if (p_snapshot->'credits_before'->>'current_credits') is not null then
  update public.team_credits set
   current_credits=current_credits-(p_snapshot->>'delta')::numeric,
   credits=current_credits-(p_snapshot->>'delta')::numeric+coalesce(january_bonus,100),
   updated_at=p_now where profile_id=p_profile_id;
 else
  update public.team_credits set credits=credits-(p_snapshot->>'delta')::numeric,
   updated_at=p_now where profile_id=p_profile_id;
 end if;
 -- fattori svincolato ripristinati, acquistato rimossi/ripristinati
 delete from public.roster_player_factors
  where player_key=public.market_player_key(p_acquired_name);
 delete from public.player_availability
  where player_key=public.market_player_key(p_acquired_name);
 if p_snapshot->'acquired_factor_before' is not null
    and p_snapshot->'acquired_factor_before'<>'null'::jsonb then
  insert into public.roster_player_factors select * from
   jsonb_populate_record(null::public.roster_player_factors,p_snapshot->'acquired_factor_before')
  on conflict(player_key) do nothing;
 end if;
 if p_snapshot->'release_factor' is not null
    and p_snapshot->'release_factor'<>'null'::jsonb then
  insert into public.roster_player_factors select * from
   jsonb_populate_record(null::public.roster_player_factors,p_snapshot->'release_factor')
  on conflict(player_key) do nothing;
 end if;
 if p_snapshot->'release_availability' is not null
    and p_snapshot->'release_availability'<>'null'::jsonb then
  insert into public.player_availability select * from
   jsonb_populate_record(null::public.player_availability,p_snapshot->'release_availability')
  on conflict(player_key) do nothing;
 end if;
 if p_snapshot->'release_lineup' is not null
    and p_snapshot->'release_lineup'<>'null'::jsonb then
  insert into public.lineup_status select * from
   jsonb_populate_record(null::public.lineup_status,p_snapshot->'release_lineup')
  on conflict(player_key) do nothing;
 end if;
 -- giocatore svincolato: rimuovi se creato, altrimenti ripristina stato
 if coalesce((p_snapshot->>'released_player_created')::boolean,false) then
  delete from public.interests where player_id=(p_snapshot->>'release_player_id')::uuid;
  delete from public.player_market_state where player_id=(p_snapshot->>'release_player_id')::uuid;
  delete from public.players where id=(p_snapshot->>'release_player_id')::uuid;
 else
  v_before:=p_snapshot->'released_player_before';
  update public.players set team=v_before->>'team',
   quotation=(v_before->>'quotation')::numeric,
   market_status=v_before->>'market_status',updated_at=p_now
   where id=(p_snapshot->>'release_player_id')::uuid;
 end if;
end; $$;
revoke all on function public.market_reverse_roster_swap(uuid,text,jsonb,timestamptz) from public,anon,authenticated;
commit;

begin;
create or replace function public.direct_purchase_internal(
  p_actor_id uuid,
  p_player_id uuid,
  p_idempotency_key uuid,
  p_now timestamptz default now(),
  p_release_roster_id uuid default null,
  p_release_abroad boolean default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles;
  v_player public.players;
  v_state public.player_market_state;
  v_purchase public.direct_purchases;
  v_eligible timestamptz;
  v_interest_created timestamptz;
  v_counts jsonb;
  v_cleanup jsonb;
  v_swap jsonb;
begin
  if p_idempotency_key is null then
    raise exception 'Chiave acquisto mancante.';
  end if;
  perform public.market_purchase_limit_lock();
  select * into v_actor from public.profiles
   where id = p_actor_id and active = true and role = 'admin';
  if not found then
    raise exception 'Solo una società attiva può acquistare direttamente.' using errcode = '42501';
  end if;

  perform public.auction_lock_player(p_player_id);
  select * into v_purchase from public.direct_purchases
   where profile_id = p_actor_id and idempotency_key = p_idempotency_key;
  if found then
    if v_purchase.player_id is distinct from p_player_id
       or v_purchase.release_roster_player_id is distinct from p_release_roster_id
       or v_purchase.release_abroad is distinct from p_release_abroad then
      raise exception 'Chiave acquisto già utilizzata per un altro giocatore.';
    end if;
    return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
      'purchase_counts', public.market_purchase_counts(p_actor_id),
      'idempotent', true);
  end if;

  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;

  select * into v_purchase from public.direct_purchases
   where player_id = p_player_id and status = 'active';
  if found then
    if v_purchase.profile_id = p_actor_id then
      return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
        'purchase_counts', public.market_purchase_counts(p_actor_id),
        'idempotent', true);
    end if;
    raise exception 'Giocatore già acquistato da un’altra società.';
  end if;

  if not public.market_is_open() then
    raise exception 'Mercato chiuso: acquisto diretto non disponibile.';
  end if;
  if p_now < public.market_purchases_open_at() then
    raise exception 'Gli acquisti aprono il 01/01/2027.';
  end if;
  if v_player.market_status <> 'available' then
    raise exception 'Giocatore non più disponibile.';
  end if;
  v_counts := public.market_assert_purchase_slot_available(
    p_actor_id, 'acquistare direttamente');
  if exists (
    select 1 from public.auctions
     where player_id = p_player_id
       and status in ('scheduled','waiting','live','paused','awaiting_validation')
  ) then
    raise exception 'Acquisto diretto bloccato: esiste già un’asta programmata o in corso.';
  end if;
  if exists (
    select 1 from public.auctions
     where player_id = p_player_id and status = 'validated' and outcome = 'sold'
  ) then
    raise exception 'Giocatore già acquistato tramite asta validata.';
  end if;

  v_state := public.market_recalculate_player_state(p_player_id, p_now, false, false);
  if v_state.interest_count <> 1 or v_state.single_profile_id <> p_actor_id then
    raise exception 'Acquisto diretto consentito solo alla società con l’unico interesse.';
  end if;
  v_eligible := public.market_direct_eligible_at(v_state);
  if v_eligible is null or p_now < v_eligible then
    raise exception 'Acquisto diretto disponibile dal %.',
      to_char(v_eligible at time zone 'Europe/Rome', 'DD/MM/YYYY HH24:MI');
  end if;
  select created_at into v_interest_created
    from public.interests
   where player_id = p_player_id and admin_id = p_actor_id;

  v_swap := public.market_apply_roster_swap(p_actor_id,v_player,1,p_release_roster_id,p_release_abroad,p_now);
  insert into public.direct_purchases(
    player_id, profile_id, team_name, player_name, player_role, player_team,
    player_quotation, price, status, idempotency_key, eligible_since,
    original_interest_created_at, purchased_at, release_roster_player_id,
    release_name,release_role,release_club,release_purchase_cost,
    release_current_quotation,release_abroad,release_recovery_credits,
    credits_delta,release_player_id,release_snapshot,release_applied_at)
  values (
    v_player.id, v_actor.id, v_actor.team_name, v_player.name, v_player.role,
    v_player.team, v_player.quotation, 1, 'active', p_idempotency_key,
    v_eligible, v_interest_created, p_now,p_release_roster_id,
    v_swap->>'release_name',v_swap->>'release_role',v_swap->>'release_club',
    (v_swap->>'release_purchase_cost')::numeric,(v_swap->>'release_current_quotation')::numeric,
    p_release_abroad,(v_swap->>'recovery')::numeric,(v_swap->>'delta')::numeric,
    (v_swap->>'release_player_id')::uuid,v_swap,p_now)
  returning * into v_purchase;

  update public.players
     set market_status = 'acquired',
         acquired_at = p_now,
         acquired_by_profile_id = v_actor.id,
         acquired_team_name = v_actor.team_name,
         acquisition_type = 'direct',
         acquisition_price = 1,
         acquisition_auction_id = null
   where id = p_player_id;

  delete from public.interests where player_id = p_player_id;
  v_cleanup := public.market_purchase_limit_cleanup(p_actor_id, p_now);
  perform public.log_activity(v_actor.id, 'direct_purchase',
    v_actor.team_name || ' ha acquistato direttamente ' || v_player.name || ' a 1 credito',
    jsonb_build_object('player_id', p_player_id, 'player_name', v_player.name,
                       'purchase_id', v_purchase.id, 'price', 1,
                       'purchase_counts', public.market_purchase_counts(p_actor_id),
                       'purchase_limit_cleanup', v_cleanup));
  return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
    'purchase_counts', public.market_purchase_counts(p_actor_id),
    'purchase_limit_cleanup', v_cleanup, 'idempotent', false);
end;
$$;
create or replace function public.direct_purchase_player(
 p_player_id uuid,p_idempotency_key uuid,
 p_release_roster_id uuid default null,p_release_abroad boolean default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor public.profiles := public.auction_actor();
begin
 if p_release_roster_id is null or p_release_abroad is null then
  raise exception 'Scegli il giocatore da svincolare e indica se è andato all’estero.';
 end if;
 return public.direct_purchase_internal(v_actor.id,p_player_id,p_idempotency_key,now(),
  p_release_roster_id,p_release_abroad);
end; $$;
revoke all on function public.direct_purchase_player(uuid,uuid,uuid,boolean) from public,anon;
grant execute on function public.direct_purchase_player(uuid,uuid,uuid,boolean) to authenticated;
create or replace function public.direct_purchase_revoke_internal(
  p_actor_id uuid,
  p_purchase_id uuid,
  p_now timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles;
  v_purchase public.direct_purchases;
  v_player public.players;
  v_cleanup jsonb;
begin
  perform public.market_purchase_limit_lock();
  select * into v_actor from public.profiles
   where id = p_actor_id and active = true and role = 'super_admin';
  if not found then
    raise exception 'Solo il SUPER ADMIN può revocare un acquisto diretto.' using errcode = '42501';
  end if;
  select player_id into v_purchase.player_id
    from public.direct_purchases where id = p_purchase_id;
  if not found then raise exception 'Acquisto diretto non trovato.'; end if;
  perform public.auction_lock_player(v_purchase.player_id);
  select * into v_purchase from public.direct_purchases
   where id = p_purchase_id for update;
  if v_purchase.status = 'revoked' then
    return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
      'purchase_counts', public.market_purchase_counts(v_purchase.profile_id),
      'idempotent', true);
  end if;
  if v_purchase.player_id is null or v_purchase.profile_id is null then
    raise exception 'Acquisto non revocabile: giocatore o società non più presenti.';
  end if;
  select * into v_player from public.players
   where id = v_purchase.player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  if v_player.market_status <> 'acquired'
     or v_player.acquisition_type <> 'direct'
     or v_player.acquired_by_profile_id <> v_purchase.profile_id then
    raise exception 'Lo stato del giocatore non corrisponde a questo acquisto diretto.';
  end if;

  perform public.market_reverse_roster_swap(v_purchase.profile_id,v_purchase.player_name,v_purchase.release_snapshot,p_now);
  update public.direct_purchases
     set status = 'revoked', revoked_at = p_now, revoked_by = v_actor.id
   where id = p_purchase_id
  returning * into v_purchase;

  update public.players
     set market_status = 'available',
         acquired_at = null,
         acquired_by_profile_id = null,
         acquired_team_name = null,
         acquisition_type = null,
         acquisition_price = null,
         acquisition_auction_id = null
   where id = v_purchase.player_id;

  perform set_config('app.bypass_purchase_limit_interest', 'on', true);
  insert into public.interests(player_id, admin_id, created_at)
  values (v_purchase.player_id, v_purchase.profile_id,
          coalesce(v_purchase.original_interest_created_at, p_now))
  on conflict (player_id, admin_id) do nothing;
  perform set_config('app.bypass_purchase_limit_interest', 'off', true);
  perform public.market_recalculate_player_state(
    v_purchase.player_id, p_now, false, true);
  perform public.market_purchase_limit_restore(v_purchase.profile_id);
  v_cleanup := public.market_purchase_limit_cleanup(v_purchase.profile_id, p_now);

  perform public.log_activity(v_actor.id, 'direct_purchase_revoked',
    'SUPER ADMIN ha revocato l’acquisto diretto di ' || v_purchase.player_name ||
      ' da parte di ' || v_purchase.team_name,
    jsonb_build_object('player_id', v_purchase.player_id,
                       'player_name', v_purchase.player_name,
                       'purchase_id', v_purchase.id,
                       'team_name', v_purchase.team_name,
                       'purchase_counts',
                         public.market_purchase_counts(v_purchase.profile_id),
                       'purchase_limit_cleanup', v_cleanup));
  return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
    'purchase_counts', public.market_purchase_counts(v_purchase.profile_id),
    'purchase_limit_cleanup', v_cleanup, 'idempotent', false);
end;
$$;
create or replace function public.auction_admin_validate(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
  v_winner uuid;
  v_counts jsonb;
  v_cleanup jsonb;
  v_player public.players;
  v_swap jsonb;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status = 'validated' then return public.auction_result(v_auction); end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status <> 'awaiting_validation' then
    raise exception 'Puoi validare solo un’asta conclusa in attesa di validazione.';
  end if;
  if v_auction.leader_profile_id is not null then
    if v_auction.player_id is null or v_auction.leader_profile_id is null then
      raise exception 'Asta venduta senza giocatore o vincitore.';
    end if;
    v_winner := v_auction.leader_profile_id;
    v_counts := public.market_purchase_counts(v_winner);
    if (v_counts->>'occupied')::integer > (v_counts->>'limit')::integer
       or (v_counts->>'completed')::integer >= (v_counts->>'limit')::integer then
      raise exception
        'Validazione bloccata: % ha già %/% acquisti completati e % posti riservati. Non può superare il limite massimo.',
        v_auction.leader_team_name, v_counts->>'completed', v_counts->>'limit',
        v_counts->>'reserved';
    end if;
    if exists (
      select 1 from public.direct_purchases
       where player_id = v_auction.player_id and status = 'active'
    ) then
      raise exception 'Giocatore già acquistato direttamente.';
    end if;
    select * into v_player from public.players where id=v_auction.player_id for update;
    if not found or v_player.market_status <> 'available' then
      raise exception 'Giocatore non più disponibile.';
    end if;
    if v_auction.release_roster_player_id is null or v_auction.release_abroad is null then
      raise exception 'Validazione bloccata: la società vincente deve prima scegliere lo svincolo stesso ruolo in Acquisti.';
    end if;
    v_swap := public.market_apply_roster_swap(v_winner,v_player,v_auction.current_bid,
      v_auction.release_roster_player_id,v_auction.release_abroad,now());
  end if;

  update public.auctions
     set status = 'validated',
         winner_profile_id = leader_profile_id,
         winner_team_name = leader_team_name,
         final_price = current_bid,
         outcome = case when leader_profile_id is not null then 'sold' else 'unsold' end,
         validated_at = now(), validated_by = v_actor.id,
         release_name=coalesce(v_swap->>'release_name',release_name),
         release_role=coalesce(v_swap->>'release_role',release_role),
         release_club=coalesce(v_swap->>'release_club',release_club),
         release_purchase_cost=coalesce((v_swap->>'release_purchase_cost')::numeric,release_purchase_cost),
         release_current_quotation=coalesce((v_swap->>'release_current_quotation')::numeric,release_current_quotation),
         release_recovery_credits=coalesce((v_swap->>'recovery')::numeric,release_recovery_credits),
         credits_delta=coalesce((v_swap->>'delta')::numeric,credits_delta),
         release_player_id=coalesce((v_swap->>'release_player_id')::uuid,release_player_id),
         release_snapshot=coalesce(v_swap,release_snapshot),
         release_applied_at=case when v_swap is null then release_applied_at else now() end
   where id = p_auction_id returning * into v_auction;

  if v_auction.outcome = 'sold' then
    update public.players
       set market_status = 'acquired',
           acquired_at = v_auction.validated_at,
           acquired_by_profile_id = v_auction.winner_profile_id,
           acquired_team_name = v_auction.winner_team_name,
           acquisition_type = 'auction',
           acquisition_price = v_auction.final_price,
           acquisition_auction_id = v_auction.id
     where id = v_auction.player_id;
    delete from public.interests where player_id = v_auction.player_id;
    v_cleanup := public.market_purchase_limit_cleanup(v_winner, now());
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'validated',
    jsonb_build_object('outcome', v_auction.outcome,
                       'winner', v_auction.winner_team_name,
                       'price', v_auction.final_price,
                       'purchase_counts', case when v_winner is null then null
                         else public.market_purchase_counts(v_winner) end,
                       'purchase_limit_cleanup', v_cleanup));
  return public.auction_result(v_auction) ||
    jsonb_build_object('purchase_counts', case when v_winner is null then null
      else public.market_purchase_counts(v_winner) end,
      'purchase_limit_cleanup', v_cleanup);
end;
$$;
create or replace function public.auction_choose_release(
 p_auction_id uuid,p_release_roster_id uuid,p_release_abroad boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor public.profiles:=public.auction_actor(); v_auction public.auctions;
 v_release public.roster_players; v_factor public.roster_player_factors; v_recovery numeric;
begin
 if p_release_roster_id is null or p_release_abroad is null then
  raise exception 'Scegli lo svincolo e indica se è andato all’estero.';
 end if;
 select * into v_auction from public.auctions where id=p_auction_id for update;
 if not found then raise exception 'Asta non trovata.'; end if;
 v_auction:=public.auction_refresh_internal(p_auction_id);
 if v_auction.status<>'awaiting_validation' or v_auction.leader_profile_id<>v_actor.id then
  raise exception 'Solo la società vincente può scegliere lo svincolo prima della validazione.';
 end if;
 select * into v_release from public.roster_players
  where id=p_release_roster_id and profile_id=v_actor.id;
 if not found or v_release.role<>v_auction.player_role then
  raise exception 'Lo svincolo deve essere un tuo giocatore dello stesso ruolo (%).',v_auction.player_role;
 end if;
 select * into v_factor from public.roster_player_factors
  where player_key=public.market_player_key(v_release.name);
 v_recovery:=public.market_release_recovery(v_release.quotation,p_release_abroad);
 update public.auctions set release_roster_player_id=v_release.id,
  release_name=v_release.name,release_role=v_release.role,release_club=v_release.club,
  release_purchase_cost=v_release.quotation,
  release_current_quotation=coalesce(v_factor.current_quotation,v_release.quotation),
  release_abroad=p_release_abroad,release_recovery_credits=v_recovery,
  credits_delta=v_recovery-coalesce(v_auction.current_bid,0),
  release_chosen_at=now(),updated_at=now()
 where id=p_auction_id returning * into v_auction;
 perform public.auction_log(p_auction_id,v_actor,'release_chosen',
  jsonb_build_object('release_name',v_release.name,'abroad',p_release_abroad,
   'recovery',v_recovery,'credits_delta',v_auction.credits_delta));
 return public.auction_result(v_auction);
end; $$;
revoke all on function public.auction_choose_release(uuid,uuid,boolean) from public,anon;
grant execute on function public.auction_choose_release(uuid,uuid,boolean) to authenticated;
-- non validazione/annullamento: nessuna rosa toccata, scelta azzerata
create or replace function public.auction_clear_release_on_cancel() returns trigger
language plpgsql as $$ begin
 if new.status='cancelled' and old.status<>'validated' then
  new.release_roster_player_id:=null; new.release_name:=null; new.release_role:=null;
  new.release_club:=null; new.release_purchase_cost:=null;
  new.release_current_quotation:=null; new.release_abroad:=null;
  new.release_recovery_credits:=null; new.credits_delta:=null;
  new.release_chosen_at:=null;
 end if; return new; end; $$;
drop trigger if exists auctions_clear_release_on_cancel on public.auctions;
create trigger auctions_clear_release_on_cancel before update of status on public.auctions
 for each row execute function public.auction_clear_release_on_cancel();
commit;
