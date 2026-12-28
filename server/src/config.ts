import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().url(),
  MIGRATION_DATABASE_URL: z.preprocess(value => value === "" ? undefined : value, z.string().url().optional()),
  JWT_SECRET: z.string().min(32),
  CORS_ORIGIN: z.string().url().default("http://localhost:5173"),
  APP_URL: z.string().url().default("http://localhost:5173"),
  DOCUMENT_STORAGE_DIR: z.string().min(1).default("./data/documents"),
  DOCUMENT_MAX_FILE_BYTES: z.coerce.number().int().min(1024).max(50 * 1024 * 1024).default(20 * 1024 * 1024),
  DOCUMENT_SCAN_REQUIRED: z.preprocess(value => {
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "true") return true;
      if (normalized === "false") return false;
    }
    return value;
  }, z.boolean().default(false)),
  CLAMAV_HOST: z.string().min(1).default("clamav"),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
});

const productionSchema = schema.superRefine((value, context) => {
  if (value.NODE_ENV === "production" && !value.DOCUMENT_SCAN_REQUIRED) {
    context.addIssue({ code: "custom", path: ["DOCUMENT_SCAN_REQUIRED"], message: "Production mode requires malware scanning to fail closed." });
  }
});
const parsed = productionSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error("Invalid environment configuration: " + parsed.error.issues.map(i => i.path.join(".")).join(", "));
}
export const config = parsed.data;
