import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3456;
const CONFIG_PATH = path.join(__dirname, "config.json");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml"
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath === "/api/config" && req.method === "GET") {
    try {
      const raw = fs.readFileSync(CONFIG_PATH, "utf8");
      res.writeHead(200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
      res.end(raw);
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
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": "no-store"
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor rodando em http://127.0.0.1:${PORT}`);
  console.log(`Página de vendas: http://127.0.0.1:${PORT}/index.html`);
  console.log(`Painel Admin:     http://127.0.0.1:${PORT}/admin.html`);
});
