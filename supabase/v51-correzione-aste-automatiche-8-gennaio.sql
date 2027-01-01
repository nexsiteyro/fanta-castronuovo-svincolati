-- v51: correzione bug 01/01/2027. Le aste automatiche create a
-- mezzanotte per la sera del 01/01 vanno a venerdì 08/01 stessi orari.
-- Proposte/manuali (Lulli 04/01, Bobcek/Noslin 12/01) intatte.
begin;
create or replace function public.market_auto_auctions_open_at()
returns timestamptz language sql stable security definer set search_path=public
as $$ select '2027-01-08 00:00:00 Europe/Rome'::timestamptz; $$;
revoke all on function public.market_auto_auctions_open_at() from public, anon;
grant execute on function public.market_auto_auctions_open_at() to authenticated;

do $$
declare v_def text; v_new text;
begin
  -- Scheduling reale: TUTTI i riferimenti apertura diventano 08/01.
  v_def:=pg_get_functiondef('public.market_schedule_auto_auction_internal(uuid,timestamptz)'::regprocedure);
  v_new:=replace(v_def,'public.market_auctions_open_at()','public.market_auto_auctions_open_at()');
  if position('market_auto_auctions_open_at' in v_new)=0
     or position('market_auctions_open_at' in replace(v_new,'market_auto_auctions_open_at',''))>0 then
    raise exception 'v51: scheduling automatico non patchato';
  end if;
  execute v_new;

  -- Preview/helper: floor mai prima 08/01.
  v_def:=pg_get_functiondef('public.market_preview_find_auction_slot(timestamptz,timestamptz[],date)'::regprocedure);
  v_new:=replace(v_def,'public.market_auctions_open_at()','public.market_auto_auctions_open_at()');
  if position('market_auto_auctions_open_at' in v_new)=0 then
    raise exception 'v51: helper preview non patchato';
  end if;
  execute v_new;

  v_def:=pg_get_functiondef('public.market_auto_auction_preview_internal(timestamptz)'::regprocedure);
  v_new:=regexp_replace(v_def,
    'v_floor := greatest\(\s*p_now \+ interval ''2 hours'',\s*public\.market_auctions_open_at\(\)\s*\);',
    'v_floor := greatest(p_now + interval ''2 hours'', public.market_auto_auctions_open_at());');
  v_new:=regexp_replace(v_new,
    'v_slot := public\.market_preview_find_auction_slot\(\s*v_floor, v_occupied, null\);',
    'v_slot := public.market_preview_find_auction_slot(greatest(v_floor, public.market_auto_auctions_open_at()), v_occupied, null);');
  if position('market_auto_auctions_open_at' in v_new)=0 then
    raise exception 'v51: preview non patchata';
  end if;
  execute v_new;

  -- Automation: recovery automatiche mai prima 08/01; proposte/manuali
  -- recuperano alla prossima serata consentita (market_find_auction_slot
  -- usa market_auction_day_allowed). Loop nuove automatiche solo da 08/01.
  v_def:=pg_get_functiondef('public.market_run_auction_automation_internal(timestamptz)'::regprocedure);
  v_new:=replace(v_def,
    'greatest(p_now + interval ''2 hours'', public.market_auctions_open_at())',
    'greatest(p_now + interval ''2 hours'', case when v_auction.auto_managed then public.market_auto_auctions_open_at() else public.market_auctions_open_at() end)');
  if position('case when v_auction.auto_managed' in v_new)=0
     and position('case when v_auction.auto_managed' in v_def)=0 then
    raise exception 'v51: recovery automation non patchato';
  end if;
  if position('v51_auto_guard' in v_new)=0 then
    v_new:=replace(v_new,'  for v_player in',
      '  if p_now >= public.market_auto_auctions_open_at() then -- v51_auto_guard'||chr(10)||'  for v_player in');
    v_new:=replace(v_new,
      '  return jsonb_build_object(''server_now'', p_now, ''status'', ''ok'',',
      '  end if; -- v51_auto_guard'||chr(10)||'  return jsonb_build_object(''server_now'', p_now, ''status'', ''ok'',');
  end if;
  if position('v51_auto_guard' in v_new)=0 then
    raise exception 'v51: guard automation non patchato';
  end if;
  execute v_new;
end $$;

-- Spostamento mirato e idempotente delle 8 automatiche del 01/01.
do $$
declare v_wrong int; v_right int; v_moved int;
begin
  select count(*) into v_wrong from public.auctions
   where player_name in ('Osmajic','Zaccagni','Ghedjemis','Kean',
     'Milinkovic-Savic V.','Daffara','Provstgaard','Thuram K.')
     and scheduling_mode='automatic' and auto_managed=true
     and status in ('scheduled','waiting') and started_at is null
     and (scheduled_at at time zone 'Europe/Rome')::date=date '2027-01-01';
  select count(*) into v_right from public.auctions
   where player_name in ('Osmajic','Zaccagni','Ghedjemis','Kean',
     'Milinkovic-Savic V.','Daffara','Provstgaard','Thuram K.')
     and scheduling_mode='automatic' and auto_managed=true
     and status in ('scheduled','waiting') and started_at is null
     and (scheduled_at at time zone 'Europe/Rome')::date=date '2027-01-08';
  if v_wrong=0 and v_right=8 then return; end if;
  if v_wrong<>8 then
    raise exception 'v51: attese 8 automatiche 01/01, trovate % (08/01: %)',v_wrong,v_right;
  end if;
  -- Trigger push esistente: una sola notifica cambio data per asta e
  -- promemoria vecchia data saltato; nessun altro invio.
  with moved as (
    update public.auctions
       set scheduled_at=scheduled_at+interval '7 days',
           original_scheduled_at=scheduled_at+interval '7 days',
           status='scheduled'
     where player_name in ('Osmajic','Zaccagni','Ghedjemis','Kean',
       'Milinkovic-Savic V.','Daffara','Provstgaard','Thuram K.')
       and scheduling_mode='automatic' and auto_managed=true
       and status in ('scheduled','waiting') and started_at is null
       and (scheduled_at at time zone 'Europe/Rome')::date=date '2027-01-01'
    returning id, scheduled_at)
  insert into public.auction_events(auction_id,actor_team_name,action,details)
  select id,'Sistema','corrected_auto_auction_date_v51',
         jsonb_build_object('scheduled_at',scheduled_at,
           'reason','prime automatiche venerdì 08/01/2027')
    from moved
   where not exists (select 1 from public.auction_events e
      where e.auction_id=moved.id
        and e.action='corrected_auto_auction_date_v51');
  get diagnostics v_moved=row_count;
  if v_moved<>8 then raise exception 'v51: eventi correzione %/8',v_moved; end if;
end $$;
commit;
-- Verifiche: 8 automatiche 08/01 21:00-22:10; Lulli 04/01 e
-- Bobcek/Noslin 12/01 invariate; nessuna automatica prima 08/01.
