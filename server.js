import http from "http";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3456;
const DEFAULT_CONFIG_PATH = path.join(__dirname, "config.json");
const DATA_DIR = fs.existsSync("/app/data") ? "/app/data" : __dirname;
const CONFIG_PATH = path.join(DATA_DIR, "config.json");

if (!fs.existsSync(CONFIG_PATH) && fs.existsSync(DEFAULT_CONFIG_PATH)) {
  fs.copyFileSync(DEFAULT_CONFIG_PATH, CONFIG_PATH);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml"
};

const COMPRESSIBLE = new Set([".html", ".json", ".js", ".css", ".svg"]);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) reject(new Error("Payload too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function sendCompressed(req, res, status, headers, buf) {
  const enc = String(req.headers["accept-encoding"] || "");
  if (enc.includes("br")) {
    zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, (err, out) => {
      if (err) {
        res.writeHead(status, headers);
        return res.end(buf);
      }
      res.writeHead(status, { ...headers, "Content-Encoding": "br", "Vary": "Accept-Encoding" });
      res.end(out);
    });
  } else if (enc.includes("gzip")) {
    zlib.gzip(buf, (err, out) => {
      if (err) {
        res.writeHead(status, headers);
        return res.end(buf);
      }
      res.writeHead(status, { ...headers, "Content-Encoding": "gzip", "Vary": "Accept-Encoding" });
      res.end(out);
    });
  } else {
    res.writeHead(status, headers);
    res.end(buf);
  }
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if ((urlPath === "/api/config" || urlPath === "/config.json") && req.method === "GET") {
    try {
      const raw = fs.readFileSync(CONFIG_PATH);
      sendCompressed(req, res, 200, {
        "Content-Type": MIME[".json"],
        "Cache-Control": "no-store"
      }, raw);
    } catch (e) {
      res.writeHead(404, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify({ error: "config.json não encontrado" }));
    }
    return;
  }

  if (urlPath === "/api/config" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body);
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(parsed, null, 2), "utf8");
      res.writeHead(200, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (urlPath === "/api/capi" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const { pixelId, token, testEventCode, eventName, eventId, eventSourceUrl, value, currency } = body;
      if (!pixelId || !token) {
        res.writeHead(400, { "Content-Type": MIME[".json"] });
        res.end(JSON.stringify({ error: "pixelId e token são obrigatórios" }));
        return;
      }
      const graphUrl = `https://graph.facebook.com/v19.0/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(token)}`;
      const payload = {
        data: [{
          event_name: eventName || "PageView",
          event_time: Math.floor(Date.now() / 1000),
          event_id: eventId,
          action_source: "website",
          event_source_url: eventSourceUrl,
          user_data: {
            client_ip_address: req.socket.remoteAddress || undefined,
            client_user_agent: req.headers["user-agent"] || undefined
          },
          custom_data: {
            currency: currency || "BRL",
            value: Number(value) || 0
          }
        }]
      };
      if (testEventCode) payload.test_event_code = testEventCode;

      const fbRes = await fetch(graphUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const fbJson = await fbRes.json();
      res.writeHead(fbRes.status, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify(fbJson));
    } catch (e) {
      res.writeHead(500, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // Static files
  const safeName = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const filePath = path.resolve(__dirname, safeName);
  if (!filePath.startsWith(__dirname) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Arquivo não encontrado");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  const etag = `"${crypto.createHash("md5").update(buf).digest("hex").slice(0, 12)}"`;

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { "ETag": etag });
    res.end();
    return;
  }

  const isAsset = safeName.startsWith("assets/") || safeName.startsWith("assets\\");
  const cacheControl = safeName === "config.json"
    ? "no-store"
    : isAsset
      ? "public, max-age=31536000, immutable"
      : "public, max-age=0, must-revalidate";

  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": cacheControl,
    "ETag": etag,
    "X-Content-Type-Options": "nosniff"
  };

  if (COMPRESSIBLE.has(ext)) {
    sendCompressed(req, res, 200, headers, buf);
  } else {
    res.writeHead(200, headers);
    res.end(buf);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor rodando em http://0.0.0.0:${PORT}`);
});
