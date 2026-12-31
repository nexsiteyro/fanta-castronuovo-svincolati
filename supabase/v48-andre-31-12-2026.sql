-- FANTA CASTRONUOVO - Nuovo arrivo listone 31/12/2026: Andre' (C, Napoli, Qt.A 8)
-- Fonte: Excel quotazioni fornito da ste. Idempotente e transazionale.
-- Svincolati disponibili 345 -> 346. Non tocca interessi, aste, crediti o rose.
begin;

insert into public.players (name, role, team, quotation, market_status)
select 'Andrè', 'C', 'Napoli', 8, 'available'
where not exists (
  select 1 from public.players p
  where lower(btrim(p.name)) in ('andrè','andré','andre')
    and lower(btrim(p.team)) = 'napoli'
);

update public.players
set role='C', team='Napoli', quotation=8, market_status='available'
where lower(btrim(name)) in ('andrè','andré','andre')
  and lower(btrim(team))='napoli';

insert into public.free_agent_stats (player_id, source_player_id, source_name, source_url, updated_at)
select p.id, 7686, 'Excel quotazioni fornito da ste 31/12/2026', '', now()
from public.players p
where lower(btrim(p.name)) in ('andrè','andré','andre')
  and lower(btrim(p.team))='napoli'
on conflict (player_id) do update
set source_player_id=excluded.source_player_id, updated_at=now();

do $$
declare v_avail integer; v_new integer;
begin
  select count(*) into v_avail from public.players where market_status='available';
  if v_avail <> 346 then raise exception 'Svincolati disponibili % attesi 346', v_avail; end if;
  select count(*) into v_new from public.players
   where lower(btrim(name)) in ('andrè','andré','andre')
     and role='C' and team='Napoli' and quotation=8 and market_status='available';
  if v_new <> 1 then raise exception 'Andre Napoli trovato % volte, atteso 1', v_new; end if;
end $$;

commit;
-- Verifica: select count(*) from public.players where market_status='available'; -- 346
