import { useEffect, useRef, useState } from "react";
import { studio } from "@/api/studioClient";
import { CalendarDays, Check, CheckCircle2, Circle, CircleDot, Clock3, Flag, FolderKanban, ListChecks, MoreHorizontal, Plus, Repeat2, Tag, UserRound, X, RotateCcw } from "chatcn-icons/duotone";
import PersianDatePicker from "@/components/PersianDatePicker";
import { loadTeamMembers, filterAssignees } from "@/lib/teamMembers";
import { useAuth } from "@/lib/AuthContext";
import SubtaskList from "./SubtaskList";
import { toast } from "@/components/ui/use-toast";
import SelectControl from "@/components/ui/SelectControl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { fetchAllTags, persistNewTag, subscribeToTags, getCachedTags } from "@/lib/tags";
import { normalizeSubtasks } from "@/lib/subtasks";
import {
  buildTaskProjectFields,
  getTaskProjectIds,
  projectIdSetsEqual,
  resolveProjectNames,
} from "@/lib/taskProjects";

const statusOptions = [
  { value: "todo", label: "در انتظار", Icon: Circle },
  { value: "in_progress", label: "در حال انجام", Icon: CircleDot },
  { value: "done", label: "انجام شده", Icon: CheckCircle2 },
];
const priorityOptions = [
  { value: "high", label: "زیاد" },
  { value: "medium", label: "متوسط" },
  { value: "low", label: "کم" },
];

const TASK_DRAFT_KEY = "flowsee_task_form_draft";

const blankTaskForm = () => ({
  title: "",
  project_id: "",
  project_ids: [],
  project_name: "",
  status: "todo",
  priority: "medium",
  assignees: [],
  assignee: "",
  description: "",
  due_date: "",
  subtasks: [],
  time_spent: 0,
  recurring_config: null,
  tags: [],
});

function getInitialForm(editTask) {
  if (editTask) {
    return {
      ...editTask,
      project_ids: getTaskProjectIds(editTask),
      tags: Array.isArray(editTask.tags) ? editTask.tags : [],
      subtasks: normalizeSubtasks(editTask.subtasks),
    };
  }
  try {
    const raw = localStorage.getItem(TASK_DRAFT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return {
          ...blankTaskForm(),
          ...parsed,
          project_ids: getTaskProjectIds(parsed),
          tags: Array.isArray(parsed.tags) ? parsed.tags : [],
          subtasks: normalizeSubtasks(parsed.subtasks),
        };
      }
    }
  } catch {
    // Ignore draft read issues
  }
  return blankTaskForm();
}

function createEmptyTaskForm() {
  return {
    title: "",
    project_id: "",
    project_ids: [],
    project_name: "",
    status: "todo",
    priority: "medium",
    assignees: [],
    assignee: "",
    description: "",
    due_date: "",
    subtasks: [],
    time_spent: 0,
    recurring_config: null,
    tags: [],
  };
}

function PropertyChip({ icon: Icon, label, value, children, contentClassName = "", open, onOpenChange }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-8 max-w-full justify-start gap-2 rounded-lg border-border bg-background px-2.5 font-normal text-muted-foreground hover:text-foreground">
          {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
          <span className="truncate text-foreground">{value || label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className={`w-64 overflow-hidden rounded-xl p-1 shadow-panel ${contentClassName}`}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export default function TaskForm({ projects, editTask, isOpen = true, onClose, onSaved }) {
  const { isSuperadmin } = useAuth();
  const [employees, setEmployees] = useState([]);
  const [createdProjects, setCreatedProjects] = useState([]);
  const [form, setForm] = useState(() => getInitialForm(editTask));
  const formRef = useRef(form);
  formRef.current = form;
  const initialTaskRef = useRef(editTask);
  const [hasRestoredDraft, setHasRestoredDraft] = useState(() => {
    if (editTask) return false;
    try {
      const raw = localStorage.getItem(TASK_DRAFT_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed?.title || parsed?.description || parsed?.tags?.length);
    } catch {
      return false;
    }
  });

  const [saving, setSaving] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [availableTags, setAvailableTags] = useState(() => getCachedTags());
  const [projectInput, setProjectInput] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [openProperty, setOpenProperty] = useState(null);
  const [membersLoading, setMembersLoading] = useState(true);
  const backdropPointerDown = useRef(false);
  const showRecurring = !!form.recurring_config;

  const draftHasContent = (f) => Boolean(
    f.title?.trim() ||
    f.description?.trim() ||
    f.tags?.length ||
    f.assignees?.length ||
    f.subtasks?.length ||
    (f.time_spent || 0) > 0 ||
    f.due_date ||
    getTaskProjectIds(f).length > 0 ||
    f.status !== "todo" ||
    f.priority !== "medium"
  );

  // Persist draft for new task as user types — every field is kept so closing
  // the modal never loses entered/edited data.
  useEffect(() => {
    if (!editTask) {
      if (draftHasContent(form)) {
        try {
          localStorage.setItem(TASK_DRAFT_KEY, JSON.stringify(form));
        } catch {}
      }
    }
  }, [form, editTask]);

  // Safety net: persist draft if the tab/window is closed while the form is open.
  useEffect(() => {
    if (!isOpen || editTask) return;
    const beforeUnload = () => {
      const f = formRef.current;
      if (draftHasContent(f)) {
        try { localStorage.setItem(TASK_DRAFT_KEY, JSON.stringify(f)); } catch {}
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [isOpen, editTask]);

  const clearDraft = () => {
    try {
      localStorage.removeItem(TASK_DRAFT_KEY);
    } catch {}
    setForm(blankTaskForm());
    setHasRestoredDraft(false);
    toast({ title: "پیش‌نویس پاک شد" });
  };

  const handleClose = async () => {
    if (editTask?.id) {
      const t = initialTaskRef.current || {};
      const f = formRef.current;
      const isDirty = (
        (f.title || "") !== (t.title || "") ||
        (f.description || "") !== (t.description || "") ||
        !projectIdSetsEqual(getTaskProjectIds(f), getTaskProjectIds(t)) ||
        f.status !== t.status ||
        f.priority !== t.priority ||
        (f.due_date || "") !== (t.due_date || "") ||
        Number(f.time_spent || 0) !== Number(t.time_spent || 0) ||
        JSON.stringify(f.assignees || []) !== JSON.stringify(t.assignees || []) ||
        JSON.stringify(f.tags || []) !== JSON.stringify(t.tags || []) ||
        JSON.stringify(f.subtasks || []) !== JSON.stringify(t.subtasks || [])
      );
      if (isDirty && f.title?.trim() && !saving) {
        setSaving(true);
        try {
          const allProjects = [...projects, ...createdProjects];
          const projectFields = buildTaskProjectFields(getTaskProjectIds(f), allProjects, f.project_name);
          const data = { ...f, ...projectFields };
          await studio.entities.Task.update(editTask.id, data);
          toast({ title: "تغییرات تسک ذخیره شد" });
          onSaved?.();
        } catch (err) {
          console.error("Auto-save editTask on close failed", err);
          toast({ title: "خطا در ذخیره خودکار", description: err.message, variant: "destructive" });
        } finally {
          setSaving(false);
        }
      }
    } else {
      // New task: save draft immediately so reopening never loses data
      const f = formRef.current;
      if (draftHasContent(f)) {
        try {
          localStorage.setItem(TASK_DRAFT_KEY, JSON.stringify(f));
        } catch {}
      }
    }
    onClose();
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (openProperty) {
        setOpenProperty(null);
        return;
      }
      handleClose();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [isOpen, openProperty, handleClose]);

  useEffect(() => {
    fetchAllTags().then(setAvailableTags);
    return subscribeToTags(setAvailableTags);
  }, []);

  useEffect(() => {
    if (isOpen) document.querySelector('[aria-label="عنوان تسک"]')?.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    loadTeamMembers({ includeEmployees: isSuperadmin })
      .then((members) => { if (active) setEmployees(filterAssignees(members)); })
      .catch((error) => { console.error("Could not load task assignees", error); if (active) setEmployees([]); })
      .finally(() => { if (active) setMembersLoading(false); });
    return () => { active = false; };
  }, [isOpen, isSuperadmin]);

  const toggleAssignee = (name) => {
    const current = form.assignees || [];
    const newAssignees = current.includes(name)
      ? current.filter((a) => a !== name)
      : [...current, name];
    setForm({ ...form, assignees: newAssignees, assignee: newAssignees[0] || "" });
  };

  const handleSubtaskChange = (newSubtasks) => {
    setForm((current) => ({ ...current, subtasks: newSubtasks }));
  };

  const handleConvertToTask = async (subtask, index) => {
    const subtaskTitle = (subtask?.title || subtask?.name || "").trim();
    if (!subtaskTitle) {
      toast({ title: "خطا", description: "عنوان زیرتسک نمی‌تواند خالی باشد", variant: "destructive" });
      return;
    }

    setSaving(true);
    try {
      const currentForm = formRef.current || form;
      const remainingSubtasks = normalizeSubtasks(currentForm.subtasks).filter((_, i) => i !== index);

      // 1. Create the new main task
      const projectFields = buildTaskProjectFields(
        getTaskProjectIds(currentForm),
        availableProjects,
        currentForm.project_name
      );
      const newTaskData = {
        title: subtaskTitle,
        ...projectFields,
        priority: currentForm.priority || "medium",
        status: "todo",
        assignees: Array.isArray(currentForm.assignees) ? [...currentForm.assignees] : [],
        assignee: currentForm.assignee || "",
        description: `تبدیل‌شده از زیرتسک در تسک: ${currentForm.title || "بدون عنوان"}`,
        tags: Array.isArray(currentForm.tags) ? [...currentForm.tags] : [],
        subtasks: [],
      };
      await studio.entities.Task.create(newTaskData);

      // 2. Update form subtasks
      const updatedForm = { ...currentForm, subtasks: remainingSubtasks };
      setForm(updatedForm);
      formRef.current = updatedForm;

      // If editing an existing task, persist to DB as well
      if (editTask?.id) {
        if (initialTaskRef.current) {
          initialTaskRef.current.subtasks = remainingSubtasks;
        }
        const data = { ...updatedForm, ...projectFields };
        await studio.entities.Task.update(editTask.id, data);
      }

      toast({
        title: "تبدیل به تسک اصلی انجام شد",
        description: `تسک جدید «${subtaskTitle}» با موفقیت ایجاد شد.`,
      });
      onSaved?.();
    } catch (err) {
      console.error("Failed to convert subtask to task:", err);
      toast({ title: "خطا در تبدیل زیرتسک", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleRecurringChange = (config) => {
    setForm({ ...form, recurring_config: config });
  };

  const toggleRecurring = (enabled) => {
    setForm((current) => ({
      ...current,
      recurring_config: enabled
        ? (current.recurring_config || { frequency: "weekly", day_of_week: 0 })
        : null,
    }));
  };

  const createProjectFromPicker = async () => {
    const name = projectInput.trim();
    if (!name || creatingProject) return;
    setCreatingProject(true);
    try {
      const project = await studio.entities.Project.create({
        name,
        description: "",
        color: "#FE5400",
        status: "active",
        priority: "medium",
        archived: false,
        manager: "",
        start_date: "",
        end_date: "",
        members: [],
      });
      const created = { ...project, name: project?.name || name };
      if (!created.id) throw new Error("شناسه پروژه از سرویس دریافت نشد.");
      const nextProjects = [...projects, ...createdProjects, created];
      setCreatedProjects((current) => [...current, created]);
      setForm((current) => {
        const nextIds = [...new Set([...getTaskProjectIds(current), String(created.id)])];
        return { ...current, ...buildTaskProjectFields(nextIds, nextProjects, current.project_name) };
      });
      setProjectInput("");
      setPropertyOpen("project", false);
      toast({ title: "پروژه ساخته شد" });
    } catch (error) {
      toast({ title: "ساخت پروژه انجام نشد", description: error?.message || "دوباره تلاش کنید.", variant: "destructive" });
    } finally {
      setCreatingProject(false);
    }
  };

  const handleSave = async () => {
    if (!form.title) return;
    setSaving(true);
    try {
      const allProjects = [...projects, ...createdProjects];
      const projectFields = buildTaskProjectFields(getTaskProjectIds(form), allProjects, form.project_name);
      const data = { ...form, ...projectFields };
      if (editTask?.id) {
        await studio.entities.Task.update(editTask.id, data);
      } else {
        await studio.entities.Task.create(data);
        try {
          localStorage.removeItem(TASK_DRAFT_KEY);
        } catch {}
      }
      toast({ title: editTask?.id ? "تسک بروزرسانی شد" : "تسک ثبت شد" });
      if (!editTask?.id) {
        setOpenProperty(null);
        setHasRestoredDraft(false);
      }
      onSaved();
      onClose();
      if (!editTask?.id) {
        setForm(createEmptyTaskForm());
        setAdvancedOpen(false);
        setTagInput("");
        setProjectInput("");
      }
    } catch (err) {
      console.error(err);
      toast({ title: "خطا", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const selectedAssignees = form.assignees || [];
  const availableProjects = [...projects, ...createdProjects];
  const selectedProjectIds = getTaskProjectIds(form);
  const selectedProjectChips = selectedProjectIds
    .map((id) => {
      const proj = availableProjects.find((p) => String(p.id) === String(id));
      return proj ? { id: String(proj.id), name: proj.name } : null;
    })
    .filter(Boolean);
  const selectedProjectNames = selectedProjectChips.length > 0
    ? selectedProjectChips.map((p) => p.name)
    : resolveProjectNames(selectedProjectIds, availableProjects, form.project_name);
  const removeProjectById = (projectId) => {
    const target = String(projectId);
    setForm((current) => {
      const updated = getTaskProjectIds(current).filter((id) => id !== target);
      return { ...current, ...buildTaskProjectFields(updated, availableProjects) };
    });
  };
  const selectedStatus = statusOptions.find((option) => option.value === form.status) || statusOptions[0];
  const selectedPriority = priorityOptions.find((option) => option.value === form.priority) || priorityOptions[1];
  const normalizedEmployees = [...new Map(
    [...employees]
      .filter((employee) => employee.name)
      .filter((employee) => !/امین\s+غلامی\s*\(ادمین\)/i.test(employee.name) && !/\(ادمین\)/i.test(employee.name))
      .map((employee) => [employee.name.normalize("NFKC").replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/\s+/g, " ").trim().toLocaleLowerCase("fa-IR"), employee])
  ).values()];
  const setPropertyOpen = (key, open) => setOpenProperty((current) => open ? key : current === key ? null : current);
  const selectedTags = Array.isArray(form.tags) ? form.tags : [];

  const setTags = (tags) => setForm((current) => ({ ...current, tags: [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))] }));
  const toggleTag = (tag) => setTags(selectedTags.includes(tag) ? selectedTags.filter((item) => item !== tag) : [...selectedTags, tag]);
  const close = () => {
    setOpenProperty(null);
    handleClose();
  };
  const addTag = async () => {
    const value = tagInput.trim();
    if (!value) return;
    setTags([...selectedTags, value]);
    setAvailableTags((current) => [...new Set([...current, value])]);
    setTagInput("");
    await persistNewTag(value);
  };

  return (
    <div
      aria-hidden={!isOpen}
      className={`fixed inset-0 z-50 items-center justify-center bg-black/50 p-3 ${isOpen ? "flex" : "hidden"}`}
      onPointerDown={(event) => { backdropPointerDown.current = event.target === event.currentTarget; }}
      onPointerUp={(event) => {
        const shouldClose = backdropPointerDown.current && event.target === event.currentTarget;
        backdropPointerDown.current = false;
        if (shouldClose) close();
      }}
      onPointerCancel={() => { backdropPointerDown.current = false; }}
    >
      <section dir="rtl" role="dialog" aria-modal="true" aria-labelledby="task-form-title" className="flex h-[min(calc(100dvh-1.5rem),52rem)] max-h-[min(calc(100dvh-1.5rem),52rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-overlay">
        <header className="flex items-center justify-between border-b border-border px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <FolderKanban className="h-4 w-4 shrink-0" />
            <span id="task-form-title" className="truncate font-medium text-foreground">{editTask?.id ? "ویرایش تسک" : "تسک جدید"}</span>
            {selectedProjectNames.length > 0 && (
              <>
                <span aria-hidden="true">›</span>
                <span className="max-w-52 truncate" title={selectedProjectNames.join("، ")}>
                  {selectedProjectNames.length === 1
                    ? selectedProjectNames[0]
                    : `${selectedProjectNames[0]} و ${selectedProjectNames.length - 1} پروژه دیگر`}
                </span>
              </>
            )}
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={close} aria-label="بستن پنجره"><X className="h-4 w-4" /></Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
          {hasRestoredDraft && (
            <div className="mb-4 flex items-center justify-between rounded-xl bg-amber-500/10 border border-amber-500/20 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-400">
              <span>پیش‌نویس ذخیره‌شده بازیابی شد</span>
              <button type="button" onClick={clearDraft} className="inline-flex items-center gap-1 font-medium hover:underline">
                <RotateCcw className="h-3.5 w-3.5" />
                پاک کردن پیش‌نویس
              </button>
            </div>
          )}
          <Input autoFocus dir="rtl" aria-label="عنوان تسک" placeholder="عنوان تسک" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} className="h-12 rounded-xl border border-border bg-background px-4 py-3 text-xl font-semibold shadow-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-primary/30 sm:text-2xl text-right" />
          <div className="mt-5">
            <div className="mb-2"><span className="text-xs text-muted-foreground">توضیحات</span></div>
            <textarea dir="rtl" aria-label="توضیحات تسک" value={form.description || ""} onChange={(event) => setForm({ ...form, description: event.target.value })} rows={8} placeholder="توضیحات را بنویسید…" className="min-h-52 w-full resize-y rounded-xl border border-border bg-background px-4 py-3 text-sm leading-7 text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-primary/30 text-right" />
          </div>

          {(selectedProjectChips.length > 0 || selectedTags.length > 0) && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {selectedProjectChips.map((proj) => (
                <span key={`proj-${proj.id}`} className="inline-flex items-center gap-1 rounded-md border border-primary/20 bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
                  <FolderKanban className="h-3 w-3 shrink-0" />
                  <span className="max-w-40 truncate">{proj.name}</span>
                  <button
                    type="button"
                    onClick={() => removeProjectById(proj.id)}
                    aria-label={`حذف پروژه ${proj.name}`}
                    className="rounded-sm hover:text-destructive"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {selectedTags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1 rounded-md bg-primary-subtle px-2 py-1 text-xs text-primary-subtle-foreground">
                  {tag}
                  <button type="button" onClick={() => toggleTag(tag)} aria-label={`حذف برچسب ${tag}`} className="rounded-sm hover:text-destructive">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="mt-6 border-t border-border pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <PropertyChip open={openProperty === "status"} onOpenChange={(open) => setPropertyOpen("status", open)} icon={selectedStatus.Icon} label="وضعیت" value={selectedStatus.label}>
                <Command dir="rtl"><CommandInput placeholder="جست‌وجوی وضعیت…" /><CommandList><CommandEmpty>وضعیتی پیدا نشد</CommandEmpty><CommandGroup>{statusOptions.map(({ value, label, Icon }) => <CommandItem key={value} value={label} onSelect={() => setForm((current) => ({ ...current, status: value }))}><Icon className="h-4 w-4 text-muted-foreground" /><span>{label}</span>{form.status === value && <Check className="ms-auto h-4 w-4 text-primary" />}</CommandItem>)}</CommandGroup></CommandList></Command>
              </PropertyChip>
              <PropertyChip open={openProperty === "priority"} onOpenChange={(open) => setPropertyOpen("priority", open)} icon={Flag} label="اولویت" value={selectedPriority.label}>
                <Command dir="rtl"><CommandInput placeholder="جست‌وجوی اولویت…" /><CommandList><CommandEmpty>اولویتی پیدا نشد</CommandEmpty><CommandGroup>{priorityOptions.map((option) => <CommandItem key={option.value} value={option.label} onSelect={() => setForm((current) => ({ ...current, priority: option.value }))}><Flag className="h-4 w-4 text-muted-foreground" /><span>{option.label}</span>{form.priority === option.value && <Check className="ms-auto h-4 w-4 text-primary" />}</CommandItem>)}</CommandGroup></CommandList></Command>
              </PropertyChip>
              <PropertyChip open={openProperty === "assignee"} onOpenChange={(open) => setPropertyOpen("assignee", open)} icon={UserRound} label="مسئول" value={selectedAssignees.length ? (selectedAssignees.length === 1 ? selectedAssignees[0] : `${selectedAssignees[0]} و ${selectedAssignees.length - 1} نفر`) : "بدون مسئول"}>
                <Command dir="rtl" filter={(value, search) => value.toLocaleLowerCase("fa-IR").includes(search.toLocaleLowerCase("fa-IR")) ? 1 : 0}><CommandInput placeholder="جست‌وجوی اعضا…" /><CommandList className="max-h-none overflow-visible">{membersLoading ? <div className="py-6 text-center text-sm text-muted-foreground">در حال بارگذاری اعضا…</div> : normalizedEmployees.length === 0 ? <div className="py-6 text-center text-sm text-muted-foreground">عضوی برای انتخاب در دسترس نیست</div> : <><CommandEmpty>عضوی با این عبارت پیدا نشد</CommandEmpty><CommandGroup>{normalizedEmployees.map((employee) => <CommandItem key={employee.id || employee.name} value={`${employee.name} ${employee.email || ""}`} onSelect={() => toggleAssignee(employee.name)}><span className="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-xs font-medium">{employee.name.slice(0, 1)}{employee.profile_image && <img src={employee.profile_image} alt="" className="absolute inset-0 h-full w-full object-cover" onError={(event) => { event.currentTarget.style.display = "none"; }} />}</span><span className="min-w-0 flex-1 truncate">{employee.name}</span>{selectedAssignees.includes(employee.name) && <Check className="h-4 w-4 text-primary" />}</CommandItem>)}</CommandGroup></>}</CommandList></Command>
              </PropertyChip>
              <PropertyChip open={openProperty === "project"} onOpenChange={(open) => setPropertyOpen("project", open)} icon={FolderKanban} label="پروژه(ها)" value={selectedProjectIds.length ? `${selectedProjectIds.length} پروژه` : "بدون پروژه"}>
                <div className="space-y-2 p-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={projectInput}
                      onChange={(event) => setProjectInput(event.target.value)}
                      placeholder="جست‌وجوی پروژه…"
                      className="flex-1 border border-input rounded-xl px-3 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                    <button
                      type="button"
                      onClick={() => setForm((current) => ({ ...current, project_ids: [], project_id: "", project_name: "" }))}
                      disabled={selectedProjectIds.length === 0}
                      className="text-xs text-destructive hover:text-red-600 underline"
                    >
                      پاک کردن همه
                    </button>
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-1">
                    {availableProjects
                      .filter((p) => !projectInput || p.name.toLocaleLowerCase("fa-IR").includes(projectInput.toLocaleLowerCase("fa-IR")))
                      .map((project) => {
                        const projectIdStr = String(project.id);
                        const checked = selectedProjectIds.includes(projectIdStr);
                        return (
                          <label
                            key={project.id}
                            onClick={(e) => { e.stopPropagation(); }}
                            className="flex items-center gap-2 w-full cursor-pointer select-none transition rounded-lg p-1.5 hover:bg-accent"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setForm((current) => {
                                  const existing = getTaskProjectIds(current);
                                  const updated = existing.includes(projectIdStr)
                                    ? existing.filter((id) => id !== projectIdStr)
                                    : [...existing, projectIdStr];
                                  return {
                                    ...current,
                                    ...buildTaskProjectFields(updated, availableProjects),
                                  };
                                });
                              }}
                              className="w-3.5 h-3.5 accent-primary cursor-pointer shrink-0"
                            />
                            <span className="min-w-0 flex-1 truncate">{project.name}</span>
                            {checked && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                          </label>
                        );
                      })}
                  </div>
                  {availableProjects.length === 0 && <p className="text-xs text-muted-foreground text-center py-2">پروژه‌ای ثبت نشده</p>}
                  <div className="border-t border-border pt-2">
                    <form onSubmit={(event) => { event.preventDefault(); createProjectFromPicker(); }} className="flex gap-2">
                      <Input value={projectInput} onChange={(event) => setProjectInput(event.target.value)} placeholder="نام پروژه جدید" className="flex-1 h-9 min-w-0" />
                      <Button type="submit" size="sm" disabled={!projectInput.trim() || creatingProject}>{creatingProject ? "در حال ساخت…" : "ساخت پروژه"}</Button>
                    </form>
                  </div>
                </div>
              </PropertyChip>
              <PropertyChip open={openProperty === "tags"} onOpenChange={(open) => setPropertyOpen("tags", open)} icon={Tag} label="برچسب" value={selectedTags.length ? `${selectedTags.length} برچسب` : "برچسب‌ها"}>
                <div className="space-y-2 p-2">
                  <form onSubmit={(event) => { event.preventDefault(); addTag(); }} className="flex items-center gap-2"><Input autoFocus value={tagInput} onChange={(event) => setTagInput(event.target.value)} placeholder="افزودن برچسب…" className="h-9" /><Button type="submit" size="icon" aria-label="افزودن برچسب" disabled={!tagInput.trim()}><Plus className="h-4 w-4" /></Button></form>
                  <p className="px-1 text-xs text-muted-foreground">پیشنهادها</p>
                  <div className="flex flex-wrap gap-1.5">{[...new Set([...availableTags, ...selectedTags])].map((tag) => <Button type="button" key={tag} variant={selectedTags.includes(tag) ? "secondary" : "outline"} size="sm" onClick={() => toggleTag(tag)} className="h-7 px-2 text-xs">{selectedTags.includes(tag) && <Check className="h-3 w-3" />}{tag}</Button>)}</div>
                </div>
              </PropertyChip>
              <PropertyChip open={openProperty === "dueDate"} onOpenChange={(open) => setPropertyOpen("dueDate", open)} icon={CalendarDays} label="موعد" value={form.due_date || "موعد سررسید"} contentClassName="w-80 overflow-visible p-3">
                <div className="space-y-3">
                  <div className="flex items-center justify-between border-b border-border pb-2">
                    <span className="text-xs font-semibold text-foreground">انتخاب تاریخ موعد سررسید</span>
                    {form.due_date && (
                      <button type="button" onClick={() => { setForm((current) => ({ ...current, due_date: "" })); setPropertyOpen("dueDate", false); }} className="text-xs text-destructive hover:underline">
                        پاک کردن
                      </button>
                    )}
                  </div>
                  <PersianDatePicker
                    value={form.due_date || ""}
                    onChange={(value) => {
                      if (value) {
                        setForm((current) => ({ ...current, due_date: value }));
                        setPropertyOpen("dueDate", false);
                      }
                    }}
                    placeholder="انتخاب تاریخ از تقویم"
                  />
                </div>
              </PropertyChip>
              <Button type="button" variant="ghost" size="sm" onClick={() => setAdvancedOpen((open) => !open)} className="h-8 px-2 text-muted-foreground"><MoreHorizontal className="h-4 w-4" />{advancedOpen ? "بستن تنظیمات" : "بیشتر"}</Button>
            </div>
          </div>

          {advancedOpen && <div className="mt-4 space-y-5 rounded-xl bg-muted/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!form.recurring_config} onChange={(event) => toggleRecurring(event.target.checked)} className="h-4 w-4 accent-primary" /><Repeat2 className="h-4 w-4 text-muted-foreground" />تسک تکراری</label>
              <label className="flex items-center gap-2 text-sm"><Clock3 className="h-4 w-4 text-muted-foreground" /><span>زمان صرف‌شده</span><Input type="number" step="0.5" min="0" value={form.time_spent || 0} onChange={(event) => setForm({ ...form, time_spent: Number(event.target.value) || 0 })} className="h-8 w-24" /><span className="text-muted-foreground">ساعت</span></label>
            </div>
            {showRecurring && <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs text-muted-foreground">تکرار<SelectControl value={form.recurring_config?.frequency || "weekly"} onChange={(event) => handleRecurringChange({ ...form.recurring_config, frequency: event.target.value })} className="w-full"><option value="daily">روزانه</option><option value="weekly">هفتگی</option><option value="monthly">ماهانه</option></SelectControl></label>
              {form.recurring_config?.frequency === "weekly" && <label className="space-y-1.5 text-xs text-muted-foreground">روز هفته<SelectControl value={form.recurring_config?.day_of_week ?? 0} onChange={(event) => handleRecurringChange({ ...form.recurring_config, day_of_week: Number(event.target.value) })} className="w-full"><option value={0}>یکشنبه</option><option value={1}>دوشنبه</option><option value={2}>سه‌شنبه</option><option value={3}>چهارشنبه</option><option value={4}>پنج‌شنبه</option><option value={5}>جمعه</option><option value={6}>شنبه</option></SelectControl></label>}
              {form.recurring_config?.frequency === "monthly" && <label className="space-y-1.5 text-xs text-muted-foreground">روز ماه<SelectControl value={form.recurring_config?.day_of_month || 1} onChange={(event) => handleRecurringChange({ ...form.recurring_config, day_of_month: Number(event.target.value) })} className="w-full">{[...Array(31)].map((_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}</SelectControl></label>}
            </div>}
            <div><h3 className="mb-2 flex items-center gap-2 text-sm font-medium"><ListChecks className="h-4 w-4 text-muted-foreground" />زیرتسک‌ها</h3><SubtaskList subtasks={form.subtasks || []} onChange={handleSubtaskChange} onConvertToTask={handleConvertToTask} /></div>
          </div>}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-card px-4 py-3 sm:px-6">
          <span />
          <Button type="button" onClick={handleSave} disabled={saving || !String(form.title || "").trim()} className="min-w-32">{saving ? "در حال ثبت…" : editTask?.id ? "ذخیره تغییرات" : "ثبت تسک"}</Button>
        </footer>
      </section>
    </div>
  );
}
