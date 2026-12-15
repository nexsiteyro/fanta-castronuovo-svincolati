-- FANTA CASTRONUOVO - Statistiche fantamedia assistite (Super Admin)
-- Fantacalcio.it vieta scraping/copia/archiviazione automatica: nessuna
-- importazione automatica. Colonne nullable, ultimo stato, solo 200 in rosa.
-- L'import CSV assistito aggiorna in place queste colonne; la sync fattori
-- Kaggle/openfootball non le sovrascrive (upsert parziale).
alter table public.roster_player_factors
  add column if not exists fantamedia numeric(5,2)
    check (fantamedia is null or fantamedia between 3 and 12),
  add column if not exists media_voto numeric(5,2)
    check (media_voto is null or media_voto between 3 and 10),
  add column if not exists partite_voto smallint
    check (partite_voto is null or partite_voto between 0 and 38),
  add column if not exists current_quotation numeric(8,2)
    check (current_quotation is null or current_quotation >= 0),
  add column if not exists fvm numeric(8,2)
    check (fvm is null or fvm >= 0),
  add column if not exists fantamedia_source_name text not null default '',
  add column if not exists fantamedia_source_url text not null default '',
  add column if not exists fantamedia_updated_at timestamptz;
