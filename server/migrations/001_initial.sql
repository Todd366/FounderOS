CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(254) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  password_hash text NOT NULL,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(180) NOT NULL,
  legal_name varchar(180),
  registration_number varchar(100),
  currency char(3) NOT NULL DEFAULT 'BWP' CHECK (currency IN ('BWP','USD')),
  country_code char(2) NOT NULL DEFAULT 'BW',
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','closed')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS business_memberships (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role varchar(20) NOT NULL CHECK (role IN ('owner','admin','finance','operator','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id,user_id)
);
CREATE INDEX IF NOT EXISTS business_memberships_user_idx ON business_memberships(user_id,business_id);

CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id),
  event_type varchar(120) NOT NULL,
  entity_type varchar(80) NOT NULL,
  entity_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_business_time_idx ON audit_events(business_id,occurred_at DESC);

CREATE TABLE IF NOT EXISTS business_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name varchar(240) NOT NULL,
  category varchar(80) NOT NULL,
  document_type varchar(120) NOT NULL,
  storage_key text NOT NULL,
  sha256 char(64) NOT NULL,
  mime_type varchar(150) NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  issue_date date,
  expiry_date date,
  issuing_authority varchar(180),
  verification_status varchar(20) NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified','rejected')),
  verified_by uuid REFERENCES users(id),
  verified_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expiry_date IS NULL OR issue_date IS NULL OR expiry_date >= issue_date)
);
CREATE INDEX IF NOT EXISTS business_documents_expiry_idx ON business_documents(business_id,expiry_date);

CREATE TABLE IF NOT EXISTS clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name varchar(180) NOT NULL,
  email varchar(254),
  phone varchar(50),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id)
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid,
  name varchar(180) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','active','on_hold','completed','cancelled')),
  due_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id)
);

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid,
  invoice_number varchar(80) NOT NULL,
  currency char(3) NOT NULL CHECK (currency IN ('BWP','USD')),
  subtotal numeric(18,2) NOT NULL CHECK (subtotal >= 0),
  tax_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  status varchar(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','partially_paid','paid','void','overdue')),
  issued_on date,
  due_on date,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,invoice_number),
  FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id)
);

CREATE TABLE IF NOT EXISTS financial_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  transaction_type varchar(24) NOT NULL CHECK (transaction_type IN ('income','expense','owner_drawing','refund','transfer')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL CHECK (currency IN ('BWP','USD')),
  occurred_on date NOT NULL,
  description varchar(500) NOT NULL,
  source varchar(30) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','email','invoice','import')),
  source_reference varchar(255),
  review_status varchar(20) NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('needs_review','verified','rejected')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS financial_transactions_business_date_idx ON financial_transactions(business_id,occurred_on DESC);

CREATE TABLE IF NOT EXISTS email_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  provider varchar(12) NOT NULL CHECK (provider IN ('gmail','outlook')),
  mailbox_address varchar(254) NOT NULL,
  encrypted_refresh_token bytea NOT NULL,
  encryption_key_version varchar(40) NOT NULL,
  granted_scopes text[] NOT NULL DEFAULT '{}',
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','reauthorization_required','disabled')),
  last_sync_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,provider,mailbox_address)
);

CREATE TABLE IF NOT EXISTS imported_email_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES email_connections(id) ON DELETE CASCADE,
  provider_message_id varchar(255) NOT NULL,
  provider_thread_id varchar(255),
  received_at timestamptz,
  subject varchar(998),
  sender varchar(254),
  provider_url text,
  processing_status varchar(20) NOT NULL DEFAULT 'pending' CHECK (processing_status IN ('pending','processed','needs_review','ignored','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id,provider_message_id)
);

CREATE TABLE IF NOT EXISTS extracted_transaction_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email_message_id uuid NOT NULL REFERENCES imported_email_messages(id) ON DELETE CASCADE,
  amount numeric(18,2),
  currency char(3),
  transaction_reference varchar(255),
  counterparty varchar(254),
  confidence numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),
  decision varchar(20) NOT NULL DEFAULT 'needs_review' CHECK (decision IN ('needs_review','accepted','rejected')),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_connections_business_idx ON email_connections(business_id);
CREATE INDEX IF NOT EXISTS imported_email_business_idx ON imported_email_messages(business_id,received_at DESC);
CREATE INDEX IF NOT EXISTS transaction_candidates_business_idx ON extracted_transaction_candidates(business_id,decision,created_at DESC);
