const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const db = require("./db");

const port = Number(process.env.PORT) || 8080;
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

function sendJson(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

function getClientId(request) {
  const id = request.headers["x-client-id"];
  return typeof id === "string" && /^[a-f0-9-]{20,40}$/i.test(id) ? id : null;
}

function getToken(request) {
  return request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] || null;
}

async function getUser(request) {
  const token = getToken(request);
  return token ? db.getSession(token) : null;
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

async function createSession(email) {
  const token = crypto.randomBytes(32).toString("hex");
  await db.createSession(token, email);
  return token;
}

async function handleRequest(request, response) {
  const pathname = new URL(request.url, "http://localhost").pathname;

  if (pathname.startsWith("/api/auth/")) {
    if (request.method === "GET" && pathname === "/api/auth/me") {
      const email = await getUser(request);
      return email
        ? sendJson(response, 200, { email })
        : sendJson(response, 401, { error: "Not signed in." });
    }

    if (request.method === "POST" && pathname === "/api/auth/logout") {
      const token = getToken(request);
      if (token) await db.deleteSession(token);
      return sendJson(response, 200, { signedOut: true });
    }

    if (request.method === "POST" && ["/api/auth/register", "/api/auth/login"].includes(pathname)) {
      let body;
      try {
        body = await readBody(request);
      } catch {
        return sendJson(response, 400, { error: "Could not process that request." });
      }
      const { email, password } = body || {};
      const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254 ||
          typeof password !== "string" || password.length > 200) {
        return sendJson(response, 400, { error: "Enter a valid email and password." });
      }

      if (pathname === "/api/auth/register") {
        if (password.length < 8) {
          return sendJson(response, 400, { error: "Use a password with at least 8 characters." });
        }
        const salt = crypto.randomBytes(16).toString("hex");
        const hash = crypto.scryptSync(password, salt, 64).toString("hex");
        if (!await db.createUser(normalizedEmail, { salt, hash })) {
          return sendJson(response, 409, { error: "An account with that email already exists. Sign in instead." });
        }
      } else {
        const user = await db.getUser(normalizedEmail);
        if (!user) return sendJson(response, 401, { error: "Email or password is incorrect." });
        const hash = crypto.scryptSync(password, user.salt, 64);
        if (!crypto.timingSafeEqual(hash, Buffer.from(user.hash, "hex"))) {
          return sendJson(response, 401, { error: "Email or password is incorrect." });
        }
      }

      return sendJson(response, 200, { token: await createSession(normalizedEmail), email: normalizedEmail });
    }

    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 404, { error: "Not found." });
  }

  if (pathname === "/api/analysis") {
    const user = await getUser(request);
    const clientId = user ? `user:${user}` : getClientId(request);
    if (!clientId) return sendJson(response, 400, { error: "A valid client ID is required." });

    if (request.method === "GET") {
      const analysis = await db.getAnalysis(clientId);
      return analysis
        ? sendJson(response, 200, analysis)
        : sendJson(response, 404, { error: "No saved analysis." });
    }

    if (request.method === "POST") {
      let analysis;
      try {
        analysis = await readBody(request);
      } catch {
        return sendJson(response, 400, { error: "Could not save analysis." });
      }
      if (!analysis || !seasons.has(analysis.season) || !tones.has(analysis.tone) ||
          typeof analysis.hex !== "string" || !/^#[0-9a-f]{6}$/i.test(analysis.hex)) {
        return sendJson(response, 400, { error: "Invalid analysis data." });
      }
      await db.saveAnalysis(clientId, {
        season: analysis.season,
        tone: analysis.tone,
        hex: analysis.hex.toUpperCase()
      });
      return sendJson(response, 200, { saved: true });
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
  handleRequest(request, response).catch(error => {
    console.error(error);
    if (!response.headersSent) sendJson(response, 500, { error: "Server error." });
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Hue server listening on port ${port} (saving to ${db.storageName})`);
});
