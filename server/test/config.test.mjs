import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const configUrl = new URL("../dist/config.js", import.meta.url).href;
function loadConfig(overrides = {}) {
  const source = "import(" + JSON.stringify(configUrl) + ").then(({config}) => console.log(JSON.stringify({scan:config.DOCUMENT_SCAN_REQUIRED,nodeEnv:config.NODE_ENV})))";
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    encoding: "utf8",
    env: {
      ...process.env,
      DATABASE_URL: "postgresql://founderos_app:test@127.0.0.1:5432/founderos",
      JWT_SECRET: "test-only-secret-value-that-is-at-least-sixty-four-characters-long",
      NODE_ENV: "development",
      DOCUMENT_SCAN_REQUIRED: "false",
      ...overrides,
    },
  });
}

test("the literal false environment value disables scanning only in development", () => {
  const result = loadConfig({ DOCUMENT_SCAN_REQUIRED: "false" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), { scan: false, nodeEnv: "development" });
});

test("the literal true environment value enables scanning", () => {
  const result = loadConfig({ DOCUMENT_SCAN_REQUIRED: "true" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), { scan: true, nodeEnv: "development" });
});

test("production refuses to start when malware scanning is disabled", () => {
  const result = loadConfig({ NODE_ENV: "production", DOCUMENT_SCAN_REQUIRED: "false" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DOCUMENT_SCAN_REQUIRED/);
});
