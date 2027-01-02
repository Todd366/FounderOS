import express, { type NextFunction, type Request, type Response } from "express";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { scanDocumentBytes } from "./document-scanner.js";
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
app.use(cors({ origin: config.CORS_ORIGIN, credentials: false, methods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));
app.use(express.json({ limit: "1mb", strict: true }));
app.use(rateLimit({ windowMs: 60_000, limit: config.NODE_ENV === "test" ? 1000 : 120, standardHeaders: "draft-7", legacyHeaders: false }));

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
    if (typeof payload.sv !== "number" || !Number.isInteger(payload.sv) || payload.sv < 0) return res.status(401).json({ error: "Invalid session version" });
    const active = await pool.query("SELECT session_version FROM users WHERE id=$1 AND disabled_at IS NULL", [payload.sub]);
    if (!active.rowCount) return res.status(401).json({ error: "Account unavailable" });
    if (active.rows[0].session_version !== payload.sv) return res.status(401).json({ error: "Session revoked. Sign in again." });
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
const passwordChangeSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().min(12).max(128) });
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
  companyName: z.string().trim().max(180).optional(),
  billingAddress: z.string().trim().max(1000).optional(),
  physicalAddress: z.string().trim().max(1000).optional(),
  taxIdentifier: z.string().trim().max(100).optional(),
  preferredCurrency: z.enum(["BWP", "USD"]).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  notes: z.string().trim().max(4000).optional(),
  status: z.enum(["active", "inactive", "prospect", "archived"]).optional(),
});
const catalogItemSchema = z.object({
  itemType: z.enum(["product", "service"]), name: z.string().trim().min(2).max(180),
  sku: z.string().trim().max(80).optional(), description: z.string().trim().max(1000).optional(),
  currency: z.enum(["BWP", "USD"]), unitPrice: z.string().regex(/^\\d{1,16}(\\.\\d{1,2})?$/),
  unitLabel: z.string().trim().min(1).max(40).default("unit"), isAvailable: z.boolean().default(true),
  trackStock: z.boolean().default(false), stockQuantity: z.number().min(0).optional(),
}).strict().refine(data => !data.trackStock || (data.itemType === "product" && data.stockQuantity !== undefined), {message:"Stock quantity is required for tracked products",path:["stockQuantity"]});
const catalogDiscountSchema = z.object({
  name: z.string().trim().min(2).max(180), discountType: z.enum(["percentage","fixed"]),
  discountValue: z.string().regex(/^\\d{1,16}(\\.\\d{1,2})?$/), currency: z.enum(["BWP","USD"]).optional(),
  startsOn: z.string().date().optional(), endsOn: z.string().date().optional(), code: z.string().trim().max(60).optional(),
  isActive: z.boolean().default(true), maxRedemptions: z.number().int().positive().optional(),
}).strict().refine(data => data.discountType !== "percentage" || Number(data.discountValue) <= 100, {message:"Percentage discount cannot exceed 100",path:["discountValue"]}).refine(data => data.discountType !== "fixed" || !!data.currency,{message:"Currency is required for fixed discounts",path:["currency"]}).refine(data => !data.startsOn || !data.endsOn || data.endsOn >= data.startsOn,{message:"Discount end date cannot be before start date",path:["endsOn"]});
const catalogItemPatchSchema = z.object({
  itemType: z.enum(["product","service"]).optional(), name: z.string().trim().min(2).max(180).optional(), sku: z.string().trim().max(80).optional(),
  description: z.string().trim().max(1000).optional(), currency: z.enum(["BWP","USD"]).optional(), unitPrice: z.string().regex(/^\\d{1,16}(\\.\\d{1,2})?$/).optional(),
  unitLabel: z.string().trim().min(1).max(40).optional(), isAvailable: z.boolean().optional(), trackStock: z.boolean().optional(), stockQuantity: z.number().min(0).optional(), status: z.enum(["active","inactive","archived"]).optional(),
}).strict();
const catalogDiscountPatchSchema = z.object({
  name: z.string().trim().min(2).max(180).optional(), discountType: z.enum(["percentage","fixed"]).optional(),
  discountValue: z.string().regex(/^\\d{1,16}(\\.\\d{1,2})?$/).optional(), currency: z.enum(["BWP","USD"]).optional(),
  startsOn: z.string().date().optional(), endsOn: z.string().date().optional(), code: z.string().trim().max(60).optional(),
  isActive: z.boolean().optional(), maxRedemptions: z.number().int().positive().optional(),
}).strict();
const projectSchema = z.object({
  name: z.string().trim().min(2).max(180),
  clientId: z.string().uuid().optional(),
  status: z.enum(["planning", "active", "on_hold", "completed", "cancelled"]).default("planning"),
  dueDate: z.string().date().optional(),
  clientLabel: z.string().trim().max(180).optional(),
});
const invoiceSchema = z.object({
  invoiceNumber: z.string().trim().min(1).max(80).optional(),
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
const invoiceEditSchema = z.object({
  currency: z.enum(["BWP", "USD"]).optional(),
  subtotal: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).refine(value => /[1-9]/.test(value), "Subtotal must be greater than zero").optional(),
  taxAmount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).optional(),
  issuedOn: z.string().date().optional(),
  dueOn: z.string().date().optional(),
  description: z.string().trim().max(500).optional(),
  vatApplicable: z.boolean().optional(),
  reason: z.string().trim().min(5).max(500),
}).strict().refine(data => Object.keys(data).some(key => key !== "reason"), {
  message: "At least one invoice field must be changed",
}).refine(data => !data.issuedOn || !data.dueOn || data.dueOn >= data.issuedOn, {
  path: ["dueOn"],
  message: "Due date cannot be before the issue date",
});
function invoiceInitials(value: string, max: number) {
  const words = String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (words[0] && /^[A-Z0-9]{2,}$/.test(words[0])) return words[0].slice(0, max);
  const suffixes = new Set(["PTY","PROPRIETARY","LIMITED","LTD","INC","INCORPORATED","LLC","PLC","CORPORATION","CORP","COMPANY","CO"]);
  const core = words.filter(word => !suffixes.has(word.toUpperCase()));
  return (core.length ? core : words).map(part => part[0]).join("").toUpperCase().slice(0, max) || "X";
}
const invoiceVoidSchema = z.object({ reason: z.string().trim().min(5).max(500) });
const paymentSchema = z.object({
  amount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).refine(value => /[1-9]/.test(value), "Payment must be greater than zero"),
  currency: z.enum(["BWP", "USD"]),
  paidOn: z.string().date(),
  paymentReference: z.string().trim().max(255).optional(),
  evidenceTransactionId: z.string().uuid(),
});
const memberRoleSchema = z.object({ role: z.enum(["admin", "finance", "operator", "viewer"]) });
const memberRemovalSchema = z.object({ reason: z.string().trim().min(5).max(500) });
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
const taskUpdateSchema = z.object({ isDone: z.boolean().optional(), title: z.string().trim().min(1).max(240).optional(), category: z.string().trim().min(1).max(80).optional(), priority: z.enum(["Normal","High","Urgent"]).optional(), dueDate: z.string().date().nullable().optional() }).refine(value => Object.keys(value).length > 0, { message: "At least one task field is required" });
const eventSchema = z.object({
  title: z.string().trim().min(1).max(240),
  category: z.string().trim().min(1).max(80).default("Personal"),
  businessId: z.string().uuid().optional(),
  day: z.enum(["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]),
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
}).refine(value => value.end > value.start, { path: ["end"], message: "End time must be after start time" });
const eventUpdateSchema = z.object({ title: z.string().trim().min(1).max(240), category: z.string().trim().min(1).max(80).default("Personal"), day: z.enum(["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]), start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }).refine(value => value.end > value.start, { path: ["end"], message: "End time must be after its start time" });
const preferencesSchema = z.object({
  founderName: z.string().trim().max(120).optional(),
  defaultCurrency: z.enum(["BWP","USD"]).optional(),
  exchangeRate: z.number().positive().max(100000).nullable().optional(),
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
  sourceProvider: z.preprocess(value => value === "" ? undefined : value, z.enum(["gmail","outlook","other"]).optional()),
  extractionStatus: z.preprocess(value => value === "" ? undefined : value, z.enum(["pending_review","extracted","verified","rejected","failed"]).optional()),
  sourceMessageId: optionalTextQuery(255),
  sourceEmailLink: z.preprocess(value => value === "" ? undefined : value, z.string().url().optional()),
  notes: optionalTextQuery(2000),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(["application/pdf","image/jpeg","image/png","image/webp","text/plain","text/csv"]),
}).refine(value => !value.issueDate || !value.expiryDate || value.expiryDate >= value.issueDate, { path:["expiryDate"], message:"Expiry date cannot precede issue date" });
const documentUpdateSchema = z.object({
  name: z.string().trim().min(1).max(240),
  category: z.enum(["Corporate & Legal","Financial Records","Operations","Human Resources","Sales & Marketing","Compliance & Governance","Assets & Intellectual Property","Email Financial Evidence"]),
  documentType: z.string().trim().min(1).max(120),
  issueDate: optionalDateQuery,
  expiryDate: optionalDateQuery,
  issuingAuthority: optionalTextQuery(180),
  status: z.enum(["active","draft","archived"]).default("active"),
  source: z.enum(["uploaded_file","email_evidence","generated_report","other"]).default("uploaded_file"),
  sourceProvider: z.preprocess(value => value === "" ? undefined : value, z.enum(["gmail","outlook","other"]).optional()),
  extractionStatus: z.preprocess(value => value === "" ? undefined : value, z.enum(["pending_review","extracted","verified","rejected","failed"]).optional()),
  sourceMessageId: optionalTextQuery(255),
  sourceEmailLink: z.preprocess(value => value === "" ? undefined : value, z.string().url().optional()),
  notes: optionalTextQuery(2000),
}).refine(value => !value.issueDate || !value.expiryDate || value.expiryDate >= value.issueDate, { path:["expiryDate"], message:"Expiry date cannot precede issue date" });
const documentVersionSchema = z.object({ fileName: z.string().trim().min(1).max(255), mimeType: z.enum(["application/pdf","image/jpeg","image/png","image/webp","text/plain","text/csv"]) });
const documentVerificationSchema = z.object({
  decision: z.enum(["verified","rejected"]),
  note: z.string().trim().min(5).max(500),
});
const documentRequirementsSchema = z.object({
  requirements: z.array(z.string().trim().min(1).max(180)).max(40),
}).strict();
;
function parseDocumentMetadataHeader(value: string | undefined) {
  if (!value) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}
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
    "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
    [userId, businessId],
  );
  return result.rows[0]?.role as string | undefined;
}


function issueToken(userId: string, sessionVersion: number) {
  return jwt.sign({ sv: sessionVersion }, config.JWT_SECRET, { subject: userId, expiresIn: "8h", issuer: "founderos", audience: "founderos-api" });
}

app.get("/health/live", (_req, res) => res.json({ status: "ok" }));
app.get("/health/ready", asyncRoute(async (_req, res) => {
  await pool.query("SELECT 1");
  if (config.DOCUMENT_SCAN_REQUIRED) {
    try {
      await scanDocumentBytes(Buffer.alloc(0), config.CLAMAV_HOST, config.CLAMAV_PORT, 3000);
    } catch {
      return res.status(503).json({ status: "not_ready", database: "connected", documentScanner: "unavailable" });
    }
  }
  return res.json({
    status: "ready",
    database: "connected",
    documentScanner: config.DOCUMENT_SCAN_REQUIRED ? "connected" : "not_required",
  });
}));

app.post("/api/auth/register", rateLimit({ windowMs: 60_000, limit: 5 }), asyncRoute(async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid registration details", issues: parsed.error.flatten() });
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  try {
    const result = await pool.query(
      "INSERT INTO users (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id,email,display_name,created_at,session_version",
      [parsed.data.email, parsed.data.displayName, passwordHash],
    );
    const user = result.rows[0];
    return res.status(201).json({
      user: { id: user.id, email: user.email, display_name: user.display_name, created_at: user.created_at },
      token: issueToken(user.id, user.session_version),
    });
  } catch (error: unknown) {
    if ((error as { code?: string }).code === "23505") return res.status(409).json({ error: "An account with that email already exists" });
    throw error;
  }
}));

app.post("/api/auth/login", rateLimit({ windowMs: 60_000, limit: 10 }), asyncRoute(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid login details" });
  const result = await pool.query("SELECT id,email,display_name,password_hash,disabled_at,session_version FROM users WHERE email=$1", [parsed.data.email]);
  const user = result.rows[0];
  if (!user || user.disabled_at || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    return res.status(401).json({ error: "Email or password is incorrect" });
  }
  return res.json({ user: { id: user.id, email: user.email, display_name: user.display_name }, token: issueToken(user.id, user.session_version) });
}));

app.post("/api/auth/password", requireAuth, rateLimit({ windowMs: 60_000, limit: 5 }), asyncRoute(async (req, res) => {
  const parsed = passwordChangeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "New password must contain between 12 and 128 characters." });
  if (parsed.data.currentPassword === parsed.data.newPassword) return res.status(400).json({ error: "Choose a new password different from your current password." });
  const current = await pool.query("SELECT password_hash FROM users WHERE id=$1 AND disabled_at IS NULL", [req.userId]);
  if (!current.rowCount || !(await bcrypt.compare(parsed.data.currentPassword, current.rows[0].password_hash))) {
    return res.status(401).json({ error: "Current password is incorrect." });
  }
  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  const updated = await pool.query("UPDATE users SET password_hash=$1,session_version=session_version+1 WHERE id=$2 AND password_hash=$3 AND disabled_at IS NULL RETURNING id", [passwordHash, req.userId, current.rows[0].password_hash]);
  if (!updated.rowCount) return res.status(409).json({ error: "Password changed during this request. Sign in again and retry." });
  return res.status(204).end();
}));

app.get("/api/auth/me", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query("SELECT id,email,display_name,created_at FROM users WHERE id=$1 AND disabled_at IS NULL", [req.userId]);
  if (!result.rowCount) return res.status(401).json({ error: "Account unavailable" });
  return res.json({ user: result.rows[0] });
}));

app.post("/api/auth/logout", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query("UPDATE users SET session_version=session_version+1 WHERE id=$1 AND disabled_at IS NULL RETURNING id", [req.userId]);
  if (!result.rowCount) return res.status(401).json({ error: "Account unavailable" });
  return res.status(204).end();
}));

app.get("/api/businesses", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT b.id,b.name,b.legal_name,b.registration_number,b.currency,b.country_code,b.status,b.business_type,b.legal_structure,b.email,b.phone,b.vat_registered,b.vat_rate,b.income_tax_rate,m.role,m.created_at
     FROM businesses b JOIN business_memberships m ON m.business_id=b.id AND m.revoked_at IS NULL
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
       WHERE m.business_id=$1 AND m.revoked_at IS NULL ORDER BY m.created_at`,
      [businessId.data],
    );
    return result.rows;
  });
  if (!members) return res.status(404).json({ error: "Business not found" });
  return res.json({ members });
}));

app.patch("/api/businesses/:businessId/members/:memberId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const memberId = z.string().uuid().safeParse(req.params.memberId);
  const parsed = memberRoleSchema.safeParse(req.body);
  if (!businessId.success || !memberId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid member role" });
  const outcome = await withTransaction(async client => {
    const actorRole = await membershipRole(client, req.userId!, businessId.data);
    if (!actorRole || !["owner", "admin"].includes(actorRole)) return "not_allowed" as const;
    if (parsed.data.role === "admin" && actorRole !== "owner") return "not_allowed" as const;
    const current = await client.query("SELECT role FROM business_memberships WHERE business_id=$1 AND user_id=$2 AND revoked_at IS NULL FOR UPDATE", [businessId.data, memberId.data]);
    if (!current.rowCount) return "not_found" as const;
    if (current.rows[0].role === "owner") return "owner_protected" as const;
    const updated = await client.query("UPDATE business_memberships SET role=$1 WHERE business_id=$2 AND user_id=$3 RETURNING role", [parsed.data.role, businessId.data, memberId.data]);
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'membership.role_changed','business_membership',$3,$4)",
      [businessId.data, req.userId, memberId.data, JSON.stringify({ previous_role: current.rows[0].role, new_role: updated.rows[0].role })],
    );
    return "updated" as const;
  });
  if (outcome === "not_allowed" || outcome === "not_found") return res.status(404).json({ error: "Business member not found" });
  if (outcome === "owner_protected") return res.status(409).json({ error: "The business owner's role cannot be changed through member management." });
  return res.json({ role: parsed.data.role });
}));

app.delete("/api/businesses/:businessId/members/:memberId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const memberId = z.string().uuid().safeParse(req.params.memberId);
  const parsed = memberRemovalSchema.safeParse(req.body);
  if (!businessId.success || !memberId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "A removal reason of 5 to 500 characters is required." });
  const outcome = await withTransaction(async client => {
    const actorRole = await membershipRole(client, req.userId!, businessId.data);
    if (!actorRole || !["owner", "admin"].includes(actorRole)) return "not_allowed" as const;
    if (memberId.data === req.userId) return "self_removal" as const;
    const target = await client.query("SELECT role FROM business_memberships WHERE business_id=$1 AND user_id=$2 AND revoked_at IS NULL FOR UPDATE", [businessId.data, memberId.data]);
    if (!target.rowCount) return "not_found" as const;
    if (target.rows[0].role === "owner") return "owner_protected" as const;
    if (actorRole === "admin" && target.rows[0].role === "admin") return "admin_protected" as const;
    const removed = await client.query("UPDATE business_memberships SET revoked_at=now() WHERE business_id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING user_id", [businessId.data, memberId.data]);
    if (!removed.rowCount) return "not_found" as const;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'membership.removed','business_membership',$3,$4)", [businessId.data, req.userId, memberId.data, JSON.stringify({ previous_role: target.rows[0].role, reason: parsed.data.reason })]);
    return "removed" as const;
  });
  if (outcome === "not_allowed" || outcome === "not_found") return res.status(404).json({ error: "Business member not found" });
  if (outcome === "self_removal") return res.status(409).json({ error: "You cannot remove your own membership. Ask another administrator or the owner." });
  if (outcome === "owner_protected") return res.status(409).json({ error: "The business owner cannot be removed from the business." });
  if (outcome === "admin_protected") return res.status(403).json({ error: "Only the business owner can remove another administrator." });
  return res.status(204).end();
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
      "SELECT 1 FROM business_memberships m JOIN users u ON u.id=m.user_id WHERE m.business_id=$1 AND m.revoked_at IS NULL AND lower(u.email)=$2",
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
      "SELECT 1 FROM business_memberships WHERE business_id=$1 AND user_id=$2 AND revoked_at IS NULL",
      [item.business_id, req.userId],
    );
    if (member.rowCount) return { kind: "already_member" as const };
    await client.query(
      "INSERT INTO business_memberships (business_id,user_id,role) VALUES ($1,$2,$3) ON CONFLICT (business_id,user_id) DO UPDATE SET role=EXCLUDED.role,revoked_at=NULL",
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

app.get("/api/businesses/:businessId/clients/:clientId/profile", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),clientId=z.string().uuid().safeParse(req.params.clientId);
  if(!businessId.success||!clientId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const profile=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const found=await client.query("SELECT id,name,email,phone,contact_label,relationship,client_number,company_name,billing_address,physical_address,tax_identifier,preferred_currency,payment_terms_days,notes,status,created_at,updated_at FROM clients WHERE id=$1 AND business_id=$2",[clientId.data,businessId.data]);
    if(!found.rowCount)return false;
    const invoices=await client.query(
      \`SELECT i.id,i.client_id,i.invoice_number,i.currency,i.subtotal,i.tax_amount,i.status,i.issued_on,i.due_on,i.created_at,
        COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id),0) AS paid_amount,
        COALESCE((SELECT json_agg(json_build_object('id',p.id,'amount',p.amount,'currency',p.currency,'paid_on',p.paid_on,'payment_reference',p.payment_reference,'created_at',p.created_at) ORDER BY p.paid_on,p.created_at) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id),'[]'::json) AS payments
       FROM invoices i WHERE i.business_id=$1 AND i.client_id=$2 ORDER BY i.created_at DESC\`,
      [businessId.data,clientId.data]);
    const projects=await client.query("SELECT id,name,status,due_date,created_at FROM projects WHERE business_id=$1 AND client_id=$2 ORDER BY created_at DESC",[businessId.data,clientId.data]);
    const documents=await client.query(
      \`SELECT d.id,d.name,d.category,d.document_type,d.mime_type,d.byte_size,d.verification_status,d.status,d.created_at
       FROM client_documents cd JOIN business_documents d ON d.id=cd.document_id AND d.business_id=cd.business_id
       WHERE cd.business_id=$1 AND cd.client_id=$2 AND d.status<>'archived' ORDER BY d.created_at DESC\`,
      [businessId.data,clientId.data]);
    const activity=await client.query("SELECT id,activity_type,summary,details,occurred_at FROM client_activity WHERE business_id=$1 AND client_id=$2 ORDER BY occurred_at DESC LIMIT 100",[businessId.data,clientId.data]);
    return {client:found.rows[0],invoices:invoices.rows,projects:projects.rows,documents:documents.rows,activity:activity.rows};
  });
  if(profile===null)return res.status(404).json({error:"Business not found"});
  if(profile===false)return res.status(404).json({error:"Client not found"});
  const today=new Date().toISOString().slice(0,10);
  const classified=profile.invoices.map((invoice:any)=>{
    const total=Number(invoice.subtotal)+Number(invoice.tax_amount),paid=Number(invoice.paid_amount),remaining=Math.max(0,total-paid);
    const status=invoice.status==="void"?"void":remaining<=0&&total>0?"paid":paid>0?"partially_paid":invoice.due_on&&String(invoice.due_on).slice(0,10)<today?"overdue":"pending";
    return {...invoice,total_amount:total,remaining_amount:remaining,computed_status:status};
  });
  const totals=classified.reduce((a:any,i:any)=>{a.invoiced+=i.total_amount;a.paid+=Number(i.paid_amount);a.outstanding+=i.remaining_amount;if(i.computed_status==="pending")a.pending+=1;if(i.computed_status==="paid")a.paid_count+=1;if(i.computed_status==="overdue")a.overdue+=1;if(i.computed_status==="partially_paid")a.partial+=1;return a;},{invoiced:0,paid:0,outstanding:0,pending:0,paid_count:0,overdue:0,partial:0});
  return res.json({...profile,invoices:classified,summary:totals});
}));

app.post("/api/businesses/:businessId/clients/:clientId/documents/:documentId", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),clientId=z.string().uuid().safeParse(req.params.clientId),documentId=z.string().uuid().safeParse(req.params.documentId);
  if(!businessId.success||!clientId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const linked=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      "INSERT INTO client_documents (business_id,client_id,document_id,linked_by) SELECT $1,c.id,d.id,$4 FROM clients c JOIN business_documents d ON d.business_id=c.business_id WHERE c.id=$2 AND c.business_id=$1 AND d.id=$3 AND d.status<>'archived' ON CONFLICT DO NOTHING RETURNING client_id,document_id",
      [businessId.data,clientId.data,documentId.data,req.userId]);
    if(!result.rowCount){
      const exists=await client.query("SELECT 1 FROM clients c JOIN business_documents d ON d.business_id=c.business_id WHERE c.id=$1 AND c.business_id=$2 AND d.id=$3 AND d.status<>'archived'",[clientId.data,businessId.data,documentId.data]);
      if(!exists.rowCount)return false;
    }
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'client.document_linked','client',$3,$4)",[businessId.data,req.userId,clientId.data,JSON.stringify({documentId:documentId.data})]);
    return true;
  });
  if(linked===null)return res.status(404).json({error:"Business not found"});
  if(linked===false)return res.status(404).json({error:"Client or document not found in this business"});
  return res.status(201).json({linked:true});
}));

app.post("/api/businesses/:businessId/clients", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const parsed = clientSchema.safeParse(req.body);
  if (!businessId.success) return res.status(400).json({ error: "Invalid business identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid client details", issues: parsed.error.flatten() });
  const created = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    await client.query("SELECT id FROM businesses WHERE id=$1 FOR UPDATE",[businessId.data]);
    const result = await client.query(
      "INSERT INTO clients (business_id,name,email,phone,contact_label,relationship,company_name,billing_address,physical_address,tax_identifier,preferred_currency,payment_terms_days,notes,status,client_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'CL-' || lpad((COALESCE((SELECT MAX(substring(client_number FROM 4)::integer) FROM clients WHERE business_id=$1 AND client_number ~ '^CL-[0-9]+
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

app.get("/api/businesses/:businessId/catalog", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  const result=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const items=await client.query(
      \`SELECT i.id,i.item_type,i.name,i.sku,i.description,i.currency,i.unit_price,i.unit_label,i.is_available,i.track_stock,i.stock_quantity,i.status,i.created_at,i.updated_at,
       COALESCE((SELECT json_agg(json_build_object('id',d.id,'name',d.name,'discount_type',d.discount_type,'discount_value',d.discount_value,'currency',d.currency,'starts_on',d.starts_on,'ends_on',d.ends_on,'code',d.code,'is_active',d.is_active,'max_redemptions',d.max_redemptions) ORDER BY d.created_at DESC) FROM catalog_discounts d WHERE d.business_id=i.business_id AND d.catalog_item_id=i.id),'[]'::json) AS discounts
       FROM business_catalog_items i WHERE i.business_id=$1 ORDER BY i.item_type,i.name\`,[businessId.data]);
    return items.rows;
  });
  if(!result)return res.status(404).json({error:"Business not found"});
  return res.json({items:result});
}));

app.post("/api/businesses/:businessId/catalog", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),parsed=catalogItemSchema.safeParse(req.body);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid catalogue item",issues:parsed.error.flatten()});
  const item=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      \`INSERT INTO business_catalog_items (business_id,item_type,name,sku,description,currency,unit_price,unit_label,is_available,track_stock,stock_quantity,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id,item_type,name,sku,description,currency,unit_price,unit_label,is_available,track_stock,stock_quantity,status,created_at,updated_at\`,
      [businessId.data,parsed.data.itemType,parsed.data.name,parsed.data.sku||null,parsed.data.description||"",parsed.data.currency,parsed.data.unitPrice,parsed.data.unitLabel,parsed.data.isAvailable,parsed.data.trackStock,parsed.data.trackStock?parsed.data.stockQuantity:null,req.userId]);
    const record=result.rows[0];
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_item.created','catalog_item',$3,$4)",[businessId.data,req.userId,record.id,JSON.stringify({name:record.name,itemType:record.item_type})]);
    return record;
  });
  if(!item)return res.status(404).json({error:"Business not found"});
  return res.status(201).json({item});
}));

app.patch("/api/businesses/:businessId/catalog/:itemId", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),itemId=z.string().uuid().safeParse(req.params.itemId),parsed=catalogItemPatchSchema.safeParse(req.body);
  if(!businessId.success||!itemId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success||!Object.keys(parsed.data||{}).length)return res.status(400).json({error:"At least one valid catalogue field is required"});
  const result=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const before=await client.query("SELECT id,item_type,track_stock FROM business_catalog_items WHERE id=$1 AND business_id=$2",[itemId.data,businessId.data]);
    if(!before.rowCount)return false;
    const x=parsed.data;
    const updated=await client.query(
      \`UPDATE business_catalog_items SET item_type=COALESCE($3,item_type),name=COALESCE($4,name),sku=COALESCE($5,sku),description=COALESCE($6,description),currency=COALESCE($7,currency),unit_price=COALESCE($8,unit_price),unit_label=COALESCE($9,unit_label),is_available=COALESCE($10,is_available),track_stock=COALESCE($11,track_stock),stock_quantity=CASE WHEN $11::boolean IS TRUE THEN $12 WHEN $11::boolean IS FALSE THEN NULL WHEN track_stock THEN COALESCE($12,stock_quantity) ELSE stock_quantity END,status=COALESCE($13,status),updated_at=now()
       WHERE id=$1 AND business_id=$2 RETURNING id,item_type,name,sku,description,currency,unit_price,unit_label,is_available,track_stock,stock_quantity,status,created_at,updated_at\`,
      [itemId.data,businessId.data,x.itemType??null,x.name??null,x.sku??null,x.description??null,x.currency??null,x.unitPrice??null,x.unitLabel??null,x.isAvailable??null,x.trackStock??null,x.stockQuantity??null,x.status??null]);
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_item.updated','catalog_item',$3,$4)",[businessId.data,req.userId,itemId.data,JSON.stringify({changedFields:Object.keys(x)})]);
    return updated.rows[0];
  });
  if(result===null)return res.status(404).json({error:"Business not found"});
  if(result===false)return res.status(404).json({error:"Catalogue item not found"});
  return res.json({item:result});
}));

app.post("/api/businesses/:businessId/catalog/:itemId/discounts", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),itemId=z.string().uuid().safeParse(req.params.itemId),parsed=catalogDiscountSchema.safeParse(req.body);
  if(!businessId.success||!itemId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid discount",issues:parsed.error.flatten()});
  const discount=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const item=await client.query("SELECT id,currency FROM business_catalog_items WHERE id=$1 AND business_id=$2 AND status<>'archived'",[itemId.data,businessId.data]);
    if(!item.rowCount)return false;
    if(parsed.data.discountType==="fixed"&&parsed.data.currency!==item.rows[0].currency)return "currency";
    const result=await client.query(
      \`INSERT INTO catalog_discounts (business_id,catalog_item_id,name,discount_type,discount_value,currency,starts_on,ends_on,code,is_active,max_redemptions,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id,name,discount_type,discount_value,currency,starts_on,ends_on,code,is_active,max_redemptions\`,
      [businessId.data,itemId.data,parsed.data.name,parsed.data.discountType,parsed.data.discountValue,parsed.data.currency??null,parsed.data.startsOn??null,parsed.data.endsOn??null,parsed.data.code||null,parsed.data.isActive,parsed.data.maxRedemptions??null,req.userId]);
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_discount.created','catalog_discount',$3,$4)",[businessId.data,req.userId,result.rows[0].id,JSON.stringify({itemId:itemId.data,name:parsed.data.name})]);
    return result.rows[0];
  });
  if(discount===null)return res.status(404).json({error:"Business not found"});
  if(discount===false)return res.status(404).json({error:"Catalogue item not found"});
  if(discount==="currency")return res.status(400).json({error:"Fixed discount currency must match the catalogue item"});
  return res.status(201).json({discount});
}));

app.patch("/api/businesses/:businessId/catalog/:itemId/discounts/:discountId", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),itemId=z.string().uuid().safeParse(req.params.itemId),discountId=z.string().uuid().safeParse(req.params.discountId),parsed=catalogDiscountPatchSchema.safeParse(req.body);
  if(!businessId.success||!itemId.success||!discountId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success||!Object.keys(parsed.data||{}).length)return res.status(400).json({error:"At least one valid discount field is required"});
  const updated=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      \`UPDATE catalog_discounts d SET name=COALESCE($4,d.name),discount_type=COALESCE($5,d.discount_type),discount_value=COALESCE($6,d.discount_value),currency=CASE WHEN $5='percentage' THEN NULL ELSE COALESCE($7,d.currency) END,starts_on=COALESCE($8,d.starts_on),ends_on=COALESCE($9,d.ends_on),code=COALESCE($10,d.code),is_active=COALESCE($11,d.is_active),max_redemptions=COALESCE($12,d.max_redemptions),updated_at=now()
       WHERE d.id=$3 AND d.catalog_item_id=$2 AND d.business_id=$1
       RETURNING d.id,d.name,d.discount_type,d.discount_value,d.currency,d.starts_on,d.ends_on,d.code,d.is_active,d.max_redemptions\`,
      [businessId.data,itemId.data,discountId.data,parsed.data.name??null,parsed.data.discountType??null,parsed.data.discountValue??null,parsed.data.currency??null,parsed.data.startsOn??null,parsed.data.endsOn??null,parsed.data.code??null,parsed.data.isActive??null,parsed.data.maxRedemptions??null]);
    if(!result.rowCount)return false;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_discount.updated','catalog_discount',$3,$4)",[businessId.data,req.userId,discountId.data,JSON.stringify({changedFields:Object.keys(parsed.data)})]);
    return result.rows[0];
  });
  if(updated===null)return res.status(404).json({error:"Business not found"});
  if(updated===false)return res.status(404).json({error:"Discount not found"});
  return res.json({discount:updated});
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
              COALESCE((SELECT array_agg(p.evidence_transaction_id) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id AND p.evidence_transaction_id IS NOT NULL),ARRAY[]::uuid[]) AS evidence_transaction_ids,
              COALESCE((SELECT json_agg(json_build_object('id',p.id,'amount',p.amount,'currency',p.currency,'paid_on',p.paid_on,'payment_reference',p.payment_reference,'evidence_transaction_id',p.evidence_transaction_id,'created_at',p.created_at) ORDER BY p.paid_on,p.created_at) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id),'[]'::json) AS payments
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
    const business = await client.query("SELECT name FROM businesses WHERE id=$1 FOR UPDATE", [businessId.data]);
    if (!business.rowCount) return null;
    let clientName = parsed.data.clientName?.trim() || "";
    if (parsed.data.clientId) {
      const clientRecord = await client.query("SELECT name FROM clients WHERE id=$1 AND business_id=$2", [parsed.data.clientId, businessId.data]);
      if (!clientRecord.rowCount) return null;
      clientName = clientRecord.rows[0].name;
    }
    const companyInitials = invoiceInitials(business.rows[0].name, 5);
    const clientInitials = clientName ? invoiceInitials(clientName, 4) : "NA";
    const prefix = companyInitials + "-";
    const suffix = "-" + clientInitials;
    const sequence = await client.query("SELECT COALESCE(MAX(substring(invoice_number FROM length($2)+1 FOR length(invoice_number)-length($2)-length($3))::integer),0)+1 AS next_number FROM invoices WHERE business_id=$1 AND invoice_number LIKE $2 || '%' || $3 AND right(invoice_number,length($3))=$3 AND length(invoice_number)>length($2)+length($3) AND substring(invoice_number FROM length($2)+1 FOR length(invoice_number)-length($2)-length($3)) !~ '[^0-9]'", [businessId.data, prefix, suffix]);
    const invoiceNumber = prefix + String(Number(sequence.rows[0].next_number)).padStart(4, "0") + suffix;
    const result = await client.query(
      `INSERT INTO invoices (business_id,client_id,invoice_number,currency,subtotal,tax_amount,status,issued_on,due_on,created_by,client_name,description,vat_applicable)
       VALUES ($1,$2,$3,$4,$5,$6,$13,$7,$8,$9,$10,$11,$12)
       RETURNING id,invoice_number,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable,created_at`,
      [businessId.data, parsed.data.clientId ?? null, invoiceNumber, parsed.data.currency, parsed.data.subtotal, parsed.data.taxAmount, parsed.data.issuedOn, parsed.data.dueOn ?? null, req.userId, clientName || null, parsed.data.description ?? null, parsed.data.vatApplicable, parsed.data.status],
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.issued','invoice',$3,$4)",
      [businessId.data, req.userId, record.id, JSON.stringify({ invoice_number: record.invoice_number, currency: record.currency, subtotal: record.subtotal, tax_amount: record.tax_amount })],
    );
    return { kind: "created" as const, record };
  });
  if (!created) return res.status(404).json({ error: "Business or client not found" });
  return res.status(201).json({ invoice: created.record });
}));

app.patch("/api/businesses/:businessId/invoices/:invoiceId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const invoiceId = z.string().uuid().safeParse(req.params.invoiceId);
  const parsed = invoiceEditSchema.safeParse(req.body);
  if (!businessId.success || !invoiceId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid invoice update", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "finance"].includes(role)) return { kind: "not_allowed" as const };
    const current = await client.query(
      "SELECT id,invoice_number,client_id,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable FROM invoices WHERE id=$1 AND business_id=$2 FOR UPDATE",
      [invoiceId.data, businessId.data],
    );
    if (!current.rowCount) return { kind: "not_found" as const };
    const before = current.rows[0];
    if (!["issued", "overdue"].includes(before.status)) return { kind: "not_editable" as const };
    const nextIssuedOn = parsed.data.issuedOn ?? before.issued_on;
    const nextDueOn = parsed.data.dueOn ?? before.due_on;
    if (nextDueOn && nextDueOn < nextIssuedOn) return { kind: "invalid_dates" as const };
    const payments = await client.query("SELECT 1 FROM invoice_payments WHERE invoice_id=$1 AND business_id=$2 LIMIT 1", [invoiceId.data, businessId.data]);
    if (payments.rowCount) return { kind: "has_payments" as const };
    const result = await client.query(
      "UPDATE invoices SET currency=COALESCE($3,currency), subtotal=COALESCE($4,subtotal), tax_amount=COALESCE($5,tax_amount), issued_on=COALESCE($6,issued_on), due_on=COALESCE($7,due_on), description=COALESCE($8,description), vat_applicable=COALESCE($9,vat_applicable) WHERE id=$1 AND business_id=$2 RETURNING id,invoice_number,client_id,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable,created_at",
      [invoiceId.data,businessId.data,parsed.data.currency??null,parsed.data.subtotal??null,parsed.data.taxAmount??null,
       parsed.data.issuedOn??null,parsed.data.dueOn??null,parsed.data.description??null,parsed.data.vatApplicable??null]
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.updated','invoice',$3,$4)",
      [businessId.data,req.userId,invoiceId.data,JSON.stringify({reason:parsed.data.reason,before,after:record})],
    );
    return { kind: "updated" as const, record };
  });
  if (updated.kind === "not_allowed" || updated.kind === "not_found") return res.status(404).json({ error: "Business or invoice not found" });
  if (updated.kind === "not_editable") return res.status(409).json({ error: "Only unpaid issued or overdue invoices can be edited. Paid, partially paid and void invoices require a separate correction workflow." });
  if (updated.kind === "invalid_dates") return res.status(400).json({ error: "Due date cannot be before the issue date" });
  if (updated.kind === "has_payments") return res.status(409).json({ error: "An invoice with recorded payments cannot be edited. Use a reviewed credit-note or adjustment workflow." });
  return res.json({ invoice: updated.record });
}));

app.post("/api/businesses/:businessId/invoices/:invoiceId/void", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const invoiceId = z.string().uuid().safeParse(req.params.invoiceId);
  const parsed = invoiceVoidSchema.safeParse(req.body);
  if (!businessId.success || !invoiceId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "A void reason of 5 to 500 characters is required." });
  const outcome = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "finance"].includes(role)) return "not_allowed" as const;
    const invoice = await client.query("SELECT id,status FROM invoices WHERE id=$1 AND business_id=$2 FOR UPDATE", [invoiceId.data, businessId.data]);
    if (!invoice.rowCount) return "not_found" as const;
    if (!["issued", "overdue"].includes(invoice.rows[0].status)) return "not_voidable" as const;
    const payments = await client.query("SELECT 1 FROM invoice_payments WHERE invoice_id=$1 AND business_id=$2 LIMIT 1", [invoiceId.data, businessId.data]);
    if (payments.rowCount) return "has_payments" as const;
    await client.query("UPDATE invoices SET status='void' WHERE id=$1 AND business_id=$2", [invoiceId.data, businessId.data]);
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.voided','invoice',$3,$4)", [businessId.data, req.userId, invoiceId.data, JSON.stringify({ reason: parsed.data.reason })]);
    return "voided" as const;
  });
  if (outcome === "not_allowed" || outcome === "not_found") return res.status(404).json({ error: "Business or invoice not found" });
  if (outcome === "not_voidable") return res.status(409).json({ error: "Only unpaid issued or overdue invoices can be voided. Paid or partially paid invoices require a separately reviewed credit-note workflow." });
  if (outcome === "has_payments") return res.status(409).json({ error: "An invoice with recorded payments cannot be voided. Use a separately reviewed credit-note workflow." });
  return res.status(200).json({ status: "void" });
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
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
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
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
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
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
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

app.patch("/api/businesses/:businessId/clients/:clientId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const clientId = z.string().uuid().safeParse(req.params.clientId);
  const parsed = clientSchema.safeParse(req.body);
  if (!businessId.success || !clientId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid client details", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    const result = await client.query(
      "UPDATE clients SET name=$1,email=$2,phone=$3,contact_label=$4,relationship=$5,company_name=$6,billing_address=$7,physical_address=$8,tax_identifier=$9,preferred_currency=$10,payment_terms_days=$11,notes=$12,status=$13,updated_at=now() WHERE id=$14 AND business_id=$15 RETURNING id,name,email,phone,contact_label,relationship,client_number,company_name,billing_address,physical_address,tax_identifier,preferred_currency,payment_terms_days,notes,status,created_at,updated_at",
      [parsed.data.name, parsed.data.email ?? null, parsed.data.phone ?? null, parsed.data.contactLabel || null, parsed.data.relationship || null, parsed.data.companyName ?? null, parsed.data.billingAddress ?? null, parsed.data.physicalAddress ?? null, parsed.data.taxIdentifier ?? null, parsed.data.preferredCurrency ?? null, parsed.data.paymentTermsDays ?? 30, parsed.data.notes ?? null, parsed.data.status ?? "active", clientId.data, businessId.data],
    );
    if (!result.rowCount) return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'client.updated','client',$3,$4)", [businessId.data, req.userId, clientId.data, JSON.stringify({ name: parsed.data.name })]);
    return result.rows[0];
  });
  if (!updated) return res.status(404).json({ error: "Client not found" });
  return res.json({ client: updated });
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

app.patch("/api/businesses/:businessId/projects/:projectId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const projectId = z.string().uuid().safeParse(req.params.projectId);
  const parsed = projectSchema.safeParse(req.body);
  if (!businessId.success || !projectId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid project details", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    const result = await client.query(
      "UPDATE projects SET name=$1,status=$2,due_date=$3,client_label=$4 WHERE id=$5 AND business_id=$6 RETURNING id,name,status,due_date,client_label,created_at",
      [parsed.data.name, parsed.data.status, parsed.data.dueDate ?? null, parsed.data.clientLabel ?? null, projectId.data, businessId.data],
    );
    if (!result.rowCount) return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'project.updated','project',$3,$4)", [businessId.data, req.userId, projectId.data, JSON.stringify({ name: parsed.data.name, status: parsed.data.status })]);
    return result.rows[0];
  });
  if (!updated) return res.status(404).json({ error: "Project not found" });
  return res.json({ project: updated });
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


app.get("/api/businesses/:businessId/documents", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  const documents=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const result=await client.query(
      `SELECT d.id,d.business_id,d.name,d.category,d.document_type,d.issue_date,d.expiry_date,d.issuing_authority,
       d.verification_status,d.verified_by,d.verified_at,d.status,d.original_file_name,d.source,d.source_provider,
       d.extraction_status,d.source_message_id,d.source_email_link,d.notes,d.scan_status,d.scanned_at,d.scan_engine,(NOT $2::boolean OR d.scan_status='clean') AS can_verify,d.created_at,d.updated_at,
       COALESCE((SELECT MAX(v.version_number) FROM business_document_versions v WHERE v.business_id=d.business_id AND v.document_id=d.id),1) AS current_version,
       COALESCE((SELECT json_agg(json_build_object('version',v.version_number,'fileName',v.file_name,'mimeType',v.mime_type,
         'fileSize',v.byte_size,'scanStatus',v.scan_status,'scannedAt',v.scanned_at,'uploadedAt',v.created_at,'uploadedBy',u.display_name) ORDER BY v.version_number)
         FROM business_document_versions v LEFT JOIN users u ON u.id=v.uploaded_by
         WHERE v.business_id=d.business_id AND v.document_id=d.id),'[]'::json) AS versions
       FROM business_documents d WHERE d.business_id=$1 ORDER BY d.updated_at DESC,d.created_at DESC`,
      [businessId.data,config.DOCUMENT_SCAN_REQUIRED],
    );
    return result.rows;
  });
  if(!documents)return res.status(404).json({error:"Business not found"});
  return res.json({documents});
}));

app.post("/api/businesses/:businessId/documents", requireAuth, express.raw({type:"application/octet-stream",limit:config.DOCUMENT_MAX_FILE_BYTES}), asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  const parsed=documentMetadataSchema.safeParse(parseDocumentMetadataHeader(req.get("x-document-metadata")));
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document metadata",issues:parsed.error.flatten()});
  if(!Buffer.isBuffer(req.body)||req.body.length===0)return res.status(400).json({error:"A non-empty document file is required"});
  if(req.body.length>config.DOCUMENT_MAX_FILE_BYTES)return res.status(413).json({error:"Document exceeds the configured upload limit"});
  if(!validDocumentBytes(req.body,parsed.data.mimeType))return res.status(415).json({error:"File content does not match an allowed document type"});
  const allowed=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL",[req.userId,businessId.data]);
  if(!allowed.rowCount||!["owner","admin","operator"].includes(allowed.rows[0].role))return res.status(404).json({error:"Business not found"});
  const scanStatus=config.DOCUMENT_SCAN_REQUIRED?await scanDocumentBytes(req.body,config.CLAMAV_HOST,config.CLAMAV_PORT):"not_scanned";
  const documentId=randomUUID(),versionId=randomUUID(),storageKey=businessId.data+"/"+randomUUID();
  const digest=createHash("sha256").update(req.body).digest("hex");
  await persistDocumentFile(storageKey,req.body);
  try{
    const created=await withTransaction(async client=>{
      const role=await membershipRole(client,req.userId!,businessId.data);
      if(!role||!["owner","admin","operator"].includes(role))return null;
      const inserted=await client.query(
        `INSERT INTO business_documents
         (id,business_id,name,category,document_type,storage_key,sha256,mime_type,byte_size,issue_date,expiry_date,
          issuing_authority,verification_status,status,original_file_name,source,source_provider,extraction_status,
          source_message_id,source_email_link,notes,scan_status,scanned_at,scan_engine,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'unverified',$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
         RETURNING id,name,business_id,verification_status,status,created_at`,
        [documentId,businessId.data,parsed.data.name,parsed.data.category,parsed.data.documentType,storageKey,digest,
         parsed.data.mimeType,req.body.length,parsed.data.issueDate??null,parsed.data.expiryDate??null,
         parsed.data.issuingAuthority??null,parsed.data.status,parsed.data.fileName,parsed.data.source,
         parsed.data.sourceProvider??null,parsed.data.extractionStatus??null,parsed.data.sourceMessageId??null,
         parsed.data.sourceEmailLink??null,parsed.data.notes??null,scanStatus,scanStatus==="clean"?new Date():null,config.DOCUMENT_SCAN_REQUIRED?"ClamAV":null,req.userId],
      );
      const version=await client.query(
        `INSERT INTO business_document_versions (id,business_id,document_id,version_number,storage_key,sha256,mime_type,byte_size,file_name,scan_status,scanned_at,uploaded_by)
         VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [versionId,businessId.data,documentId,storageKey,digest,parsed.data.mimeType,req.body.length,parsed.data.fileName,scanStatus,scanStatus==="clean"?new Date():null,req.userId],
      );
      await client.query("UPDATE business_documents SET current_version_id=$1,updated_at=now() WHERE id=$2 AND business_id=$3",[version.rows[0].id,documentId,businessId.data]);
      await client.query(
        "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.uploaded','business_document',$3,$4)",
        [businessId.data,req.userId,documentId,JSON.stringify({name:parsed.data.name,file_name:parsed.data.fileName,sha256:digest,byte_size:req.body.length,verification_status:"unverified"})],
      );
      return inserted.rows[0];
    });
    if(!created){await removeDocumentFile(storageKey);return res.status(404).json({error:"Business not found"});}
    return res.status(201).json({document:created,sha256:digest});
  }catch(error){await removeDocumentFile(storageKey);throw error;}
}));

app.get("/api/businesses/:businessId/documents/:documentId/versions", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const versions=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const result=await client.query(
      `SELECT v.version_number AS version,v.file_name AS "fileName",v.mime_type AS "mimeType",v.byte_size AS "fileSize",
       v.created_at AS "uploadedAt",v.scan_status AS "scanStatus",v.scanned_at AS "scannedAt",u.display_name AS "uploadedBy"
       FROM business_document_versions v JOIN users u ON u.id=v.uploaded_by
       WHERE v.business_id=$1 AND v.document_id=$2 ORDER BY v.version_number DESC`,
      [businessId.data,documentId.data],
    );
    return result.rows;
  });
  if(!versions)return res.status(404).json({error:"Document not found"});
  return res.json({versions});
}));

app.get("/api/businesses/:businessId/documents/:documentId/download", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const versionQuery=z.object({version:z.coerce.number().int().min(1).optional()}).safeParse(req.query);
  if(!businessId.success||!documentId.success||!versionQuery.success)return res.status(400).json({error:"Invalid document download request"});
  const file=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const result=await client.query(
      `SELECT v.storage_key,v.mime_type,v.file_name,v.sha256
       FROM business_documents d JOIN business_document_versions v ON v.business_id=d.business_id AND v.document_id=d.id
       WHERE d.business_id=$1 AND d.id=$2
         AND v.version_number=COALESCE($3,(SELECT MAX(v2.version_number) FROM business_document_versions v2 WHERE v2.business_id=$1 AND v2.document_id=$2))`,
      [businessId.data,documentId.data,versionQuery.data.version??null],
    );
    return result.rows[0]??null;
  });
  if(!file)return res.status(404).json({error:"Document or version not found"});
  try{
    const bytes=await readFile(documentStoragePath(file.storage_key));
    res.setHeader("Content-Type","application/octet-stream");
    res.setHeader("Content-Disposition","attachment; filename*=UTF-8''"+encodeURIComponent(file.file_name||"document"));
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("ETag",'"'+file.sha256+'"');
    return res.send(bytes);
  }catch{return res.status(404).json({error:"Stored document file is unavailable"});}
}));

app.post("/api/businesses/:businessId/documents/:documentId/versions", requireAuth, express.raw({type:"application/octet-stream",limit:config.DOCUMENT_MAX_FILE_BYTES}), asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const parsed=documentVersionSchema.safeParse(parseDocumentMetadataHeader(req.get("x-document-metadata")));
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document version metadata"});
  if(!Buffer.isBuffer(req.body)||req.body.length===0)return res.status(400).json({error:"A non-empty document file is required"});
  if(req.body.length>config.DOCUMENT_MAX_FILE_BYTES)return res.status(413).json({error:"Document exceeds the configured upload limit"});
  if(!validDocumentBytes(req.body,parsed.data.mimeType))return res.status(415).json({error:"File content does not match an allowed document type"});
  const role=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL",[req.userId,businessId.data]);
  if(!role.rowCount||!["owner","admin","operator"].includes(role.rows[0].role))return res.status(404).json({error:"Document not found"});
  const scanStatus=config.DOCUMENT_SCAN_REQUIRED?await scanDocumentBytes(req.body,config.CLAMAV_HOST,config.CLAMAV_PORT):"not_scanned";
  const storageKey=businessId.data+"/"+randomUUID(),digest=createHash("sha256").update(req.body).digest("hex");
  await persistDocumentFile(storageKey,req.body);
  try{
    const updated=await withTransaction(async client=>{
      const access=await membershipRole(client,req.userId!,businessId.data);
      if(!access||!["owner","admin","operator"].includes(access))return null;
      const doc=await client.query("SELECT id FROM business_documents WHERE id=$1 AND business_id=$2 AND status<>'archived' FOR UPDATE",[documentId.data,businessId.data]);
      if(!doc.rowCount)return null;
      const latest=await client.query("SELECT COALESCE(MAX(version_number),0)+1 AS next_version FROM business_document_versions WHERE business_id=$1 AND document_id=$2",[businessId.data,documentId.data]);
      const versionNumber=Number(latest.rows[0].next_version);
      const version=await client.query(
        `INSERT INTO business_document_versions (business_id,document_id,version_number,storage_key,sha256,mime_type,byte_size,file_name,scan_status,scanned_at,uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [businessId.data,documentId.data,versionNumber,storageKey,digest,parsed.data.mimeType,req.body.length,parsed.data.fileName,scanStatus,scanStatus==="clean"?new Date():null,req.userId],
      );
      await client.query(
        `UPDATE business_documents SET storage_key=$1,sha256=$2,mime_type=$3,byte_size=$4,original_file_name=$5,
         current_version_id=$6,verification_status='unverified',verified_by=NULL,verified_at=NULL,scan_status=$7,scanned_at=$8,scan_engine=$9,updated_at=now()
         WHERE id=$10 AND business_id=$11`,
        [storageKey,digest,parsed.data.mimeType,req.body.length,parsed.data.fileName,version.rows[0].id,scanStatus,scanStatus==="clean"?new Date():null,config.DOCUMENT_SCAN_REQUIRED?"ClamAV":null,documentId.data,businessId.data],
      );
      await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.version_uploaded','business_document',$3,$4)",[businessId.data,req.userId,documentId.data,JSON.stringify({version:versionNumber,file_name:parsed.data.fileName,sha256:digest,byte_size:req.body.length})]);
      return {version:versionNumber};
    });
    if(!updated){await removeDocumentFile(storageKey);return res.status(404).json({error:"Document not found"});}
    return res.status(201).json({version:updated.version,sha256:digest});
  }catch(error){await removeDocumentFile(storageKey);throw error;}
}));

app.patch("/api/businesses/:businessId/documents/:documentId", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const parsed=documentUpdateSchema.safeParse(req.body);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document metadata",issues:parsed.error.flatten()});
  const updated=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      `UPDATE business_documents SET name=$1,category=$2,document_type=$3,issue_date=$4,expiry_date=$5,
       issuing_authority=$6,status=$7,source=$8,source_provider=$9,extraction_status=$10,
       source_message_id=$11,source_email_link=$12,notes=$13,updated_at=now()
       WHERE id=$14 AND business_id=$15 RETURNING id,name,status,verification_status,updated_at`,
      [parsed.data.name,parsed.data.category,parsed.data.documentType,parsed.data.issueDate??null,parsed.data.expiryDate??null,
       parsed.data.issuingAuthority??null,parsed.data.status,parsed.data.source,parsed.data.sourceProvider??null,
       parsed.data.extractionStatus??null,parsed.data.sourceMessageId??null,parsed.data.sourceEmailLink??null,
       parsed.data.notes??null,documentId.data,businessId.data],
    );
    if(!result.rowCount)return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.metadata_updated','business_document',$3,$4)",[businessId.data,req.userId,documentId.data,JSON.stringify({name:parsed.data.name,status:parsed.data.status})]);
    return result.rows[0];
  });
  if(!updated)return res.status(404).json({error:"Document not found"});
  return res.json({document:updated});
}));

app.patch("/api/businesses/:businessId/documents/:documentId/verification", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const parsed=documentVerificationSchema.safeParse(req.body);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid verification decision",issues:parsed.error.flatten()});
  const result=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","finance"].includes(role))return null;
    const existing=await client.query("SELECT scan_status FROM business_documents WHERE id=$1 AND business_id=$2 AND status<>'archived' FOR UPDATE",[documentId.data,businessId.data]);
    if(!existing.rowCount)return null;
    if(config.DOCUMENT_SCAN_REQUIRED&&existing.rows[0].scan_status!=="clean")return {scanRequired:true as const};
    const updated=await client.query(
      "UPDATE business_documents SET verification_status=$1,verified_by=$2,verified_at=now(),updated_at=now() WHERE id=$3 AND business_id=$4 RETURNING id,verification_status,verified_by,verified_at",
      [parsed.data.decision,req.userId,documentId.data,businessId.data],
    );
    if(!updated.rowCount)return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,$3,'business_document',$4,$5)",[businessId.data,req.userId,"document."+parsed.data.decision,documentId.data,JSON.stringify({note:parsed.data.note})]);
    return {document:updated.rows[0]};
  });
  if(!result)return res.status(404).json({error:"Document not found"});
  if("scanRequired" in result)return res.status(409).json({error:"Document must pass required malware scanning before verification"});
  return res.json({document:result.document});
}));

app.delete("/api/businesses/:businessId/documents/:documentId", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const archived=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin"].includes(role))return false;
    const result=await client.query("UPDATE business_documents SET status='archived',updated_at=now() WHERE id=$1 AND business_id=$2 AND status<>'archived' RETURNING id",[documentId.data,businessId.data]);
    if(!result.rowCount)return false;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.archived','business_document',$3,'{}')",[businessId.data,req.userId,documentId.data]);
    return true;
  });
  if(!archived)return res.status(404).json({error:"Document not found"});
  return res.status(204).end();
}));

app.get("/api/businesses/:businessId/document-requirements", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  const result=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const row=await client.query("SELECT requirements,updated_at FROM business_document_requirements WHERE business_id=$1",[businessId.data]);
    return row.rows[0]??{requirements:[]};
  });
  if(!result)return res.status(404).json({error:"Business not found"});
  return res.json({requirements:result.requirements,updatedAt:result.updated_at??null});
}));

app.put("/api/businesses/:businessId/document-requirements", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),parsed=documentRequirementsSchema.safeParse(req.body);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document requirements",issues:parsed.error.flatten()});
  const saved=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      "INSERT INTO business_document_requirements (business_id,requirements,updated_by) VALUES ($1,$2,$3) ON CONFLICT (business_id) DO UPDATE SET requirements=EXCLUDED.requirements,updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING requirements,updated_at",
      [businessId.data,JSON.stringify(parsed.data.requirements),req.userId],
    );
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.requirements_updated','business',$1,$3)",[businessId.data,req.userId,JSON.stringify({count:parsed.data.requirements.length})]);
    return result.rows[0];
  });
  if(!saved)return res.status(404).json({error:"Business not found"});
  return res.json({requirements:saved.requirements,updatedAt:saved.updated_at});
}));

app.get("/api/tasks", requireAuth, asyncRoute(async (req,res)=>{
  const result=await pool.query(
    `SELECT t.id,t.business_id,t.workspace,t.title,t.category,t.priority,t.due_date,t.is_done,t.completed_at,t.created_at
     FROM founder_tasks t
     WHERE t.owner_user_id=$1 OR (t.business_id IS NOT NULL AND EXISTS(
       SELECT 1 FROM business_memberships m WHERE m.business_id=t.business_id AND m.user_id=$1 AND m.revoked_at IS NULL))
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
    const result=await client.query(
      "UPDATE founder_tasks SET title=COALESCE($1,title),category=COALESCE($2,category),priority=COALESCE($3,priority),due_date=CASE WHEN $4 THEN $5::date ELSE due_date END,is_done=COALESCE($6,is_done),completed_at=CASE WHEN $6 IS NULL THEN completed_at WHEN $6 THEN now() ELSE NULL END,updated_at=now() WHERE id=$7 RETURNING id,business_id,workspace,title,category,priority,due_date,is_done,completed_at,created_at",
      [parsed.data.title??null,parsed.data.category??null,parsed.data.priority??null,parsed.data.dueDate!==undefined,parsed.data.dueDate??null,parsed.data.isDone??null,taskId.data],
    );
    if(task.business_id)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,$3,'task',$4,$5)",[task.business_id,req.userId,parsed.data.isDone===undefined?"task.updated":parsed.data.isDone?"task.completed":"task.reopened",taskId.data,JSON.stringify(parsed.data)]);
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
    `SELECT e.id,e.business_id,e.owner_user_id,e.title,e.category,e.day_name,e.starts_at,e.ends_at,e.created_at
     FROM founder_events e
     WHERE (e.business_id IS NULL AND e.owner_user_id=$1) OR (e.business_id IS NOT NULL AND EXISTS(
       SELECT 1 FROM business_memberships m WHERE m.business_id=e.business_id AND m.user_id=$1 AND m.revoked_at IS NULL))
     ORDER BY e.day_name,e.starts_at LIMIT 500`,
    [req.userId],
  );
  return res.json({events:result.rows});
}));

app.post("/api/events", requireAuth, asyncRoute(async (req,res)=>{
  const parsed=eventSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Invalid calendar event",issues:parsed.error.flatten()});
  if(parsed.data.businessId){
    const role=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL",[req.userId,parsed.data.businessId]);
    if(!role.rowCount||!["owner","admin","operator"].includes(role.rows[0].role))return res.status(404).json({error:"Business not found"});
  }
  const result=await pool.query(
    "INSERT INTO founder_events (owner_user_id,business_id,title,category,day_name,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,business_id,title,category,day_name,starts_at,ends_at,created_at",
    [req.userId,parsed.data.businessId??null,parsed.data.title,parsed.data.category,parsed.data.day,parsed.data.start,parsed.data.end],
  );
  return res.status(201).json({event:result.rows[0]});
}));

app.patch("/api/events/:eventId", requireAuth, asyncRoute(async (req,res)=>{
  const eventId=z.string().uuid().safeParse(req.params.eventId);
  const parsed=eventUpdateSchema.safeParse(req.body);
  if(!eventId.success)return res.status(400).json({error:"Invalid event identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid calendar event",issues:parsed.error.flatten()});
  const updated=await withTransaction(async client=>{
    const current=await client.query("SELECT id,business_id,owner_user_id FROM founder_events WHERE id=$1 FOR UPDATE",[eventId.data]);
    if(!current.rowCount||current.rows[0].owner_user_id!==req.userId)return null;
    const businessId=current.rows[0].business_id;
    if(businessId){
      const role=await membershipRole(client,req.userId!,businessId);
      if(!role||!["owner","admin","operator"].includes(role))return null;
    }
    const result=await client.query("UPDATE founder_events SET title=$1,category=$2,day_name=$3,starts_at=$4,ends_at=$5,updated_at=now() WHERE id=$6 RETURNING id,business_id,owner_user_id,title,category,day_name,starts_at,ends_at,created_at,updated_at",[parsed.data.title,parsed.data.category,parsed.data.day,parsed.data.start,parsed.data.end,eventId.data]);
    if(businessId)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'event.updated','founder_event',$3,$4)",[businessId,req.userId,eventId.data,JSON.stringify(parsed.data)]);
    return result.rows[0];
  });
  if(!updated)return res.status(404).json({error:"Event not found"});
  return res.json({event:updated});
}));

app.delete("/api/events/:eventId", requireAuth, asyncRoute(async (req,res)=>{
  const eventId=z.string().uuid().safeParse(req.params.eventId);
  if(!eventId.success)return res.status(400).json({error:"Invalid event identifier"});
  const deleted=await withTransaction(async client=>{
    const current=await client.query("SELECT business_id,owner_user_id FROM founder_events WHERE id=$1 FOR UPDATE",[eventId.data]);
    if(!current.rowCount||current.rows[0].owner_user_id!==req.userId)return false;
    if(current.rows[0].business_id){
      const role=await membershipRole(client,req.userId!,current.rows[0].business_id);
      if(!role||!["owner","admin","operator"].includes(role))return false;
    }
    const result=await client.query("DELETE FROM founder_events WHERE id=$1 AND owner_user_id=$2 RETURNING id",[eventId.data,req.userId]);
    return Boolean(result.rowCount);
  });
  if(!deleted)return res.status(404).json({error:"Event not found"});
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
),0)+1)::text,5,'0')) RETURNING id,name,email,phone,contact_label,relationship,client_number,company_name,billing_address,physical_address,tax_identifier,preferred_currency,payment_terms_days,notes,status,created_at,updated_at",
      [businessId.data, parsed.data.name, parsed.data.email ?? null, parsed.data.phone ?? null, parsed.data.contactLabel ?? null, parsed.data.relationship ?? null, parsed.data.companyName ?? null, parsed.data.billingAddress ?? null, parsed.data.physicalAddress ?? null, parsed.data.taxIdentifier ?? null, parsed.data.preferredCurrency ?? null, parsed.data.paymentTermsDays ?? 30, parsed.data.notes ?? null, parsed.data.status ?? "active"],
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

app.get("/api/businesses/:businessId/catalog", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  const result=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const items=await client.query(
      \`SELECT i.id,i.item_type,i.name,i.sku,i.description,i.currency,i.unit_price,i.unit_label,i.is_available,i.track_stock,i.stock_quantity,i.status,i.created_at,i.updated_at,
       COALESCE((SELECT json_agg(json_build_object('id',d.id,'name',d.name,'discount_type',d.discount_type,'discount_value',d.discount_value,'currency',d.currency,'starts_on',d.starts_on,'ends_on',d.ends_on,'code',d.code,'is_active',d.is_active,'max_redemptions',d.max_redemptions) ORDER BY d.created_at DESC) FROM catalog_discounts d WHERE d.business_id=i.business_id AND d.catalog_item_id=i.id),'[]'::json) AS discounts
       FROM business_catalog_items i WHERE i.business_id=$1 ORDER BY i.item_type,i.name\`,[businessId.data]);
    return items.rows;
  });
  if(!result)return res.status(404).json({error:"Business not found"});
  return res.json({items:result});
}));

app.post("/api/businesses/:businessId/catalog", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),parsed=catalogItemSchema.safeParse(req.body);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid catalogue item",issues:parsed.error.flatten()});
  const item=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      \`INSERT INTO business_catalog_items (business_id,item_type,name,sku,description,currency,unit_price,unit_label,is_available,track_stock,stock_quantity,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id,item_type,name,sku,description,currency,unit_price,unit_label,is_available,track_stock,stock_quantity,status,created_at,updated_at\`,
      [businessId.data,parsed.data.itemType,parsed.data.name,parsed.data.sku||null,parsed.data.description||"",parsed.data.currency,parsed.data.unitPrice,parsed.data.unitLabel,parsed.data.isAvailable,parsed.data.trackStock,parsed.data.trackStock?parsed.data.stockQuantity:null,req.userId]);
    const record=result.rows[0];
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_item.created','catalog_item',$3,$4)",[businessId.data,req.userId,record.id,JSON.stringify({name:record.name,itemType:record.item_type})]);
    return record;
  });
  if(!item)return res.status(404).json({error:"Business not found"});
  return res.status(201).json({item});
}));

app.patch("/api/businesses/:businessId/catalog/:itemId", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),itemId=z.string().uuid().safeParse(req.params.itemId),parsed=catalogItemSchema.partial().strict().safeParse(req.body);
  if(!businessId.success||!itemId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success||!Object.keys(parsed.data||{}).length)return res.status(400).json({error:"At least one valid catalogue field is required"});
  const result=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const before=await client.query("SELECT id,item_type,track_stock FROM business_catalog_items WHERE id=$1 AND business_id=$2",[itemId.data,businessId.data]);
    if(!before.rowCount)return false;
    const x=parsed.data;
    const updated=await client.query(
      \`UPDATE business_catalog_items SET item_type=COALESCE($3,item_type),name=COALESCE($4,name),sku=COALESCE($5,sku),description=COALESCE($6,description),currency=COALESCE($7,currency),unit_price=COALESCE($8,unit_price),unit_label=COALESCE($9,unit_label),is_available=COALESCE($10,is_available),track_stock=COALESCE($11,track_stock),stock_quantity=CASE WHEN $11::boolean IS TRUE THEN $12 WHEN $11::boolean IS FALSE THEN NULL WHEN track_stock THEN COALESCE($12,stock_quantity) ELSE stock_quantity END,status=COALESCE($13,status),updated_at=now()
       WHERE id=$1 AND business_id=$2 RETURNING id,item_type,name,sku,description,currency,unit_price,unit_label,is_available,track_stock,stock_quantity,status,created_at,updated_at\`,
      [itemId.data,businessId.data,x.itemType??null,x.name??null,x.sku??null,x.description??null,x.currency??null,x.unitPrice??null,x.unitLabel??null,x.isAvailable??null,x.trackStock??null,x.stockQuantity??null,x.status??null]);
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_item.updated','catalog_item',$3,$4)",[businessId.data,req.userId,itemId.data,JSON.stringify({changedFields:Object.keys(x)})]);
    return updated.rows[0];
  });
  if(result===null)return res.status(404).json({error:"Business not found"});
  if(result===false)return res.status(404).json({error:"Catalogue item not found"});
  return res.json({item:result});
}));

app.post("/api/businesses/:businessId/catalog/:itemId/discounts", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),itemId=z.string().uuid().safeParse(req.params.itemId),parsed=catalogDiscountSchema.safeParse(req.body);
  if(!businessId.success||!itemId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid discount",issues:parsed.error.flatten()});
  const discount=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const item=await client.query("SELECT id,currency FROM business_catalog_items WHERE id=$1 AND business_id=$2 AND status<>'archived'",[itemId.data,businessId.data]);
    if(!item.rowCount)return false;
    if(parsed.data.discountType==="fixed"&&parsed.data.currency!==item.rows[0].currency)return "currency";
    const result=await client.query(
      \`INSERT INTO catalog_discounts (business_id,catalog_item_id,name,discount_type,discount_value,currency,starts_on,ends_on,code,is_active,max_redemptions,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id,name,discount_type,discount_value,currency,starts_on,ends_on,code,is_active,max_redemptions\`,
      [businessId.data,itemId.data,parsed.data.name,parsed.data.discountType,parsed.data.discountValue,parsed.data.currency??null,parsed.data.startsOn??null,parsed.data.endsOn??null,parsed.data.code||null,parsed.data.isActive,parsed.data.maxRedemptions??null,req.userId]);
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_discount.created','catalog_discount',$3,$4)",[businessId.data,req.userId,result.rows[0].id,JSON.stringify({itemId:itemId.data,name:parsed.data.name})]);
    return result.rows[0];
  });
  if(discount===null)return res.status(404).json({error:"Business not found"});
  if(discount===false)return res.status(404).json({error:"Catalogue item not found"});
  if(discount==="currency")return res.status(400).json({error:"Fixed discount currency must match the catalogue item"});
  return res.status(201).json({discount});
}));

app.patch("/api/businesses/:businessId/catalog/:itemId/discounts/:discountId", requireAuth, asyncRoute(async(req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),itemId=z.string().uuid().safeParse(req.params.itemId),discountId=z.string().uuid().safeParse(req.params.discountId),parsed=catalogDiscountSchema.partial().strict().safeParse(req.body);
  if(!businessId.success||!itemId.success||!discountId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success||!Object.keys(parsed.data||{}).length)return res.status(400).json({error:"At least one valid discount field is required"});
  const updated=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      \`UPDATE catalog_discounts d SET name=COALESCE($4,d.name),discount_type=COALESCE($5,d.discount_type),discount_value=COALESCE($6,d.discount_value),currency=CASE WHEN $5='percentage' THEN NULL ELSE COALESCE($7,d.currency) END,starts_on=COALESCE($8,d.starts_on),ends_on=COALESCE($9,d.ends_on),code=COALESCE($10,d.code),is_active=COALESCE($11,d.is_active),max_redemptions=COALESCE($12,d.max_redemptions),updated_at=now()
       WHERE d.id=$3 AND d.catalog_item_id=$2 AND d.business_id=$1
       RETURNING d.id,d.name,d.discount_type,d.discount_value,d.currency,d.starts_on,d.ends_on,d.code,d.is_active,d.max_redemptions\`,
      [businessId.data,itemId.data,discountId.data,parsed.data.name??null,parsed.data.discountType??null,parsed.data.discountValue??null,parsed.data.currency??null,parsed.data.startsOn??null,parsed.data.endsOn??null,parsed.data.code??null,parsed.data.isActive??null,parsed.data.maxRedemptions??null]);
    if(!result.rowCount)return false;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'catalog_discount.updated','catalog_discount',$3,$4)",[businessId.data,req.userId,discountId.data,JSON.stringify({changedFields:Object.keys(parsed.data)})]);
    return result.rows[0];
  });
  if(updated===null)return res.status(404).json({error:"Business not found"});
  if(updated===false)return res.status(404).json({error:"Discount not found"});
  return res.json({discount:updated});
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
              COALESCE((SELECT array_agg(p.evidence_transaction_id) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id AND p.evidence_transaction_id IS NOT NULL),ARRAY[]::uuid[]) AS evidence_transaction_ids,
              COALESCE((SELECT json_agg(json_build_object('id',p.id,'amount',p.amount,'currency',p.currency,'paid_on',p.paid_on,'payment_reference',p.payment_reference,'evidence_transaction_id',p.evidence_transaction_id,'created_at',p.created_at) ORDER BY p.paid_on,p.created_at) FROM invoice_payments p WHERE p.invoice_id=i.id AND p.business_id=i.business_id),'[]'::json) AS payments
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
    const business = await client.query("SELECT name FROM businesses WHERE id=$1 FOR UPDATE", [businessId.data]);
    if (!business.rowCount) return null;
    let clientName = parsed.data.clientName?.trim() || "";
    if (parsed.data.clientId) {
      const clientRecord = await client.query("SELECT name FROM clients WHERE id=$1 AND business_id=$2", [parsed.data.clientId, businessId.data]);
      if (!clientRecord.rowCount) return null;
      clientName = clientRecord.rows[0].name;
    }
    const companyInitials = invoiceInitials(business.rows[0].name, 5);
    const clientInitials = clientName ? invoiceInitials(clientName, 4) : "NA";
    const prefix = companyInitials + "-";
    const suffix = "-" + clientInitials;
    const sequence = await client.query("SELECT COALESCE(MAX(substring(invoice_number FROM length($2)+1 FOR length(invoice_number)-length($2)-length($3))::integer),0)+1 AS next_number FROM invoices WHERE business_id=$1 AND invoice_number LIKE $2 || '%' || $3 AND right(invoice_number,length($3))=$3 AND length(invoice_number)>length($2)+length($3) AND substring(invoice_number FROM length($2)+1 FOR length(invoice_number)-length($2)-length($3)) !~ '[^0-9]'", [businessId.data, prefix, suffix]);
    const invoiceNumber = prefix + String(Number(sequence.rows[0].next_number)).padStart(4, "0") + suffix;
    const result = await client.query(
      `INSERT INTO invoices (business_id,client_id,invoice_number,currency,subtotal,tax_amount,status,issued_on,due_on,created_by,client_name,description,vat_applicable)
       VALUES ($1,$2,$3,$4,$5,$6,$13,$7,$8,$9,$10,$11,$12)
       RETURNING id,invoice_number,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable,created_at`,
      [businessId.data, parsed.data.clientId ?? null, invoiceNumber, parsed.data.currency, parsed.data.subtotal, parsed.data.taxAmount, parsed.data.issuedOn, parsed.data.dueOn ?? null, req.userId, clientName || null, parsed.data.description ?? null, parsed.data.vatApplicable, parsed.data.status],
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.issued','invoice',$3,$4)",
      [businessId.data, req.userId, record.id, JSON.stringify({ invoice_number: record.invoice_number, currency: record.currency, subtotal: record.subtotal, tax_amount: record.tax_amount })],
    );
    return { kind: "created" as const, record };
  });
  if (!created) return res.status(404).json({ error: "Business or client not found" });
  return res.status(201).json({ invoice: created.record });
}));

app.patch("/api/businesses/:businessId/invoices/:invoiceId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const invoiceId = z.string().uuid().safeParse(req.params.invoiceId);
  const parsed = invoiceEditSchema.safeParse(req.body);
  if (!businessId.success || !invoiceId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid invoice update", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "finance"].includes(role)) return { kind: "not_allowed" as const };
    const current = await client.query(
      "SELECT id,invoice_number,client_id,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable FROM invoices WHERE id=$1 AND business_id=$2 FOR UPDATE",
      [invoiceId.data, businessId.data],
    );
    if (!current.rowCount) return { kind: "not_found" as const };
    const before = current.rows[0];
    if (!["issued", "overdue"].includes(before.status)) return { kind: "not_editable" as const };
    const nextIssuedOn = parsed.data.issuedOn ?? before.issued_on;
    const nextDueOn = parsed.data.dueOn ?? before.due_on;
    if (nextDueOn && nextDueOn < nextIssuedOn) return { kind: "invalid_dates" as const };
    const payments = await client.query("SELECT 1 FROM invoice_payments WHERE invoice_id=$1 AND business_id=$2 LIMIT 1", [invoiceId.data, businessId.data]);
    if (payments.rowCount) return { kind: "has_payments" as const };
    const result = await client.query(
      "UPDATE invoices SET currency=COALESCE($3,currency), subtotal=COALESCE($4,subtotal), tax_amount=COALESCE($5,tax_amount), issued_on=COALESCE($6,issued_on), due_on=COALESCE($7,due_on), description=COALESCE($8,description), vat_applicable=COALESCE($9,vat_applicable) WHERE id=$1 AND business_id=$2 RETURNING id,invoice_number,client_id,currency,subtotal,tax_amount,status,issued_on,due_on,client_name,description,vat_applicable,created_at",
      [invoiceId.data,businessId.data,parsed.data.currency??null,parsed.data.subtotal??null,parsed.data.taxAmount??null,
       parsed.data.issuedOn??null,parsed.data.dueOn??null,parsed.data.description??null,parsed.data.vatApplicable??null]
    );
    const record = result.rows[0];
    await client.query(
      "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.updated','invoice',$3,$4)",
      [businessId.data,req.userId,invoiceId.data,JSON.stringify({reason:parsed.data.reason,before,after:record})],
    );
    return { kind: "updated" as const, record };
  });
  if (updated.kind === "not_allowed" || updated.kind === "not_found") return res.status(404).json({ error: "Business or invoice not found" });
  if (updated.kind === "not_editable") return res.status(409).json({ error: "Only unpaid issued or overdue invoices can be edited. Paid, partially paid and void invoices require a separate correction workflow." });
  if (updated.kind === "invalid_dates") return res.status(400).json({ error: "Due date cannot be before the issue date" });
  if (updated.kind === "has_payments") return res.status(409).json({ error: "An invoice with recorded payments cannot be edited. Use a reviewed credit-note or adjustment workflow." });
  return res.json({ invoice: updated.record });
}));

app.post("/api/businesses/:businessId/invoices/:invoiceId/void", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const invoiceId = z.string().uuid().safeParse(req.params.invoiceId);
  const parsed = invoiceVoidSchema.safeParse(req.body);
  if (!businessId.success || !invoiceId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "A void reason of 5 to 500 characters is required." });
  const outcome = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "finance"].includes(role)) return "not_allowed" as const;
    const invoice = await client.query("SELECT id,status FROM invoices WHERE id=$1 AND business_id=$2 FOR UPDATE", [invoiceId.data, businessId.data]);
    if (!invoice.rowCount) return "not_found" as const;
    if (!["issued", "overdue"].includes(invoice.rows[0].status)) return "not_voidable" as const;
    const payments = await client.query("SELECT 1 FROM invoice_payments WHERE invoice_id=$1 AND business_id=$2 LIMIT 1", [invoiceId.data, businessId.data]);
    if (payments.rowCount) return "has_payments" as const;
    await client.query("UPDATE invoices SET status='void' WHERE id=$1 AND business_id=$2", [invoiceId.data, businessId.data]);
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'invoice.voided','invoice',$3,$4)", [businessId.data, req.userId, invoiceId.data, JSON.stringify({ reason: parsed.data.reason })]);
    return "voided" as const;
  });
  if (outcome === "not_allowed" || outcome === "not_found") return res.status(404).json({ error: "Business or invoice not found" });
  if (outcome === "not_voidable") return res.status(409).json({ error: "Only unpaid issued or overdue invoices can be voided. Paid or partially paid invoices require a separately reviewed credit-note workflow." });
  if (outcome === "has_payments") return res.status(409).json({ error: "An invoice with recorded payments cannot be voided. Use a separately reviewed credit-note workflow." });
  return res.status(200).json({ status: "void" });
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
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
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
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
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
      "SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL FOR SHARE",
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

app.patch("/api/businesses/:businessId/clients/:clientId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const clientId = z.string().uuid().safeParse(req.params.clientId);
  const parsed = clientSchema.safeParse(req.body);
  if (!businessId.success || !clientId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid client details", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    const result = await client.query(
      "UPDATE clients SET name=$1,email=$2,phone=$3,contact_label=$4,relationship=$5 WHERE id=$6 AND business_id=$7 RETURNING id,name,email,phone,contact_label,relationship,created_at",
      [parsed.data.name, parsed.data.email ?? null, parsed.data.phone ?? null, parsed.data.contactLabel || null, parsed.data.relationship || null, clientId.data, businessId.data],
    );
    if (!result.rowCount) return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'client.updated','client',$3,$4)", [businessId.data, req.userId, clientId.data, JSON.stringify({ name: parsed.data.name })]);
    return result.rows[0];
  });
  if (!updated) return res.status(404).json({ error: "Client not found" });
  return res.json({ client: updated });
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

app.patch("/api/businesses/:businessId/projects/:projectId", requireAuth, asyncRoute(async (req, res) => {
  const businessId = z.string().uuid().safeParse(req.params.businessId);
  const projectId = z.string().uuid().safeParse(req.params.projectId);
  const parsed = projectSchema.safeParse(req.body);
  if (!businessId.success || !projectId.success) return res.status(400).json({ error: "Invalid resource identifier" });
  if (!parsed.success) return res.status(400).json({ error: "Invalid project details", issues: parsed.error.flatten() });
  const updated = await withTransaction(async client => {
    const role = await membershipRole(client, req.userId!, businessId.data);
    if (!role || !["owner", "admin", "operator"].includes(role)) return null;
    const result = await client.query(
      "UPDATE projects SET name=$1,status=$2,due_date=$3,client_label=$4 WHERE id=$5 AND business_id=$6 RETURNING id,name,status,due_date,client_label,created_at",
      [parsed.data.name, parsed.data.status, parsed.data.dueDate ?? null, parsed.data.clientLabel ?? null, projectId.data, businessId.data],
    );
    if (!result.rowCount) return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'project.updated','project',$3,$4)", [businessId.data, req.userId, projectId.data, JSON.stringify({ name: parsed.data.name, status: parsed.data.status })]);
    return result.rows[0];
  });
  if (!updated) return res.status(404).json({ error: "Project not found" });
  return res.json({ project: updated });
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


app.get("/api/businesses/:businessId/documents", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  const documents=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const result=await client.query(
      `SELECT d.id,d.business_id,d.name,d.category,d.document_type,d.issue_date,d.expiry_date,d.issuing_authority,
       d.verification_status,d.verified_by,d.verified_at,d.status,d.original_file_name,d.source,d.source_provider,
       d.extraction_status,d.source_message_id,d.source_email_link,d.notes,d.scan_status,d.scanned_at,d.scan_engine,(NOT $2::boolean OR d.scan_status='clean') AS can_verify,d.created_at,d.updated_at,
       COALESCE((SELECT MAX(v.version_number) FROM business_document_versions v WHERE v.business_id=d.business_id AND v.document_id=d.id),1) AS current_version,
       COALESCE((SELECT json_agg(json_build_object('version',v.version_number,'fileName',v.file_name,'mimeType',v.mime_type,
         'fileSize',v.byte_size,'scanStatus',v.scan_status,'scannedAt',v.scanned_at,'uploadedAt',v.created_at,'uploadedBy',u.display_name) ORDER BY v.version_number)
         FROM business_document_versions v LEFT JOIN users u ON u.id=v.uploaded_by
         WHERE v.business_id=d.business_id AND v.document_id=d.id),'[]'::json) AS versions
       FROM business_documents d WHERE d.business_id=$1 ORDER BY d.updated_at DESC,d.created_at DESC`,
      [businessId.data,config.DOCUMENT_SCAN_REQUIRED],
    );
    return result.rows;
  });
  if(!documents)return res.status(404).json({error:"Business not found"});
  return res.json({documents});
}));

app.post("/api/businesses/:businessId/documents", requireAuth, express.raw({type:"application/octet-stream",limit:config.DOCUMENT_MAX_FILE_BYTES}), asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  const parsed=documentMetadataSchema.safeParse(parseDocumentMetadataHeader(req.get("x-document-metadata")));
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document metadata",issues:parsed.error.flatten()});
  if(!Buffer.isBuffer(req.body)||req.body.length===0)return res.status(400).json({error:"A non-empty document file is required"});
  if(req.body.length>config.DOCUMENT_MAX_FILE_BYTES)return res.status(413).json({error:"Document exceeds the configured upload limit"});
  if(!validDocumentBytes(req.body,parsed.data.mimeType))return res.status(415).json({error:"File content does not match an allowed document type"});
  const allowed=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL",[req.userId,businessId.data]);
  if(!allowed.rowCount||!["owner","admin","operator"].includes(allowed.rows[0].role))return res.status(404).json({error:"Business not found"});
  const scanStatus=config.DOCUMENT_SCAN_REQUIRED?await scanDocumentBytes(req.body,config.CLAMAV_HOST,config.CLAMAV_PORT):"not_scanned";
  const documentId=randomUUID(),versionId=randomUUID(),storageKey=businessId.data+"/"+randomUUID();
  const digest=createHash("sha256").update(req.body).digest("hex");
  await persistDocumentFile(storageKey,req.body);
  try{
    const created=await withTransaction(async client=>{
      const role=await membershipRole(client,req.userId!,businessId.data);
      if(!role||!["owner","admin","operator"].includes(role))return null;
      const inserted=await client.query(
        `INSERT INTO business_documents
         (id,business_id,name,category,document_type,storage_key,sha256,mime_type,byte_size,issue_date,expiry_date,
          issuing_authority,verification_status,status,original_file_name,source,source_provider,extraction_status,
          source_message_id,source_email_link,notes,scan_status,scanned_at,scan_engine,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'unverified',$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
         RETURNING id,name,business_id,verification_status,status,created_at`,
        [documentId,businessId.data,parsed.data.name,parsed.data.category,parsed.data.documentType,storageKey,digest,
         parsed.data.mimeType,req.body.length,parsed.data.issueDate??null,parsed.data.expiryDate??null,
         parsed.data.issuingAuthority??null,parsed.data.status,parsed.data.fileName,parsed.data.source,
         parsed.data.sourceProvider??null,parsed.data.extractionStatus??null,parsed.data.sourceMessageId??null,
         parsed.data.sourceEmailLink??null,parsed.data.notes??null,scanStatus,scanStatus==="clean"?new Date():null,config.DOCUMENT_SCAN_REQUIRED?"ClamAV":null,req.userId],
      );
      const version=await client.query(
        `INSERT INTO business_document_versions (id,business_id,document_id,version_number,storage_key,sha256,mime_type,byte_size,file_name,scan_status,scanned_at,uploaded_by)
         VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [versionId,businessId.data,documentId,storageKey,digest,parsed.data.mimeType,req.body.length,parsed.data.fileName,scanStatus,scanStatus==="clean"?new Date():null,req.userId],
      );
      await client.query("UPDATE business_documents SET current_version_id=$1,updated_at=now() WHERE id=$2 AND business_id=$3",[version.rows[0].id,documentId,businessId.data]);
      await client.query(
        "INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.uploaded','business_document',$3,$4)",
        [businessId.data,req.userId,documentId,JSON.stringify({name:parsed.data.name,file_name:parsed.data.fileName,sha256:digest,byte_size:req.body.length,verification_status:"unverified"})],
      );
      return inserted.rows[0];
    });
    if(!created){await removeDocumentFile(storageKey);return res.status(404).json({error:"Business not found"});}
    return res.status(201).json({document:created,sha256:digest});
  }catch(error){await removeDocumentFile(storageKey);throw error;}
}));

app.get("/api/businesses/:businessId/documents/:documentId/versions", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const versions=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const result=await client.query(
      `SELECT v.version_number AS version,v.file_name AS "fileName",v.mime_type AS "mimeType",v.byte_size AS "fileSize",
       v.created_at AS "uploadedAt",v.scan_status AS "scanStatus",v.scanned_at AS "scannedAt",u.display_name AS "uploadedBy"
       FROM business_document_versions v JOIN users u ON u.id=v.uploaded_by
       WHERE v.business_id=$1 AND v.document_id=$2 ORDER BY v.version_number DESC`,
      [businessId.data,documentId.data],
    );
    return result.rows;
  });
  if(!versions)return res.status(404).json({error:"Document not found"});
  return res.json({versions});
}));

app.get("/api/businesses/:businessId/documents/:documentId/download", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const versionQuery=z.object({version:z.coerce.number().int().min(1).optional()}).safeParse(req.query);
  if(!businessId.success||!documentId.success||!versionQuery.success)return res.status(400).json({error:"Invalid document download request"});
  const file=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const result=await client.query(
      `SELECT v.storage_key,v.mime_type,v.file_name,v.sha256
       FROM business_documents d JOIN business_document_versions v ON v.business_id=d.business_id AND v.document_id=d.id
       WHERE d.business_id=$1 AND d.id=$2
         AND v.version_number=COALESCE($3,(SELECT MAX(v2.version_number) FROM business_document_versions v2 WHERE v2.business_id=$1 AND v2.document_id=$2))`,
      [businessId.data,documentId.data,versionQuery.data.version??null],
    );
    return result.rows[0]??null;
  });
  if(!file)return res.status(404).json({error:"Document or version not found"});
  try{
    const bytes=await readFile(documentStoragePath(file.storage_key));
    res.setHeader("Content-Type","application/octet-stream");
    res.setHeader("Content-Disposition","attachment; filename*=UTF-8''"+encodeURIComponent(file.file_name||"document"));
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("ETag",'"'+file.sha256+'"');
    return res.send(bytes);
  }catch{return res.status(404).json({error:"Stored document file is unavailable"});}
}));

app.post("/api/businesses/:businessId/documents/:documentId/versions", requireAuth, express.raw({type:"application/octet-stream",limit:config.DOCUMENT_MAX_FILE_BYTES}), asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const parsed=documentVersionSchema.safeParse(parseDocumentMetadataHeader(req.get("x-document-metadata")));
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document version metadata"});
  if(!Buffer.isBuffer(req.body)||req.body.length===0)return res.status(400).json({error:"A non-empty document file is required"});
  if(req.body.length>config.DOCUMENT_MAX_FILE_BYTES)return res.status(413).json({error:"Document exceeds the configured upload limit"});
  if(!validDocumentBytes(req.body,parsed.data.mimeType))return res.status(415).json({error:"File content does not match an allowed document type"});
  const role=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL",[req.userId,businessId.data]);
  if(!role.rowCount||!["owner","admin","operator"].includes(role.rows[0].role))return res.status(404).json({error:"Document not found"});
  const scanStatus=config.DOCUMENT_SCAN_REQUIRED?await scanDocumentBytes(req.body,config.CLAMAV_HOST,config.CLAMAV_PORT):"not_scanned";
  const storageKey=businessId.data+"/"+randomUUID(),digest=createHash("sha256").update(req.body).digest("hex");
  await persistDocumentFile(storageKey,req.body);
  try{
    const updated=await withTransaction(async client=>{
      const access=await membershipRole(client,req.userId!,businessId.data);
      if(!access||!["owner","admin","operator"].includes(access))return null;
      const doc=await client.query("SELECT id FROM business_documents WHERE id=$1 AND business_id=$2 AND status<>'archived' FOR UPDATE",[documentId.data,businessId.data]);
      if(!doc.rowCount)return null;
      const latest=await client.query("SELECT COALESCE(MAX(version_number),0)+1 AS next_version FROM business_document_versions WHERE business_id=$1 AND document_id=$2",[businessId.data,documentId.data]);
      const versionNumber=Number(latest.rows[0].next_version);
      const version=await client.query(
        `INSERT INTO business_document_versions (business_id,document_id,version_number,storage_key,sha256,mime_type,byte_size,file_name,scan_status,scanned_at,uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [businessId.data,documentId.data,versionNumber,storageKey,digest,parsed.data.mimeType,req.body.length,parsed.data.fileName,scanStatus,scanStatus==="clean"?new Date():null,req.userId],
      );
      await client.query(
        `UPDATE business_documents SET storage_key=$1,sha256=$2,mime_type=$3,byte_size=$4,original_file_name=$5,
         current_version_id=$6,verification_status='unverified',verified_by=NULL,verified_at=NULL,scan_status=$7,scanned_at=$8,scan_engine=$9,updated_at=now()
         WHERE id=$10 AND business_id=$11`,
        [storageKey,digest,parsed.data.mimeType,req.body.length,parsed.data.fileName,version.rows[0].id,scanStatus,scanStatus==="clean"?new Date():null,config.DOCUMENT_SCAN_REQUIRED?"ClamAV":null,documentId.data,businessId.data],
      );
      await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.version_uploaded','business_document',$3,$4)",[businessId.data,req.userId,documentId.data,JSON.stringify({version:versionNumber,file_name:parsed.data.fileName,sha256:digest,byte_size:req.body.length})]);
      return {version:versionNumber};
    });
    if(!updated){await removeDocumentFile(storageKey);return res.status(404).json({error:"Document not found"});}
    return res.status(201).json({version:updated.version,sha256:digest});
  }catch(error){await removeDocumentFile(storageKey);throw error;}
}));

app.patch("/api/businesses/:businessId/documents/:documentId", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const parsed=documentUpdateSchema.safeParse(req.body);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document metadata",issues:parsed.error.flatten()});
  const updated=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      `UPDATE business_documents SET name=$1,category=$2,document_type=$3,issue_date=$4,expiry_date=$5,
       issuing_authority=$6,status=$7,source=$8,source_provider=$9,extraction_status=$10,
       source_message_id=$11,source_email_link=$12,notes=$13,updated_at=now()
       WHERE id=$14 AND business_id=$15 RETURNING id,name,status,verification_status,updated_at`,
      [parsed.data.name,parsed.data.category,parsed.data.documentType,parsed.data.issueDate??null,parsed.data.expiryDate??null,
       parsed.data.issuingAuthority??null,parsed.data.status,parsed.data.source,parsed.data.sourceProvider??null,
       parsed.data.extractionStatus??null,parsed.data.sourceMessageId??null,parsed.data.sourceEmailLink??null,
       parsed.data.notes??null,documentId.data,businessId.data],
    );
    if(!result.rowCount)return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.metadata_updated','business_document',$3,$4)",[businessId.data,req.userId,documentId.data,JSON.stringify({name:parsed.data.name,status:parsed.data.status})]);
    return result.rows[0];
  });
  if(!updated)return res.status(404).json({error:"Document not found"});
  return res.json({document:updated});
}));

app.patch("/api/businesses/:businessId/documents/:documentId/verification", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  const parsed=documentVerificationSchema.safeParse(req.body);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid verification decision",issues:parsed.error.flatten()});
  const result=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","finance"].includes(role))return null;
    const existing=await client.query("SELECT scan_status FROM business_documents WHERE id=$1 AND business_id=$2 AND status<>'archived' FOR UPDATE",[documentId.data,businessId.data]);
    if(!existing.rowCount)return null;
    if(config.DOCUMENT_SCAN_REQUIRED&&existing.rows[0].scan_status!=="clean")return {scanRequired:true as const};
    const updated=await client.query(
      "UPDATE business_documents SET verification_status=$1,verified_by=$2,verified_at=now(),updated_at=now() WHERE id=$3 AND business_id=$4 RETURNING id,verification_status,verified_by,verified_at",
      [parsed.data.decision,req.userId,documentId.data,businessId.data],
    );
    if(!updated.rowCount)return null;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,$3,'business_document',$4,$5)",[businessId.data,req.userId,"document."+parsed.data.decision,documentId.data,JSON.stringify({note:parsed.data.note})]);
    return {document:updated.rows[0]};
  });
  if(!result)return res.status(404).json({error:"Document not found"});
  if("scanRequired" in result)return res.status(409).json({error:"Document must pass required malware scanning before verification"});
  return res.json({document:result.document});
}));

app.delete("/api/businesses/:businessId/documents/:documentId", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),documentId=z.string().uuid().safeParse(req.params.documentId);
  if(!businessId.success||!documentId.success)return res.status(400).json({error:"Invalid resource identifier"});
  const archived=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin"].includes(role))return false;
    const result=await client.query("UPDATE business_documents SET status='archived',updated_at=now() WHERE id=$1 AND business_id=$2 AND status<>'archived' RETURNING id",[documentId.data,businessId.data]);
    if(!result.rowCount)return false;
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.archived','business_document',$3,'{}')",[businessId.data,req.userId,documentId.data]);
    return true;
  });
  if(!archived)return res.status(404).json({error:"Document not found"});
  return res.status(204).end();
}));

app.get("/api/businesses/:businessId/document-requirements", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  const result=await withTransaction(async client=>{
    if(!await membershipRole(client,req.userId!,businessId.data))return null;
    const row=await client.query("SELECT requirements,updated_at FROM business_document_requirements WHERE business_id=$1",[businessId.data]);
    return row.rows[0]??{requirements:[]};
  });
  if(!result)return res.status(404).json({error:"Business not found"});
  return res.json({requirements:result.requirements,updatedAt:result.updated_at??null});
}));

app.put("/api/businesses/:businessId/document-requirements", requireAuth, asyncRoute(async (req,res)=>{
  const businessId=z.string().uuid().safeParse(req.params.businessId),parsed=documentRequirementsSchema.safeParse(req.body);
  if(!businessId.success)return res.status(400).json({error:"Invalid business identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid document requirements",issues:parsed.error.flatten()});
  const saved=await withTransaction(async client=>{
    const role=await membershipRole(client,req.userId!,businessId.data);
    if(!role||!["owner","admin","operator"].includes(role))return null;
    const result=await client.query(
      "INSERT INTO business_document_requirements (business_id,requirements,updated_by) VALUES ($1,$2,$3) ON CONFLICT (business_id) DO UPDATE SET requirements=EXCLUDED.requirements,updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING requirements,updated_at",
      [businessId.data,JSON.stringify(parsed.data.requirements),req.userId],
    );
    await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'document.requirements_updated','business',$1,$3)",[businessId.data,req.userId,JSON.stringify({count:parsed.data.requirements.length})]);
    return result.rows[0];
  });
  if(!saved)return res.status(404).json({error:"Business not found"});
  return res.json({requirements:saved.requirements,updatedAt:saved.updated_at});
}));

app.get("/api/tasks", requireAuth, asyncRoute(async (req,res)=>{
  const result=await pool.query(
    `SELECT t.id,t.business_id,t.workspace,t.title,t.category,t.priority,t.due_date,t.is_done,t.completed_at,t.created_at
     FROM founder_tasks t
     WHERE t.owner_user_id=$1 OR (t.business_id IS NOT NULL AND EXISTS(
       SELECT 1 FROM business_memberships m WHERE m.business_id=t.business_id AND m.user_id=$1 AND m.revoked_at IS NULL))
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
    const result=await client.query(
      "UPDATE founder_tasks SET title=COALESCE($1,title),category=COALESCE($2,category),priority=COALESCE($3,priority),due_date=CASE WHEN $4 THEN $5::date ELSE due_date END,is_done=COALESCE($6,is_done),completed_at=CASE WHEN $6 IS NULL THEN completed_at WHEN $6 THEN now() ELSE NULL END,updated_at=now() WHERE id=$7 RETURNING id,business_id,workspace,title,category,priority,due_date,is_done,completed_at,created_at",
      [parsed.data.title??null,parsed.data.category??null,parsed.data.priority??null,parsed.data.dueDate!==undefined,parsed.data.dueDate??null,parsed.data.isDone??null,taskId.data],
    );
    if(task.business_id)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,$3,'task',$4,$5)",[task.business_id,req.userId,parsed.data.isDone===undefined?"task.updated":parsed.data.isDone?"task.completed":"task.reopened",taskId.data,JSON.stringify(parsed.data)]);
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
    `SELECT e.id,e.business_id,e.owner_user_id,e.title,e.category,e.day_name,e.starts_at,e.ends_at,e.created_at
     FROM founder_events e
     WHERE (e.business_id IS NULL AND e.owner_user_id=$1) OR (e.business_id IS NOT NULL AND EXISTS(
       SELECT 1 FROM business_memberships m WHERE m.business_id=e.business_id AND m.user_id=$1 AND m.revoked_at IS NULL))
     ORDER BY e.day_name,e.starts_at LIMIT 500`,
    [req.userId],
  );
  return res.json({events:result.rows});
}));

app.post("/api/events", requireAuth, asyncRoute(async (req,res)=>{
  const parsed=eventSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Invalid calendar event",issues:parsed.error.flatten()});
  if(parsed.data.businessId){
    const role=await pool.query("SELECT role FROM business_memberships WHERE user_id=$1 AND business_id=$2 AND revoked_at IS NULL",[req.userId,parsed.data.businessId]);
    if(!role.rowCount||!["owner","admin","operator"].includes(role.rows[0].role))return res.status(404).json({error:"Business not found"});
  }
  const result=await pool.query(
    "INSERT INTO founder_events (owner_user_id,business_id,title,category,day_name,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,business_id,title,category,day_name,starts_at,ends_at,created_at",
    [req.userId,parsed.data.businessId??null,parsed.data.title,parsed.data.category,parsed.data.day,parsed.data.start,parsed.data.end],
  );
  return res.status(201).json({event:result.rows[0]});
}));

app.patch("/api/events/:eventId", requireAuth, asyncRoute(async (req,res)=>{
  const eventId=z.string().uuid().safeParse(req.params.eventId);
  const parsed=eventUpdateSchema.safeParse(req.body);
  if(!eventId.success)return res.status(400).json({error:"Invalid event identifier"});
  if(!parsed.success)return res.status(400).json({error:"Invalid calendar event",issues:parsed.error.flatten()});
  const updated=await withTransaction(async client=>{
    const current=await client.query("SELECT id,business_id,owner_user_id FROM founder_events WHERE id=$1 FOR UPDATE",[eventId.data]);
    if(!current.rowCount||current.rows[0].owner_user_id!==req.userId)return null;
    const businessId=current.rows[0].business_id;
    if(businessId){
      const role=await membershipRole(client,req.userId!,businessId);
      if(!role||!["owner","admin","operator"].includes(role))return null;
    }
    const result=await client.query("UPDATE founder_events SET title=$1,category=$2,day_name=$3,starts_at=$4,ends_at=$5,updated_at=now() WHERE id=$6 RETURNING id,business_id,owner_user_id,title,category,day_name,starts_at,ends_at,created_at,updated_at",[parsed.data.title,parsed.data.category,parsed.data.day,parsed.data.start,parsed.data.end,eventId.data]);
    if(businessId)await client.query("INSERT INTO audit_events (business_id,actor_user_id,event_type,entity_type,entity_id,metadata) VALUES ($1,$2,'event.updated','founder_event',$3,$4)",[businessId,req.userId,eventId.data,JSON.stringify(parsed.data)]);
    return result.rows[0];
  });
  if(!updated)return res.status(404).json({error:"Event not found"});
  return res.json({event:updated});
}));

app.delete("/api/events/:eventId", requireAuth, asyncRoute(async (req,res)=>{
  const eventId=z.string().uuid().safeParse(req.params.eventId);
  if(!eventId.success)return res.status(400).json({error:"Invalid event identifier"});
  const deleted=await withTransaction(async client=>{
    const current=await client.query("SELECT business_id,owner_user_id FROM founder_events WHERE id=$1 FOR UPDATE",[eventId.data]);
    if(!current.rowCount||current.rows[0].owner_user_id!==req.userId)return false;
    if(current.rows[0].business_id){
      const role=await membershipRole(client,req.userId!,current.rows[0].business_id);
      if(!role||!["owner","admin","operator"].includes(role))return false;
    }
    const result=await client.query("DELETE FROM founder_events WHERE id=$1 AND owner_user_id=$2 RETURNING id",[eventId.data,req.userId]);
    return Boolean(result.rowCount);
  });
  if(!deleted)return res.status(404).json({error:"Event not found"});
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
