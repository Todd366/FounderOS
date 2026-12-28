import express, { type NextFunction, type Request, type Response } from "express";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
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
  status: z.enum(["active","planning","paused","closed"]).default("active"),
  businessType: z.string().trim().min(2).max(100).default("Other"),
  legalStructure: z.string().trim().min(2).max(80).default("Other"),
  email: z.string().email().max(254).optional().or(z.literal("")),
  phone: z.string().trim().max(50).optional(),
  vatRegistered: z.boolean().default(false),
  vatRate: z.number().min(0).max(100).default(14),
  incomeTaxRate: z.number().min(0).max(100).default(10),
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

const clientSchema = z.object({
  name: z.string().trim().min(2).max(180),
  email: z.string().email().max(254).optional(),
  phone: z.string().trim().max(50).optional(),
  contactLabel: z.string().trim().max(254).optional(),
  relationship: z.string().trim().max(240).optional(),
});
const projectSchema = z.object({
  name: z.string().trim().min(2).max(180),
  clientId: z.string().uuid().optional(),
  status: z.enum(["planning", "active", "on_hold", "completed", "cancelled"]).default("planning"),
  dueDate: z.string().date().optional(),
  clientLabel: z.string().trim().max(180).optional(),
});
const invoiceSchema = z.object({
  invoiceNumber: z.string().trim().min(1).max(80),
  clientId: z.string().uuid().optional(),
  currency: z.enum(["BWP", "USD"]),
  subtotal: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).refine(value => /[1-9]/.test(value), "Subtotal must be greater than zero"),
  taxAmount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).default("0"),
  issuedOn: z.string().date(),
  dueOn: z.string().date().optional(),
  clientName: z.string().trim().max(180).optional(),
  description: z.string().trim().max(500).optional(),
  vatApplicable: z.boolean().default(false),
  status: z.enum(["issued","overdue"]).default("issued"),
}).refine(data => !data.dueOn || data.dueOn >= data.issuedOn, {
  path: ["dueOn"],
  message: "Due date cannot be before the issue date",
});
const paymentSchema = z.object({
  amount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).refine(value => /[1-9]/.test(value), "Payment must be greater than zero"),
  currency: z.enum(["BWP", "USD"]),
  paidOn: z.string().date(),
  paymentReference: z.string().trim().max(255).optional(),
  evidenceTransactionId: z.string().uuid(),
});
const invitationSchema = z.object({
  email: z.string().email().max(254).transform(value => value.trim().toLowerCase()),
  role: z.enum(["admin", "finance", "operator", "viewer"]),
});
const acceptInvitationSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/i),
});
const taskSchema = z.object({
  workspace: z.enum(["business","personal"]),
  businessId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(240),
  category: z.string().trim().min(1).max(80).default("Business"),
  priority: z.enum(["Normal","High","Urgent"]).default("Normal"),
  dueDate: z.string().date().optional(),
}).refine(value => value.workspace === "personal" ? !value.businessId : Boolean(value.businessId), { path: ["businessId"], message: "Business tasks require a business; personal tasks cannot be assigned to one" });
const taskUpdateSchema = z.object({ isDone: z.boolean() });
const eventSchema = z.object({
  title: z.string().trim().min(1).max(240),
  category: z.string().trim().min(1).max(80).default("Personal"),
  businessId: z.string().uuid().optional(),
  day: z.enum(["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]),
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
}).refine(value => value.end > value.start, { path: ["end"], message: "End time must be after start time" });
const preferencesSchema = z.object({
  founderName: z.string().trim().max(120).optional(),
  defaultCurrency: z.enum(["BWP","USD"]).optional(),
  exchangeRate: z.number().positive().max(100000).optional(),
}).strict();
const optionalDateQuery = z.preprocess(value => value === "" ? undefined : value, z.string().date().optional());
const optionalTextQuery = (max: number) => z.preprocess(value => value === "" ? undefined : value, z.string().trim().max(max).optional());
const documentMetadataSchema = z.object({
  name: z.string().trim().min(1).max(240),
  category: z.enum(["Corporate & Legal","Financial Records","Operations","Human Resources","Sales & Marketing","Compliance & Governance","Assets & Intellectual Property","Email Financial Evidence"]),
  documentType: z.string().trim().min(1).max(120),
  issueDate: optionalDateQuery,
  expiryDate: optionalDateQuery,
  issuingAuthority: optionalTextQuery(180),
  status: z.enum(["active","draft","archived"]).default("active"),
  source: z.enum(["uploaded_file","email_evidence","generated_report","other"]).default("uploaded_file"),
  sourceProvider: z.enum(["gmail","outlook","other"]).optional(),
  extractionStatus: z.enum(["pending_review","extracted","verified","rejected","failed"]).optional(),
  sourceMessageId: optionalTextQuery(255),
  sourceEmailLink: z.preprocess(value => value === "" ? undefined : value, z.string().url().optional()),
  notes: optionalTextQuery(2000),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(["application/pdf","image/jpeg","image/png","image/webp","text/plain","text/csv"]),
}).refine(value => !value.issueDate || !value.expiryDate || value.expiryDate >= value.issueDate, { path:["expiryDate"], message:"Expiry date cannot precede issue date" });
const documentUpdateSchema = documentMetadataSchema.omit({ fileName: true, mimeType: true });
const documentVersionSchema = z.object({ fileName: z.string().trim().min(1).max(255), mimeType: z.enum(["application/pdf","image/jpeg","image/png","image/webp","text/plain","text/csv"]) });
const documentVerificationSchema = z.object({
  decision: z.enum(["verified","rejected"]),
  note: z.string().trim().min(5).max(500),
});
const documentRequirementsSchema = z.object({
  requirements: z.array(z.string().trim().min(1).max(180)).max(40),
}).strict();
;
function documentStoragePath(storageKey: string) {
  const root = resolve(config.DOCUMENT_STORAGE_DIR);
  const target = resolve(root, storageKey);
  if (!target.startsWith(root + sep)) throw new Error("Invalid document storage key");
  return target;
}
function validDocumentBytes(buffer: Buffer, mimeType: string) {
  if (mimeType === "application/pdf") return buffer.subarray(0,5).toString("ascii") === "%PDF-";
  if (mimeType === "image/png") return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mimeType === "image/jpeg") return buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  if (mimeType === "image/webp") return buffer.length >= 12 && buffer.subarray(0,4).toString("ascii") === "RIFF" && buffer.subarray(8,12).toString("ascii") === "WEBP";
  if (mimeType === "text/plain" || mimeType === "text/csv") return !buffer.includes(0) && !buffer.toString("utf8").includes("\uFFFD");
  return false;
}
async function persistDocumentFile(storageKey: string, buffer: Buffer) {
  const path = documentStoragePath(storageKey);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
}
async function removeDocumentFile(storageKey: string) {
  await unlink(documentStoragePath(storageKey)).catch(() => undefined);
}
async function membershipRole(client: import("pg").PoolClient, userId: string, businessId: string) {
  const result = await client.query(
    "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 FOR SHARE",
    [userId, businessId],
  );
  return result.rows[0]?.role as string | undefined;
}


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
    `SELECT b.id,b.name,b.legal_name,b.registration_number,b.currency,b.country_code,b.status,b.business_type,b.legal_structure,b.email,b.phone,b.vat_registered,b.vat_rate,b.income_tax_rate,m.role,m.created_at
     FROM businesses b JOIN business_memberships m ON m.business_id=b.id
     WHERE m.user_id=$1 ORDER BY b.created_at DESC`,
    [req.userId],
  );
  return res.json({ businesses: result.rows });
}));




app.get("/api/businesses/:businessId/audit-events", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!query.success) return res.status(400).json({ error: "Invalid audit query" });
  const events = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin"].includes(role)) return null;
    const result = await client.query(
      `SELECT e.id,e.event_type,e.entity_type,e.entity_id,e.actor_user_id,e.metadata,e.occurred_at,
              u.email AS actor_email,u.display_name AS actor_name
       FROM audit_events e LEFT JOIN users u ON u.id=e.actor_user_id
       WHERE e.business_id=$1 ORDER BY e.occurred_at DESC,e.id DESC LIMIT $2`,
      [businessId.data, query.data.limit],
    );
    return result.rows;
  });
  if (!events) return res.status(404).json({ error: "Business not found" });
  return res.json({ events });
}));

app.get("/api/businesses/:businessId/members", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  const members = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin"].includes(role)) return null;
    const result = await client.query(
      `SELECT u.id AS user_id,u.email,u.display_name,m.role,m.created_at AS joined_at
       FROM business_memberships m JOIN users u ON u.id=m.user_id
       WHERE m.business_id=$1 ORDER BY m.created_at`,
      [businessId.data],
    );
    return result.rows;
  });
  if (!members) return res.status(404).json({ error: "Business not found" });
  return res.json({ members });
}));

app.get("/api/businesses/:businessId/invitations", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  const invitations = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin"].includes(role)) return null;
    const result = await client.query(
      `SELECT id,email,role,expires_at,created_at
       FROM business_invitations
       WHERE business_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()
       ORDER BY created_at DESC`,
      [businessId.data],
    );
    return result.rows;
  });
  if (!invitations) return res.status(404).json({ error: "Business not found" });
  return res.json({ invitations });
}));

app.post("/api/businesses/:businessId/invitations", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = invitationSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid invitation details", issues: parsed.error.flatten() });
  const rawToken = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const result = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin"].includes(role) || (parsed.data.role === "admin" && role !== "owner")) return { kind: "not_allowed" as const };
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [businessId.data + ":" + parsed.data.email]);
    await client.query(
      "UPDATE business_invitations SET revoked_at=now() WHERE business_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=now()",
      [businessId.data, parsed.data.email],
    );
    const existingMember = await client.query(
      "SELECT 1 FROM business_memberships m JOIN users u ON u.id=m.user_id WHERE m.business_id=$1 AND lower(u.email)=$2",
      [businessId.data, parsed.data.email],
    );
    if (existingMember.rowCount) return { kind: "already_member" as const };
    const pending = await client.query(
      "SELECT 1 FROM business_invitations WHERE business_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()",
      [businessId.data, parsed.data.email],
    );
    if (pending.rowCount) return { kind: "pending" as const };
    const inserted = await client.query(
      `INSERT INTO business_invitations (business_id,email,role,token_hash,invited_by,expires_at)
       VALUES ($1,$2,$3,$4,$5,now()+interval '7 days')
       RETURNING id,email,role,expires_at,created_at`,
      [businessId.data, parsed.data.email, parsed.data.role, tokenHash, req.userId],
    );
    const invitation = inserted.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'member.invited','business_invitation',$3,$4)",
      [businessId.data, req.userId, invitation.id, JSON.stringify({ email: invitation.email, role: invitation.role, expires_at: invitation.expires_at })],
    );
    return { kind: "created" as const, invitation };
  });
  if (result.kind === "not_allowed") return res.status(404).json({ error: "Business not found" });
  if (result.kind === "already_member") return res.status(409).json({ error: "That account is already a member" });
  if (result.kind === "pending") return res.status(409).json({ error: "An active invitation already exists for that email" });
  return res.status(201).json({ invitation: result.invitation, inviteToken: rawToken, delivery: "manual_secure_delivery_required" });
}));

app.post("/api/invitations/accept", requireAuth, asyncRoute(async (req, res) => {
  const parsed = acceptInvitationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid invitation token" });
  const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
  const accepted = await withTransaction(async client => {
    const invitation = await client.query(
      `SELECT i.id,i.business_id,i.email,i.role,i.expires_at,u.email AS account_email
       FROM business_invitations i CROSS JOIN users u
       WHERE i.token_hash=$1 AND u.id=$2
       FOR UPDATE OF i`,
      [tokenHash, req.userId],
    );
    if (!invitation.rowCount) return { kind: "invalid" as const };
    const item = invitation.rows[0];
    if (item.email.toLowerCase() !== item.account_email.toLowerCase()) return { kind: "email_mismatch" as const };
    const active = await client.query(
      "SELECT accepted_at,revoked_at,expires_at FROM business_invitations WHERE id=$1",
      [item.id],
    );
    if (active.rows[0].accepted_at || active.rows[0].revoked_at || new Date(active.rows[0].expires_at).getTime() <= Date.now()) return { kind: "expired" as const };
    const member = await client.query(
      "SELECT 1 FROM business_memberships WHERE business_id=$1 AND user_id=$2",
      [item.business_id, req.userId],
    );
    if (member.rowCount) return { kind: "already_member" as const };
    await client.query(
      "INSERT INTO business_memberships (business_id,user_id,role) VALUES ($1,$2,$3)",
      [item.business_id, req.userId, item.role],
    );
    await client.query("UPDATE business_invitations SET accepted_at=now() WHERE id=$1", [item.id]);
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'member.joined','business_invitation',$3,$4)",
      [item.business_id, req.userId, item.id, JSON.stringify({ role: item.role })],
    );
    return { kind: "accepted" as const, businessId: item.business_id, role: item.role };
  });
  if (accepted.kind === "invalid" || accepted.kind === "expired") return res.status(400).json({ error: "Invitation is invalid, expired or revoked" });
  if (accepted.kind === "email_mismatch") return res.status(403).json({ error: "Invitation email does not match the signed-in account" });
  if (accepted.kind === "already_member") return res.status(409).json({ error: "Account is already a member of this business" });
  return res.status(200).json({ membership: { businessId: accepted.businessId, role: accepted.role } });
}));

app.delete("/api/businesses/:businessId/invitations/:invitationId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const invitationId = z.string().uuid().safeParse(req.params.invitationId);
  if (!businessId.success || !invitationId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  const revoked = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin"].includes(role)) return null;
    const result = await client.query(
      "UPDATE business_invitations SET revoked_at=now() WHERE id=$1 AND business_id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id",
      [invitationId.data, businessId.data],
    );
    if (!result.rowCount) return false;
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'member.invitation_revoked','business_invitation',$3,'{}')",
      [businessId.data, req.userId, invitationId.data],
    );
    return true;
  });
  if (revoked === null) return res.status(404).json({ error: "Business not found" });
  if (!revoked) return res.status(404).json({ error: "Active invitation not found" });
  return res.status(204).end();
}));

app.get("/api/businesses/:businessId/clients", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  const clients = await withTransaction(async client => {
    if (!await membershipRole(client, req.userId!, businessId.data)) return null;
    const result = await client.query(
      "SELECT id,name,email,phone,contact_label,relationship,created_at FROM clients WHERE business_id=$1 ORDER BY name",
      [businessId.data],
    );
    return result.rows;
  });
  if (!clients) return res.status(404).json({ error: "Business not found" });
  return res.json({ clients });
}));

app.post("/api/businesses/:businessId/clients", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = clientSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid client details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    const result = await client.query(
      "INSERT INTO clients (business_id,name,email,phone,contact_label,relationship) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,name,email,phone,contact_label,relationship,created_at",
      [businessId.data, parsed.data.name, parsed.data.email ?? null, parsed.data.phone ?? null, parsed.data.contactLabel ?? null, parsed.data.relationship ?? null],
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'client.created','client',$3,$4)",
      [businessId.data, req.userId, record.id, JSON.stringify({ name: record.name })],
    );
    return record;
  });
  if (!created) return res.status(404).json({ error: "Business not found" });
  return res.status(201).json({ client: created });
}));

app.get("/api/businesses/:businessId/projects", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  const projects = await withTransaction(async client => {
    if (!await membershipRole(client, req.userId!, businessId.data)) return null;
    const result = await client.query(
      `SELECT p.id,p.name,p.status,p.due_date,p.client_label,p.created_at,c.id AS client_id,c.name AS client_name
       FROM projects p LEFT JOIN clients c ON c.id=p.client_id AND c.business_id=p.business_id
       WHERE p.business_id=$1 ORDER BY p.created_at DESC`,
      [businessId.data],
    );
    return result.rows;
  });
  if (!projects) return res.status(404).json({ error: "Business not found" });
  return res.json({ projects });
}));

app.post("/api/businesses/:businessId/projects", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = projectSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid project details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    if (parsed.data.clientId) {
      const clientExists = await client.query("SELECT 1 FROM clients WHERE id=$1 AND business_id=$2", [parsed.data.clientId, businessId.data]);
      if (!clientExists.rowCount) return null;
    }
    const result = await client.query(
      `INSERT INTO projects (business_id,client_id,name,status,due_date,client_label)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,name,status,due_date,client_label,created_at`,
      [businessId.data, parsed.data.clientId ?? null, parsed.data.name, parsed.data.status, parsed.data.dueDate ?? null, parsed.data.clientLabel ?? null],
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'project.created','project',$3,$4)",
      [businessId.data, req.userId, record.id, JSON.stringify({ name: record.name })],
    );
    return record;
  });
  if (!created) return res.status(404).json({ error: "Business or client not found" });
  return res.status(201).json({ project: created });
}));

app.get("/api/businesses/:businessId/invoices", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  const invoices = await withTransaction(async client => {
    if (!await membershipRole(client, req.userId!, businessId.data)) return null;
    const result = await client.query(
      `SELECT i.id,i.invoice_number,i.currency,i.subtotal,i.tax_amount,i.status,i.issued_on,i.due_on,i.created_at,
              COALESCE(c.name,i.client_name) AS client_name,
              COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id),0) AS paid_amount,
              COALESCE((SELECT array_agg(p.evidence_transaction_id) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id AND p.evidence_transaction_id IS NOT NULL),ARRAY[]::uuid[]) AS evidence_transaction_ids
       FROM invoices i LEFT JOIN clients c ON c.id=i.client_id AND c.business_id=i.business_id
       WHERE i.business_id=$1 ORDER BY i.created_at DESC`,
      [businessId.data],
    );
    return result.rows;
  });
  if (!invoices) return res.status(404).json({ error: "Business not found" });
  return res.json({ invoices });
}));

app.post("/api/businesses/:businessId/invoices", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = invoiceSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid invoice details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "finance"].includes(role)) return null;
    if (parsed.data.clientId) {
      const clientExists = await client.query("SELECT 1 FROM clients WHERE id=$1 AND business_id=$2", [parsed.data.clientId, businessId.data]);
      if (!clientExists.rowCount) return null;
    }
    const duplicate = await client.query("SELECT 1 FROM invoices WHERE business_id=$1 AND invoice_number=$2", [businessId.data, parsed.data.invoiceNumber]);
    if (duplicate.rowCount) return { kind: "duplicate" as const };
    const result = await client.query(
      `INSERT INTO invoices (business_id,client_id,invoice_number,currency,subtotal,tax_amount,status,issued_on,due_on,created_by,client_name,description,vat_applicable)
       VALUES ($1,$2,$3,$4,$5,$6,$13,$7,$8,$9,$10,$11,$12)
       RETURNING id,invoice_number,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable,created_at`,
      [businessId.data, parsed.data.clientId ?? null, parsed.data.invoiceNumber, parsed.data.currency, parsed.data.subtotal, parsed.data.taxAmount, parsed.data.issuedOn, parsed.data.dueOn ?? null, req.userId, parsed.data.clientName ?? null, parsed.data.description ?? null, parsed.data.vatApplicable, parsed.data.status],
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.issued','invoice',$3,$4)",
      [businessId.data, req.userId, record.id, JSON.stringify({ invoice_number: record.invoice_number, currency: record.currency, subtotal: record.subtotal, tax_amount: record.tax_amount })],
    );
    return { kind: "created" as const, record };
  });
  if (!created) return res.status(404).json({ error: "Business or client not found" });
  if (created.kind === "duplicate") return res.status(409).json({ error: "Invoice number already exists for this business" });
  return res.status(201).json({ invoice: created.record });
}));

app.post("/api/businesses/:businessId/invoices/:invoiceId/payments", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const invoiceId = z.string().uuid().safeParse(req.params.invoiceId);
  const parsed = paymentSchema.safeParse(req.body);
  if (!businessId.success || !invoiceId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid payment details", issues: parsed.error.flatten() });
  const outcome = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "finance"].includes(role)) return { kind: "not_allowed" as const };
    const invoice = await client.query(
      "SELECT id,currency,subtotal,tax_amount,status FROM invoices WHERE id=$1 AND business_id=$2 FOR UPDATE",
      [invoiceId.data, businessId.data],
    );
    if (!invoice.rowCount) return { kind: "not_found" as const };
    const current = invoice.rows[0];
    if (!["issued", "partially_paid", "overdue"].includes(current.status)) return { kind: "not_payable" as const };
    if (current.currency !== parsed.data.currency) return { kind: "currency_mismatch" as const };
    if (parsed.data.evidenceTransactionId) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [parsed.data.evidenceTransactionId]);
      const evidence = await client.query(
        "SELECT 1 FROM financial_transactions WHERE id=$1 AND business_id=$2 AND review_status='verified' AND transaction_type='income' AND currency=$3 AND amount=$4 FOR SHARE",
        [parsed.data.evidenceTransactionId, businessId.data, parsed.data.currency, parsed.data.amount],
      );
      if (!evidence.rowCount) return { kind: "invalid_evidence" as const };
      const used = await client.query("SELECT 1 FROM invoice_payments WHERE evidence_transaction_id=$1", [parsed.data.evidenceTransactionId]);
      if (used.rowCount) return { kind: "evidence_already_used" as const };
    }
    const capacity = await client.query(
      `SELECT (COALESCE((SELECT SUM(amount) FROM invoice_payments WHERE business_id=$1 AND invoice_id=$2),0) + $3::numeric)
             <= (subtotal + tax_amount) AS within_limit
       FROM invoices WHERE id=$2 AND business_id=$1`,
      [businessId.data, invoiceId.data, parsed.data.amount],
    );
    if (!capacity.rows[0]?.within_limit) return { kind: "overpayment" as const };
    const payment = await client.query(
      `INSERT INTO invoice_payments (business_id,invoice_id,amount,currency,paid_on,payment_reference,evidence_transaction_id,recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id,amount,currency,paid_on,payment_reference,evidence_transaction_id,created_at`,
      [businessId.data, invoiceId.data, parsed.data.amount, parsed.data.currency, parsed.data.paidOn, parsed.data.paymentReference ?? null, parsed.data.evidenceTransactionId ?? null, req.userId],
    );
    const updated = await client.query(
      `UPDATE invoices SET status=CASE
         WHEN (SELECT COALESCE(SUM(amount),0) FROM invoice_payments WHERE business_id=$1 AND invoice_id=$2) >= subtotal + tax_amount THEN 'paid'
         ELSE 'partially_paid' END
       WHERE id=$2 AND business_id=$1 RETURNING status`,
      [businessId.data, invoiceId.data],
    );
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.payment_recorded','invoice',$3,$4)",
      [businessId.data, req.userId, invoiceId.data, JSON.stringify({ payment_id: payment.rows[0].id, amount: payment.rows[0].amount, currency: payment.rows[0].currency, status: updated.rows[0].status })],
    );
    return { kind: "ok" as const, payment: payment.rows[0], invoiceStatus: updated.rows[0].status };
  });
  if (outcome.kind === "not_allowed" || outcome.kind === "not_found") return res.status(404).json({ error: "Business or invoice not found" });
  if (outcome.kind === "not_payable") return res.status(409).json({ error: "Invoice is not in a payable state" });
  if (outcome.kind === "currency_mismatch") return res.status(400).json({ error: "Payment currency must match invoice currency" });
  if (outcome.kind === "invalid_evidence") return res.status(400).json({ error: "Evidence must be verified income from this business, in the invoice currency, for the exact payment amount" });
  if (outcome.kind === "evidence_already_used") return res.status(409).json({ error: "This income evidence has already been allocated to another invoice payment" });
  if (outcome.kind === "overpayment") return res.status(409).json({ error: "Payment would exceed the invoice balance" });
  return res.status(201).json({ payment: outcome.payment, invoiceStatus: outcome.invoiceStatus });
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
      `SELECT id,transaction_type,amount,currency,occurred_on,description,source,source_reference,review_status,reviewed_by,reviewed_at,review_note,category,vat_included,created_at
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
       (business_id,transaction_type,amount,currency,occurred_on,description,source,source_reference,review_status,created_by,category,vat_included)
       VALUES ($1,$2,$3,$4,$5,$6,'manual',$7,'needs_review',$8,$9,$10)
       RETURNING id,transaction_type,amount,currency,occurred_on,description,source,source_reference,review_status,category,vat_included,created_at`,
      [businessId.data, parsed.data.transactionType, parsed.data.amount, parsed.data.currency, parsed.data.occurredOn, parsed.data.description, parsed.data.sourceReference ?? null, req.userId, typeof req.body.category === "string" ? req.body.category.slice(0,80) : null, req.body.vatIncluded === true],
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


app.patch("/api/businesses/:businessId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = businessSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid business details", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner","admin"].includes(role)) return null;
    const result = await client.query(
      `UPDATE businesses SET name=$1,legal_name=$2,registration_number=$3,currency=$4,country_code=$5,status=$6,
       business_type=$7,legal_structure=$8,email=$9,phone=$10,vat_registered=$11,vat_rate=$12,
       income_tax_rate=$13,updated_at=now()
       WHERE id=$14 RETURNING id,name,legal_name,registration_number,currency,country_code,status,
       business_type,legal_structure,email,phone,vat_registered,vat_rate,income_tax_rate`,
      [parsed.data.name,parsed.data.legalName ?? null,parsed.data.registrationNumber ?? null,parsed.data.currency,
       parsed.data.countryCode,parsed.data.status,parsed.data.businessType,parsed.data.legalStructure,parsed.data.email || null,
       parsed.data.phone ?? null,parsed.data.vatRegistered,parsed.data.vatRate,parsed.data.incomeTaxRate,businessId.data],
    );
    if (!result.rowCount) return null;
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'business.updated','business',$1,$3)",
      [businessId.data,req.userId,JSON.stringify({name:parsed.data.name})],
    );
    return result.rows[0];
  });
  if (!updated) return res.status(404).json({ error: "Business not found" });
  return res.json({ business: updated });
}));

app.delete("/api/businesses/:businessId/clients/:clientId", requireAuth, asyncRoute(async (req, res) => {
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  const clientId=z.string().uuid().safeParse(req.params.clientId);
  if(!businessId.success||!clientId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const outcome=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return "not_allowed";
    const used=await client.query("SELECT EXISTS(SELECT 1 FROM projects WHERE business_id=$1 AND client_id=$2) OR EXISTS(SELECT 1 FROM invoices WHERE business_id=$1 AND client_id=$2) AS used",[businessId.data,clientId.data]);
    if(used.rows[0].used)return "in_use";
    const deleted=await client.query("DELETE FROM clients WHERE business_id=$1 AND id=$2 RETURNING id",[businessId.data,clientId.data]);
    if(!deleted.rowCount)return "not_found";
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'client.deleted','client',$3,'{}')",[businessId.data,req.userId,clientId.data]);
    return "deleted";
  });
  if(outcome==="not_allowed"||outcome==="not_found")return res.status(404).json({error:"Client not found"});
  if(outcome==="in_use")return res.status(409).json({error:"Client is linked to a project or invoice and cannot be deleted"});
  return res.status(204).end();
}));

app.delete("/api/businesses/:businessId/projects/:projectId", requireAuth, asyncRoute(async (req, res) => {
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  const projectId=z.string().uuid().safeParse(req.params.projectId);
  if(!businessId.success||!projectId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const deleted=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return false;
    const result=await client.query("DELETE FROM projects WHERE business_id=$1 AND id=$2 RETURNING id",[businessId.data,projectId.data]);
    if(!result.rowCount)return false;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'project.deleted','project',$3,'{}')",[businessId.data,req.userId,projectId.data]);
    return true;
  });
  if(!deleted)return res.status(404).json({error:"Project not found"});
  return res.status(204).end();
}));

app.get("/api/tasks", requireAuth, asyncRoute(async (req,res)=>{
  const result=await pool.query(
    `SELECT t.id,t.business_id,t.workspace,t.title,t.category,t.priority,t.due_date,t.is_done,t.completed_at,t.created_at
     FROM founder_tasks t
     WHERE t.owner_user_id=$1 OR (t.business_id IS NOT NULL AND EXISTS(
       SELECT 1 FROM business_memberships m WHERE m.business_id=t.business_id AND m.user_id=$1))
     ORDER BY t.is_done,t.due_date NULLS LAST,t.created_at DESC LIMIT 500`,
    [req.userId],
  );
  return res.json({tasks:result.rows});
}));

app.post("/api/tasks", requireAuth, asyncRoute(async (req,res)=>{
  const parsed=taskSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Invalid task details",issues:parsed.error.flatten()});
  const created=await withTransaction(async client=>{
    if(parsed.data.workspace==="business"){
      const role=await membershipRole(client,req.userId!,parsed.data.businessId!);
      if(!role||!["owner","admin","operator"].includes(role))return null;
    }
    const result=await client.query(
      "INSERT INTO founder_tasks (owner_user_id,business_id,workspace,title,category,priority,due_date) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,business_id,workspace,title,category,priority,due_date,is_done,completed_at,created_at",
      [req.userId,parsed.data.businessId??null,parsed.data.workspace,parsed.data.title,parsed.data.category,parsed.data.priority,parsed.data.dueDate??null],
    );
    if(parsed.data.businessId)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'task.created','task',$3,$4)",[parsed.data.businessId,req.userId,result.rows[0].id,JSON.stringify({title:parsed.data.title})]);
    return result.rows[0];
  });
  if(!created)return res.status(404).json({error:"Business not found or task permission denied"});
  return res.status(201).json({task:created});
}));

app.patch("/api/tasks/:taskId", requireAuth, asyncRoute(async (req,res)=>{
  const taskId=z.string().uuid().safeParse(req.params.taskId);
  const parsed=taskUpdateSchema.safeParse(req.body);
  if(!taskId.success||!parsed.success)return res.status(400).json({error:"Invalid task update"});
  const updated=await withTransaction(async client=>{
    const current=await client.query("SELECT id,business_id,workspace,owner_user_id FROM founder_tasks WHERE id=$1 FOR UPDATE",[taskId.data]);
    if(!current.rowCount)return null;
    const task=current.rows[0];
    if(task.workspace==="personal"&&task.owner_user_id!==req.userId)return null;
    if(task.workspace==="business"){const role=await membershipRole(client,req.userId!,task.business_id);if(!role||!["owner","admin","operator"].includes(role))return null;}
    const result=await client.query("UPDATE founder_tasks SET is_done=$1,completed_at=CASE WHEN $1 THEN now() ELSE NULL END,updated_at=now() WHERE id=$2 RETURNING id,business_id,workspace,title,category,priority,due_date,is_done,completed_at,created_at",[parsed.data.isDone,taskId.data]);
    if(task.business_id)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,$3,'task',$4,$5)",[task.business_id,req.userId,parsed.data.isDone?"task.completed":"task.reopened",taskId.data,JSON.stringify({is_done:parsed.data.isDone})]);
    return result.rows[0];
  });
  if(!updated)return res.status(404).json({error:"Task not found"});
  return res.json({task:updated});
}));

app.delete("/api/tasks/:taskId", requireAuth, asyncRoute(async (req,res)=>{
  const taskId=z.string().uuid().safeParse(req.params.taskId);
  if(!taskId.success)return res.status(400).json({error:"Invalid task identifier"});
  const deleted=await withTransaction(async client=>{
    const current=await client.query("SELECT id,business_id,workspace,owner_user_id FROM founder_tasks WHERE id=$1 FOR UPDATE",[taskId.data]);
    if(!current.rowCount)return false;
    const task=current.rows[0];
    if(task.workspace==="personal"&&task.owner_user_id!==req.userId)return false;
    if(task.workspace==="business"){const role=await membershipRole(client,req.userId!,task.business_id);if(!role||!["owner","admin","operator"].includes(role))return false;}
    await client.query("DELETE FROM founder_tasks WHERE id=$1",[taskId.data]);
    if(task.business_id)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'task.deleted','task',$3,'{}')",[task.business_id,req.userId,taskId.data]);
    return true;
  });
  if(!deleted)return res.status(404).json({error:"Task not found"});
  return res.status(204).end();
}));

app.get("/api/events", requireAuth, asyncRoute(async (req,res)=>{
  const result=await pool.query(
    `SELECT e.id,e.business_id,e.title,e.category,e.day_name,e.starts_at,e.ends_at,e.created_at
     FROM founder_events e
     WHERE e.owner_user_id=$1 OR (e.business_id IS NOT NULL AND EXISTS(
       SELECT 1 FROM business_memberships m WHERE m.business_id=e.business_id AND m.user_id=$1))
     ORDER BY e.day_name,e.starts_at LIMIT 500`,
    [req.userId],
  );
  return res.json({events:result.rows});
}));

app.post("/api/events", requireAuth, asyncRoute(async (req,res)=>{
  const parsed=eventSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Invalid calendar event",issues:parsed.error.flatten()});
  if(parsed.data.businessId){
    const role=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2",[req.userId,parsed.data.businessId]);
    if(!role.rowCount||!["owner","admin","operator"].includes(role.rows[0].role))return res.status(404).json({error:"Business not found"});
  }
  const result=await pool.query(
    "INSERT INTO founder_events (owner_user_id,business_id,title,category,day_name,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,business_id,title,category,day_name,starts_at,ends_at,created_at",
    [req.userId,parsed.data.businessId??null,parsed.data.title,parsed.data.category,parsed.data.day,parsed.data.start,parsed.data.end],
  );
  return res.status(201).json({event:result.rows[0]});
}));

app.delete("/api/events/:eventId", requireAuth, asyncRoute(async (req,res)=>{
  const eventId=z.string().uuid().safeParse(req.params.eventId);
  if(!eventId.success)return res.status(400).json({error:"Invalid event identifier"});
  const result=await pool.query("DELETE FROM founder_events WHERE id=$1 AND owner_user_id=$2 RETURNING id",[eventId.data,req.userId]);
  if(!result.rowCount)return res.status(404).json({error:"Event not found"});
  return res.status(204).end();
}));

app.get("/api/preferences", requireAuth, asyncRoute(async (_req,res)=>{
  const result=await pool.query("SELECT preferences FROM user_preferences WHERE user_id=$1",[(_req as AuthRequest).userId]);
  return res.json({preferences:result.rows[0]?.preferences??{}});
}));

app.put("/api/preferences", requireAuth, asyncRoute(async (req,res)=>{
  const parsed=preferencesSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Invalid preferences",issues:parsed.error.flatten()});
  const result=await pool.query(
    "INSERT INTO user_preferences (user_id,preferences) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET preferences=user_preferences.preferences || EXCLUDED.preferences,updated_at=now() RETURNING preferences",
    [req.userId,JSON.stringify(parsed.data)],
  );
  return res.json({preferences:result.rows[0].preferences});
}));

app.post("/api/businesses", requireAuth, asyncRoute(async (req, res) => {
  const parsed = businessSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid business details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const result = await client.query(
      "INSERT INTO businesses (name,legal_name,registration_number,currency,country_code,status,created_by,business_type,legal_structure,email,phone,vat_registered,vat_rate,income_tax_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *",
      [parsed.data.name, parsed.data.legalName ?? null, parsed.data.registrationNumber ?? null, parsed.data.currency, parsed.data.countryCode, parsed.data.status, req.userId, parsed.data.businessType, parsed.data.legalStructure, parsed.data.email || null, parsed.data.phone ?? null, parsed.data.vatRegistered, parsed.data.vatRate, parsed.data.incomeTaxRate],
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

app.use((_req: Request, res: Response) => {
  return res.status(404).json({ error: "Route not found" });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status: unknown }).status)
    : 500;
  if (status === 400) return res.status(400).json({ error: "Malformed request body" });
  if (status === 413) return res.status(413).json({ error: "Request body exceeds the 1 MB limit" });
  console.error("Unhandled request error", error);
  return res.status(500).json({ error: "Internal server error" });
});

const httpServer = app.listen(config.PORT, () => {
  console.log(`FounderOS API listening on port ${config.PORT}`);
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}; shutting down FounderOS API`);
  httpServer.close(async error => {
    if (error) console.error("HTTP server shutdown error", error);
    try {
      await pool.end();
      process.exitCode = error ? 1 : 0;
    } catch (poolError) {
      console.error("Database pool shutdown error", poolError);
      process.exitCode = 1;
    }
  });
}
process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
process.once("SIGINT", () => { void shutdown("SIGINT"); });
