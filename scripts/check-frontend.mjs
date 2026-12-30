import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/g)];

assert.equal(scripts.length, 1, "The browser application should retain one inline application script.");
assert.doesNotThrow(() => new Function(scripts[0][1]), "Inline application JavaScript must parse.");

const ids = [...html.matchAll(/\\bid=["']([^"']+)["']/g)].map((match) => match[1]);
const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
assert.deepEqual([...new Set(duplicates)], [], "HTML IDs must be unique.");

const pageIds = new Set(
  [...html.matchAll(/<section[^>]*\\bid=["']([^"']+)["']/g)].map((match) => match[1]),
);
const navTargets = [...html.matchAll(/data-page=["']([^"']+)["']/g)].map((match) => match[1]);
for (const target of navTargets) {
  assert.ok(pageIds.has(target), `Navigation target "${target}" must have a page section.`);
}

const declaredFunctions = new Set(
  [...html.matchAll(/function\\s+([A-Za-z_$][\\w$]*)\\s*\\(/g)].map((match) => match[1]),
);
const inlineHandlers = [...html.matchAll(/\\bon(?:click|change|input|submit)=["']([^"']+)["']/g)];
for (const [, handler] of inlineHandlers) {
  const match = handler.match(/^\\s*(?:window\\.)?([A-Za-z_$][\\w$]*)\\s*\\(/);
  if (!match || match[1] === "print") continue;
  assert.ok(declaredFunctions.has(match[1]), `Inline handler "${match[1]}" must resolve to a declared function.`);
}

for (const id of [
  "businessForm", "clientForm", "projectForm", "invoiceForm", "expenseForm",
  "taskForm", "eventForm", "documentForm", "team", "audit", "passwordChangeForm",
]) {
  assert.ok(ids.includes(id), `Expected existing workflow element #${id} to remain present.`);
}

assert.match(html, /Browser-local workspace:/, "The UI must identify its current local-only storage mode.");
assert.doesNotMatch(html, /Authenticated workspace:/, "The local-only UI must not claim an authenticated server session.");
assert.match(html, /indexedDB\\.open\\(/, "Original document files must continue using IndexedDB.");
assert.match(html, /localStorage\\.setItem\\(STORAGE_KEY/, "Workspace metadata must continue using localStorage.");
assert.match(html, /FX rate required/, "Unavailable currency conversion must remain explicit.");
assert.match(html, /paymentVerification='user_recorded_unverified'/, "Local payment entries must not claim independent verification.");
assert.match(html, /doc\\.status='Archived'/, "Document archive must preserve the document record.");
assert.doesNotMatch(html, /db\\.documents=db\\.documents\\.filter\\(d=>d\\.id!==id\\)/, "Document archive must not delete document metadata.");
assert.doesNotMatch(html, /<script[^>]+src=["']\\.\\/founderos-api\\.js["']/, "The current no-login browser-local UI must not silently activate the authenticated adapter.");

console.log("FounderOS frontend structure checks passed.");
