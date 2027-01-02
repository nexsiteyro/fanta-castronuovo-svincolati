-- FANTA CASTRONUOVO - Controllo quotazioni 02/01/2027
-- Fonte: Excel quotazioni fornito da ste il 02/01/2027.
-- Confronto per Id Fantacalcio con il file del 31/12/2026 (546 attivi, 64 ceduti):
--   arrivi 0, partenze 0, cambi squadra 0, cambi ruolo/nome 0,
--   variazioni Qt.A/FVM (anche Mantra) 0, ceduti invariati 64.
-- Ultimo aggiunto resta Andre' (C, Napoli, Qt.A 8, Id 7686), gia' nel portale.
-- Pertanto questa migrazione e' volutamente NO-OP: nessuna scrittura.
-- Non tocca rose, interessi, aste, acquisti/svincoli gia' avvenuti o crediti,
-- e non riattiva giocatori acquistati o partiti. Sicura e idempotente se eseguita.
begin;

-- Solo verifica in lettura dello stato corrente (nessun assert su market_status:
-- acquisti e svincoli legittimi possono averlo cambiato dopo il 31/12).
select
  (select count(*) from public.players) as giocatori_tabella_svincolati,
  (select count(*) from public.players where market_status = 'available') as disponibili_ora,
  (select count(*) from public.roster_players) as giocatori_in_rosa,
  (select count(*) from public.players
    where lower(btrim(name)) in ('andrè','andré','andre')
      and role = 'C' and team = 'Napoli') as andre_napoli_presente;

commit;
