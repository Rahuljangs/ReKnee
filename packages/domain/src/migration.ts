// Versioned application-owned tables; migrations never remove unrelated data.
export const initialMigration = `
CREATE TABLE IF NOT EXISTS rk_schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS rk_users (
  id uuid PRIMARY KEY, revision integer NOT NULL DEFAULT 1,
  profile jsonb NOT NULL, preferences jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rk_sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rk_sessions_user_idx ON rk_sessions(user_id);
CREATE TABLE IF NOT EXISTS rk_messages (
  user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE, id uuid NOT NULL,
  role text NOT NULL CHECK(role IN ('user','assistant')), data jsonb NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS rk_concerns (
  user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE, id uuid NOT NULL,
  version integer NOT NULL, data jsonb NOT NULL, PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS rk_observations (
  user_id uuid NOT NULL, id uuid NOT NULL, concern_id uuid NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY(user_id,id), FOREIGN KEY(user_id,concern_id) REFERENCES rk_concerns(user_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS rk_plans (
  user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE, id uuid NOT NULL,
  version integer NOT NULL, data jsonb NOT NULL, PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS rk_plan_revisions (
  user_id uuid NOT NULL, plan_id uuid NOT NULL, version integer NOT NULL, data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,plan_id,version),
  FOREIGN KEY(user_id,plan_id) REFERENCES rk_plans(user_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS rk_activity_logs (
  user_id uuid NOT NULL, id uuid NOT NULL, plan_id uuid NOT NULL, task_id uuid NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY(user_id,id), FOREIGN KEY(user_id,plan_id) REFERENCES rk_plans(user_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS rk_followups (
  user_id uuid NOT NULL, id uuid NOT NULL, concern_id uuid NOT NULL, concern_version integer NOT NULL,
  due_at timestamptz NOT NULL, status text NOT NULL CHECK(status IN ('scheduled','cancelled','delivered','skipped')),
  data jsonb NOT NULL, PRIMARY KEY(user_id,id), FOREIGN KEY(user_id,concern_id) REFERENCES rk_concerns(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS rk_followups_due_idx ON rk_followups(due_at) WHERE status='scheduled';
CREATE UNIQUE INDEX IF NOT EXISTS rk_followups_one_scheduled_idx ON rk_followups(user_id,concern_id) WHERE status='scheduled';
CREATE TABLE IF NOT EXISTS rk_notifications (
  user_id uuid NOT NULL, id uuid NOT NULL, concern_id uuid NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY(user_id,id), FOREIGN KEY(user_id,concern_id) REFERENCES rk_concerns(user_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS rk_audit (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,
  action text NOT NULL, origin text NOT NULL, entity_id uuid, source_message_id uuid,
  data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rk_audit_user_idx ON rk_audit(user_id,created_at);
CREATE TABLE IF NOT EXISTS rk_operations (
  user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE, operation_id uuid NOT NULL,
  fingerprint text NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,operation_id)
);
CREATE TABLE IF NOT EXISTS rk_chat_turns (
  user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE, message_id uuid NOT NULL,
  fingerprint text NOT NULL, status text NOT NULL CHECK(status IN ('running','completed','failed')),
  lease_id uuid NOT NULL, lease_expires_at timestamptz NOT NULL, response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,message_id), FOREIGN KEY(user_id,message_id) REFERENCES rk_messages(user_id,id) ON DELETE CASCADE
);
INSERT INTO rk_schema_migrations(version) VALUES(1) ON CONFLICT DO NOTHING;
ALTER TABLE rk_activity_logs ADD COLUMN IF NOT EXISTS sequence bigint GENERATED ALWAYS AS IDENTITY;
INSERT INTO rk_schema_migrations(version) VALUES(2) ON CONFLICT DO NOTHING;
`;
