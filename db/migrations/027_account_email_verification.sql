ALTER TABLE users ADD COLUMN email text UNIQUE;
ALTER TABLE users ADD CONSTRAINT users_verified_email_account CHECK (
  email IS NULL OR (login_name IS NOT NULL AND email = lower(email))
);

-- Set the deadline when the live mail sender has been verified and the new UI is ready.
CREATE TABLE account_email_requirement (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  deadline timestamptz
);
INSERT INTO account_email_requirement DEFAULT VALUES;

CREATE TABLE email_verification_codes (
  email text PRIMARY KEY,
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('register','bind','password-reset')),
  generation uuid NOT NULL,
  digest bytea,
  sent_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  window_started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  sends integer NOT NULL DEFAULT 1,
  attempts integer NOT NULL DEFAULT 0,
  CHECK ((purpose = 'bind') = (owner_id IS NOT NULL)),
  CHECK (digest IS NULL OR octet_length(digest) = 32)
);
CREATE INDEX email_verification_sent_at ON email_verification_codes(sent_at);
CREATE INDEX email_verification_owner ON email_verification_codes(owner_id) WHERE owner_id IS NOT NULL;
