import { useEffect, useState } from "react";
import { studio } from "@/api/studioClient";
import { useAuth } from "@/lib/AuthContext";
import { Shield, UserPlus, Mail, Users, TrendingUp, TrendingDown, LogOut, RotateCcw, Key, Activity, ShieldCheck, UserX, Upload, Plus, Trash2, FileSpreadsheet } from "chatcn-icons/duotone";
import { roleLabel, roleColor } from "@/lib/roles";
import ConfirmDialog from "@/components/ConfirmDialog";
import { appId } from "@/api/studioClient";
import EmployeeForm from "@/components/EmployeeForm";
import EmployeeProfile from "@/components/EmployeeProfile";
import { defaultModuleAccessForRole } from "@/lib/permissions";
import { useDeleteUndo } from "@/hooks/useDeleteUndo.jsx";
import { buildUsersWorkbook, buildTasksWorkbook, buildExpensesAndIncomesWorkbook, downloadWorkbook } from "@/lib/excelExport";
import { toast } from "@/components/ui/use-toast";

const faNum = (n) => Number(n || 0).toLocaleString("fa-IR");

export default function Admin() {
  const { user, isSuperadmin } = useAuth();
  const [users, setUsers] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [incomes, setIncomes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("user");
  const [inviting, setInviting] = useState(false);
  const [inviteMsg, setInviteMsg] = useState("");
  const [showSessions, setShowSessions] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState("");
  const [showUserForm, setShowUserForm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [profileFor, setProfileFor] = useState(null);

  // ConfirmDialog states
  const [deactivateTarget, setDeactivateTarget] = useState(null);
  const [forceLogoutTarget, setForceLogoutTarget] = useState(null);
  const [resetPasswordTarget, setResetPasswordTarget] = useState(null);
  const [roleChangeTarget, setRoleChangeTarget] = useState(null);

  useEffect(() => { load(); }, []);

  const load = async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    // Expense/Income are superadmin-only (accounting module). Non-superadmin
    // admins must not request them, otherwise the whole page would fail.
    const [uResult, eResult, iResult] = await Promise.allSettled([
      studio.entities.User.list(),
      isSuperadmin ? studio.entities.Expense.list() : Promise.resolve([]),
      isSuperadmin ? studio.entities.Income.list() : Promise.resolve([]),
    ]);
    if (uResult.status === "fulfilled") setUsers(uResult.value);
    setExpenses(eResult.status === "fulfilled" ? eResult.value : []);
    setIncomes(iResult.status === "fulfilled" ? iResult.value : []);
    if (!silent) setLoading(false);
  };

  const { deleteWithUndo } = useDeleteUndo(
    "User",
    (id) => studio.entities.User.delete(id),
    load
  );

  const handleDeleteUser = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    await deleteWithUndo({ id: target.id, name: target.full_name || target.email });
  };

  const handleInvite = async () => {
    if (!inviteEmail) return;
    const roleToAssign = isSuperadmin ? inviteRole : "user";
    setInviting(true);
    setInviteMsg("");
    try {
      await studio.users.inviteUser(inviteEmail, roleToAssign);
      setInviteMsg("دعوت‌نامه با موفقیت ارسال شد");
      setInviteEmail("");
      load();
    } catch (err) {
      setInviteMsg(err.message || "ارسال دعوت‌نامه ناموفق بود");
    }
    setInviting(false);
  };

  const handleRoleChange = async (userId, newRole) => {
    try {
      const updateData = { role: newRole, module_access: defaultModuleAccessForRole(newRole), module_sub_access: {} };
      await studio.entities.User.update(userId, updateData);
      toast({ title: "نقش کاربر تغییر کرد", description: `دسترسی‌ها به پیش‌فرض نقش «${roleLabel(newRole)}» بازنشانی شد.` });
      load();
    } catch (err) {
      console.error(err);
      toast({ title: "تغییر نقش ناموفق بود", description: err.message || "دوباره تلاش کنید.", variant: "destructive" });
    } finally {
      setRoleChangeTarget(null);
    }
  };

  const handleDeactivate = async (targetUser) => {
    try {
      // Call the deactivate endpoint
      const res = await fetch(`/api/apps/${appId}/entities/User/${targetUser.id}/deactivate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${localStorage.getItem("studio_access_token")}`,
        },
      });
      if (res.ok) {
        toast({ title: "کاربر غیرفعال شد", description: `دسترسی ورود ${targetUser.full_name || targetUser.email} مسدود شد.` });
        load();
      } else {
        const data = await res.json().catch(() => ({}));
        toast({ title: "خطا در غیرفعال کردن", description: data.message || "عملیات انجام نشد.", variant: "destructive" });
      }
    } catch (err) {
      console.error(err);
      toast({ title: "خطا در ارتباط با سرور", description: err.message || "دوباره تلاش کنید.", variant: "destructive" });
    }
    setDeactivateTarget(null);
  };

  const handleForceLogout = async (targetUser) => {
    try {
      await studio.entities.User.update(targetUser.id, { force_logout: true });
      load();
    } catch (err) {
      console.error(err);
    }
    setForceLogoutTarget(null);
  };

  const handleResetPassword = async (targetUser) => {
    try {
      await studio.auth.resetPasswordRequest(targetUser.email);
      toast({ title: "لینک بازیابی ارسال شد", description: `لینک بازیابی رمز برای ${targetUser.email} ارسال شد.` });
    } catch (err) {
      console.error(err);
      toast({ title: "خطا در ارسال لینک بازیابی", description: err.message || "دوباره تلاش کنید.", variant: "destructive" });
    }
    setResetPasswordTarget(null);
  };

  const handleRestoreUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoring(true);
    setRestoreMsg("");
    try {
      const token = localStorage.getItem("studio_access_token");
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`/api/apps/${appId}/restore`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (res.ok) {
        setRestoreMsg("✅ بکاپ با موفقیت بازیابی شد. صفحه رفرش می‌شود...");
        setTimeout(() => window.location.reload(), 1500);
      } else {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || "بازیابی ناموفق");
      }
    } catch (err) {
      setRestoreMsg(err.message);
    }
    setRestoring(false);
  };

  const exportJsonBackup = async () => {
    try {
      setRestoreMsg("در حال آماده‌سازی فایل بکاپ...");
      const token = localStorage.getItem("studio_access_token");
      const response = await fetch(`/api/apps/${appId}/backup`, {
        headers: { Authorization: ["Bearer ", token].join("") },
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || "دریافت بکاپ ناموفق بود");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const aElem = document.createElement("a");
      aElem.href = url;
      aElem.download = `flowsee-backup-${new Date().toISOString().slice(0, 10)}.json`;
      aElem.style.display = "none";
      document.body.appendChild(aElem);
      aElem.click();
      aElem.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setRestoreMsg("✅ فایل بکاپ با موفقیت دانلود شد.");
    } catch (err) {
      setRestoreMsg("❌ خطا در ساخت بکاپ: " + err.message);
    }
  };

  const exportUsersExcel = async () => {
    try {
      setRestoreMsg("در حال دریافت اطلاعات و آماده‌سازی فایل اکسل کاربران...");
      const userList = await studio.entities.User.list().catch(() => users);
      const wb = buildUsersWorkbook(userList);
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadWorkbook(wb, `flowsee-users-${dateStr}.xlsx`);
      setRestoreMsg("✅ فایل اکسل کاربران با موفقیت دانلود شد.");
    } catch (err) {
      setRestoreMsg("❌ خطا در خروجی اکسل کاربران: " + err.message);
    }
  };

  const exportTasksExcel = async () => {
    try {
      setRestoreMsg("در حال دریافت اطلاعات و آماده‌سازی فایل اکسل تسک‌ها...");
      const [taskList, projectList] = await Promise.all([
        studio.entities.Task.list("-created_date").catch(() => []),
        studio.entities.Project.list().catch(() => []),
      ]);
      const wb = buildTasksWorkbook(taskList, projectList);
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadWorkbook(wb, `flowsee-tasks-${dateStr}.xlsx`);
      setRestoreMsg("✅ فایل اکسل تسک‌ها با موفقیت دانلود شد.");
    } catch (err) {
      setRestoreMsg("❌ خطا در خروجی اکسل تسک‌ها: " + err.message);
    }
  };

  const exportExpensesExcel = async () => {
    try {
      setRestoreMsg("در حال دریافت اطلاعات و آماده‌سازی فایل اکسل هزینه و درآمد...");
      const [expList, incList, projectList] = await Promise.all([
        studio.entities.Expense.list("-date").catch(() => expenses),
        studio.entities.Income.list("-date").catch(() => incomes),
        studio.entities.Project.list().catch(() => []),
      ]);
      const wb = buildExpensesAndIncomesWorkbook(expList, incList, projectList);
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadWorkbook(wb, `flowsee-expenses-incomes-${dateStr}.xlsx`);
      setRestoreMsg("✅ فایل اکسل هزینه و درآمد با موفقیت دانلود شد.");
    } catch (err) {
      setRestoreMsg("❌ خطا در خروجی اکسل هزینه و درآمد: " + err.message);
    }
  };

  const totalExpense = expenses.reduce((s, e) => s + (e.amount || 0), 0);
  const totalIncome = incomes.reduce((s, i) => s + (i.amount || 0), 0);

  if (loading)
    return (
      <div className="flex justify-center p-20">
        <div className="w-8 h-8 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
      </div>
    );

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Shield className="w-6 h-6 text-primary" /> پنل ادمین
          </h1>
          <p className="text-muted-foreground mt-1">مدیریت حساب، کاربران و تنظیمات</p>
        </div>
        <button onClick={() => setShowUserForm(true)} className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium whitespace-nowrap text-primary-foreground hover:bg-primary/90">
          <Plus className="h-4 w-4 shrink-0" /> ساخت کاربر
        </button>
      </div>

      {/* Profile */}
      <div className="bg-card rounded-2xl border border-border p-6">
        <h2 className="font-bold text-lg mb-4">حساب من</h2>
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 shrink-0 rounded-2xl bg-primary/10 flex items-center justify-center text-primary font-bold text-2xl">
            {(user?.full_name || user?.email || "؟").charAt(0)}
          </div>
          <div className="min-w-0">
            <p className="font-bold text-lg truncate">{user?.full_name || "مدیر"}</p>
            <p className="text-sm text-muted-foreground break-all">{user?.email}</p>
            <span className="inline-block text-xs bg-primary/10 text-primary px-3 py-1 rounded-full mt-2">
              {isSuperadmin ? "مدیرعامل (CEO)" : "مدیر کل"}
            </span>
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className={`grid grid-cols-1 ${isSuperadmin ? "md:grid-cols-3" : ""} gap-4`}>
        <div className="bg-card rounded-2xl border border-border p-5">
          <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center mb-3">
            <Users className="w-5 h-5 text-blue-600" />
          </div>
          <p className="text-sm text-muted-foreground">کل کاربران</p>
          <p className="text-2xl font-bold mt-1">{faNum(users.length)}</p>
        </div>
        {isSuperadmin && (
          <div className="bg-card rounded-2xl border border-border p-5">
            <div className="w-10 h-10 rounded-xl bg-green-100 flex items-center justify-center mb-3">
              <TrendingUp className="w-5 h-5 text-green-600" />
            </div>
            <p className="text-sm text-muted-foreground">کل درآمد</p>
            <p className="text-2xl font-bold mt-1">{faNum(totalIncome)}</p>
          </div>
        )}
        {isSuperadmin && (
          <div className="bg-card rounded-2xl border border-border p-5">
            <div className="w-10 h-10 rounded-xl bg-red-100 flex items-center justify-center mb-3">
              <TrendingDown className="w-5 h-5 text-red-600" />
            </div>
            <p className="text-sm text-muted-foreground">کل هزینه</p>
            <p className="text-2xl font-bold mt-1">{faNum(totalExpense)}</p>
          </div>
        )}
      </div>

      {/* Invite user */}
      <div className="bg-card rounded-2xl border border-border p-6">
        <h2 className="font-bold text-lg mb-4 flex items-center gap-2">
          <UserPlus className="w-5 h-5 text-primary" /> دعوت پرسنل جدید
        </h2>
        <p className="text-sm text-muted-foreground mb-4">برای اضافه کردن پرسنل، ایمیل او را وارد کنید. دعوت‌نامه برایش ارسال می‌شود.</p>
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Mail className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="email@example.com"
              className="w-full border border-input rounded-xl px-4 py-2.5 ps-10 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <select
            value={inviteRole}
            onChange={(e) => setInviteRole(e.target.value)}
            className="border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="user">پرسنل</option>
            {isSuperadmin && <option value="admin">مدیر</option>}
            {isSuperadmin && <option value="superadmin">مدیرعامل</option>}
          </select>
          <button
            onClick={handleInvite}
            disabled={inviting || !inviteEmail}
            className="bg-primary text-primary-foreground px-6 py-2.5 rounded-xl font-medium hover:bg-primary/90 transition-colors disabled:bg-muted disabled:text-muted-foreground whitespace-nowrap shrink-0"
          >
            {inviting ? "در حال ارسال..." : "ارسال دعوت‌نامه"}
          </button>
        </div>
        {inviteMsg && (
          <p className={`text-sm mt-3 ${inviteMsg.includes("موفق") ? "text-green-600" : "text-red-500"}`}>{inviteMsg}</p>
        )}
      </div>

      {/* Active Sessions */}
      <div className="bg-card rounded-2xl border border-border p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="font-bold text-lg flex items-center gap-2">
            <Activity className="w-5 h-5 text-primary shrink-0" /> جلسات فعال
          </h2>
          <button
            onClick={() => setShowSessions(!showSessions)}
            className="text-sm text-primary hover:underline flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            {showSessions ? "مخفی کردن" : "نمایش"} جلسات
          </button>
        </div>
        {showSessions && (
          <div className="space-y-3 md:space-y-2">
            <div className="hidden md:grid md:grid-cols-4 gap-4 text-sm font-medium text-muted-foreground border-b border-border pb-2">
              <span>کاربر</span>
              <span>ورود</span>
              <span>آی‌پی / دستگاه</span>
              <span>عملیات</span>
            </div>
            {users.filter(u => u.id !== user?.id).map((u) => (
              <div
                key={u.id}
                className="flex flex-col md:grid md:grid-cols-4 gap-2 md:gap-4 text-sm md:items-center rounded-xl border border-border/70 p-3 md:rounded-none md:border-0 md:border-b md:border-border/50 md:p-0 md:py-2 md:last:border-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 md:w-7 md:h-7 shrink-0 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                    {(u.full_name || u.email || "؟").charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <p className="font-medium truncate">{u.full_name || "بدون نام"}</p>
                    <p className="text-xs text-muted-foreground break-all">{u.email}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 md:block">
                  <span className="text-xs font-medium text-muted-foreground md:hidden">ورود:</span>
                  <span className="text-muted-foreground text-xs md:text-sm">
                    {u.last_login ? new Date(u.last_login).toLocaleString("fa-IR") : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 md:block">
                  <span className="text-xs font-medium text-muted-foreground md:hidden shrink-0">دستگاه:</span>
                  <span className="text-muted-foreground text-xs md:text-sm break-words text-end md:text-start">
                    {u.device_info || "—"}
                  </span>
                </div>
                <div className="flex pt-1 border-t border-border/50 md:border-0 md:pt-0 gap-2">
                  <button
                    onClick={() => setForceLogoutTarget(u)}
                    className="text-xs text-destructive hover:underline flex items-center gap-1 whitespace-nowrap"
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" /> خروج اجباری
                  </button>
                </div>
              </div>
            ))}
            {users.filter(u => u.id !== user?.id).length === 0 && (
              <p className="text-center text-muted-foreground py-4">سایر کاربران جلسه فعالی ندارند</p>
            )}
          </div>
        )}
      </div>

      {/* User list */}
      <div className="bg-card rounded-2xl border border-border overflow-hidden">
        <div className="p-4 sm:p-6 pb-4">
          <div>
            <h2 className="font-bold text-lg">کاربران</h2>
            <p className="mt-1 text-xs text-muted-foreground">ساخت حساب، تغییر نقش و مدیریت دسترسی ورود کاربران</p>
          </div>
        </div>
        <div className="divide-y divide-border">
          {users.map((u) => {
            const isSelf = u.id === user?.id;
            const isSuper = u.role === "superadmin";
            const isAdminTarget = u.role === "admin";
            // Admins manage regular accounts only; another admin or a
            // superadmin can only be managed by a superadmin.
            const canManageTarget = !isSelf && !isSuper && (!isAdminTarget || isSuperadmin);
            const canDeactivate = canManageTarget && (u.is_active !== false);
            const canDelete = canManageTarget;
            const isDeactivated = u.is_active === false;

            return (
              <div
                key={u.id}
                className={`flex flex-col lg:flex-row gap-3 items-start lg:items-center justify-between p-4 transition-colors ${
                  isDeactivated ? "bg-muted text-muted-foreground" : "hover:bg-accent/30"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0 w-full lg:w-auto">
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold shrink-0 ${
                    isDeactivated ? "bg-background text-muted-foreground border border-border" : "bg-primary/10 text-primary"
                  }`}>
                    {(u.full_name || u.email || "؟").charAt(0)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-sm truncate">{u.full_name || "بدون نام"}</p>
                    <p className="text-xs text-muted-foreground truncate">{u.email}</p>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      <span className={`inline-block text-xs px-2 py-0.5 rounded-full ${roleColor(u.role)}`}>
                        {isSuper && <ShieldCheck className="w-3 h-3 inline -mt-0.5 me-1" />}
                        {roleLabel(u.role)}
                      </span>
                      {isDeactivated && (
                        <span className="inline-block text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300">
                          غیرفعال
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-2 w-full lg:w-auto">
                  {/* Role dropdown - only superadmin may change roles */}
                  {isSuperadmin && canManageTarget && (
                    <select
                      value={u.role}
                      aria-label={`نقش ${u.full_name || u.email}`}
                      onChange={(e) => {
                        const nextRole = e.target.value;
                        if (nextRole !== u.role) {
                          setRoleChangeTarget({ user: u, newRole: nextRole });
                        }
                      }}
                      className="w-full sm:w-auto border border-input rounded-xl px-3 py-2 text-xs bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 shrink-0"
                    >
                      <option value="user">پرسنل</option>
                      <option value="admin">مدیر</option>
                      <option value="superadmin">مدیرعامل</option>
                    </select>
                  )}
                  {isSuper && isSelf && (
                    <span className="self-start sm:self-auto text-xs text-primary font-medium bg-primary/10 px-2.5 py-1 rounded-full whitespace-nowrap">
                      محافظت شده
                    </span>
                  )}

                  <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
                    {/* Permissions button (only for other managed accounts; self opens profile view) */}
                    {(isSelf || canManageTarget) && (
                      <button
                        type="button"
                        onClick={() => setProfileFor({
                          ...u,
                          name: u.full_name || u.email,
                          module_access: u.module_access,
                        })}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/5"
                        title={isSelf ? "مشاهده و ویرایش پروفایل من" : "مدیریت دسترسی‌ها و پروفایل"}
                      >
                        <Shield className="w-3.5 h-3.5 shrink-0" /> {isSelf ? "پروفایل" : "دسترسی‌ها"}
                      </button>
                    )}

                    {/* Reset password button - for managed accounts */}
                    {canManageTarget && (
                      <button
                        type="button"
                        onClick={() => setResetPasswordTarget(u)}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
                      >
                        <Key className="w-3.5 h-3.5 shrink-0" /> بازنشانی رمز
                      </button>
                    )}

                    {/* Force logout button - for managed accounts */}
                    {canManageTarget && (
                      <button
                        type="button"
                        onClick={() => setForceLogoutTarget(u)}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 whitespace-nowrap rounded-lg border border-orange-200 dark:border-orange-900 bg-card px-2.5 py-1.5 text-xs font-medium text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-950/30"
                      >
                        <LogOut className="w-3.5 h-3.5 shrink-0" /> خروج
                      </button>
                    )}

                    {/* Deactivate button */}
                    {canDeactivate && (
                      <button
                        type="button"
                        onClick={() => setDeactivateTarget(u)}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 whitespace-nowrap rounded-lg border border-red-200 dark:border-red-900 bg-card px-2.5 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <UserX className="w-3.5 h-3.5 shrink-0" /> غیرفعال
                      </button>
                    )}

                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(u)}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 whitespace-nowrap rounded-lg border border-red-200 dark:border-red-900 bg-card px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10"
                        title="حذف کاربر"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" /> حذف
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {users.length === 0 && <p className="text-center text-muted-foreground py-8">کاربری یافت نشد</p>}
        </div>
      </div>

      {/* ConfirmDialogs hoisted outside user list */}
      {roleChangeTarget?.user && (
        <ConfirmDialog
          title="تغییر نقش کاربر"
          description={`نقش ${roleChangeTarget.user.full_name || roleChangeTarget.user.email} به «${roleLabel(roleChangeTarget.newRole)}» تغییر می‌کند و دسترسی ماژول‌های او به پیش‌فرض نقش جدید بازنشانی می‌شود. آیا مطمئن هستید؟`}
          onConfirm={() => handleRoleChange(roleChangeTarget.user.id, roleChangeTarget.newRole)}
          onCancel={() => setRoleChangeTarget(null)}
          confirmText="تایید تغییر نقش"
          variant="default"
        />
      )}
      {deactivateTarget && (
        <ConfirmDialog
          title="غیرفعال کردن کاربر"
          description={`${deactivateTarget.full_name || deactivateTarget.email} دیگر نمی‌تواند وارد شود. آیا مطمئن هستید؟`}
          onConfirm={() => handleDeactivate(deactivateTarget)}
          onCancel={() => setDeactivateTarget(null)}
          confirmText="بله، غیرفعال شود"
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="حذف کاربر"
          description={`حساب ${deleteTarget.full_name || deleteTarget.email} حذف و امکان ورودش مسدود می‌شود. اطلاعات به‌صورت موقت نگه داشته می‌شود و تا ۵ ثانیه امکان بازگردانی دارید.`}
          onConfirm={handleDeleteUser}
          onCancel={() => setDeleteTarget(null)}
          confirmText="حذف کاربر"
        />
      )}
      {forceLogoutTarget && (
        <ConfirmDialog
          title="خروج اجباری"
          description={`${forceLogoutTarget.full_name || forceLogoutTarget.email} بلافاصله خارج می‌شود و باید دوباره وارد شود.`}
          onConfirm={() => handleForceLogout(forceLogoutTarget)}
          onCancel={() => setForceLogoutTarget(null)}
          confirmText="بله، خارج شود"
          variant="destructive"
        />
      )}
      {resetPasswordTarget && (
        <ConfirmDialog
          title="بازنشانی رمز عبور"
          description={`لینک بازیابی رمز برای ${resetPasswordTarget.email} ارسال می‌شود.`}
          onConfirm={() => handleResetPassword(resetPasswordTarget)}
          onCancel={() => setResetPasswordTarget(null)}
          confirmText="ارسال لینک"
          variant="default"
        />
      )}

      {showUserForm && (
        <EmployeeForm
          isSuperadmin={isSuperadmin}
          onClose={() => setShowUserForm(false)}
          onSaved={() => load({ silent: true })}
        />
      )}

      {/* Backup/Restore */}
      <div className="bg-card rounded-2xl border border-border p-4 sm:p-6">
        <h2 className="font-bold text-lg mb-4 flex items-center gap-2">
          <RotateCcw className="w-5 h-5 text-primary shrink-0" /> پشتیبان‌گیری و بازیابی
        </h2>
        <p className="text-sm text-muted-foreground mb-4">دانلود خروجی اکسل کاربران و تسک‌ها؛ بکاپ کامل JSON و بازیابی فقط برای مدیرعامل</p>
        <div className="flex gap-3 flex-wrap">
          {isSuperadmin && (
            <button
              type="button"
              onClick={exportJsonBackup}
              className="bg-primary text-primary-foreground px-4 sm:px-5 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap hover:bg-primary/90 transition-colors flex items-center gap-2 cursor-pointer shadow-sm"
            >
              <RotateCcw className="w-4 h-4 shrink-0" /> دانلود بکاپ JSON
            </button>
          )}
          <button
            type="button"
            onClick={exportUsersExcel}
            className="bg-emerald-600 text-white px-4 sm:px-5 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap hover:bg-emerald-700 transition-colors flex items-center gap-2 cursor-pointer shadow-sm"
          >
            <FileSpreadsheet className="w-4 h-4 shrink-0" /> اکسپورت کاربران (Excel)
          </button>
          <button
            type="button"
            onClick={exportTasksExcel}
            className="bg-blue-600 text-white px-4 sm:px-5 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap hover:bg-blue-700 transition-colors flex items-center gap-2 cursor-pointer shadow-sm"
          >
            <FileSpreadsheet className="w-4 h-4 shrink-0" /> اکسپورت تسک‌ها (Excel)
          </button>
          {isSuperadmin && (
            <button
              type="button"
              onClick={exportExpensesExcel}
              className="bg-amber-600 text-white px-4 sm:px-5 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap hover:bg-amber-700 transition-colors flex items-center gap-2 cursor-pointer shadow-sm"
            >
              <FileSpreadsheet className="w-4 h-4 shrink-0" /> اکسپورت هزینه و درآمد (Excel)
            </button>
          )}
        </div>
      </div>

      {/* Restore */}
      {isSuperadmin && (
        <div className="bg-card rounded-2xl border border-border p-6">
          <h2 className="font-bold text-lg mb-4 flex items-center gap-2">
            <Upload className="w-5 h-5 text-primary" /> بازیابی از بکاپ
          </h2>
          <p className="text-sm text-muted-foreground mb-4">فایل JSON بکاپ را انتخاب کنید. این عملیات داده‌های موجود را جایگزین می‌کند (فقط مدیرعامل).</p>
          <label className="block border border-dashed border-input rounded-xl px-4 py-6 text-center text-sm text-muted-foreground cursor-pointer hover:bg-accent/30 flex items-center justify-center gap-2">
            <Upload className="w-4 h-4" /> انتخاب فایل بکاپ
            <input type="file" accept=".json,application/json" className="hidden" onChange={handleRestoreUpload} disabled={restoring} />
          </label>
          {restoreMsg && (
            <p className={`text-sm mt-3 ${restoreMsg.startsWith("✅") ? "text-green-600" : "text-red-500"}`}>{restoreMsg}</p>
          )}
        </div>
      )}

      {profileFor && (
        <EmployeeProfile
          employee={profileFor}
          canEdit={true}
          onClose={() => setProfileFor(null)}
          onSaved={() => { setProfileFor(null); load(); }}
        />
      )}
    </div>
  );
}
