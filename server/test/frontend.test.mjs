import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
const adapter = await readFile(new URL("../../founderos-api.js", import.meta.url), "utf8");

test("main FounderOS entry point loads the authenticated API adapter", () => {
  assert.match(html, /id="founderosAppShell" hidden/);
  assert.match(html, /src="\.\/founderos-api\.js"/);
  assert.match(html, /id="founderosAppShell"/);
});

test("all operational forms are intercepted for server persistence", () => {
  for (const id of ["businessForm","clientForm","projectForm","invoiceForm","expenseForm","taskForm","eventForm"]) {
    assert.ok(html.includes('id="' + id + '"'), id + " exists in the main interface");
    assert.ok(adapter.includes('"' + id + '"'), id + " is connected to the API adapter");
  }
  assert.match(adapter, /stopImmediatePropagation/);
});

test("authentication tokens are session-scoped and never written to local storage", () => {
  assert.match(adapter, /sessionStorage\.setItem\(TOKEN_KEY/);
  assert.match(adapter, /sessionStorage\.removeItem\(TOKEN_KEY/);
  assert.doesNotMatch(adapter, /localStorage\.setItem\(TOKEN_KEY/);
  assert.match(adapter, /credentials:\s*"omit"/);
});

test("financial totals include only verified operating expenses and avoid double-counting invoice evidence", () => {
  assert.match(adapter, /x\.verificationStatus==="verified"/);
  assert.match(adapter, /evidenceTransactionIds/);
  assert.match(adapter, /invoiceReceipts\+otherIncome/);
});

test("invoice settlement requires a verified income record", () => {
  assert.match(adapter, /No same-business verified income record can be allocated/);
  assert.match(adapter, /evidenceTransactionId:evidence\.id/);
  assert.match(adapter, /Record payment/);
});

test("document workflows use private API upload, version, download and verification routes", () => {
  assert.match(adapter, /X-Document-Metadata/);
  assert.match(adapter, /raw:true/);
  assert.match(adapter, /documents\/[\s\S]*?versions/);
  assert.match(adapter, /downloadDocumentFile/);
  assert.match(adapter, /document-requirements/);
  assert.match(adapter, /verification/);
  assert.match(html, /accept="\.pdf,\.png,\.jpg,\.jpeg,\.webp,\.txt,\.csv"/);
});

test("cross-currency reporting has no implicit fallback exchange rate", () => {
  assert.match(adapter, /if\(!Number\.isFinite\(rate\)\|\|rate<=0\)return null/);
  assert.match(adapter, /exchangeRate:num\(prefs\.exchangeRate,0\)/);
  assert.doesNotMatch(html, /exchangeRate:13\.5/);
});

test("Team workspace exposes invitation creation, secure delivery, revocation and acceptance", () => {
  assert.match(html, /data-page="team"/);
  assert.match(html, /id="team"/);
  assert.match(html, /Create invitation/);
  assert.match(html, /deliver it manually/);
  assert.match(adapter, /createTeamInvitation/);
  assert.match(adapter, /revokeTeamInvitation/);
  assert.match(adapter, /acceptTeamInvitation/);
});

test("authentication binds once and sign-out revokes server sessions", () => {
  const submitBindings = adapter.match(/\$\("#founderosAuthForm"\)\.addEventListener\("submit"/g) || [];
  assert.equal(submitBindings.length, 1, "the authentication form must not submit twice");
  assert.match(adapter, /\/api\/auth\/logout/);
});

test("invoice UI shows tax-inclusive totals and supports same-business partial evidence allocation", () => {
  assert.match(adapter, /const total=x\.totalAmount\?\?x\.amount/);
  assert.match(adapter, /x\.businessId===inv\.businessId/);
  assert.match(adapter, /x\.paymentCents<=remainingCents/);
  assert.match(adapter, /Partial payment recorded/);
  assert.match(html, /Total \(incl\. tax\)/);
  assert.match(html, /x\.taxAmount\?\?/);
});

test("financial review and payment controls respect business roles", () => {
  assert.match(adapter, /\["owner","admin","finance"\]\.includes\(db\.businesses\.find/);
  assert.match(adapter, /Your business role cannot review financial evidence/);
  assert.match(adapter, /Your business role cannot record invoice payments/);
});

test("Audit Trail workspace shows recent immutable server events to authorized roles", () => {
  assert.match(html, /data-page="audit"/);
  assert.match(html, /id="auditEventRows"/);
  assert.match(adapter, /audit-events\?limit=100/);
  assert.match(adapter, /window\.renderAuditTrail/);
  assert.match(adapter, /filter\(b=>\["owner","admin"\]\.includes\(b\.role\)\)/);
});

test("the Audit Trail refresh control invokes the exposed workspace refresh function", () => {
  assert.match(html, /onclick="window\.loadWorkspace\(\)"/);
  assert.match(adapter, /window\.loadWorkspace=loadWorkspace/);
});

test("financial and tax planning screens distinguish management estimates from statutory reporting", () => {
  assert.match(html, /not statutory financial statements, audited accounts or tax filings/);
  assert.match(html, /not official tax-authority assessments or tax-return calculations/);
});


test("sign-in accepts existing passwords without imposing registration-only length rules", () => {
  assert.match(adapter, /minLength = reg \? 12 : 1/);
  assert.match(adapter, /autocomplete = reg \? "new-password" : "current-password"/);
});

test("sign-in exposes accessible password visibility and keeps server settings out of the main flow", () => {
  assert.match(adapter, /founderosPasswordToggle/);
  assert.match(adapter, /aria-pressed/);
  assert.match(adapter, /founderosApiSettings/);
  assert.match(adapter, /This address is saved on this device; your password is never saved here/);
});


test("local development sign-in defaults to the documented local API without guessing hosted endpoints", () => {
  assert.match(adapter, /location\.hostname === "localhost" \|\| location\.hostname === "127\.0\.0\.1"\) \? "http:\/\/localhost:4000" : ""/);
});


test("main workspace supports visible keyboard focus and reduced-motion preferences", () => {
  assert.match(html, /:focus-visible/);
  assert.match(html, /prefers-reduced-motion:reduce/);
});

test("all navigation destinations resolve to an existing workspace page", () => {
  const pages = [...html.matchAll(/data-page="([^"]+)"/g)].map(match => match[1]);
  for (const page of new Set(pages)) assert.match(html, new RegExp(`id="${page}"`));
});


test("mobile navigation keeps visible icons and accessible names at narrow widths", () => {
  for (const page of ["dashboard","businesses","team","audit","clients","projects","invoices","expenses","finance","tax","personal","tasks","calendar","documents","reports","settings"]) {
    assert.match(html, new RegExp(`data-page="${page}"[^>]*aria-label=`));
  }
  assert.match(html, /nav button span:not\(\.nav-icon\)/);
  assert.match(html, /nav button \.nav-icon\{display:inline-block\}/);
  assert.match(html, /flex-wrap:wrap/);
});


test("sign-in connection settings provide a non-authenticated readiness check", () => {
  assert.match(adapter, /founderosTestConnection/);
  assert.match(adapter, /\/health\/ready/);
  assert.match(adapter, /Connected and ready/);
  assert.match(adapter, /credentials:"omit"/);
});

test("registration explains its password rule without imposing it on sign-in", () => {
  assert.match(adapter, /founderosPasswordHint/);
  assert.match(adapter, /Use at least 12 characters for a new account/);
  assert.match(adapter, /minLength = reg \? 12 : 1/);
});


test("account security form performs authenticated password changes and signs out after success", () => {
  assert.match(html, /id="passwordChangeForm"/);
  assert.match(adapter, /\/api\/auth\/password/);
  assert.match(adapter, /newPassword !== confirmation/);
  assert.match(adapter, /Password changed\. Sign in again with your new password/);
  assert.match(adapter, /signOut\("Your password was changed/);
});

 
test("workspace dialogs expose dialog semantics, keyboard focus trapping and Escape dismissal", () => {
  assert.match(html, /aria-modal/);
  assert.match(html, /event\.key==='Escape'/);
  assert.match(html, /event\.shiftKey&&document\.activeElement===first/);
  assert.match(html, /activeModalTrigger/);
  assert.match(html, /event\.target===modal\)closeModals\(\);/);
});

 
test("multi-business workspace synchronization uses bounded parallel batches", () => {
  assert.match(adapter, /for \(let offset=0; offset<businesses\.length; offset\+=3\)/);
  assert.match(adapter, /businesses\.slice\(offset,offset\+3\)\.map\(async b =>/);
});

 
test("invoice list exposes controlled void action only for eligible unpaid invoices", () => {
  assert.match(adapter, /voidInvoice/);
  assert.match(adapter, /\["Pending","Overdue"\]\.includes\(x\.status\)/);
  assert.match(adapter, /\["Paid","Void"\]\.includes\(x\.status\)/);
  assert.match(html, /\.status\.void/);
});

 
test("voided invoices are excluded from outstanding receivables", () => {
  assert.match(adapter, /inv\.filter\(x=>!\["Paid","Void"\]\.includes\(x\.status\)\)/);
});

 
test("Team and Access renders role controls through safe delegated actions", () => {
  assert.match(adapter, /data-member-role-user/);
  assert.match(adapter, /window\.updateTeamMemberRole/);
  assert.match(adapter, /Only the business owner can grant administrator access/);
  assert.match(adapter, /Member role updated and recorded in the audit trail/);
});

 
test("client and project edit actions are wired to authenticated update routes", () => {
  assert.match(html, /editClient\('\$\{x\.id\}'\)/);
  assert.match(html, /editProject\('\$\{x\.id\}'\)/);
  assert.match(adapter, /window\.editClient/);
  assert.match(adapter, /window\.editProject/);
  assert.match(adapter, /\/clients\"\+\(x\.id\?/);
  assert.match(adapter, /\/projects\"\+\(x\.id\?/);
});

 
test("client and project modals reset to create labels and hide edit/delete actions from read-only roles", () => {
  assert.match(html, /clientModalTitle.*Add Client/);
  assert.match(html, /projectModalTitle.*Create Project/);
  assert.match(html, /canManage=\["owner","admin","operator"\]/);
  assert.match(html, /editClient/);
  assert.match(html, /editProject/);
});

 
test("business modal title resets correctly between create and edit", () => {
  assert.match(html, /businessModalTitle.*Register New Business/);
  assert.match(html, /document\.getElementById\('businessModalTitle'\)\.textContent='Edit Business'/);
});
