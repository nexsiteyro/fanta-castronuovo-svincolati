-- FANTA CASTRONUOVO - Crediti disponibili per conguagli scambi
-- Disponibili effettivi = crediti attuali dichiarati + bonus gennaio (+100).
-- Privacy: ogni squadra legge solo i propri crediti esatti; Super Admin tutto.
-- Per l'avversaria esiste solo RPC fattibilita'/massimo pagabile necessario.
alter table public.team_credits
  add column if not exists current_credits numeric(10,2) check (current_credits >= 0),
  add column if not exists january_bonus numeric(10,2) not null default 100 check (january_bonus >= 0),
  add column if not exists source text not null default '',
  add column if not exists declared_at date;
comment on column public.team_credits.credits is
  'Crediti effettivamente disponibili per conguagli: current_credits + january_bonus';
comment on column public.team_credits.current_credits is
  'Crediti attuali dichiarati da ste';

drop policy if exists team_credits_select_active on public.team_credits;
drop policy if exists team_credits_select_own_or_super on public.team_credits;
create policy team_credits_select_own_or_super on public.team_credits
  for select to authenticated
  using (profile_id = auth.uid() or public.is_super_admin());

create or replace function public.trade_credit_feasibility(
  p_payer uuid,
  p_needed numeric,
  p_already_gives numeric default 0,
  p_already_receives numeric default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_available numeric;
  v_net numeric;
  v_payable numeric;
begin
  if not public.is_active_user() then
    raise exception 'Sessione non valida';
  end if;
  select credits into v_available
  from public.team_credits where profile_id = p_payer;
  if v_available is null then
    return jsonb_build_object('known', false);
  end if;
  v_net := v_available - coalesce(p_already_gives, 0) + coalesce(p_already_receives, 0);
  v_payable := greatest(0, least(floor(coalesce(p_needed, 0)), floor(v_net)));
  return jsonb_build_object(
    'known', true,
    'feasible', v_payable >= coalesce(p_needed, 0),
    'max_payable', v_payable,
    'shortfall', greatest(0, coalesce(p_needed, 0) - v_payable)
  );
end;
$$;
revoke all on function public.trade_credit_feasibility(uuid, numeric, numeric, numeric)
  from public, anon;
grant execute on function public.trade_credit_feasibility(uuid, numeric, numeric, numeric)
  to authenticated;

-- Import CSV rose: la colonna crediti contiene gli ATTUALI dichiarati;
-- disponibili salvati = attuali + 100 gennaio.
create or replace function public.import_rosters(
  p_players jsonb,
  p_credits jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_players integer;
  v_credits integer := 0;
begin
  if not public.is_super_admin() then
    raise exception 'Solo il Super Admin puo importare le rose';
  end if;
  if p_players is null or jsonb_typeof(p_players) <> 'array'
     or jsonb_array_length(p_players) = 0 then
    raise exception 'Nessun giocatore da importare';
  end if;
  if p_credits is not null and jsonb_typeof(p_credits) <> 'array' then
    raise exception 'Formato crediti non valido';
  end if;
  delete from public.roster_players;
  insert into public.roster_players (profile_id, name, role, club, quotation)
  select (item ->> 'profile_id')::uuid, btrim(item ->> 'name'),
    upper(btrim(item ->> 'role')), coalesce(btrim(item ->> 'club'), ''),
    (item ->> 'quotation')::numeric
  from jsonb_array_elements(p_players) as item;
  get diagnostics v_players = row_count;
  if p_credits is not null and jsonb_array_length(p_credits) > 0 then
    insert into public.team_credits
      (profile_id, credits, current_credits, january_bonus, source, declared_at)
    select (item ->> 'profile_id')::uuid,
      (item ->> 'credits')::numeric + 100,
      (item ->> 'credits')::numeric, 100,
      'CSV Super Admin: crediti attuali dichiarati', current_date
    from jsonb_array_elements(p_credits) as item
    on conflict (profile_id) do update
      set credits = excluded.credits,
          current_credits = excluded.current_credits,
          january_bonus = excluded.january_bonus,
          source = excluded.source,
          declared_at = excluded.declared_at,
          updated_at = now();
    get diagnostics v_credits = row_count;
  end if;
  perform public.log_activity(auth.uid(), 'rosters_imported',
    public.actor_team_name(auth.uid()) || ' ha importato le rose (' ||
      v_players || ' giocatori)',
    jsonb_build_object('players', v_players, 'credits_updated', v_credits));
  return jsonb_build_object('players', v_players, 'credits_updated', v_credits);
end;
$$;
revoke all on function public.import_rosters(jsonb, jsonb) from public, anon;
grant execute on function public.import_rosters(jsonb, jsonb) to authenticated;
