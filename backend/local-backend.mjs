import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { DB_FILE, DATA_DIR, KNOWN_ENTITIES, entityLabelFa } from "./config.mjs";
import { error, parseMultipart, readBody, sendJson } from "./http.mjs";
import {
  DEFAULT_STAFF_MODULES,
  ENTITY_MODULES,
  SYSTEM_ONLY_ENTITIES,
  VAULT_ENTITIES,
  activityLogVisibleTo,
  canAccessModule,
  defaultModuleAccessForRole,
  entityRoleAllowed,
  hasEntityAccess,
  mergeModuleAccessPreservingUngrantable,
  mergeModuleSubAccessPreservingUngrantable,
  publicUser,
} from "./rbac.mjs";
import {
  createVaultCrypto,
  hashPassword,
  issueToken as signUserToken,
  randomId,
  verifyPassword,
  verifyToken as verifySignedToken,
} from "./crypto.mjs";
import { computeEntityDiff, formatUpdateActivityDetails } from "./activity.mjs";
import {
  ALLOWED_UPLOAD_MIMES,
  MAX_UPLOAD_BYTES,
  matchesFileSignature,
  normalizeUploadMime,
  resolveSafeUpload,
  saveUploadToDisk,
} from "./uploads.mjs";
import { deliverOtp, deliverReset } from "./mail.mjs";

const FILE_READ_MODULES = ["accounting", "site-content", "blog-content", "tasks", "projects"];

// ------------------------------------------------------------------ database
let dbVersion = 1;

function saveDb() {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(DB_FILE + ".tmp", JSON.stringify(db, null, 2), { mode: 0o600 });
  renameSync(DB_FILE + ".tmp", DB_FILE);
  dbVersion += 1;
}

function loadDb() {
  const fresh = () => ({
    secret: randomBytes(32).toString("hex"),
    users: [],
    entities: Object.fromEntries(KNOWN_ENTITIES.map((n) => [n, []])),
  });
  if (!existsSync(DB_FILE)) return fresh();
  try {
    const parsed = JSON.parse(readFileSync(DB_FILE, "utf8"));
    if (!parsed?.secret || !Array.isArray(parsed.users)) throw new Error("Invalid database structure");
    parsed.entities ||= {};
    for (const name of KNOWN_ENTITIES) parsed.entities[name] ||= [];
    return parsed;
  } catch (err) {
    throw new Error(`Cannot read database: ${err.message}`);
  }
}

const db = loadDb();

const {
  isEncryptedVaultValue,
  encryptVaultValue,
  hasStoredVaultValue,
  redactVaultRecord,
  revealVaultRecord,
} = createVaultCrypto(() => db.secret);

// Backfill legacy accounts created before module_access existed so that
// deny-by-default does not lock them out of their regular modules. Explicit
// empty arrays are preserved (a superadmin may intentionally grant nothing).
for (const user of db.users) {
  if (user.role !== "superadmin" && !Array.isArray(user.module_access)) {
    user.module_access = defaultModuleAccessForRole(user.role);
  }
}

const verifyToken = (token) => verifySignedToken(token, db.secret);
const issueToken = (user) => signUserToken(user, db.secret);

// --- Purge old soft-deleted records (admin) ------------------------------
async function purgeDeleted(entityName, olderThanDays = 30) {
  const isUserEntity = entityName === "User";
  const store = isUserEntity ? db.users : db.entities[entityName] || [];
  if (!Array.isArray(store)) return { purged: 0 };
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
  let purged = 0;
  for (let i = store.length - 1; i >= 0; i--) {
    const r = store[i];
    if (r.deleted_at && new Date(r.deleted_at) < cutoff) {
      store.splice(i, 1);
      purged++;
    }
  }
  if (purged > 0) saveDb();
  return { purged };
}

function logVaultAccess(u, action, entityName, rec, extra = {}) {
  const store = db.entities["VaultAccessLog"] ||= [];
  store.push({
    id: randomId("vlog"),
    user_id: u.id,
    user_name: u.full_name || u.email,
    user_email: u.email,
    action,
    entity_type: entityName,
    entity_id: rec?.id || null,
    entity_title: rec?.title || rec?.name || null,
    details: extra.details || "",
    created_date: new Date().toISOString(),
  });
}

// ------------------------------------------------ notification recipient helper
function normalizeIdentityKey(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/\u200c/g, " ")
    .replace(/[\u200d\u200e\u200f\ufeff]/g, "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("fa-IR");
}

function resolveAssigneeUserIds(assignees) {
  const list = Array.isArray(assignees) ? assignees : assignees ? [assignees] : [];
  const ids = new Set();
  const activeUsers = db.users.filter((u) => !u.deleted_at && u.is_active !== false);
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lowerEmail = trimmed.toLowerCase();
    const normName = normalizeIdentityKey(trimmed);
    const match =
      activeUsers.find((u) => u.id === trimmed) ||
      activeUsers.find((u) => String(u.email || "").trim().toLowerCase() === lowerEmail) ||
      activeUsers.find((u) => {
        const uName = normalizeIdentityKey(u.full_name || u.name);
        return uName && uName === normName;
      });
    if (match) ids.add(match.id);
  }
  return [...ids];
}

function emitTaskAssignmentNotifications(task, actor, recipientIds, nowIso) {
  if (!recipientIds.length) return;
  const notifStore = db.entities["Notification"] ||= [];
  for (const uid of recipientIds) {
    if (uid === actor.id) continue;
    notifStore.push({
      id: randomId("notif"),
      user_id: uid,
      created_by_id: actor.id,
      created_by: actor.email,
      title: "تسک جدید",
      message: `${actor.full_name || actor.email} تسک "${task.title || ""}" را به شما اختصاص داد`,
      type: "task_assigned",
      entity_type: "Task",
      entity_id: task.id,
      read: false,
      link: "/tasks",
      created_date: nowIso,
    });
  }
}

// ----------------------------------------------------------------- users & OTP
function findUserByEmail(email) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const matches = db.users.filter((u) => String(u.email || "").trim().toLowerCase() === normalizedEmail);
  // Prefer a usable account if older data contains a soft-deleted duplicate.
  return (
    matches.find((u) => !u.deleted_at && u.is_active !== false) ||
    matches.find((u) => !u.deleted_at) ||
    matches[0]
  );
}

function bootstrapAdmin() {
  if (db.users.length || !process.env.STUDIO_ADMIN_EMAIL) return;
  const password = process.env.STUDIO_ADMIN_PASSWORD || "";
  if (password.length < 12) throw new Error("STUDIO_ADMIN_PASSWORD must contain at least 12 characters");
  const now = new Date().toISOString();
  db.users.push({
    id: randomId("u"),
    email: process.env.STUDIO_ADMIN_EMAIL.toLowerCase(),
    password_hash: hashPassword(password),
    full_name: "مدیر سیستم",
    role: "superadmin",
    is_verified: true,
    is_active: true,
    created_date: now,
    updated_date: now,
  });
  saveDb();
}
bootstrapAdmin();

const otps = new Map(); // email -> { code, expiresAt }
const resets = new Map(); // token -> { email, expiresAt }

function newOtpCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// ------------------------------------------------------------------ auth & ETag
function getAuthUser(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload) return null;
  const user = db.users.find((u) => u.id === payload.sub);
  if (
    !user ||
    user.deleted_at ||
    user.is_active === false ||
    user.force_logout ||
    (user.session_version || 0) !== (payload.version || 0)
  ) {
    return null;
  }
  return user;
}

function requireUser(res, u) {
  if (!u) {
    error(res, 401, "Not authenticated");
    return false;
  }
  return true;
}

function buildWeakEtag(payloadJson) {
  const digest = createHash("sha1").update(payloadJson).digest("hex").slice(0, 16);
  return `W/"v${dbVersion}-${digest}"`;
}

function ifNoneMatchHit(req, etag) {
  const header = req.headers["if-none-match"];
  if (!header) return false;
  return String(header)
    .split(",")
    .map((part) => part.trim())
    .some((candidate) => candidate === "*" || candidate === etag);
}

const pathStartsWith = (path, prefix) => {
  const canon = path.startsWith("/") ? path : `/${path}`;
  return canon.startsWith(prefix) || canon.startsWith(`${prefix}/`);
};

// Main handler. `req.url` arrives without the "/api" mount prefix from
// connect-style middlewares, but we tolerate either form here.
const authAttempts = new Map();
export async function handleRequest(req, res) {
  const url = new URL(req.url || "/", "http://local");
  let path = decodeURIComponent(url.pathname);
  if (pathStartsWith(path, "/api")) path = path.slice("/api".length) || "/";
  const method = String(req.method || "GET").toUpperCase();

  try {
    if (method === "POST" && /\/auth\//.test(path)) {
      const now = Date.now();
      for (const [key, value] of authAttempts) if (value.until < now) authAttempts.delete(key);
      const key = req.socket.remoteAddress || "local";
      const entry = authAttempts.get(key) || { count: 0, until: now + 60000 };
      entry.count++;
      authAttempts.set(key, entry);
      if (entry.count > 30) return error(res, 429, "Too many attempts; try again in a minute");
    }

    // --- App public settings (platform contract) --------------------------
    if (method === "GET" && /^\/apps\/public\/prod\/public-settings\/by-id\/[^/]+$/.test(path)) {
      return sendJson(res, 200, { id: url.pathname.split("/").pop(), public_settings: {} });
    }

    // --- Email/password auth ----------------------------------------------
    if (method === "POST" && /^\/apps\/[^/]+\/auth\/register$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!email || !password) return error(res, 400, "Email and password are required");
      if (password.length < 6) return error(res, 400, "Password must be at least 6 characters");
      if (findUserByEmail(email)) return error(res, 409, "An account with this email already exists");
      if (process.env.STUDIO_ALLOW_REGISTRATION !== "true") {
        return error(res, 403, "Registration is disabled; ask an administrator for an invitation");
      }
      const now = new Date().toISOString();
      const user = {
        id: randomId("u"),
        email,
        password_hash: hashPassword(password),
        full_name: "",
        phone: "",
        profile_image: "",
        role: "user",
        module_access: [...DEFAULT_STAFF_MODULES],
        module_sub_access: {},
        is_verified: true,
        is_active: true,
        created_date: now,
        updated_date: now,
      };
      db.users.push(user);
      saveDb();
      return sendJson(res, 200, { access_token: issueToken(user), user: publicUser(user) });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/auth\/verify-otp$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.email || "").trim().toLowerCase();
      const code = String(body.otp_code || "");
      const record = otps.get(email);
      if (!record || record.expiresAt < Date.now()) {
        return error(res, 400, "Verification code has expired. Request a new one.");
      }
      if (String(record.code) !== code) return error(res, 400, "Invalid verification code");
      otps.delete(email);
      const user = findUserByEmail(email);
      if (!user) return error(res, 404, "User not found");
      user.is_verified = true;
      user.updated_date = new Date().toISOString();
      saveDb();
      return sendJson(res, 200, { access_token: issueToken(user), user: publicUser(user) });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/auth\/resend-otp$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.email || "").trim().toLowerCase();
      const code = newOtpCode();
      otps.set(email, { code, expiresAt: Date.now() + 10 * 60 * 1000 });
      await deliverOtp(email, code);
      return sendJson(res, 200, { success: true });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/auth\/login$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.email || "").trim().toLowerCase();
      const user = findUserByEmail(email);
      if (!user || user.deleted_at || user.is_active === false || !verifyPassword(String(body.password || ""), user.password_hash)) {
        return error(res, 401, "ایمیل یا رمز عبور نامعتبر است");
      }
      user.force_logout = false;
      user.last_login = new Date().toISOString();
      saveDb();
      return sendJson(res, 200, { access_token: issueToken(user), user: publicUser(user) });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/auth\/reset-password-request$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.email || "").trim().toLowerCase();
      const user = findUserByEmail(email);
      if (user) {
        const token = randomBytes(24).toString("hex");
        resets.set(token, { email, expiresAt: Date.now() + 60 * 60 * 1000 });
        await deliverReset(email, token);
      }
      // Always report success so the endpoint can't be used to probe emails.
      return sendJson(res, 200, { success: true });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/auth\/reset-password$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const token = String(body.reset_token || "");
      const record = resets.get(token);
      if (!record || record.expiresAt < Date.now()) {
        return error(res, 400, "Reset link is invalid or has expired");
      }
      const user = findUserByEmail(record.email);
      if (!user) return error(res, 404, "User not found");
      const pw = String(body.new_password || "");
      if (pw.length < 6) return error(res, 400, "Password must be at least 6 characters");
      user.password_hash = hashPassword(pw);
      user.session_version = (user.session_version || 0) + 1;
      user.updated_date = new Date().toISOString();
      resets.delete(token);
      saveDb();
      return sendJson(res, 200, { success: true });
    }

    if (method === "POST" && path === "/apps/auth/logout") {
      const user = getAuthUser(req);
      if (user) {
        user.session_version = (user.session_version || 0) + 1;
        saveDb();
      }
      return sendJson(res, 200, { success: true });
    }

    // --- Invite a user (Admin page) -----------------------------------------
    if (method === "POST" && /^\/apps\/[^/]+\/runtime\/users\/invite-user$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (u.role !== "superadmin" && u.role !== "admin") {
        return error(res, 403, "Only admins can invite users");
      }
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.user_email || "").trim().toLowerCase();
      const role = ["user", "admin", "superadmin"].includes(body.role) ? body.role : "user";
      if (!email) return error(res, 400, "Email is required");
      if ((role === "superadmin" || role === "admin") && u.role !== "superadmin") {
        return error(res, 403, "Only a superadmin can assign admin or superadmin roles");
      }
      const now = new Date().toISOString();
      const existingUser = findUserByEmail(email);
      if (existingUser && !existingUser.deleted_at && existingUser.is_active !== false) {
        return error(res, 409, "An account with this email already exists");
      }
      if (existingUser) {
        if (existingUser.role === "superadmin" && (u.role !== "superadmin" || role !== "superadmin")) {
          return error(res, 403, "Only a superadmin can restore a superadmin account");
        }
        if (existingUser.role === "admin" && u.role !== "superadmin") {
          return error(res, 403, "Only a superadmin can restore an admin account");
        }
        const initialPassword = String(body.initial_password || "");
        delete existingUser.deleted_at;
        delete existingUser.deleted_by;
        existingUser.is_active = true;
        existingUser.email = email;
        existingUser.full_name = String(body.full_name || existingUser.full_name || "");
        existingUser.phone = String(body.phone || existingUser.phone || "");
        const roleChanged = existingUser.role !== role;
        existingUser.role = role;
        existingUser.module_access =
          !roleChanged && Array.isArray(existingUser.module_access)
            ? mergeModuleAccessPreservingUngrantable(existingUser.module_access, existingUser.module_access, u, false) ??
              defaultModuleAccessForRole(role)
            : defaultModuleAccessForRole(role);
        existingUser.module_sub_access = !roleChanged
          ? mergeModuleSubAccessPreservingUngrantable(existingUser.module_sub_access, existingUser.module_sub_access, u, false) || {}
          : {};
        if (initialPassword.length >= 6) existingUser.password_hash = hashPassword(initialPassword);
        existingUser.updated_date = now;
        saveDb();
        console.log(`[local-auth] restored ${email} (role: ${role})`);
        return sendJson(res, 200, { success: true, reactivated: true, user: publicUser(existingUser) });
      }
      const initialPassword = String(body.initial_password || "");
      const user = {
        id: randomId("u"),
        email,
        password_hash: hashPassword(
          initialPassword.length >= 6 ? initialPassword : randomBytes(18).toString("hex")
        ),
        full_name: String(body.full_name || ""),
        phone: String(body.phone || ""),
        profile_image: String(body.profile_image || ""),
        role,
        module_access: defaultModuleAccessForRole(role),
        module_sub_access: {},
        is_verified: true,
        is_active: true,
        created_date: now,
        updated_date: now,
      };
      db.users.push(user);
      saveDb();
      if (!initialPassword) {
        const token = randomBytes(24).toString("hex");
        resets.set(token, { email, expiresAt: Date.now() + 60 * 60 * 1000 });
        await deliverReset(email, token);
      }
      return sendJson(res, 200, { success: true, user: publicUser(user) });
    }

    // --- Current user (must come before the generic entity router) ----------
    if (/^\/apps\/[^/]+\/entities\/User\/me$/.test(path)) {
      const u = getAuthUser(req);
      if (method === "GET") {
        if (!requireUser(res, u)) return undefined;
        return sendJson(res, 200, publicUser(u));
      }
      if (method === "PUT") {
        if (!requireUser(res, u)) return undefined;
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        for (const key of ["full_name", "phone", "profile_image"]) {
          if (body[key] !== undefined) {
            if (typeof body[key] !== "string") return error(res, 400, `${key} must be a string`);
            u[key] = body[key];
          }
        }
        u.updated_date = new Date().toISOString();
        saveDb();
        return sendJson(res, 200, publicUser(u));
      }
      return error(res, 405, "Method not allowed");
    }

    // --- Explicit vault secret access logging (reveal/copy) --------------
    if (method === "POST" && /^\/apps\/[^/]+\/vault\/access$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const entityName = String(body.entity_type || "");
      if (!VAULT_ENTITIES.has(entityName)) return error(res, 400, "Invalid vault entity");
      if (!canAccessModule(u, ENTITY_MODULES[entityName])) return error(res, 403, "Forbidden");
      const rec = (db.entities[entityName] || []).find((r) => r.id === body.entity_id && !r.deleted_at);
      if (!rec) return error(res, 404, "Record not found");
      const action = ["reveal", "copy", "hide", "view"].includes(body.action) ? body.action : "view";
      logVaultAccess(u, action, entityName, rec, { details: String(body.field || "") });
      saveDb();
      return sendJson(res, 200, { success: true });
    }

    // --- Authenticated disk-backed upload reader -------------------------
    const fileMatch = /^\/files\/([^/]+)$/.exec(path);
    if (fileMatch && method === "GET") {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!FILE_READ_MODULES.some((id) => canAccessModule(u, id))) return error(res, 403, "Forbidden");
      const resolved = resolveSafeUpload(fileMatch[1]);
      if (!resolved) return error(res, 404, "File not found");
      const bytes = readFileSync(resolved.path);
      res.statusCode = 200;
      res.setHeader("Content-Type", resolved.mime);
      res.setHeader("Content-Length", String(bytes.length));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.setHeader("Content-Disposition", `inline; filename="${resolved.filename}"`);
      return res.end(bytes);
    }

    // --- Restore a soft-deleted record (delete undo) --------------------
    const restoreMatch = /^\/apps\/[^/]+\/entities\/([^/]+)\/([^/]+)\/restore$/.exec(path);
    if (restoreMatch && method === "POST") {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      const entityName = restoreMatch[1];
      const recordId = restoreMatch[2];
      if (!KNOWN_ENTITIES.includes(entityName) && entityName !== "User") return error(res, 404, "Unknown entity");
      const isUserEntity = entityName === "User";
      const manager = ["admin", "superadmin"].includes(u.role);
      if (isUserEntity) {
        if (u.role !== "superadmin" && u.role !== "admin") return error(res, 403, "Forbidden");
      } else {
        if (SYSTEM_ONLY_ENTITIES.has(entityName)) return error(res, 403, "Forbidden");
        if (!hasEntityAccess(u, entityName)) return error(res, 403, "Forbidden");
      }
      const store = isUserEntity ? db.users : db.entities[entityName] ||= [];
      const rec = store.find((r) => r.id === recordId);
      if (!rec) return error(res, 404, `${entityName} not found`);
      if (isUserEntity && u.role !== "superadmin" && (u.role !== "admin" || rec.role !== "user")) {
        return error(res, 403, "Forbidden");
      }
      if (!isUserEntity && rec.created_by_id !== u.id && !manager && !VAULT_ENTITIES.has(entityName)) {
        return error(res, 403, "Forbidden");
      }
      if (!rec.deleted_at) return error(res, 400, "Record is not deleted");
      delete rec.deleted_at;
      delete rec.deleted_by;
      if (isUserEntity) rec.is_active = true;
      rec.updated_date = new Date().toISOString();
      if (!isUserEntity && VAULT_ENTITIES.has(entityName)) logVaultAccess(u, "restore", entityName, rec);
      const logStore = db.entities["ActivityLog"] ||= [];
      logStore.push({
        id: randomId("log"),
        user_id: u.id,
        user_name: u.full_name || u.email,
        action: "restore",
        entity_type: entityName,
        entity_id: recordId,
        entity_title: rec.title || rec.name || "مورد",
        details: `${u.full_name || u.email} ${entityLabelFa(entityName)} «${rec.title || rec.name || recordId}» را بازگردانی کرد`,
        created_date: new Date().toISOString(),
      });
      saveDb();
      return sendJson(res, 200, {
        success: true,
        record: isUserEntity ? publicUser(rec) : VAULT_ENTITIES.has(entityName) ? redactVaultRecord(rec) : rec,
      });
    }

    // --- Entities ----------------------------------------------------------
    const entityMatch = /^\/apps\/[^/]+\/entities\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (entityMatch && ["GET", "POST", "PUT", "DELETE"].includes(method)) {
      const entityName = entityMatch[1];
      const recordId = entityMatch[2] || null;
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!KNOWN_ENTITIES.includes(entityName) && entityName !== "User") return error(res, 404, "Unknown entity");
      const isUserEntity = entityName === "User";
      const manager = ["admin", "superadmin"].includes(u.role);
      const vaultEntity = VAULT_ENTITIES.has(entityName);
      if (!isUserEntity && entityName !== "Notification") {
        if (entityName === "ActivityLog") {
          if (method !== "GET") return error(res, 403, "Forbidden");
        } else if (entityName === "VaultAccessLog") {
          if (method !== "GET" || !manager) return error(res, 403, "Forbidden");
        } else if (!hasEntityAccess(u, entityName) || !entityRoleAllowed(u, entityName)) {
          return error(res, 403, "Forbidden");
        }
      }
      const store = isUserEntity ? db.users : db.entities[entityName] ||= [];
      const sanitize = isUserEntity ? publicUser : vaultEntity ? redactVaultRecord : (r) => r;
      const getProjects = () => db.entities["Project"] || [];

      if (method === "GET") {
        if (recordId) {
          const rec = store.find((r) => r.id === recordId && !r.deleted_at);
          if (!rec) return error(res, 404, `${entityName} not found`);
          if (entityName === "ActivityLog" && !activityLogVisibleTo(u, rec)) return error(res, 403, "Forbidden");
          if (entityName === "Notification" && rec.user_id !== u.id) return error(res, 403, "Forbidden");
          if (
            !manager &&
            ["LeaveRequest", "TimeEntry"].includes(entityName) &&
            rec.created_by_id !== u.id &&
            rec.user_id !== u.id &&
            rec.employee_id !== u.id
          ) {
            return error(res, 403, "Forbidden");
          }
          if (vaultEntity) {
            const revealed = revealVaultRecord(rec);
            logVaultAccess(u, "read", entityName, rec);
            saveDb();
            return sendJson(res, 200, revealed);
          }
          return sendJson(res, 200, sanitize(rec));
        }
        let out = [...store];
        if (entityName === "ActivityLog" && u.role !== "superadmin") {
          out = out.filter((r) => activityLogVisibleTo(u, r));
        }
        if (entityName === "Notification") out = out.filter((r) => r.user_id === u.id);
        if (!manager && ["LeaveRequest", "TimeEntry"].includes(entityName)) {
          out = out.filter((r) => r.created_by_id === u.id || r.user_id === u.id || r.employee_id === u.id);
        }
        if (url.searchParams.get("includeDeleted") !== "1" || !manager) {
          out = out.filter((r) => !r.deleted_at);
        }
        const sort = url.searchParams.get("sort");
        if (sort) {
          const desc = sort.startsWith("-");
          const field = desc ? sort.slice(1) : sort;
          if (!(vaultEntity && field === "value")) {
            out.sort((a, b) => {
              const va = a[field];
              const vb = b[field];
              if (va == null && vb == null) return 0;
              if (va == null) return 1;
              if (vb == null) return -1;
              const cmp =
                typeof va === "number" && typeof vb === "number"
                  ? va - vb
                  : String(va).localeCompare(String(vb));
              return desc ? -cmp : cmp;
            });
          }
        }
        const q = url.searchParams.get("q");
        if (q) {
          try {
            const query = JSON.parse(q);
            const entries = Object.entries(query).filter(([key]) => !(vaultEntity && key === "value"));
            out = out.filter((r) => entries.every(([key, value]) => r[key] === value));
          } catch {
            /* ignore malformed filter */
          }
        }
        const skip = parseInt(url.searchParams.get("skip") || "0", 10) || 0;
        const limit = parseInt(url.searchParams.get("limit") || "0", 10) || 0;
        out = skip ? out.slice(skip) : out;
        if (limit) out = out.slice(0, limit);
        const fields = url.searchParams.get("fields");
        if (fields) {
          const keys = fields
            .split(",")
            .map((k) => k.trim())
            .filter((k) => k && !(vaultEntity && k === "value"));
          out = out.map((r) => {
            const source = vaultEntity ? sanitize(r) : r;
            return Object.fromEntries(keys.map((k) => [k, source[k]]));
          });
        }
        const responseData = fields ? out : out.map(sanitize);
        const responseJson = JSON.stringify(responseData);
        const etag = buildWeakEtag(responseJson);
        if (ifNoneMatchHit(req, etag)) {
          res.statusCode = 304;
          res.setHeader("ETag", etag);
          res.setHeader("Cache-Control", "private, no-cache");
          return res.end();
        }
        if (vaultEntity && out.length > 0) {
          logVaultAccess(u, "list", entityName, null, { details: `${out.length} item(s)` });
          saveDb();
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("ETag", etag);
        res.setHeader("Cache-Control", "private, no-cache");
        return res.end(responseJson);
      }

      if (method === "POST") {
        if (isUserEntity) return error(res, 403, "Use the invite endpoint to create users");
        if (entityName === "Notification" && u.role !== "superadmin") return error(res, 403, "Forbidden");
        const raw = (await readBody(req)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          return error(res, 400, "Invalid entity payload");
        }
        const now = new Date().toISOString();
        const { id: _id, created_date: _cd, updated_date: _ud, created_by_id: _cbi, ...rest } = body;
        if (entityName === "Comment") {
          if (typeof rest.entity_type !== "string" || !rest.entity_type.trim()) {
            return error(res, 400, "entity_type is required");
          }
          if (typeof rest.entity_id !== "string" || !rest.entity_id.trim()) {
            return error(res, 400, "entity_id is required");
          }
          if (typeof rest.text !== "string" || !rest.text.trim()) {
            return error(res, 400, "text is required");
          }
          rest.entity_type = rest.entity_type.trim();
          rest.entity_id = rest.entity_id.trim();
          rest.text = rest.text.trim();
          rest.author_name = u.full_name || u.email;
          rest.author_email = u.email;
        }
        if (entityName === "BookLoan") {
          if (typeof rest.book_title !== "string" || !rest.book_title.trim()) {
            return error(res, 400, "book_title is required");
          }
          rest.book_title = rest.book_title.trim();
          if (typeof rest.borrower_name === "string") rest.borrower_name = rest.borrower_name.trim();
          if (!rest.borrower_name) return error(res, 400, "borrower_name is required");
          rest.status = rest.returned_at ? "returned" : rest.status === "returned" ? "returned" : "borrowed";
        }
        if (entityName === "TimeEntry") {
          rest.user_id = u.id;
          rest.user_name = u.full_name || u.email;
          rest.duration_seconds = Math.max(0, Math.floor(Number(rest.duration_seconds) || 0));
          rest.billable = Boolean(rest.billable);
          rest.is_running = Boolean(rest.is_running);
          if (typeof rest.description === "string") rest.description = rest.description.trim();
        }
        const rec = {
          ...rest,
          id: randomId(entityName === "User" ? "u" : entityName.toLowerCase().replace(/[^a-z]/g, "")),
          created_by_id: u.id,
          created_by: u.email,
          created_by_email: u.email,
          created_date: now,
          updated_date: now,
        };

        if (entityName === "Task") {
          const taskCount = store.filter((t) => t.task_number).length;
          rec.task_number = `TSK-${String(taskCount + 1).padStart(4, "0")}`;
        }

        if (vaultEntity && rec.value !== undefined) {
          rec.value = encryptVaultValue(rec.value);
        }

        store.push(rec);
        if (vaultEntity) logVaultAccess(u, "create", entityName, rec);

        const logStore = db.entities["ActivityLog"] ||= [];
        logStore.push({
          id: randomId("log"),
          user_id: u.id,
          user_name: u.full_name || u.email,
          action: "create",
          entity_type: entityName,
          entity_id: rec.id,
          entity_title: rec.title || rec.name || rec.body?.slice(0, 50) || "مورد",
          details: `${u.full_name || u.email} ${entityLabelFa(entityName)} «${rec.title || rec.name || rec.id}» را ایجاد کرد`,
          created_date: now,
        });

        if (entityName === "Task") {
          const recipientIds = resolveAssigneeUserIds(
            Array.isArray(rec.assignees) && rec.assignees.length > 0 ? rec.assignees : rec.assignee ? [rec.assignee] : []
          );
          emitTaskAssignmentNotifications(rec, u, recipientIds, now);
        }

        saveDb();
        return sendJson(res, 200, sanitize(rec));
      }

      if (method === "PUT") {
        if (!recordId) return error(res, 400, "Record id is required for updates");
        const raw = (await readBody(req)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        const rec = store.find((r) => r.id === recordId && !r.deleted_at);
        if (!rec) return error(res, 404, `${entityName} not found`);
        if (entityName === "Notification" && rec.user_id !== u.id) return error(res, 403, "Forbidden");
        if (entityName === "Comment" && !manager && rec.created_by_id !== u.id) return error(res, 403, "Forbidden");
        if (
          !manager &&
          !isUserEntity &&
          ["LeaveRequest", "TimeEntry"].includes(entityName) &&
          rec.created_by_id !== u.id &&
          rec.user_id !== u.id
        ) {
          return error(res, 403, "Forbidden");
        }
        let { id: _id, created_date: _cd, created_by_id: _cbi, ...rest } = body;
        if (entityName === "Notification") {
          if (u.role !== "superadmin") {
            rest = { read: rest.read !== undefined ? Boolean(rest.read) : Boolean(rec.read) };
          } else {
            delete rest.user_id;
            delete rest.created_by;
            delete rest.created_by_email;
          }
        }
        if (entityName === "Comment") {
          for (const immutable of ["author_name", "author_email", "entity_type", "entity_id", "created_by", "created_by_email"]) {
            delete rest[immutable];
          }
          if (rest.text !== undefined) {
            if (typeof rest.text !== "string" || !rest.text.trim()) return error(res, 400, "text is required");
            rest.text = rest.text.trim();
          }
        }
        if (entityName === "BookLoan") {
          if (rest.book_title !== undefined) {
            if (typeof rest.book_title !== "string" || !rest.book_title.trim()) {
              return error(res, 400, "book_title is required");
            }
            rest.book_title = rest.book_title.trim();
          }
          if (rest.borrower_name !== undefined) {
            if (typeof rest.borrower_name !== "string" || !rest.borrower_name.trim()) {
              return error(res, 400, "borrower_name is required");
            }
            rest.borrower_name = rest.borrower_name.trim();
          }
          if (rest.returned_at) rest.status = "returned";
          else if (rest.returned_at === "") rest.status = "borrowed";
        }
        if (entityName === "TimeEntry") {
          for (const immutable of ["user_id", "user_name", "created_by", "created_by_email"]) {
            delete rest[immutable];
          }
          if (rest.duration_seconds !== undefined) {
            rest.duration_seconds = Math.max(0, Math.floor(Number(rest.duration_seconds) || 0));
          }
          if (rest.billable !== undefined) rest.billable = Boolean(rest.billable);
          if (rest.is_running !== undefined) rest.is_running = Boolean(rest.is_running);
          if (typeof rest.description === "string") rest.description = rest.description.trim();
        }
        if (isUserEntity) {
          const isSelf = rec.id === u.id;
          const adminFields = ["role", "is_active", "module_access", "module_sub_access", "force_logout"];
          if (isSelf) {
            if (rest.role !== undefined && rest.role !== rec.role) return error(res, 403, "Cannot change role");
            if (rest.is_active !== undefined && rest.is_active !== rec.is_active) {
              return error(res, 403, "Cannot change activation");
            }
            if (rest.module_access !== undefined || rest.module_sub_access !== undefined || rest.force_logout) {
              return error(res, 403, "Forbidden");
            }
            for (const key of adminFields) delete rest[key];
          } else {
            if (!manager) return error(res, 403, "Forbidden");
            if (rec.role === "superadmin") return error(res, 403, "Forbidden");
            if (u.role !== "superadmin" && rec.role === "admin") return error(res, 403, "Forbidden");
          }
          const profileFields = [
            "full_name",
            "phone",
            "profile_image",
            "department",
            "position",
            "hire_date",
            "availability_status",
            "skills",
            "bio",
            "onboarding_confirmations",
          ];
          const allowed = isSelf ? [...profileFields] : [...profileFields, ...adminFields];
          for (const key of Object.keys(rest)) if (!allowed.includes(key)) delete rest[key];
          if (rest.role !== undefined) {
            if (!["user", "admin", "superadmin"].includes(rest.role)) return error(res, 400, "Invalid role");
            if (rest.role === rec.role) delete rest.role;
            else if (
              rec.role === "superadmin" ||
              (u.role !== "superadmin" && (rec.role === "admin" || rest.role === "admin" || rest.role === "superadmin"))
            ) {
              return error(res, 403, "Cannot change role");
            }
          }
          const roleChanging = Boolean(rest.role && rest.role !== rec.role);
          if (rest.module_access !== undefined) {
            const merged = mergeModuleAccessPreservingUngrantable(rec.module_access, rest.module_access, u, roleChanging);
            if (merged === null) return error(res, 400, "module_access must be an array");
            rest.module_access = merged;
          }
          if (rest.module_sub_access !== undefined) {
            const mergedSub = mergeModuleSubAccessPreservingUngrantable(
              rec.module_sub_access,
              rest.module_sub_access,
              u,
              roleChanging
            );
            if (mergedSub === null) return error(res, 400, "module_sub_access must be an object");
            rest.module_sub_access = mergedSub;
          }
          if (roleChanging) {
            if (rest.module_access === undefined) rest.module_access = defaultModuleAccessForRole(rest.role);
            rest.module_sub_access = rest.module_sub_access || {};
          }
          if (rest.is_active !== undefined && typeof rest.is_active !== "boolean") {
            return error(res, 400, "is_active must be a boolean");
          }
          if (rest.is_active === false && isSelf) return error(res, 400, "Cannot deactivate yourself");
          for (const key of [
            "full_name",
            "phone",
            "profile_image",
            "department",
            "position",
            "hire_date",
            "availability_status",
            "bio",
          ]) {
            if (rest[key] !== undefined && typeof rest[key] !== "string") {
              return error(res, 400, `${key} must be a string`);
            }
          }
          if (rest.skills !== undefined && (!Array.isArray(rest.skills) || rest.skills.some((s) => typeof s !== "string"))) {
            return error(res, 400, "skills must be an array of strings");
          }
          if (
            rest.onboarding_confirmations !== undefined &&
            (!Array.isArray(rest.onboarding_confirmations) || rest.onboarding_confirmations.some((s) => typeof s !== "string"))
          ) {
            return error(res, 400, "onboarding_confirmations must be an array of strings");
          }
          if (rest.force_logout) rec.session_version = (rec.session_version || 0) + 1;
        }

        const hasNextVaultValue = vaultEntity && rest.value !== undefined;
        let rawPrevVaultValue;
        let rawNextVaultValue;
        if (vaultEntity) {
          delete rest.has_value;
          if (hasNextVaultValue) {
            rawPrevVaultValue = revealVaultRecord(rec).value;
            rawNextVaultValue = rest.value === null ? "" : rest.value;
          }
          if (rest.value === undefined) {
            if (hasStoredVaultValue(rec) && !isEncryptedVaultValue(rec.value)) {
              rec.value = encryptVaultValue(rec.value);
            }
          } else if (rest.value === null) {
            delete rest.value;
          } else {
            rest.value = encryptVaultValue(rest.value);
          }
        }

        const prevTaskAssigneeIds =
          entityName === "Task"
            ? new Set(
                resolveAssigneeUserIds(
                  Array.isArray(rec.assignees) && rec.assignees.length > 0 ? rec.assignees : rec.assignee ? [rec.assignee] : []
                )
              )
            : null;

        const changes = computeEntityDiff(entityName, rec, rest, {
          vaultEntity,
          rawPrevVaultValue,
          rawNextVaultValue,
          hasNextVaultValue,
          getProjects,
        });

        const nowIso = new Date().toISOString();
        Object.assign(rec, rest, { updated_date: nowIso });
        if (vaultEntity) logVaultAccess(u, "update", entityName, rec);

        if (entityName === "Task" && prevTaskAssigneeIds) {
          const nextAssigneeIds = resolveAssigneeUserIds(
            Array.isArray(rec.assignees) && rec.assignees.length > 0 ? rec.assignees : rec.assignee ? [rec.assignee] : []
          );
          const addedAssigneeIds = nextAssigneeIds.filter((uid) => !prevTaskAssigneeIds.has(uid));
          emitTaskAssignmentNotifications(rec, u, addedAssigneeIds, nowIso);
        }

        if (changes.length > 0) {
          const logStore = db.entities["ActivityLog"] ||= [];
          const hasStatusChange = changes.some((c) => c.field === "status");
          const action = hasStatusChange ? "status_change" : "update";
          const actor = u.full_name || u.email;
          const title = rec.title || rec.name || rec.id;
          logStore.push({
            id: randomId("log"),
            user_id: u.id,
            user_name: actor,
            action,
            entity_type: entityName,
            entity_id: rec.id,
            entity_title: rec.title || rec.name || "مورد",
            details: formatUpdateActivityDetails(actor, entityName, title, changes),
            changes,
            created_date: nowIso,
          });
        }

        saveDb();
        return sendJson(res, 200, sanitize(rec));
      }

      if (method === "DELETE") {
        if (!recordId) return error(res, 400, "Record id is required for deletion");
        if (isUserEntity && u.role !== "superadmin" && u.role !== "admin") {
          return error(res, 403, "Only admins can remove users");
        }
        const i = store.findIndex((r) => r.id === recordId);
        if (i === -1) return error(res, 404, `${entityName} not found`);
        const deleted = store[i];
        if (entityName === "Notification" && deleted.user_id !== u.id) return error(res, 403, "Forbidden");
        if (!manager && !isUserEntity && !vaultEntity && deleted.created_by_id !== u.id) {
          return error(res, 403, "Forbidden");
        }
        if (isUserEntity) {
          if (deleted.id === u.id) return error(res, 400, "Cannot delete your own account");
          if (deleted.role === "superadmin") return error(res, 403, "Cannot delete a superadmin");
          if (deleted.role === "admin" && u.role !== "superadmin") {
            return error(res, 403, "Only a superadmin can delete an admin");
          }
        }
        const nowIso = new Date().toISOString();
        deleted.deleted_at = nowIso;
        deleted.deleted_by = u.id;
        if (isUserEntity) deleted.is_active = false;
        store[i] = deleted;
        if (vaultEntity) logVaultAccess(u, "delete", entityName, deleted);

        const logStore = db.entities["ActivityLog"] ||= [];
        logStore.push({
          id: randomId("log"),
          user_id: u.id,
          user_name: u.full_name || u.email,
          action: "delete",
          entity_type: entityName,
          entity_id: recordId,
          entity_title: deleted.title || deleted.name || "مورد",
          details: `${u.full_name || u.email} ${entityLabelFa(entityName)} «${deleted.title || deleted.name || recordId}» را حذف کرد`,
          created_date: nowIso,
        });

        saveDb();
        return sendJson(res, 200, { success: true, id: recordId });
      }
    }

    // --- Notifications (mark all read) ------------------------------------
    if (method === "POST" && /\/notification\/mark-all-read$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      const store = db.entities["Notification"] ||= [];
      store.forEach((n) => {
        if (n.user_id === u.id) n.read = true;
      });
      saveDb();
      return sendJson(res, 200, { success: true });
    }

    // --- CSV Export -------------------------------------------------------
    if (method === "GET" && /\/export\/([^/]+)$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      const entityName = path.match(/\/export\/([^/]+)$/)[1];
      if (!["admin", "superadmin"].includes(u.role)) return error(res, 403, "Forbidden");
      const isUserEntity = entityName === "User";
      if (isUserEntity) {
        // Managers may export the user directory (password hashes are stripped).
      } else if (SYSTEM_ONLY_ENTITIES.has(entityName)) {
        if (u.role !== "superadmin") return error(res, 403, "Forbidden");
      } else if (!KNOWN_ENTITIES.includes(entityName)) {
        return error(res, 404, "Unknown entity");
      } else if (!hasEntityAccess(u, entityName)) {
        return error(res, 403, "Forbidden");
      }
      const rawStore = isUserEntity ? db.users.map(publicUser) : db.entities[entityName] || [];
      const store = VAULT_ENTITIES.has(entityName) ? rawStore.map(redactVaultRecord) : rawStore;
      if (VAULT_ENTITIES.has(entityName)) {
        logVaultAccess(u, "export", entityName, { id: null, title: `${store.length} item(s)` });
        saveDb();
      }
      if (store.length === 0) {
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", `attachment; filename="${entityName}.csv"`);
        return res.end("");
      }
      const headers = Object.keys(store[0]);
      const csvRows = [headers.join(",")];
      store.forEach((row) => {
        csvRows.push(
          headers
            .map((h) => {
              let val = row[h];
              if (val === null || val === undefined) val = "";
              if (typeof val === "object") val = JSON.stringify(val);
              return `"${String(val).replace(/"/g, '""')}"`;
            })
            .join(",")
        );
      });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${entityName}.csv"`);
      return res.end("\ufeff" + csvRows.join("\n"));
    }

    // --- Backup / Restore -------------------------------------------------
    if (method === "GET" && /\/backup$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (u.role !== "superadmin") return error(res, 403, "Only superadmin can backup");
      const entities = Object.fromEntries(Object.entries(db.entities).filter(([name]) => name !== "User"));
      const exportData = {
        entities,
        users: db.users.map((usr) => {
          const { password_hash: _ph, ...rest } = usr;
          return rest;
        }),
      };
      res.setHeader("Content-Type", "application/json");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="flowsee-backup-${new Date().toISOString().slice(0, 10)}.json"`
      );
      return res.end(JSON.stringify(exportData, null, 2));
    }

    if (method === "POST" && /\/restore$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (u.role !== "superadmin") return error(res, 403, "Only superadmin can restore");
      const raw = await readBody(req);
      const payload = String(req.headers["content-type"] || "").includes("multipart/form-data")
        ? parseMultipart(raw, req.headers["content-type"]).find((p) => p.filename)?.data
        : raw;
      if (!payload) return error(res, 400, "No backup file");
      const body = JSON.parse(payload.toString("utf8"));
      const restoreEntities =
        body.entities && typeof body.entities === "object" && !Array.isArray(body.entities)
          ? Object.fromEntries(
              Object.entries(body.entities)
                .filter(([key, value]) => KNOWN_ENTITIES.includes(key) && key !== "User" && Array.isArray(value))
                .map(([key, value]) => [key, value.filter((rec) => rec && typeof rec === "object" && !Array.isArray(rec))])
            )
          : null;
      if (restoreEntities && Object.keys(restoreEntities).length > 0) {
        for (const [entityName, records] of Object.entries(restoreEntities)) {
          if (VAULT_ENTITIES.has(entityName)) {
            for (const rec of records) {
              if (hasStoredVaultValue(rec) && !isEncryptedVaultValue(rec.value)) {
                rec.value = encryptVaultValue(rec.value);
              }
            }
          }
        }
        Object.assign(db.entities, restoreEntities);
        saveDb();
        return sendJson(res, 200, { success: true, message: "Database restored" });
      }
      return error(res, 400, "Invalid backup format");
    }

    // --- Purge soft-deleted records (admin) -------------------------------
    if (method === "POST" && /\/purge\/([^/]+)$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (u.role !== "superadmin" && u.role !== "admin") return error(res, 403, "Only admins can purge");
      const entityName = path.match(/\/purge\/([^/]+)$/)[1];
      if (!KNOWN_ENTITIES.includes(entityName)) return error(res, 404, "Unknown entity");
      if (entityName === "User") {
        if (u.role !== "superadmin") return error(res, 403, "Only a superadmin can purge users");
      } else if (SYSTEM_ONLY_ENTITIES.has(entityName)) {
        return error(res, 403, "Forbidden");
      } else if (!hasEntityAccess(u, entityName)) {
        return error(res, 403, "Forbidden");
      }
      const result = await purgeDeleted(entityName, 30);
      return sendJson(res, 200, result);
    }

    // --- User deactivation ------------------------------------------------
    if (method === "POST" && /\/entities\/User\/[^/]+\/deactivate$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (u.role !== "superadmin" && u.role !== "admin") return error(res, 403, "Only admins can deactivate users");
      const targetId = path.match(/\/entities\/User\/([^/]+)\/deactivate$/)[1];
      const target = db.users.find((r) => r.id === targetId);
      if (!target) return error(res, 404, "User not found");
      if (target.id === u.id) return error(res, 400, "Cannot deactivate yourself");
      if (target.role === "superadmin") return error(res, 403, "Cannot deactivate a superadmin");
      if (target.role === "admin" && u.role !== "superadmin") {
        return error(res, 403, "Only a superadmin can deactivate an admin");
      }
      target.is_active = false;
      target.updated_date = new Date().toISOString();
      saveDb();
      return sendJson(res, 200, { success: true, user: publicUser(target) });
    }

    // --- Site content blog fallback (when VITE_MAIN_API_URL is local) ----
    if (pathStartsWith(path, "/studio/site-content/blog")) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!canAccessModule(u, "blog-content")) return error(res, 403, "Forbidden");
      const subPath = path.replace(/^\/studio\/site-content\/blog\/?/, "");
      const posts = db.entities["BlogPost"] ||= [];
      const categories = db.entities["BlogCategory"] ||= [
        { id: 1, name: "تکنولوژی و وب" },
        { id: 2, name: "کسب‌وکار و مدیریت" },
        { id: 3, name: "طراحی محصول" },
      ];

      if (method === "GET") {
        const sorted = [...posts.filter((p) => !p.deleted_at)].sort(
          (a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999)
        );
        return sendJson(res, 200, { posts: sorted, categories });
      }

      if (method === "POST" && !subPath) {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const newPost = {
          id: randomId("post"),
          ...body,
          sort_order: Number(body.sort_order ?? 0),
          created_by_id: u.id,
          created_date: new Date().toISOString(),
          updated_date: new Date().toISOString(),
        };
        posts.unshift(newPost);
        saveDb();
        return sendJson(res, 201, { success: true, post: newPost });
      }

      const postMatch = /^([^/]+)$/.exec(subPath);
      if (postMatch) {
        const postId = postMatch[1];
        const existing = posts.find((p) => String(p.id) === String(postId) && !p.deleted_at);
        if (!existing) return error(res, 404, "Post not found");

        if (method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          Object.assign(existing, body, {
            sort_order: Number(body.sort_order ?? existing.sort_order ?? 0),
            updated_date: new Date().toISOString(),
          });
          saveDb();
          return sendJson(res, 200, { success: true, post: existing });
        }

        if (method === "DELETE") {
          existing.deleted_at = new Date().toISOString();
          saveDb();
          return sendJson(res, 200, { success: true, message: "Post deleted" });
        }
      }
      return error(res, 405, "Method not allowed");
    }

    // --- Site content projects fallback (when VITE_MAIN_API_URL is local) ----
    if (
      pathStartsWith(path, "/studio/site-content") &&
      !pathStartsWith(path, "/studio/site-content/blog") &&
      !pathStartsWith(path, "/studio/site-content/images")
    ) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!canAccessModule(u, "site-content")) return error(res, 403, "Forbidden");
      const subPath = path.replace(/^\/studio\/site-content\/?/, "");
      const projects = db.entities["SiteProject"] ||= [];
      const services = [
        { id: "srv-1", title: "طراحی محصول و UI/UX" },
        { id: "srv-2", title: "توسعه وب و اپلیکیشن" },
        { id: "srv-3", title: "برندینگ و هویت بصری" },
      ];

      if (method === "GET" && !subPath) {
        const sorted = [...projects.filter((p) => !p.deleted_at)].sort(
          (a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999)
        );
        return sendJson(res, 200, { projects: sorted, services });
      }

      if (method === "POST" && subPath === "projects") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const newProject = {
          id: randomId("sproj"),
          ...body,
          sort_order: Number(body.sort_order ?? 0),
          created_by_id: u.id,
          created_date: new Date().toISOString(),
          updated_date: new Date().toISOString(),
        };
        projects.push(newProject);
        saveDb();
        return sendJson(res, 201, { success: true, project: newProject });
      }

      const caseStudyMatch = /^projects\/([^/]+)\/case-study$/.exec(subPath);
      if (caseStudyMatch && method === "PUT") {
        const projId = caseStudyMatch[1];
        const proj = projects.find((p) => String(p.id) === String(projId) && !p.deleted_at);
        if (!proj) return error(res, 404, "Project not found");
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        proj.case_study = body;
        proj.updated_date = new Date().toISOString();
        saveDb();
        return sendJson(res, 200, { success: true, case_study: body });
      }

      const projMatch = /^projects\/([^/]+)$/.exec(subPath);
      if (projMatch) {
        const projId = projMatch[1];
        const existing = projects.find((p) => String(p.id) === String(projId) && !p.deleted_at);
        if (!existing) return error(res, 404, "Project not found");

        if (method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          Object.assign(existing, body, {
            sort_order: Number(body.sort_order ?? existing.sort_order ?? 0),
            updated_date: new Date().toISOString(),
          });
          saveDb();
          return sendJson(res, 200, { success: true, project: existing });
        }

        if (method === "DELETE") {
          existing.deleted_at = new Date().toISOString();
          saveDb();
          return sendJson(res, 200, { success: true, message: "Project deleted" });
        }
      }

      return error(res, 405, "Method not allowed");
    }

    if (pathStartsWith(path, "/studio/site-content/images") && method === "POST") {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!canAccessModule(u, "site-content") && !canAccessModule(u, "blog-content")) {
        return error(res, 403, "Forbidden");
      }
      const raw = await readBody(req);
      const parts = parseMultipart(raw, String(req.headers["content-type"] || ""));
      const filePart = parts.find((p) => p.data && p.data.length > 0) || parts[0];
      if (!filePart) return error(res, 400, "No image provided");
      if (filePart.data.length > MAX_UPLOAD_BYTES) return error(res, 413, "File too large (max 3 MB)");
      const declaredMime = normalizeUploadMime(filePart.contentType);
      if (!ALLOWED_UPLOAD_MIMES.has(declaredMime) || declaredMime === "application/pdf") {
        return error(res, 400, "Unsupported image type. Allowed: JPEG, PNG, WebP");
      }
      if (!matchesFileSignature(declaredMime, filePart.data)) {
        return error(res, 400, "File content does not match declared file type");
      }
      const dataUrl = `data:${declaredMime};base64,${filePart.data.toString("base64")}`;
      return sendJson(res, 200, { path: dataUrl, url: dataUrl });
    }

    // --- Integrations ------------------------------------------------
    if (method === "POST" && /^\/apps\/[^/]+\/integration-endpoints\/Core\/UploadFile$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!["accounting", "site-content", "blog-content"].some((id) => canAccessModule(u, id))) {
        return error(res, 403, "Forbidden");
      }
      const raw = await readBody(req);
      const parts = parseMultipart(raw, String(req.headers["content-type"] || ""));
      const filePart = parts.find((p) => p.data && p.data.length > 0) || parts[0];
      if (!filePart) return error(res, 400, "No file provided");
      if (filePart.data.length > MAX_UPLOAD_BYTES) {
        return error(res, 413, "File too large (max 3 MB)");
      }
      const declaredMime = normalizeUploadMime(filePart.contentType);
      if (!ALLOWED_UPLOAD_MIMES.has(declaredMime)) {
        return error(res, 400, "Unsupported file type. Allowed: JPEG, PNG, WebP, PDF");
      }
      if (!matchesFileSignature(declaredMime, filePart.data)) {
        return error(res, 400, "File content does not match declared file type");
      }
      const saved = saveUploadToDisk(declaredMime, filePart.data);
      return sendJson(res, 200, saved);
    }

    if (method === "POST" && /^\/apps\/[^/]+\/integration-endpoints\/Core\/InvokeLLM$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u)) return undefined;
      if (!["admin", "superadmin"].includes(u.role)) return error(res, 403, "Forbidden");
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const endpoint = process.env.STUDIO_LLM_URL || "http://127.0.0.1:11434/api/generate";
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: process.env.STUDIO_LLM_MODEL || "qwen2.5:7b",
          prompt: String(body.prompt || ""),
          stream: false,
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) return error(res, 503, "Local language model is unavailable");
      const result = await response.json();
      return sendJson(res, 200, result.response);
    }
  } catch (err) {
    console.error("[local-backend] handler error:", err);
    return error(
      res,
      err.status || (err instanceof SyntaxError ? 400 : 500),
      err.status ? err.message : "Request failed"
    );
  }

  return error(res, 404, "Not found");
}

export function localBackendPlugin() {
  return {
    name: "local-backend",
    configureServer(server) {
      server.middlewares.use("/api", (req, res) => {
        handleRequest(req, res).catch((err) => {
          console.error("[local-backend] unhandled error:", err);
          if (!res.headersSent) error(res, 500, "Internal server error");
          else res.end();
        });
      });
    },
  };
}
