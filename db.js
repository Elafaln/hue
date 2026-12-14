// db.js — where Hue saves accounts, login sessions and color analyses.
//
// On Google Cloud the data goes into a Firestore database, so it stays
// saved when the server restarts.
// On your own computer (npm start) it goes into small JSON files in a
// temporary folder, so you can test without any setup.

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const SESSION_DAYS = 30;
const useFirestore = Boolean(process.env.K_SERVICE || process.env.USE_FIRESTORE);

// Firestore document names can't contain "/", so emails and ids are encoded.
const docId = value => encodeURIComponent(value);
// Login tokens are stored scrambled, so a leaked database can't be used to sign in.
const tokenId = token => crypto.createHash("sha256").update(token).digest("hex");
const isExpired = createdAt => Date.now() - createdAt > SESSION_DAYS * 24 * 60 * 60 * 1000;

// Talks to Firestore through its web address (REST API), so no extra
// packages need to be installed.
function firestoreStore() {
  let projectId = process.env.GOOGLE_CLOUD_PROJECT || "";
  let cachedToken = null;

  // On Google Cloud, the server asks Google's "metadata server" for a pass
  // (access token) that lets it use the database. FIRESTORE_TOKEN is only
  // for testing on your own computer.
  async function metadata(pathPart) {
    const response = await fetch(`http://metadata.google.internal/computeMetadata/v1/${pathPart}`, {
      headers: { "Metadata-Flavor": "Google" }
    });
    if (!response.ok) throw new Error(`Metadata server error ${response.status}`);
    return response;
  }

  async function getToken() {
    if (process.env.FIRESTORE_TOKEN) return process.env.FIRESTORE_TOKEN;
    if (cachedToken && cachedToken.expires > Date.now()) return cachedToken.value;
    const data = await (await metadata("instance/service-accounts/default/token")).json();
    cachedToken = { value: data.access_token, expires: Date.now() + (data.expires_in - 60) * 1000 };
    return cachedToken.value;
  }

  async function getProjectId() {
    if (!projectId) projectId = await (await metadata("project/project-id")).text();
    return projectId;
  }

  // Firestore stores each value with its type, like {stringValue: "hi"}.
  const toFields = data => Object.fromEntries(Object.entries(data).map(([key, value]) =>
    [key, typeof value === "number" ? { integerValue: String(value) } : { stringValue: String(value) }]));
  const fromFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([key, value]) =>
    [key, "integerValue" in value ? Number(value.integerValue) : value.stringValue]));

  async function request(method, collection, id, body) {
    const base = `https://firestore.googleapis.com/v1/projects/${await getProjectId()}/databases/(default)/documents/${collection}`;
    const url = method === "POST"
      ? `${base}?documentId=${encodeURIComponent(id)}`
      : `${base}/${encodeURIComponent(id)}`;
    const response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await getToken()}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify({ fields: toFields(body) }) : undefined
    });
    if (response.status === 404 && method === "GET") return null;
    if (response.status === 409 && method === "POST") return false; // already exists
    if (!response.ok) throw new Error(`Firestore ${method} ${collection} failed: ${response.status} ${await response.text()}`);
    return method === "GET" ? fromFields((await response.json()).fields) : true;
  }

  const getDoc = (collection, id) => request("GET", collection, id);
  const createDoc = (collection, id, data) => request("POST", collection, id, data);
  const setDoc = (collection, id, data) => request("PATCH", collection, id, data);
  const deleteDoc = (collection, id) => request("DELETE", collection, id);

  return {
    async getUser(email) {
      return getDoc("users", docId(email));
    },
    // Returns false if an account with this email already exists.
    async createUser(email, data) {
      return createDoc("users", docId(email), { email, ...data, createdAt: Date.now() });
    },
    async createSession(token, email) {
      await setDoc("sessions", tokenId(token), { email, createdAt: Date.now() });
    },
    async getSession(token) {
      const session = await getDoc("sessions", tokenId(token));
      if (!session) return null;
      if (isExpired(session.createdAt)) {
        await deleteDoc("sessions", tokenId(token));
        return null;
      }
      return session.email;
    },
    async deleteSession(token) {
      await deleteDoc("sessions", tokenId(token));
    },
    async getAnalysis(id) {
      const doc = await getDoc("analyses", docId(id));
      if (!doc) return null;
      const { season, tone, hex } = doc;
      return { season, tone, hex };
    },
    async saveAnalysis(id, analysis) {
      await setDoc("analyses", docId(id), { ...analysis, updatedAt: Date.now() });
    }
  };
}

function fileStore() {
  const folder = process.env.DATA_DIR || path.join(os.tmpdir(), "hue-data");
  fs.mkdirSync(folder, { recursive: true });
  const fileFor = name => path.join(folder, `${name}.json`);
  const read = name => {
    try {
      return JSON.parse(fs.readFileSync(fileFor(name), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
  };
  const write = (name, data) => fs.writeFileSync(fileFor(name), JSON.stringify(data), "utf8");

  return {
    async getUser(email) {
      return read("users")[email] || null;
    },
    async createUser(email, data) {
      const users = read("users");
      if (users[email]) return false;
      users[email] = { email, ...data, createdAt: Date.now() };
      write("users", users);
      return true;
    },
    async createSession(token, email) {
      const sessions = read("sessions");
      sessions[tokenId(token)] = { email, createdAt: Date.now() };
      write("sessions", sessions);
    },
    async getSession(token) {
      const session = read("sessions")[tokenId(token)];
      return session && !isExpired(session.createdAt) ? session.email : null;
    },
    async deleteSession(token) {
      const sessions = read("sessions");
      delete sessions[tokenId(token)];
      write("sessions", sessions);
    },
    async getAnalysis(id) {
      return read("analyses")[id] || null;
    },
    async saveAnalysis(id, analysis) {
      const analyses = read("analyses");
      analyses[id] = analysis;
      write("analyses", analyses);
    }
  };
}

module.exports = useFirestore ? firestoreStore() : fileStore();
module.exports.storageName = useFirestore ? "Firestore" : "local files";
