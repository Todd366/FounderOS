import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { scanDocumentBytes } from "../dist/document-scanner.js";

async function fakeClamd(response) {
  const server = createServer(socket => {
    let input = Buffer.alloc(0);
    let commandRead = false;
    let expected = null;
    socket.on("data", chunk => {
      input = Buffer.concat([input, chunk]);
      if (!commandRead) {
        const end = input.indexOf(0);
        if (end < 0) return;
        input = input.subarray(end + 1);
        commandRead = true;
      }
      while (true) {
        if (expected === null) {
          if (input.length < 4) return;
          expected = input.readUInt32BE(0);
          input = input.subarray(4);
          if (expected === 0) {
            socket.end(response);
            return;
          }
        }
        if (input.length < expected) return;
        input = input.subarray(expected);
        expected = null;
      }
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

test("ClamAV INSTREAM client accepts a clean scan response", async () => {
  const mock = await fakeClamd("stream: OK\\0");
  try {
    const result = await scanDocumentBytes(Buffer.from("%PDF-1.4\\n"), "127.0.0.1", mock.port);
    assert.equal(result, "clean");
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("ClamAV INSTREAM client rejects infected content", async () => {
  const mock = await fakeClamd("stream: Eicar-Test-Signature FOUND\\0");
  try {
    await assert.rejects(
      scanDocumentBytes(Buffer.from("%PDF-1.4\\n"), "127.0.0.1", mock.port),
      error => error.status === 422,
    );
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("required malware scanner connection failures fail closed", async () => {
  const mock = await fakeClamd("stream: OK\\0");
  const port = mock.port;
  await new Promise(resolve => mock.server.close(resolve));
  await assert.rejects(
    scanDocumentBytes(Buffer.from("%PDF-1.4\\n"), "127.0.0.1", port, 500),
    error => error.status === 503,
  );
});
