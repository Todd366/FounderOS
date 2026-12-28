# FounderOS security model (initial)

## Trust boundaries

- Browser: untrusted client. Never store provider refresh tokens, signing secrets, or privileged credentials here.
- API: validates input, authenticates users, checks business membership, and owns authorization decisions.
- PostgreSQL: durable system of record. Business-owned data carries a business identifier and is accessed only through authorized membership.
- Object storage: private by default; access through short-lived authorized download links only.
- Mail providers: external sources. Treat message bodies, attachments, sender labels and URLs as untrusted input.

## Initial controls in the API foundation

- Helmet security headers; explicit CORS origin; JSON body size limit.
- Rate limiting on general API traffic and stricter authentication endpoints.
- Password hashing using bcrypt cost 12.
- JWT bearer sessions with issuer, audience and eight-hour expiry.
- Environment validation; no default production signing key.
- Parameterized SQL and membership-scoped business operations.
- Separate PostgreSQL runtime and migration credentials in the Docker setup; the runtime role has no schema-creation privileges and cannot update/delete audit events or access the migration ledger.
- Transactional creation of a business, owner membership and audit event.
- Invitation tokens use 256-bit random values; only SHA-256 hashes are persisted, with seven-day expiry, signed-in email matching and role restrictions.
- Zod 4.6.7 is used to address the high-severity constrained-collection validation advisory found during dependency audit; CI now fails on high/critical npm audit findings.

## Required before production

- Add MFA or passkeys, refresh-session rotation, session revocation, account recovery and verified email.
- Replace manual invitation token delivery with a controlled email workflow only after domain ownership, provider scopes and delivery security are configured.
- Continue tightening table-level runtime grants and add PostgreSQL row-level security as defense in depth; test cross-business IDOR attempts.
- Add database row-level security as defense in depth and ensure connection-pool context cannot leak between requests.
- Encrypt OAuth credentials with envelope encryption/KMS, document key rotation, and never log secrets.
- Implement CSRF protections if cookie sessions are introduced; use secure, HttpOnly, SameSite cookies.
- Add upload size/type allowlists, malware scanning, content-disarm/reconstruction where appropriate, and private object storage.
- Add immutable audit retention, tamper-evidence, security monitoring, dependency scanning and incident procedures.
- Conduct independent security review and restore tests.

## Operational rule

A successful build or health check does not constitute a security certification, legal compliance finding, or production approval.
