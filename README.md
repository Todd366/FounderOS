# FounderOS

FounderOS is a multi-business operating workspace being developed for business administration, governance records, finance evidence and founder operations.

**Repository status (2 January 2027): browser-local default with an optional authenticated server workspace; not production approved.**

## Repository structure

- `index.html` — browser-local application interface; records use localStorage and document files use IndexedDB.
- `founderos-api.js` — authenticated server-workspace adapter, loaded when the user selects **Connect server workspace** from the browser-local UI.
- `server/` — TypeScript/Express API foundation and PostgreSQL schema.
- `server/` — TypeScript/Express API foundation and PostgreSQL schema.
- `docs/PRODUCTION_READINESS.md` — evidence-based delivery gates and release decision.
- `docs/SECURITY_MODEL.md` — trust boundaries and security requirements.
- `docs/OPERATIONS_RUNBOOK.md` — release, backup/restore and incident procedures.
- `docs/API_REFERENCE.md` — implemented API routes, role matrix and known gaps.
- `docker-compose.yml` — local PostgreSQL development service.

The main HTML interface opens in browser-local mode without an account login. Business, client, project, invoice, transaction, task, calendar and preference records use this browser's localStorage; document files use IndexedDB. This mode is device-local, not a shared server, encrypted vault, malware-scanned document store or off-device backup. Select **Connect server workspace** to load the authenticated API adapter and use PostgreSQL-backed records, Team & Access, server Audit Trail, account security and private document upload. The API endpoint defaults to localhost:4000 during local development and the current origin in production; a deployment can set `window.FOUNDEROS_API_BASE` or the `founderos-api-base` meta tag. No automatic migration or merging occurs between browser-local and PostgreSQL records. Returning to local mode reloads the page and restores the browser-local workspace; the two data stores remain separate.

## Current API foundation

- Account registration and login with bcrypt password hashing; eight-hour signed bearer sessions and server-side account-wide session revocation on sign-out.
- The API adapter source retains the authenticated interface workflow, but it is currently disconnected from the main page while the browser-local no-login mode is active.
- Business profile creation and update, membership-scoped listing, role-gated member invitations and acceptance.
- Persistent personal and business tasks, calendar events and founder preferences.
- Team & Access workspace for membership visibility, role management, reasoned member removal, one-time invitation creation, manual secure token delivery, revocation and email-bound acceptance.
- Private document upload, historical versioning, SHA-256 checksums, membership-authorized downloads, archive retention and ClamAV fail-closed scanning in Docker Compose.
- Financial transaction review, server-generated business-initial/sequence/client-initial invoice numbers, audited edits to unpaid invoices, exact-decimal settlement, printable payment-level receipts, supporting receipt PDF attachments, controlled voiding, verified income evidence and one-time payment-evidence allocation.
- Authenticated account password changes with current-password verification and account-wide session revocation.
- Fourteen ordered PostgreSQL migrations, restricted runtime database privileges, column-scoped session revocation and append-only audit controls.
- Owner/admin Audit Trail workspace showing the latest 100 append-only server-side events with actor, entity, timestamp and metadata, including member-role, membership-removal and invoice-void events.
- Client and project editing with role-gated, audited API updates.
- PostgreSQL schema for businesses, memberships, audit events, documents, clients, projects, invoices, financial transactions, mailbox connections, imported messages and extraction candidates.
- Health and readiness endpoints.
- HTTP security headers, explicit CORS, input validation and request rate limits.
- CI checks frontend syntax, TypeScript, dependency audit, PostgreSQL integration, document scanner protocol, backup/restore and Docker build/configuration.

These components are a foundation, not a complete security or compliance certification. See the readiness register for what remains.

## Requirements

- Node.js 24 LTS or newer
- npm 10 or compatible
- PostgreSQL 14 or newer

## Run the browser-local workspace

The current main UI requires no account, API address, database or environment file:

~~~bash
python -m http.server 5173
~~~

Open `http://localhost:5173`. Records stay in this browser using localStorage and IndexedDB; use the metadata export and keep separate copies of original document files.

## Local API development setup

The following steps prepare the authenticated server workspace. The browser-local workspace remains the default until **Connect server workspace** is selected.

1. Copy `.env.example` to `.env`.
2. Generate separate URL-safe hexadecimal secrets for `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` and `JWT_SECRET` (for example, `openssl rand -hex 32`). Keep administrator and runtime passwords different; `DATABASE_URL` must use `founderos_app` and `MIGRATION_DATABASE_URL` must use `founderos_admin`.
3. Set `CORS_ORIGIN` to the exact origin serving the browser interface.
4. Start local PostgreSQL with `docker compose up -d postgres` (or use an existing PostgreSQL instance).
5. Install dependencies with `npm install`.
6. Apply all ordered schema migrations with `npm run db:migrate`.
7. Run tests with `npm test`.
8. Start the API with `npm run dev`.
9. In a second terminal, serve the repository root with `python -m http.server 5173`.
10. Open `http://localhost:5173` and select **Connect server workspace**. The development API address defaults to `http://localhost:4000`; no server address needs to be typed into the sign-in screen.

The browser-local UI does not require PostgreSQL or an API process. To work on the API foundation separately, start it at `http://localhost:4000` using the configured database and migration credentials. The API runtime uses the restricted database account; run migrations through the separate migration credential. Production mode refuses to start unless malware scanning is explicitly required; the Compose API enforces this setting. When using `npm run dev`, document scanning defaults to disabled for local development. Do not use that mode for confidential documents. The Docker Compose API requires ClamAV and fails closed when scanning is unavailable. For a hosted frontend, set `CORS_ORIGIN` to the exact frontend origin and deploy the API separately over HTTPS before connecting it.

### Run the API in Docker

The compose file includes PostgreSQL, the API and ClamAV. The API uses a private document volume and requires clean malware scans. After configuring .env:

~~~bash
docker compose build api
docker compose run --rm migrate
docker compose up -d api
docker compose ps
~~~

The API and database ports are bound to localhost in the development compose configuration. Do not expose this compose setup directly to the public internet.

## API routes currently implemented

| Method | Route | Purpose |
|---|---|---|
| GET | `/health/live` | Process liveness |
| GET | `/health/ready` | Database readiness |
| POST | `/api/auth/register` | Create an account |
| POST | `/api/auth/login` | Authenticate |
| GET | `/api/auth/me` | Read authenticated account |
| POST | `/api/auth/logout` | Revoke all active bearer sessions for the account |
| POST | `/api/auth/password` | Change password after current-password verification; revoke all active sessions |
| GET | `/api/businesses` | List businesses where the user is a member |
| PATCH | `/api/businesses/:businessId` | Update business profile (owner/admin) |
| POST | `/api/businesses` | Create a business and owner membership |
| GET | `/api/businesses/:businessId/audit-events` | Read latest 100 append-only audit events (owner/admin; shown in Audit Trail) |
| GET | `/api/businesses/:businessId/members` | List members (owner/admin) |
| PATCH | `/api/businesses/:businessId/members/:memberId` | Change a member role; only owner can grant admin; owner role is protected and changes are audited |
| DELETE | `/api/businesses/:businessId/members/:memberId` | Revoke non-owner membership with a reason and audit event; preserve membership history; admin cannot remove another admin |
| GET | `/api/businesses/:businessId/invitations` | List active pending invitations (owner/admin) |
| POST | `/api/businesses/:businessId/invitations` | Create a seven-day invitation; token returned once |
| POST | `/api/invitations/accept` | Accept an invitation using the signed-in account |
| DELETE | `/api/businesses/:businessId/invitations/:invitationId` | Revoke an unaccepted invitation |
| GET | `/api/businesses/:businessId/clients` | List business clients |
| POST | `/api/businesses/:businessId/clients` | Create a client (owner/admin/operator) |
| PATCH | `/api/businesses/:businessId/clients/:clientId` | Update a client (owner/admin/operator) |
| DELETE | `/api/businesses/:businessId/clients/:clientId` | Delete an unreferenced client |
| GET | `/api/businesses/:businessId/projects` | List business projects |
| POST | `/api/businesses/:businessId/projects` | Create a project (owner/admin/operator) |
| PATCH | `/api/businesses/:businessId/projects/:projectId` | Update a project (owner/admin/operator) |
| DELETE | `/api/businesses/:businessId/projects/:projectId` | Delete a project with audit history |
| GET | `/api/businesses/:businessId/invoices` | List business invoices |
| POST | `/api/businesses/:businessId/invoices` | Issue an invoice with a server-generated business/client initials number (owner/admin/finance) |
| PATCH | `/api/businesses/:businessId/invoices/:invoiceId` | Edit an unpaid invoice with a required reason and append-only audit event |
| POST | `/api/businesses/:businessId/invoices/:invoiceId/payments` | Record a matching-currency payment; prevent overpayment |
| POST | `/api/businesses/:businessId/invoices/:invoiceId/void` | Void an unpaid issued/overdue invoice with a reason and audit event |
| GET | `/api/businesses/:businessId/transactions` | List transactions for a member business |
| POST | `/api/businesses/:businessId/transactions` | Record a finance-role transaction with audit event |
| PATCH | `/api/businesses/:businessId/transactions/:transactionId/review` | Verify or reject a pending transaction with an audit event |
| GET/POST | `/api/businesses/:businessId/documents` | List or upload private documents | 
| GET | `/api/businesses/:businessId/documents/:documentId/versions` | List immutable versions |
| POST | `/api/businesses/:businessId/documents/:documentId/versions` | Upload a new version; resets verification |
| GET | `/api/businesses/:businessId/documents/:documentId/download` | Download a version with membership authorization |
| PATCH | `/api/businesses/:businessId/documents/:documentId` | Update document metadata |
| PATCH | `/api/businesses/:businessId/documents/:documentId/verification` | Verify/reject with reviewer note |
| DELETE | `/api/businesses/:businessId/documents/:documentId` | Archive without deleting evidence |
| GET/PUT | `/api/businesses/:businessId/document-requirements` | Read or configure required documents |
| GET/POST | `/api/tasks` | List or create personal/business tasks |
| PATCH/DELETE | `/api/tasks/:taskId` | Complete/reopen or delete a task |
| GET/POST | `/api/events` | List or create calendar events |
| PATCH | `/api/events/:eventId` | Update an event created by the user |
| DELETE | `/api/events/:eventId` | Delete an event created by the user |
| GET/PUT | `/api/preferences` | Read or update founder preferences |

Send authenticated requests with `Authorization: Bearer <token>`. Transaction entries start in `needs_review`; a member with owner, admin or finance role can verify or reject them. Review decisions are recorded in the append-only audit register.

## Important boundaries

- The current browser UI uses browser-local persistence only. The server API independently implements authenticated routes for the same broad business domains, but those routes are not connected to the current main page. The Docker API document store and ClamAV scanning apply only when using the API directly; they do not protect browser-local IndexedDB files.
- Gmail and Outlook OAuth, mailbox synchronization, attachment ingestion and automatic extraction are not yet implemented in the API.
- Invitation tokens are hashed at rest; email delivery is not configured and must be handled through an approved secure channel.
- The schema stores encrypted-token bytes but no production key-management or OAuth flow is implemented.
- New document uploads use a private Docker volume, server-generated storage keys, SHA-256 checksums, immutable versions, membership-authorized downloads and ClamAV fail-closed scanning in Compose. Managed object storage, off-site backups, retention automation and a production file-volume restore rehearsal remain pending.
- Financial extraction candidates require human review. An email notification is not independent proof that funds settled.
- Cross-currency reporting requires a manually configured rate. If the rate is blank or unavailable, the browser UI now displays `FX rate required` instead of silently treating missing conversion as zero.
- The application is not a certified accounting, tax, legal, or compliance system.
- Never use the sample values in `.env.example` as production secrets.
- Do not place real confidential or financial records into a deployment until the production release gates are completed; the current hosted API has not been provisioned or independently security-tested.

## Production release

Do not treat a successful local start as production approval. Complete the release gates in [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md), including provider OAuth, managed/off-site storage backups, production database and file-volume restore rehearsals, monitoring, privacy/legal review, and independent security testing.
\n## Documentation

- [API reference](docs/API_REFERENCE.md)
- [Security model](docs/SECURITY_MODEL.md)
- [Access-control matrix](docs/ACCESS_CONTROL_MATRIX.md)
- [Data governance and privacy framework](docs/DATA_GOVERNANCE.md)
- [Financial control policy](docs/FINANCIAL_CONTROL_POLICY.md)
- [Operations runbook](docs/OPERATIONS_RUNBOOK.md)
- [Deployment guide](docs/DEPLOYMENT_GUIDE.md)
- [Production readiness register](docs/PRODUCTION_READINESS.md)
- [Production go-live checklist](docs/PRODUCTION_GO_LIVE_CHECKLIST.md)
