ALTER TABLE users ADD COLUMN deleted_at timestamptz;
ALTER TABLE match_players ADD COLUMN leaderboard_deleted boolean NOT NULL DEFAULT false;
