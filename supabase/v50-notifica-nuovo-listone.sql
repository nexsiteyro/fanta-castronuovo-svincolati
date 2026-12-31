-- v50: notifica push quando un nuovo giocatore viene aggiunto
-- al listone/svincolati (insert in public.players disponibile).
-- Categoria/preferenza esistente: annunci_mercato ("Annunci della lega").
-- Destinatari: tutte le società attive (profili active).
-- Dedupe: una sola notifica per giocatore e profilo, anche se il
-- trigger viene rieseguito o il giocatore viene riattivato.
-- Un errore di notifica non deve mai bloccare l'inserimento.

create or replace function public.push_notify_new_free_agent()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_recipients uuid[];
  v_role_label text;
  v_quotation text;
begin
  begin
    if coalesce(new.market_status, 'available') <> 'available' then
      return new;
    end if;
    select array_agg(id) into v_recipients
      from public.profiles
     where active = true;
    if v_recipients is null or array_length(v_recipients, 1) = 0 then
      return new;
    end if;
    v_role_label := case new.role
      when 'P' then 'portiere'
      when 'D' then 'difensore'
      when 'C' then 'centrocampista'
      when 'A' then 'attaccante'
      else new.role
    end;
    v_quotation := trim(trailing '.' from
      trim(trailing '0' from coalesce(new.quotation, 0)::text));
    perform public.push_enqueue_to_profiles(
      v_recipients,
      'annunci_mercato',
      '🆕 Nuovo nel listone: ' || new.name,
      new.name || ' (' || v_role_label || ', ' || new.team ||
        ') è stato aggiunto agli svincolati. Quotazione: ' ||
        v_quotation || ' crediti. Manifesta il tuo interesse dal portale.',
      'svincolati.html',
      'nuovo-listone:' || new.id::text,
      'nuovo-listone-' || new.id::text,
      259200,
      'normal'
    );
  exception when others then
    raise warning 'push nuovo listone non accodata per %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_notify_new_free_agent()
  from public, anon, authenticated;

drop trigger if exists players_push_new_free_agent on public.players;
create trigger players_push_new_free_agent
  after insert on public.players
  for each row execute function public.push_notify_new_free_agent();

-- Verifica attesa dopo applicazione:
-- select tgname from pg_trigger where tgname = 'players_push_new_free_agent';
-- Al prossimo inserimento disponibile: righe notification_outbox
-- category='annunci_mercato', dedupe_key like 'nuovo-listone:%'.
