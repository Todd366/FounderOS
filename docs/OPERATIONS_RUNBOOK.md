# FounderOS operations runbook

**Classification:** Internal operating procedure  
**Applies to:** API, PostgreSQL, future object storage and mailbox integrations  
**Status:** Initial draft — operational owner approval required before production use

## 1. Environments

Maintain separate development, staging and production environments. Do not copy production secrets or personal data into development. Use separate database instances, OAuth applications and storage buckets. Production must use HTTPS and managed secret storage.

## 2. Release procedure

1. Confirm the change is reviewed and the main CI workflow is green.
2. Confirm the target release has a database backup and a recent successful restore rehearsal.
3. Review pending SQL migrations and their compatibility with the currently deployed application.
4. Deploy additive/expand migrations first; deploy code that uses the new schema second.
5. Run /health/ready and controlled smoke tests for registration, business membership, transaction creation and transaction review.
6. Confirm logs, error rates, database connections and queue health.
7. Record release identifier, operator, timestamp, migration versions and observed result.
8. Keep the previous application artifact available for rollback. Prefer forward fixes for schema changes; do not assume an application rollback can reverse a migration.

## 3. Database backup and restore

Example backup command:

~~~bash
pg_dump --format=custom --no-owner "$MIGRATION_DATABASE_URL" > "founderos-$(date -u +%Y%m%dT%H%M%SZ).dump"
~~~

Use the privileged migration credential only in a controlled backup job; it is deliberately not present in the API runtime container. Store backup artifacts encrypted, access-controlled and outside the production host. Define retention only after legal, contractual and operational review.

CI now performs a PostgreSQL custom-format dump and restores it into a separate database as a repeatable migration/backup smoke test. This does not replace a production restore rehearsal, RPO/RTO measurement or off-site backup validation.

Restore rehearsals must use a separate empty database:

~~~bash
createdb founderos_restore_test
pg_restore --no-owner --dbname="postgresql://USER:PASSWORD@HOST/founderos_restore_test" backup.dump
~~~

After restore, verify migration versions, row counts, representative business isolation, document metadata, audit continuity and financial totals. Record the result and recovery time. Never test restoration over the live production database.

### Malware scanning operations

The Compose API sets DOCUMENT_SCAN_REQUIRED=true and depends on the ClamAV service health check. If the scanner is unavailable, uploads and new versions fail closed with a service-unavailable response. Do not disable the requirement to restore service.

Useful checks:

~~~bash
docker compose ps
docker compose logs --tail=200 clamav
docker compose logs --tail=200 api
docker compose exec clamav clamdscan --ping=1 --wait
~~~

Monitor ClamAV signature-update health, scanner availability, rejected-file events, upload failures and storage capacity. Define a quarantine and incident workflow before production. Do not manually release a rejected file without security review and preserved evidence.

### Private document volume

The Compose deployment stores uploaded files in the named volume `founderos_documents`. The PostgreSQL backup does not include these files. Back up the document volume separately:

~~~bash
mkdir -p backups
docker run --rm \
  -v founderos_documents:/data:ro \
  -v "$PWD/backups:/backup" \
  alpine:3 tar -czf "/backup/founderos-documents-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" -C /data .
~~~

Encrypt and transfer the archive to an independent backup location. For a restore rehearsal, restore into a separate empty volume, never over the live volume:

~~~bash
docker volume create founderos_documents_restore_test
docker run --rm \
  -v founderos_documents_restore_test:/restore \
  -v "$PWD/backups:/backup:ro" \
  alpine:3 sh -c 'tar -xzf /backup/CHOOSE_DOCUMENT_BACKUP.tar.gz -C /restore'
~~~

Compare restored files against the SHA-256 values stored in `business_documents` and `business_document_versions`. The CI restore rehearsal covers PostgreSQL only; document-volume backup, restore, encryption and RPO/RTO are not yet production-verified.

## 4. Secrets and identity

- Store JWT_SECRET, database credentials, OAuth secrets and encryption keys in a managed secret store.
- Never commit .env, credentials, refresh tokens or production exports.
- Rotate secrets with an explicit deployment and rollback plan.
- Revoke access promptly when a staff member leaves or a credential is suspected compromised.
- Require MFA for privileged production and provider-console accounts before launch.
- Use distinct least-privilege credentials for database migration and runtime access.

## 5. Financial operations

- Treat mailbox-derived values as candidate evidence, not settled funds.
- Require an authorized reviewer to verify or reject every candidate.
- Preserve the original provider message identifier and evidence context.
- Keep owner drawings, operating expenses, refunds, transfers and income distinct.
- Reconcile records against independent statements or settlement evidence before formal reporting.
- Do not use illustrative exchange rates for statutory or formal accounts.
- Correct mistakes with traceable reversal/correction entries rather than silently rewriting finalized records.

## 6. Incident handling

For suspected compromise, data exposure, unauthorized cross-business access or corrupted financial evidence:

1. Contain affected credentials, sessions, provider grants or service access.
2. Preserve relevant logs, audit events and provider evidence.
3. Identify affected businesses, users, records and time window.
4. Restore service only after the cause and scope are understood.
5. Notify affected parties and regulators where required by applicable law and contract.
6. Record root cause, corrective actions and verification evidence.

## 7. Production go-live sign-off

Do not enable live business records until the readiness register is complete and the accountable technical, security, privacy and finance/legal reviewers have approved the relevant controls. A passing CI run is necessary but is not production approval.


## Account session revocation

The authenticated `POST /api/auth/logout` endpoint increments the account's `session_version`. All previously issued bearer tokens for that account are rejected on their next request. The browser sign-out control calls this endpoint before clearing its local session.

For a suspected account compromise where the user cannot safely authenticate, an authorized database operator may revoke all sessions through the privileged incident procedure:

~~~sql
BEGIN;
UPDATE users SET session_version = session_version + 1 WHERE id = '<verified-user-uuid>';
COMMIT;
~~~

Verify the affected account identifier through an approved identity process, record the incident/change reference, and confirm that old tokens receive HTTP 401. Do not use the runtime application credential for privileged account administration. Session revocation does not replace password reset, provider-grant revocation, malware containment or incident investigation.


## Liveness and readiness

- `GET /health/live` confirms only that the API process is running.
- `GET /health/ready` confirms PostgreSQL connectivity and, when `DOCUMENT_SCAN_REQUIRED=true`, ClamAV scanner availability using a harmless empty-stream protocol check.
- A readiness response of HTTP 503 with `documentScanner: unavailable` means the API must not receive production traffic for workflows requiring document scanning. Restore the scanner dependency; do not disable the scan requirement to make the check pass.
