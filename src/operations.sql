-- Additive migration. Existing teams, games and published results remain intact.
CREATE TABLE IF NOT EXISTS event_control (
 id int PRIMARY KEY CHECK(id=1), password_hash text, password_epoch int NOT NULL DEFAULT 0,
 metrics jsonb NOT NULL DEFAULT '[]', tiebreakers jsonb NOT NULL DEFAULT '[]'
);
INSERT INTO event_control(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS people (
 id serial PRIMARY KEY, name varchar(100) NOT NULL, team_id int REFERENCES teams(id) ON DELETE SET NULL,
 active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS staff (
 telegram_id bigint PRIMARY KEY, display_name varchar(100) NOT NULL,
 role varchar(20) NOT NULL CHECK(role IN ('admin','lead','helper','revoked')),
 person_id int UNIQUE REFERENCES people(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS join_requests (
 telegram_id bigint PRIMARY KEY, display_name varchar(100) NOT NULL,
 password_epoch int NOT NULL, status text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS login_limits (
 key text PRIMARY KEY, count int NOT NULL DEFAULT 0, window_start timestamptz NOT NULL DEFAULT now(),
 blocked_until timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fields (
 id serial PRIMARY KEY, name varchar(80) UNIQUE NOT NULL, closed boolean NOT NULL DEFAULT false,
 version int NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS turbo_sessions (
 id serial PRIMARY KEY, name varchar(100) NOT NULL, min_games int NOT NULL DEFAULT 3 CHECK(min_games BETWEEN 1 AND 1000),
 metrics jsonb NOT NULL DEFAULT '["received","distributed","hits","empty_round"]',
 tiebreakers jsonb NOT NULL DEFAULT '["received","distributed","hits","empty_round"]',
 finished boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS match_ops (
 id serial PRIMARY KEY, game_id int UNIQUE REFERENCES games(id) ON DELETE CASCADE,
 session_id int REFERENCES turbo_sessions(id), field_id int REFERENCES fields(id),
 helper_id bigint REFERENCES staff(telegram_id), coordinator_id bigint REFERENCES staff(telegram_id),
 status text NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','assigned','live','paused','pending','correction','finished','cancelled')),
 current_round int NOT NULL DEFAULT 1 CHECK(current_round>0), winning_side char(1) CHECK(winning_side IN ('A','B')),
 reporter_id bigint, approved_by bigint, reason text NOT NULL DEFAULT '', resume_locked boolean NOT NULL DEFAULT false,
 version int NOT NULL DEFAULT 1, started_at timestamptz, ended_at timestamptz,
 CHECK((game_id IS NULL) <> (session_id IS NULL))
);
CREATE TABLE IF NOT EXISTS match_roster (
 id serial PRIMARY KEY, match_id int NOT NULL REFERENCES match_ops(id) ON DELETE CASCADE,
 side char(1) NOT NULL CHECK(side IN ('A','B')),
 person_id int REFERENCES people(id), team_id int REFERENCES teams(id), guest_name varchar(100),
 CHECK(num_nonnulls(person_id,team_id,guest_name)=1),
 UNIQUE(match_id,person_id), UNIQUE(match_id,team_id)
);
CREATE TABLE IF NOT EXISTS metric_events (
 id bigserial PRIMARY KEY, match_id int NOT NULL REFERENCES match_ops(id) ON DELETE CASCADE,
 subject_id int REFERENCES match_roster(id), metric text NOT NULL CHECK(metric IN ('received','distributed','hits','empty_round','round')),
 amount int NOT NULL CHECK(amount BETWEEN 0 AND 10000), actor_id bigint NOT NULL,
 undone_by bigint, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS operation_requests (request_id varchar(150) PRIMARY KEY, actor_id bigint NOT NULL, action text NOT NULL);
CREATE INDEX IF NOT EXISTS ops_status ON match_ops(status);
CREATE INDEX IF NOT EXISTS metrics_match ON metric_events(match_id);
CREATE INDEX IF NOT EXISTS roster_person ON match_roster(person_id);
CREATE INDEX IF NOT EXISTS audit_time ON audit_log(created_at);

ALTER TABLE event_control ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'classic' CHECK(mode IN ('classic','turbo'));
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Europe/Berlin';
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS site_password_hash text;
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS site_methods jsonb NOT NULL DEFAULT '[]';
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS site_epoch int NOT NULL DEFAULT 1;
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS site_version int NOT NULL DEFAULT 1;
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS played_on date;
UPDATE match_ops SET played_on=coalesce(started_at,ended_at,now()) AT TIME ZONE 'Europe/Berlin' WHERE played_on IS NULL;
ALTER TABLE match_ops ALTER COLUMN played_on SET DEFAULT CURRENT_DATE;
ALTER TABLE match_ops ALTER COLUMN played_on SET NOT NULL;
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS turbo_min_games int NOT NULL DEFAULT 3 CHECK(turbo_min_games BETWEEN 1 AND 1000);
CREATE INDEX IF NOT EXISTS ops_day ON match_ops(played_on);
CREATE TABLE IF NOT EXISTS site_accounts (
 id serial PRIMARY KEY, username varchar(80) UNIQUE NOT NULL, password_hash text,
 telegram_id bigint UNIQUE, active boolean NOT NULL DEFAULT true, version int NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS site_sessions (
 token_hash char(64) PRIMARY KEY, account_id int REFERENCES site_accounts(id) ON DELETE CASCADE,
 account_version int, epoch int NOT NULL, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS site_session_expiry ON site_sessions(expires_at);
CREATE TABLE IF NOT EXISTS site_challenges (
 token_hash char(64) PRIMARY KEY, binding_hash char(64) NOT NULL, telegram_id bigint,
 account_id int REFERENCES site_accounts(id) ON DELETE CASCADE,
 account_version int, remember boolean NOT NULL DEFAULT false,
 approved boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL,
 epoch int NOT NULL
);

ALTER TABLE event_control ADD COLUMN IF NOT EXISTS mode_initialized boolean NOT NULL DEFAULT false;

ALTER TABLE metric_events ADD COLUMN IF NOT EXISTS round_no int;

ALTER TABLE event_control ADD COLUMN IF NOT EXISTS turbo_tiebreakers jsonb NOT NULL DEFAULT '["received","distributed","hits","empty_round"]';

ALTER TABLE site_challenges ADD COLUMN IF NOT EXISTS next_path text NOT NULL DEFAULT '/';

-- One current navigation message per private chat and application database.
CREATE TABLE IF NOT EXISTS bot_ui_messages (
 chat_id bigint PRIMARY KEY, message_id bigint NOT NULL
);

ALTER TABLE teams ADD COLUMN IF NOT EXISTS public_path text;
ALTER TABLE people ADD COLUMN IF NOT EXISTS public_path text;
CREATE TABLE IF NOT EXISTS team_urls(path text PRIMARY KEY,team_id int NOT NULL REFERENCES teams(id) ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS team_url_case ON team_urls(lower(path));
CREATE TABLE IF NOT EXISTS person_urls(path text PRIMARY KEY,person_id int NOT NULL REFERENCES people(id) ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS person_url_case ON person_urls(lower(path));
CREATE TABLE IF NOT EXISTS group_invites(token_hash text PRIMARY KEY,created_by bigint NOT NULL,expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS telegram_groups(chat_id bigint PRIMARY KEY,title text NOT NULL,updates boolean NOT NULL DEFAULT false,enabled_by bigint NOT NULL);
ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS control_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE staff ADD COLUMN IF NOT EXISTS telegram_known boolean NOT NULL DEFAULT false;

-- A calendar date has a single capture profile. Historical sessions remain unchanged.
CREATE TABLE IF NOT EXISTS turbo_days(
 played_on date PRIMARY KEY,
 session_id int UNIQUE NOT NULL REFERENCES turbo_sessions(id) ON DELETE CASCADE,
 profile text NOT NULL CHECK(profile IN ('simple','standard','advanced'))
);
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS recorded_later boolean NOT NULL DEFAULT false;
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS public_sections jsonb NOT NULL DEFAULT '[]';
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS wildcard_result jsonb;
CREATE TABLE IF NOT EXISTS team_invites(
 token_hash text PRIMARY KEY, expires_at timestamptz NOT NULL,
 created_by bigint REFERENCES staff(telegram_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS turbo_history ON match_ops(played_on,session_id) WHERE status='finished';
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ftb_event_parade' AND conrelid='metric_events'::regclass) THEN
 ALTER TABLE metric_events DROP CONSTRAINT IF EXISTS metric_events_metric_check;
 ALTER TABLE metric_events DROP CONSTRAINT IF EXISTS ftb_event_kind;
 ALTER TABLE metric_events ADD CONSTRAINT ftb_event_parade CHECK(metric IN ('parade','received','distributed','hits','empty_round','round','misses'));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS import_drafts(
 id serial PRIMARY KEY, actor_id bigint NOT NULL REFERENCES staff(telegram_id) ON DELETE CASCADE,
 payload jsonb NOT NULL, fingerprint text NOT NULL, state text NOT NULL DEFAULT 'pending',
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 UNIQUE(actor_id,fingerprint)
);
CREATE TABLE IF NOT EXISTS annual_balances(
 year int NOT NULL, person_id int NOT NULL REFERENCES people(id) ON DELETE CASCADE,
 wins int NOT NULL, losses int NOT NULL, batch int NOT NULL REFERENCES import_drafts(id) ON DELETE CASCADE,
 PRIMARY KEY(year,person_id)
);
CREATE INDEX IF NOT EXISTS metrics_subject ON metric_events(subject_id) WHERE undone_by IS NULL;
ALTER TABLE site_accounts ADD COLUMN IF NOT EXISTS team_member boolean NOT NULL DEFAULT false;

-- OAuth clients and grants are isolated in the Turbo database. Bearer credentials
-- and browser bindings are stored as hashes; no Telegram token enters this service.
CREATE TABLE IF NOT EXISTS mcp_clients (
 id text PRIMARY KEY, metadata jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_consent (
 token_hash text PRIMARY KEY, binding_hash text NOT NULL,
 client_id text NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
 admin_id bigint NOT NULL, origin text NOT NULL,
 redirect_uri text NOT NULL, scopes text[] NOT NULL,
 challenge text NOT NULL, state text, approved boolean NOT NULL DEFAULT false,
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_codes (
 code_hash text PRIMARY KEY, client_id text NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
 admin_id bigint NOT NULL, origin text NOT NULL, redirect_uri text NOT NULL,
 scopes text[] NOT NULL, challenge text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_grants (
 access_hash text PRIMARY KEY, refresh_hash text UNIQUE NOT NULL,
 client_id text NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
 admin_id bigint NOT NULL, origin text NOT NULL, scopes text[] NOT NULL,
 access_expires_at timestamptz NOT NULL, refresh_expires_at timestamptz NOT NULL
);

-- Manual aborts preserve all observations for a time-limited recovery.
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS cancelled_from text;
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS cancelled_by bigint;
CREATE TABLE IF NOT EXISTS bot_match_pins (
 match_id int NOT NULL REFERENCES match_ops(id) ON DELETE CASCADE,
 chat_id bigint NOT NULL, message_id bigint NOT NULL,
 PRIMARY KEY(match_id,chat_id)
);

ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS live_message bigint;
ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS live_body text;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS notify_games boolean NOT NULL DEFAULT true;
ALTER TABLE bot_match_pins ADD COLUMN IF NOT EXISTS live_widget boolean NOT NULL DEFAULT false;

-- Bot reliability. No Telegram credentials or raw authentication payloads.
CREATE TABLE IF NOT EXISTS mini_used(fingerprint text PRIMARY KEY, expires_at timestamptz NOT NULL);
ALTER TABLE staff ADD COLUMN IF NOT EXISTS auth_epoch int NOT NULL DEFAULT 0;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS notification_prefs jsonb NOT NULL DEFAULT '{}';
ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS binding_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE TABLE IF NOT EXISTS tg_receipts(
 job text PRIMARY KEY, completed timestamptz NOT NULL DEFAULT now(), result jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_drafts(
 actor_id bigint PRIMARY KEY REFERENCES staff(telegram_id) ON DELETE CASCADE,
 role text NOT NULL, epoch int NOT NULL, route text NOT NULL, snapshot jsonb NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS tg_outbox(
 id bigserial PRIMARY KEY, chat bigint NOT NULL, category text NOT NULL,
 binding uuid, role text, epoch int, body text NOT NULL, match_id int REFERENCES match_ops(id) ON DELETE CASCADE,
 version int, state text NOT NULL DEFAULT 'pending', attempts int NOT NULL DEFAULT 0,
 due timestamptz NOT NULL DEFAULT now(),created timestamptz NOT NULL DEFAULT now(),
 error_code text, message_id bigint
);
CREATE INDEX IF NOT EXISTS tg_due ON tg_outbox(due,id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS tg_order ON tg_outbox(chat,id) WHERE state IN ('pending','sending');

-- Team history is independent of calendar-year legacy balances.
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS event_info jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS training_attendance(
 played_on date NOT NULL, location varchar(100) NOT NULL, event varchar(100) NOT NULL,
 person_id int REFERENCES people(id) ON DELETE CASCADE,
 PRIMARY KEY(played_on,location,event,person_id)
);
CREATE TABLE IF NOT EXISTS player_profiles(
 person_id int PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
 details jsonb NOT NULL DEFAULT '{}', portrait bytea, mime text, revision int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS season_snapshots(
 person_id int REFERENCES people(id) ON DELETE CASCADE, season int, data jsonb NOT NULL,
 PRIMARY KEY(person_id,season)
);
CREATE INDEX IF NOT EXISTS season_by_year ON season_snapshots(season);
ALTER TABLE event_control ADD COLUMN IF NOT EXISTS turbo_ranking boolean NOT NULL DEFAULT true;

-- Preserve legacy raw events for audit, but exclude retired metrics from all views.
CREATE TABLE IF NOT EXISTS ftb_content (
 id int PRIMARY KEY CHECK(id=1), revision int NOT NULL DEFAULT 1, definitions jsonb,
 draft jsonb, author bigint, page_version int
);
ALTER TABLE metric_events ADD COLUMN IF NOT EXISTS original_empty_round int;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM ftb_content WHERE id=1) THEN
  UPDATE metric_events e SET original_empty_round=e.amount, amount=(
   SELECT count(*) FROM metric_events h JOIN match_roster hr ON hr.id=h.subject_id
   WHERE h.match_id=e.match_id AND h.metric='hits' AND h.amount>0 AND h.undone_by IS NULL
    AND h.id<e.id AND hr.side=r.side
  ) FROM match_roster r,match_ops m WHERE r.id=e.subject_id AND m.id=e.match_id
    AND e.metric='empty_round' AND e.round_no IS NOT NULL AND NOT m.recorded_later;
  UPDATE season_snapshots SET data=data||jsonb_build_object('since',season::text||'-07-01');
  UPDATE turbo_sessions SET metrics='["hits","received","distributed","empty_round"]',
    name=regexp_replace(name,' · (Einfach|Erweitert)$',' · Standard')
    WHERE id IN (SELECT session_id FROM turbo_days);
  UPDATE turbo_days SET profile='standard' WHERE profile<>'standard';
  INSERT INTO ftb_content(id) VALUES(1);
 END IF;
END $$;
UPDATE turbo_sessions SET metrics=metrics-'misses',tiebreakers=tiebreakers-'misses' WHERE metrics ? 'misses' OR tiebreakers ? 'misses';
UPDATE event_control SET metrics=metrics-'misses',tiebreakers=tiebreakers-'misses',turbo_tiebreakers=turbo_tiebreakers-'misses' WHERE metrics ? 'misses' OR tiebreakers ? 'misses' OR turbo_tiebreakers ? 'misses';
ALTER TABLE match_ops ADD COLUMN IF NOT EXISTS beer_ml smallint CHECK(beer_ml IN (330,500));
UPDATE turbo_sessions SET metrics=metrics||'["parade"]'::jsonb
 WHERE (id IN (SELECT session_id FROM turbo_days) OR metrics ? 'distributed') AND NOT (metrics ? 'parade');
ALTER TABLE turbo_sessions ALTER COLUMN metrics SET DEFAULT '["received","distributed","parade","hits","empty_round"]';
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ftb_content' AND column_name='parade_migrated') THEN
 ALTER TABLE ftb_content ADD COLUMN parade_migrated boolean NOT NULL DEFAULT true;
 UPDATE ftb_content SET definitions=definitions||'[{"id":"parade","icon":"🧤","name":"Glanzparade","description":"Eine Glanzparade im Spiel","condition":"parade","threshold":1,"enabled":true}]'::jsonb, revision=revision+1
 WHERE definitions IS NOT NULL AND NOT definitions @> '[{"id":"parade"}]' AND jsonb_array_length(definitions)<32;
 END IF;
END $$;

DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='telegram_groups' AND column_name='live_active') THEN
   ALTER TABLE telegram_groups ADD COLUMN live_active boolean NOT NULL DEFAULT false;
   UPDATE telegram_groups SET live_active=true WHERE updates AND live_message IS NOT NULL;
 END IF;
END $$;
ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS live_thread bigint;
ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS compose_only boolean NOT NULL DEFAULT false;
