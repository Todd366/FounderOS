# FounderOS financial evidence and approval control policy

**Status:** Proposed operating policy; subject to qualified accounting, tax and legal review.  
**Scope:** Financial transactions, invoices, payment allocations, document evidence and management reporting.

## 1. Control objectives

- Preserve reliable source evidence.
- Separate reported activity from verified activity.
- Prevent duplicate payment allocation and invoice over-settlement.
- Maintain a traceable review history.
- Keep operating expenses, income and owner drawings distinct.
- Prevent unsupported exchange-rate assumptions.
- Make management totals reproducible and clearly qualified.

## 2. Financial record lifecycle

1. **Capture:** A user records an income, expense or owner-drawing transaction with amount, currency, date, description and source reference where available.
2. **Pending review:** New transactions enter needs_review. They are excluded from verified expense and income totals.
3. **Review:** An authorized reviewer compares the record to appropriate source evidence and records a meaningful review note.
4. **Decision:** The reviewer marks the transaction verified or rejected. The API records the reviewer and decision time.
5. **Allocation:** A payment may be applied to an invoice only when verified income evidence matches the business, currency and exact amount.
6. **Reconciliation:** A qualified finance operator reconciles records to bank, cash, payment-provider and accounting evidence outside the current automated workflow until dedicated reconciliation functionality is approved.

## 3. Invoice and payment controls

- Invoice amounts are stored as decimal values; API inputs are decimal strings.
- Payment currency must equal invoice currency.
- Payment cannot exceed the remaining invoice balance.
- Each verified income evidence transaction can be allocated once.
- A partial payment changes the invoice to partially paid; full settlement changes it to paid.
- An email alert or invoice status alone is not independent proof that funds settled.
- Voiding unpaid issued/overdue invoices with a reason and append-only audit event is implemented in the server API. Credit notes, refunds, chargebacks and formal receivables aging still require dedicated controlled workflows.

## 4. Expense and owner-drawing controls

- Business expenses and owner drawings are distinct transaction types.
- Pending and rejected expenses do not enter verified expense totals.
- Owner drawings must not be classified as operating expenses.
- Corrections must preserve original records and the reason for the correction. A formal reversal/adjustment workflow remains to be implemented.

## 5. Currency and tax controls

- No automatic live foreign-exchange rate is assumed.
- Cross-currency reporting is disabled until a user explicitly configures a manual conversion rate.
- Manual rates must record source, effective date, currency pair, reviewer and approval before formal use. The current preference field does not yet preserve this complete rate provenance.
- Tax reserve calculations are management estimates only.
- VAT, income tax, withholding tax and statutory reporting must be reviewed against current Botswana requirements by a qualified professional.
- Never treat a dashboard estimate as a tax return, statutory financial statement or audited account.

## 6. Audit and segregation of duties

The API records audit events for supported business and financial actions. Audit events are protected from application-role update/delete operations and are readable by owner/admin through the current audit endpoint.

Current limitation: the same authorized person may create and verify records. Maker-checker separation is not enforced. Production finance use requires independent approval controls or a documented compensating control, plus review of audit retention and tamper evidence.

## 7. Role requirements

- Owner/admin: business administration and controlled finance actions.
- Finance: financial transaction creation/review and invoice settlement.
- Operator: operational records, not financial approval.
- Viewer: read-only access.
- No shared user accounts.

## 8. Reporting qualifications

Management reports must disclose:
- Reporting period and data extraction time.
- Business and currency scope.
- Whether amounts are pending, verified, paid or outstanding.
- FX rate and source where conversion is used.
- Exclusions, missing evidence and unresolved exceptions.
- Whether figures are estimates or reviewed accounting outputs.

The current dashboard is an operational management view, not an accounting system certification or independent audit.

## 9. Exceptions and escalation

Escalate duplicate evidence, mismatched amounts/currencies, suspicious documents, unauthorized access, missing bank confirmation and unexplained reconciliation differences. Preserve the evidence and audit trail; do not silently overwrite or delete records.

## 10. Required approval

Before live finance use, obtain sign-off from the business owner, qualified accountant/finance lead, tax adviser where applicable, security owner and legal reviewer. Record policy version, approver, date and review cycle.
