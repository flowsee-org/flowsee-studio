// Single source of truth for module access on the backend. The frontend mirrors
// this list in src/lib/permissions.js. Access is deny-by-default.

export const MODULE_DEFINITIONS = {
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

export const MODULE_IDS = Object.keys(MODULE_DEFINITIONS);
export const INACTIVE_MODULES_BY_DEFAULT = ["passwords", "documents"];

export const MODULE_SECTIONS = {
  accounting: ["invoices_sales", "invoices_purchase", "expenses", "income", "reports", "settings"],
  reports: ["task_reports", "financial_reports"],
};

export const ENTITY_MODULES = {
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

export const SUPERADMIN_ONLY_ENTITIES = new Set(["Customer", "Goal"]);
export const SYSTEM_ONLY_ENTITIES = new Set(["ActivityLog", "VaultAccessLog"]);
export const VAULT_ENTITIES = new Set(["Password", "Document"]);

export function defaultModuleAccessForRole(role) {
  if (role === "superadmin" || role === "admin") {
    return MODULE_IDS.filter((id) => !MODULE_DEFINITIONS[id].superadminOnly && !MODULE_DEFINITIONS[id].roleOnly);
  }
  return MODULE_IDS.filter((id) => {
    const def = MODULE_DEFINITIONS[id];
    return !def.superadminOnly && !def.adminOnly && !def.roleOnly && !INACTIVE_MODULES_BY_DEFAULT.includes(id);
  });
}

export const DEFAULT_STAFF_MODULES = defaultModuleAccessForRole("user");

export function canAccessModule(u, moduleId) {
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

export function sanitizeModuleAccess(value, actor = null) {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.map((item) => String(item)))].filter((id) => {
    const def = MODULE_DEFINITIONS[id];
    if (!def || def.superadminOnly || def.roleOnly) return false;
    if (actor && actor.role !== "superadmin" && !canAccessModule(actor, id)) return false;
    return true;
  });
}

export function sanitizeModuleSubAccess(value, actor = null) {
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

export function mergeModuleAccessPreservingUngrantable(existingAccess, nextAccess, actor, roleChanging = false) {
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

export function mergeModuleSubAccessPreservingUngrantable(existingSub, nextSub, actor, roleChanging = false) {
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

export function hasEntityAccess(u, entityName) {
  if (!u || u.deleted_at || u.is_active === false) return false;
  if (entityName === "User" || entityName === "Notification") return true;
  if (SYSTEM_ONLY_ENTITIES.has(entityName)) return true; // GET only; mutations handled separately
  if (SUPERADMIN_ONLY_ENTITIES.has(entityName)) return u.role === "superadmin";
  const moduleId = ENTITY_MODULES[entityName];
  if (!moduleId) return u.role === "superadmin";
  return canAccessModule(u, moduleId);
}

export function entityRoleAllowed(u, entityName) {
  if (entityName === "VaultAccessLog") return u.role === "admin" || u.role === "superadmin";
  return true;
}

export function activityLogVisibleTo(u, log) {
  if (u.role === "superadmin") return true;
  const entity = String(log?.entity_type || "");
  if (entity === "User") return u.role === "admin";
  if (SYSTEM_ONLY_ENTITIES.has(entity) || SUPERADMIN_ONLY_ENTITIES.has(entity) || entity === "Notification") return false;
  const moduleId = ENTITY_MODULES[entity];
  if (!moduleId) return false;
  return canAccessModule(u, moduleId);
}

export function publicUser(u) {
  if (!u) return null;
  const { password_hash: _ph, ...rest } = u;
  return rest;
}
