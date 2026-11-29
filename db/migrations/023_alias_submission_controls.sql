CREATE INDEX alias_proposals_author_created ON alias_proposals(author_id, created_at);

ALTER TABLE alias_moderation DROP CONSTRAINT alias_moderation_action_check;
ALTER TABLE alias_moderation ADD CHECK(action IN ('approve', 'close', 'revoke'));
ALTER TABLE alias_moderation ADD COLUMN moderator_id uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE OR REPLACE VIEW alias_proposal_results AS
SELECT p.id, p.song_id, p.author_id, p.alias, p.normalized, p.spellings, p.created_at, p.expires_at, t.yes, t.no,
  CASE WHEN moderation.action='approve' THEN 'accepted'
       WHEN moderation.proposal_id IS NOT NULL THEN 'expired'
       WHEN t.no=0 AND t.yes>=10 THEN 'accepted'
       WHEN p.expires_at>statement_timestamp() THEN 'open'
       WHEN t.no>0 AND 200::bigint*t.yes>=133::bigint*(t.yes+t.no) THEN 'accepted'
       ELSE 'expired' END AS status,
  moderation.action AS moderation
FROM alias_proposals p LEFT JOIN alias_moderation moderation ON moderation.proposal_id=p.id
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE choice=1)::int AS yes,
         count(*) FILTER (WHERE choice=-1)::int AS no
  FROM alias_votes WHERE proposal_id=p.id
) t;
