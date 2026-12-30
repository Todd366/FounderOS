# FounderOS security model (initial)

## Trust boundaries

- Browser-local UI: the current `index.html` operates without login and stores records in localStorage and document blobs in IndexedDB. This is device/browser-scoped convenience storage, not an identity or authorization boundary; it is not encrypted by FounderOS, is accessible to same-origin JavaScript, and can be lost when browser data is cleared. Do not use it for confidential records or treat it as an off-device backup.
- API adapter: `founderos-api.js` retains short-lived bearer-token handling in sessionStorage, but the current main page does not load this adapter. Its security properties apply only when the authenticated API workflow is explicitly connected.
- API: validates input, authenticates users, checks business membership, and owns authorization decisions when called directly or through an authenticated client.
- API: validates input, authenticates users, checks business membership, and owns authorization decisions.
- PostgreSQL: durable system of record. Business-owned data carries a business identifier and is accessed only through authorized membership.
- Document volume: private Docker-managed persistent storage outside the public web root; downloads are streamed only after business-membership authorization.
- Mail providers: external sources. Treat message bodies, attachments, sender labels and URLs as untrusted input.

## Initial controls in the API foundation

The following controls describe the separately implemented server API. They do not mean that the current browser-local UI is authenticated or connected to that API.

- Helmet security headers; explicit CORS origin; JSON body size limit.
- Rate limiting on general API traffic and stricter authentication endpoints.
- Password hashing using bcrypt cost 12; authenticated password changes verify the current password and revoke all active sessions after updating the verifier.
- JWT bearer sessions with issuer, audience, eight-hour expiry and a database-backed session version; sign-out revokes all active sessions for the account. The browser keeps the token in sessionStorage rather than persistent localStorage.
- Environment validation; no default production signing key.
- Parameterized SQL and membership-scoped business operations.
- Separate PostgreSQL runtime and migration credentials in the Docker setup; the runtime role has no schema-creation privileges and cannot update/delete audit events or access the migration ledger.
- Transactional creation of a business, owner membership and audit event.
- Invitation tokens use 256-bit random values; only SHA-256 hashes are persisted, with seven-day expiry, signed-in email matching and role restrictions.
- Zod 4.6.7 is used to address the high-severity constrained-collection validation advisory found during dependency audit; CI now fails on high/critical npm audit findings.
- Document uploads use a MIME allowlist, content-signature checks, size limits, server-generated opaque storage keys, SHA-256 checksums and immutable version records.
- Docker Compose requires ClamAV scanning and fails closed if the scanner is unavailable or reports an infection; document verification is blocked until a required scan is clean.

## Required before production

- Add MFA or passkeys, refresh-session rotation, email-based account recovery and verified email.
- Replace manual invitation token delivery with a controlled email workflow only after domain ownership, provider scopes and delivery security are configured.
- Continue tightening table-level runtime grants and add PostgreSQL row-level security as defense in depth; test cross-business IDOR attempts.
- Add database row-level security as defense in depth and ensure connection-pool context cannot leak between requests.
- Encrypt OAuth credentials with envelope encryption/KMS, document key rotation, and never log secrets.
- Before production, choose and document a hardened session model. Prefer secure, HttpOnly, SameSite cookies with CSRF protection where the deployment topology supports them; otherwise enforce a strict CSP, output encoding, dependency controls and XSS testing for bearer-token sessions.
- Move document files to managed private object storage with KMS-backed encryption, lifecycle controls, off-site backups and tested disaster recovery.
- Add content-disarm/reconstruction where appropriate, scanner signature update monitoring, quarantine/incident workflows and file-volume restore tests.
- Add immutable audit retention, tamper-evidence, security monitoring, dependency scanning and incident procedures.
- Add CSP and browser security headers to the static frontend; the current HTML contains inline scripts and event handlers, so CSP must be introduced with a deliberate migration rather than an unsafe blanket policy.
- Conduct independent security review and restore tests.

## Operational rule

A successful build or health check does not constitute a security certification, legal compliance finding, or production approval.
