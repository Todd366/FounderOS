ALTER TABLE financial_transactions
  ADD COLUMN reviewed_by uuid REFERENCES users(id),
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN review_note varchar(500),
  ADD CONSTRAINT financial_transactions_review_metadata_check
    CHECK (
      (review_status = 'needs_review' AND reviewed_by IS NULL AND reviewed_at IS NULL)
      OR
      (review_status IN ('verified','rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    );

CREATE INDEX IF NOT EXISTS financial_transactions_review_queue_idx
  ON financial_transactions(business_id,review_status,occurred_on DESC);
