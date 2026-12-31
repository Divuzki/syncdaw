CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL,
  color text NOT NULL,
  plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free','creator','studio')),
  stripe_customer_id text UNIQUE,
  stripe_subscription_id text,
  google_sub text UNIQUE,
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email ON users (lower(email));

CREATE TABLE email_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  ip text,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX email_codes_email ON email_codes (email, created_at DESC);
CREATE INDEX email_codes_ip ON email_codes (ip, created_at DESC);

CREATE TABLE logins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX logins_user ON logins (user_id);

CREATE TABLE passkeys (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL,
  transports text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Short-lived, single-use values: WebAuthn challenges, OAuth state, desktop sign-in codes.
CREATE TABLE auth_flows (
  id text PRIMARY KEY,
  kind text NOT NULL,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  data jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  daw_id text NOT NULL,
  host text NOT NULL CHECK (host IN ('cloud','own')),
  license_mode text NOT NULL DEFAULT 'own' CHECK (license_mode IN ('included','own')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX sessions_owner ON sessions (owner_id) WHERE deleted_at IS NULL;

CREATE TABLE session_members (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','editor','viewer')),
  -- Their own colour if it was free when they joined, otherwise one nobody else here has.
  color text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, user_id)
);
CREATE INDEX session_members_user ON session_members (user_id);

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('editor','viewer')),
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  uses int NOT NULL DEFAULT 0
);
CREATE INDEX invites_session ON invites (session_id);

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  path text NOT NULL,
  current_version_id uuid,
  locked_by uuid REFERENCES users ON DELETE SET NULL,
  locked_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Windows and macOS treat "Song.flp" and "song.flp" as the same file.
CREATE UNIQUE INDEX files_path ON files (session_id, lower(path));

CREATE TABLE file_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES files ON DELETE CASCADE,
  number int NOT NULL,
  size bigint NOT NULL,
  sha256 text NOT NULL,
  blob_key text NOT NULL,
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  note text,
  UNIQUE (file_id, number)
);
CREATE INDEX file_versions_blob ON file_versions (blob_key);
ALTER TABLE files ADD FOREIGN KEY (current_version_id) REFERENCES file_versions ON DELETE SET NULL;

CREATE TABLE uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  path text NOT NULL,
  size bigint NOT NULL,
  sha256 text NOT NULL,
  blob_key text NOT NULL,
  base_version int NOT NULL,
  note text,
  expires_at timestamptz NOT NULL
);

CREATE TABLE snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  number int NOT NULL,
  name text NOT NULL,
  note text,
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, number)
);
CREATE TABLE snapshot_files (
  snapshot_id uuid NOT NULL REFERENCES snapshots ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES files ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES file_versions ON DELETE CASCADE,
  PRIMARY KEY (snapshot_id, file_id)
);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_session ON messages (session_id, created_at DESC);

CREATE TABLE activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE SET NULL,
  type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_session ON activity (session_id, created_at DESC);

-- One machine per artist per DAW, so a license is activated once and stays activated.
CREATE TABLE studios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES users ON DELETE SET NULL,
  daw_id text NOT NULL,
  state text NOT NULL DEFAULT 'off' CHECK (state IN ('off','starting','ready','stopping','failed')),
  detail text,
  session_id uuid REFERENCES sessions ON DELETE SET NULL,
  provisioned boolean NOT NULL DEFAULT false,
  token_hash text,
  agent_seen_at timestamptz,
  active_at timestamptz,
  started_at timestamptz,
  metered_at timestamptz,
  state_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX studios_owner_daw ON studios (owner_id, daw_id) WHERE deleted_at IS NULL;
CREATE INDEX studios_state ON studios (state) WHERE deleted_at IS NULL;

CREATE TABLE studio_usage (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  period text NOT NULL,
  seconds bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, period)
);

CREATE TABLE licenses (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  daw_id text NOT NULL,
  secret bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, daw_id)
);

-- Blobs to remove from storage. Written in the same transaction as the delete that orphans them.
CREATE TABLE blob_deletions (
  blob_key text PRIMARY KEY,
  after timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  target text,
  data jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);

-- Used by the Socket.IO adapter to pass large messages between replicas.
CREATE TABLE socket_io_attachments (
  id bigserial UNIQUE,
  created_at timestamptz DEFAULT now(),
  payload bytea
);
