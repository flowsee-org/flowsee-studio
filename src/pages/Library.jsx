import { useCallback, useEffect, useMemo, useState } from "react";
import { studio } from "@/api/studioClient";
import { useAuth } from "@/lib/AuthContext";
import { loadTeamMembers } from "@/lib/teamMembers";
import PersianDatePicker, { getPersianDate } from "@/components/PersianDatePicker";
import ConfirmDialog from "@/components/ConfirmDialog";
import { toast } from "@/components/ui/use-toast";
import { formatPersianNumber as faNum } from "@/lib/number-format";
import {
  BookOpen,
  CheckCircle2,
  Clock,
  AlertCircle,
  Plus,
  Search,
  Pencil,
  Trash2,
  X,
  RotateCcw,
} from "lucide-react";

const EMPTY_FORM = () => ({
  book_title: "",
  borrower_id: "",
  borrower_name: "",
  borrowed_at: getPersianDate(),
  due_date: getPersianDate(14),
  notes: "",
});

function isOverdue(loan, todayKey) {
  if (!loan || loan.status === "returned" || loan.returned_at) return false;
  if (!loan.due_date || !todayKey) return false;
  return String(loan.due_date) < String(todayKey);
}

export default function Library() {
  const { user, isAdmin, isSuperadmin } = useAuth();
  const canManageAll = isAdmin || isSuperadmin;
  const today = useMemo(() => getPersianDate(), []);

  const [loans, setLoans] = useState([]);
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all"); // all | borrowed | overdue | returned
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const loadData = useCallback(async () => {
    try {
      const rows = await studio.entities.BookLoan.list("-created_date");
      setLoans(Array.isArray(rows) ? rows : []);
    } catch (err) {
      toast({
        title: "خطا در دریافت امانت‌ها",
        description: err.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    loadTeamMembers()
      .then((list) => setMembers(Array.isArray(list) ? list : []))
      .catch(() => setMembers([]));
    const unsub = studio.entities.BookLoan.subscribe(() => loadData());
    return unsub;
  }, [loadData]);

  const counts = useMemo(() => {
    let borrowed = 0;
    let overdue = 0;
    let returned = 0;
    for (const loan of loans) {
      if (loan.status === "returned" || loan.returned_at) {
        returned++;
      } else {
        borrowed++;
        if (isOverdue(loan, today)) overdue++;
      }
    }
    return { total: loans.length, borrowed, overdue, returned };
  }, [loans, today]);

  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("fa-IR");
    return loans.filter((loan) => {
      const returned = loan.status === "returned" || Boolean(loan.returned_at);
      if (filter === "borrowed" && returned) return false;
      if (filter === "returned" && !returned) return false;
      if (filter === "overdue" && !isOverdue(loan, today)) return false;
      if (!q) return true;
      return [loan.book_title, loan.borrower_name, loan.notes]
        .filter(Boolean)
        .some((val) => String(val).toLocaleLowerCase("fa-IR").includes(q));
    });
  }, [loans, search, filter, today]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM());
    setModalOpen(true);
  };

  const openEdit = (loan) => {
    setEditing(loan);
    setForm({
      book_title: loan.book_title || "",
      borrower_id: loan.borrower_id || "",
      borrower_name: loan.borrower_name || "",
      borrowed_at: loan.borrowed_at || getPersianDate(),
      due_date: loan.due_date || "",
      notes: loan.notes || "",
    });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.book_title.trim() || !form.borrower_name.trim()) {
      toast({
        title: "اطلاعات ناقص است",
        description: "نام کتاب و نام امانت‌گیرنده الزامی است.",
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    try {
      const payload = {
        book_title: form.book_title.trim(),
        borrower_id: form.borrower_id || "",
        borrower_name: form.borrower_name.trim(),
        borrowed_at: form.borrowed_at || getPersianDate(),
        due_date: form.due_date || "",
        notes: form.notes.trim(),
      };
      if (editing) {
        await studio.entities.BookLoan.update(editing.id, payload);
        toast({ title: "امانت کتاب ویرایش شد" });
      } else {
        await studio.entities.BookLoan.create({ ...payload, status: "borrowed", returned_at: "" });
        toast({ title: "امانت کتاب ثبت شد" });
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      toast({
        title: "ذخیره انجام نشد",
        description: err.message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const markReturned = async (loan) => {
    try {
      const currentlyReturned = loan.status === "returned" || Boolean(loan.returned_at);
      await studio.entities.BookLoan.update(loan.id, {
        returned_at: currentlyReturned ? "" : getPersianDate(),
        status: currentlyReturned ? "borrowed" : "returned",
      });
      toast({
        title: currentlyReturned ? "کتاب دوباره به وضعیت امانت برگشت" : "بازگشت کتاب ثبت شد",
      });
      await loadData();
    } catch (err) {
      toast({
        title: "به‌روزرسانی انجام نشد",
        description: err.message,
        variant: "destructive",
      });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await studio.entities.BookLoan.delete(target.id);
      toast({ title: "رکورد امانت حذف شد" });
      await loadData();
    } catch (err) {
      toast({
        title: "حذف انجام نشد",
        description: err.message,
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BookOpen className="w-6 h-6 text-primary shrink-0" />
            کتابخانه و امانت کتاب
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            ثبت ساده امانت، پیگیری سررسید و بازگشت کتاب‌های استودیو
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground whitespace-nowrap hover:bg-primary/90"
        >
          <Plus className="w-4 h-4 shrink-0" />
          ثبت امانت جدید
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">کل ثبت‌شده</p>
          <p className="text-2xl font-bold mt-1">{faNum(counts.total)}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-blue-600 shrink-0" /> در امانت
          </p>
          <p className="text-2xl font-bold mt-1 text-blue-600">{faNum(counts.borrowed)}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" /> سررسید گذشته
          </p>
          <p className="text-2xl font-bold mt-1 text-red-600">{faNum(counts.overdue)}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> بازگردانده‌شده
          </p>
          <p className="text-2xl font-bold mt-1 text-emerald-600">{faNum(counts.returned)}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-muted-foreground absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جستجو در نام کتاب، امانت‌گیرنده یا یادداشت..."
            className="w-full rounded-lg border border-input bg-background ps-9 pe-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: "all", label: "همه" },
            { id: "borrowed", label: "در امانت" },
            { id: "overdue", label: "سررسید گذشته" },
            { id: "returned", label: "بازگردانده‌شده" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                filter === tab.id
                  ? "bg-primary text-primary-foreground"
                  : "bg-accent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center p-16">
          <div className="w-8 h-8 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-12 text-center space-y-2">
          <BookOpen className="w-8 h-8 text-muted-foreground mx-auto" />
          <p className="font-medium">هیچ امانتی یافت نشد</p>
          <p className="text-sm text-muted-foreground">برای ثبت اولین کتاب امانتی روی «ثبت امانت جدید» کلیک کنید.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((loan) => {
            const returned = loan.status === "returned" || Boolean(loan.returned_at);
            const overdue = isOverdue(loan, today);
            const canDelete = canManageAll || loan.created_by_id === user?.id;
            return (
              <div
                key={loan.id}
                className="rounded-xl border border-border bg-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-bold text-base break-words">{loan.book_title}</h2>
                    {returned ? (
                      <span className="rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap">
                        بازگردانده‌شده
                      </span>
                    ) : overdue ? (
                      <span className="rounded-full bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap">
                        سررسید گذشته
                      </span>
                    ) : (
                      <span className="rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap">
                        در امانت
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>امانت‌گیرنده: <strong className="text-foreground font-medium">{loan.borrower_name}</strong></span>
                    {loan.borrowed_at && <span>تاریخ امانت: {loan.borrowed_at}</span>}
                    {loan.due_date && <span>سررسید: {loan.due_date}</span>}
                    {loan.returned_at && <span>بازگشت: {loan.returned_at}</span>}
                  </div>
                  {loan.notes && <p className="text-xs text-muted-foreground break-words pt-1">{loan.notes}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => markReturned(loan)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      returned
                        ? "border-border text-muted-foreground hover:bg-accent"
                        : "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                    }`}
                  >
                    {returned ? <RotateCcw className="w-3.5 h-3.5 shrink-0" /> : <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                    {returned ? "بازگرداندن به امانت" : "ثبت بازگشت"}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEdit(loan)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent whitespace-nowrap"
                    aria-label="ویرایش امانت"
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0" />
                    ویرایش
                  </button>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(loan)}
                      className="inline-flex items-center justify-center rounded-lg border border-border p-1.5 text-destructive hover:bg-destructive/10"
                      aria-label="حذف امانت"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-2xl border border-border bg-card shadow-xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-border p-4">
              <h2 className="font-bold text-base">{editing ? "ویرایش امانت کتاب" : "ثبت امانت جدید"}</h2>
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg p-1.5 hover:bg-accent" aria-label="بستن">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-4 space-y-4 overflow-y-auto">
              <div className="space-y-1.5">
                <label className="text-sm font-medium block">نام کتاب *</label>
                <input
                  type="text"
                  required
                  value={form.book_title}
                  onChange={(e) => setForm((f) => ({ ...f, book_title: e.target.value }))}
                  placeholder="مثلاً: طراحی سیستم‌های داده‌محور"
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium block">امانت‌گیرنده *</label>
                {members.length > 0 && (
                  <select
                    value={form.borrower_id}
                    onChange={(e) => {
                      const selected = members.find((m) => String(m.id) === e.target.value);
                      setForm((f) => ({
                        ...f,
                        borrower_id: e.target.value,
                        borrower_name: selected ? selected.name : f.borrower_name,
                      }));
                    }}
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm mb-2 focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">انتخاب از اعضای تیم (اختیاری)</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                )}
                <input
                  type="text"
                  required
                  value={form.borrower_name}
                  onChange={(e) => setForm((f) => ({ ...f, borrower_name: e.target.value }))}
                  placeholder="نام و نام خانوادگی امانت‌گیرنده"
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium block">تاریخ امانت</label>
                  <PersianDatePicker
                    value={form.borrowed_at}
                    onChange={(v) => setForm((f) => ({ ...f, borrowed_at: v }))}
                    placeholder="انتخاب تاریخ"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium block">موعد بازگشت</label>
                  <PersianDatePicker
                    value={form.due_date}
                    onChange={(v) => setForm((f) => ({ ...f, due_date: v }))}
                    placeholder="انتخاب تاریخ"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium block">یادداشت</label>
                <textarea
                  rows={3}
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="شرایط تحویل یا توضیحات تکمیلی..."
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-border px-4 py-2 text-sm whitespace-nowrap hover:bg-accent"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground whitespace-nowrap hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
                >
                  {saving ? "در حال ذخیره..." : editing ? "ذخیره تغییرات" : "ثبت امانت"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="حذف امانت کتاب"
          description={`آیا از حذف امانت کتاب «${deleteTarget.book_title}» برای «${deleteTarget.borrower_name}» مطمئن هستید؟`}
          confirmText="بله، حذف شود"
          cancelText="انصراف"
          variant="destructive"
          onConfirm={confirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
