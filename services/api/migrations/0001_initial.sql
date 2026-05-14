-- Musclemon initial Postgres schema.
-- Mirrors services/api/app/{pet,sessions,snooze,gameplay}.py.

CREATE TABLE IF NOT EXISTS pets (
  pet_id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL UNIQUE,
  name VARCHAR(64) NOT NULL,
  species VARCHAR(64) NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pets_user_id ON pets (user_id);

CREATE TABLE IF NOT EXISTS notification_events (
  event_id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  notification_id VARCHAR(64) NOT NULL,
  action VARCHAR(16) NOT NULL,
  trigger VARCHAR(32),
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notification_events_user_id ON notification_events (user_id);
CREATE INDEX IF NOT EXISTS ix_notification_events_notification_id ON notification_events (notification_id);

CREATE TABLE IF NOT EXISTS prompt_suppressions (
  user_id VARCHAR PRIMARY KEY,
  snoozed_until TIMESTAMPTZ,
  disabled_for_session_id VARCHAR,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS coding_sessions (
  session_id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  source VARCHAR(32) NOT NULL,
  client_version VARCHAR(64) NOT NULL,
  platform VARCHAR(16) NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  last_activity_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(16) NOT NULL,
  turn_count INTEGER NOT NULL,
  cumulative_active_ms BIGINT NOT NULL,
  trigger_no_action_idle_ms BIGINT NOT NULL,
  trigger_cumulative_session_ms BIGINT NOT NULL,
  trigger_turn_count_threshold INTEGER,
  trigger_manual_slash_command_enabled BOOLEAN NOT NULL,
  workspace_label VARCHAR(128)
);
CREATE INDEX IF NOT EXISTS ix_coding_sessions_user_id ON coding_sessions (user_id);

CREATE TABLE IF NOT EXISTS turn_records (
  turn_id VARCHAR(36) PRIMARY KEY,
  session_id VARCHAR(36) NOT NULL REFERENCES coding_sessions(session_id),
  turn_index INTEGER NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  duration_ms BIGINT,
  tool_call_count INTEGER NOT NULL,
  model VARCHAR(128)
);
CREATE INDEX IF NOT EXISTS ix_turn_records_session_id ON turn_records (session_id);

CREATE TABLE IF NOT EXISTS auth_identities (
  user_id VARCHAR(128) PRIMARY KEY,
  provider VARCHAR(32) NOT NULL,
  provider_subject VARCHAR(256) NOT NULL,
  email VARCHAR(320),
  created_at TIMESTAMPTZ NOT NULL,
  last_login_at TIMESTAMPTZ NOT NULL,
  UNIQUE (provider, provider_subject)
);

CREATE TABLE IF NOT EXISTS pet_stats (
  user_id VARCHAR(128) PRIMARY KEY,
  atk INTEGER NOT NULL DEFAULT 0,
  defense INTEGER NOT NULL DEFAULT 0,
  hp INTEGER NOT NULL DEFAULT 0,
  spd INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS verified_workouts (
  workout_id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  exercise VARCHAR(16) NOT NULL,
  reps INTEGER NOT NULL,
  verification VARCHAR(16) NOT NULL,
  xp_awarded INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_verified_workouts_user_id ON verified_workouts (user_id);

CREATE TABLE IF NOT EXISTS friend_invites (
  invite_id VARCHAR(64) PRIMARY KEY,
  sender_user_id VARCHAR(128) NOT NULL,
  recipient_user_id VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_friend_invites_sender_user_id ON friend_invites (sender_user_id);
CREATE INDEX IF NOT EXISTS ix_friend_invites_recipient_user_id ON friend_invites (recipient_user_id);

CREATE TABLE IF NOT EXISTS friendships (
  friendship_id VARCHAR(64) PRIMARY KEY,
  user_a_id VARCHAR(128) NOT NULL,
  user_b_id VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (user_a_id, user_b_id)
);
CREATE INDEX IF NOT EXISTS ix_friendships_user_a_id ON friendships (user_a_id);
CREATE INDEX IF NOT EXISTS ix_friendships_user_b_id ON friendships (user_b_id);

CREATE TABLE IF NOT EXISTS matches (
  match_id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  opponent_user_id VARCHAR(128) NOT NULL,
  battle_id VARCHAR(64),
  status VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  matched_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_matches_user_id ON matches (user_id);
CREATE INDEX IF NOT EXISTS ix_matches_opponent_user_id ON matches (opponent_user_id);
CREATE INDEX IF NOT EXISTS ix_matches_battle_id ON matches (battle_id);

CREATE TABLE IF NOT EXISTS battles (
  battle_id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  opponent_user_id VARCHAR(128) NOT NULL,
  winner_user_id VARCHAR(128) NOT NULL,
  seed VARCHAR(64) NOT NULL,
  user_score INTEGER NOT NULL,
  opponent_score INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_battles_user_id ON battles (user_id);
CREATE INDEX IF NOT EXISTS ix_battles_opponent_user_id ON battles (opponent_user_id);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  delivery_id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  battle_id VARCHAR(64) NOT NULL,
  channel VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notification_deliveries_user_id ON notification_deliveries (user_id);
CREATE INDEX IF NOT EXISTS ix_notification_deliveries_battle_id ON notification_deliveries (battle_id);

CREATE TABLE IF NOT EXISTS push_devices (
  device_id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  platform VARCHAR(16) NOT NULL,
  provider VARCHAR(16) NOT NULL,
  token VARCHAR(512) NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (provider, token)
);
CREATE INDEX IF NOT EXISTS ix_push_devices_user_id ON push_devices (user_id);
