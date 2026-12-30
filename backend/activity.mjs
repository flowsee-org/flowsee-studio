import { FIELD_LABELS_FA, VALUE_LABELS_FA, entityLabelFa } from "./config.mjs";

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

export function normalizeForDiff(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") {
    return value.trim() === "" ? null : value;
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

export function stableStringify(value) {
  return JSON.stringify(normalizeForDiff(value));
}

export function valuesEqualForDiff(field, beforeVal, afterVal) {
  if (SET_LIKE_DIFF_FIELDS.has(field)) {
    const toSortedSet = (v) =>
      Array.isArray(v)
        ? [...new Set(v.map((item) => String(item ?? "").trim()).filter(Boolean))].sort()
        : [];
    return JSON.stringify(toSortedSet(beforeVal)) === JSON.stringify(toSortedSet(afterVal));
  }
  return stableStringify(beforeVal) === stableStringify(afterVal);
}

export function truncateText(text, maxLen = 120) {
  const clean = String(text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "خالی";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

export function formatDiffValue(field, value, getProjects = () => []) {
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
    const projectMap = new Map(getProjects().map((p) => [String(p.id), p.name || String(p.id)]));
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

export function computeEntityDiff(entityName, beforeRec, patch, options = {}) {
  const {
    vaultEntity = false,
    rawPrevVaultValue,
    rawNextVaultValue,
    hasNextVaultValue = false,
    getProjects = () => [],
  } = options;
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
      from: formatDiffValue(field, beforeVal, getProjects),
      to: formatDiffValue(field, afterVal, getProjects),
    });
  }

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

  return changes.filter((entry) => {
    if ((entry.field === "project_id" || entry.field === "project_name") && changedFields.has("project_ids")) {
      return false;
    }
    if (entry.field === "assignee" && changedFields.has("assignees")) {
      return false;
    }
    return true;
  });
}

export function formatUpdateActivityDetails(actor, entityName, title, changes) {
  const label = entityLabelFa(entityName);
  if (changes.length === 1 && changes[0].field === "status") {
    return `${actor} وضعیت ${label} «${title}» را از «${changes[0].from}» به «${changes[0].to}» تغییر داد`;
  }
  const fieldNames = changes.map((c) => c.label).join("، ");
  return `${actor} ${label} «${title}» را ویرایش کرد: ${fieldNames}`;
}
