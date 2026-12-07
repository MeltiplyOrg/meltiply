import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { setupServer } from "msw/node";
import { handleUnhandledPreviewFrame } from "./unhandled-frame";

const mswServer = setupServer();
let probe: Server;
let probeOrigin = "";
let previewOrigin = "http://localhost:3000";
let probeHits = 0;

beforeAll(async () => {
  probe = createServer((request, response) => {
    probeHits += 1;
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(`probe ${request.url}`);
  });
  await new Promise<void>((resolve) => {
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address() as AddressInfo;
  probeOrigin = `http://127.0.0.1:${address.port}`;
  mswServer.listen({
    onUnhandledFrame(args) {
      return handleUnhandledPreviewFrame(args, previewOrigin);
    },
  });
});

afterAll(async () => {
  mswServer.close();
  await new Promise<void>((resolve, reject) => {
    probe.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
});

describe("preview unhandled network frame boundary", () => {
  it("errors an unhandled cross-origin request before it reaches the network", async () => {
    const response = await fetch(`${probeOrigin}/cross-origin-probe`);
    expect(response.status).toBe(500);
    expect(await response.text()).toContain("Unhandled UI preview network frame");
    expect(probeHits).toBe(0);
  });

  it("bypasses same-origin static assets but not uncovered API traffic", async () => {
    previewOrigin = probeOrigin;
    const asset = await fetch(`${probeOrigin}/favicon.ico`);
    expect(asset.status).toBe(200);
    expect(probeHits).toBe(1);
    const api = await fetch(`${probeOrigin}/api/v1/contract-fallback`);
    expect(api.status).toBe(500);
    expect(probeHits).toBe(1);
  });
});
