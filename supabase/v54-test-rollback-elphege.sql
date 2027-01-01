-- TEST SOLO ROLLBACK v53+v54: acquisto Elphege FC MANCA con svincolo A,
-- nessun errore players_team_check/is_new, nessuna notifica nuovo-listone
-- per lo svincolato rientrante; un insert davvero nuovo invece notifica.
begin;
do $$
declare v_profile uuid; v_player uuid; v_release uuid; v_result jsonb;
 v_released_id uuid; v_new_id uuid; v_count int;
begin
 select id into v_profile from public.profiles where team_name='FC MANCA' and active;
 select id into v_player from public.players where lower(btrim(name))='elphege' and market_status='available';
 select r.id into v_release from public.roster_players r
  where r.profile_id=v_profile and r.role='A'
  order by (coalesce(btrim(r.club),'')='') desc, r.name limit 1;
 if v_profile is null or v_player is null or v_release is null then
  raise exception 'test v54: dati Elphege/FC MANCA non trovati';
 end if;
 v_result:=public.direct_purchase_internal(v_profile,v_player,gen_random_uuid(),now(),v_release,false);
 if coalesce(v_result->'purchase'->>'release_club','')='' then
  raise exception 'test v54: release_club vuoto';
 end if;
 v_released_id:=(v_result->'purchase'->>'release_player_id')::uuid;
 select count(*) into v_count from public.notification_outbox
  where dedupe_key like 'nuovo-listone:'||v_released_id::text||'%';
 if v_count<>0 then
  raise exception 'test v54: notifica nuovo-listone per svincolato rientrante (%)',v_count;
 end if;
 insert into public.players(name,role,team,quotation,market_status)
 values('ZZ Test Nuovo Listone v54','A','Parma',1,'available') returning id into v_new_id;
 select count(*) into v_count from public.notification_outbox
  where dedupe_key like 'nuovo-listone:'||v_new_id::text||'%';
 if v_count=0 then
  raise exception 'test v54: nessuna notifica per giocatore davvero nuovo';
 end if;
 raise notice 'test v54 OK release=% club=% notifiche_nuovo=%',
  v_result->'purchase'->>'release_name',v_result->'purchase'->>'release_club',v_count;
end $$;
rollback;
