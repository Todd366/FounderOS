ALTER TABLE businesses
  DROP CONSTRAINT IF EXISTS businesses_status_check;
ALTER TABLE businesses
  ADD CONSTRAINT businesses_status_check CHECK (status IN ('active','planning','paused','closed'));

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS business_type varchar(100) NOT NULL DEFAULT 'Other',
  ADD COLUMN IF NOT EXISTS legal_structure varchar(80) NOT NULL DEFAULT 'Other',
  ADD COLUMN IF NOT EXISTS email varchar(254),
  ADD COLUMN IF NOT EXISTS phone varchar(50),
  ADD COLUMN IF NOT EXISTS vat_registered boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS vat_rate numeric(7,4) NOT NULL DEFAULT 14 CHECK (vat_rate BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS income_tax_rate numeric(7,4) NOT NULL DEFAULT 10 CHECK (income_tax_rate BETWEEN 0 AND 100);

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS contact_label varchar(254),
  ADD COLUMN IF NOT EXISTS relationship varchar(240);

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS client_label varchar(180);

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS client_name varchar(180),
  ADD COLUMN IF NOT EXISTS description varchar(500),
  ADD COLUMN IF NOT EXISTS vat_applicable boolean NOT NULL DEFAULT false;

ALTER TABLE financial_transactions
  ADD COLUMN IF NOT EXISTS category varchar(80),
  ADD COLUMN IF NOT EXISTS vat_included boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS founder_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id uuid REFERENCES businesses(id) ON DELETE CASCADE,
  workspace varchar(12) NOT NULL CHECK (workspace IN ('business','personal')),
  title varchar(240) NOT NULL,
  category varchar(80) NOT NULL DEFAULT 'Business',
  priority varchar(12) NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Normal','High','Urgent')),
  due_date date,
  is_done boolean NOT NULL DEFAULT false,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((workspace='personal' AND business_id IS NULL) OR (workspace='business' AND business_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS founder_tasks_owner_idx ON founder_tasks(owner_user_id,workspace,due_date);

CREATE TABLE IF NOT EXISTS founder_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id uuid REFERENCES businesses(id) ON DELETE CASCADE,
  title varchar(240) NOT NULL,
  category varchar(80) NOT NULL DEFAULT 'Personal',
  day_name varchar(12) NOT NULL CHECK (day_name IN ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday')),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS founder_events_owner_idx ON founder_events(owner_user_id,day_name,starts_at);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_payments_one_evidence_use
  ON invoice_payments(evidence_transaction_id)
  WHERE evidence_transaction_id IS NOT NULL;
