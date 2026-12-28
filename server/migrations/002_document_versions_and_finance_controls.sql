ALTER TABLE business_documents ADD CONSTRAINT business_documents_business_id_id_unique UNIQUE (business_id,id);
ALTER TABLE invoices ADD CONSTRAINT invoices_business_id_id_unique UNIQUE (business_id,id);
ALTER TABLE financial_transactions ADD CONSTRAINT financial_transactions_business_id_id_unique UNIQUE (business_id,id);

CREATE TABLE IF NOT EXISTS business_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number > 0),
  storage_key text NOT NULL,
  sha256 char(64) NOT NULL,
  mime_type varchar(150) NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id,version_number),
  UNIQUE (business_id,document_id,id),
  FOREIGN KEY (business_id,document_id) REFERENCES business_documents(business_id,id) ON DELETE CASCADE
);

ALTER TABLE business_documents
  ADD COLUMN IF NOT EXISTS current_version_id uuid;

ALTER TABLE business_documents
  ADD CONSTRAINT business_documents_current_version_fk
  FOREIGN KEY (business_id,id,current_version_id)
  REFERENCES business_document_versions(business_id,document_id,id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS invoice_line_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description varchar(500) NOT NULL,
  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price numeric(18,2) NOT NULL CHECK (unit_price >= 0),
  tax_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 100),
  line_total numeric(18,2) NOT NULL CHECK (line_total >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL CHECK (currency IN ('BWP','USD')),
  paid_on date NOT NULL,
  payment_reference varchar(255),
  evidence_transaction_id uuid,
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id,invoice_id) REFERENCES invoices(business_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id,evidence_transaction_id) REFERENCES financial_transactions(business_id,id)
);
CREATE INDEX IF NOT EXISTS invoice_payments_business_invoice_idx ON invoice_payments(business_id,invoice_id,paid_on);

CREATE OR REPLACE FUNCTION founderos_reject_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$;

DROP TRIGGER IF EXISTS audit_events_immutable ON audit_events;
CREATE TRIGGER audit_events_immutable
BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION founderos_reject_audit_mutation();
