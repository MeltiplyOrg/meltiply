import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { JSDOM } from "jsdom";

let server: Server;
let origin = "";

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === "/from-url") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body>from-url-ok</body></html>");
    } else if (request.url === "/xhr") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("xhr-ok");
    } else {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not-found");
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
});

describe("jsdom network stack", () => {
  it("completes JSDOM.fromURL without hanging", async () => {
    const dom = await JSDOM.fromURL(`${origin}/from-url`);
    expect(dom.window.document.body.textContent).toContain("from-url-ok");
  });

  it("completes XMLHttpRequest without hanging", async () => {
    const dom = new JSDOM("", { url: origin });
    const result = await new Promise<string>((resolve, reject) => {
      const request = new dom.window.XMLHttpRequest();
      const timer = setTimeout(() => reject(new Error("XMLHttpRequest timed out")), 3_000);
      request.addEventListener("load", () => {
        clearTimeout(timer);
        resolve(request.responseText);
      });
      request.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("XMLHttpRequest failed"));
      });
      request.open("GET", `${origin}/xhr`);
      request.send();
    });
    expect(result).toContain("xhr-ok");
  });
});
