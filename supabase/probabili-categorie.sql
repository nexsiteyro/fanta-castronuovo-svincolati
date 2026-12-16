-- FANTA CASTRONUOVO - Probabili a categorie, correzioni manuali motivate
-- Nessun indice numerico: lineup_status conserva solo la correzione
-- manuale SUPER ADMIN (categoria + motivo + scadenza). La categoria
-- automatica e' derivata nel portale dai dati gia' sincronizzati.
-- Privacy invariata: lettura solo propria rosa o SUPER ADMIN (RLS in
-- probabili.sql), scrittura solo SUPER ADMIN.

alter table public.lineup_status
  add column if not exists reason text not null default '',
  add column if not exists expires_at timestamptz;

comment on column public.lineup_status.reason is
  'Motivo breve della correzione manuale Probabili mostrato alla squadra proprietaria';
comment on column public.lineup_status.expires_at is
  'Scadenza correzione manuale Probabili; dopo questa data torna la categoria automatica';

-- Correzioni gia' presenti: scadenza prudente a 7 giorni dall'ultimo
-- aggiornamento, cosi' non restano attive indefinitamente.
update public.lineup_status
   set expires_at = updated_at + interval '7 days'
 where expires_at is null;
