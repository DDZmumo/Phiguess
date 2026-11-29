INSERT INTO alias_votes(proposal_id,voter_id,choice)
SELECT id,author_id,1 FROM alias_proposal_results WHERE status='open'
ON CONFLICT (proposal_id,voter_id) DO NOTHING;
