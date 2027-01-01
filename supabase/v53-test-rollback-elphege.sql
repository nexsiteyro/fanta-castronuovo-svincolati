-- TEST SOLO ROLLBACK v53: simula acquisto diretto Elphege FC MANCA con
-- svincolo attaccante (preferendo club rosa vuoto, il caso del bug).
begin;
do $$
declare v_profile uuid; v_player uuid; v_release uuid; v_result jsonb;
begin
 select id into v_profile from public.profiles where team_name='FC MANCA' and active;
 select id into v_player from public.players where lower(btrim(name))='elphege' and market_status='available';
 select r.id into v_release from public.roster_players r
  where r.profile_id=v_profile and r.role='A'
  order by (coalesce(btrim(r.club),'')='') desc, r.name limit 1;
 if v_profile is null or v_player is null or v_release is null then
  raise exception 'test v53: dati Elphege/FC MANCA non trovati';
 end if;
 v_result:=public.direct_purchase_internal(v_profile,v_player,gen_random_uuid(),now(),v_release,false);
 if coalesce(v_result->'purchase'->>'release_club','')='' then
  raise exception 'test v53: release_club vuoto';
 end if;
 raise notice 'test v53 OK release=% club=%',v_result->'purchase'->>'release_name',v_result->'purchase'->>'release_club';
end $$;
rollback;
