import { useEffect, useMemo, useState, useCallback } from "react";
import { studio } from "@/api/studioClient";
import { useAuth } from "@/lib/AuthContext";
import { Plus, Trash2, Key, FileText, X, Eye, EyeOff, Tag, Pencil, ClipboardCopy, History, RefreshCw } from "chatcn-icons/duotone";
import ConfirmDialog from "@/components/ConfirmDialog";
import { toast } from "@/components/ui/use-toast";
import { formatPersianNumber as faNum } from "@/lib/number-format";

const typeLabels = { password: "رمز عبور", document: "اسناد" };
const typeColors = {
  password: "bg-purple-100 text-purple-700",
  document: "bg-blue-100 text-blue-700",
};
const categoryLabels = { financial: "مالی", personal: "شخصی", business: "تجاری", technical: "فنی", other: "سایر" };
const vaultActionLabels = {
  list: { label: "مشاهده لیست", className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  read: { label: "دریافت مقدار", className: "bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300" },
  reveal: { label: "نمایش مقدار", className: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300" },
  hide: { label: "پنهان کردن", className: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400" },
  copy: { label: "کپی", className: "bg-purple-100 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300" },
  create: { label: "ایجاد", className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" },
  update: { label: "ویرایش", className: "bg-cyan-100 text-cyan-700 dark:bg-cyan-950/50 dark:text-cyan-300" },
  delete: { label: "حذف", className: "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300" },
  restore: { label: "بازگردانی", className: "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300" },
  export: { label: "خروجی CSV", className: "bg-orange-100 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300" },
  view: { label: "مشاهده", className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
};

const blankItem = (type) => ({
  title: "",
  type,
  category: "personal",
  username: "",
  value: "",
  url: "",
  notes: "",
  tags: [],
  is_favorite: false,
});

export default function PasswordsDocuments({ type = "password" } = {}) {
  const { user, isAdmin } = useAuth();
  const isPassword = type === "password";
  const entityName = isPassword ? "Password" : "Document";
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [form, setForm] = useState(blankItem(type));
  const [searchQuery, setSearchQuery] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [revealedValues, setRevealedValues] = useState({});
  const [revealingId, setRevealingId] = useState(null);

  // VaultAccessLog viewer state (admin/superadmin only)
  const [showAuditModal, setShowAuditModal] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");
  const [auditFilter, setAuditFilter] = useState("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await studio.entities[entityName].list("-created_date");
      setItems(list.map((i) => ({ ...i, type })));
    } catch (err) {
      console.error(`Failed to load ${typeLabels[type]}:`, err);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [entityName, type]);

  useEffect(() => {
    setRevealedValues({});
    load();
  }, [load]);

  const loadAuditLogs = useCallback(async () => {
    if (!isAdmin) return;
    setAuditLoading(true);
    setAuditError("");
    try {
      const logs = await studio.entities.VaultAccessLog.list("-created_date", 200);
      setAuditLogs(Array.isArray(logs) ? logs : []);
    } catch (err) {
      setAuditError(err.message || "دریافت گزارش دسترسی ناموفق بود");
      setAuditLogs([]);
    } finally {
      setAuditLoading(false);
    }
  }, [isAdmin]);

  const openAuditModal = () => {
    setShowAuditModal(true);
    loadAuditLogs();
  };

  const filteredItems = useMemo(() => {
    return items.filter((i) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      return (
        i.title.toLowerCase().includes(q) ||
        (i.username || "").toLowerCase().includes(q) ||
        (i.notes || "").toLowerCase().includes(q) ||
        (i.url || "").toLowerCase().includes(q)
      );
    });
  }, [items, searchQuery]);

  const filteredAuditLogs = useMemo(() => {
    if (auditFilter === "all") return auditLogs;
    return auditLogs.filter((l) => l.entity_type === auditFilter);
  }, [auditLogs, auditFilter]);

  const handleSave = async () => {
    try {
      const payload = { ...form, type };
      delete payload.has_value;
      if (editItem?.id) {
        // Never overwrite an existing secret with an empty input when only editing metadata.
        if (payload.value === "") delete payload.value;
        await studio.entities[entityName].update(editItem.id, payload);
        setRevealedValues((prev) => {
          if (!(editItem.id in prev)) return prev;
          const next = { ...prev };
          delete next[editItem.id];
          return next;
        });
        toast({ title: "مورد بروزرسانی شد" });
      } else {
        await studio.entities[entityName].create({ ...payload, created_by_id: user?.id });
        toast({ title: "مورد ثبت شد" });
      }
      setShowForm(false);
      setEditItem(null);
      setForm(blankItem(type));
      load();
    } catch (err) {
      console.error(err);
      toast({ title: "خطا در ذخیره مورد", description: err.message, variant: "destructive" });
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await studio.entities[entityName].delete(deleteTarget.id);
      setRevealedValues((prev) => {
        if (!(deleteTarget.id in prev)) return prev;
        const next = { ...prev };
        delete next[deleteTarget.id];
        return next;
      });
      setDeleteTarget(null);
      load();
      toast({ title: "مورد حذف شد" });
    } catch (err) {
      toast({ title: "حذف انجام نشد", description: err.message, variant: "destructive" });
    } finally {
      setDeleteTarget(null);
    }
  };

  // The vault is team-shared; every read/reveal/copy is recorded in VaultAccessLog
  // so admins can audit who viewed which secret.
  const logVaultAccess = (item, action, field = "") => {
    if (!item?.id) return;
    studio.vault.logAccess({ entity_type: entityName, entity_id: item.id, action, field }).catch(() => {});
  };

  const fetchSecretValue = async (item) => {
    const full = await studio.entities[entityName].get(item.id);
    return full?.value ?? "";
  };

  const toggleValue = async (item) => {
    if (Object.hasOwn(revealedValues, item.id)) {
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      logVaultAccess(item, "hide", "value");
      return;
    }
    setRevealingId(item.id);
    try {
      const value = await fetchSecretValue(item);
      setRevealedValues((prev) => ({ ...prev, [item.id]: value }));
      logVaultAccess(item, "reveal", "value");
    } catch (err) {
      toast({ title: "خطا در نمایش مقدار", description: err.message || "دوباره تلاش کنید.", variant: "destructive" });
    } finally {
      setRevealingId(null);
    }
  };

  const copyValue = async (value, label, item, field = "") => {
    try {
      await navigator.clipboard.writeText(value);
      logVaultAccess(item, "copy", field);
      toast({ title: "کپی شد", description: `${label} در کلیپ‌بورد کپی شد.` });
    } catch {
      toast({ title: "کپی انجام نشد", description: "لطفاً مقدار را به‌صورت دستی کپی کنید.", variant: "destructive" });
    }
  };

  const copySecretForItem = async (item) => {
    try {
      const secret = Object.hasOwn(revealedValues, item.id)
        ? revealedValues[item.id]
        : await fetchSecretValue(item);
      await copyValue(secret, isPassword ? "رمز عبور" : "مقدار سند", item, "value");
    } catch (err) {
      toast({ title: "دریافت مقدار انجام نشد", description: err.message || "دوباره تلاش کنید.", variant: "destructive" });
    }
  };

  if (loading)
    return (
      <div className="flex justify-center p-20">
        <div className="w-8 h-8 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
      </div>
    );

  const pageTitle = typeLabels[type];
  const pageSubtitle = isPassword
    ? "مدیریت رمزهای عبور و اطلاعات حساس ورود"
    : "مدیریت اسناد و فایل‌های مهم";

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{pageTitle}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-none">
            <div className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"><Tag className="w-4 h-4" /></div>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`جستجوی ${pageTitle}...`}
              className="border border-input rounded-xl ps-9 pe-3 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30 w-full sm:w-[240px]"
            />
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={openAuditModal}
              className="rounded-xl border border-border bg-card text-foreground px-4 py-2.5 text-sm font-medium inline-flex items-center gap-2 hover:bg-accent transition-colors whitespace-nowrap"
            >
              <History className="w-4 h-4" /> گزارش دسترسی
            </button>
          )}
          <button
            type="button"
            onClick={() => { setEditItem(null); setForm(blankItem(type)); setShowForm(true); }}
            className="rounded-xl bg-primary text-primary-foreground px-4 py-2.5 text-sm font-medium inline-flex items-center gap-2 hover:opacity-90 transition-opacity whitespace-nowrap"
          >
            <Plus className="w-4 h-4" /> مورد جدید
          </button>
        </div>
      </div>

      <div className="rounded-2xl border bg-card p-4">
        <span className="text-xs text-muted-foreground">کل موارد</span>
        <p className="mt-1 text-2xl font-bold">{faNum(items.length)}</p>
      </div>

      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-start">
            <thead className="bg-accent/40 text-muted-foreground">
              <tr>
                <th className="p-3 font-medium">عنوان</th>
                {isPassword ? <th className="p-3 font-medium">نام کاربری</th> : null}
                <th className="p-3 font-medium">دسته‌بندی</th>
                <th className="p-3 font-medium">مقدار</th>
                <th className="p-3 font-medium">لینک</th>
                <th className="p-3 font-medium">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={isPassword ? 6 : 5} className="p-8 text-center text-muted-foreground">موردی یافت نشد.</td>
                </tr>
              )}
              {filteredItems.map((item) => {
                const revealed = Object.hasOwn(revealedValues, item.id);
                const hasValue = Boolean(item.has_value);
                const isRevealing = revealingId === item.id;
                return (
                  <tr key={item.id} className="hover:bg-accent/20">
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${typeColors[item.type] || typeColors.password}`}>
                          {item.type === "password" ? <Key className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                        </div>
                        <div className="min-w-0">
                          <div className="font-medium text-foreground truncate">{item.title}</div>
                          {item.notes && <div className="text-xs text-muted-foreground truncate">{item.notes}</div>}
                        </div>
                      </div>
                    </td>
                    {isPassword ? (
                      <td className="p-3">
                        <div className="flex items-center gap-1">
                          {item.username ? (
                            <span className="font-mono text-xs text-foreground break-all truncate max-w-[140px]">{item.username}</span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); copyValue(item.username || "", "نام کاربری", item, "username"); }}
                            disabled={!item.username}
                            className="p-1 text-muted-foreground hover:text-primary disabled:bg-muted disabled:text-muted-foreground disabled:cursor-not-allowed rounded"
                            title="کپی نام کاربری"
                          >
                            <ClipboardCopy className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    ) : null}
                    <td className="p-3"><span className="text-xs text-muted-foreground">{categoryLabels[item.category] || item.category}</span></td>
                    <td className="p-3">
                      {hasValue ? (
                        <div className="flex items-center gap-1">
                          {revealed ? (
                            <span className="font-mono text-xs text-foreground break-all">{revealedValues[item.id]}</span>
                          ) : (
                            <span className="text-xs text-muted-foreground">••••••••</span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); toggleValue(item); }}
                            disabled={isRevealing}
                            className="p-1 text-muted-foreground hover:text-primary disabled:bg-muted disabled:text-muted-foreground disabled:cursor-not-allowed"
                            title={revealed ? "پنهان کردن" : "نمایش"}
                            aria-label={revealed ? "پنهان کردن" : "نمایش"}
                          >
                            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); copySecretForItem(item); }}
                            className="p-1 text-muted-foreground hover:text-primary"
                            title={isPassword ? "کپی رمز عبور" : "کپی مقدار"}
                            aria-label={isPassword ? "کپی رمز عبور" : "کپی مقدار"}
                          >
                            <ClipboardCopy className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="p-3 break-all max-w-[200px]">{item.url ? item.url : <span className="text-muted-foreground">—</span>}</td>
                    <td className="p-3"><div className="flex gap-1 justify-center">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setEditItem(item); setForm({ ...item, value: "" }); setShowForm(true); }}
                        className="rounded-lg p-1.5 hover:bg-primary/10 text-muted-foreground hover:text-primary"
                        title="ویرایش"
                        aria-label="ویرایش"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setDeleteTarget(item); }}
                        className="rounded-lg p-1.5 hover:bg-red-100 text-red-600"
                        title="حذف"
                        aria-label="حذف"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <div className="bg-card rounded-2xl w-full max-w-md p-5 sm:p-6 shadow-xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-5">
              <h2 className="font-bold text-lg">{editItem ? "ویرایش مورد" : "مورد جدید"}</h2>
              <button type="button" onClick={() => setShowForm(false)} className="p-2 hover:bg-accent rounded-lg"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); handleSave(); }} className="space-y-4">
              <div>
                <label className="text-sm font-medium block mb-1.5">عنوان <span className="text-primary">*</span></label>
                <input
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                  required
                />
              </div>
              <div>
                <label className="text-sm font-medium block mb-1.5">دسته‌بندی</label>
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                >
                  {Object.entries(categoryLabels).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium block mb-1.5">نام کاربری / نام کاربر</label>
                  <input
                    type="text"
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1.5">لینک / آدرس</label>
                  <input
                    type="url"
                    value={form.url}
                    onChange={(e) => setForm({ ...form, url: e.target.value })}
                    className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                    placeholder="https://example.com"
                  />
                </div>
              </div>
              <div>
                <label className="text-sm font-medium block mb-1.5">رمز / مقدار</label>
                <input
                  type="password"
                  value={form.value}
                  onChange={(e) => setForm({ ...form, value: e.target.value })}
                  autoComplete="new-password"
                  className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                  placeholder={editItem?.has_value ? "برای عدم تغییر، خالی بگذارید" : "رمز عبور یا مقدار محرمانه"}
                />
                {editItem?.has_value && (
                  <p className="text-xs text-muted-foreground mt-1">مقدار فعلی به‌صورت رمزگذاری‌شده ذخیره شده است. فقط برای جایگزینی مقدار جدید وارد کنید.</p>
                )}
              </div>
              <div>
                <label className="text-sm font-medium block mb-1.5">یادداشت‌ها</label>
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  rows={3}
                  className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                  placeholder="یادداشت‌های مربوط به این مورد"
                />
              </div>
              <div className="pt-2 border-t border-border flex items-center justify-between">
                <button type="button" onClick={() => setShowForm(false)} className="text-muted-foreground hover:text-foreground px-3 py-2 text-sm rounded-lg">انصراف</button>
                <button type="submit" className="bg-primary text-primary-foreground px-4 py-2.5 text-sm font-medium rounded-lg hover:opacity-90 transition-opacity">ذخیره مورد</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showAuditModal && isAdmin && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setShowAuditModal(false)}>
          <div className="bg-card rounded-2xl w-full max-w-3xl p-5 sm:p-6 shadow-xl max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border">
              <div className="flex items-center gap-2">
                <History className="w-5 h-5 text-primary" />
                <h2 className="font-bold text-lg">گزارش دسترسی به خزانه</h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={loadAuditLogs}
                  disabled={auditLoading}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-accent"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? "animate-spin" : ""}`} /> بروزرسانی
                </button>
                <button type="button" onClick={() => setShowAuditModal(false)} className="p-1.5 hover:bg-accent rounded-lg" aria-label="بستن">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 py-3 border-b border-border">
              {[
                { id: "all", label: "همه" },
                { id: "Password", label: "رمزهای عبور" },
                { id: "Document", label: "اسناد" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAuditFilter(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    auditFilter === tab.id ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              <span className="ms-auto text-xs text-muted-foreground">{faNum(filteredAuditLogs.length)} رکورد</span>
            </div>

            <div className="overflow-y-auto overflow-x-auto flex-1 mt-3">
              {auditLoading ? (
                <div className="flex justify-center py-12">
                  <div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
                </div>
              ) : auditError ? (
                <p className="text-center text-destructive py-10 text-sm">{auditError}</p>
              ) : filteredAuditLogs.length === 0 ? (
                <p className="text-center text-muted-foreground py-10 text-sm">هنوز گزارشی ثبت نشده است.</p>
              ) : (
                <table className="w-full text-xs text-start">
                  <thead className="bg-accent/40 text-muted-foreground sticky top-0">
                    <tr>
                      <th className="p-2.5 font-medium">زمان</th>
                      <th className="p-2.5 font-medium">کاربر</th>
                      <th className="p-2.5 font-medium">عملیات</th>
                      <th className="p-2.5 font-medium">بخش</th>
                      <th className="p-2.5 font-medium">مورد</th>
                      <th className="p-2.5 font-medium">جزئیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredAuditLogs.map((log) => {
                      const badge = vaultActionLabels[log.action] || { label: log.action, className: "bg-slate-100 text-slate-700" };
                      return (
                        <tr key={log.id} className="hover:bg-accent/20">
                          <td className="p-2.5 whitespace-nowrap text-muted-foreground">
                            {log.created_date ? new Date(log.created_date).toLocaleString("fa-IR") : "—"}
                          </td>
                          <td className="p-2.5">
                            <div className="font-medium text-foreground">{log.user_name || "—"}</div>
                            {log.user_email && <div className="text-[11px] text-muted-foreground" dir="ltr">{log.user_email}</div>}
                          </td>
                          <td className="p-2.5 whitespace-nowrap">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-medium ${badge.className}`}>
                              {badge.label}
                            </span>
                          </td>
                          <td className="p-2.5 whitespace-nowrap text-muted-foreground">
                            {log.entity_type === "Password" ? "رمز عبور" : log.entity_type === "Document" ? "سند" : log.entity_type}
                          </td>
                          <td className="p-2.5 text-foreground">{log.entity_title || log.entity_id || "—"}</td>
                          <td className="p-2.5 text-muted-foreground">{log.details || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="حذف مورد"
          description={`مورد «${deleteTarget.title}» حذف می‌شود. آیا مطمئن هستید؟`}
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
          confirmText="بله، حذف شود"
        />
      )}
    </div>
  );
}
