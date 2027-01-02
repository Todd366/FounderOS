ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS client_number varchar(40),
  ADD COLUMN IF NOT EXISTS company_name varchar(180),
  ADD COLUMN IF NOT EXISTS billing_address text,
  ADD COLUMN IF NOT EXISTS physical_address text,
  ADD COLUMN IF NOT EXISTS tax_identifier varchar(100),
  ADD COLUMN IF NOT EXISTS preferred_currency char(3) CHECK (preferred_currency IS NULL OR preferred_currency IN ('BWP','USD')),
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  ADD COLUMN IF NOT EXISTS notes varchar(4000),
  ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','prospect','archived')),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS clients_business_number_unique
  ON clients(business_id,client_number) WHERE client_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS business_catalog_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  item_type varchar(12) NOT NULL CHECK (item_type IN ('product','service')),
  name varchar(180) NOT NULL,
  sku varchar(80),
  description varchar(1000) NOT NULL DEFAULT '',
  currency char(3) NOT NULL CHECK (currency IN ('BWP','USD')),
  unit_price numeric(18,2) NOT NULL CHECK (unit_price >= 0),
  unit_label varchar(40) NOT NULL DEFAULT 'unit',
  is_available boolean NOT NULL DEFAULT true,
  track_stock boolean NOT NULL DEFAULT false,
  stock_quantity numeric(18,3) CHECK (stock_quantity IS NULL OR stock_quantity >= 0),
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','archived')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id),
  CHECK (NOT track_stock OR item_type='product'),
  CHECK (NOT track_stock OR stock_quantity IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS business_catalog_sku_unique
  ON business_catalog_items(business_id,lower(sku)) WHERE sku IS NOT NULL AND status <> 'archived';
CREATE INDEX IF NOT EXISTS business_catalog_items_list_idx
  ON business_catalog_items(business_id,item_type,status,name);

CREATE TABLE IF NOT EXISTS catalog_discounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  catalog_item_id uuid NOT NULL,
  name varchar(180) NOT NULL,
  discount_type varchar(12) NOT NULL CHECK (discount_type IN ('percentage','fixed')),
  discount_value numeric(18,2) NOT NULL CHECK (discount_value > 0),
  currency char(3),
  starts_on date,
  ends_on date,
  code varchar(60),
  is_active boolean NOT NULL DEFAULT true,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id,catalog_item_id) REFERENCES business_catalog_items(business_id,id) ON DELETE RESTRICT,
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  CHECK ((discount_type='percentage' AND discount_value <= 100 AND currency IS NULL) OR (discount_type='fixed' AND currency IN ('BWP','USD')))
);
CREATE INDEX IF NOT EXISTS catalog_discounts_item_idx
  ON catalog_discounts(business_id,catalog_item_id,is_active);

CREATE TABLE IF NOT EXISTS client_documents (
  business_id uuid NOT NULL,
  client_id uuid NOT NULL,
  document_id uuid NOT NULL,
  linked_by uuid NOT NULL REFERENCES users(id),
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id,client_id,document_id),
  FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id,document_id) REFERENCES business_documents(business_id,id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS client_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  client_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  activity_type varchar(40) NOT NULL,
  summary varchar(500) NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS client_activity_timeline_idx
  ON client_activity(business_id,client_id,occurred_at DESC);

ALTER TABLE client_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_discounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY client_documents_business_scope ON client_documents
  USING (EXISTS (SELECT 1 FROM business_memberships m WHERE m.business_id=client_documents.business_id AND m.user_id=auth.uid() AND m.revoked_at IS NULL));
CREATE POLICY client_activity_business_scope ON client_activity
  USING (EXISTS (SELECT 1 FROM business_memberships m WHERE m.business_id=client_activity.business_id AND m.user_id=auth.uid() AND m.revoked_at IS NULL));
CREATE POLICY business_catalog_items_business_scope ON business_catalog_items
  USING (EXISTS (SELECT 1 FROM business_memberships m WHERE m.business_id=business_catalog_items.business_id AND m.user_id=auth.uid() AND m.revoked_at IS NULL));
CREATE POLICY catalog_discounts_business_scope ON catalog_discounts
  USING (EXISTS (SELECT 1 FROM business_memberships m WHERE m.business_id=catalog_discounts.business_id AND m.user_id=auth.uid() AND m.revoked_at IS NULL));
