-- Contested proposals pass when the approval share, rounded half-up to a whole percent, is at least 67%.
-- round(100*yes/total) >= 67  <=>  100*yes/total >= 66.5  <=>  200*yes >= 133*total
CREATE OR REPLACE VIEW alias_proposal_results AS
SELECT p.*, t.yes, t.no,
  CASE WHEN moderation.proposal_id IS NOT NULL THEN 'expired'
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
