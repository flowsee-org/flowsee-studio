export const MODULES = [
  { id: "dashboard", label: "داشبورد", path: "/" },
  { id: "accounting", label: "حسابداری", path: "/accounting", adminOnly: true, superadminOnly: true },
  { id: "reports", label: "گزارش", path: "/reports", adminOnly: true, superadminOnly: true },
  { id: "meetings", label: "جلسه", path: "/meetings" },
  { id: "tasks", label: "تسک", path: "/tasks" },
  { id: "projects", label: "پروژه", path: "/projects" },
  { id: "employees", label: "کارکنان", path: "/employees", adminOnly: true, superadminOnly: true },
  { id: "leave-requests", label: "مرخصی", path: "/leave-requests" },
  { id: "settings", label: "تنظیمات", path: "/settings", adminOnly: true, superadminOnly: true },
  { id: "admin", label: "پنل ادمین", path: "/admin", adminOnly: true, roleOnly: true },
  { id: "website-messages", label: "پیام‌های سایت", path: "/website-messages", adminOnly: true },
  { id: "site-content", label: "محتوای سایت", path: "/site-content", adminOnly: true },
  { id: "blog-content", label: "مقالات بلاگ", path: "/blog-content", adminOnly: true },
  { id: "passwords", label: "رموز عبور", path: "/passwords", adminOnly: false },
  { id: "documents", label: "اسناد", path: "/documents", adminOnly: false },
  { id: "library", label: "کتابخانه", path: "/library", adminOnly: false },
  { id: "time-tracker", label: "تایم‌ترکر", path: "/time-tracker", adminOnly: false },
];

// ماژول‌هایی که برای کاربران جدید (نقش user) به‌صورت پیش‌فرض فعال نیستند.
export const INACTIVE_MODULES_BY_DEFAULT = ["passwords", "documents"];

// Keep in sync with backend/local-backend.mjs (MODULE_DEFINITIONS).
// - superadminOnly: only the superadmin role, never granted via module_access
// - roleOnly: bound to the admin role (superadmin also passes)
// - adminOnly: administrative module, not part of the default staff bundle
export const DEFAULT_MODULE_ACCESS = MODULES.map(({ id }) => id);

export function defaultModuleAccessForRole(role) {
  if (role === "superadmin") return MODULES.map(({ id }) => id);
  if (role === "admin") {
    return MODULES.filter((m) => !m.superadminOnly && !m.roleOnly).map((m) => m.id);
  }
  return MODULES.filter(
    (m) => !m.adminOnly && !m.superadminOnly && !m.roleOnly && !INACTIVE_MODULES_BY_DEFAULT.includes(m.id)
  ).map((m) => m.id);
}

// Modules the given actor is allowed to grant to another account. Superadmins
// may grant any grantable module; other actors are capped at their own access.
export function getGrantableModules(actor) {
  if (!actor) return [];
  return MODULES.filter((mod) => {
    if (mod.superadminOnly || mod.roleOnly) return false;
    if (actor.role === "superadmin") return true;
    return canAccessModule(actor, mod.id);
  });
}

// بخش‌های زیرساختی (ساب‌ماژول) هر ماژول. مدیر می‌تواند به یک کاربر دسترسی
// به کل ماژول بدهد یا فقط به بخش‌های خاصی از آن (مثلاً نه کل حسابداری، بله
// فقط «فاکتور فروش»).
export const MODULE_SECTIONS = {
  accounting: [
    { key: "invoices_sales", label: "فاکتورهای فروش" },
    { key: "invoices_purchase", label: "فاکتورهای خرید" },
    { key: "expenses", label: "هزینه‌ها" },
    { key: "income", label: "درآمدها" },
    { key: "reports", label: "گزارش‌های مالی" },
    { key: "settings", label: "تنظیمات حسابداری" },
  ],
  reports: [
    { key: "task_reports", label: "گزارش تسک‌ها" },
    { key: "financial_reports", label: "گزارش‌های مالی" },
  ],
};

export function defaultModuleSubAccess(role) {
  if (role === "superadmin" || role === "admin") return {};
  return {};
}

// Deny-by-default module check. Access must be explicitly present in
// `module_access` (or in `module_sub_access` for the allowed sections), except
// for the implicit dashboard, the superadmin role, and the role-only `admin`
// module. There is intentionally no fallthrough for non-admin modules.
export function canAccessModule(user, moduleId) {
  if (!user || !moduleId) return false;
  if (user.deleted_at || user.is_active === false) return false;
  const mod = MODULES.find((m) => m.id === moduleId);
  if (!mod) return false;
  if (moduleId === "dashboard") return true;
  if (user.role === "superadmin") return true;
  if (mod.superadminOnly) return false;
  if (mod.roleOnly || moduleId === "admin") return user.role === "admin";
  if (Array.isArray(user.module_access) && user.module_access.includes(moduleId)) return true;
  const subAccess = user.module_sub_access;
  if (subAccess && typeof subAccess === "object" && Array.isArray(subAccess[moduleId])) {
    const sections = (MODULE_SECTIONS[moduleId] || []).map((sec) => sec.key);
    if (subAccess[moduleId].some((key) => sections.includes(key))) return true;
  }
  return false;
}

export function canAccessModuleSection(user, moduleId, sectionKey) {
  if (!user || !moduleId || !sectionKey) return false;
  if (!canAccessModule(user, moduleId)) return false;
  if (user.role === "superadmin") return true;
  // دسترسی کامل به ماژول شامل تمامی بخش‌های آن است
  if (Array.isArray(user.module_access) && user.module_access.includes(moduleId)) return true;
  const subAccess = user.module_sub_access;
  if (subAccess && typeof subAccess === "object" && Array.isArray(subAccess[moduleId])) {
    return subAccess[moduleId].includes(sectionKey);
  }
  return false;
}

export function moduleSections(moduleId) {
  return MODULE_SECTIONS[moduleId] || [];
}

export function hasModuleSections(moduleId) {
  return Boolean(MODULE_SECTIONS[moduleId] && MODULE_SECTIONS[moduleId].length);
}
