-- Review separately before applying. No role/password is created; no production migration is automatic.
-- Expose only public listing metadata and a numeric score through a separate read-only credential.
CREATE SCHEMA job_bot_read;
REVOKE ALL ON SCHEMA job_bot_read FROM PUBLIC;

CREATE VIEW job_bot_read.latest_recommendations AS
SELECT r.rank, r.site, r.company, r.title, r.url, r.location, r.experience,
       r.screen_score, r.created_at, l.started_at AS run_started_at, l.finished_at AS run_finished_at
FROM public.recommendations AS r
JOIN public.latest_run AS l ON l.id = 1 AND l.status = 'done'
WHERE l.finished_at IS NOT NULL
  AND r.created_at >= l.started_at
  AND r.created_at > now() - interval '72 hours'
  AND l.finished_at > now() - interval '72 hours';

REVOKE ALL ON job_bot_read.latest_recommendations FROM PUBLIC;
-- Existing owner must provision a dedicated read-only role with no write grants or other memberships.
-- GRANT USAGE ON SCHEMA job_bot_read TO job_bot_reader;
-- GRANT SELECT ON job_bot_read.latest_recommendations TO job_bot_reader;
-- Do not grant SELECT to raw_jobs, notion_pages, evidence_units, settings or recommendations.
