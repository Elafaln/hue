const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const port = Number(process.env.PORT) || 8080;
const dataFile = process.env.DATA_FILE || path.join(os.tmpdir(), "hue-analyses.json");
const publicFiles = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/script.js": ["script.js", "text/javascript; charset=utf-8"]
};
const seasons = new Set(["Spring", "Summer", "Autumn", "Winter"]);
const tones = new Set(["Warm-leaning", "Cool-leaning", "Neutral-leaning", "Olive-leaning"]);

function readAnalyses() {
  try {
    return JSON.parse(fs.readFileSync(dataFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

function sendJson(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

function getClientId(request) {
  const id = request.headers["x-client-id"];
  return typeof id === "string" && /^[a-f0-9-]{20,40}$/i.test(id) ? id : null;
}

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;

  if (pathname === "/api/analysis") {
    const clientId = getClientId(request);
    if (!clientId) return sendJson(response, 400, { error: "A valid client ID is required." });

    if (request.method === "GET") {
      try {
        const analysis = readAnalyses()[clientId];
        return analysis
          ? sendJson(response, 200, analysis)
          : sendJson(response, 404, { error: "No saved analysis." });
      } catch {
        return sendJson(response, 500, { error: "Could not read saved analyses." });
      }
    }

    if (request.method === "POST") {
      let body = "";
      request.on("data", chunk => {
        body += chunk;
        if (body.length > 4096) request.destroy();
      });
      request.on("end", () => {
        try {
          const analysis = JSON.parse(body);
          if (
            !analysis ||
            !seasons.has(analysis.season) ||
            !tones.has(analysis.tone) ||
            typeof analysis.hex !== "string" ||
            !/^#[0-9a-f]{6}$/i.test(analysis.hex)
          ) {
            return sendJson(response, 400, { error: "Invalid analysis data." });
          }

          const analyses = readAnalyses();
          analyses[clientId] = {
            season: analysis.season,
            tone: analysis.tone,
            hex: analysis.hex.toUpperCase()
          };
          fs.mkdirSync(path.dirname(dataFile), { recursive: true });
          fs.writeFileSync(dataFile, JSON.stringify(analyses), "utf8");
          return sendJson(response, 200, { saved: true });
        } catch {
          return sendJson(response, 400, { error: "Could not save analysis." });
        }
      });
      return;
    }

    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 405, { error: "Method not allowed." });
  }

  const file = publicFiles[pathname];
  if (request.method !== "GET" || !file) {
    response.writeHead(404);
    return response.end("Not found");
  }

  fs.readFile(path.join(__dirname, file[0]), (error, contents) => {
    if (error) {
      response.writeHead(500);
      return response.end("Could not load the page.");
    }
    response.writeHead(200, { "Content-Type": file[1] });
    response.end(contents);
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Hue server listening on port ${port}`);
});
