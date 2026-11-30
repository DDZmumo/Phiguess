CREATE TABLE guest_login_retirement (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  deadline timestamptz NOT NULL DEFAULT statement_timestamp() + interval '72 hours'
);
INSERT INTO guest_login_retirement DEFAULT VALUES;

-- Existing signed-in browsers get the full grace period. Expired tokens stay expired.
UPDATE sessions AS s SET expires_at = r.deadline
FROM users AS u, guest_login_retirement AS r
WHERE s.user_id = u.id AND u.password_hash IS NULL AND u.deleted_at IS NULL
  AND s.expires_at > r.deadline - interval '72 hours'
  AND s.expires_at < r.deadline;
