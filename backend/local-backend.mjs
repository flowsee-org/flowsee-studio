import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";

// SMTP is optional; without it messages stay in the private local outbox.
async function sendEmail(to, subject, html) {
  if (!process.env.SMTP_HOST) {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(join(DATA_DIR, 'mail-outbox.jsonl'), JSON.stringify({ to, subject, html }) + '\n', { mode: 0o600 });
    return { local: true };
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } } : {}),
  });
  return transport.sendMail({ from: process.env.SMTP_FROM || 'Flowsee <noreply@localhost>', to, subject, html });
}

// --- Purge old soft-deleted records (admin) ------------------------------
async function purgeDeleted(entityName, olderThanDays = 30) {
  const isUserEntity = entityName === "User";
  const store = isUserEntity ? db.users : (db.entities[entityName] || []);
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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.STUDIO_DATA_DIR || join(ROOT, ".local");
const DB_FILE = join(DATA_DIR, "db.json");
const OTP_INBOX = join(DATA_DIR, "otp-inbox.log");
const KNOWN_ENTITIES = [
  "AppSettings",
  "ActivityLog",
  "AccountingPeriodLock",
  "BlogCategory",
  "BlogPost",
  "BookLoan",
  "Comment",
  "Customer",
  "Document",
  "Employee",
  "Expense",
  "Goal",
  "Income",
  "LeaveRequest",
  "Meeting",
  "Notification",
  "Password",
  "Project",
  "Salary",
  "SiteProject",
  "Tag",
  "Task",
  "TaskTemplate",
  "TimeEntry",
  "User",
  "VaultAccessLog",
];

// ---------------------------------------------------------------- RBAC policy
// Single source of truth for module access on the backend. The frontend mirrors
// this list in src/lib/permissions.js. Access is deny-by-default: a user only
// gets the modules explicitly listed in `module_access` (or covered by
// `module_sub_access`), admins additionally get every non-superadmin module,
// and superadmin-only modules are never granted through module_access.
const MODULE_DEFINITIONS = {
  dashboard: {},
  accounting: { adminOnly: true, superadminOnly: true },
  reports: { adminOnly: true, superadminOnly: true },
  meetings: {},
  tasks: {},
  projects: {},
  employees: { adminOnly: true, superadminOnly: true },
  "leave-requests": {},
  settings: { adminOnly: true, superadminOnly: true },
  admin: { adminOnly: true, roleOnly: true },
  "website-messages": { adminOnly: true },
  "site-content": { adminOnly: true },
  "blog-content": { adminOnly: true },
  passwords: {},
  documents: {},
  library: {},
  "time-tracker": {},
};
const MODULE_IDS = Object.keys(MODULE_DEFINITIONS);
const INACTIVE_MODULES_BY_DEFAULT = ["passwords", "documents"];
const MODULE_SECTIONS = {
  accounting: ["invoices_sales", "invoices_purchase", "expenses", "income", "reports", "settings"],
  reports: ["task_reports", "financial_reports"],
};
function defaultModuleAccessForRole(role) {
  if (role === "superadmin" || role === "admin") {
    return MODULE_IDS.filter((id) => !MODULE_DEFINITIONS[id].superadminOnly && !MODULE_DEFINITIONS[id].roleOnly);
  }
  return MODULE_IDS.filter((id) => {
    const def = MODULE_DEFINITIONS[id];
    return !def.superadminOnly && !def.adminOnly && !def.roleOnly && !INACTIVE_MODULES_BY_DEFAULT.includes(id);
  });
}
const DEFAULT_STAFF_MODULES = defaultModuleAccessForRole("user");

// A non-superadmin actor may only grant modules they can access themselves
// (delegation can never exceed the actor's own permissions).
function sanitizeModuleAccess(value, actor = null) {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.map((item) => String(item)))].filter((id) => {
    const def = MODULE_DEFINITIONS[id];
    if (!def || def.superadminOnly || def.roleOnly) return false;
    if (actor && actor.role !== "superadmin" && !canAccessModule(actor, id)) return false;
    return true;
  });
}
function sanitizeModuleSubAccess(value, actor = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const [moduleId, sections] of Object.entries(value)) {
    const validSections = MODULE_SECTIONS[moduleId];
    const def = MODULE_DEFINITIONS[moduleId];
    if (!validSections || !def || def.superadminOnly || def.roleOnly || !Array.isArray(sections)) continue;
    if (actor && actor.role !== "superadmin" && !canAccessModule(actor, moduleId)) continue;
    const kept = [...new Set(sections.map((key) => String(key)))].filter((key) => validSections.includes(key));
    if (kept.length) out[moduleId] = kept;
  }
  return out;
}
function mergeModuleAccessPreservingUngrantable(existingAccess, nextAccess, actor, roleChanging = false) {
  const clean = sanitizeModuleAccess(nextAccess, actor);
  if (clean === null) return null;
  if (!roleChanging && actor && actor.role !== "superadmin" && Array.isArray(existingAccess)) {
    const preserved = existingAccess
      .map((id) => String(id))
      .filter((id) => {
        const def = MODULE_DEFINITIONS[id];
        return def && (def.superadminOnly || def.roleOnly || !canAccessModule(actor, id));
      });
    return [...new Set([...preserved, ...clean])];
  }
  return clean;
}
function mergeModuleSubAccessPreservingUngrantable(existingSub, nextSub, actor, roleChanging = false) {
  const cleanSub = sanitizeModuleSubAccess(nextSub, actor);
  if (cleanSub === null) return null;
  if (!roleChanging && actor && actor.role !== "superadmin" && existingSub && typeof existingSub === "object") {
    const preservedSub = {};
    for (const [moduleId, sections] of Object.entries(existingSub)) {
      const def = MODULE_DEFINITIONS[moduleId];
      if (!def || !Array.isArray(sections) || sections.length === 0) continue;
      if (def.superadminOnly || def.roleOnly || !canAccessModule(actor, moduleId)) {
        preservedSub[moduleId] = sections;
      }
    }
    return { ...preservedSub, ...cleanSub };
  }
  return cleanSub;
}
function canAccessModule(u, moduleId) {
  if (!u || u.deleted_at || u.is_active === false || !moduleId) return false;
  const def = MODULE_DEFINITIONS[moduleId];
  if (!def) return false;
  if (moduleId === "dashboard") return true;
  if (u.role === "superadmin") return true;
  if (def.superadminOnly) return false;
  if (def.roleOnly || moduleId === "admin") return u.role === "admin";
  if (Array.isArray(u.module_access) && u.module_access.includes(moduleId)) return true;
  const sections = MODULE_SECTIONS[moduleId] || [];
  const sub = u.module_sub_access && typeof u.module_sub_access === "object" ? u.module_sub_access[moduleId] : null;
  if (Array.isArray(sub) && sub.some((key) => sections.includes(key))) return true;
  return false;
}

// Entity -> module mapping used by the generic entity router, restore, export
// and activity feed. Entities without a mapping are superadmin-only legacy data.
const ENTITY_MODULES = {
  AccountingPeriodLock: "accounting",
  AppSettings: "settings",
  Expense: "accounting",
  Income: "accounting",
  Salary: "accounting",
  Employee: "employees",
  LeaveRequest: "leave-requests",
  Meeting: "meetings",
  Project: "projects",
  Task: "tasks",
  TaskTemplate: "tasks",
  Tag: "tasks",
  Comment: "tasks",
  SiteProject: "site-content",
  BlogPost: "blog-content",
  BlogCategory: "blog-content",
  Password: "passwords",
  Document: "documents",
  BookLoan: "library",
  TimeEntry: "time-tracker",
};
const SUPERADMIN_ONLY_ENTITIES = new Set(["Customer", "Goal"]);
const SYSTEM_ONLY_ENTITIES = new Set(["ActivityLog", "VaultAccessLog"]);
const VAULT_ENTITIES = new Set(["Password", "Document"]);

function hasEntityAccess(u, entityName) {
  if (!u || u.deleted_at || u.is_active === false) return false;
  if (entityName === "User" || entityName === "Notification") return true;
  if (SYSTEM_ONLY_ENTITIES.has(entityName)) return true; // GET only; mutations handled separately
  if (SUPERADMIN_ONLY_ENTITIES.has(entityName)) return u.role === "superadmin";
  const moduleId = ENTITY_MODULES[entityName];
  if (!moduleId) return u.role === "superadmin";
  return canAccessModule(u, moduleId);
}
function entityRoleAllowed(u, entityName) {
  if (entityName === "VaultAccessLog") return u.role === "admin" || u.role === "superadmin";
  return true;
}
function activityLogVisibleTo(u, log) {
  if (u.role === "superadmin") return true;
  const entity = String(log?.entity_type || "");
  if (entity === "User") return u.role === "admin";
  if (SYSTEM_ONLY_ENTITIES.has(entity) || SUPERADMIN_ONLY_ENTITIES.has(entity) || entity === "Notification") return false;
  const moduleId = ENTITY_MODULES[entity];
  if (!moduleId) return false;
  return canAccessModule(u, moduleId);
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

// ------------------------------------------------ activity diffs & uploads
const ENTITY_LABELS_FA = {
  AppSettings: "تنظیمات",
  ActivityLog: "گزارش فعالیت",
  AccountingPeriodLock: "قفل دوره مالی",
  BlogCategory: "دسته‌بندی وبلاگ",
  BlogPost: "پست وبلاگ",
  BookLoan: "امانت کتاب",
  Comment: "نظر",
  Customer: "مشتری",
  Document: "سند",
  Employee: "کارمند",
  Expense: "هزینه",
  Goal: "هدف",
  Income: "درآمد",
  LeaveRequest: "درخواست مرخصی",
  Meeting: "جلسه",
  Notification: "اعلان",
  Password: "رمز عبور",
  Project: "پروژه",
  Salary: "حقوق",
  SiteProject: "پروژه سایت",
  Tag: "برچسب",
  Task: "تسک",
  TaskTemplate: "قالب تسک",
  TimeEntry: "ثبت زمان",
  User: "کاربر",
  VaultAccessLog: "گزارش دسترسی گاوصندوق",
};

const FIELD_LABELS_FA = {
  title: "عنوان",
  name: "نام",
  book_title: "نام کتاب",
  borrower_name: "امانت‌گیرنده",
  borrowed_at: "تاریخ امانت",
  returned_at: "تاریخ بازگشت",
  duration_seconds: "مدت زمان",
  started_at: "زمان شروع",
  ended_at: "زمان پایان",
  is_running: "در حال اجرا",
  billable: "قابل صورتحساب",
  work_date: "تاریخ فعالیت",
  task_id: "تسک",
  task_title: "عنوان تسک",
  status: "وضعیت",
  priority: "اولویت",
  description: "توضیحات",
  project_id: "پروژه",
  project_ids: "پروژه‌ها",
  project_name: "نام پروژه",
  assignees: "مسئولان",
  assignee: "مسئول",
  due_date: "تاریخ سررسید",
  tags: "برچسب‌ها",
  subtasks: "زیرتسک‌ها",
  checklist: "چک‌لیست",
  completion_checklist: "چک‌لیست تکمیل",
  time_spent: "زمان صرف‌شده",
  archived: "بایگانی",
  amount: "مبلغ",
  category: "دسته‌بندی",
  date: "تاریخ",
  receipt_url: "رسید",
  notes: "یادداشت",
  value: "مقدار محرمانه",
  username: "نام کاربری",
  url: "آدرس",
  share_token: "لینک اشتراک‌گذاری",
  recurring_config: "تنظیمات تکرار",
  start_date: "تاریخ شروع",
  end_date: "تاریخ پایان",
  manager: "مدیر",
  members: "اعضا",
  budget: "بودجه",
  color: "رنگ",
  role: "نقش",
  full_name: "نام کامل",
  phone: "شماره تماس",
  department: "دپارتمان",
  position: "سمت",
  is_active: "وضعیت حساب",
  module_access: "دسترسی ماژول‌ها",
  module_sub_access: "دسترسی زیربخش‌ها",
  text: "متن",
  read: "وضعیت مطالعه",
  month: "ماه",
  base_pay: "حقوق پایه",
  overtime: "اضافه‌کاری",
  deductions: "کسورات",
  benefits: "مزایا",
  employee_name: "نام کارمند",
  attachments: "پیوست‌ها",
  files: "فایل‌ها",
  status_updates: "به‌روزرسانی‌ها",
};

const VALUE_LABELS_FA = {
  todo: "در انتظار",
  in_progress: "در حال انجام",
  done: "انجام شده",
  active: "فعال",
  completed: "تکمیل شده",
  paused: "متوقف شده",
  approved: "تأیید شده",
  pending: "در انتظار",
  rejected: "رد شده",
  paid: "پرداخت شده",
  low: "کم",
  medium: "متوسط",
  high: "زیاد",
  urgent: "فوری",
  user: "کاربر",
  admin: "مدیر",
  superadmin: "مدیر ارشد",
};

const IGNORED_DIFF_FIELDS = new Set([
  "id",
  "updated_date",
  "updated_by",
  "created_date",
  "created_by",
  "created_by_id",
  "created_by_email",
  "password_hash",
  "session_version",
  "has_value",
  "deleted_at",
  "deleted_by",
  "force_logout",
]);

const SET_LIKE_DIFF_FIELDS = new Set(["project_ids", "assignees", "tags", "members", "module_access", "skills"]);

function entityLabelFa(entityName) {
  return ENTITY_LABELS_FA[entityName] || entityName;
}

function normalizeForDiff(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? null : value;
  }
  if (Array.isArray(value)) {
    const items = value.map(normalizeForDiff).filter((v) => v !== null);
    return items.length === 0 ? null : items;
  }
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const norm = normalizeForDiff(value[key]);
      if (norm !== null) out[key] = norm;
    }
    return Object.keys(out).length === 0 ? null : out;
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(normalizeForDiff(value));
}

function valuesEqualForDiff(field, beforeVal, afterVal) {
  if (SET_LIKE_DIFF_FIELDS.has(field)) {
    const toSortedSet = (v) =>
      Array.isArray(v)
        ? [...new Set(v.map((item) => String(item ?? "").trim()).filter(Boolean))].sort()
        : [];
    return JSON.stringify(toSortedSet(beforeVal)) === JSON.stringify(toSortedSet(afterVal));
  }
  return stableStringify(beforeVal) === stableStringify(afterVal);
}

function truncateText(text, maxLen = 120) {
  const clean = String(text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "خالی";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function formatDiffValue(field, value) {
  const norm = normalizeForDiff(value);
  if (norm === null) return "خالی";
  if (field === "receipt_url") return "فایل رسید پیوست‌شده";
  if (field === "share_token") return "لینک فعال";
  if (field === "archived") return norm ? "بایگانی‌شده" : "فعال";
  if (typeof norm === "boolean") return norm ? "بله" : "خیر";
  if (field === "status" || field === "priority" || field === "role") {
    return VALUE_LABELS_FA[String(norm)] || String(norm);
  }
  if (field === "project_ids" && Array.isArray(norm)) {
    const projectMap = new Map(
      (db.entities["Project"] || []).map((p) => [String(p.id), p.name || String(p.id)])
    );
    return truncateText(norm.map((id) => projectMap.get(String(id)) || String(id)).join("، "), 160);
  }
  if ((field === "subtasks" || field === "checklist" || field === "completion_checklist") && Array.isArray(norm)) {
    const done = norm.filter((item) => item && typeof item === "object" && item.done).length;
    return `${norm.length} مورد (${done} انجام شده)`;
  }
  if (Array.isArray(norm)) {
    const joined = norm
      .map((item) => (typeof item === "object" ? item.title || item.name || item.text || JSON.stringify(item) : String(item)))
      .join("، ");
    return truncateText(joined, 160);
  }
  if (typeof norm === "object") {
    return truncateText(JSON.stringify(norm), 120);
  }
  return truncateText(norm, 120);
}

function computeEntityDiff(entityName, beforeRec, patch, options = {}) {
  const { vaultEntity = false, rawPrevVaultValue, rawNextVaultValue, hasNextVaultValue = false } = options;
  const changes = [];
  const keys = Object.keys(patch || {});
  const changedFields = new Set();

  for (const field of keys) {
    if (IGNORED_DIFF_FIELDS.has(field)) continue;
    if (vaultEntity && field === "value") continue;
    const beforeVal = beforeRec?.[field];
    const afterVal = patch[field];
    if (valuesEqualForDiff(field, beforeVal, afterVal)) continue;
    changedFields.add(field);
    changes.push({
      field,
      label: FIELD_LABELS_FA[field] || field,
      from: formatDiffValue(field, beforeVal),
      to: formatDiffValue(field, afterVal),
    });
  }

  // Handle Vault secret comparison on plaintext values in memory without ever
  // storing plaintext or ciphertext in ActivityLog.
  if (vaultEntity && hasNextVaultValue) {
    const prevNorm = rawPrevVaultValue === undefined || rawPrevVaultValue === null ? "" : String(rawPrevVaultValue);
    const nextNorm = rawNextVaultValue === undefined || rawNextVaultValue === null ? "" : String(rawNextVaultValue);
    if (prevNorm !== nextNorm) {
      changes.push({
        field: "value",
        label: FIELD_LABELS_FA.value,
        redacted: true,
      });
    }
  }

  // Suppress redundant derived fields when the canonical array field changed.
  const filtered = changes.filter((entry) => {
    if ((entry.field === "project_id" || entry.field === "project_name") && changedFields.has("project_ids")) {
      return false;
    }
    if (entry.field === "assignee" && changedFields.has("assignees")) {
      return false;
    }
    return true;
  });

  return filtered;
}

function formatUpdateActivityDetails(actor, entityName, title, changes) {
  const label = entityLabelFa(entityName);
  if (changes.length === 1 && changes[0].field === "status") {
    return `${actor} وضعیت ${label} «${title}» را از «${changes[0].from}» به «${changes[0].to}» تغییر داد`;
  }
  const fieldNames = changes.map((c) => c.label).join("، ");
  return `${actor} ${label} «${title}» را ویرایش کرد: ${fieldNames}`;
}

const ALLOWED_UPLOAD_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

function normalizeUploadMime(rawMime) {
  return String(rawMime || "").split(";")[0].trim().toLowerCase();
}

function matchesFileSignature(mime, data) {
  if (!Buffer.isBuffer(data) || data.length === 0) return false;
  if (mime === "image/jpeg") {
    return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  }
  if (mime === "image/png") {
    return (
      data.length >= 8 &&
      data[0] === 0x89 &&
      data[1] === 0x50 &&
      data[2] === 0x4e &&
      data[3] === 0x47 &&
      data[4] === 0x0d &&
      data[5] === 0x0a &&
      data[6] === 0x1a &&
      data[7] === 0x0a
    );
  }
  if (mime === "image/webp") {
    return (
      data.length >= 12 &&
      data.subarray(0, 4).toString("ascii") === "RIFF" &&
      data.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (mime === "application/pdf") {
    return data.length >= 5 && data.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  return false;
}

// --------------------------------------------------------- vault encryption
const VAULT_ENC_PREFIX = "enc:v1:";
const VAULT_HKDF_SALT = Buffer.from("flowsee-studio-vault-salt-v1", "utf8");
const VAULT_HKDF_INFO = Buffer.from("vault-value-aes-256-gcm-v1", "utf8");

function getVaultKey() {
  const master = process.env.STUDIO_VAULT_KEY || db.secret;
  return Buffer.from(hkdfSync("sha256", Buffer.from(String(master), "utf8"), VAULT_HKDF_SALT, VAULT_HKDF_INFO, 32));
}
function isEncryptedVaultValue(value) {
  return typeof value === "string" && value.startsWith(VAULT_ENC_PREFIX);
}
function encryptVaultValue(plaintext) {
  if (plaintext === undefined || plaintext === null) return plaintext;
  const str = String(plaintext);
  if (str.length === 0) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getVaultKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(str, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_ENC_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}
function decryptVaultValue(stored) {
  if (stored === undefined || stored === null || stored === "") return "";
  const str = String(stored);
  // Backward-compatible read for legacy plaintext records written before encryption at rest.
  if (!isEncryptedVaultValue(str)) return str;
  const parts = str.slice(VAULT_ENC_PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw Object.assign(new Error("Corrupted encrypted vault value"), { status: 500 });
  }
  const [ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(ctB64, "base64url");
  if (iv.length !== 12 || tag.length !== 16) {
    throw Object.assign(new Error("Corrupted encrypted vault value"), { status: 500 });
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", getVaultKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw Object.assign(new Error("Failed to decrypt vault value"), { status: 500 });
  }
}
function hasStoredVaultValue(rec) {
  return Boolean(rec && rec.value !== undefined && rec.value !== null && String(rec.value).length > 0);
}
function redactVaultRecord(rec) {
  if (!rec) return rec;
  const { value: _secret, ...rest } = rec;
  return { ...rest, has_value: hasStoredVaultValue(rec) };
}
function revealVaultRecord(rec) {
  if (!rec) return rec;
  const hasValue = hasStoredVaultValue(rec);
  return { ...rec, value: hasValue ? decryptVaultValue(rec.value) : "", has_value: hasValue };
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
  const list = Array.isArray(assignees) ? assignees : (assignees ? [assignees] : []);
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

function saveDb() {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(DB_FILE + '.tmp', JSON.stringify(db, null, 2), { mode: 0o600 });
  renameSync(DB_FILE + '.tmp', DB_FILE);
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
    if (!parsed?.secret || !Array.isArray(parsed.users)) throw new Error('Invalid database structure');
    parsed.entities ||= {};
    for (const name of KNOWN_ENTITIES) parsed.entities[name] ||= [];
    return parsed;
  } catch (err) {
    throw new Error(`Cannot read database: ${err.message}`);
  }
}
const db = loadDb();

// Backfill legacy accounts created before module_access existed so that
// deny-by-default does not lock them out of their regular modules. Explicit
// empty arrays are preserved (a superadmin may intentionally grant nothing).
for (const user of db.users) {
  if (user.role !== "superadmin" && !Array.isArray(user.module_access)) {
    user.module_access = defaultModuleAccessForRole(user.role);
  }
}

// ---------------------------------------------------------------- passwords
function hashPassword(pw) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(pw), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(String(pw), salt, 64).toString("hex");
  return timingSafeEqual(Buffer.from(candidate, "hex"), Buffer.from(hash, "hex"));
}

// ------------------------------------------------------------------- tokens
const b64url = (buf) => Buffer.from(buf).toString("base64url");
function signToken(payload) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", db.secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}
function verifyToken(token) {
  if (!token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expect = createHmac("sha256", db.secret).update(`${header}.${body}`).digest("base64url");
  if (sig.length !== expect.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function issueToken(user) {
  const now = Date.now();
  return signToken({ sub: user.id, email: user.email, iat: now, version: user.session_version || 0, exp: now + TOKEN_TTL_MS });
}

// ----------------------------------------------------------------- users & OTP
function randomId(prefix) {
  return `${prefix || "rec"}_${randomBytes(6).toString("hex")}`;
}
function publicUser(u) {
  if (!u) return null;
  const { password_hash: _ph, ...rest } = u;
  return rest;
}
function findUserByEmail(email) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const matches = db.users.filter((u) => String(u.email || "").trim().toLowerCase() === normalizedEmail);
  // Prefer a usable account if older data contains a soft-deleted duplicate.
  return matches.find((u) => !u.deleted_at && u.is_active !== false)
    || matches.find((u) => !u.deleted_at)
    || matches[0];
}
function bootstrapAdmin() {
  if (db.users.length || !process.env.STUDIO_ADMIN_EMAIL) return;
  const password = process.env.STUDIO_ADMIN_PASSWORD || '';
  if (password.length < 12) throw new Error('STUDIO_ADMIN_PASSWORD must contain at least 12 characters');
  const now = new Date().toISOString();
  db.users.push({ id: randomId('u'), email: process.env.STUDIO_ADMIN_EMAIL.toLowerCase(),
    password_hash: hashPassword(password), full_name: 'مدیر سیستم', role: 'superadmin',
    is_verified: true, is_active: true, created_date: now, updated_date: now });
  saveDb();
}
bootstrapAdmin();

const otps = new Map(); // email -> { code, expiresAt }
const resets = new Map(); // token -> { email, expiresAt }

function newOtpCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function deliverOtp(email, code) {
  // Print to console for easy access
  console.log(`\n[local-auth] OTP for ${email}: ${code}\n`);

  // Log to file
  const line = `${new Date().toISOString()}  OTP for ${email}: ${code}\n`;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(OTP_INBOX, line);
  } catch {
    /* console output is enough */
  }

  // Send real email via Ethereal
  await sendEmail(
    email,
    "کد تایید ثبت‌نام - FlowSee Studio",
    `
    <div style="font-family: Tahoma, Arial, sans-serif; direction: rtl; text-align: right; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #ddd; border-radius: 8px;">
      <h2 style="color: #f97316;">استودیو فلوسی</h2>
      <p>کد تایید ثبت‌نام شما:</p>
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #f97316; padding: 20px; background: #f5f5f5; border-radius: 8px; text-align: center;">
        ${code}
      </div>
      <p style="color: #666; font-size: 14px;">این کد ظرف ۱۰ دقیقه منقضی می‌شود.</p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;">
      <p style="color: #999; font-size: 12px;">اگر شما این درخواست را نداده‌اید، این ایمیل را نادیده بگیرید.</p>
    </div>
    `
  );
}

async function deliverReset(email, token) {
  const resetUrl = `${process.env.STUDIO_PUBLIC_URL || 'http://localhost:5173'}/reset-password?token=${token}`;

  // Print to console
  console.log(`\n[local-auth] Password reset for ${email} -> ${resetUrl}\n`);

  // Log to file
  const line = `${new Date().toISOString()}  Password reset link for ${email}: ${resetUrl}\n`;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(OTP_INBOX, line);
  } catch {
    /* console output is enough */
  }

  // Send real email via Ethereal
  await sendEmail(
    email,
    "بازیابی رمز عبور - FlowSee Studio",
    `
    <div style="font-family: Tahoma, Arial, sans-serif; direction: rtl; text-align: right; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #ddd; border-radius: 8px;">
      <h2 style="color: #f97316;">استودیو فلوسی</h2>
      <p>برای بازیابی رمز عبور خود روی دکمه زیر کلیک کنید:</p>
      <a href="${resetUrl}" style="display: inline-block; background: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0;">بازیابی رمز عبور</a>
      <p style="color: #666; font-size: 14px;">این لینک ظرف ۱ ساعت منقضی می‌شود.</p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;">
      <p style="color: #999; font-size: 12px;">اگر شما این درخواست را نداده‌اید، این ایمیل را نادیده بگیرید.</p>
    </div>
    `
  );

  return resetUrl;
}

// ------------------------------------------------------------------ routing
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => { size += c.length; if (size > 12 * 1024 * 1024) { reject(Object.assign(new Error('Body too large'), { status: 413 })); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(body, contentType) {
  const m = /boundary=([^;]+)/.exec(contentType || "");
  if (!m) return [];
  let boundary = m[1].trim().replace(/^"|"$/g, "");
  boundary = "--" + boundary;
  const buf = Buffer.from(body);
  const search = Buffer.from(boundary);
  let pos = buf.indexOf(search);
  if (pos === -1) return [];
  const parts = [];
  let cursor = pos + search.length;
  const delim = Buffer.concat([Buffer.from("\r\n"), search]);
  while (true) {
    if (buf.subarray(cursor, cursor + 2).toString() === "--") break;
    let hStart = cursor;
    if (buf.subarray(hStart, hStart + 2).toString() === "\r\n") hStart += 2;
    const headerEnd = buf.indexOf("\r\n\r\n", hStart);
    if (headerEnd === -1) break;
    const headers = buf.subarray(hStart, headerEnd).toString("utf8");
    const contentStart = headerEnd + 4;
    const nextDelim = buf.indexOf(delim, contentStart);
    if (nextDelim === -1) break;
    const data = buf.subarray(contentStart, nextDelim);
    const nameM = /name="([^"]*)"/.exec(headers);
    const fileM = /filename="([^"]*)"/.exec(headers);
    const typeM = /Content-Type:\s*([^\r\n]+)/i.exec(headers);
    parts.push({
      name: nameM && nameM[1],
      filename: fileM && fileM[1],
      contentType: typeM ? typeM[1].trim() : "application/octet-stream",
      data,
    });
    cursor = nextDelim + delim.length;
  }
  return parts;
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(typeof body === "string" ? JSON.stringify(body) : JSON.stringify(body));
}
function error(res, status, message) {
  sendJson(res, status, { message });
}
function getAuthUser(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload) return null;
  const user = db.users.find(u => u.id === payload.sub);
  if (!user || user.deleted_at || user.is_active === false || user.force_logout || (user.session_version || 0) !== (payload.version || 0)) return null;
  return user;
}
function requireUser(res, u, api) {
  if (!u) {
    error(res, 401, "Not authenticated");
    return false;
  }
  return true;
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
    if (method === 'POST' && /\/auth\//.test(path)) {
      const now = Date.now();
      for (const [key, value] of authAttempts) if (value.until < now) authAttempts.delete(key);
      const key = req.socket.remoteAddress || 'local';
      const entry = authAttempts.get(key) || { count: 0, until: now + 60000 };
      entry.count++; authAttempts.set(key, entry);
      if (entry.count > 30) return error(res, 429, 'Too many attempts; try again in a minute');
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
      if (process.env.STUDIO_ALLOW_REGISTRATION !== 'true') return error(res, 403, 'Registration is disabled; ask an administrator for an invitation');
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
        // Local dev backend: verify immediately so the user can get in without
        // an email round-trip. Hosted services would require OTP verification here.
        is_verified: true,
        is_active: true,
        created_date: now,
        updated_date: now,
      };
      db.users.push(user);
      saveDb();
      // Return an access token immediately — no OTP step for local dev.
      return sendJson(res, 200, { access_token: issueToken(user), user: publicUser(user) });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/auth\/verify-otp$/.test(path)) {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.email || "").trim().toLowerCase();
      const code = String(body.otp_code || "");
      const record = otps.get(email);
      if (!record || record.expiresAt < Date.now())
        return error(res, 400, "Verification code has expired. Request a new one.");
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
      if (!user || user.deleted_at || user.is_active === false || !verifyPassword(String(body.password || ""), user.password_hash))
        return error(res, 401, "ایمیل یا رمز عبور نامعتبر است");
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
      if (!record || record.expiresAt < Date.now())
        return error(res, 400, "Reset link is invalid or has expired");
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
      if (user) { user.session_version = (user.session_version || 0) + 1; saveDb(); }
      return sendJson(res, 200, { success: true });
    }

    // --- Invite a user (Admin page) -----------------------------------------
    if (method === "POST" && /^\/apps\/[^/]+\/runtime\/users\/invite-user$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "invite")) return undefined;
      if (u.role !== "superadmin" && u.role !== "admin")
        return error(res, 403, "Only admins can invite users");
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const email = String(body.user_email || "").trim().toLowerCase();
      const role = ["user", "admin", "superadmin"].includes(body.role) ? body.role : "user";
      if (!email) return error(res, 400, "Email is required");
      if ((role === "superadmin" || role === "admin") && u.role !== "superadmin")
        return error(res, 403, "Only a superadmin can assign admin or superadmin roles");
      const now = new Date().toISOString();
      const existingUser = findUserByEmail(email);
      if (existingUser && !existingUser.deleted_at && existingUser.is_active !== false)
        return error(res, 409, "An account with this email already exists");
      if (existingUser) {
        if (existingUser.role === "superadmin" && (u.role !== "superadmin" || role !== "superadmin"))
          return error(res, 403, "Only a superadmin can restore a superadmin account");
        if (existingUser.role === "admin" && u.role !== "superadmin")
          return error(res, 403, "Only a superadmin can restore an admin account");
        const initialPassword = String(body.initial_password || "");
        delete existingUser.deleted_at;
        delete existingUser.deleted_by;
        existingUser.is_active = true;
        existingUser.email = email;
        existingUser.full_name = String(body.full_name || existingUser.full_name || "");
        existingUser.phone = String(body.phone || existingUser.phone || "");
        const roleChanged = existingUser.role !== role;
        existingUser.role = role;
        existingUser.module_access = !roleChanged && Array.isArray(existingUser.module_access)
          ? mergeModuleAccessPreservingUngrantable(existingUser.module_access, existingUser.module_access, u, false) ?? defaultModuleAccessForRole(role)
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
      // Dev backend: no email to deliver, so the user is created already
      // verified. If the admin supplies an initial password use it, otherwise
      // a random one (the member can log in and reset it).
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
        const token = randomBytes(24).toString('hex');
        resets.set(token, { email, expiresAt: Date.now() + 60 * 60 * 1000 });
        await deliverReset(email, token);
      }

      return sendJson(res, 200, { success: true, user: publicUser(user) });
    }

    // --- Current user (must come before the generic entity router) ----------
    if (/^\/apps\/[^/]+\/entities\/User\/me$/.test(path)) {
      const u = getAuthUser(req);
      if (method === "GET") {
        if (!requireUser(res, u, "me")) return undefined;
        return sendJson(res, 200, publicUser(u));
      }
      if (method === "PUT") {
        if (!requireUser(res, u, "me")) return undefined;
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
      if (!requireUser(res, u, "vault")) return undefined;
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

    // --- Restore a soft-deleted record (delete undo) --------------------
    const restoreMatch = /^\/apps\/[^/]+\/entities\/([^/]+)\/([^/]+)\/restore$/.exec(path);
    if (restoreMatch && method === "POST") {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "restore")) return undefined;
      const entityName = restoreMatch[1];
      const recordId = restoreMatch[2];
      if (!KNOWN_ENTITIES.includes(entityName) && entityName !== "User") return error(res, 404, "Unknown entity");
      const isUserEntity = entityName === "User";
      const manager = ['admin', 'superadmin'].includes(u.role);
      if (isUserEntity) {
        if (u.role !== "superadmin" && u.role !== "admin") return error(res, 403, 'Forbidden');
      } else {
        if (SYSTEM_ONLY_ENTITIES.has(entityName)) return error(res, 403, 'Forbidden');
        if (!hasEntityAccess(u, entityName)) return error(res, 403, 'Forbidden');
      }
      const store = isUserEntity ? db.users : (db.entities[entityName] ||= []);
      const rec = store.find((r) => r.id === recordId);
      if (!rec) return error(res, 404, `${entityName} not found`);
      if (isUserEntity && u.role !== 'superadmin' && (u.role !== 'admin' || rec.role !== 'user')) return error(res, 403, 'Forbidden');
      if (!isUserEntity && rec.created_by_id !== u.id && !manager && !VAULT_ENTITIES.has(entityName)) return error(res, 403, 'Forbidden');
      if (!rec.deleted_at) return error(res, 400, "Record is not deleted");
      delete rec.deleted_at;
      delete rec.deleted_by;
      if (isUserEntity) rec.is_active = true;
      rec.updated_date = new Date().toISOString();
      if (!isUserEntity && VAULT_ENTITIES.has(entityName)) logVaultAccess(u, "restore", entityName, rec);
      // Log the restore as a distinct activity so the audit trail is honest.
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
        record: isUserEntity ? publicUser(rec) : (VAULT_ENTITIES.has(entityName) ? redactVaultRecord(rec) : rec),
      });
    }

    // --- Entities ----------------------------------------------------------
    const entityMatch = /^\/apps\/[^/]+\/entities\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (entityMatch && ["GET", "POST", "PUT", "DELETE"].includes(method)) {
      const entityName = entityMatch[1];
      const recordId = entityMatch[2] || null;
      const u = getAuthUser(req);
      if (!requireUser(res, u, "entities")) return undefined;
      // The "User" entity mirrors the auth user store on purpose: registered
      // accounts are the directory that meeting/task pickers, the employees
      // page and the admin user list read from. password_hash is always
      // stripped on output.
      if (!KNOWN_ENTITIES.includes(entityName) && entityName !== "User") return error(res, 404, "Unknown entity");
      const isUserEntity = entityName === "User";
      const manager = ['admin', 'superadmin'].includes(u.role);
      const vaultEntity = VAULT_ENTITIES.has(entityName);
      // Deny-by-default RBAC gate. User reads stay available as the directory
      // (writes are checked per-action below); Notification and ActivityLog
      // reads are scoped below; system/audit entities are read-only.
      if (!isUserEntity && entityName !== "Notification") {
        if (entityName === "ActivityLog") {
          if (method !== "GET") return error(res, 403, "Forbidden");
        } else if (entityName === "VaultAccessLog") {
          if (method !== "GET" || !manager) return error(res, 403, "Forbidden");
        } else if (!hasEntityAccess(u, entityName) || !entityRoleAllowed(u, entityName)) {
          return error(res, 403, "Forbidden");
        }
      }
      const store = isUserEntity ? db.users : (db.entities[entityName] ||= []);

      const sanitize = isUserEntity ? publicUser : (vaultEntity ? redactVaultRecord : (r) => r);
      if (method === "GET") {
        if (recordId) {
          const rec = store.find((r) => r.id === recordId && !r.deleted_at);
          if (!rec) return error(res, 404, `${entityName} not found`);
          if (entityName === "ActivityLog" && !activityLogVisibleTo(u, rec)) return error(res, 403, 'Forbidden');
          if (entityName === 'Notification' && rec.user_id !== u.id) return error(res, 403, 'Forbidden');
          if (!manager && ['LeaveRequest', 'TimeEntry'].includes(entityName) && rec.created_by_id !== u.id && rec.user_id !== u.id && rec.employee_id !== u.id) return error(res, 403, 'Forbidden');
          if (vaultEntity) {
            const revealed = revealVaultRecord(rec);
            logVaultAccess(u, "read", entityName, rec);
            saveDb();
            return sendJson(res, 200, revealed);
          }
          return sendJson(res, 200, sanitize(rec));
        }
        let out = [...store];
        if (entityName === "ActivityLog" && u.role !== "superadmin") out = out.filter((r) => activityLogVisibleTo(u, r));
        if (entityName === 'Notification') out = out.filter((r) => r.user_id === u.id);
        if (!manager && ['LeaveRequest', 'TimeEntry'].includes(entityName)) out = out.filter(r => r.created_by_id === u.id || r.user_id === u.id || r.employee_id === u.id);
        // Soft-deleted records are hidden from normal reads (delete undo keeps
        // them in the store; see the restore endpoint below). Only managers may
        // ask for the deleted records.
        if (url.searchParams.get("includeDeleted") !== "1" || !manager)
          out = out.filter((r) => !r.deleted_at);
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
            out = out.filter((r) =>
              entries.every(([key, value]) => r[key] === value)
            );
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
          const keys = fields.split(",").map((k) => k.trim()).filter((k) => k && !(vaultEntity && k === "value"));
          out = out.map((r) => {
            const source = vaultEntity ? sanitize(r) : r;
            return Object.fromEntries(keys.map((k) => [k, source[k]]));
          });
        }
        if (vaultEntity && out.length > 0) {
          logVaultAccess(u, "list", entityName, null, { details: `${out.length} item(s)` });
          saveDb();
        }
        return sendJson(res, 200, fields ? out : out.map(sanitize));
      }

      if (method === "POST") {
        if (isUserEntity) return error(res, 403, "Use the invite endpoint to create users");
        if (entityName === "Notification" && u.role !== "superadmin") return error(res, 403, "Forbidden");
        const raw = (await readBody(req)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        if (typeof body !== "object" || body === null || Array.isArray(body))
          return error(res, 400, "Invalid entity payload");
        const now = new Date().toISOString();
        const { id: _id, created_date: _cd, updated_date: _ud, created_by_id: _cbi, ...rest } = body;
        if (entityName === "Comment") {
          if (typeof rest.entity_type !== "string" || !rest.entity_type.trim())
            return error(res, 400, "entity_type is required");
          if (typeof rest.entity_id !== "string" || !rest.entity_id.trim())
            return error(res, 400, "entity_id is required");
          if (typeof rest.text !== "string" || !rest.text.trim())
            return error(res, 400, "text is required");
          rest.entity_type = rest.entity_type.trim();
          rest.entity_id = rest.entity_id.trim();
          rest.text = rest.text.trim();
          rest.author_name = u.full_name || u.email;
          rest.author_email = u.email;
        }
        if (entityName === "BookLoan") {
          if (typeof rest.book_title !== "string" || !rest.book_title.trim())
            return error(res, 400, "book_title is required");
          rest.book_title = rest.book_title.trim();
          if (typeof rest.borrower_name === "string") rest.borrower_name = rest.borrower_name.trim();
          if (!rest.borrower_name)
            return error(res, 400, "borrower_name is required");
          rest.status = rest.returned_at ? "returned" : (rest.status === "returned" ? "returned" : "borrowed");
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
          id: randomId(
            entityName === "User" ? "u" : entityName.toLowerCase().replace(/[^a-z]/g, "")
          ),
          created_by_id: u.id,
          created_by: u.email,
          created_by_email: u.email,
          created_date: now,
          updated_date: now,
        };

        // Auto-generate task_number for Task entities
        if (entityName === "Task") {
          const taskCount = store.filter(t => t.task_number).length;
          rec.task_number = `TSK-${String(taskCount + 1).padStart(4, '0')}`;
        }

        // Encrypt vault secret value at rest before persisting.
        if (vaultEntity && rec.value !== undefined) {
          rec.value = encryptVaultValue(rec.value);
        }

        store.push(rec);
        if (vaultEntity) logVaultAccess(u, "create", entityName, rec);

        // Log activity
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

        // Create notifications for resolved Task assignees (skipping the actor)
        if (entityName === "Task") {
          const recipientIds = resolveAssigneeUserIds(
            Array.isArray(rec.assignees) && rec.assignees.length > 0 ? rec.assignees : (rec.assignee ? [rec.assignee] : [])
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
        if (entityName === 'Notification' && rec.user_id !== u.id) return error(res, 403, 'Forbidden');
        if (entityName === 'Comment' && !manager && rec.created_by_id !== u.id) return error(res, 403, 'Forbidden');
        if (!manager && !isUserEntity && ['LeaveRequest', 'TimeEntry'].includes(entityName) && rec.created_by_id !== u.id && rec.user_id !== u.id) return error(res, 403, 'Forbidden');
        // Never let a document overwrite its own identity or audit fields.
        let { id: _id, created_date: _cd, created_by_id: _cbi, ...rest } = body;
        if (entityName === 'Notification') {
          if (u.role !== 'superadmin') {
            rest = { read: rest.read !== undefined ? Boolean(rest.read) : Boolean(rec.read) };
          } else {
            // Prevent accidental recipient reassignment or audit spoofing even for superadmin.
            delete rest.user_id;
            delete rest.created_by;
            delete rest.created_by_email;
          }
        }
        if (entityName === 'Comment') {
          for (const immutable of ['author_name', 'author_email', 'entity_type', 'entity_id', 'created_by', 'created_by_email']) {
            delete rest[immutable];
          }
          if (rest.text !== undefined) {
            if (typeof rest.text !== 'string' || !rest.text.trim()) return error(res, 400, 'text is required');
            rest.text = rest.text.trim();
          }
        }
        if (entityName === 'BookLoan') {
          if (rest.book_title !== undefined) {
            if (typeof rest.book_title !== 'string' || !rest.book_title.trim()) return error(res, 400, 'book_title is required');
            rest.book_title = rest.book_title.trim();
          }
          if (rest.borrower_name !== undefined) {
            if (typeof rest.borrower_name !== 'string' || !rest.borrower_name.trim()) return error(res, 400, 'borrower_name is required');
            rest.borrower_name = rest.borrower_name.trim();
          }
          if (rest.returned_at) rest.status = 'returned';
          else if (rest.returned_at === '') rest.status = 'borrowed';
        }
        if (entityName === 'TimeEntry') {
          for (const immutable of ['user_id', 'user_name', 'created_by', 'created_by_email']) {
            delete rest[immutable];
          }
          if (rest.duration_seconds !== undefined) {
            rest.duration_seconds = Math.max(0, Math.floor(Number(rest.duration_seconds) || 0));
          }
          if (rest.billable !== undefined) rest.billable = Boolean(rest.billable);
          if (rest.is_running !== undefined) rest.is_running = Boolean(rest.is_running);
          if (typeof rest.description === 'string') rest.description = rest.description.trim();
        }
        if (isUserEntity) {
          const isSelf = rec.id === u.id;
          const adminFields = ['role', 'is_active', 'module_access', 'module_sub_access', 'force_logout'];
          // Self-service edits are limited to profile fields. Attempts to
          // change one's own role, activation or module grants are rejected
          // explicitly instead of being silently ignored.
          if (isSelf) {
            if (rest.role !== undefined && rest.role !== rec.role) return error(res, 403, 'Cannot change role');
            if (rest.is_active !== undefined && rest.is_active !== rec.is_active) return error(res, 403, 'Cannot change activation');
            if (rest.module_access !== undefined || rest.module_sub_access !== undefined || rest.force_logout) return error(res, 403, 'Forbidden');
            for (const key of adminFields) delete rest[key];
          } else {
            // Admins manage regular accounts only; they can never touch
            // another admin or a superadmin.
            if (!manager) return error(res, 403, 'Forbidden');
            if (rec.role === 'superadmin') return error(res, 403, 'Forbidden');
            if (u.role !== 'superadmin' && rec.role === 'admin') return error(res, 403, 'Forbidden');
          }
          const profileFields = ['full_name', 'phone', 'profile_image', 'department', 'position', 'hire_date', 'availability_status', 'skills', 'bio', 'onboarding_confirmations'];
          const allowed = isSelf ? [...profileFields] : [...profileFields, ...adminFields];
          for (const key of Object.keys(rest)) if (!allowed.includes(key)) delete rest[key];
          if (rest.role !== undefined) {
            if (!['user', 'admin', 'superadmin'].includes(rest.role)) return error(res, 400, 'Invalid role');
            if (rest.role === rec.role) delete rest.role;
            else if (
              rec.role === 'superadmin' ||
              (u.role !== 'superadmin' && (rec.role === 'admin' || rest.role === 'admin' || rest.role === 'superadmin'))
            ) {
              return error(res, 403, 'Cannot change role');
            }
          }
          const roleChanging = Boolean(rest.role && rest.role !== rec.role);
          if (rest.module_access !== undefined) {
            const merged = mergeModuleAccessPreservingUngrantable(rec.module_access, rest.module_access, u, roleChanging);
            if (merged === null) return error(res, 400, 'module_access must be an array');
            rest.module_access = merged;
          }
          if (rest.module_sub_access !== undefined) {
            const mergedSub = mergeModuleSubAccessPreservingUngrantable(rec.module_sub_access, rest.module_sub_access, u, roleChanging);
            if (mergedSub === null) return error(res, 400, 'module_sub_access must be an object');
            rest.module_sub_access = mergedSub;
          }
          if (roleChanging) {
            if (rest.module_access === undefined) rest.module_access = defaultModuleAccessForRole(rest.role);
            rest.module_sub_access = rest.module_sub_access || {};
          }
          if (rest.is_active !== undefined && typeof rest.is_active !== 'boolean') return error(res, 400, 'is_active must be a boolean');
          if (rest.is_active === false && isSelf) return error(res, 400, 'Cannot deactivate yourself');
          for (const key of ['full_name', 'phone', 'profile_image', 'department', 'position', 'hire_date', 'availability_status', 'bio']) {
            if (rest[key] !== undefined && typeof rest[key] !== 'string') return error(res, 400, `${key} must be a string`);
          }
          if (rest.skills !== undefined && (!Array.isArray(rest.skills) || rest.skills.some((s) => typeof s !== 'string'))) return error(res, 400, 'skills must be an array of strings');
          if (rest.onboarding_confirmations !== undefined && (!Array.isArray(rest.onboarding_confirmations) || rest.onboarding_confirmations.some((s) => typeof s !== 'string'))) return error(res, 400, 'onboarding_confirmations must be an array of strings');
          if (rest.force_logout) rec.session_version = (rec.session_version || 0) + 1;
        }

        // Preserve existing vault secret when value is omitted; always encrypt at rest.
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

        // Capture previous task assignees before mutating so we can notify newly added ones.
        const prevTaskAssigneeIds = entityName === "Task"
          ? new Set(resolveAssigneeUserIds(
              Array.isArray(rec.assignees) && rec.assignees.length > 0 ? rec.assignees : (rec.assignee ? [rec.assignee] : [])
            ))
          : null;

        // Compute deep normalized field diff before mutating rec.
        const changes = computeEntityDiff(entityName, rec, rest, {
          vaultEntity,
          rawPrevVaultValue,
          rawNextVaultValue,
          hasNextVaultValue,
        });

        const nowIso = new Date().toISOString();
        Object.assign(rec, rest, { updated_date: nowIso });
        if (vaultEntity) logVaultAccess(u, "update", entityName, rec);

        // Notify newly added Task assignees on PUT
        if (entityName === "Task" && prevTaskAssigneeIds) {
          const nextAssigneeIds = resolveAssigneeUserIds(
            Array.isArray(rec.assignees) && rec.assignees.length > 0 ? rec.assignees : (rec.assignee ? [rec.assignee] : [])
          );
          const addedAssigneeIds = nextAssigneeIds.filter((uid) => !prevTaskAssigneeIds.has(uid));
          emitTaskAssignmentNotifications(rec, u, addedAssigneeIds, nowIso);
        }

        // Log structured activity only when meaningful fields actually changed.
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
        // Only managers may delete user records (non-User entities follow the
        // generic rule).
        if (isUserEntity) {
          const isManager = u.role === "superadmin" || u.role === "admin";
          if (!isManager) return error(res, 403, "Only admins can remove users");
        }
        const i = store.findIndex((r) => r.id === recordId);
        if (i === -1) return error(res, 404, `${entityName} not found`);
        const deleted = store[i];
        if (entityName === 'Notification' && deleted.user_id !== u.id) return error(res, 403, 'Forbidden');
        if (!manager && !isUserEntity && !vaultEntity && deleted.created_by_id !== u.id) return error(res, 403, 'Forbidden');
        if (isUserEntity) {
          if (deleted.id === u.id) return error(res, 400, "Cannot delete your own account");
          if (deleted.role === "superadmin") return error(res, 403, "Cannot delete a superadmin");
          if (deleted.role === "admin" && u.role !== "superadmin")
            return error(res, 403, "Only a superadmin can delete an admin");
        }
        // Soft delete: keep the record and mark it so the UI can offer undo
        // (5-second window) before it is physically purged.
        const nowIso = new Date().toISOString();
        deleted.deleted_at = nowIso;
        deleted.deleted_by = u.id;
        if (isUserEntity) deleted.is_active = false; // deleted users can't log in
        store[i] = deleted;
        if (vaultEntity) logVaultAccess(u, "delete", entityName, deleted);

        // Log activity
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
      if (!requireUser(res, u, "notifications")) return undefined;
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
      if (!requireUser(res, u, "export")) return undefined;
      const entityName = path.match(/\/export\/([^/]+)$/)[1];
      if (!['admin', 'superadmin'].includes(u.role)) return error(res, 403, 'Forbidden');
      const isUserEntity = entityName === 'User';
      if (isUserEntity) {
        // Managers may export the user directory (password hashes are stripped).
      } else if (SYSTEM_ONLY_ENTITIES.has(entityName)) {
        if (u.role !== 'superadmin') return error(res, 403, 'Forbidden');
      } else if (!KNOWN_ENTITIES.includes(entityName)) {
        return error(res, 404, 'Unknown entity');
      } else if (!hasEntityAccess(u, entityName)) {
        return error(res, 403, 'Forbidden');
      }
      const rawStore = isUserEntity ? db.users.map(publicUser) : db.entities[entityName] || [];
      const store = VAULT_ENTITIES.has(entityName) ? rawStore.map(redactVaultRecord) : rawStore;
      if (VAULT_ENTITIES.has(entityName)) {
        logVaultAccess(u, 'export', entityName, { id: null, title: `${store.length} item(s)` });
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
        csvRows.push(headers.map((h) => {
          let val = row[h];
          if (val === null || val === undefined) val = "";
          if (typeof val === "object") val = JSON.stringify(val);
          return `"${String(val).replace(/"/g, '""')}"`;
        }).join(","));
      });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${entityName}.csv"`);
      return res.end("﻿" + csvRows.join("\n"));
    }

    // --- Backup / Restore -------------------------------------------------
    if (method === "GET" && /\/backup$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "backup")) return undefined;
      if (u.role !== "superadmin") return error(res, 403, "Only superadmin can backup");
      const entities = Object.fromEntries(Object.entries(db.entities).filter(([name]) => name !== "User"));
      const exportData = { entities, users: db.users.map((u) => { const { password_hash, ...rest } = u; return rest; }) };
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Content-Disposition", `attachment; filename="flowsee-backup-${new Date().toISOString().slice(0,10)}.json"`);
      return res.end(JSON.stringify(exportData, null, 2));
    }
    if (method === "POST" && /\/restore$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "restore")) return undefined;
      if (u.role !== "superadmin") return error(res, 403, "Only superadmin can restore");
      const raw = await readBody(req);
      const payload = String(req.headers['content-type'] || '').includes('multipart/form-data') ? parseMultipart(raw, req.headers['content-type']).find(p => p.filename)?.data : raw;
      if (!payload) return error(res, 400, 'No backup file');
      const body = JSON.parse(payload.toString('utf8'));
      const restoreEntities = body.entities && typeof body.entities === 'object' && !Array.isArray(body.entities)
        ? Object.fromEntries(
            Object.entries(body.entities)
              .filter(([key, value]) => KNOWN_ENTITIES.includes(key) && key !== 'User' && Array.isArray(value))
              .map(([key, value]) => [key, value.filter((rec) => rec && typeof rec === 'object' && !Array.isArray(rec))])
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
      if (!requireUser(res, u, "purge")) return undefined;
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
      if (!requireUser(res, u, "deactivate")) return undefined;
      if (u.role !== "superadmin" && u.role !== "admin") return error(res, 403, "Only admins can deactivate users");
      const targetId = path.match(/\/entities\/User\/([^/]+)\/deactivate$/)[1];
      const target = db.users.find((r) => r.id === targetId);
      if (!target) return error(res, 404, "User not found");
      if (target.id === u.id) return error(res, 400, "Cannot deactivate yourself");
      if (target.role === "superadmin") return error(res, 403, "Cannot deactivate a superadmin");
      if (target.role === "admin" && u.role !== "superadmin") return error(res, 403, "Only a superadmin can deactivate an admin");
      target.is_active = false;
      target.updated_date = new Date().toISOString();
      saveDb();
      return sendJson(res, 200, { success: true, user: publicUser(target) });
    }

    // --- Superadmin protection on role change -----------------------------
    // (handled inline in the PUT entity route below, but add explicit check)

    // --- Site content blog fallback (when VITE_MAIN_API_URL is local) ----
    if (pathStartsWith(path, "/studio/site-content/blog")) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "blog")) return undefined;
      if (!canAccessModule(u, "blog-content")) return error(res, 403, "Forbidden");
      const subPath = path.replace(/^\/studio\/site-content\/blog\/?/, "");
      const posts = db.entities["BlogPost"] ||= [];
      const categories = db.entities["BlogCategory"] ||= [
        { id: 1, name: "تکنولوژی و وب" },
        { id: 2, name: "کسب‌وکار و مدیریت" },
        { id: 3, name: "طراحی محصول" },
      ];

      if (method === "GET") {
        const sorted = [...posts.filter(p => !p.deleted_at)].sort((a, b) => (Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999)));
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
        const existing = posts.find(p => String(p.id) === String(postId) && !p.deleted_at);
        if (!existing) return error(res, 404, "Post not found");

        if (method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          Object.assign(existing, body, {
            sort_order: Number(body.sort_order ?? existing.sort_order ?? 0),
            updated_date: new Date().toISOString()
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
    if (pathStartsWith(path, "/studio/site-content") && !pathStartsWith(path, "/studio/site-content/blog") && !pathStartsWith(path, "/studio/site-content/images")) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "site-content")) return undefined;
      if (!canAccessModule(u, "site-content")) return error(res, 403, "Forbidden");
      const subPath = path.replace(/^\/studio\/site-content\/?/, "");
      const projects = db.entities["SiteProject"] ||= [];
      const services = [
        { id: "srv-1", title: "طراحی محصول و UI/UX" },
        { id: "srv-2", title: "توسعه وب و اپلیکیشن" },
        { id: "srv-3", title: "برندینگ و هویت بصری" },
      ];

      if (method === "GET" && !subPath) {
        const sorted = [...projects.filter(p => !p.deleted_at)].sort((a, b) => (Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999)));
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
        const proj = projects.find(p => String(p.id) === String(projId) && !p.deleted_at);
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
        const existing = projects.find(p => String(p.id) === String(projId) && !p.deleted_at);
        if (!existing) return error(res, 404, "Project not found");

        if (method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          Object.assign(existing, body, {
            sort_order: Number(body.sort_order ?? existing.sort_order ?? 0),
            updated_date: new Date().toISOString()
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
      if (!requireUser(res, u, "images")) return undefined;
      if (!canAccessModule(u, "site-content") && !canAccessModule(u, "blog-content")) return error(res, 403, "Forbidden");
      const raw = await readBody(req);
      const contentType = String(req.headers["content-type"] || "");
      const parts = parseMultipart(raw, contentType);
      const filePart = parts.find((p) => p.data && p.data.length > 0) || parts[0];
      if (!filePart) return error(res, 400, "No image provided");
      const dataUrl = `data:${filePart.contentType || "image/png"};base64,${filePart.data.toString("base64")}`;
      return sendJson(res, 200, { path: dataUrl, url: dataUrl });
    }

    // --- Integrations ------------------------------------------------
    if (method === "POST" && /^\/apps\/[^/]+\/integration-endpoints\/Core\/UploadFile$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "upload")) return undefined;
      if (!["accounting", "site-content", "blog-content"].some((id) => canAccessModule(u, id))) return error(res, 403, "Forbidden");
      const raw = await readBody(req);
      const contentType = String(req.headers["content-type"] || "");
      const parts = parseMultipart(raw, contentType);
      const filePart = parts.find((p) => p.data && p.data.length > 0) || parts[0];
      if (!filePart) return error(res, 400, "No file provided");
      if (filePart.data.length > 3 * 1024 * 1024)
        return error(res, 413, "File too large (max 3 MB)");
      const declaredMime = normalizeUploadMime(filePart.contentType);
      if (!ALLOWED_UPLOAD_MIMES.has(declaredMime)) {
        return error(res, 400, "Unsupported file type. Allowed: JPEG, PNG, WebP, PDF");
      }
      if (!matchesFileSignature(declaredMime, filePart.data)) {
        return error(res, 400, "File content does not match declared file type");
      }
      const dataUrl = `data:${declaredMime};base64,${filePart.data.toString("base64")}`;
      return sendJson(res, 200, { file_url: dataUrl });
    }

    if (method === "POST" && /^\/apps\/[^/]+\/integration-endpoints\/Core\/InvokeLLM$/.test(path)) {
      const u = getAuthUser(req);
      if (!requireUser(res, u, "llm")) return undefined;
      if (!["admin", "superadmin"].includes(u.role)) return error(res, 403, "Forbidden");
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const endpoint = process.env.STUDIO_LLM_URL || 'http://127.0.0.1:11434/api/generate';
      const response = await fetch(endpoint, { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: process.env.STUDIO_LLM_MODEL || 'qwen2.5:7b', prompt: String(body.prompt || ''), stream: false }),
        signal: AbortSignal.timeout(120000) });
      if (!response.ok) return error(res, 503, 'Local language model is unavailable');
      const result = await response.json();
      return sendJson(res, 200, result.response);
    }
  } catch (err) {
    console.error("[local-backend] handler error:", err);
    return error(res, err.status || (err instanceof SyntaxError ? 400 : 500), err.status ? err.message : "Request failed");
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
