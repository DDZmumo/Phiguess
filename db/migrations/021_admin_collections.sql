ALTER TABLE users ADD COLUMN suspended boolean NOT NULL DEFAULT false;
ALTER TABLE match_players ADD COLUMN leaderboard_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE alias_proposals ADD COLUMN submitted_alias text;
CREATE TABLE artwork_settings (
  song_id uuid NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  variant text NOT NULL,
  illustrator text,
  in_pool boolean NOT NULL DEFAULT true,
  PRIMARY KEY(song_id,variant)
);
