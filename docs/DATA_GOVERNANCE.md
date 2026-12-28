# FounderOS data governance and privacy control framework

**Status:** Proposed controlled policy template — not approved for external or statutory use.  
**Policy owner:** To be assigned by the FounderOS business owner.  
**Approval required:** Legal/privacy, information security and business leadership.

## 1. Purpose and governing principles

FounderOS handles business identity, corporate records, financial evidence, operational information and user account data. Data processing must be lawful, purpose-limited, proportionate, secure, traceable and subject to defined retention.

This document establishes the controls that must be approved before production onboarding. It does not claim compliance with any law, standard or certification.

## 2. Information classification

| Class | Examples | Minimum handling |
|---|---|---|
| Public | Approved public company profile and published contact information | Publication approval; accuracy review |
| Internal | Tasks, project status, internal operating notes | Authenticated access; least privilege |
| Confidential | Client contacts, contracts, employee records, commercial plans | Business membership controls; restricted sharing; approved retention |
| Restricted | Financial source evidence, bank-related records, identity documents, credentials, security logs | Need-to-know access; strong authentication; encryption; audit; retention and disposal controls |

Classification is assigned by the data owner. A document's presence in FounderOS does not automatically authorize its collection or processing.

## 3. Data ownership and accountability

- **Business owner:** Determines purposes, access, retention and authorized business participants.
- **System owner:** Maintains service availability, secure configuration, change control and technical records.
- **Security owner:** Approves security controls, incident handling and risk acceptance.
- **Privacy/legal reviewer:** Determines lawful basis, notices, data-subject processes, cross-border transfers and contractual obligations.
- **Finance reviewer:** Approves financial evidence handling, accounting treatment and reconciliation controls.

Named role-holders, deputies and escalation contacts must be recorded before production.

## 4. Collection and use limitations

1. Collect only fields required for a documented business purpose.
2. Do not upload personal, employee, customer, identity or financial records without an approved purpose and authority.
3. Do not use email notification content as independent proof of payment settlement.
4. Do not infer consent or legal authority from a user's ability to upload a file.
5. Keep development, test and production data separate. Use synthetic data in CI.
6. Do not copy production records into issue trackers, logs or development environments.

## 5. Access and identity

- Grant access through named accounts and business membership.
- Use least privilege and remove access promptly when roles change or a participant leaves.
- Require MFA, email verification, secure recovery and session revocation before production approval.
- Review privileged memberships periodically and retain evidence of each review.
- Do not share accounts or credentials.
- Maintain a separate break-glass process with monitoring and post-use review.

The current implementation provides password hashing, bearer authentication, eight-hour token expiry and business membership checks. MFA, recovery, revocation and full row-level security remain open.

## 6. Retention and disposal

No statutory or contractual retention period is assumed by this template. Before production, approve a retention schedule for:

- Account and authentication records.
- Corporate identity and registration documents.
- Client and supplier records.
- Financial source evidence and accounting records.
- Employee and contractor information.
- Audit and security logs.
- Backups, archived documents and deleted-account data.

For every category, specify the legal/contractual basis, retention trigger, minimum and maximum period, legal-hold process, deletion method, backup expiry behavior and accountable owner. Preserve financial evidence and audit history where legally required; do not retain all data indefinitely by default.

## 7. Storage, transfer and location

- Use private storage and encrypted transport.
- Define database, file-storage and backup regions before production.
- Review subprocessors, data-processing agreements and cross-border transfer requirements.
- Keep uploaded files outside public web roots.
- Maintain independent encrypted backups and test restoration.
- Do not assume a Docker volume is encrypted at rest or geographically resilient.

Current implementation: private Docker document volume, generated storage keys, SHA-256 checksums, immutable versions and ClamAV scanning in the Compose deployment. Managed object storage, key management, off-site backups and production restore validation remain outstanding.

## 8. Data-subject and customer requests

Before production, define verified workflows for access, correction, export, restriction, objection, deletion and complaints where applicable. Requests must be identity-verified, scoped, assigned, tracked, completed within applicable deadlines and retained as evidence.

Do not promise deletion of legally required accounting records or immutable audit history without legal review.

## 9. Incident and breach management

Maintain a documented process for detection, triage, containment, evidence preservation, risk assessment, notification decisions, remediation and post-incident review. Define severity levels, response times, escalation contacts and applicable notification deadlines with legal counsel.

## 10. Approval record

Production approval requires named sign-off by the business owner, privacy/legal reviewer, security owner, finance owner and operations owner. Record approval date, policy version, exceptions, expiry dates and review date.

**Review cadence:** At least annually and after material changes to data types, jurisdictions, providers, architecture or legal obligations.
