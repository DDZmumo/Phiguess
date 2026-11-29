CREATE TABLE alias_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id uuid NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  alias text NOT NULL CHECK (length(alias) BETWEEN 1 AND 40),
  normalized text NOT NULL,
  spellings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '168 hours',
  UNIQUE(song_id, normalized)
);
CREATE TABLE alias_votes (
  proposal_id uuid NOT NULL REFERENCES alias_proposals(id) ON DELETE CASCADE,
  voter_id uuid NOT NULL REFERENCES users(id),
  choice smallint NOT NULL CHECK(choice IN (-1, 1)),
  PRIMARY KEY(proposal_id, voter_id)
);
CREATE VIEW alias_proposal_results AS
SELECT p.*, t.yes, t.no,
  CASE WHEN t.no=0 AND t.yes>=10 THEN 'accepted'
       WHEN p.expires_at>statement_timestamp() THEN 'open'
       WHEN t.no>0 AND 100::bigint*t.yes>67::bigint*(t.yes+t.no) THEN 'accepted'
       ELSE 'expired' END AS status
FROM alias_proposals p CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE choice=1)::int AS yes,
         count(*) FILTER (WHERE choice=-1)::int AS no
  FROM alias_votes WHERE proposal_id=p.id
) t;
CREATE VIEW song_alias_catalog AS
SELECT s.id,s.aliases || COALESCE(c.names,'[]'::jsonb) AS aliases,
       COALESCE(c.names,'[]'::jsonb) AS community_aliases
FROM songs s LEFT JOIN (
  SELECT song_id,jsonb_agg(name ORDER BY created_at,id,ord) AS names
  FROM alias_proposal_results p CROSS JOIN LATERAL jsonb_array_elements_text(p.spellings)
    WITH ORDINALITY AS spelling(name,ord)
  WHERE p.status='accepted' GROUP BY song_id
) c ON c.song_id=s.id;
