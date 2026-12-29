import test from "node:test";
import assert from "node:assert/strict";
import {
  MODULES,
  canAccessModule,
  canAccessModuleSection,
  defaultModuleAccessForRole,
  getGrantableModules,
} from "./permissions.js";

const superadmin = { role: "superadmin", module_access: [] };
const admin = { role: "admin", module_access: defaultModuleAccessForRole("admin") };
const staff = { role: "user", module_access: defaultModuleAccessForRole("user") };

test("superadmin accesses every module", () => {
  for (const mod of MODULES) {
    assert.equal(canAccessModule(superadmin, mod.id), true, mod.id);
  }
});

test("staff default access excludes admin and superadmin modules and is deny-by-default", () => {
  const allowed = ["dashboard", "meetings", "tasks", "projects", "leave-requests", "library", "time-tracker"];
  for (const mod of MODULES) {
    assert.equal(canAccessModule(staff, mod.id), allowed.includes(mod.id), mod.id);
  }
  // Revoking a non-admin module from module_access actually denies it.
  const restricted = { role: "user", module_access: ["dashboard", "tasks"] };
  assert.equal(canAccessModule(restricted, "tasks"), true);
  assert.equal(canAccessModule(restricted, "projects"), false);
  assert.equal(canAccessModule(restricted, "meetings"), false);
  assert.equal(canAccessModule({ role: "user", module_access: [] }, "tasks"), false);
  assert.equal(canAccessModule({ role: "user" }, "tasks"), false);
});

test("superadmin-only modules are never granted to admin or staff", () => {
  for (const id of ["accounting", "reports", "employees", "settings"]) {
    assert.equal(canAccessModule(admin, id), false, `admin ${id}`);
    assert.equal(canAccessModule({ role: "user", module_access: [id] }, id), false, `staff ${id}`);
    assert.equal(canAccessModule({ role: "user", module_sub_access: { [id]: ["expenses"] } }, id), false, `staff sub ${id}`);
  }
});

test("admin default access covers admin-only content modules plus shared staff modules", () => {
  for (const id of ["dashboard", "tasks", "projects", "meetings", "leave-requests", "passwords", "documents", "website-messages", "site-content", "blog-content", "admin"]) {
    assert.equal(canAccessModule(admin, id), true, id);
  }
  assert.equal(canAccessModule(admin, "admin"), true);
  assert.equal(canAccessModule(staff, "admin"), false);
  const limitedAdmin = { role: "admin", module_access: ["dashboard", "tasks"] };
  assert.equal(canAccessModule(limitedAdmin, "tasks"), true);
  assert.equal(canAccessModule(limitedAdmin, "blog-content"), false);
  assert.equal(canAccessModule(limitedAdmin, "admin"), true);
});

test("explicit module_access grants grantable modules to staff", () => {
  const editor = { role: "user", module_access: ["dashboard", "tasks", "blog-content", "passwords"] };
  assert.equal(canAccessModule(editor, "blog-content"), true);
  assert.equal(canAccessModule(editor, "passwords"), true);
  assert.equal(canAccessModule(editor, "documents"), false);
});

test("inactive or deleted users have no access", () => {
  assert.equal(canAccessModule({ role: "superadmin", is_active: false }, "tasks"), false);
  assert.equal(canAccessModule({ role: "superadmin", deleted_at: "2026-01-01" }, "tasks"), false);
  assert.equal(canAccessModule(null, "dashboard"), false);
});

test("section access requires full module access or matching sub-access", () => {
  assert.equal(canAccessModuleSection(superadmin, "accounting", "expenses"), true);
  assert.equal(canAccessModuleSection(admin, "accounting", "expenses"), false);
  const full = { role: "user", module_access: ["tasks"] };
  assert.equal(canAccessModuleSection(full, "tasks", "anything"), true);
  const sub = { role: "user", module_access: [], module_sub_access: { accounting: ["expenses"] } };
  assert.equal(canAccessModuleSection(sub, "accounting", "expenses"), false);
});

test("grantable modules never include superadmin-only or role-only modules and cap admins", () => {
  const superGrantable = getGrantableModules(superadmin).map((m) => m.id);
  for (const id of ["accounting", "reports", "employees", "settings", "admin"]) {
    assert.equal(superGrantable.includes(id), false, id);
  }
  assert.equal(superGrantable.includes("blog-content"), true);
  assert.equal(superGrantable.includes("passwords"), true);
  const limitedAdmin = { role: "admin", module_access: ["dashboard", "tasks"] };
  const adminGrantable = getGrantableModules(limitedAdmin).map((m) => m.id);
  assert.deepEqual(adminGrantable.sort(), ["dashboard", "tasks"]);
  assert.deepEqual(getGrantableModules(staff).map((m) => m.id).sort(), ["dashboard", "leave-requests", "library", "meetings", "projects", "tasks", "time-tracker"]);
});
