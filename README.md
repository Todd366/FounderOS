# FounderOS — Email Transaction Tracker

A multi-business operations foundation with Gmail + Outlook mailbox connections and automatic transaction extraction.

prototype stage

## Stack
- React + TypeScript + Vite frontend
- Node.js + TypeScript + Express API
- PostgreSQL
- Gmail API (Google OAuth) and Microsoft Graph (Microsoft OAuth)
- AES-256-GCM encrypted OAuth refresh tokens
- Background mailbox synchronization and idempotent transaction ingestion

## Requirements
- Node.js 20+
- PostgreSQL 14+
- Google Cloud OAuth app with Gmail API enabled
- Microsoft Entra app with delegated Microsoft Graph Mail.Read + offline_access
- HTTPS public callback URLs in deployed environments

## Setup
1. Copy `.env.example` to `.env` and fill every required secret.
2. Create a PostgreSQL database and run `npm run db:migrate`.
3. Install dependencies: `npm install`.
4. Start API + worker + frontend: `npm run dev`.

The API listens on `http://localhost:4000`; Vite runs on `http://localhost:5173`.

## OAuth setup
Google:
- Authorized redirect URI: `http://localhost:4000/api/email/oauth/google/callback`
- Enable Gmail API.
- Use OAuth scopes configured in `GOOGLE_SCOPES`.

Microsoft:
- Redirect URI: `http://localhost:4000/api/email/oauth/microsoft/callback`
- Add delegated Graph permissions `Mail.Read`, `User.Read`, `offline_access`.
- Set supported account types to the audience you intend to serve.

Set `APP_URL` and `API_URL` to HTTPS origins in production.

## First use
1. Register a FounderOS user.
2. Create/select a business.
3. Connect Gmail or Outlook from that business's Email Connections page.
4. Run sync or wait for the worker.
5. Review extracted transactions on the Transactions page.

## Important operating limits
- Email is evidence of a reported payment, not independent proof of bank settlement.
- Extraction is rule-based and conservative. It records an email as `needs_review` if it cannot confidently classify it.
- Provider APIs have quotas and message formats vary. Test with real sample notifications before relying on financial reports.
- The default worker polls connected mailboxes every 5 minutes. Tune `SYNC_INTERVAL_MS`.
- The app does not automatically send, delete, archive, or modify email.
- Attachments are not downloaded in this initial version. PDF/image OCR is an extension point.
- This is a deployable starter codebase, not a certified accounting system. Review security, legal/privacy obligations, backups, monitoring, and provider verification before production use.

## Security notes
- Never expose OAuth client secrets, JWT secrets, or `TOKEN_ENCRYPTION_KEY` to the frontend.
- `TOKEN_ENCRYPTION_KEY` must be exactly 32 bytes encoded as 64 hexadecimal characters.
- Use a dedicated production secret manager and rotate keys with a migration plan.
- Use HTTPS, strict CORS, database backups, rate limits, and least-privilege OAuth scopes.
- Every business-owned row is scoped by `business_id`; API routes verify membership before access.
