import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const assets = new Map([
  ["/", ["./public/index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["./public/app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["./public/style.css", "text/css; charset=utf-8"]],
  ["/crab.svg", ["./public/crab.svg", "image/svg+xml"]],
  ["/geist.woff2", ["../../ui/public/fonts/geist-latin.woff2", "font/woff2"]],
]);
const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function sendJson(res, status, value) {
  const body = JSON.stringify(value ?? null);
  res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

export async function startServer({ getState, run, cancel }) {
  const token = randomBytes(32).toString("hex");
  const credential = Buffer.from(`Bearer ${token}`);
  const actions = new Map([
    ["/api/run", run],
    ["/api/cancel", cancel],
  ]);
  const server = createServer({ joinDuplicateHeaders: true, requestTimeout: 10_000 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = `127.0.0.1:${server.address().port}`;
  const origin = `http://${host}`;
  server.on("request", async (req, res) => {
    const reject = (status, error) => sendJson(res, status, { error });
    try {
      if (req.headers.host !== host) {
        return reject(403, "Invalid host");
      }
      if (
        (req.method === "POST" || req.headers.origin !== undefined) &&
        req.headers.origin !== origin
      ) {
        return reject(403, "Invalid origin");
      }
      const asset = assets.get(req.url);
      const action = actions.get(req.url);
      if (!asset && !action && req.url !== "/api/state") {
        return reject(404, "Not found");
      }
      if (req.method !== (action ? "POST" : "GET")) {
        return reject(405, "Method not allowed");
      }
      if (asset) {
        const data = await readFile(new URL(asset[0], import.meta.url));
        res.writeHead(200, { ...headers, "Content-Type": asset[1] });
        return res.end(data);
      }
      const auth = Buffer.from(req.headers.authorization ?? "");
      if (auth.length !== credential.length || !timingSafeEqual(auth, credential)) {
        return reject(401, "Invalid dashboard token");
      }
      if (!action) {
        return sendJson(res, 200, await getState());
      }
      if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reject(415, "Expected application/json");
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 4096) {
          res.shouldKeepAlive = false;
          return reject(413, "Request too large");
        }
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reject(400, "Invalid JSON");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return reject(400, "Expected a JSON object");
      }
      return sendJson(res, 200, await action(body));
    } catch (error) {
      if ([400, 404, 409].includes(error?.statusCode)) {
        return reject(error.statusCode, error.message);
      }
      return reject(500, "Dashboard request failed");
    }
  });

  return {
    url: `${origin}/#${token}`,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
