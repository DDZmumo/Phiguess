CREATE TABLE alias_moderation (
  proposal_id uuid PRIMARY KEY REFERENCES alias_proposals(id) ON DELETE CASCADE,
  action text NOT NULL CHECK(action IN ('close','revoke')),
  acted_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE OR REPLACE VIEW alias_proposal_results AS
SELECT p.*, t.yes, t.no,
  CASE WHEN moderation.proposal_id IS NOT NULL THEN 'expired'
       WHEN t.no=0 AND t.yes>=10 THEN 'accepted'
       WHEN p.expires_at>statement_timestamp() THEN 'open'
       WHEN t.no>0 AND 100::bigint*t.yes>67::bigint*(t.yes+t.no) THEN 'accepted'
       ELSE 'expired' END AS status,
  moderation.action AS moderation
FROM alias_proposals p LEFT JOIN alias_moderation moderation ON moderation.proposal_id=p.id
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE choice=1)::int AS yes,
         count(*) FILTER (WHERE choice=-1)::int AS no
  FROM alias_votes WHERE proposal_id=p.id
) t;
