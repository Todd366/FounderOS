# FounderOS access-control matrix

**Status:** Controlled design reference; verify against the current API before each release.  
**Scope:** Authenticated business and founder-workspace API.

## Role definitions

- **Owner:** Accountable business principal. Full business administration and release-critical controls.
- **Admin:** Delegated business administrator. May manage business records and invitations.
- **Finance:** Authorized financial operator/reviewer. Financial records, settlement evidence and document verification.
- **Operator:** Authorized operational contributor. Routine client, project, task, calendar and document administration.
- **Viewer:** Read-only business participant.
- **Personal owner:** The authenticated user who owns a personal task, event or preference record.

## Business-scoped permissions

| Capability | Owner | Admin | Finance | Operator | Viewer |
|---|---:|---:|---:|---:|---:|
| Read business profile | Yes | Yes | Yes | Yes | Yes |
| Create/update business profile | Yes | Yes | No | No | No |
| List members | Yes | Yes | No | No | No |
| Create/revoke invitations | Yes | Yes | No | No | No |
| Read clients/projects | Yes | Yes | Yes | Yes | Yes |
| Create clients/projects | Yes | Yes | No | Yes | No |
| Delete unreferenced clients/projects | Yes | Yes | No | Yes* | No |
| Read invoices/payments/transactions | Yes | Yes | Yes | Yes** | Yes |
| Create invoices/payments/transactions | Yes | Yes | Yes | No | No |
| Review financial transactions | Yes | Yes | Yes | No | No |
| Read audit register | Yes | Yes | No | No | No |
| Read documents/download versions | Yes | Yes | Yes | Yes | Yes |
| Upload document/new version | Yes | Yes | No | Yes | No |
| Update document metadata | Yes | Yes | No | Yes | No |
| Verify/reject documents | Yes | Yes | Yes | No | No |
| Archive documents | Yes | Yes | No | No | No |
| Configure document requirements | Yes | Yes | No | Yes | No |
| Create/update business tasks | Yes | Yes | No | Yes | No |
| Create/update business calendar events | Yes | Yes | No | Yes | No |

* Client deletion is rejected while the client is referenced by a project or invoice.  
** Verify the exact transaction read policy in the current route implementation before granting finance-only confidentiality requirements; the current API permits business members to read financial registers.

## Founder-level permissions

| Resource | Access rule |
|---|---|
| Personal tasks | Owner only |
| Personal calendar events | Creator only |
| Founder preferences | Authenticated account owner |
| Session | Eight-hour bearer token; account active state checked on authenticated requests |

## Enforcement controls

1. Every business-scoped request must resolve the authenticated user and business membership.
2. Tenant misses return a non-disclosing not-found response.
3. Database foreign keys enforce same-business relationships for supported entities.
4. Financial write routes require owner/admin/finance.
5. Document download requires current business membership; storage keys are never client-selected.
6. Document verification requires owner/admin/finance and a review note.
7. Audit events are protected from application-role update/delete operations; only owner/admin can read the audit register through the current API.

## Known authorization gaps

- No MFA, email verification or email-based password recovery.
- Membership role changes and reasoned member removal are implemented in the API; verify their route-level tests before release.
- No complete PostgreSQL row-level security policy set.
- No independent authorization penetration test.
- No enforced maker-checker separation between the person who creates and the person who approves a financial or document record.
- The API bearer token is stored in browser sessionStorage and remains accessible to same-origin JavaScript.

**Release rule:** This matrix is a design and test reference, not proof of certification. Reconcile it against route-level tests and a security review before production approval.
