-- 新任务与原Go历史严格分离；预留和job插入共享QueryRunner事务。
CREATE TABLE plugin_jobs (
 request_id UUID PRIMARY KEY REFERENCES billing_ledger(request_id),
 task_history_id BIGINT NOT NULL UNIQUE REFERENCES task_history(id),
 plugin_key VARCHAR(128) NOT NULL, plugin_version VARCHAR(64) NOT NULL,
 source_hash TEXT NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
 submission_hash TEXT NOT NULL CHECK(submission_hash ~ '^[a-f0-9]{64}$'),
 payload_ciphertext TEXT NOT NULL, upstream_task_id_ciphertext TEXT,
 state TEXT NOT NULL CHECK(state IN('queued','submitting','polling','succeeded','failed','pending','cancelled')),
 lease_owner TEXT, lease_token UUID, lease_until TIMESTAMPTZ,
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
 poll_attempts INTEGER NOT NULL DEFAULT 0 CHECK(poll_attempts>=0),
 max_poll_attempts INTEGER NOT NULL DEFAULT 1000 CHECK(max_poll_attempts BETWEEN 1 AND 10000),
 next_run_at TIMESTAMPTZ DEFAULT now(),
 deadline_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '24 hours',
 submit_started_at TIMESTAMPTZ, accepted_at TIMESTAMPTZ, finished_at TIMESTAMPTZ,
 last_error_code TEXT NOT NULL DEFAULT '',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(state<>'polling' OR upstream_task_id_ciphertext IS NOT NULL)
);
CREATE INDEX plugin_jobs_ready ON plugin_jobs(next_run_at) WHERE state IN('queued','polling','pending');
CREATE INDEX plugin_jobs_expired_submit ON plugin_jobs(lease_until) WHERE state='submitting';
