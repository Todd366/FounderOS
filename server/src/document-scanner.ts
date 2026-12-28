import { connect } from "node:net";

export async function scanDocumentBytes(
  buffer: Buffer,
  host: string,
  port: number,
  timeoutMs = 30_000,
): Promise<"clean"> {
  return new Promise((resolveScan, rejectScan) => {
    const socket = connect({ host, port });
    let response = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) rejectScan(error);
      else resolveScan("clean");
    };
    socket.setTimeout(timeoutMs, () => finish(Object.assign(new Error("Malware scanner timed out"), { status: 503 })));
    socket.on("error", () => finish(Object.assign(new Error("Required malware scanner is unavailable"), { status: 503 })));
    socket.on("data", chunk => {
      response += chunk.toString("utf8");
      if (response.includes("FOUND")) finish(Object.assign(new Error("Document was rejected by malware scanning"), { status: 422 }));
      else if (response.includes("OK")) finish();
      else if (response.includes("ERROR")) finish(Object.assign(new Error("Malware scanner could not inspect the document"), { status: 503 }));
    });
    socket.on("connect", () => {
      socket.write(Buffer.from("zINSTREAM\0", "binary"));
      const chunkSize = 64 * 1024;
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        const chunk = buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
        const length = Buffer.alloc(4);
        length.writeUInt32BE(chunk.length, 0);
        socket.write(length);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}
