import test from "node:test";
import assert from "node:assert/strict";
import {
  getTaskProjectIds,
  taskBelongsToProject,
  resolveProjectNames,
  formatProjectNames,
  buildTaskProjectFields,
  projectIdSetsEqual,
} from "./taskProjects.js";

test("getTaskProjectIds falls back to legacy project_id when project_ids is empty or missing", () => {
  assert.deepEqual(getTaskProjectIds({ project_id: "p1" }), ["p1"]);
  assert.deepEqual(getTaskProjectIds({ project_id: 42, project_ids: [] }), ["42"]);
  assert.deepEqual(getTaskProjectIds({ project: { id: "p-nested" } }), ["p-nested"]);
  assert.deepEqual(getTaskProjectIds({}), []);
  assert.deepEqual(getTaskProjectIds(null), []);
});

test("getTaskProjectIds normalizes and deduplicates project_ids as strings", () => {
  assert.deepEqual(
    getTaskProjectIds({ project_id: "legacy", project_ids: ["p1", 2, "p1", "", null, "  p3  "] }),
    ["p1", "2", "p3"]
  );
});

test("taskBelongsToProject matches primary, secondary, and numeric-string IDs", () => {
  const multi = { project_id: "1", project_ids: [1, "2"] };
  assert.equal(taskBelongsToProject(multi, "1"), true);
  assert.equal(taskBelongsToProject(multi, 2), true);
  assert.equal(taskBelongsToProject(multi, "3"), false);
  assert.equal(taskBelongsToProject(multi, ""), false);

  const legacy = { project_id: 7 };
  assert.equal(taskBelongsToProject(legacy, "7"), true);
  assert.equal(taskBelongsToProject(legacy, "8"), false);
});

test("resolveProjectNames and formatProjectNames join all linked names and fall back safely", () => {
  const projects = [
    { id: 1, name: "وب‌سایت" },
    { id: "2", name: "اپ موبایل" },
    { id: "3", name: "سئو" },
  ];
  assert.deepEqual(resolveProjectNames(["1", "2"], projects), ["وب‌سایت", "اپ موبایل"]);
  assert.equal(formatProjectNames(["1", "2"], projects), "وب‌سایت، اپ موبایل");
  assert.equal(formatProjectNames(["999"], projects, "نام قدیمی، نام دوم"), "نام قدیمی، نام دوم");
  assert.equal(formatProjectNames([], projects, ""), "");
});

test("buildTaskProjectFields preserves all selected project names and first project_id", () => {
  const projects = [
    { id: "p1", name: "آلفا" },
    { id: "p2", name: "بتا" },
  ];
  assert.deepEqual(buildTaskProjectFields(["p2", "p1", "p2"], projects), {
    project_ids: ["p2", "p1"],
    project_id: "p2",
    project_name: "بتا، آلفا",
  });
  assert.deepEqual(buildTaskProjectFields([], projects, "آلفا"), {
    project_ids: [],
    project_id: "",
    project_name: "",
  });
  // Fallback preserved when selected project ID isn't present in the loaded list
  assert.deepEqual(buildTaskProjectFields(["p9"], projects, "آلفا، بتا"), {
    project_ids: ["p9"],
    project_id: "p9",
    project_name: "آلفا، بتا",
  });
});

test("projectIdSetsEqual compares order-independently", () => {
  assert.equal(projectIdSetsEqual(["p1", "p2"], ["p2", "p1"]), true);
  assert.equal(projectIdSetsEqual([1, "2"], ["2", "1"]), true);
  assert.equal(projectIdSetsEqual(["p1"], ["p1", "p2"]), false);
  assert.equal(projectIdSetsEqual([], undefined), true);
});
