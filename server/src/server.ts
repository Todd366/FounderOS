import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "./config.js";
import { pool, withTransaction } from "./db.js";

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: config.CORS_ORIGIN, credentials: false, methods: ["GET", "POST", "PATCH", "DELETE"] }));
app.use(express.json({ limit: "1mb", strict: true }));
app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));

type AuthRequest = Request & { userId?: string };
async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const token = req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return res.status(401).json({ error: "Authentication required" });
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(token, config.JWT_SECRET, { issuer: "founderos", audience: "founderos-api" }) as jwt.JwtPayload;
  } catch {
    return res.status(401).json({ error: "Invalid or expired session" });
  }
  if (typeof payload.sub !== "string") return res.status(401).json({ error: "Invalid session" });
  try {
    const active = await pool.query("SELECT 1 FROM users WHERE id=$1 AND disabled_at IS NULL", [payload.sub]);
    if (!active.rowCount) return res.status(401).json({ error: "Account unavailable" });
    req.userId = payload.sub;
    return next();
  } catch (error) {
    return next(error);
  }
}
function asyncRoute(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return (req: AuthRequest, res: Response, next: NextFunction) => { void fn(req, res).catch(next); };
}
const registerSchema = z.object({
  email: z.string().email().max(254).transform(v => v.trim().toLowerCase()),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(120),
});
const loginSchema = z.object({ email: z.string().email().max(254).transform(v => v.trim().toLowerCase()), password: z.string().min(1).max(128) });
const businessSchema = z.object({
  name: z.string().trim().min(2).max(180),
  legalName: z.string().trim().max(180).optional(),
  registrationNumber: z.string().trim().max(100).optional(),
  currency: z.enum(["BWP", "USD"]).default("BWP"),
  countryCode: z.string().length(2).default("BW"),
});

const transactionSchema = z.object({
  transactionType: z.enum(["income", "expense", "owner_drawing", "refund", "transfer"]),
  amount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, "Amount must be a decimal with up to two fractional digits").refine(value => /[1-9]/.test(value), "Amount must be greater than zero"),
  currency: z.enum(["BWP", "USD"]),
  occurredOn: z.string().date(),
  description: z.string().trim().min(2).max(500),
  sourceReference: z.string().trim().max(255).optional(),
});
const reviewSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  note: z.string().trim().max(500).optional(),
});


function issueToken(userId: string) {
  return jwt.sign({}, config.JWT_SECRET, { subject: userId, expiresIn: "8h", issuer: "founderos", audience: "founderos-api" });
}

app.get("/health/live", (_req, res) => res.json({ status: "ok" }));
app.get("/health/ready", asyncRoute(async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "ready", database: "connected" });
}));

app.post("/api/auth/register", rateLimit({ windowMs: 60_000, limit: 5 }), asyncRoute(async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid registration details", issues: parsed.error.flatten() });
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  try {
    const result = await pool.query(
      "INSERT INTO users (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id,email,display_name,created_at",
      [parsed.data.email, parsed.data.displayName, passwordHash],
    );
    const user = result.rows[0];
    return res.status(201).json({ user, token: issueToken(user.id) });
  } catch (error: unknown) {
    if ((error as { code?: string }).code === "23505") return res.status(409).json({ error: "An account with that email already exists" });
    throw error;
  }
}));

app.post("/api/auth/login", rateLimit({ windowMs: 60_000, limit: 10 }), asyncRoute(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid login details" });
  const result = await pool.query("SELECT id,email,display_name,password_hash,disabled_at FROM users WHERE email=$1", [parsed.data.email]);
  const user = result.rows[0];
  if (!user || user.disabled_at || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    return res.status(401).json({ error: "Email or password is incorrect" });
  }
  return res.json({ user: { id: user.id, email: user.email, display_name: user.display_name }, token: issueToken(user.id) });
}));

app.get("/api/auth/me", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query("SELECT id,email,display_name,created_at FROM users WHERE id=$1 AND disabled_at IS NULL", [req.userId]);
  if (!result.rowCount) return res.status(401).json({ error: "Account unavailable" });
  return res.json({ user: result.rows[0] });
}));

app.get("/api/businesses", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT b.id,b.name,b.legal_name,b.registration_number,b.currency,b.country_code,b.status,m.role,m.created_at
     FROM businesses b JOIN business_memberships m ON m.business_id=b.id
     WHERE m.user_id=$1 ORDER BY b.created_at DESC`,
    [req.userId],
  );
  return res.json({ businesses: result.rows });
}));


app.get("/api/businesses/:businessId/transactions", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  const transactions = await withTransaction(async client => {
    const membership = await client.query(
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 FOR SHARE",
      [req.userId, businessId.data],
    );
    if (!membership.rowCount) return null;
    const result = await client.query(
      `SELECT id,transaction_type,amount,currency,occurred_on,description,source,source_reference,review_status,reviewed_by,reviewed_at,review_note,created_at
       FROM financial_transactions WHERE business_id=$1 ORDER BY occurred_on DESC,created_at DESC LIMIT 250`,
      [businessId.data],
    );
    return result.rows;
  });
  if (!transactions) return res.status(404).json({ error: "Business not found" });
  return res.json({ transactions });
}));


app.patch("/api/businesses/:businessId/transactions/:transactionId/review", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const transactionId = z.string().uuid().safeParse(req.params.transactionId);
  const parsed = reviewSchema.safeParse(req.body);
  if (!businessId.success || !transactionId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid review decision", issues: parsed.error.flatten() });
  const reviewed = await withTransaction(async client => {
    const membership = await client.query(
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 FOR SHARE",
      [req.userId, businessId.data],
    );
    if (!membership.rowCount || !["owner", "admin", "finance"].includes(membership.rows[0].role)) return { kind: "not_allowed" as const };
    const current = await client.query(
      "SELECT id,review_status FROM financial_transactions WHERE id=$1 AND business_id=$2 FOR UPDATE",
      [transactionId.data, businessId.data],
    );
    if (!current.rowCount) return { kind: "not_found" as const };
    if (current.rows[0].review_status !== "needs_review") return { kind: "already_reviewed" as const };
    const result = await client.query(
      `UPDATE financial_transactions
       SET review_status=$1,reviewed_by=$2,reviewed_at=now(),review_note=$3
       WHERE id=$4 AND business_id=$5
       RETURNING id,transaction_type,amount,currency,occurred_on,description,review_status,reviewed_by,reviewed_at,review_note`,
      [parsed.data.decision, req.userId, parsed.data.note ?? null, transactionId.data, businessId.data],
    );
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,$3,'financial_transaction',$4,$5)",
      [businessId.data, req.userId, "transaction." + parsed.data.decision, transactionId.data, JSON.stringify({ note: parsed.data.note ?? null })],
    );
    return { kind: "ok" as const, transaction: result.rows[0] };
  });
  if (reviewed.kind === "not_allowed") return res.status(404).json({ error: "Business not found" });
  if (reviewed.kind === "not_found") return res.status(404).json({ error: "Transaction not found" });
  if (reviewed.kind === "already_reviewed") return res.status(409).json({ error: "Transaction has already been reviewed" });
  return res.json({ transaction: reviewed.transaction });
}));

app.post("/api/businesses/:businessId/transactions", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = transactionSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid transaction details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const membership = await client.query(
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 FOR SHARE",
      [req.userId, businessId.data],
    );
    if (!membership.rowCount || !["owner", "admin", "finance"].includes(membership.rows[0].role)) return null;
    const result = await client.query(
      `INSERT INTO financial_transactions
       (business_id,transaction_type,amount,currency,occurred_on,description,source,source_reference,review_status,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'manual',$7,'needs_review',$8)
       RETURNING id,transaction_type,amount,currency,occurred_on,description,source,source_reference,review_status,created_at`,
      [businessId.data, parsed.data.transactionType, parsed.data.amount, parsed.data.currency, parsed.data.occurredOn, parsed.data.description, parsed.data.sourceReference ?? null, req.userId],
    );
    const transaction = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'transaction.created','financial_transaction',$3,$4)",
      [businessId.data, req.userId, transaction.id, JSON.stringify({ amount: transaction.amount, currency: transaction.currency, review_status: transaction.review_status })],
    );
    return transaction;
  });
  if (!created) return res.status(404).json({ error: "Business not found" });
  return res.status(201).json({ transaction: created });
}));

app.post("/api/businesses", requireAuth, asyncRoute(async (req, res) => {
  const parsed = businessSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid business details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const result = await client.query(
      "INSERT INTO businesses (name,legal_name,registration_number,currency,country_code,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
      [parsed.data.name, parsed.data.legalName ?? null, parsed.data.registrationNumber ?? null, parsed.data.currency, parsed.data.countryCode, req.userId],
    );
    const business = result.rows[0];
    await client.query("INSERT INTO business_memberships (business_id,user_id,role) VALUES ($1,$2,'owner')", [business.id, req.userId]);
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'business.created','business',$1,$3)",
      [business.id, req.userId, JSON.stringify({ name: business.name })],
    );
    return business;
  });
  return res.status(201).json({ business: created });
}));

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled request error", error);
  return res.status(500).json({ error: "Internal server error" });
});

app.listen(config.PORT, () => {
  console.log(`FounderOS API listening on port ${config.PORT}`);
});
