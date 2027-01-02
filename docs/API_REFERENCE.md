# FounderOS API reference

**API version:** Initial development API  
**Status:** Development API contract; not yet versioned or certified for production  
**Base URL:** Development defaults to http://localhost:4000. Production uses the deployment-configured API origin or same-origin reverse proxy.

**Integration boundary (2 January 2027):** The main `index.html` opens in browser-local mode by default. Selecting **Connect server workspace** loads `founderos-api.js` and activates the authenticated API routes documented here. Browser-local records and PostgreSQL records remain separate; there is no automatic migration or merge.

## Authentication

Registration and login return an eight-hour signed bearer token containing the account's current session version. The API checks that version against PostgreSQL on every authenticated request. Signing out increments the account version and immediately invalidates all previously issued sessions. Send the token on protected requests:

~~~http
Authorization: Bearer <token>
~~~

Tokens are checked for signature, issuer, audience, expiry, active account status and the current per-account session version. POST /api/auth/logout increments that version and revokes every previously issued session for the account. POST /api/auth/password verifies the current password, requires a new password of 12-128 characters, updates the bcrypt verifier and increments the session version, revoking all active sessions. Refresh-token rotation, MFA, verified email and email-based account recovery are not implemented yet.

## Role model

| Role | Read business data | Clients / projects | Finance entries | Invoice/payment | Review financial evidence |
|---|---:|---:|---:|---:|---:|
| owner | Yes | Yes | Yes | Yes | Yes |
| admin | Yes | Yes | Yes | Yes | Yes |
| finance | Yes | No | Yes | Yes | Yes |
| operator | Yes | Yes | No | No | No |
| viewer | Yes | No | No | No | No |

Only business members can read that business. Resource identifiers are always paired with a business identifier. Unauthorized business access returns 404 to avoid disclosing whether another tenant's records exist.

## Routes

### Health

- GET /health/live — process liveness.
- GET /health/ready — database readiness and, when DOCUMENT_SCAN_REQUIRED is enabled, ClamAV scanner availability; returns HTTP 503 when a required dependency is unavailable.

### Identity

- POST /api/auth/register
  - Body: { "email": "owner@example.test", "password": "at-least-12-characters", "displayName": "Business Owner" }
- POST /api/auth/login
  - Body: { "email": "owner@example.test", "password": "..." }
- GET /api/auth/me
- POST /api/auth/logout — revoke every active bearer session for the signed-in account. A new login issues a token with the new session version.
- POST /api/auth/password — authenticated password change; body: `{ "currentPassword": "...", "newPassword": "at-least-12-characters" }`. The operation revokes all active sessions; sign in again with the new password.

### Businesses

- GET /api/businesses — businesses for the authenticated user.
- POST /api/businesses — create a business, owner membership and audit event atomically.
- PATCH /api/businesses/{businessId} — update profile; owner/admin only.
  - Profile fields include name, legalName, registrationNumber, currency, countryCode, status, businessType, legalStructure, email, phone, vatRegistered, vatRate and incomeTaxRate.

### Audit register

- GET /api/businesses/{businessId}/audit-events — read the latest 1–100 audit events; owner/admin only. The Audit Trail workspace displays the latest 100 events and their actor, entity, timestamp and metadata.
- Audit events are append-only and include event type, entity, actor, timestamp and metadata.

### Team membership

- GET /api/businesses/{businessId}/members — owner/admin only.
- PATCH /api/businesses/{businessId}/members/{memberId} — change a non-owner member's role to admin, finance, operator or viewer. Only the business owner can grant admin; every change is audited.
- DELETE /api/businesses/{businessId}/members/{memberId} — revoke a non-owner membership with a required reason and audit event; preserve history and allow later re-invitation. Admins cannot remove another administrator or themselves.
- GET /api/businesses/{businessId}/invitations — list active pending invitations; owner/admin only.
- POST /api/businesses/{businessId}/invitations
  - Body: { "email": "teammate@example.test", "role": "viewer" }
  - Creates a seven-day invitation. The response includes the raw one-time token; only its SHA-256 hash is stored.
  - Owner/admin may invite; only an owner may grant the admin role.
  - No email delivery is configured. Deliver the token to the invitee through an approved secure channel.
- POST /api/invitations/accept
  - Body: { "token": "<64-character-token>" }
  - The signed-in account email must match the invitation email.
- DELETE /api/businesses/{businessId}/invitations/{invitationId} — revoke an unaccepted invitation; owner/admin only.

### Clients and projects

- GET /api/businesses/{businessId}/clients
- POST /api/businesses/{businessId}/clients — create a client profile with contact details, company name, billing/physical address, tax identifier, preferred currency, payment terms, notes and status. The server assigns a business-scoped CL-00001-style client reference.
- PATCH /api/businesses/{businessId}/clients/{clientId} — update client profile and contact/relationship details; owner/admin/operator.
- GET /api/businesses/{businessId}/clients/{clientId}/profile — returns the client profile, linked invoices with payment records and computed pending/paid/overdue/partially-paid states, projects, linked documents, activity timeline and financial summary.
- POST /api/businesses/{businessId}/clients/{clientId}/documents/{documentId} — link an existing non-archived business document to a client in the same business; owner/admin/operator. The underlying business document remains retained.
- DELETE /api/businesses/{businessId}/clients/{clientId} — owner/admin/operator; only clients not referenced by projects or invoices can be deleted.
- GET /api/businesses/{businessId}/projects
- POST /api/businesses/{businessId}/projects — create a project with optional clientId, clientLabel, status and dueDate.
- PATCH /api/businesses/{businessId}/projects/{projectId} — update project name, status, due date and client label; owner/admin/operator; audited.
- DELETE /api/businesses/{businessId}/projects/{projectId} — owner/admin/operator; audited.
- The database rejects a client reference from another business.

### Products and services catalogue

- GET /api/businesses/{businessId}/catalog — list business-owned products and services with prices, stock/availability and discounts.
- POST /api/businesses/{businessId}/catalog — create a product or service with SKU, description, currency, unit price, unit label, availability and optional product stock tracking.
- PATCH /api/businesses/{businessId}/catalog/{itemId} — update catalogue details, price, stock, availability or active/archive status; owner/admin/operator.
- POST /api/businesses/{businessId}/catalog/{itemId}/discounts — create a percentage or fixed discount with optional code and effective dates.
- PATCH /api/businesses/{businessId}/catalog/{itemId}/discounts/{discountId} — edit discount details or deactivate a discount.
- Catalogue item and discount references are constrained to the same business. Percentage discounts cannot exceed 100%; fixed discounts must use the catalogue item's currency.

### Invoices and payments

- GET /api/businesses/{businessId}/invoices — includes individual payment records for receipt generation. The UI can print a receipt for each payment and attach a supporting PDF receipt through Business Documentation.
- POST /api/businesses/{businessId}/invoices
  - Body: { "clientId": "<uuid>", "currency": "BWP", "subtotal": "100.00", "taxAmount": "14.00", "issuedOn": "2026-12-27", "dueOn": "2027-01-27" }
  - The server generates the invoice number as business initials, a sequential number padded to at least four digits, and client initials (for example, BSTM-0001-AM). The business row is locked while assigning the sequence to prevent concurrent duplicate numbers. When a client name or registered client is supplied, its initials are used; legacy invoices without a client use the neutral suffix NA.
  - Amounts are decimal strings, not JavaScript floating-point values. Due date cannot precede issue date.
- PATCH /api/businesses/{businessId}/invoices/{invoiceId}
  - Update amount, tax, currency, dates and description with a required 5-500 character reason. The action records before/after values and the reason in the append-only audit trail.
  - Generated invoice number, business and client identity remain fixed after issue. Only issued/overdue invoices without recorded payments can be edited. Paid, void and partially paid invoices are locked; use a separately reviewed credit-note/adjustment workflow.
- POST /api/businesses/{businessId}/invoices/{invoiceId}/payments
  - Body requires amount, currency, paidOn and evidenceTransactionId.
  - Evidence must be a verified income transaction from the same business, in the same currency, for the exact payment amount.
  - Each evidence transaction can be allocated to only one payment.
  - Payments cannot exceed the remaining invoice balance; invoice status becomes partially_paid or paid based on recorded payments.
- POST /api/businesses/{businessId}/invoices/{invoiceId}/void — void an unpaid issued or overdue invoice with a required 5-500 character reason and append-only audit event. Paid or partially paid invoices cannot be voided; a reviewed credit-note workflow is required.

### Financial transactions and review

- GET /api/businesses/{businessId}/transactions
- POST /api/businesses/{businessId}/transactions
  - Body: transactionType, decimal-string amount, currency, occurredOn, description and optional sourceReference, category and vatIncluded.
  - New entries start as needs_review.
- PATCH /api/businesses/{businessId}/transactions/{transactionId}/review
  - Body: { "decision": "verified", "note": "Matched to independent settlement evidence" }
  - Decisions are verified or rejected.
  - Only owner, admin or finance roles can review.
  - A reviewed entry cannot be silently reviewed again; the API returns 409.

### Team and invitations

- GET /api/businesses/{businessId}/members — owner/admin member register.
- GET /api/businesses/{businessId}/invitations — list active pending invitations; owner/admin.
- POST /api/businesses/{businessId}/invitations — create a seven-day, single-use invitation token; owner/admin. Only the owner may invite an admin. The API does not send email; the token must be delivered manually through an approved secure channel.
- POST /api/invitations/accept — accept a token only when the signed-in account email matches the invitation email.
- DELETE /api/businesses/{businessId}/invitations/{invitationId} — revoke a pending token; owner/admin.

### Business documents

- GET /api/businesses/{businessId}/documents — list metadata, version history and malware scan status.
- POST /api/businesses/{businessId}/documents — upload a new document as application/octet-stream. Metadata is supplied in the X-Document-Metadata JSON header: name, category, documentType, status, source, fileName, mimeType and optional dates, authority, source provider, extraction state, email reference and notes. File bytes are the raw request body.
- GET /api/businesses/{businessId}/documents/{documentId}/versions — list immutable versions.
- POST /api/businesses/{businessId}/documents/{documentId}/versions — upload a new raw file version; send fileName and mimeType in the X-Document-Metadata JSON header; resets document verification to unverified.
- GET /api/businesses/{businessId}/documents/{documentId}/download?version={n} — download current or historical version; membership required.
- PATCH /api/businesses/{businessId}/documents/{documentId} — update metadata; owner/admin/operator.
- PATCH /api/businesses/{businessId}/documents/{documentId}/verification — verify or reject with a required review note; owner/admin/finance.
- DELETE /api/businesses/{businessId}/documents/{documentId} — archive without deleting stored evidence or version history; owner/admin.
- GET/PUT /api/businesses/{businessId}/document-requirements — read and update required document types.
- Accepted content types: PDF, JPEG, PNG, WebP, plain text and CSV. Content signatures are checked. Default maximum upload size is 20 MiB.
- Docker Compose stores files in a private persistent volume and requires a clean ClamAV scan before upload is accepted. A scanner failure is fail-closed. Local development defaults to scan-not-required and must not be used for confidential production uploads.
- SHA-256 checksums and uploader/time metadata are stored for every immutable version. A new version resets verification. Archive preserves retrieval and audit history.

### Founder workspace

- GET/POST /api/tasks — list and create personal or business tasks. Personal tasks are private to their owner; business tasks are shared with business members.
- PATCH/DELETE /api/tasks/{taskId} — complete/reopen or delete; business mutations require owner/admin/operator.
- GET/POST /api/events — list and create weekly calendar events. Business events require an authorized business member.
- PATCH /api/events/{eventId} — update an event created by the authenticated user.
- DELETE /api/events/{eventId} — event creator only.
- GET/PUT /api/preferences — read and update founder-level preferences. A missing/null exchangeRate disables cross-currency conversion; the application does not invent a fallback rate.

## Important response and data rules

- Money is stored as PostgreSQL numeric(18,2) and submitted as decimal strings.
- Cross-currency reporting requires an explicitly configured manual rate; when no rate is set, the interface reports that conversion is unavailable rather than silently using an illustrative value.
- All business-owned records carry a business_id.
- Cross-business client, invoice-payment and document-version references are constrained in PostgreSQL. Document storage keys are generated by the server and never accepted from clients.
- Audit events are written in the same database transaction as key business actions; update and delete operations on the audit table are rejected by a database trigger.
- Email-originated records must remain review candidates until checked against independent evidence.

## Not implemented

This API does not yet provide mailbox OAuth/synchronization, attachment ingestion, managed object storage, off-site document backup and retention automation, invoice line-item routes, bank reconciliation, formal accounting statements, tax filing, MFA, session refresh, email-based password reset, email verification or complete row-level security. Membership role changes and reasoned member removal are implemented, but still require broader adversarial authorization testing. Do not treat this reference as a claim that those capabilities are available. The current private Docker volume is not a managed object-storage service and does not by itself provide off-site backup or disaster recovery.
