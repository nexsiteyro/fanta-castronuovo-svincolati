-- FANTA CASTRONUOVO - Comparatore nativo
-- Statistiche leggere, solo ultimo stato, per gli svincolati del portale.
-- I dati arrivano esclusivamente da file forniti/caricati dal SUPER ADMIN:
-- nessuna copia, scraping o importazione automatica da Fantacalcio.it.
-- Esegui DOPO schema.sql e policies.sql (servono is_active_user/is_super_admin).

create table if not exists public.free_agent_stats (
  player_id uuid primary key references public.players (id) on delete cascade,
  source_player_id integer,
  partite_voto smallint check (partite_voto is null or partite_voto between 0 and 38),
  media_voto numeric(5,2) check (media_voto is null or media_voto between 3 and 10),
  fantamedia numeric(5,2) check (fantamedia is null or fantamedia between 3 and 12),
  goals_for smallint check (goals_for is null or goals_for >= 0),
  goals_against smallint check (goals_against is null or goals_against >= 0),
  penalties_saved smallint check (penalties_saved is null or penalties_saved >= 0),
  penalties_taken smallint check (penalties_taken is null or penalties_taken >= 0),
  penalties_scored smallint check (penalties_scored is null or penalties_scored >= 0),
  penalties_missed smallint check (penalties_missed is null or penalties_missed >= 0),
  assists smallint check (assists is null or assists >= 0),
  yellow_cards smallint check (yellow_cards is null or yellow_cards >= 0),
  red_cards smallint check (red_cards is null or red_cards >= 0),
  own_goals smallint check (own_goals is null or own_goals >= 0),
  source_name text not null default '',
  source_url text not null default '',
  updated_at timestamptz not null default now(),
  check (
    penalties_taken is null or penalties_scored is null or penalties_missed is null
    or penalties_taken = penalties_scored + penalties_missed
  )
);

alter table public.free_agent_stats enable row level security;
revoke all on public.free_agent_stats from anon;
grant select, insert, update, delete on public.free_agent_stats to authenticated;
grant select, insert, update, delete on public.free_agent_stats to service_role;

-- Lettura per gli account attivi del portale; scrittura solo SUPER ADMIN.
drop policy if exists free_agent_stats_select_active on public.free_agent_stats;
create policy free_agent_stats_select_active on public.free_agent_stats
  for select to authenticated
  using (public.is_active_user());

drop policy if exists free_agent_stats_insert_super on public.free_agent_stats;
create policy free_agent_stats_insert_super on public.free_agent_stats
  for insert to authenticated
  with check (public.is_super_admin());

drop policy if exists free_agent_stats_update_super on public.free_agent_stats;
create policy free_agent_stats_update_super on public.free_agent_stats
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists free_agent_stats_delete_super on public.free_agent_stats;
create policy free_agent_stats_delete_super on public.free_agent_stats
  for delete to authenticated
  using (public.is_super_admin());

-- Import assistito atomico: aggiorna in un'unica transazione le statistiche
-- dei giocatori in rosa e, quando il file Excel le contiene, quelle degli
-- svincolati abbinati in modo rigoroso dal frontend (nome+ruolo+club).
-- Le chiavi assenti in una riga JSON non azzerano i valori già presenti.
create or replace function public.import_assisted_stats(
  p_roster jsonb,
  p_free_agents jsonb default '[]'::jsonb,
  p_source_name text default '',
  p_source_url text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  item jsonb;
  v_roster integer := 0;
  v_free integer := 0;
  v_now timestamptz := now();
begin
  if not public.is_super_admin() then
    raise exception 'Solo il Super Admin puo importare le statistiche assistite';
  end if;
  if p_roster is null or jsonb_typeof(p_roster) <> 'array' then
    raise exception 'Formato statistiche rosa non valido';
  end if;
  if p_free_agents is null or jsonb_typeof(p_free_agents) <> 'array' then
    raise exception 'Formato statistiche svincolati non valido';
  end if;

  for item in select value from jsonb_array_elements(p_roster)
  loop
    update public.roster_player_factors f
    set fantamedia = case when item ? 'fantamedia'
          then nullif(item ->> 'fantamedia', '')::numeric else f.fantamedia end,
        media_voto = case when item ? 'media_voto'
          then nullif(item ->> 'media_voto', '')::numeric else f.media_voto end,
        partite_voto = case when item ? 'partite_voto'
          then nullif(item ->> 'partite_voto', '')::smallint else f.partite_voto end,
        current_quotation = case when item ? 'current_quotation'
          then nullif(item ->> 'current_quotation', '')::numeric else f.current_quotation end,
        fvm = case when item ? 'fvm'
          then nullif(item ->> 'fvm', '')::numeric else f.fvm end,
        fantamedia_source_name = coalesce(p_source_name, ''),
        fantamedia_source_url = coalesce(p_source_url, ''),
        fantamedia_updated_at = v_now
    where f.player_key = item ->> 'player_key';
    if not found then
      raise exception 'Fattori base assenti per %', coalesce(item ->> 'roster_name', item ->> 'player_key');
    end if;
    v_roster := v_roster + 1;
  end loop;

  for item in select value from jsonb_array_elements(p_free_agents)
  loop
    if not exists (select 1 from public.players p where p.id = (item ->> 'player_id')::uuid) then
      raise exception 'Svincolato non trovato per statistiche assistite';
    end if;

    insert into public.free_agent_stats (
      player_id, source_player_id, partite_voto, media_voto, fantamedia,
      goals_for, goals_against, penalties_saved, penalties_taken,
      penalties_scored, penalties_missed, assists, yellow_cards, red_cards,
      own_goals, source_name, source_url, updated_at
    ) values (
      (item ->> 'player_id')::uuid,
      nullif(item ->> 'source_player_id', '')::integer,
      nullif(item ->> 'partite_voto', '')::smallint,
      nullif(item ->> 'media_voto', '')::numeric,
      nullif(item ->> 'fantamedia', '')::numeric,
      nullif(item ->> 'goals_for', '')::smallint,
      nullif(item ->> 'goals_against', '')::smallint,
      nullif(item ->> 'penalties_saved', '')::smallint,
      nullif(item ->> 'penalties_taken', '')::smallint,
      nullif(item ->> 'penalties_scored', '')::smallint,
      nullif(item ->> 'penalties_missed', '')::smallint,
      nullif(item ->> 'assists', '')::smallint,
      nullif(item ->> 'yellow_cards', '')::smallint,
      nullif(item ->> 'red_cards', '')::smallint,
      nullif(item ->> 'own_goals', '')::smallint,
      coalesce(p_source_name, ''), coalesce(p_source_url, ''), v_now
    )
    on conflict (player_id) do update
    set source_player_id = case when item ? 'source_player_id'
          then excluded.source_player_id else public.free_agent_stats.source_player_id end,
        partite_voto = case when item ? 'partite_voto'
          then excluded.partite_voto else public.free_agent_stats.partite_voto end,
        media_voto = case when item ? 'media_voto'
          then excluded.media_voto else public.free_agent_stats.media_voto end,
        fantamedia = case when item ? 'fantamedia'
          then excluded.fantamedia else public.free_agent_stats.fantamedia end,
        goals_for = case when item ? 'goals_for'
          then excluded.goals_for else public.free_agent_stats.goals_for end,
        goals_against = case when item ? 'goals_against'
          then excluded.goals_against else public.free_agent_stats.goals_against end,
        penalties_saved = case when item ? 'penalties_saved'
          then excluded.penalties_saved else public.free_agent_stats.penalties_saved end,
        penalties_taken = case when item ? 'penalties_taken'
          then excluded.penalties_taken else public.free_agent_stats.penalties_taken end,
        penalties_scored = case when item ? 'penalties_scored'
          then excluded.penalties_scored else public.free_agent_stats.penalties_scored end,
        penalties_missed = case when item ? 'penalties_missed'
          then excluded.penalties_missed else public.free_agent_stats.penalties_missed end,
        assists = case when item ? 'assists'
          then excluded.assists else public.free_agent_stats.assists end,
        yellow_cards = case when item ? 'yellow_cards'
          then excluded.yellow_cards else public.free_agent_stats.yellow_cards end,
        red_cards = case when item ? 'red_cards'
          then excluded.red_cards else public.free_agent_stats.red_cards end,
        own_goals = case when item ? 'own_goals'
          then excluded.own_goals else public.free_agent_stats.own_goals end,
        source_name = excluded.source_name,
        source_url = excluded.source_url,
        updated_at = excluded.updated_at;
    v_free := v_free + 1;
  end loop;

  return jsonb_build_object(
    'roster_updated', v_roster,
    'free_agents_updated', v_free,
    'updated_at', v_now
  );
end;
$$;

revoke all on function public.import_assisted_stats(jsonb, jsonb, text, text) from public, anon;
grant execute on function public.import_assisted_stats(jsonb, jsonb, text, text) to authenticated;

-- Realtime per aggiornare il Comparatore dopo un import del SUPER ADMIN.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'free_agent_stats'
  ) then
    alter publication supabase_realtime add table public.free_agent_stats;
  end if;
end;
$$;
