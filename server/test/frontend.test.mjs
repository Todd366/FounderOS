import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [html, adapter] = await Promise.all([
  readFile(new URL("../../index.html", import.meta.url), "utf8"),
  readFile(new URL("../../founderos-api.js", import.meta.url), "utf8"),
]);

test("sign-in accepts existing passwords without imposing registration-only length rules", () => {
  assert.ok(adapter.includes('minLength = reg ? 12 : 1'));
  assert.ok(adapter.includes('autocomplete = reg ? "new-password" : "current-password"'));
});

test("sign-in exposes accessible password visibility and keeps server settings out of the main flow", () => {
  assert.ok(adapter.includes("founderosPasswordToggle"));
  assert.ok(adapter.includes("aria-pressed"));
  assert.ok(adapter.includes("founderosApiSettings"));
  assert.ok(adapter.includes("The server address is supplied by the FounderOS deployment. No server address needs to be entered here."));
  assert.ok(!adapter.includes('id="founderosApiBase"'), "Sign-in must not require manual server-address entry.");
});

test("local development sign-in defaults to the documented API address", () => {
  assert.ok(adapter.includes('location.hostname === "localhost"'));
  assert.ok(adapter.includes('"http://localhost:4000"'));
});

test("sign-in connection settings provide a non-authenticated readiness check", () => {
  assert.ok(adapter.includes("founderosTestConnection"));
  assert.ok(adapter.includes("/health/ready"));
  assert.ok(adapter.includes("Connected and ready"));
  assert.ok(adapter.includes('credentials:"omit"'));
});

test("registration explains its password rule without imposing it on sign-in", () => {
  assert.ok(adapter.includes("founderosPasswordHint"));
  assert.ok(adapter.includes("Use at least 12 characters for a new account"));
  assert.ok(adapter.includes("minLength = reg ? 12 : 1"));
});

test("all navigation destinations resolve to an existing workspace page", () => {
  const pages = [...html.matchAll(/data-page="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(pages).size, 17);
  for (const page of new Set(pages)) assert.ok(html.includes('id="' + page + '"'), "missing page: " + page);
});

test("workspace supports visible keyboard focus and reduced-motion preferences", () => {
  assert.ok(html.includes(":focus-visible"));
  assert.ok(html.includes("prefers-reduced-motion:reduce"));
});

test("mobile navigation keeps visible icons and accessible names at narrow widths", () => {
  assert.equal([...html.matchAll(/data-page="[^"]+"[^>]*aria-label=/g)].length, 17);
  assert.ok(html.includes("nav button span:not(.nav-icon)"));
  assert.ok(html.includes("nav button .nav-icon{display:inline-block}"));
  assert.ok(html.includes("flex-wrap:wrap"));
});

test("workspace dialogs expose dialog semantics, focus trapping and Escape dismissal", () => {
  assert.ok(html.includes("aria-modal"));
  assert.ok(html.includes("event.key==='Escape'"));
  assert.ok(html.includes("event.shiftKey&&document.activeElement===first"));
  assert.ok(html.includes("activeModalTrigger"));
  assert.ok(html.includes("if(event.target===modal)closeModals();"));
});

test("invoice list exposes controlled void action only for eligible unpaid invoices", () => {
  assert.ok(adapter.includes("window.voidInvoice"));
  assert.ok(adapter.includes('["Pending","Overdue"].includes(x.status)'));
  assert.ok(adapter.includes('["Paid","Void"].includes(x.status)'));
  assert.ok(html.includes(".status.void"));
});

test("voided invoices are excluded from outstanding receivables", () => {
  assert.ok(adapter.includes('inv.filter(x=>!["Paid","Void"].includes(x.status))'));
});

test("Team and Access renders role controls through safe delegated actions", () => {
  assert.ok(adapter.includes("data-member-role-user"));
  assert.ok(adapter.includes("window.updateTeamMemberRole"));
  assert.ok(adapter.includes("Only the business owner can grant administrator access"));
  assert.ok(adapter.includes("Member role updated and recorded in the audit trail"));
});

test("Team and Access provides controlled member removal actions", () => {
  assert.ok(adapter.includes("data-member-remove-user"));
  assert.ok(adapter.includes("window.removeTeamMember"));
  assert.ok(adapter.includes("Their access to this business will end immediately"));
});

test("client and project edit actions are wired to authenticated update routes", () => {
  assert.ok(html.includes('onclick="editClient('));
  assert.ok(html.includes('onclick="editProject('));
  assert.ok(adapter.includes("window.editClient"));
  assert.ok(adapter.includes("window.editProject"));
  assert.ok(adapter.includes('"/clients"+(x.id?'));
  assert.ok(adapter.includes('"/projects"+(x.id?'));
});

test("client and project modals reset to create labels and hide actions from read-only roles", () => {
  assert.ok(html.includes("clientModalTitle').textContent='Add Client'"));
  assert.ok(html.includes("projectModalTitle').textContent='Create Project'"));
  assert.ok(html.includes("function canManageBusiness(businessId,allowed=['owner','admin','operator'])"));
  assert.ok(html.includes('return !role||allowed.includes(role)'));
});

test("business modal title resets correctly between create and edit", () => {
  assert.ok(html.includes("businessModalTitle').textContent='Register New Business'"));
  assert.ok(html.includes("businessModalTitle').textContent='Edit Business'"));
});

test("task edit controls and update requests preserve task completion workflow", () => {
  assert.ok(html.includes('id="taskModalTitle"'));
  assert.ok(html.includes('onclick="editTask('));
  assert.ok(adapter.includes("window.editTask"));
  assert.ok(adapter.includes('x.id?"/api/tasks/"+encodeURIComponent(x.id)'));
});

 
test("calendar supports owner-only event editing and resets the event modal", () => {
  assert.ok(html.includes('id="eventModalTitle"'));
  assert.ok(html.includes("eventModalTitle').textContent='Schedule Time Block'"));
  assert.ok(adapter.includes("window.editFounderEvent"));
  assert.ok(adapter.includes("ownerUserId===db.currentUserId"));
  assert.ok(adapter.includes('x.id?"/api/events/"+encodeURIComponent(x.id)'));
});

test("browser-local mode opens without login while preserving the API adapter source", () => {
  assert.ok(html.includes("Browser-local workspace:"));
  assert.ok(!html.includes("Authenticated workspace:"));
  assert.ok(!html.includes('<script src="./founderos-api.js"'));
  assert.ok(adapter.includes("function loadWorkspace()"));
});

test("local finance keeps unavailable currency conversion and payment evidence explicit", () => {
  assert.ok(html.includes("FX rate required"));
  assert.ok(html.includes("paymentVerification='user_recorded_unverified'"));
  assert.ok(html.includes("Settlement has not been independently verified"));
  assert.ok(html.includes("Business income is added to recorded revenue"));
});

test("local document archive preserves original versions and supports restore", () => {
  assert.ok(html.includes("doc.status='Archived'"));
  assert.ok(html.includes("function restoreDocument(id)"));
  assert.ok(html.includes("Metadata and all stored versions retained"));
  assert.ok(!html.includes("db.documents=db.documents.filter(d=>d.id!==id)"));
});

test("local document requirement selections are independent from on-file status", () => {
  assert.ok(html.includes("selected=new Set(required)"));
  assert.ok(html.includes("selected.has(label)?'checked':''"));
  assert.ok(html.includes("found?'<span class=\"status\">On file</span>'"));
});

test("local task workspace switching clears and disables stale business assignment", () => {
  assert.ok(html.includes("businessSelect.disabled=personal"));
  assert.ok(html.includes("if(personal)businessSelect.value=''"));
  assert.ok(html.includes("businessId:x.workspace==='business'?x.businessId:''"));
  assert.ok(html.includes("toggleTaskBusiness();"));
});

test("new and edited local documents retain an explicit unverified state", () => {
  assert.ok(html.includes("data.verificationStatus=data.verificationStatus||'Unverified'"));
  assert.ok(html.includes("doc.verificationStatus='Unverified'"));
  assert.ok(html.includes("function verifyDocument(){notify('Document verification requires an authenticated reviewer"));
});

test("CSV exports escape spreadsheet formula prefixes and preserve line breaks", () => {
  assert.ok(html.includes("function csvCell(value)"));
  assert.ok(html.includes("const safe=/^[\\s]*[=+\\-@]/.test(raw)"));
  assert.equal([...html.matchAll(/rows\.map\(r=>r\.map\(csvCell\)\.join\(','\)\)\.join\('\\n'\)/g)].length, 2);
});

test("form controls receive programmatic label associations", () => {
  assert.ok(html.includes("function enhanceFieldLabels()"));
  assert.ok(html.includes("label.htmlFor=control.id"));
  assert.ok(html.includes("enhanceFieldLabels();"));
});

test("modal close and task completion controls expose accessible names", () => {
  assert.equal([...html.matchAll(/<button class="close"[^>]*aria-label="Close dialog"/g)].length, 10);
  assert.ok(html.includes('aria-label="Mark ${escapeHTML(x.title)} complete"'));
});

test("archived documents cannot be edited or receive new versions", () => {
  assert.ok(html.includes("if(doc.status==='Archived')return notify('Restore this document before adding a new version.')"));
  assert.ok(html.includes("if(!doc||doc.status==='Archived')return;"));
});

test("calendar actions remain compatible with local and authenticated adapters", () => {
  assert.ok(html.includes('onclick="editFounderEvent('));
  assert.ok(html.includes('onclick="deleteFounderEvent('));
  assert.ok(html.includes("function editFounderEvent(id){editEvent(id);}"));
  assert.ok(html.includes("function deleteFounderEvent(id){removeItem('events',id);}"));
  assert.ok(adapter.includes("window.editFounderEvent"));
  assert.ok(adapter.includes("window.deleteFounderEvent"));
});

test("local financial transactions can be archived and restored without deletion", () => {
  assert.ok(html.includes("function archiveTransaction(id)"));
  assert.ok(html.includes("function restoreTransaction(id)"));
  assert.ok(html.includes("expenses=db.expenses.filter(x=>x.businessId===businessId&&!x.archivedAt)"));
  assert.ok(html.includes("Transaction archived. Its original record was preserved."));
  assert.ok(html.includes("delete item.archivedAt;delete item.archiveReason;"));
  assert.ok(!html.includes("removeItem('expenses'"));
});

test("invoice numbers include business and client initials with a sequential suffix", () => {
  assert.ok(html.includes("function invoiceInitials(value,max=4)"));
  assert.ok(html.includes("function generateInvoiceNumber(businessId,clientName)"));
  assert.ok(html.includes("readonly aria-describedby=\"invoiceNumberHelp\""));
  assert.ok(adapter.includes("invoice_number"));
});

test("invoice due dates are entered, displayed and validated in both workspaces", () => {
  assert.ok(html.includes('name="dueDate"'));
  assert.ok(html.includes("Due date cannot be before the issue date."));
  assert.ok(adapter.includes("dueOn:x.dueDate||undefined"));
  assert.ok(adapter.includes("dueDate:String(x.due_on||\"\").slice(0,10)"));
});

test("unpaid invoice editing requires a reason and preserves previous values", () => {
  assert.ok(html.includes("function editInvoice(id)"));
  assert.ok(html.includes("existing.editHistory.push"));
  assert.ok(adapter.includes("window.editInvoice=function(id)"));
  assert.ok(adapter.includes('method:"PATCH",body:{reason:reason.trim()'));
});

test("payment-level receipts are available from recorded invoice payments", () => {
  assert.ok(adapter.includes("payments:(x.payments||[])"));
  assert.ok(adapter.includes("window.printReceipt=function(id)"));
  assert.ok(adapter.includes("RCT-"));
  assert.ok(html.includes("function printReceipt(id)"));
});

test("browser-local and authenticated server workspaces can be switched without automatic data merging", () => {
  assert.ok(html.includes("function enableServerWorkspace()"));
  assert.ok(html.includes("script.src=new URL('./founderos-api.js',location.href).href"));
  assert.ok(html.includes("Browser-local records and document files will remain on this device"));
  assert.ok(adapter.includes('id="founderosReturnLocal"'));
  assert.ok(adapter.includes('$("#founderosReturnLocal").addEventListener("click", () => location.reload())'));
});

test("production API endpoint is deployment-configured rather than manually entered at sign-in", () => {
  assert.ok(adapter.includes("window.FOUNDEROS_API_BASE"));
  assert.ok(adapter.includes('meta[name="founderos-api-base"]'));
  assert.ok(adapter.includes('location.origin'));
  assert.ok(!adapter.includes("founderosApiBase"));
});

test("invoice payment receipts can be attached as supporting PDF documents", () => {
  assert.ok(html.includes("function uploadInvoiceReceipt(id)"));
  assert.ok(html.includes("form.elements.type.value='Payment receipt'"));
  assert.ok(html.includes("form.elements.file.accept='.pdf,.png,.jpg,.jpeg,.webp'"));
  assert.ok(html.includes("uploadInvoiceReceipt("));
  assert.ok(adapter.includes("uploadInvoiceReceipt"));
  assert.ok(adapter.includes('"/documents",{method:"POST",body:file,raw:true'));
});


test("client profiles expose separated invoice states and supporting client records", () => {
  assert.ok(html.includes('id="clientProfilePanel"'));
  assert.ok(html.includes('id="clientPendingInvoices"'));
  assert.ok(html.includes('id="clientPaidInvoices"'));
  assert.ok(html.includes('id="clientOverdueInvoices"'));
  assert.ok(html.includes('id="clientPartialInvoices"'));
  assert.ok(html.includes("function openClientProfile(id)"));
  assert.ok(html.includes("function linkClientDocument()"));
  assert.ok(adapter.includes("/profile"));
  assert.ok(adapter.includes("linkServerClientDocument"));
});

test("business catalogue supports products, services, pricing, availability and editable discounts", () => {
  assert.ok(html.includes('id="catalog"'));
  assert.ok(html.includes('id="catalogItemForm"'));
  assert.ok(html.includes("function renderCatalog()"));
  assert.ok(html.includes("function addCatalogDiscount(id)"));
  assert.ok(html.includes("function editCatalogDiscount(itemId,discountId)"));
  assert.ok(adapter.includes("/catalog"));
  assert.ok(adapter.includes("updateServerCatalogDiscount"));
});


test("invoice creation opens reliably and can start from a client profile", () => {
  assert.ok(html.includes("function updateInvoiceNumber()"));
  assert.ok(html.includes("function createInvoiceForClient(clientId)"));
  assert.ok(html.includes('onclick="createInvoiceForClient(document.getElementById(\'clientProfileName\').dataset.clientId)"'));
  assert.ok(html.includes('form.elements.businessId.value=client.businessId'));
  assert.ok(html.includes('form.elements.client.value=client.name'));
  assert.ok(html.includes('form.elements.clientId.value=client.id'));
  assert.ok(html.includes("x.clientId=x.clientId||db.clients.find"));
});


test("billing supports quotations with status tracking and invoice conversion", () => {
  assert.ok(html.includes('id="quotationForm"'));
  assert.ok(html.includes('id="quotationsTable"'));
  assert.ok(html.includes("function showQuotationModal"));
  assert.ok(html.includes("function renderQuotations"));
  assert.ok(html.includes("function convertQuotationToInvoice"));
  assert.ok(html.includes("sourceQuotationId:q.id"));
  assert.ok(html.includes("validUntil<x.date"));
});

test("invoice, quotation and receipt documents share seven selectable layouts", () => {
  for (const template of ["classic","modern","minimal","corporate","bold","elegant","compact"]) {
    assert.ok(html.includes('value="' + template + '"'), "missing document template " + template);
  }
  assert.ok(html.includes("function documentHtml"));
  assert.ok(html.includes("function printQuotation"));
  assert.ok(html.includes("function printInvoice"));
});

test("business document branding supports logo and retained PDF template uploads", () => {
  assert.ok(html.includes('id="businessLogoFile"'));
  assert.ok(html.includes('id="businessPdfTemplateFile"'));
  assert.ok(html.includes("function prepareBusinessLogo"));
  assert.ok(html.includes("function openBusinessPdfTemplate"));
  assert.ok(html.includes("logoDataUrl"));
  assert.ok(html.includes("customTemplateKey"));
});
