const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const port = Number(process.env.PORT) || 8080;
const dataFile = process.env.DATA_FILE || path.join(os.tmpdir(), "hue-analyses.json");
const usersFile = `${dataFile}.users`;
const publicFiles = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/script.js": ["script.js", "text/javascript; charset=utf-8"],
  "/pages/home.html": ["pages/home.html", "text/html; charset=utf-8"],
  "/pages/login.html": ["pages/login.html", "text/html; charset=utf-8"],
  "/pages/analysis.html": ["pages/analysis.html", "text/html; charset=utf-8"],
  "/pages/checker.html": ["pages/checker.html", "text/html; charset=utf-8"]
};
const seasons = new Set(["Spring", "Summer", "Autumn", "Winter"]);
const tones = new Set(["Warm-leaning", "Cool-leaning", "Neutral-leaning", "Olive-leaning"]);
const sessions = new Map();

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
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

function getUser(request) {
  const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  return token ? sessions.get(token) || null : null;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", chunk => {
      body += chunk;
      if (body.length > 4096) reject(new Error("Request too large"));
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    request.on("error", reject);
  });
}

function createSession(email) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, email);
  return token;
}

async function handleRequest(request, response) {
  const pathname = new URL(request.url, "http://localhost").pathname;

  if (pathname.startsWith("/api/auth/")) {
    if (request.method === "GET" && pathname === "/api/auth/me") {
      const email = getUser(request);
      return email
        ? sendJson(response, 200, { email })
        : sendJson(response, 401, { error: "Not signed in." });
    }

    if (request.method === "POST" && pathname === "/api/auth/logout") {
      const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      if (token) sessions.delete(token);
      return sendJson(response, 200, { signedOut: true });
    }

    if (request.method === "POST" && ["/api/auth/register", "/api/auth/login"].includes(pathname)) {
      try {
        const { email, password } = await readBody(request);
        const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || typeof password !== "string") {
          return sendJson(response, 400, { error: "Enter a valid email and password." });
        }

        const users = readJson(usersFile);
        if (pathname === "/api/auth/register") {
          if (password.length < 8) {
            return sendJson(response, 400, { error: "Use a password with at least 8 characters." });
          }
          if (users[normalizedEmail]) {
            return sendJson(response, 409, { error: "An account with that email already exists. Sign in instead." });
          }
          const salt = crypto.randomBytes(16).toString("hex");
          const hash = crypto.scryptSync(password, salt, 64).toString("hex");
          users[normalizedEmail] = { salt, hash };
          fs.mkdirSync(path.dirname(usersFile), { recursive: true });
          fs.writeFileSync(usersFile, JSON.stringify(users), "utf8");
        } else {
          const user = users[normalizedEmail];
          if (!user) return sendJson(response, 401, { error: "Email or password is incorrect." });
          const hash = crypto.scryptSync(password, user.salt, 64);
          if (!crypto.timingSafeEqual(hash, Buffer.from(user.hash, "hex"))) {
            return sendJson(response, 401, { error: "Email or password is incorrect." });
          }
        }

        return sendJson(response, 200, { token: createSession(normalizedEmail), email: normalizedEmail });
      } catch {
        return sendJson(response, 400, { error: "Could not process that request." });
      }
    }

    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 404, { error: "Not found." });
  }

  if (pathname === "/api/analysis") {
    const user = getUser(request);
    const clientId = user ? `user:${user}` : getClientId(request);
    if (!clientId) return sendJson(response, 400, { error: "A valid client ID is required." });

    if (request.method === "GET") {
      try {
        const analysis = readJson(dataFile)[clientId];
        return analysis
          ? sendJson(response, 200, analysis)
          : sendJson(response, 404, { error: "No saved analysis." });
      } catch {
        return sendJson(response, 500, { error: "Could not read saved analyses." });
      }
    }

    if (request.method === "POST") {
      try {
        const analysis = await readBody(request);
        if (!analysis || !seasons.has(analysis.season) || !tones.has(analysis.tone) ||
            typeof analysis.hex !== "string" || !/^#[0-9a-f]{6}$/i.test(analysis.hex)) {
          return sendJson(response, 400, { error: "Invalid analysis data." });
        }
        const analyses = readJson(dataFile);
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
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch(() => {
    if (!response.headersSent) sendJson(response, 500, { error: "Server error." });
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Hue server listening on port ${port}`);
});
