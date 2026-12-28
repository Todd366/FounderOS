# FounderOS

FounderOS is a multi-business operating workspace being developed for business administration, governance records, finance evidence and founder operations.

**Repository status (27 December 2026): development foundation; not production approved.**

## Repository structure

- `index.html` — browser prototype and current GitHub Pages entry point.
- `server/` — TypeScript/Express API foundation and PostgreSQL schema.
- `docs/PRODUCTION_READINESS.md` — evidence-based delivery gates and release decision.
- `docs/SECURITY_MODEL.md` — trust boundaries and security requirements.
- `docs/OPERATIONS_RUNBOOK.md` — release, backup/restore and incident procedures.
- `docs/API_REFERENCE.md` — implemented API routes, role matrix and known gaps.
- `docker-compose.yml` — local PostgreSQL development service.

The original HTML prototype stores business metadata in browser localStorage and document file blobs in IndexedDB. It is not a multi-user cloud application. The API foundation is a separate implementation step and the browser interface has not yet been migrated to it.

## Current API foundation

- Account registration and login with bcrypt password hashing.
- Eight-hour signed bearer sessions.
- Business creation, membership-scoped listing, role-gated member invitations and acceptance.
- PostgreSQL schema for businesses, memberships, audit events, documents, clients, projects, invoices, financial transactions, mailbox connections, imported messages and extraction candidates.
- Health and readiness endpoints.
- HTTP security headers, explicit CORS, input validation and request rate limits.

These components are a foundation, not a complete security or compliance certification. See the readiness register for what remains.

## Requirements

- Node.js 24 LTS or newer
- npm 10 or compatible
- PostgreSQL 14 or newer

## Local setup

1. Copy `.env.example` to `.env`.
2. Set a unique random `JWT_SECRET` of at least 32 characters.
3. Set `POSTGRES_PASSWORD` and `DATABASE_URL` in `.env` to matching local credentials.
4. Start local PostgreSQL with `docker compose up -d postgres` (or use an existing PostgreSQL instance).
5. Install dependencies with `npm install`.
6. Apply all ordered schema migrations with `npm run db:migrate`.
7. Run tests with `npm test`.
8. Start the API with `npm run dev`.

The API defaults to `http://localhost:4000`. The API runtime uses the restricted database account; run migrations through the separate migration credential.

### Run the API in Docker

The compose file includes PostgreSQL and the API container. After configuring .env:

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
| GET | `/api/businesses` | List businesses where the user is a member |
| POST | `/api/businesses` | Create a business and owner membership |
| GET | `/api/businesses/:businessId/audit-events` | Read append-only audit history (owner/admin) |
| GET | `/api/businesses/:businessId/members` | List members (owner/admin) |
| GET | `/api/businesses/:businessId/invitations` | List active pending invitations (owner/admin) |
| POST | `/api/businesses/:businessId/invitations` | Create a seven-day invitation; token returned once |
| POST | `/api/invitations/accept` | Accept an invitation using the signed-in account |
| DELETE | `/api/businesses/:businessId/invitations/:invitationId` | Revoke an unaccepted invitation |
| GET | `/api/businesses/:businessId/clients` | List business clients |
| POST | `/api/businesses/:businessId/clients` | Create a client (owner/admin/operator) |
| GET | `/api/businesses/:businessId/projects` | List business projects |
| POST | `/api/businesses/:businessId/projects` | Create a project (owner/admin/operator) |
| GET | `/api/businesses/:businessId/invoices` | List business invoices |
| POST | `/api/businesses/:businessId/invoices` | Issue an invoice (owner/admin/finance) |
| POST | `/api/businesses/:businessId/invoices/:invoiceId/payments` | Record a matching-currency payment; prevent overpayment |
| GET | `/api/businesses/:businessId/transactions` | List transactions for a member business |
| POST | `/api/businesses/:businessId/transactions` | Record a finance-role transaction with audit event |
| PATCH | `/api/businesses/:businessId/transactions/:transactionId/review` | Verify or reject a pending transaction with an audit event |

Send authenticated requests with `Authorization: Bearer <token>`. Transaction entries start in `needs_review`; a member with owner, admin or finance role can verify or reject them. Review decisions are recorded in the append-only audit register.

## Important boundaries

- The browser prototype and API do not yet share a common persistence layer.
- Gmail and Outlook OAuth, mailbox synchronization, attachment ingestion and automatic extraction are not yet implemented in the API.
- Invitation tokens are hashed at rest; email delivery is not configured and must be handled through an approved secure channel.
- The schema stores encrypted-token bytes but no production key-management or OAuth flow is implemented.
- Document metadata schema exists; private object storage, malware scanning and download authorization are pending.
- Financial extraction candidates require human review. An email notification is not independent proof that funds settled.
- The application is not a certified accounting, tax, legal, or compliance system.
- Never use the sample values in `.env.example` as production secrets.
- Do not place real confidential or financial records into the browser prototype.

## Production release

Do not treat a successful local start as production approval. Complete the release gates in [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md), including tenant-isolation tests, provider OAuth, private storage, backups and restore rehearsals, monitoring, privacy/legal review, and independent security testing.
