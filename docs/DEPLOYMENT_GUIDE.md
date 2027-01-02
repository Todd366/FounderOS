# FounderOS deployment guide

**Status:** Deployment procedure for a controlled Docker host; not evidence of an actual production deployment.  
**Deployment target:** Must be selected and approved by the system owner.

## 1. Minimum host requirements

- Supported Linux Docker host with Docker Engine and Docker Compose v2.
- Persistent storage for PostgreSQL, private document files and ClamAV signatures.
- Sufficient memory and disk for PostgreSQL and ClamAV signature/database operation.
- Approved DNS names and HTTPS reverse proxy.
- Encrypted, off-host backup destination.
- Restricted administrative access and host monitoring.

Do not expose PostgreSQL or ClamAV ports publicly. The supplied Compose file binds PostgreSQL and API ports to loopback; place an HTTPS reverse proxy on the same host or adapt network exposure only after security review.

## 2. Prepare secrets and environment

1. Clone the approved main-branch commit.
2. Copy .env.example to .env.
3. Generate independent high-entropy hexadecimal secrets. Do not reuse passwords.
4. Set POSTGRES_PASSWORD, APP_DB_PASSWORD and JWT_SECRET.
5. Set DATABASE_URL to the founderos_app runtime role and MIGRATION_DATABASE_URL to the founderos_admin migration role.
6. Set CORS_ORIGIN to the exact HTTPS origin serving the browser interface.
7. Review DOCUMENT_MAX_FILE_BYTES and persistent-volume capacity.
8. Protect .env with owner-only permissions and never commit it.

The API container must not receive the privileged migration URL. Compose explicitly clears MIGRATION_DATABASE_URL in the running API service; keep this property in any alternative deployment.

## 3. Build and migrate

Run the following from the repository root:

~~~bash
docker compose build api migrate
docker compose run --rm migrate
docker compose up -d api
docker compose ps
docker compose logs --tail=200 api
docker compose logs --tail=200 clamav
~~~

The API waits for PostgreSQL and a healthy ClamAV service. DOCUMENT_SCAN_REQUIRED is forced on in the Compose API service. Uploads fail closed when ClamAV is unavailable or reports an infection.

Verify /health/live and /health/ready through the approved HTTPS API origin. Confirm that readiness reports PostgreSQL and required ClamAV availability. The page opens in browser-local mode by default. Selecting **Connect server workspace** loads the authenticated adapter and calls this API; API health alone does not prove the browser-to-API workflow is accepted.

## 4. Frontend connection

The main `index.html` opens in browser-local mode by default. Business records remain in browser localStorage and document files in IndexedDB. The **Connect server workspace** control loads `founderos-api.js` and opens the authenticated login gate, allowing the browser UI to use PostgreSQL-backed records, team access, server audit events and private scanned document upload.

The sign-in screen does not ask users to type a server address. The API origin is resolved from `window.FOUNDEROS_API_BASE`, the `founderos-api-base` meta tag, or same-origin defaults (localhost:4000 for local development). Configure the deployed frontend with the approved API origin before accepting server-mode users.

Browser-local and server records are separate. No automatic migration, upload or merge occurs. The return-to-local control reloads the page and restores the local workspace; it does not erase either store. Existing browser-local files are not automatically transferred to server storage. Review and test any later migration as a separate controlled project.

No production API host, domain, TLS certificate, frontend/API pairing or deployment is provisioned by this repository change.
## 5. Post-deployment acceptance

- Test browser-local persistence across reloads and confirm local documents remain on the device.
- Test the authenticated server workspace through the main UI: sign in, switch businesses, verify server-side sign-out, session revocation and successful fresh login.
- Confirm that server mode does not silently merge or overwrite browser-local records.
- Create two test businesses and verify cross-business access isolation.
- Test each membership role, invitation acceptance, mismatch and revocation.
- Create a test client, project, invoice and financial transaction.
- Verify that unreviewed transactions are excluded from verified totals.
- Upload a harmless test PDF; verify ClamAV scan status is clean.
- Verify download authorization, version history, archive and audit events.
- Verify that a new document version resets its verification state.
- Verify that the runtime database role cannot delete financial, document, identity or audit evidence.
- Remove all test data only through an approved controlled procedure.

## 6. Backups and recovery

Back up PostgreSQL and the founderos_documents volume separately. Encrypt backups and store them outside the production host. Define retention, RPO and RTO with the business owner. Rehearse restoration into separate empty resources and compare document SHA-256 values with database metadata.

CI validates a PostgreSQL dump/restore smoke test. It does not validate production database recovery, document-volume recovery, off-site backup integrity or business continuity.

## 7. Operational safeguards

- Monitor API readiness, database capacity, document-volume capacity, ClamAV health/signature freshness, upload failures and authentication anomalies.
- Maintain a tested incident response and malware quarantine procedure.
- Rotate secrets using a documented procedure and test the change before production.
- Apply dependency and container updates through reviewed releases.
- Run migrations as a one-shot privileged job, never as part of every API startup.
- Do not disable ClamAV requirements to bypass a scanner outage.
- Maintain a rollback plan that accounts for forward-only database migrations and document compatibility.

## 8. Production approval

A deployment is not production-approved until the go-live checklist is complete and named business, engineering, security, operations, finance and legal/privacy owners have signed the release evidence. A successful Docker build or CI run is not a substitute for these approvals.
