import { useCallback, useEffect, useMemo, useState } from "react";
import { studio } from "@/api/studioClient";
import { useAuth } from "@/lib/AuthContext";
import { taskBelongsToProject } from "@/lib/taskProjects";
import { buildTimeEntriesWorkbook, downloadWorkbook } from "@/lib/excelExport";
import PersianDatePicker, { getPersianDate } from "@/components/PersianDatePicker";
import ConfirmDialog from "@/components/ConfirmDialog";
import { toast } from "@/components/ui/use-toast";
import { formatPersianNumber as faNum } from "@/lib/number-format";
import {
  Timer,
  Play,
  Square,
  Plus,
  Search,
  Download,
  Pencil,
  Trash2,
  X,
  Clock,
  DollarSign,
} from "lucide-react";

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function formatHoursMinutes(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${faNum(h)} ساعت و ${faNum(m)} دقیقه`;
}

function runningElapsedSeconds(entry, nowMs) {
  if (!entry) return 0;
  if (!entry.is_running || !entry.started_at) return Math.max(0, Math.floor(Number(entry.duration_seconds) || 0));
  const startMs = Date.parse(entry.started_at);
  if (!Number.isFinite(startMs)) return Math.max(0, Math.floor(Number(entry.duration_seconds) || 0));
  return Math.max(0, Math.floor((nowMs - startMs) / 1000));
}

const EMPTY_MANUAL = () => ({
  description: "",
  project_id: "",
  task_id: "",
  work_date: getPersianDate(),
  minutes: "60",
  billable: false,
});

export default function TimeTracker() {
  const { user, isAdmin, isSuperadmin } = useAuth();
  const canViewAll = isAdmin || isSuperadmin;
  const today = useMemo(() => getPersianDate(), []);
  const weekAgo = useMemo(() => getPersianDate(-6), []);

  const [entries, setEntries] = useState([]);
  const [projects, setProjects] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Live timer bar draft state
  const [draftDesc, setDraftDesc] = useState("");
  const [draftProjectId, setDraftProjectId] = useState("");
  const [draftTaskId, setDraftTaskId] = useState("");
  const [draftBillable, setDraftBillable] = useState(false);
  const [timerBusy, setTimerBusy] = useState(false);

  // Filters
  const [search, setSearch] = useState("");
  const [filterProject, setFilterProject] = useState("");
  const [filterUser, setFilterUser] = useState("");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterBillable, setFilterBillable] = useState("all"); // all | yes | no

  // Manual modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [manual, setManual] = useState(EMPTY_MANUAL);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const loadData = useCallback(async () => {
    try {
      const [entryRes, projRes, taskRes] = await Promise.allSettled([
        studio.entities.TimeEntry.list("-created_date"),
        studio.entities.Project.list(),
        studio.entities.Task.list(),
      ]);
      if (entryRes.status === "fulfilled" && Array.isArray(entryRes.value)) {
        setEntries(entryRes.value);
      } else if (entryRes.status === "rejected") {
        toast({ title: "خطا در دریافت زمان‌ها", description: entryRes.reason?.message, variant: "destructive" });
      }
      if (projRes.status === "fulfilled" && Array.isArray(projRes.value)) setProjects(projRes.value);
      if (taskRes.status === "fulfilled" && Array.isArray(taskRes.value)) setTasks(taskRes.value);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    const unsub = studio.entities.TimeEntry.subscribe(() => loadData());
    return unsub;
  }, [loadData]);

  const activeTimer = useMemo(
    () => entries.find((e) => e.is_running && (e.user_id === user?.id || e.created_by_id === user?.id)) || null,
    [entries, user?.id]
  );

  useEffect(() => {
    if (!activeTimer) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeTimer]);

  const draftTasks = useMemo(
    () => (draftProjectId ? tasks.filter((t) => taskBelongsToProject(t, draftProjectId)) : tasks),
    [tasks, draftProjectId]
  );

  const manualTasks = useMemo(
    () => (manual.project_id ? tasks.filter((t) => taskBelongsToProject(t, manual.project_id)) : tasks),
    [tasks, manual.project_id]
  );

  const userOptions = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      if (e.user_id) map.set(String(e.user_id), e.user_name || e.created_by || String(e.user_id));
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [entries]);

  const projectMap = useMemo(() => new Map(projects.map((p) => [String(p.id), p.name || p.title || ""])), [projects]);
  const taskMap = useMemo(() => new Map(tasks.map((t) => [String(t.id), t.title || t.name || ""])), [tasks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("fa-IR");
    return entries.filter((entry) => {
      if (entry.is_running) return false;
      if (filterProject && String(entry.project_id || "") !== String(filterProject)) return false;
      if (filterUser && String(entry.user_id || "") !== String(filterUser)) return false;
      if (filterFrom && String(entry.work_date || "") < String(filterFrom)) return false;
      if (filterTo && String(entry.work_date || "") > String(filterTo)) return false;
      if (filterBillable === "yes" && !entry.billable) return false;
      if (filterBillable === "no" && entry.billable) return false;
      if (!q) return true;
      return [
        entry.description,
        entry.user_name,
        projectMap.get(String(entry.project_id)) || entry.project_name,
        taskMap.get(String(entry.task_id)) || entry.task_title,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLocaleLowerCase("fa-IR").includes(q));
    });
  }, [entries, search, filterProject, filterUser, filterFrom, filterTo, filterBillable, projectMap, taskMap]);

  const stats = useMemo(() => {
    let todaySec = 0;
    let weekSec = 0;
    for (const e of entries) {
      if (e.is_running) continue;
      if (canViewAll && filterUser && String(e.user_id) !== String(filterUser)) continue;
      const secs = Number(e.duration_seconds) || 0;
      if (e.work_date === today) todaySec += secs;
      if (e.work_date && e.work_date >= weekAgo && e.work_date <= today) weekSec += secs;
    }
    const filteredSec = filtered.reduce((sum, e) => sum + (Number(e.duration_seconds) || 0), 0);
    const billableCount = filtered.filter((e) => e.billable).length;
    return { todaySec, weekSec, filteredSec, billableCount };
  }, [entries, filtered, today, weekAgo, canViewAll, filterUser]);

  const startTimer = async (override = null) => {
    if (activeTimer) return;
    setTimerBusy(true);
    try {
      const desc = override ? (override.description || "") : draftDesc.trim();
      const projId = override ? (override.project_id || "") : draftProjectId;
      const tId = override ? (override.task_id || "") : draftTaskId;
      const billable = override ? Boolean(override.billable) : draftBillable;
      await studio.entities.TimeEntry.create({
        description: desc || "فعالیت بدون عنوان",
        project_id: projId,
        project_name: projId ? (projectMap.get(String(projId)) || "") : "",
        task_id: tId,
        task_title: tId ? (taskMap.get(String(tId)) || "") : "",
        work_date: getPersianDate(),
        started_at: new Date().toISOString(),
        ended_at: "",
        duration_seconds: 0,
        is_running: true,
        billable,
      });
      setNowMs(Date.now());
      if (!override) {
        setDraftDesc("");
        setDraftTaskId("");
      }
      await loadData();
    } catch (err) {
      toast({ title: "شروع تایمر ناموفق بود", description: err.message, variant: "destructive" });
    } finally {
      setTimerBusy(false);
    }
  };

  const stopTimer = async () => {
    if (!activeTimer) return;
    setTimerBusy(true);
    try {
      const now = Date.now();
      const duration = Math.max(1, runningElapsedSeconds(activeTimer, now));
      await studio.entities.TimeEntry.update(activeTimer.id, {
        ended_at: new Date(now).toISOString(),
        duration_seconds: duration,
        is_running: false,
      });
      toast({ title: "زمان ثبت شد", description: formatHoursMinutes(duration) });
      await loadData();
    } catch (err) {
      toast({ title: "توقف تایمر ناموفق بود", description: err.message, variant: "destructive" });
    } finally {
      setTimerBusy(false);
    }
  };

  const openCreateManual = () => {
    setEditing(null);
    setManual(EMPTY_MANUAL());
    setModalOpen(true);
  };

  const openEditManual = (entry) => {
    setEditing(entry);
    setManual({
      description: entry.description || "",
      project_id: entry.project_id || "",
      task_id: entry.task_id || "",
      work_date: entry.work_date || getPersianDate(),
      minutes: String(Math.max(1, Math.round((Number(entry.duration_seconds) || 0) / 60))),
      billable: Boolean(entry.billable),
    });
    setModalOpen(true);
  };

  const saveManual = async (e) => {
    e.preventDefault();
    const mins = Number(manual.minutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      toast({ title: "مدت زمان نامعتبر است", description: "مدت زمان باید عددی بزرگ‌تر از صفر (به دقیقه) باشد.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const payload = {
        description: manual.description.trim() || "فعالیت بدون عنوان",
        project_id: manual.project_id || "",
        project_name: manual.project_id ? (projectMap.get(String(manual.project_id)) || "") : "",
        task_id: manual.task_id || "",
        task_title: manual.task_id ? (taskMap.get(String(manual.task_id)) || "") : "",
        work_date: manual.work_date || getPersianDate(),
        duration_seconds: Math.round(mins * 60),
        billable: Boolean(manual.billable),
        is_running: false,
      };
      if (editing) {
        await studio.entities.TimeEntry.update(editing.id, payload);
        toast({ title: "ثبت زمان ویرایش شد" });
      } else {
        await studio.entities.TimeEntry.create(payload);
        toast({ title: "زمان جدید ثبت شد" });
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      toast({ title: "ذخیره انجام نشد", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await studio.entities.TimeEntry.delete(target.id);
      toast({ title: "ثبت زمان حذف شد" });
      await loadData();
    } catch (err) {
      toast({ title: "حذف انجام نشد", description: err.message, variant: "destructive" });
    }
  };

  const handleExportExcel = () => {
    if (filtered.length === 0) {
      toast({ title: "داده‌ای برای خروجی وجود ندارد" });
      return;
    }
    const wb = buildTimeEntriesWorkbook(filtered, projects, tasks);
    downloadWorkbook(wb, `flowsee-time-report-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Timer className="w-6 h-6 text-primary shrink-0" />
            تایم‌ترکر داخلی
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            ثبت زنده و دستی ساعات کاری پروژه‌ها و تسک‌ها با گزارش‌گیری و خروجی اکسل
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium whitespace-nowrap hover:bg-accent"
          >
            <Download className="w-4 h-4 shrink-0" />
            خروجی اکسل
          </button>
          <button
            type="button"
            onClick={openCreateManual}
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground whitespace-nowrap hover:bg-primary/90"
          >
            <Plus className="w-4 h-4 shrink-0" />
            ثبت دستی زمان
          </button>
        </div>
      </div>

      {/* Live Timer Bar */}
      <div className={`rounded-2xl border p-4 space-y-3 ${activeTimer ? "border-primary bg-primary/5" : "border-border bg-card"}`}>
        {activeTimer ? (
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-primary">تایمر در حال اجرا</p>
              <p className="font-bold text-base break-words">{activeTimer.description || "فعالیت بدون عنوان"}</p>
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                {activeTimer.project_id && (
                  <span>پروژه: {projectMap.get(String(activeTimer.project_id)) || activeTimer.project_name}</span>
                )}
                {activeTimer.task_id && (
                  <span>تسک: {taskMap.get(String(activeTimer.task_id)) || activeTimer.task_title}</span>
                )}
                {activeTimer.billable && <span className="text-emerald-600 font-medium">قابل صورتحساب</span>}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <span dir="ltr" className="font-mono text-2xl font-bold tabular-nums text-primary">
                {formatClock(runningElapsedSeconds(activeTimer, nowMs))}
              </span>
              <button
                type="button"
                disabled={timerBusy}
                onClick={stopTimer}
                className="inline-flex items-center gap-2 rounded-xl bg-destructive px-4 py-2.5 text-sm font-medium text-destructive-foreground whitespace-nowrap hover:bg-destructive/90 disabled:bg-muted disabled:text-muted-foreground"
              >
                <Square className="w-4 h-4 shrink-0 fill-current" />
                توقف و ذخیره
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <input
              type="text"
              value={draftDesc}
              onChange={(e) => setDraftDesc(e.target.value)}
              placeholder="الان روی چه کاری مشغول هستید؟"
              className="md:col-span-4 rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <select
              value={draftProjectId}
              onChange={(e) => {
                setDraftProjectId(e.target.value);
                setDraftTaskId("");
              }}
              className="md:col-span-3 rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">پروژه (اختیاری)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name || p.title}</option>
              ))}
            </select>
            <select
              value={draftTaskId}
              onChange={(e) => setDraftTaskId(e.target.value)}
              className="md:col-span-2 rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">تسک (اختیاری)</option>
              {draftTasks.map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
            <div className="md:col-span-3 flex items-center justify-between md:justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraftBillable((v) => !v)}
                className={`rounded-lg border p-2 transition-colors ${draftBillable ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" : "border-border text-muted-foreground hover:bg-accent"}`}
                title={draftBillable ? "قابل صورتحساب" : "غیرقابل صورتحساب"}
                aria-label="قابل صورتحساب"
                aria-pressed={draftBillable}
              >
                <DollarSign className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={timerBusy}
                onClick={() => startTimer(null)}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground whitespace-nowrap hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
              >
                <Play className="w-4 h-4 shrink-0 fill-current" />
                شروع تایمر
              </button>
            </div>
          </div>
        )}
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">مجموع امروز</p>
          <p dir="ltr" className="text-xl font-bold mt-1 font-mono tabular-nums">{formatClock(stats.todaySec).slice(0, 5)}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">۷ روز اخیر</p>
          <p dir="ltr" className="text-xl font-bold mt-1 font-mono tabular-nums">{formatClock(stats.weekSec).slice(0, 5)}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">مجموع فیلترشده</p>
          <p dir="ltr" className="text-xl font-bold mt-1 font-mono tabular-nums text-primary">{formatClock(stats.filteredSec).slice(0, 5)}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">رکورد قابل صورتحساب</p>
          <p className="text-xl font-bold mt-1 text-emerald-600">{faNum(stats.billableCount)}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-border bg-card p-3 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-muted-foreground absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو در شرح، پروژه یا تسک..."
              className="w-full rounded-lg border border-input bg-background ps-9 pe-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <select
            value={filterProject}
            onChange={(e) => setFilterProject(e.target.value)}
            className="rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">همه پروژه‌ها</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name || p.title}</option>
            ))}
          </select>
          {canViewAll && (
            <select
              value={filterUser}
              onChange={(e) => setFilterUser(e.target.value)}
              className="rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">همه اعضا</option>
              {userOptions.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          )}
          <select
            value={filterBillable}
            onChange={(e) => setFilterBillable(e.target.value)}
            className="rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="all">همه وضعیت‌های صورتحساب</option>
            <option value="yes">فقط قابل صورتحساب</option>
            <option value="no">فقط غیرقابل صورتحساب</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <PersianDatePicker label="از تاریخ" value={filterFrom} onChange={setFilterFrom} placeholder="از تاریخ" />
          <PersianDatePicker label="تا تاریخ" value={filterTo} onChange={setFilterTo} placeholder="تا تاریخ" />
          {(filterFrom || filterTo || filterProject || filterUser || search || filterBillable !== "all") && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setFilterProject("");
                setFilterUser("");
                setFilterFrom("");
                setFilterTo("");
                setFilterBillable("all");
              }}
              className="text-xs text-primary hover:underline whitespace-nowrap"
            >
              پاک کردن فیلترها
            </button>
          )}
        </div>
      </div>

      {/* Entries list */}
      {loading ? (
        <div className="flex justify-center p-16">
          <div className="w-8 h-8 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-12 text-center space-y-2">
          <Clock className="w-8 h-8 text-muted-foreground mx-auto" />
          <p className="font-medium">هنوز زمانی ثبت نشده است</p>
          <p className="text-sm text-muted-foreground">تایمر بالا را شروع کنید یا از «ثبت دستی زمان» استفاده نمایید.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((entry) => {
            const canEdit = canViewAll || entry.user_id === user?.id || entry.created_by_id === user?.id;
            const projLabel = entry.project_id ? (projectMap.get(String(entry.project_id)) || entry.project_name) : entry.project_name;
            const taskLabel = entry.task_id ? (taskMap.get(String(entry.task_id)) || entry.task_title) : entry.task_title;
            return (
              <div
                key={entry.id}
                className="rounded-xl border border-border bg-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-sm break-words">{entry.description || "فعالیت بدون عنوان"}</span>
                    {entry.billable && (
                      <span className="rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap">
                        قابل صورتحساب
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {canViewAll && entry.user_name && <span>{entry.user_name}</span>}
                    {projLabel && <span className="text-primary font-medium">{projLabel}</span>}
                    {taskLabel && <span>تسک: {taskLabel}</span>}
                    {entry.work_date && <span>{entry.work_date}</span>}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <span dir="ltr" className="font-mono text-sm font-bold tabular-nums px-2.5 py-1 rounded-lg bg-accent">
                    {formatClock(entry.duration_seconds)}
                  </span>
                  {!activeTimer && (
                    <button
                      type="button"
                      disabled={timerBusy}
                      onClick={() => startTimer(entry)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent whitespace-nowrap"
                      title="شروع دوباره با همین مشخصات"
                    >
                      <Play className="w-3 h-3 shrink-0" />
                      ادامه
                    </button>
                  )}
                  {canEdit && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditManual(entry)}
                        className="inline-flex items-center justify-center rounded-lg border border-border p-1.5 hover:bg-accent"
                        aria-label="ویرایش زمان"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(entry)}
                        className="inline-flex items-center justify-center rounded-lg border border-border p-1.5 text-destructive hover:bg-destructive/10"
                        aria-label="حذف زمان"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Manual entry modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-2xl border border-border bg-card shadow-xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-border p-4">
              <h2 className="font-bold text-base">{editing ? "ویرایش ثبت زمان" : "ثبت دستی زمان"}</h2>
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg p-1.5 hover:bg-accent" aria-label="بستن">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={saveManual} className="p-4 space-y-4 overflow-y-auto">
              <div className="space-y-1.5">
                <label className="text-sm font-medium block">شرح فعالیت</label>
                <input
                  type="text"
                  value={manual.description}
                  onChange={(e) => setManual((m) => ({ ...m, description: e.target.value }))}
                  placeholder="مثلاً: پیاده‌سازی صفحه گزارش‌ها"
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium block">پروژه</label>
                  <select
                    value={manual.project_id}
                    onChange={(e) => setManual((m) => ({ ...m, project_id: e.target.value, task_id: "" }))}
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">بدون پروژه</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.name || p.title}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium block">تسک</label>
                  <select
                    value={manual.task_id}
                    onChange={(e) => setManual((m) => ({ ...m, task_id: e.target.value }))}
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">بدون تسک</option>
                    {manualTasks.map((t) => (
                      <option key={t.id} value={t.id}>{t.title}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium block">تاریخ</label>
                  <PersianDatePicker
                    value={manual.work_date}
                    onChange={(v) => setManual((m) => ({ ...m, work_date: v }))}
                    placeholder="انتخاب تاریخ"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium block">مدت زمان (دقیقه) *</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={manual.minutes}
                    onChange={(e) => setManual((m) => ({ ...m, minutes: e.target.value }))}
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={manual.billable}
                  onChange={(e) => setManual((m) => ({ ...m, billable: e.target.checked }))}
                  className="rounded border-input"
                />
                قابل صورتحساب (Billable)
              </label>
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
                  {saving ? "در حال ذخیره..." : editing ? "ذخیره تغییرات" : "ثبت زمان"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="حذف ثبت زمان"
          description={`آیا از حذف «${deleteTarget.description || "فعالیت بدون عنوان"}» مطمئن هستید؟`}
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
