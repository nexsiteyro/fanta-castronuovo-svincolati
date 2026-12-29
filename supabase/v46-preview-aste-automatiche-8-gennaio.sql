-- v46: correzione preview aste automatiche dall'08/01/2027.
-- La v45 aveva aggiornato status/testi, ma la sostituzione della
-- chiamata slot nella preview poteva non agganciarsi al formato reale
-- di pg_get_functiondef, lasciando previsioni al 01/01/2027.
-- Qui ogni patch e' verificata singolarmente.
do $$
declare
  v_def text;
  v_new text;
begin
  -- Preview: floor delle nuove previsioni = apertura automatica 08/01.
  v_def := pg_get_functiondef(
    'public.market_auto_auction_preview_internal(timestamptz)'::regprocedure);
  v_new := regexp_replace(v_def,
    'v_floor := greatest\(\s*p_now \+ interval ''2 hours'',\s*public\.market_auctions_open_at\(\)\s*\);',
    'v_floor := greatest(p_now + interval ''2 hours'', public.market_auto_auctions_open_at());');
  if v_new = v_def and position('market_auto_auctions_open_at' in v_def) = 0 then
    raise exception 'v46: floor preview non patchato';
  end if;
  -- Anche la chiamata slot nuove previsioni deve partire dall'08/01.
  v_def := v_new;
  v_new := regexp_replace(v_def,
    'v_slot := public\.market_preview_find_auction_slot\(\s*v_floor, v_occupied, null\);',
    'v_slot := public.market_preview_find_auction_slot(greatest(v_floor, public.market_auto_auctions_open_at()), v_occupied, null);');
  if position('greatest(v_floor, public.market_auto_auctions_open_at())' in v_new) = 0 then
    raise exception 'v46: slot preview non patchato';
  end if;
  execute v_new;

  -- Helper slot: mai prima dell'apertura automatica per le preview.
  v_def := pg_get_functiondef(
    'public.market_preview_find_auction_slot(timestamptz,timestamptz[],date)'::regprocedure);
  v_new := replace(v_def,
    'public.market_auctions_open_at()',
    'public.market_auto_auctions_open_at()');
  if position('market_auto_auctions_open_at' in v_new) = 0 then
    raise exception 'v46: helper slot preview non patchato';
  end if;
  execute v_new;

  -- Scheduling reale: conferma guard/slot dall'08/01.
  v_def := pg_get_functiondef(
    'public.market_schedule_auto_auction_internal(uuid,timestamptz)'::regprocedure);
  v_new := replace(v_def,
    'public.market_auctions_open_at()',
    'public.market_auto_auctions_open_at()');
  if position('market_auto_auctions_open_at' in v_new) = 0 then
    raise exception 'v46: scheduling automatico non patchato';
  end if;
  execute v_new;
end;
$$;
-- Verifiche: market_auto_auctions_open_at()=2027-01-08 00:00 Rome;
-- market_auctions_open_at()/purchases=2027-01-01; preview next >=
-- 2027-01-08 21:00 Rome; proposte 04/12/28 gennaio invariate.
