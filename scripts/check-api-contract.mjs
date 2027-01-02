import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server/src/server.ts", import.meta.url), "utf8");
const adapter = readFileSync(new URL("../founderos-api.js", import.meta.url), "utf8");

assert.match(
  server,
  /methods:\s*\["GET",\s*"POST",\s*"PUT",\s*"PATCH",\s*"DELETE"\]/,
  "CORS must permit every HTTP method used by the API adapter, including PUT.",
);

for (const [method, route] of [
  ["put", "/api/businesses/:businessId/document-requirements"],
  ["put", "/api/preferences"],
  ["patch", "/api/events/:eventId"],
  ["patch", "/api/businesses/:businessId/invoices/:invoiceId"],
  ["post", "/api/auth/register"],
  ["post", "/api/auth/login"],
  ["get", "/api/auth/me"],
]) {
  assert.ok(server.includes('app.' + method + '("' + route + '"'), "Expected API route " + method.toUpperCase() + " " + route);
}

assert.match(adapter, /document-requirements",\{method:"PUT"/, "Document requirement updates must use the implemented PUT route.");
assert.match(adapter, /\/api\/preferences",\{method:"PUT"/, "Preference updates must use the implemented PUT route.");
assert.ok(adapter.includes('api(x.id?"/api/events/"+encodeURIComponent(x.id):"/api/events",{method:x.id?"PATCH":"POST"'), "Calendar edits must use the implemented PATCH route.");
assert.ok(adapter.includes('"/invoices/"+encodeURIComponent(existing.id),{method:"PATCH"'), "Invoice edits must use the audited invoice PATCH route.");

console.log("FounderOS API route and CORS contract checks passed.");
