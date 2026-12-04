-- Run as postgres only after checking existing sport jobs and testing in staging.
-- The project must already have pg_cron installed and enabled.
select cron.schedule(
    'advent-sport-advanced-completion',
    '* * * * *',
    'select admin_dashboard.complete_due_advanced();'
);

-- To pause the new worker during rollback:
-- select cron.alter_job((select jobid from cron.job
--   where jobname = 'advent-sport-advanced-completion' and username = current_user), active := false);
