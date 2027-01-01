-- v53: fix players_team_check durante svincolo.
-- Causa: roster_players.club puo' essere '' (default import rose), mentre
-- players.team richiede btrim(team)<>''. Lo swap inseriva/aggiornava lo
-- svincolato con club vuoto. Ora club da fattori rosa, poi rosa, poi fallback.
begin;
update public.roster_players r
   set club=btrim(f.club), updated_at=now()
  from public.roster_player_factors f
 where f.player_key=public.market_player_key(r.name)
   and coalesce(btrim(r.club),'')=''
   and coalesce(btrim(f.club),'')<>'';

do $$
declare v_def text; v_new text; v_expr text;
begin
 v_expr:='coalesce(nullif(btrim(coalesce(v_factor.club,'''')),''''),nullif(btrim(coalesce(v_release.club,'''')),''''),case when p_abroad then ''Estero'' else ''Squadra da definire'' end)';
 select pg_get_functiondef('public.market_apply_roster_swap(uuid,public.players,integer,uuid,boolean,timestamptz)'::regprocedure) into v_def;
 v_new:=replace(v_def,'team=v_release.club,','team='||v_expr||',');
 v_new:=replace(v_new,'values(v_release.name,v_release.role,v_release.club,v_current,',
                      'values(v_release.name,v_release.role,'||v_expr||',v_current,');
 v_new:=replace(v_new,'''release_club'',v_release.club,','''release_club'','||v_expr||',');
 if v_new=v_def or position('Squadra da definire' in v_new)=0
    or position('team=v_release.club' in v_new)>0 then
  raise exception 'v53: patch market_apply_roster_swap non applicata';
 end if;
 execute v_new;
end $$;
revoke all on function public.market_apply_roster_swap(uuid,public.players,integer,uuid,boolean,timestamptz) from public,anon,authenticated;
commit;
