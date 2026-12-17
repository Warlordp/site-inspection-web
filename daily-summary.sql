-- Sends the inspection summary email (last 14 days) every other Friday at 7:00 PM India time.
-- The job runs every Friday at 13:30 UTC; the function skips alternate weeks.
-- Run once in Supabase › SQL Editor, after deploying the daily-summary function.
-- Replace PASTE-YOUR-CRON-SECRET-HERE with the same value you saved as the CRON_SECRET
-- function secret. Don't commit the real value: this repository is public.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('daily-summary') where exists (select 1 from cron.job where jobname = 'daily-summary');
select cron.schedule('daily-summary', '30 13 * * 5', $$
  select net.http_post(
    url := 'https://xcrpxtwikrsqqhuumpci.supabase.co/functions/v1/daily-summary',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', 'PASTE-YOUR-CRON-SECRET-HERE'),
    body := '{"days": 14, "everyOtherWeek": true}'::jsonb
  );
$$);
