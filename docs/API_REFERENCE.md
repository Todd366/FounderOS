# FounderOS API reference

**API version:** Initial development API  
**Status:** Implemented routes; not a stable public contract  
**Base URL:** http://localhost:4000

## Authentication

Registration and login return an eight-hour signed bearer token. Send it on protected requests:

~~~http
Authorization: Bearer <token>
~~~

Tokens are checked for signature, issuer, audience, expiry and active account status. A disabled account is rejected. Session refresh, explicit revocation, MFA, verified email and account recovery are not implemented yet.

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
- GET /health/ready — database connectivity readiness.

### Identity

- POST /api/auth/register
  - Body: { "email": "owner@example.test", "password": "at-least-12-characters", "displayName": "Business Owner" }
- POST /api/auth/login
  - Body: { "email": "owner@example.test", "password": "..." }
- GET /api/auth/me

### Businesses

- GET /api/businesses — businesses for the authenticated user.
- POST /api/businesses
  - Body: { "name": "Example Ltd", "legalName": "Example Limited", "registrationNumber": "BW...", "currency": "BWP", "countryCode": "BW" }
  - Creates the business, owner membership and audit event atomically.

### Audit register

- GET /api/businesses/{businessId}/audit-events — read the latest 1–100 audit events; owner/admin only.
- Audit events are append-only and include event type, entity, actor, timestamp and metadata.

### Team membership

- GET /api/businesses/{businessId}/members — owner/admin only.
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
- POST /api/businesses/{businessId}/clients
  - Body: { "name": "Customer", "email": "customer@example.test", "phone": "+267..." }
- GET /api/businesses/{businessId}/projects
- POST /api/businesses/{businessId}/projects
  - Body: { "name": "Website delivery", "clientId": "<uuid>", "status": "active", "dueDate": "2027-01-31" }
  - The database rejects a client reference from another business.

### Invoices and payments

- GET /api/businesses/{businessId}/invoices
- POST /api/businesses/{businessId}/invoices
  - Body: { "invoiceNumber": "INV-001", "clientId": "<uuid>", "currency": "BWP", "subtotal": "100.00", "taxAmount": "14.00", "issuedOn": "2026-12-27", "dueOn": "2027-01-27" }
  - Amounts are decimal strings, not JavaScript floating-point values. Due date cannot precede issue date.
- POST /api/businesses/{businessId}/invoices/{invoiceId}/payments
  - Body: { "amount": "25.00", "currency": "BWP", "paidOn": "2026-12-27", "paymentReference": "REF-123", "evidenceTransactionId": "<uuid>" }
  - Payment currency must match invoice currency.
  - Payments cannot exceed the remaining invoice balance.
  - If evidence is supplied, it must be a verified financial transaction belonging to the same business.
  - Invoice status becomes partially_paid or paid based on recorded payments.

### Financial transactions and review

- GET /api/businesses/{businessId}/transactions
- POST /api/businesses/{businessId}/transactions
  - Body: { "transactionType": "income", "amount": "25.00", "currency": "BWP", "occurredOn": "2026-12-27", "description": "Customer payment", "sourceReference": "REF-123" }
  - New entries start as needs_review.
- PATCH /api/businesses/{businessId}/transactions/{transactionId}/review
  - Body: { "decision": "verified", "note": "Matched to independent settlement evidence" }
  - Decisions are verified or rejected.
  - Only owner, admin or finance roles can review.
  - A reviewed entry cannot be silently reviewed again; the API returns 409.

## Important response and data rules

- Money is stored as PostgreSQL numeric(18,2) and submitted as decimal strings.
- All business-owned records carry a business_id.
- Cross-business client, invoice-payment and document-version references are constrained in PostgreSQL.
- Audit events are written in the same database transaction as key business actions; update and delete operations on the audit table are rejected by a database trigger.
- Email-originated records must remain review candidates until checked against independent evidence.

## Not implemented

This API does not yet provide mailbox OAuth/synchronization, attachment ingestion, private object storage, document upload/download routes, invoice line-item routes, business invitations/member administration, bank reconciliation, formal accounting statements, tax filing, MFA, session refresh/revocation or complete row-level security. Do not treat this reference as a claim that those capabilities are available.
