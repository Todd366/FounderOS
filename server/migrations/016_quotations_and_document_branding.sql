ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS logo_data_url text,
  ADD COLUMN IF NOT EXISTS invoice_template_id varchar(24) NOT NULL DEFAULT 'classic',
  ADD COLUMN IF NOT EXISTS quotation_template_id varchar(24) NOT NULL DEFAULT 'classic',
  ADD CONSTRAINT businesses_invoice_template_id_check CHECK (invoice_template_id IN ('classic','modern','minimal','corporate','bold','elegant','compact')),
  ADD CONSTRAINT businesses_quotation_template_id_check CHECK (quotation_template_id IN ('classic','modern','minimal','corporate','bold','elegant','compact'));

CREATE TABLE IF NOT EXISTS business_quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_number varchar(80) NOT NULL,
  client_id uuid,
  client_name varchar(180) NOT NULL,
  currency char(3) NOT NULL CHECK (currency IN ('BWP','USD')),
  subtotal numeric(18,2) NOT NULL CHECK (subtotal > 0),
  tax_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  status varchar(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','declined','expired','converted')),
  issued_on date NOT NULL,
  valid_until date NOT NULL,
  description varchar(2000) NOT NULL DEFAULT '',
  template_id varchar(24) NOT NULL DEFAULT 'classic' CHECK (template_id IN ('classic','modern','minimal','corporate','bold','elegant','compact')),
  converted_invoice_id uuid,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id) ON DELETE RESTRICT,
  UNIQUE (business_id,quote_number),
  CHECK (valid_until >= issued_on)
);
CREATE INDEX IF NOT EXISTS business_quotations_list_idx
  ON business_quotations(business_id,issued_on DESC,created_at DESC);
