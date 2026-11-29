-- Deleted proposals still count toward the author's daily submission quota, so deleting spam never refunds it.
CREATE TABLE alias_deleted_submissions (
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL
);
CREATE INDEX alias_deleted_submissions_author_created ON alias_deleted_submissions(author_id, created_at);
