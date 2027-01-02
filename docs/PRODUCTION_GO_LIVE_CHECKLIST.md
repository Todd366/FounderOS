# FounderOS production go-live checklist

**Status:** Release gate template — no production approval is implied by repository CI.  
**Release owner:** To be assigned.  
**Target environment:** To be named and independently verified.

A release is **NO-GO** while any mandatory control is incomplete, untested or lacks an accountable sign-off.

## 1. Application and user acceptance

- [ ] Core business flows tested in supported desktop and mobile browsers.
- [ ] Keyboard navigation, focus order, labels, contrast and screen-reader behavior reviewed.
- [ ] Authentication, sign-out, expired session and disabled-account flows tested.
- [ ] Multi-business switching and tenant isolation tested with adversarial accounts.
- [ ] Browser-local/server workspace switching tested; confirm no automatic migration, overwrite or cross-store data merge.
- [ ] Invoice numbering tested for company/client initials, sequential uniqueness and concurrent creation.
- [ ] Invoice edits, reason capture, audit history, paid/partially-paid locks, payment receipts and supporting PDF attachments tested.
- [ ] Document upload, download, archive and historical version retrieval tested.
- [ ] Error, timeout, retry, duplicate-submit and offline behavior tested.
- [ ] Legacy browser data migration and recovery plan approved.

## 2. Identity and security

- [ ] MFA and secure account recovery implemented.
- [ ] Server-side session revocation is integration-tested; email verification remains outstanding.
- [ ] Production session model approved; browser token exposure and XSS risks addressed.
- [ ] Strict Content Security Policy and security headers deployed.
- [ ] PostgreSQL row-level security implemented and tested as defense in depth.
- [ ] Independent penetration test and remediation completed.
- [ ] Dependency, container and secret scans reviewed.
- [ ] Privileged access and break-glass procedures approved.
- [ ] Maker-checker controls and privileged audit review approved.

## 3. Data and documents

- [ ] Production database and managed private object storage provisioned in approved regions.
- [ ] Encryption at rest and in transit verified; key ownership and rotation documented.
- [ ] Malware scanner signatures, health, fail-closed behavior and incident handling verified.
- [ ] Document retention, legal hold, archival and disposal rules approved.
- [ ] Existing browser-local documents migrated or explicitly excluded with user acceptance.
- [ ] Database and document-volume backups encrypted and stored off-site.
- [ ] Production database and file-volume restore rehearsals passed against defined RPO/RTO.
- [ ] Data-processing agreements, privacy notices and subprocessor review approved.

## 4. Finance and compliance

- [ ] Financial transaction and invoice workflows reviewed by a qualified accountant.
- [ ] Payment evidence allocation, refunds, reversals, credit notes and voids tested.
- [ ] Maker-checker separation or formally approved compensating controls implemented.
- [ ] FX provenance and rate approval workflow implemented.
- [ ] Botswana tax and statutory reporting treatment reviewed by qualified advisers.
- [ ] Record retention and data-subject processes approved by legal/privacy.
- [ ] Management reports clearly distinguished from statutory/audited outputs.

## 5. Operations and resilience

- [ ] Production API deployed behind HTTPS and approved network controls.
- [ ] Production secrets stored in an approved secret manager.
- [ ] Database connection, pool limits, migrations and rollback procedure verified.
- [ ] Centralized structured logs, metrics, tracing and alerting active.
- [ ] Incident response, escalation contacts and on-call coverage assigned.
- [ ] Database and document storage capacity/retention alerts active.
- [ ] Restore, rollback and disaster-recovery exercises completed.
- [ ] Service-level objectives and support ownership approved.

## 6. Release evidence

| Evidence | Link/reference | Owner | Status |
|---|---|---|---|
| CI run and artifact digest |  | Engineering | Pending |
| Browser acceptance report |  | Product | Pending |
| Penetration-test report |  | Security | Pending |
| Database restore report |  | Operations | Pending |
| Document-volume restore report |  | Operations | Pending |
| Privacy/legal approval |  | Legal/privacy | Pending |
| Accounting/tax review |  | Finance | Pending |
| Incident-response readiness |  | Operations/security | Pending |

## 7. Required sign-offs

| Role | Approver | Decision | Date |
|---|---|---|---|
| Business/product owner |  | Pending |  |
| Engineering owner |  | Pending |  |
| Security owner |  | Pending |  |
| Operations owner |  | Pending |  |
| Finance/accounting reviewer |  | Pending |  |
| Legal/privacy reviewer |  | Pending |  |

**Release decision:** NO-GO until all mandatory items are completed, evidence is attached, exceptions are formally risk-accepted by authorized owners, and all required sign-offs are recorded.
