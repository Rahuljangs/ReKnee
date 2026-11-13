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
CREATE INDEX IF NOT EXISTS rk_audit_chat_source_idx ON rk_audit(user_id,source_message_id,created_at) WHERE origin='chat' AND source_message_id IS NOT NULL;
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
CREATE TABLE IF NOT EXISTS rk_conversations (
 user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,id uuid NOT NULL,is_default boolean NOT NULL DEFAULT false,version integer NOT NULL,data jsonb NOT NULL,PRIMARY KEY(user_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS rk_conversations_default_idx ON rk_conversations(user_id) WHERE is_default;
WITH missing AS (SELECT u.id AS user_id,gen_random_uuid() AS id,u.created_at FROM rk_users u WHERE NOT EXISTS(SELECT 1 FROM rk_conversations c WHERE c.user_id=u.id AND c.is_default))
INSERT INTO rk_conversations(user_id,id,is_default,version,data) SELECT user_id,id,true,1,jsonb_build_object('id',id,'title','Recovery chat','version',1,'archived',false,'bookmarked',false,'isDefault',true,'createdAt',created_at,'updatedAt',created_at) FROM missing;
ALTER TABLE rk_messages ADD COLUMN IF NOT EXISTS conversation_id uuid;
UPDATE rk_messages m SET conversation_id=c.id,data=m.data||jsonb_build_object('conversationId',c.id,'bookmarked',false) FROM rk_conversations c WHERE c.user_id=m.user_id AND c.is_default AND m.conversation_id IS NULL;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='rk_messages_conversation_fk' AND conrelid='rk_messages'::regclass) THEN ALTER TABLE rk_messages ADD CONSTRAINT rk_messages_conversation_fk FOREIGN KEY(user_id,conversation_id) REFERENCES rk_conversations(user_id,id) ON DELETE CASCADE; END IF; END $$;
ALTER TABLE rk_notifications ALTER COLUMN concern_id DROP NOT NULL;
CREATE TABLE IF NOT EXISTS rk_reminders (
 user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,id uuid NOT NULL,version integer NOT NULL,next_due_at timestamptz,next_occurrence_key text,data jsonb NOT NULL,PRIMARY KEY(user_id,id)
);
CREATE INDEX IF NOT EXISTS rk_reminders_due_idx ON rk_reminders(next_due_at) WHERE next_due_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS rk_reminder_deliveries (
 user_id uuid NOT NULL,reminder_id uuid NOT NULL,reminder_version integer NOT NULL,occurrence_key text NOT NULL,notification_id uuid,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,reminder_id,reminder_version,occurrence_key),FOREIGN KEY(user_id,reminder_id) REFERENCES rk_reminders(user_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS rk_checkins (
 user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,id uuid NOT NULL,target_type text NOT NULL,target_id uuid NOT NULL,local_date date NOT NULL,slot text NOT NULL DEFAULT '',data jsonb NOT NULL,PRIMARY KEY(user_id,id),UNIQUE(user_id,target_type,target_id,local_date,slot)
);
CREATE TABLE IF NOT EXISTS rk_community_members (
 user_id uuid UNIQUE NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,id uuid PRIMARY KEY,alias text NOT NULL,joined boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rk_community_posts (
 id uuid PRIMARY KEY,member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,channel_id text NOT NULL,version integer NOT NULL,title text NOT NULL,body text NOT NULL,visibility text NOT NULL DEFAULT 'visible' CHECK(visibility IN ('visible','pending_review')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rk_community_comments (
 id uuid PRIMARY KEY,post_id uuid NOT NULL REFERENCES rk_community_posts(id) ON DELETE CASCADE,member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,body text NOT NULL,visibility text NOT NULL DEFAULT 'visible' CHECK(visibility IN ('visible','pending_review')),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rk_community_reactions (
 post_id uuid NOT NULL REFERENCES rk_community_posts(id) ON DELETE CASCADE,member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,reaction text NOT NULL CHECK(reaction IN ('support','celebrate','helpful')),PRIMARY KEY(post_id,member_id)
);
CREATE TABLE IF NOT EXISTS rk_community_reports (
 id uuid PRIMARY KEY,member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,target_type text NOT NULL,target_id uuid NOT NULL,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(member_id,target_type,target_id)
);
CREATE TABLE IF NOT EXISTS rk_community_blocks (
 member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,blocked_member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,PRIMARY KEY(member_id,blocked_member_id),CHECK(member_id<>blocked_member_id)
);
CREATE TABLE IF NOT EXISTS rk_community_operations (
 user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,operation_id uuid NOT NULL,fingerprint text NOT NULL,entity_id uuid,PRIMARY KEY(user_id,operation_id)
);
CREATE TABLE IF NOT EXISTS rk_community_moderation_audit (
 id uuid PRIMARY KEY,member_id uuid NOT NULL REFERENCES rk_community_members(id) ON DELETE CASCADE,target_type text NOT NULL,target_id uuid NOT NULL,decision text NOT NULL CHECK(decision IN ('approve','remove')),reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rk_community_posts_feed_idx ON rk_community_posts(created_at DESC) WHERE visibility='visible';
CREATE INDEX IF NOT EXISTS rk_community_comments_post_idx ON rk_community_comments(post_id,created_at);
INSERT INTO rk_schema_migrations(version) VALUES(3) ON CONFLICT DO NOTHING;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM rk_schema_migrations WHERE version=4) THEN
 WITH history AS (
  SELECT l.*,u.preferences->>'timezone' AS timezone,((l.data->>'createdAt')::timestamptz AT TIME ZONE COALESCE(u.preferences->>'timezone','UTC'))::date AS activity_date,
   row_number() OVER(PARTITION BY l.user_id,l.task_id,((l.data->>'createdAt')::timestamptz AT TIME ZONE COALESCE(u.preferences->>'timezone','UTC'))::date ORDER BY l.sequence DESC) AS recency
  FROM rk_activity_logs l JOIN rk_users u ON u.id=l.user_id
 )
 INSERT INTO rk_checkins(user_id,id,target_type,target_id,local_date,slot,data)
 SELECT user_id,id,'task',task_id,activity_date,'',jsonb_build_object('id',id,'targetType','task','targetId',task_id,'localDate',activity_date,'timezone',COALESCE(timezone,'UTC'),'completed',(data->>'completed')::boolean,'note',COALESCE(data->>'note',''),'createdAt',data->>'createdAt','updatedAt',data->>'createdAt') FROM history WHERE recency=1 ON CONFLICT(user_id,target_type,target_id,local_date,slot) DO NOTHING;
 INSERT INTO rk_schema_migrations(version) VALUES(4);
 END IF; END $$;
INSERT INTO rk_schema_migrations(version) VALUES(5) ON CONFLICT DO NOTHING;
`;

/** Separate additive migration: current deployments do not repeat earlier DDL. */
export const identityMigration=`
CREATE TABLE IF NOT EXISTS rk_clerk_identities (
 subject text PRIMARY KEY,
 user_id uuid UNIQUE REFERENCES rk_users(id) ON DELETE SET NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','deleted')),
 created_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz,
 provider_delete_pending boolean NOT NULL DEFAULT false,
 provider_deleted_at timestamptz,
 claimed_preview_token_hash text CHECK(claimed_preview_token_hash IS NULL OR claimed_preview_token_hash ~ '^[a-f0-9]{64}$'),
 CHECK((status='active' AND user_id IS NOT NULL AND deleted_at IS NULL) OR (status='deleted' AND user_id IS NULL AND deleted_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS rk_clerk_deletions_pending_idx ON rk_clerk_identities(deleted_at) WHERE provider_delete_pending;
INSERT INTO rk_schema_migrations(version) VALUES(6) ON CONFLICT DO NOTHING;
`;

export const identityClaimRecoveryMigration=`
ALTER TABLE rk_clerk_identities ADD COLUMN IF NOT EXISTS claimed_preview_token_hash text CHECK(claimed_preview_token_hash IS NULL OR claimed_preview_token_hash ~ '^[a-f0-9]{64}$');
INSERT INTO rk_schema_migrations(version) VALUES(7) ON CONFLICT DO NOTHING;
`;

/** Preserve all existing identities while separating authentication providers. */
export const providerIdentityMigration=`
ALTER TABLE rk_clerk_identities RENAME TO rk_account_identities;
ALTER TABLE rk_account_identities ADD COLUMN provider text NOT NULL DEFAULT 'clerk' CHECK(provider IN ('clerk','firebase'));
ALTER TABLE rk_account_identities DROP CONSTRAINT rk_clerk_identities_pkey;
ALTER TABLE rk_account_identities ADD PRIMARY KEY(provider,subject);
CREATE VIEW rk_clerk_identities AS SELECT subject,user_id,status,created_at,deleted_at,provider_delete_pending,provider_deleted_at,claimed_preview_token_hash FROM rk_account_identities WHERE provider='clerk' WITH LOCAL CHECK OPTION;
INSERT INTO rk_schema_migrations(version) VALUES(8);
`;

export const assistantReportMigration=`
CREATE TABLE rk_assistant_reports (
 id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,
 message_id uuid NOT NULL,reason text NOT NULL CHECK(reason IN ('unsafe','incorrect','offensive','privacy','other')),
 details text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reviewed')),
 created_at timestamptz NOT NULL DEFAULT now(),reviewed_at timestamptz,review_decision text,review_note text,
 UNIQUE(user_id,message_id),FOREIGN KEY(user_id,message_id) REFERENCES rk_messages(user_id,id) ON DELETE CASCADE
);
CREATE INDEX rk_assistant_reports_pending_idx ON rk_assistant_reports(created_at) WHERE status='pending';
CREATE INDEX rk_assistant_reports_user_date_idx ON rk_assistant_reports(user_id,created_at);
INSERT INTO rk_schema_migrations(version) VALUES(9);
`;

export const identityNamespaceMigration=`
CREATE TABLE rk_identity_namespaces(provider text PRIMARY KEY CHECK(provider IN ('clerk','firebase')),issuer text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO rk_schema_migrations(version) VALUES(10);
`;

export const aiConsentMigration=`
ALTER TABLE rk_users ADD COLUMN ai_consent jsonb;
ALTER TABLE rk_users ADD CONSTRAINT rk_users_ai_consent_object CHECK(ai_consent IS NULL OR jsonb_typeof(ai_consent)='object');
INSERT INTO rk_schema_migrations(version) VALUES(11);
`;

export const chatBudgetMigration=`
CREATE TABLE rk_ai_global_daily_usage(day date PRIMARY KEY,turns integer NOT NULL CHECK(turns>=0));
CREATE TABLE rk_ai_user_daily_usage(user_id uuid NOT NULL REFERENCES rk_users(id) ON DELETE CASCADE,day date NOT NULL,turns integer NOT NULL CHECK(turns>=0),PRIMARY KEY(user_id,day));
ALTER TABLE rk_chat_turns ADD COLUMN ai_budget_day date;
ALTER TABLE rk_chat_turns ADD COLUMN generation_attempts integer NOT NULL DEFAULT 0 CHECK(generation_attempts>=0);
INSERT INTO rk_schema_migrations(version) VALUES(12);
`;

/** Minimal durable erasure journal used to suppress deleted users after restoring a backup. */
export const deletionLedgerMigration=`
CREATE TABLE rk_deletion_ledger(user_id uuid PRIMARY KEY,deleted_at timestamptz NOT NULL DEFAULT now());
INSERT INTO rk_schema_migrations(version) VALUES(13);
`;
