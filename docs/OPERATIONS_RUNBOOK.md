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
pg_dump --format=custom --no-owner "$DATABASE_URL" > "founderos-$(date -u +%Y%m%dT%H%M%SZ).dump"
~~~

Store backups encrypted, access-controlled and outside the production database account. Define retention only after legal, contractual and operational review.

CI now performs a PostgreSQL custom-format dump and restores it into a separate database as a repeatable migration/backup smoke test. This does not replace a production restore rehearsal, RPO/RTO measurement or off-site backup validation.

Restore rehearsals must use a separate empty database:

~~~bash
createdb founderos_restore_test
pg_restore --no-owner --dbname="postgresql://USER:PASSWORD@HOST/founderos_restore_test" backup.dump
~~~

After restore, verify migration versions, row counts, representative business isolation, document metadata, audit continuity and financial totals. Record the result and recovery time. Never test restoration over the live production database.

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
