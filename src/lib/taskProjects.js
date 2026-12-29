/**
 * Helpers for multi-project Task associations with backward compatibility
 * for legacy tasks that only store a single `project_id`.
 */

function toIdString(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

export function getTaskProjectIds(task) {
  if (!task || typeof task !== "object") return [];
  const rawList = Array.isArray(task.project_ids)
    ? task.project_ids
    : [];
  const normalized = [...new Set(rawList.map(toIdString).filter(Boolean))];
  if (normalized.length > 0) return normalized;

  const legacyId = toIdString(task.project_id ?? task.project?.id);
  return legacyId ? [legacyId] : [];
}

export function taskBelongsToProject(task, projectId) {
  const target = toIdString(projectId);
  if (!target) return false;
  return getTaskProjectIds(task).includes(target);
}

export function resolveProjectNames(projectIds, projects = [], fallbackName = "") {
  const ids = Array.isArray(projectIds)
    ? [...new Set(projectIds.map(toIdString).filter(Boolean))]
    : [];

  const projectMap = new Map();
  if (Array.isArray(projects)) {
    for (const p of projects) {
      const id = toIdString(p?.id);
      if (id && p?.name) projectMap.set(id, String(p.name).trim());
    }
  }

  const names = [];
  for (const id of ids) {
    const name = projectMap.get(id);
    if (name && !names.includes(name)) names.push(name);
  }

  if (names.length > 0) return names;

  if (typeof fallbackName === "string" && fallbackName.trim()) {
    return [...new Set(fallbackName.split(/[،,]/).map((s) => s.trim()).filter(Boolean))];
  }
  return [];
}

export function formatProjectNames(projectIds, projects = [], fallbackName = "") {
  return resolveProjectNames(projectIds, projects, fallbackName).join("، ");
}

export function buildTaskProjectFields(projectIds, projects = [], fallbackName = "") {
  const ids = Array.isArray(projectIds)
    ? [...new Set(projectIds.map(toIdString).filter(Boolean))]
    : [];
  const name = ids.length > 0 ? formatProjectNames(ids, projects, fallbackName) : "";
  return {
    project_ids: ids,
    project_id: ids[0] || "",
    project_name: name,
  };
}

export function projectIdSetsEqual(a, b) {
  const normA = [...new Set((Array.isArray(a) ? a : []).map(toIdString).filter(Boolean))].sort();
  const normB = [...new Set((Array.isArray(b) ? b : []).map(toIdString).filter(Boolean))].sort();
  if (normA.length !== normB.length) return false;
  return normA.every((val, idx) => val === normB[idx]);
}
