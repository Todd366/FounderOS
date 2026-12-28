# FounderOS production readiness register

**Status date:** 2026-12-27  
**Repository:** Todd366/FounderOS  
**Default branch:** main

## Evidence-based current state

- The current public browser application is a single HTML document using localStorage for business metadata and IndexedDB for uploaded document blobs.
- The browser prototype has no server-side identity, access-control enforcement, persistent multi-user database, cloud document storage, or running email synchronization service.
- The root package now declares the actual `server` workspace; the broken reference to a nonexistent `web` workspace has been removed.
- The API now includes account registration/login, active-account checks, role-gated business membership invitations/acceptance, and membership-scoped clients, projects, invoices, payments, financial transaction creation and review. Financial writes require the appropriate owner/admin/finance role and are audited.
- Gmail and Outlook connection screens/flows are not yet implemented by the server. No OAuth credentials are included.
- A browser-local audit log is not an institutional audit trail. Authenticated business actions write server-side audit events; owners/admins can read them, while the database runtime role cannot update or delete them.
- GitHub Actions has applied all six migrations to a disposable PostgreSQL 16 service and passed TypeScript compilation, the high-severity dependency audit gate, schema/API integration tests, Docker image build and Docker Compose configuration validation. No live production deployment, browser acceptance, provider integration, penetration, or backup-restore tests have been executed.

## Delivery gates

| Gate | Required evidence | Current status |
|---|---|---|
| Product UI | Navigation, forms, responsive behavior, accessible controls, error states | Existing HTML prototype retained; document navigation/render bug fixed and local-only storage warning added; API is not connected to the interface |
| Identity | Secure registration/login, session expiry, account disablement | API registration/login, active-account checks and eight-hour bearer sessions implemented; MFA, email verification, recovery and revocation pending |
| Tenant isolation | Membership authorization on every business-scoped operation; adversarial cross-tenant tests | Membership checks cover business, invitation, audit, client, project, invoice, payment and transaction routes; PostgreSQL integration test verifies cross-account denial and viewer write restrictions; full RLS and broader IDOR testing pending |
| Persistence | PostgreSQL migrations, constraints, backup and restore rehearsal | Six ordered PostgreSQL migrations; same-business foreign keys; document versions; invoice payments; invitation uniqueness; runtime role cannot mutate audit events or read migration ledger; restore not tested |
| Documents | Private object storage, malware scanning, checksums, retention and version lifecycle | Schema foundation only; browser prototype remains local |
| Email | Gmail/Graph OAuth, least-privilege scopes, encrypted refresh tokens, sync cursor, deduplication, retry/dead-letter handling | Schema foundation only; provider integrations pending |
| Finance | Immutable source evidence, review workflow, reconciliation, multi-currency controls | Transaction create/review and invoice/payment APIs; exact decimal inputs; same-currency payment and overpayment controls; append-only audit trigger and owner/admin audit register; automated end-to-end test passes; reconciliation and formal reporting pending |
| Operations | Structured logs, metrics, alerts, rate limits, incident response | Node 24 API image, health endpoints, graceful shutdown, request limits, restricted runtime DB role and operations runbook; centralized logs, metrics and alerting pending |
| Compliance | Privacy notices, retention schedule, access requests, legal review, tax/accounting review | Pending |
| Release | CI, automated tests, staging, production secrets, rollback and release approval | CI applies all six migrations to PostgreSQL 16 and passes TypeScript build, high-severity npm audit gate, API/schema integration tests, Docker image build and Docker Compose validation; production deployment and release approval pending |

## Non-negotiable financial evidence rules

1. An email notification is evidence of a reported event, not independent proof of settlement.
2. Extracted transactions remain `needs_review` until a human verifies them against appropriate source evidence.
3. Never silently convert currencies using a stale or illustrative exchange rate in statutory or formal reports.
4. Keep owner drawings separate from operating expenses.
5. Preserve provider message IDs, timestamps, source links, extraction decisions and review actor/time.
6. Corrections should be traceable; avoid destructive edits to finalized financial evidence.

## Release decision

**Not production approved.** The current repository is a development foundation. Do not enter live financial, identity, or confidential corporate records until the outstanding gates above are completed and verified in a controlled deployment.
