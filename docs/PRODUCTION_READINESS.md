# FounderOS production readiness register

**Status date:** 2027-01-02  
**Repository:** Todd366/FounderOS  
**Default branch:** main

## Evidence-based current state

- The `index.html` opens in browser-local mode by default. A user can explicitly select **Connect server workspace** to load `founderos-api.js` and use the authenticated TypeScript API. The sign-in screen no longer requires manual API-address entry; endpoint resolution uses deployment configuration, a meta setting or same-origin defaults. Browser-local metadata remains in localStorage and file blobs in IndexedDB; PostgreSQL records remain separate. No automatic merge or migration is implemented. Team invitations, server audit events, account-password controls and scanned private document upload are available only in authenticated server mode. Browser-local document files are not virus-scanned or backed up off-device.
- Legacy browser records are not automatically migrated. Document uploads are server-backed in a private Docker volume with ClamAV scanning in the Compose runtime; this is not managed object storage and does not include off-site file backups. Existing browser-local files are not automatically migrated.
- The root package now declares the actual `server` workspace; the broken reference to a nonexistent `web` workspace has been removed.
- The API includes account registration/login, authenticated password changes with account-wide session revocation, active-account checks, business profile management, role-gated invitations, audited member-role changes and reasoned membership removal, client/project create and update workflows, server-generated company-sequence-client invoice numbering, reasoned invoice edits, payment receipts and supporting PDF attachments, invoice payment/void workflows, financial transaction review, private document upload/version/download/verification/archival, document requirements, persistent tasks with edit/completion workflows, calendar events and founder preferences. Financial writes require the appropriate owner/admin/finance role and are audited.
- Gmail and Outlook connection screens/flows are not yet implemented by the server. No OAuth credentials are included.
- A browser-local audit log is not an institutional audit trail. Authenticated business actions write server-side audit events; owners/admins can read them, while the database runtime role cannot update or delete them.
- GitHub Actions has applied all fourteen migrations to a disposable PostgreSQL 16 service and passed TypeScript compilation, frontend syntax checks, high-severity dependency audit, schema/API/frontend/document-scanner/configuration tests, PostgreSQL dump/restore smoke test, Docker image build and Docker Compose configuration validation. Production database and document-volume restore rehearsals have not been executed.

## Delivery gates

| Gate | Required evidence | Current status |
|---|---|---|
| Product UI | Navigation, forms, responsive behavior, accessible controls, error states | Browser-local default and optional authenticated server workspace are implemented; local client/project/task/event editing, document archive/restore, invoice editing, business/sequence/client-initial invoice numbering, payment-level receipt printing and supporting receipt PDF attachment are present. The authenticated adapter now has invoice edit and payment receipt workflows. Static syntax/structure checks are present; browser automation, screen-reader review, mobile acceptance, live server-mode acceptance and persistent-data regression tests remain pending. |
| Identity | Secure registration/login, session expiry, account disablement | Server API registration/login, password changes, bcrypt password hashing, eight-hour bearer sessions and account-wide revocation remain implemented and API integration-tested. Authenticated server mode is now accessible from the main UI; browser-local mode remains a separate no-login option with no shared authorization. MFA, email verification and recovery remain pending. |
| Tenant isolation | Membership authorization on every business-scoped operation; adversarial cross-tenant tests | Membership checks cover business, invitation, audit, document, client, project, invoice, payment, transaction, task and event routes; PostgreSQL integration test verifies cross-account denial and viewer write restrictions; full RLS and broader IDOR testing pending |
| Persistence | PostgreSQL migrations, constraints, backup and restore rehearsal | Fourteen ordered migrations; tenant-scoped records, document metadata/version constraints, task/event/preferences, payment evidence uniqueness, restricted runtime identity updates and protected financial/document deletion; CI PostgreSQL dump/restore smoke test passed; production database and file-volume restore rehearsals pending |
| Documents | Private object storage, malware scanning, checksums, retention and version lifecycle | Server API supports private-volume PDF/image upload/download, SHA-256, immutable versions and fail-closed ClamAV in Compose; the authenticated adapter is reachable through the main UI's server mode. Browser-local mode stores files in IndexedDB without malware scanning, encryption or off-device backup. Managed object storage, off-site volume backups, malware response and retention automation pending. |
| Email | Gmail/Graph OAuth, least-privilege scopes, encrypted refresh tokens, sync cursor, deduplication, retry/dead-letter handling | Schema foundation only; provider integrations pending |
| Finance | Immutable source evidence, review workflow, reconciliation, multi-currency controls | Transactions require review; invoice payments require exact-amount verified income evidence, matching currency and one-time evidence allocation; unpaid issued/overdue invoices can be voided with a required reason and append-only audit event, while paid/partially paid invoices remain blocked pending a credit-note workflow; expense totals include only verified expenses; reconciliation and formal accounting reports pending |
| Operations | Structured logs, metrics, alerts, rate limits, incident response | Node 24 API image, liveness/readiness endpoints (including required ClamAV availability), graceful shutdown, request limits, restricted runtime DB role and operations runbook; centralized logs, metrics and alerting pending |
| Compliance | Privacy notices, retention schedule, access requests, legal review, tax/accounting review | Pending |
| Release | CI, automated tests, staging, production secrets, rollback and release approval | CI applies fourteen migrations to PostgreSQL 16, checks frontend JavaScript syntax, builds TypeScript, runs high-severity npm audit and API/schema/frontend/document-scanner/configuration tests, performs asserted PostgreSQL dump/restore smoke test, builds Docker image and validates Compose; hosted API deployment and release approval pending |

## Governance artifacts

The API's sign-out endpoint revokes all outstanding bearer sessions for the account by incrementing a database-backed session version. The runtime database role can update only that session-version column, not account identity or credential fields.

The repository includes proposed access-control, data-governance, financial-control and production go-live documents. These are controlled templates, not approved corporate policies or evidence of legal, accounting or security certification.

## Non-negotiable financial evidence rules

1. An email notification is evidence of a reported event, not independent proof of settlement.
2. Extracted transactions remain `needs_review` until a human verifies them against appropriate source evidence.
3. Never silently convert currencies using a stale or illustrative exchange rate in statutory or formal reports.
4. Keep owner drawings separate from operating expenses.
5. Preserve provider message IDs, timestamps, source links, extraction decisions and review actor/time.
6. Corrections should be traceable; avoid destructive edits to finalized financial evidence.

## Release decision

**Not production approved.** The current repository is a development foundation. Do not enter live financial, identity, document or confidential corporate records until managed storage and off-site backup, production hosting, operational monitoring, independent security testing and required compliance reviews are completed.
