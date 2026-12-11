import http from "node:http";
import net from "node:net";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

const workerPath = path.resolve(__dirname, "../../worker/proxy_server.js");

describe("preview proxy for Substrat apps", () => {
  let upstream: http.Server;
  let sockets: WebSocketServer;
  let upstreamOrigin: string;
  let hasHomePage: boolean;
  let socketHeaders: http.IncomingHttpHeaders[];
  const workers: Worker[] = [];

  beforeEach(async () => {
    hasHomePage = false;
    socketHeaders = [];
    upstream = http.createServer((req, res) => {
      if (req.url === "/" && hasHomePage) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><body>the app's own page</body></html>");
        return;
      }
      if (req.url === "/echo") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ headers: req.headers }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    sockets = new WebSocketServer({ server: upstream });
    sockets.on("connection", (ws, req) => {
      socketHeaders.push(req.headers);
      ws.close();
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    upstreamOrigin = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
    for (const client of sockets?.clients ?? []) client.terminate();
    sockets?.close();
    if (upstream)
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  async function startWorker(flags: {
    preserveHost?: boolean;
    substratLanding?: boolean;
  }): Promise<number> {
    const worker = new Worker(workerPath, {
      workerData: {
        targetOrigin: upstreamOrigin,
        hostname: "localhost",
        port: 0,
        authBootstrapToken: "capability",
        ...flags,
      },
    });
    workers.push(worker);
    const origin = await new Promise<string>((resolve, reject) => {
      worker.on("error", reject);
      worker.on("message", (message) => {
        if (
          typeof message === "string" &&
          message.startsWith("proxy-server-start url=")
        )
          resolve(message.slice("proxy-server-start url=".length));
      });
    });
    return Number(new URL(origin).port);
  }

  function request(
    port: number,
    requestPath: string,
    headers: Record<string, string> = {},
  ) {
    return new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: string;
    }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: requestPath,
          method: "GET",
          headers: { Host: `localhost:${port}`, ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode!,
              headers: res.headers,
              body: Buffer.concat(chunks).toString(),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  const html = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };

  it("forwards the browser's Host, Origin and Referer when preserveHost is set", async () => {
    const port = await startWorker({ preserveHost: true });
    const previewOrigin = `http://localhost:${port}`;
    const response = await request(port, "/echo", {
      origin: previewOrigin,
      referer: `${previewOrigin}/page?x=1`,
    });
    const { headers } = JSON.parse(response.body);
    expect(headers.host).toBe(`localhost:${port}`);
    expect(headers.origin).toBe(previewOrigin);
    expect(headers.referer).toBe(`${previewOrigin}/page?x=1`);
  });

  it("rewrites Host and Origin to the upstream by default", async () => {
    const port = await startWorker({});
    const response = await request(port, "/echo", {
      origin: `http://localhost:${port}`,
    });
    const { headers } = JSON.parse(response.body);
    expect(headers.host).toBe(new URL(upstreamOrigin).host);
    expect(headers.origin).toBe(upstreamOrigin);
  });

  it("keeps the browser's Host on WebSocket upgrades when preserveHost is set", async () => {
    const port = await startWorker({ preserveHost: true });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket`, {
      headers: { Host: `localhost:${port}` },
      origin: `http://localhost:${port}`,
    });
    await once(ws, "close");
    expect(socketHeaders).toHaveLength(1);
    expect(socketHeaders[0].host).toBe(`localhost:${port}`);
    expect(socketHeaders[0].origin).toBe(`http://localhost:${port}`);
  });

  it("serves the landing page when the app has no page at /", async () => {
    const port = await startWorker({
      preserveHost: true,
      substratLanding: true,
    });
    const response = await request(port, "/", html);
    expect(response.status).toBe(200);
    expect(response.headers["x-dyad-substrat-landing"]).toBe("1");
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["content-security-policy"]).toContain(
      "frame-ancestors",
    );
    expect(response.body).toContain("Your Substrat app is running");
    expect(response.body).toContain("/api/auth/login");
    // Dyad's preview scripts are injected like into any app page.
    expect(response.body).toContain('data-dyad-auth-token="capability"');
  });

  it("passes the app's own page at / through untouched", async () => {
    hasHomePage = true;
    const port = await startWorker({ substratLanding: true });
    const response = await request(port, "/", html);
    expect(response.status).toBe(200);
    expect(response.headers["x-dyad-substrat-landing"]).toBeUndefined();
    expect(response.body).toContain("the app's own page");
  });

  it.each([
    ["an API client at /", "/", { accept: "application/json" }],
    ["a page other than /", "/missing", html],
    ["an API route", "/api/me", html],
  ])("keeps the 404 for %s", async (_label, requestPath, headers) => {
    const port = await startWorker({ substratLanding: true });
    const response = await request(port, requestPath, headers);
    expect(response.status).toBe(404);
    expect(response.headers["x-dyad-substrat-landing"]).toBeUndefined();
  });

  it("serves no landing page unless asked to", async () => {
    const port = await startWorker({});
    const response = await request(port, "/", html);
    expect(response.status).toBe(404);
    expect(response.headers["x-dyad-substrat-landing"]).toBeUndefined();
  });
});
