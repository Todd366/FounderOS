ALTER TABLE business_documents
  ADD COLUMN IF NOT EXISTS status varchar(12) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','draft','archived')),
  ADD COLUMN IF NOT EXISTS original_file_name varchar(255),
  ADD COLUMN IF NOT EXISTS source varchar(24) NOT NULL DEFAULT 'uploaded_file'
    CHECK (source IN ('uploaded_file','email_evidence','generated_report','other')),
  ADD COLUMN IF NOT EXISTS source_provider varchar(12)
    CHECK (source_provider IS NULL OR source_provider IN ('gmail','outlook','other')),
  ADD COLUMN IF NOT EXISTS extraction_status varchar(24)
    CHECK (extraction_status IS NULL OR extraction_status IN ('pending_review','extracted','verified','rejected','failed')),
  ADD COLUMN IF NOT EXISTS source_message_id varchar(255),
  ADD COLUMN IF NOT EXISTS source_email_link text,
  ADD COLUMN IF NOT EXISTS notes varchar(2000);

ALTER TABLE business_document_versions
  ADD COLUMN IF NOT EXISTS file_name varchar(255);

CREATE TABLE IF NOT EXISTS business_document_requirements (
  business_id uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  requirements jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(requirements)='array')
);
