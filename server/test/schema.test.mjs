import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../migrations/001_initial.sql", import.meta.url), "utf8");
const controls = await readFile(new URL("../migrations/002_document_versions_and_finance_controls.sql", import.meta.url), "utf8");
const review = await readFile(new URL("../migrations/003_transaction_review_workflow.sql", import.meta.url), "utf8");
const invitations = await readFile(new URL("../migrations/004_business_invitations.sql", import.meta.url), "utf8");
const invitationUniqueness = await readFile(new URL("../migrations/005_unique_open_invitations.sql", import.meta.url), "utf8");
const auditPermissions = await readFile(new URL("../migrations/006_restrict_audit_mutations.sql", import.meta.url), "utf8");
const workspace = await readFile(new URL("../migrations/007_workspace_persistence.sql", import.meta.url), "utf8");
const documentStorage = await readFile(new URL("../migrations/008_document_storage_and_requirements.sql", import.meta.url), "utf8");
const malwareScan = await readFile(new URL("../migrations/009_document_malware_scan.sql", import.meta.url), "utf8");
const runtimeDeleteControls = await readFile(new URL("../migrations/010_restrict_financial_and_document_deletes.sql", import.meta.url), "utf8");
const sessionVersion = await readFile(new URL("../migrations/011_session_revocation.sql", import.meta.url), "utf8");
const sessionPrivileges = await readFile(new URL("../migrations/012_restrict_user_updates_to_session_version.sql", import.meta.url), "utf8");
const passwordPrivileges = await readFile(new URL("../migrations/013_allow_password_change.sql", import.meta.url), "utf8");
const membershipDeletePrivileges = await readFile(new URL("../migrations/014_allow_membership_removal.sql", import.meta.url), "utf8");
const clientCatalog = await readFile(new URL("../migrations/015_client_profiles_and_business_catalog.sql", import.meta.url), "utf8");

test("business-owned tables carry a business identifier", () => {
  for (const table of ["business_documents", "clients", "projects", "invoices", "financial_transactions", "email_connections", "imported_email_messages", "extracted_transaction_candidates"]) {
    const start = sql.indexOf("CREATE TABLE IF NOT EXISTS " + table + " (");
    assert.notEqual(start, -1, table + " table exists");
    const end = sql.indexOf("\n);", start);
    assert.notEqual(end, -1, table + " table definition closes");
    assert.ok(sql.slice(start, end).includes("business_id uuid NOT NULL REFERENCES businesses(id)"), table + " is business-scoped");
  }
});

test("client references cannot cross business boundaries", () => {
  assert.ok(sql.includes("FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id)"));
});

test("mailbox message ingestion is idempotent per connection", () => {
  assert.ok(sql.includes("UNIQUE (connection_id,provider_message_id)"));
});

test("financial amounts and review states are constrained", () => {
  assert.ok(sql.includes("amount numeric(18,2) NOT NULL CHECK (amount > 0)"));
  for (const state of ["needs_review", "verified", "rejected"]) assert.ok(sql.includes(state));
});

test("audit events preserve actor, entity, metadata and event time", () => {
  for (const field of ["actor_user_id uuid REFERENCES users(id)", "event_type varchar(120) NOT NULL", "metadata jsonb NOT NULL", "occurred_at timestamptz NOT NULL DEFAULT now()"]) {
    assert.ok(sql.includes(field), field + " exists");
  }
});

test("document versions and payment evidence remain within their business", () => {
  assert.ok(controls.includes("FOREIGN KEY (business_id,document_id) REFERENCES business_documents(business_id,id)"));
  assert.ok(controls.includes("FOREIGN KEY (business_id,invoice_id) REFERENCES invoices(business_id,id)"));
  assert.ok(controls.includes("FOREIGN KEY (business_id,evidence_transaction_id) REFERENCES financial_transactions(business_id,id)"));
  assert.ok(controls.includes("UNIQUE (document_id,version_number)"));
});

test("audit history rejects update and delete operations", () => {
  assert.ok(controls.includes("BEFORE UPDATE OR DELETE ON audit_events"));
  assert.ok(controls.includes("audit_events is append-only"));
});

test("invoices support line items and separately recorded payments", () => {
  assert.ok(controls.includes("CREATE TABLE IF NOT EXISTS invoice_line_items"));
  assert.ok(controls.includes("CREATE TABLE IF NOT EXISTS invoice_payments"));
});

test("financial review records require a decision actor and timestamp", () => {
  assert.ok(review.includes("reviewed_by uuid REFERENCES users(id)"));
  assert.ok(review.includes("reviewed_at timestamptz"));
  assert.ok(review.includes("financial_transactions_review_queue_idx"));
});

test("business invitations store only hashed bearer tokens and expire", () => {
  assert.ok(invitations.includes("token_hash char(64) NOT NULL UNIQUE"));
  assert.ok(invitations.includes("expires_at timestamptz NOT NULL"));
  assert.ok(invitations.includes("accepted_at timestamptz"));
  assert.ok(invitations.includes("revoked_at timestamptz"));
});

test("only one open invitation per business and email can exist", () => {
  assert.ok(invitationUniqueness.includes("business_invitations_one_open_per_email"));
  assert.ok(invitationUniqueness.includes("CREATE UNIQUE INDEX"));
  assert.ok(invitationUniqueness.includes("expires_at<=now()"));
});

test("runtime database role cannot mutate or delete audit events", () => {
  assert.ok(auditPermissions.includes("REVOKE UPDATE, DELETE ON TABLE audit_events FROM founderos_app"));
});

test("founder workspace tasks and calendar events persist with owner and business scope", () => {
  assert.ok(workspace.includes("CREATE TABLE IF NOT EXISTS founder_tasks"));
  assert.ok(workspace.includes("owner_user_id uuid NOT NULL REFERENCES users(id)"));
  assert.ok(workspace.includes("CHECK ((workspace='personal' AND business_id IS NULL) OR (workspace='business' AND business_id IS NOT NULL))"));
  assert.ok(workspace.includes("CREATE TABLE IF NOT EXISTS founder_events"));
  assert.ok(workspace.includes("CHECK (ends_at > starts_at)"));
  assert.ok(workspace.includes("CREATE TABLE IF NOT EXISTS user_preferences"));
});

test("invoice settlement evidence cannot be reused", () => {
  assert.ok(workspace.includes("invoice_payments_one_evidence_use"));
  assert.ok(workspace.includes("ON invoice_payments(evidence_transaction_id)"));
});

test("document metadata and requirements have persistent governance fields", () => {
  assert.ok(documentStorage.includes("original_file_name"));
  assert.ok(documentStorage.includes("source_message_id"));
  assert.ok(documentStorage.includes("business_document_requirements"));
  assert.ok(documentStorage.includes("CHECK (jsonb_typeof(requirements)='array')"));
});

test("each document version records malware scan status", () => {
  assert.ok(malwareScan.includes("scan_status"));
  assert.ok(malwareScan.includes("scanned_at"));
  assert.ok(malwareScan.includes("business_document_versions"));
  assert.ok(malwareScan.includes("'clean'"));
});

test("runtime database role cannot delete financial or document evidence", () => {
  assert.ok(runtimeDeleteControls.includes("REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM founderos_app"));
  assert.ok(runtimeDeleteControls.includes("REVOKE UPDATE, DELETE ON TABLE invoice_payments"));
  assert.ok(runtimeDeleteControls.includes("REVOKE UPDATE, DELETE ON TABLE business_document_versions"));
  assert.ok(runtimeDeleteControls.includes("GRANT DELETE ON TABLE clients, projects, founder_tasks, founder_events"));
});

test("session revocation uses a monotonic per-account session version", () => {
  assert.ok(sessionVersion.includes("session_version integer NOT NULL DEFAULT 0"));
  assert.ok(sessionVersion.includes("CHECK (session_version >= 0)"));
  assert.ok(sessionPrivileges.includes("REVOKE UPDATE ON TABLE users FROM founderos_app"));
  assert.ok(sessionPrivileges.includes("GRANT UPDATE (session_version) ON TABLE users TO founderos_app"));
  assert.ok(passwordPrivileges.includes("GRANT UPDATE (password_hash, session_version) ON TABLE users TO founderos_app"));
});


test("password changes are limited to password hash and session revocation columns", () => {
  assert.ok(passwordPrivileges.includes("REVOKE UPDATE ON TABLE users FROM founderos_app"));
  assert.ok(passwordPrivileges.includes("GRANT UPDATE (password_hash, session_version) ON TABLE users TO founderos_app"));
});


test("runtime role can delete only business memberships through the controlled removal workflow", () => {
  assert.ok(membershipDeletePrivileges.includes("ADD COLUMN IF NOT EXISTS revoked_at timestamptz"));
  assert.ok(!membershipDeletePrivileges.includes("GRANT DELETE"));
});


test("client profiles retain billing identity, terms and relationship notes", () => {
  for (const field of ["client_number", "company_name", "billing_address", "physical_address", "tax_identifier", "preferred_currency", "payment_terms_days", "notes", "status"]) {
    assert.ok(clientCatalog.includes(field), field + " is persisted on the client profile");
  }
  assert.ok(clientCatalog.includes("clients_business_number_unique"));
  assert.ok(clientCatalog.includes("CREATE TABLE IF NOT EXISTS client_activity"));
});

test("business catalogue supports products, services, prices, availability and stock", () => {
  assert.ok(clientCatalog.includes("CREATE TABLE IF NOT EXISTS business_catalog_items"));
  for (const field of ["item_type", "unit_price", "currency", "is_available", "track_stock", "stock_quantity"]) {
    assert.ok(clientCatalog.includes(field), field + " is supported");
  }
  assert.ok(clientCatalog.includes("business_catalog_sku_unique"));
});

test("catalogue discounts are bounded, date constrained and business scoped", () => {
  assert.ok(clientCatalog.includes("CREATE TABLE IF NOT EXISTS catalog_discounts"));
  assert.ok(clientCatalog.includes("discount_type IN ('percentage','fixed')"));
  assert.ok(clientCatalog.includes("discount_value <= 100"));
  assert.ok(clientCatalog.includes("ends_on >= starts_on"));
  assert.ok(clientCatalog.includes("FOREIGN KEY (business_id,catalog_item_id) REFERENCES business_catalog_items(business_id,id)"));
});

test("client documents remain attached to the same business and client", () => {
  assert.ok(clientCatalog.includes("CREATE TABLE IF NOT EXISTS client_documents"));
  assert.ok(clientCatalog.includes("FOREIGN KEY (business_id,client_id) REFERENCES clients(business_id,id)"));
  assert.ok(clientCatalog.includes("FOREIGN KEY (business_id,document_id) REFERENCES business_documents(business_id,id)"));
});
