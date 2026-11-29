ALTER TABLE users ADD COLUMN suspended_until timestamptz;

ALTER TABLE alias_proposals ADD COLUMN author_ip inet;
CREATE INDEX alias_proposals_author_ip ON alias_proposals(author_ip) WHERE author_ip IS NOT NULL;

CREATE TABLE alias_submission_player_bans (
  player_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz
);

CREATE TABLE alias_submission_ip_bans (
  ip inet PRIMARY KEY CHECK (masklen(ip) = CASE family(ip) WHEN 4 THEN 32 ELSE 128 END),
  expires_at timestamptz
);
