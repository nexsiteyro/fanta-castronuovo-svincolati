-- v54: fix notify_new_free_agents() "column is_new does not exist".
-- La funzione live riferiva NEW.is_new, colonna inesistente su players.
-- Ora: notifica solo su INSERT disponibile (nuovo vero nel listone),
-- nessuna colonna is_new. Il rientro di uno svincolato da swap rosa
-- NON e' un nuovo giocatore: market_apply_roster_swap imposta un GUC
-- transazionale che sopprime la notifica per quell'insert/update.
begin;

create or replace function public.push_notify_new_free_agent()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_recipients uuid[]; v_role_label text; v_quotation text;
begin
 begin
  if tg_op <> 'INSERT' then return new; end if;
  if coalesce(current_setting('app.suppress_new_free_agent_notify',true),'')='1' then
   return new;
  end if;
  if coalesce(new.market_status,'available') <> 'available' then return new; end if;
  select array_agg(id) into v_recipients from public.profiles where active=true;
  if v_recipients is null or array_length(v_recipients,1)=0 then return new; end if;
  v_role_label:=case new.role when 'P' then 'portiere' when 'D' then 'difensore'
   when 'C' then 'centrocampista' when 'A' then 'attaccante' else new.role end;
  v_quotation:=trim(trailing '.' from trim(trailing '0' from coalesce(new.quotation,0)::text));
  perform public.push_enqueue_to_profiles(v_recipients,'annunci_mercato',
   '🆕 Nuovo nel listone: '||new.name,
   new.name||' ('||v_role_label||', '||new.team||') è stato aggiunto agli svincolati. Quotazione: '||v_quotation||' crediti. Manifesta il tuo interesse dal portale.',
   'svincolati.html','nuovo-listone:'||new.id::text,'nuovo-listone-'||new.id::text,259200,'normal');
 exception when others then
  raise warning 'push nuovo listone non accodata per %: %',new.id,sqlerrm;
 end;
 return new;
end; $$;
revoke all on function public.push_notify_new_free_agent() from public,anon,authenticated;

-- Rimuovi tutti i trigger su players che puntano a una delle due funzioni
-- (evita doppie notifiche / trigger rotto residuo), elimina la funzione
-- rotta notify_new_free_agents e ricrea un solo trigger canonico.
do $$
declare r record;
begin
 for r in
  select t.tgname from pg_trigger t
  join pg_proc p on p.oid=t.tgfoid
  join pg_namespace n on n.oid=p.pronamespace
  where t.tgrelid='public.players'::regclass and not t.tgisinternal
    and n.nspname='public'
    and p.proname in ('push_notify_new_free_agent','notify_new_free_agents')
 loop
  execute format('drop trigger if exists %I on public.players',r.tgname);
 end loop;
end $$;
drop function if exists public.notify_new_free_agents();
create trigger players_push_new_free_agent
 after insert on public.players
 for each row execute function public.push_notify_new_free_agent();

-- Soppressione rientro svincolato nello swap rosa.
do $$
declare v_def text; v_new text;
begin
 select pg_get_functiondef('public.market_apply_roster_swap(uuid,public.players,integer,uuid,boolean,timestamptz)'::regprocedure) into v_def;
 if position('suppress_new_free_agent_notify' in v_def)>0 then return; end if;
 v_new:=replace(v_def,
  ' -- svincolato: disponibile se resta, departed se estero',
  ' perform set_config(''app.suppress_new_free_agent_notify'',''1'',true);'||chr(10)||
  ' -- svincolato: disponibile se resta, departed se estero');
 v_new:=replace(v_new,
  ' return v_snapshot||jsonb_build_object(',
  ' perform set_config(''app.suppress_new_free_agent_notify'',''0'',true);'||chr(10)||
  ' return v_snapshot||jsonb_build_object(');
 if v_new=v_def or position('suppress_new_free_agent_notify' in v_new)=0 then
  raise exception 'v54: patch soppressione swap non applicata';
 end if;
 execute v_new;
end $$;
revoke all on function public.market_apply_roster_swap(uuid,public.players,integer,uuid,boolean,timestamptz) from public,anon,authenticated;
commit;
