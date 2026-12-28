import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../migrations/001_initial.sql", import.meta.url), "utf8");

test("business data is partitioned by business identifier", () => {
  for (const table of ["business_documents", "clients", "projects", "invoices", "financial_transactions", "email_connections", "imported_email_messages", "extracted_transaction_candidates"]) {
    const match = sql.match(new RegExp("CREATE TABLE IF NOT EXISTS " + table + " \\(([\\s\\S]*?)\\n\\);"));
    assert.ok(match, table + " table exists");
    assert.match(match[1], /business_id uuid NOT NULL REFERENCES businesses\\(id\\)/, table + " has a business owner");
  }
});

test("client references cannot cross business boundaries", () => {
  assert.match(sql, /FOREIGN KEY \\(business_id,client_id\\) REFERENCES clients\\(business_id,id\\)/);
});

test("mailbox message ingestion is idempotent per connection", () => {
  assert.match(sql, /UNIQUE \\(connection_id,provider_message_id\\)/);
});

test("financial amounts and review states are constrained", () => {
  assert.match(sql, /amount numeric\\(18,2\\) NOT NULL CHECK \\(amount > 0\\)/);
  assert.match(sql, /needs_review/);
  assert.match(sql, /verified/);
  assert.match(sql, /rejected/);
});

test("audit events preserve actor, entity, metadata and event time", () => {
  assert.match(sql, /actor_user_id uuid REFERENCES users\\(id\\)/);
  assert.match(sql, /event_type varchar\\(120\\) NOT NULL/);
  assert.match(sql, /metadata jsonb NOT NULL/);
  assert.match(sql, /occurred_at timestamptz NOT NULL DEFAULT now\\(\\)/);
});
