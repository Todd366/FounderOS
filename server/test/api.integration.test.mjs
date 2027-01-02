import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";

const port = 4101;
const base = `http://127.0.0.1:${port}`;
let server;

before(async () => {
  server = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, NODE_ENV: "test", PORT: String(port), MIGRATION_DATABASE_URL: "" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (server.exitCode !== null) throw new Error("FounderOS API exited before startup");
    try {
      const response = await fetch(base + "/health/live");
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(ready, "API server becomes ready");
});

after(() => {
  if (server && server.exitCode === null) server.kill("SIGTERM");
});

async function request(path, method = "GET", token, body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

async function uploadDocument(path, token, bytes, metadata) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/octet-stream", "x-document-metadata": JSON.stringify(metadata) },
    body: bytes,
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

test("tenant-scoped business operations, transaction review and invoice settlement", async () => {
  const suffix = randomUUID();
  const first = await request("/api/auth/register", "POST", undefined, {
    email: `owner-${suffix}@example.test`,
    password: "correct-horse-battery-staple-2026",
    displayName: "Test Owner",
  });
  assert.equal(first.status, 201);
  const ownerToken = first.body.token;

  const otherEmail = `other-${suffix}@example.test`;
  const second = await request("/api/auth/register", "POST", undefined, {
    email: otherEmail,
    password: "correct-horse-battery-staple-2026",
    displayName: "Other Owner",
  });
  assert.equal(second.status, 201);
  const otherToken = second.body.token;

  const business = await request("/api/businesses", "POST", ownerToken, {
    name: "Integration Test Business " + suffix,
    currency: "BWP",
    countryCode: "BW",
    businessType: "Software & Technology",
    legalStructure: "Private Limited Company",
    email: "owner-business@example.test",
    phone: "+26770000000",
    vatRegistered: true,
    vatRate: 14,
    incomeTaxRate: 10,
  });
  assert.equal(business.status, 201);
  const businessId = business.body.business.id;
  assert.equal(business.body.business.business_type, "Software & Technology");
  assert.equal(business.body.business.vat_registered, true);
  const businessUpdate = await request(`/api/businesses/${businessId}`, "PATCH", ownerToken, {
    name: "Updated Integration Business",
    legalName: "Updated Integration Business",
    registrationNumber: "BW-TEST-001",
    currency: "BWP",
    countryCode: "BW",
    status: "active",
    businessType: "Software & Technology",
    legalStructure: "Private Limited Company",
    email: "owner-business@example.test",
    phone: "+26771111111",
    vatRegistered: true,
    vatRate: 14,
    incomeTaxRate: 10,
  });
  assert.equal(businessUpdate.status, 200);
  assert.equal(businessUpdate.body.business.phone, "+26771111111");
  const requirements = await request(`/api/businesses/${businessId}/document-requirements`, "PUT", ownerToken, {
    requirements: ["Certificate of incorporation", "Tax registration certificate"],
  });
  assert.equal(requirements.status, 200);
  const savedRequirements = await request(`/api/businesses/${businessId}/document-requirements`, "GET", ownerToken);
  assert.equal(savedRequirements.body.requirements.length, 2);

  const pdf = Buffer.from("%PDF-1.4\\nFounderOS integration document\\n%%EOF", "utf8");
  const uploadMetadata = {
    name: "Integration Certificate",
    category: "Corporate & Legal",
    documentType: "Certificate",
    status: "active",
    source: "uploaded_file",
    fileName: "certificate.pdf",
    mimeType: "application/pdf",
  };
  const deniedDocumentUpload = await uploadDocument(`/api/businesses/${businessId}/documents`, otherToken, pdf, uploadMetadata);
  assert.equal(deniedDocumentUpload.status, 404, "viewer cannot upload business documents");
  const documentUpload = await uploadDocument(`/api/businesses/${businessId}/documents`, ownerToken, pdf, uploadMetadata);
  assert.equal(documentUpload.status, 201);
  const documentId = documentUpload.body.document.id;
  const documents = await request(`/api/businesses/${businessId}/documents`, "GET", ownerToken);
  assert.equal(documents.status, 200);
  assert.equal(documents.body.documents[0].verification_status, "unverified");
  assert.equal(documents.body.documents[0].current_version, 1);
  const documentDownload = await fetch(base + `/api/businesses/${businessId}/documents/${documentId}/download`, {
    headers: { authorization: "Bearer " + ownerToken },
  });
  assert.equal(documentDownload.status, 200);
  assert.equal(Buffer.from(await documentDownload.arrayBuffer()).toString("utf8"), pdf.toString("utf8"));
  const documentVerified = await request(`/api/businesses/${businessId}/documents/${documentId}/verification`, "PATCH", ownerToken, {
    decision: "verified",
    note: "Checked against the signed original certificate.",
  });
  assert.equal(documentVerified.status, 200);
  const nextPdf = Buffer.from("%PDF-1.4\\nUpdated certificate version\\n%%EOF", "utf8");
  const newVersion = await uploadDocument(`/api/businesses/${businessId}/documents/${documentId}/versions`, ownerToken, nextPdf, {fileName:"certificate-v2.pdf",mimeType:"application/pdf"});
  assert.equal(newVersion.status, 201);
  const versionList = await request(`/api/businesses/${businessId}/documents/${documentId}/versions`, "GET", ownerToken);
  assert.equal(versionList.body.versions.length, 2);
  const afterVersion = await request(`/api/businesses/${businessId}/documents`, "GET", ownerToken);
  assert.equal(afterVersion.body.documents[0].verification_status, "unverified", "a new version resets verification");
  const archiveDocument = await request(`/api/businesses/${businessId}/documents/${documentId}`, "DELETE", ownerToken);
  assert.equal(archiveDocument.status, 204);
  const archivedDownload = await fetch(base + `/api/businesses/${businessId}/documents/${documentId}/download`, {
    headers: { authorization: "Bearer " + ownerToken },
  });
  assert.equal(archivedDownload.status, 200, "archiving preserves evidence retrieval");

  const otherBusiness = await request("/api/businesses", "POST", otherToken, {
    name: "Isolated Business " + suffix,
    currency: "BWP",
    countryCode: "BW",
  });
  assert.equal(otherBusiness.status, 201);
  const otherBusinessId = otherBusiness.body.business.id;
  const foreignClient = await request(`/api/businesses/${otherBusinessId}/clients`, "POST", otherToken, {
    name: "Foreign Tenant Client",
  });
  assert.equal(foreignClient.status, 201);

  const denied = await request(`/api/businesses/${businessId}/clients`, "GET", otherToken);
  assert.equal(denied.status, 404, "another account cannot read this business");

  const invitation = await request(`/api/businesses/${businessId}/invitations`, "POST", ownerToken, {
    email: otherEmail,
    role: "viewer",
  });
  assert.equal(invitation.status, 201);
  assert.equal(typeof invitation.body.inviteToken, "string");
  const pendingInvitations = await request(`/api/businesses/${businessId}/invitations`, "GET", ownerToken);
  assert.equal(pendingInvitations.status, 200);
  assert.equal(pendingInvitations.body.invitations.length, 1);
  const duplicateInvitation = await request(`/api/businesses/${businessId}/invitations`, "POST", ownerToken, {
    email: otherEmail,
    role: "viewer",
  });
  assert.equal(duplicateInvitation.status, 409);
  const accepted = await request("/api/invitations/accept", "POST", otherToken, {
    token: invitation.body.inviteToken,
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.membership.role, "viewer");
  const invitedMembers = await request(`/api/businesses/${businessId}/members`, "GET", ownerToken);
  assert.equal(invitedMembers.status, 200);
  assert.ok(invitedMembers.body.members.some(member => member.email === otherEmail));
  const differentAccount = await request("/api/auth/register", "POST", undefined, {
    email: "different-account@example.test",
    displayName: "Different Account",
    password: "different-account-password-123",
  });
  assert.equal(differentAccount.status, 201);
  const mismatchedInvitation = await request(`/api/businesses/${businessId}/invitations`, "POST", ownerToken, {
    email: "different-account@example.test",
    role: "viewer",
  });
  assert.equal(mismatchedInvitation.status, 201);
  const mismatchAccept = await request("/api/invitations/accept", "POST", otherToken, { token: mismatchedInvitation.body.inviteToken });
  assert.equal(mismatchAccept.status, 403, "invitation email must match the signed-in account");
  const revokeInvitation = await request(`/api/businesses/${businessId}/invitations/${mismatchedInvitation.body.invitation.id}`, "DELETE", ownerToken);
  assert.equal(revokeInvitation.status, 204);
  const revokedAccept = await request("/api/invitations/accept", "POST", differentAccount.body.token, { token: mismatchedInvitation.body.inviteToken });
  assert.equal(revokedAccept.status, 400, "revoked invitation tokens cannot be reused");
  const invitedRead = await request(`/api/businesses/${businessId}/clients`, "GET", otherToken);
  assert.equal(invitedRead.status, 200, "accepted viewer can read their business");
  const viewerWrite = await request(`/api/businesses/${businessId}/clients`, "POST", otherToken, {
    name: "Viewer Must Not Create",
  });
  assert.equal(viewerWrite.status, 404, "viewer cannot create business records");
  const changedRole = await request("/api/businesses/" + businessId + "/members/" + second.body.user.id, "PATCH", ownerToken, { role: "finance" });
  assert.equal(changedRole.status, 200, "owner can change an invited member role");
  const updatedRoster = await request("/api/businesses/" + businessId + "/members", "GET", ownerToken);
  assert.equal(updatedRoster.body.members.find(x => x.user_id === second.body.user.id).role, "finance");
  const protectedOwnerRole = await request("/api/businesses/" + businessId + "/members/" + first.body.user.id, "PATCH", ownerToken, { role: "viewer" });
  assert.equal(protectedOwnerRole.status, 409, "business owner role cannot be changed");
  const roleAudit = await request("/api/businesses/" + businessId + "/audit-events", "GET", ownerToken);
  assert.ok(roleAudit.body.events.some(x => x.event_type === "membership.role_changed" && x.entity_id === second.body.user.id));
  assert.equal((await request("/api/businesses/" + businessId + "/members/" + second.body.user.id, "PATCH", ownerToken, { role: "operator" })).status, 200);
  const memberEvent = await request("/api/events", "POST", otherToken, { businessId, title: "Member planning block", category: "Operations", day: "Wednesday", start: "09:00", end: "10:00" });
  assert.equal(memberEvent.status, 201);

  assert.equal((await request("/api/businesses/" + businessId + "/members/" + second.body.user.id, "PATCH", ownerToken, { role: "viewer" })).status, 200, "owner can restore viewer access after role testing");

  const foreignProject = await request(`/api/businesses/${businessId}/projects`, "POST", ownerToken, {
    name: "Must not cross tenants",
    clientId: foreignClient.body.client.id,
  });
  assert.equal(foreignProject.status, 404, "a project cannot attach another business's client");
  const foreignInvoice = await request(`/api/businesses/${businessId}/invoices`, "POST", ownerToken, {
    invoiceNumber: "FOREIGN-" + suffix.slice(0, 8),
    clientId: foreignClient.body.client.id,
    currency: "BWP",
    subtotal: "10.00",
    issuedOn: "2026-12-27",
  });
  assert.equal(foreignInvoice.status, 404, "an invoice cannot attach another business's client");

  const client = await request(`/api/businesses/${businessId}/clients`, "POST", ownerToken, {
    name: "Example Client",
    email: "client@example.test",
  });
  assert.equal(client.status, 201);
  const clientId = client.body.client.id;
  const clientUpdate = await request(`/api/businesses/${businessId}/clients/${clientId}`, "PATCH", ownerToken, { name: "Updated Example Client", email: "updated-client@example.test", contactLabel: "updated-client@example.test", relationship: "Strategic account" });
  assert.equal(clientUpdate.status, 200);
  assert.equal(clientUpdate.body.client.name, "Updated Example Client");

  const project = await request(`/api/businesses/${businessId}/projects`, "POST", ownerToken, {
    name: "Integration Project",
    clientId,
    status: "active",
    dueDate: "2027-01-31",
  });
  assert.equal(project.status, 201);
  const projectUpdate = await request(`/api/businesses/${businessId}/projects/${project.body.project.id}`, "PATCH", ownerToken, { name: "Updated Integration Project", status: "completed", dueDate: "2027-02-28", clientLabel: "Updated Example Client" });
  assert.equal(projectUpdate.status, 200);
  assert.equal(projectUpdate.body.project.status, "completed");
  const deleteProject = await request(`/api/businesses/${businessId}/projects/${project.body.project.id}`, "DELETE", ownerToken);
  assert.equal(deleteProject.status, 204, "runtime role retains delete permission for operational projects");

  const businessTask = await request("/api/tasks", "POST", ownerToken, {
    workspace: "business",
    businessId,
    title: "Prepare quarterly close",
    category: "Finance",
    priority: "High",
    dueDate: "2027-01-31",
  });
  assert.equal(businessTask.status, 201);
  const taskDetailsUpdate = await request(`/api/tasks/${businessTask.body.task.id}`, "PATCH", ownerToken, { title: "Updated business task", category: "Delivery", priority: "Urgent", dueDate: "2027-01-15" });
  assert.equal(taskDetailsUpdate.status, 200);
  assert.equal(taskDetailsUpdate.body.task.title, "Updated business task");
  assert.equal(taskDetailsUpdate.body.task.priority, "Urgent");
  const taskDone = await request(`/api/tasks/${businessTask.body.task.id}`, "PATCH", ownerToken, { isDone: true });
  assert.equal(taskDone.status, 200);
  assert.equal(taskDone.body.task.is_done, true);
  const viewerTaskWrite = await request(`/api/tasks/${businessTask.body.task.id}`, "PATCH", otherToken, { isDone: false });
  assert.equal(viewerTaskWrite.status, 404, "viewer cannot mutate shared business tasks");
  const tasks = await request("/api/tasks", "GET", ownerToken);
  assert.ok(tasks.body.tasks.some(task => task.id === businessTask.body.task.id));
  const deleteTask = await request(`/api/tasks/${businessTask.body.task.id}`, "DELETE", ownerToken);
  assert.equal(deleteTask.status, 204, "runtime role retains delete permission for operational tasks");

  const personalTask = await request("/api/tasks", "POST", ownerToken, {
    workspace: "personal",
    title: "Review personal priorities",
    category: "Personal",
  });
  assert.equal(personalTask.status, 201);
  const events = await request("/api/events", "POST", ownerToken, {
    title: "Weekly planning",
    category: "Personal",
    day: "Monday",
    start: "09:00",
    end: "10:00",
  });
  assert.equal(events.status, 201);
  const eventUpdate = await request("/api/events/" + events.body.event.id, "PATCH", ownerToken, { title: "Updated planning block", category: "Operations", day: "Tuesday", start: "10:00", end: "11:30" });
  assert.equal(eventUpdate.status, 200);
  assert.equal(eventUpdate.body.event.title, "Updated planning block");
  assert.equal(eventUpdate.body.event.day_name, "Tuesday");
  assert.equal(events.body.event.title, "Weekly planning");
  const savedEvent = await request("/api/events", "GET", ownerToken);
  assert.ok(savedEvent.body.events.some(event => event.id === events.body.event.id));
  const deleteEvent = await request(`/api/events/${events.body.event.id}`, "DELETE", ownerToken);
  assert.equal(deleteEvent.status, 204, "event creator can remove a calendar event");
  const invalidEvent = await request("/api/events", "POST", ownerToken, {
    title: "Invalid time block", day: "Monday", start: "10:00", end: "09:00",
  });
  assert.equal(invalidEvent.status, 400, "calendar event end must follow its start");

  const preferences = await request("/api/preferences", "PUT", ownerToken, {
    founderName: "Test Owner",
    defaultCurrency: "BWP",
    exchangeRate: 13.5,
  });
  assert.equal(preferences.status, 200);
  assert.equal(preferences.body.preferences.founderName, "Test Owner");
  const readPreferences = await request("/api/preferences", "GET", ownerToken);
  assert.equal(readPreferences.body.preferences.defaultCurrency, "BWP");
  const clearExchangeRate = await request("/api/preferences", "PUT", ownerToken, {
    defaultCurrency: "BWP",
    exchangeRate: null,
  });
  assert.equal(clearExchangeRate.status, 200);
  assert.equal(clearExchangeRate.body.preferences.exchangeRate, null);

  const invoice = await request(`/api/businesses/${businessId}/invoices`, "POST", ownerToken, {
    invoiceNumber: "INV-" + suffix.slice(0, 8),
    clientId,
    currency: "BWP",
    subtotal: "100.00",
    taxAmount: "14.00",
    issuedOn: "2026-12-27",
    dueOn: "2027-01-27",
  });
  assert.equal(invoice.status, 201);
  const invoiceId = invoice.body.invoice.id;
  assert.match(invoice.body.invoice.invoice_number, /^[A-Z0-9]+-\d{4}-[A-Z0-9]+$/, "new invoice numbers include business initials, client initials and a sequence");
  const invoiceEdit = await request(`/api/businesses/${businessId}/invoices/${invoiceId}`, "PATCH", ownerToken, {
    description: "Corrected service description",
    reason: "Correcting the service description before payment.",
  });
  assert.equal(invoiceEdit.status, 200);
  assert.equal(invoiceEdit.body.invoice.description, "Corrected service description");
  const invoiceIdentityEdit = await request(`/api/businesses/${businessId}/invoices/${invoiceId}`, "PATCH", ownerToken, { invoiceNumber: "MANUAL-OVERRIDE", reason: "Attempting to change issued invoice identity." });
  assert.equal(invoiceIdentityEdit.status, 400, "issued invoice number and client identity remain immutable");
  const viewerInvoiceEdit = await request(`/api/businesses/${businessId}/invoices/${invoiceId}`, "PATCH", otherToken, {
    description: "Unauthorized edit", reason: "Testing viewer write restrictions.",
  });
  assert.equal(viewerInvoiceEdit.status, 404, "viewers cannot edit invoices");
  const disposableClient = await request(`/api/businesses/${businessId}/clients`, "POST", ownerToken, { name: "Disposable Client" });
  const deleteClient = await request(`/api/businesses/${businessId}/clients/${disposableClient.body.client.id}`, "DELETE", ownerToken);
  assert.equal(deleteClient.status, 204, "runtime role retains delete permission for unreferenced clients");
  const protectedClientDelete = await request(`/api/businesses/${businessId}/clients/${clientId}`, "DELETE", ownerToken);
  assert.equal(protectedClientDelete.status, 409, "clients referenced by invoices cannot be deleted");
  const nextInvoice = await request(`/api/businesses/${businessId}/invoices`, "POST", ownerToken, {
    clientId,
    currency: "BWP",
    subtotal: "10.00",
    issuedOn: "2026-12-27",
  });
  assert.equal(nextInvoice.status, 201, "server generates the next invoice number");
  assert.notEqual(nextInvoice.body.invoice.invoice_number, invoice.body.invoice.invoice_number);
  const firstParts = invoice.body.invoice.invoice_number.split("-");
  const nextParts = nextInvoice.body.invoice.invoice_number.split("-");
  assert.equal(nextParts[0], firstParts[0]);
  assert.equal(nextParts[2], firstParts[2]);
  assert.equal(Number(nextParts[1]), Number(firstParts[1]) + 1);
  assert.match(nextInvoice.body.invoice.invoice_number, /^[A-Z0-9]+-\d{4}-[A-Z0-9]+$/);
  const invalidDates = await request(`/api/businesses/${businessId}/invoices`, "POST", ownerToken, {
    invoiceNumber: "BAD-DATE-" + suffix.slice(0, 8),
    clientId,
    currency: "BWP",
    subtotal: "10.00",
    issuedOn: "2026-12-27",
    dueOn: "2026-12-26",
  });
  assert.equal(invalidDates.status, 400, "invoice due date cannot precede issue date");

  const zeroTransaction = await request(`/api/businesses/${businessId}/transactions`, "POST", ownerToken, {
    transactionType: "income",
    amount: "0.00",
    currency: "BWP",
    occurredOn: "2026-12-27",
    description: "Invalid zero amount",
  });
  assert.equal(zeroTransaction.status, 400, "zero-value transactions are rejected");

  const transaction = await request(`/api/businesses/${businessId}/transactions`, "POST", ownerToken, {
    transactionType: "income",
    amount: "25.00",
    currency: "BWP",
    occurredOn: "2026-12-27",
    description: "Settlement evidence test",
  });
  assert.equal(transaction.status, 201);
  const transactionId = transaction.body.transaction.id;

  const review = await request(`/api/businesses/${businessId}/transactions/${transactionId}/review`, "PATCH", ownerToken, {
    decision: "verified",
    note: "Matched to independent test evidence",
  });
  assert.equal(review.status, 200);
  assert.equal(review.body.transaction.review_status, "verified");

  const currencyMismatch = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/payments`, "POST", ownerToken, {
    amount: "1.00",
    currency: "USD",
    paidOn: "2026-12-27",
    evidenceTransactionId: transactionId,
  });
  assert.equal(currencyMismatch.status, 400, "invoice payments must use the invoice currency");

  const duplicateReview = await request(`/api/businesses/${businessId}/transactions/${transactionId}/review`, "PATCH", ownerToken, {
    decision: "rejected",
  });
  assert.equal(duplicateReview.status, 409, "reviewed evidence cannot be silently overwritten");

  const firstPayment = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/payments`, "POST", ownerToken, {
    amount: "25.00",
    currency: "BWP",
    paidOn: "2026-12-27",
    evidenceTransactionId: transactionId,
  });
  assert.equal(firstPayment.status, 201);
  assert.equal(firstPayment.body.invoiceStatus, "partially_paid");
  const editPartiallyPaid = await request(`/api/businesses/${businessId}/invoices/${invoiceId}`, "PATCH", ownerToken, { description: "Must remain unchanged", reason: "Attempting to alter a partly paid invoice." });
  assert.equal(editPartiallyPaid.status, 409, "invoices with payments cannot be edited");
  const voidPartiallyPaid = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/void`, "POST", ownerToken, { reason: "Customer cancelled the remaining work." });
  assert.equal(voidPartiallyPaid.status, 409, "partially paid invoices cannot be voided");

  const reusedEvidence = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/payments`, "POST", ownerToken, { amount: "25.00", currency: "BWP", paidOn: "2026-12-27", evidenceTransactionId: transactionId });
  assert.equal(reusedEvidence.status, 409, "evidence cannot be allocated twice");

  const overpaymentEvidence = await request(`/api/businesses/${businessId}/transactions`, "POST", ownerToken, {
    transactionType: "income", amount: "90.00", currency: "BWP", occurredOn: "2026-12-27", description: "Overpayment evidence",
  });
  assert.equal(overpaymentEvidence.status, 201);
  const overpaymentReview = await request(`/api/businesses/${businessId}/transactions/${overpaymentEvidence.body.transaction.id}/review`, "PATCH", ownerToken, { decision: "verified" });
  assert.equal(overpaymentReview.status, 200);
  const overpayment = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/payments`, "POST", ownerToken, {
    amount: "90.00",
    currency: "BWP",
    paidOn: "2026-12-27",
    evidenceTransactionId: overpaymentEvidence.body.transaction.id,
  });
  assert.equal(overpayment.status, 409, "payments cannot exceed the invoice balance");

  const finalEvidence = await request(`/api/businesses/${businessId}/transactions`, "POST", ownerToken, {
    transactionType: "income", amount: "89.00", currency: "BWP", occurredOn: "2026-12-27", description: "Final invoice settlement evidence",
  });
  assert.equal(finalEvidence.status, 201);
  const finalReview = await request(`/api/businesses/${businessId}/transactions/${finalEvidence.body.transaction.id}/review`, "PATCH", ownerToken, { decision: "verified" });
  assert.equal(finalReview.status, 200);
  const finalPayment = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/payments`, "POST", ownerToken, {
    amount: "89.00",
    currency: "BWP",
    paidOn: "2026-12-27",
    evidenceTransactionId: finalEvidence.body.transaction.id,
  });
  assert.equal(finalPayment.status, 201);
  assert.equal(finalPayment.body.invoiceStatus, "paid");
  const voidPaid = await request(`/api/businesses/${businessId}/invoices/${invoiceId}/void`, "POST", ownerToken, { reason: "Attempt to void a paid invoice." });
  assert.equal(voidPaid.status, 409, "paid invoices cannot be voided");

  const invoices = await request(`/api/businesses/${businessId}/invoices`, "GET", ownerToken);
  assert.equal(invoices.status, 200);
  const settledInvoice = invoices.body.invoices.find(item => item.id === invoiceId);
  assert.equal(settledInvoice.status, "paid");
  assert.equal(settledInvoice.payments.length, 2, "invoice listing includes individual payment records for receipts");

  const auditEvents = await request(`/api/businesses/${businessId}/audit-events`, "GET", ownerToken);
  assert.equal(auditEvents.status, 200);
  assert.ok(auditEvents.body.events.some(event => event.event_type === "business.created"));
  const viewerAudit = await request(`/api/businesses/${businessId}/audit-events`, "GET", otherToken);
  assert.equal(viewerAudit.status, 404, "only owner/admin can read the audit register");

  const invitedTransactions = await request(`/api/businesses/${businessId}/transactions`, "GET", otherToken);
  assert.equal(invitedTransactions.status, 200, "accepted viewer can read financial registers");
  const viewerTransactionWrite = await request(`/api/businesses/${businessId}/transactions`, "POST", otherToken, {
    transactionType: "expense",
    amount: "1.00",
    currency: "BWP",
    occurredOn: "2026-12-27",
    description: "Viewer write must be denied",
  });
  assert.equal(viewerTransactionWrite.status, 404, "viewer cannot write financial records");
  const removedMember = await request(`/api/businesses/${businessId}/members/${second.body.user.id}`, "DELETE", ownerToken, { reason: "Contract ended and access is no longer required." });
  assert.equal(removedMember.status, 204);
  const rosterAfterRemoval = await request(`/api/businesses/${businessId}/members`, "GET", ownerToken);
  assert.equal(rosterAfterRemoval.body.members.some(x => x.user_id === second.body.user.id), false);
  assert.equal((await request(`/api/businesses/${businessId}/invoices`, "GET", otherToken)).status, 404, "removed member immediately loses access to the business");
  const eventsAfterRemoval = await request("/api/events", "GET", otherToken);
  assert.equal(eventsAfterRemoval.body.events.some(x => x.id === memberEvent.body.event.id), false, "revoked member cannot view business events");
  assert.equal((await request("/api/events/" + memberEvent.body.event.id, "DELETE", otherToken)).status, 404, "revoked member cannot delete business events");
  const removalAudit = await request(`/api/businesses/${businessId}/audit-events`, "GET", ownerToken);
  assert.ok(removalAudit.body.events.some(x => x.event_type === "membership.removed" && x.entity_id === second.body.user.id));
  const reInvitation = await request("/api/businesses/" + businessId + "/invitations", "POST", ownerToken, { email: second.body.user.email, role: "viewer" });
  assert.equal(reInvitation.status, 201, "revoked members can be invited again");
  const reAccepted = await request("/api/invitations/accept", "POST", otherToken, { token: reInvitation.body.inviteToken });
  assert.equal(reAccepted.status, 200, "accepting a new invitation reactivates the membership");
  assert.equal((await request("/api/businesses/" + businessId + "/invoices", "GET", otherToken)).status, 200);
  const eventsAfterReactivation = await request("/api/events", "GET", otherToken);
  assert.ok(eventsAfterReactivation.body.events.some(x => x.id === memberEvent.body.event.id), "reactivated member can view business events again");

  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const userSession = await db.query("SELECT session_version FROM users WHERE id=$1", [first.body.user.id]);
    assert.equal(userSession.rows[0].session_version, 0);
    await assert.rejects(db.query("UPDATE users SET display_name=$1 WHERE id=$2", ["Unauthorized mutation", first.body.user.id]), /permission denied/, "runtime role cannot update identity or credential fields");
    const audit = await db.query("SELECT id FROM audit_events WHERE business_id=$1 LIMIT 1", [businessId]);
    assert.ok(audit.rowCount, "business operations create audit events");
    await assert.rejects(
      db.query("UPDATE audit_events SET metadata='{}' WHERE id=$1", [audit.rows[0].id]),
      /permission denied/,
      "runtime role cannot update audit events",
    );
    await assert.rejects(
      db.query("SELECT * FROM schema_migrations"),
      /permission denied/,
      "runtime role cannot read the privileged migration ledger",
    );
    for (const [sql, params, label] of [
      ["DELETE FROM financial_transactions WHERE id=$1", [transactionId], "financial transactions"],
      ["DELETE FROM invoices WHERE id=$1", [invoiceId], "invoices"],
      ["DELETE FROM invoice_payments WHERE business_id=$1", [businessId], "invoice payments"],
      ["DELETE FROM business_documents WHERE id=$1", [documentId], "document metadata"],
      ["DELETE FROM business_document_versions WHERE document_id=$1", [documentId], "document versions"],
      ["DELETE FROM businesses WHERE id=$1", [businessId], "business identity"],
      ["DELETE FROM business_memberships WHERE business_id=$1", [businessId], "membership history"],
    ]) {
      await assert.rejects(db.query(sql, params), /permission denied/, "runtime role cannot delete " + label);
    }
  } finally {
    await db.end();
  }

  const secondOwnerSession = await request("/api/auth/login", "POST", undefined, { email: first.body.user.email, password: "correct-horse-battery-staple-2026" });
  assert.equal(secondOwnerSession.status, 200);
  const wrongCurrentPassword = await request("/api/auth/password", "POST", ownerToken, { currentPassword: "incorrect-current-password", newPassword: "a-new-strong-founder-password-2026" });
  assert.equal(wrongCurrentPassword.status, 401, "current password must be verified");
  const shortReplacement = await request("/api/auth/password", "POST", ownerToken, { currentPassword: "correct-horse-battery-staple-2026", newPassword: "short-pass" });
  assert.equal(shortReplacement.status, 400, "new password must meet the minimum length");
  const sameReplacement = await request("/api/auth/password", "POST", ownerToken, { currentPassword: "correct-horse-battery-staple-2026", newPassword: "correct-horse-battery-staple-2026" });
  assert.equal(sameReplacement.status, 400, "new password must differ from current password");
  const passwordChange = await request("/api/auth/password", "POST", ownerToken, { currentPassword: "correct-horse-battery-staple-2026", newPassword: "a-new-strong-founder-password-2026" });
  assert.equal(passwordChange.status, 204);
  assert.equal((await request("/api/auth/me", "GET", ownerToken)).status, 401, "password change revokes the current session");
  assert.equal((await request("/api/auth/me", "GET", secondOwnerSession.body.token)).status, 401, "password change revokes other active sessions");
  assert.equal((await request("/api/auth/login", "POST", undefined, { email: first.body.user.email, password: "correct-horse-battery-staple-2026" })).status, 401, "old password no longer works");
  const newOwnerSession = await request("/api/auth/login", "POST", undefined, { email: first.body.user.email, password: "a-new-strong-founder-password-2026" });
  assert.equal(newOwnerSession.status, 200, "new password authenticates");
  assert.equal((await request("/api/auth/logout", "POST", newOwnerSession.body.token)).status, 204);
  assert.equal((await request("/api/auth/me", "GET", newOwnerSession.body.token)).status, 401);
  assert.equal((await request("/api/auth/logout", "POST")).status, 401);
});


test("readiness fails closed when required malware scanning is unavailable", async () => {
  const probePort = 4102;
  const probeBase = "http://127.0.0.1:" + probePort;
  const probe = spawn(process.execPath, ["dist/server.js"], {
    env: {
      ...process.env,
      PORT: String(probePort),
      MIGRATION_DATABASE_URL: "",
      DOCUMENT_SCAN_REQUIRED: "true",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    let live = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      if (probe.exitCode !== null) throw new Error("Scanner readiness probe API exited before startup");
      try {
        const response = await fetch(probeBase + "/health/live");
        if (response.ok) { live = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(live, "scanner readiness probe API starts");
    const response = await fetch(probeBase + "/health/ready");
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.documentScanner, "unavailable");
  } finally {
    if (probe && probe.exitCode === null) probe.kill("SIGTERM");
  }
});

 
test("unpaid invoices can be voided with a required reason and an audit event", async () => {
  const suffix = randomUUID();
  const account = await request("/api/auth/register", "POST", undefined, { email: "void-" + suffix + "@example.test", password: "correct-horse-battery-staple-2026", displayName: "Void Test" });
  const business = await request("/api/businesses", "POST", account.body.token, { name: "Void Test " + suffix, currency: "BWP", countryCode: "BW" });
  const invoice = await request("/api/businesses/" + business.body.business.id + "/invoices", "POST", account.body.token, { invoiceNumber: "VOID-" + suffix.slice(0,8), currency: "BWP", subtotal: "100.00", issuedOn: "2026-12-29" });
  assert.equal(invoice.status, 201);
  const invalid = await request("/api/businesses/" + business.body.business.id + "/invoices/" + invoice.body.invoice.id + "/void", "POST", account.body.token, { reason: "no" });
  assert.equal(invalid.status, 400);
  const voided = await request("/api/businesses/" + business.body.business.id + "/invoices/" + invoice.body.invoice.id + "/void", "POST", account.body.token, { reason: "Customer cancelled the order." });
  assert.equal(voided.status, 200);
  const listed = await request("/api/businesses/" + business.body.business.id + "/invoices", "GET", account.body.token);
  assert.equal(listed.body.invoices.find(x => x.id === invoice.body.invoice.id).status, "void");
  const income = await request("/api/businesses/" + business.body.business.id + "/transactions", "POST", account.body.token, { transactionType: "income", amount: "100.00", currency: "BWP", occurredOn: "2026-12-29", description: "Post-void settlement test" });
  assert.equal(income.status, 201);
  const verified = await request("/api/businesses/" + business.body.business.id + "/transactions/" + income.body.transaction.id + "/review", "PATCH", account.body.token, { decision: "verified", note: "Verified test evidence." });
  assert.equal(verified.status, 200);
  const paymentAfterVoid = await request("/api/businesses/" + business.body.business.id + "/invoices/" + invoice.body.invoice.id + "/payments", "POST", account.body.token, { amount: "100.00", currency: "BWP", paidOn: "2026-12-29", evidenceTransactionId: income.body.transaction.id });
  assert.equal(paymentAfterVoid.status, 409, "void invoices cannot receive payments");
  const audit = await request("/api/businesses/" + business.body.business.id + "/audit-events", "GET", account.body.token);
  assert.ok(audit.body.events.some(x => x.event_type === "invoice.voided" && x.entity_id === invoice.body.invoice.id));
});


test("client profiles and business catalogue are tenant-scoped and editable", async () => {
  const suffix=randomUUID();
  const account=await request("/api/auth/register","POST",undefined,{email:"catalog-"+suffix+"@example.test",password:"correct-horse-battery-staple-2026",displayName:"Catalog Owner"});
  assert.equal(account.status,201);
  const business=await request("/api/businesses","POST",account.body.token,{name:"Catalogue Business "+suffix,currency:"BWP",countryCode:"BW",businessType:"Retail",legalStructure:"Sole Proprietor"});
  assert.equal(business.status,201);
  const businessId=business.body.business.id;
  const createdClient=await request("/api/businesses/"+businessId+"/clients","POST",account.body.token,{
    name:"Amina Molefe",email:"amina-"+suffix+"@example.test",phone:"+26771000000",companyName:"Amina Studio",
    billingAddress:"Plot 10, Gaborone",physicalAddress:"Plot 11, Gaborone",preferredCurrency:"BWP",paymentTermsDays:14,
    notes:"Prefers email communication.",status:"active"
  });
  assert.equal(createdClient.status,201);
  assert.match(createdClient.body.client.client_number,/^CL-\d{5}$/);
  const profile=await request("/api/businesses/"+businessId+"/clients/"+createdClient.body.client.id+"/profile","GET",account.body.token);
  assert.equal(profile.status,200);
  assert.equal(profile.body.client.company_name,"Amina Studio");
  assert.equal(profile.body.client.payment_terms_days,14);
  assert.deepEqual(profile.body.summary,{invoiced:0,paid:0,outstanding:0,pending:0,paid_count:0,overdue:0,partial:0});
  const product=await request("/api/businesses/"+businessId+"/catalog","POST",account.body.token,{
    itemType:"product",name:"FounderOS Notebook",sku:"NOTE-001",description:"Bound notebook",currency:"BWP",unitPrice:"45.00",
    unitLabel:"each",isAvailable:true,trackStock:true,stockQuantity:12
  });
  assert.equal(product.status,201);
  const itemId=product.body.item.id;
  const discount=await request("/api/businesses/"+businessId+"/catalog/"+itemId+"/discounts","POST",account.body.token,{
    name:"Launch offer",discountType:"percentage",discountValue:"10",isActive:true
  });
  assert.equal(discount.status,201);
  const update=await request("/api/businesses/"+businessId+"/catalog/"+itemId+"/discounts/"+discount.body.discount.id,"PATCH",account.body.token,{
    name:"Extended launch offer",discountValue:"15",isActive:true
  });
  assert.equal(update.status,200);
  assert.equal(update.body.discount.discount_value,"15.00");
  const listed=await request("/api/businesses/"+businessId+"/catalog","GET",account.body.token);
  assert.equal(listed.status,200);
  assert.equal(listed.body.items.length,1);
  assert.equal(listed.body.items[0].discounts[0].name,"Extended launch offer");
  const foreign=await request("/api/businesses/"+businessId+"/clients/"+createdClient.body.client.id+"/profile","GET","invalid-token");
  assert.equal(foreign.status,401);
});
