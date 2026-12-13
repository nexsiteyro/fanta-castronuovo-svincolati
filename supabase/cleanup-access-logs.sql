-- FANTA CASTRONUOVO - Pulizia settimanale accessi
-- Ogni lunedi alle 03:00 UTC elimina solo i log di login piu vecchi di 30 giorni.
-- Non tocca interessi, giocatori, squadre o altri eventi del registro.
create extension if not exists pg_cron with schema pg_catalog;
select cron.unschedule(jobid) from cron.job where jobname = 'fanta-castronuovo-cleanup-login-logs';
select cron.schedule(
  'fanta-castronuovo-cleanup-login-logs',
  '0 3 * * 1',
  $$delete from public.activity_logs where action = 'login' and created_at < now() - interval '30 days'$$
);
