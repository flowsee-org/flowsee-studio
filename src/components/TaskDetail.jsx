import { useState, useEffect, useRef } from 'react';
import { studio } from '@/api/studioClient';
import { X, Clock, ArrowUpRight, MessageSquare, FileText, Tag, Plus, Check, Share2, Copy } from 'lucide-react';
import { useAuth } from '@/lib/AuthContext';
import SubtaskList from './SubtaskList';
import TaskComments from './TaskComments';
import PersianDatePicker from '@/components/PersianDatePicker';
import { loadTeamMembers, filterAssignees } from '@/lib/teamMembers';
import { toast } from '@/components/ui/use-toast';
import { formatPersianNumber as faNum } from '@/lib/number-format';
import { fetchAllTags, persistNewTag, subscribeToTags, getCachedTags } from '@/lib/tags';
import { normalizeSubtasks } from '@/lib/subtasks';

const priorityLabels = { low: 'کم', medium: 'متوسط', high: 'زیاد' };
const priorityColors = { low: 'bg-slate-100 text-slate-600', medium: 'bg-amber-100 text-amber-700', high: 'bg-red-100 text-red-700' };
const statusLabels = { todo: 'در انتظار', in_progress: 'در حال انجام', done: 'انجم شده' };
const statusColors = { todo: 'bg-slate-100 text-slate-600', in_progress: 'bg-blue-100 text-blue-700', done: 'bg-green-100 text-green-700' };

const getTimeAgo = (dateString) => {
  if (!dateString) return '';
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'همین الان';
  if (diffMins < 60) return `${faNum(diffMins)} دقیقه پیش`;
  if (diffHours < 24) return `${faNum(diffHours)} ساعت پیش`;
  if (diffDays < 7) return `${faNum(diffDays)} روز پیش`;
  return date.toLocaleDateString('fa-IR');
};

export default function TaskDetail({ task, onClose, onSaved, projects }) {
  const { user } = useAuth();
  const userName = user?.full_name || user?.email || '';
  const [employees, setEmployees] = useState([]);
  const [form, setForm] = useState(() => ({
    ...task,
    tags: Array.isArray(task?.tags) ? task.tags : [],
    subtasks: normalizeSubtasks(task?.subtasks),
  }));
  const formRef = useRef(form);
  formRef.current = form;
  const initialTaskRef = useRef({
    ...task,
    tags: Array.isArray(task?.tags) ? task.tags : [],
    subtasks: normalizeSubtasks(task?.subtasks),
  });
  const [activities, setActivities] = useState([]);
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState('details'); // details, comments, activity
  const [shareLink, setShareLink] = useState('');
  const [sharing, setSharing] = useState(false);
  const [availableTags, setAvailableTags] = useState(() => getCachedTags());
  const [newTagInput, setNewTagInput] = useState('');
  const [showTagPicker, setShowTagPicker] = useState(false);
  const backdropPointerDown = useRef(false);

  const isDirty = () => {
    const t = initialTaskRef.current || {};
    const f = formRef.current;
    if (!f) return false;
    return (
      f.title !== t.title ||
      f.description !== (t.description || '') ||
      f.project_id !== (t.project_id || '') ||
      f.status !== t.status ||
      f.priority !== t.priority ||
      f.due_date !== (t.due_date || '') ||
      f.time_spent !== (t.time_spent || 0) ||
      f.archived !== !!t.archived ||
      JSON.stringify(f.assignees || []) !== JSON.stringify(t.assignees || []) ||
      JSON.stringify(f.tags || []) !== JSON.stringify(t.tags || []) ||
      JSON.stringify(f.subtasks || []) !== JSON.stringify(t.subtasks || [])
    );
  };

  const handleClose = async () => {
    if (isDirty() && formRef.current.title?.trim() && !saving) {
      setSaving(true);
      try {
        const currentForm = formRef.current;
        const proj = projects.find((p) => p.id === currentForm.project_id);
        const data = { ...currentForm, project_name: proj?.name || currentForm.project_name || '' };
        await studio.entities.Task.update(task.id, data);
        toast({ title: 'تغییرات تسک ذخیره شد' });
        onSaved?.();
      } catch (err) {
        console.error('Auto-save on close error:', err);
        toast({ title: 'خطا در ذخیره خودکار تغییرات', description: err.message, variant: 'destructive' });
      } finally {
        setSaving(false);
      }
    }
    onClose();
  };

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') handleClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    fetchAllTags().then(setAvailableTags);
    return subscribeToTags(setAvailableTags);
  }, []);

  useEffect(() => {
    loadTeamMembers({ includeEmployees: user?.role === 'superadmin' }).then((members) => setEmployees(filterAssignees(members)));
    if (task) {
      const initialForm = {
        ...task,
        tags: Array.isArray(task?.tags) ? task.tags : [],
        subtasks: normalizeSubtasks(task?.subtasks),
      };
      setForm(initialForm);
      initialTaskRef.current = { ...initialForm };
      if (task.share_token) {
        setShareLink(`${window.location.origin}/tasks/shared/${task.share_token}`);
      }
    }
    setActivities([]);
    let cancelled = false;
    loadActivities(task, (items) => {
      if (!cancelled) setActivities(items);
    });
    return () => { cancelled = true; };
  }, [task?.id, user?.role]);

  const loadActivities = async (currentTask, commit) => {
    if (!currentTask?.id) return;
    try {
      // The hosted SDK can ignore the filter, so always enforce entity and id locally.
      const data = await studio.entities.ActivityLog.list('-created_date', 500);
      const taskId = String(currentTask.id);
      const projectId = String(currentTask.project_id ?? currentTask.project?.id ?? '');
      const normalizeType = (value) => String(value ?? '').trim().toLocaleLowerCase().replace(/s$/, '');
      const taskTitle = String(currentTask.title || '').trim().toLocaleLowerCase();
      const scopedActivities = data.filter((activity) => {
        const type = normalizeType(activity.entity_type ?? activity.entity ?? activity.resource_type);
        const entityId = String(activity.entity_id ?? activity.entityId ?? activity.record_id ?? activity.recordId ?? '');
        const relatedTaskId = String(activity.task_id ?? activity.taskId ?? '');
        const relatedProjectId = String(activity.project_id ?? activity.projectId ?? '');
        const details = String(activity.details ?? activity.description ?? '').toLocaleLowerCase();
        if (type === 'task') return entityId === taskId || relatedTaskId === taskId || (!entityId && !relatedTaskId && taskTitle.length >= 6 && details.includes(taskTitle));
        if (type === 'project' && projectId) return entityId === projectId || relatedProjectId === projectId;
        if (!type && !entityId && !relatedTaskId && !relatedProjectId && taskTitle.length >= 6) return details.includes(taskTitle);
        return false;
      });
      commit(scopedActivities.sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
    } catch (err) {
      console.error('Failed to load activities:', err);
      commit([]);
    }
  };

  const handleSave = async () => {
    if (!form.title) return;
    setSaving(true);
    try {
      const proj = projects.find((p) => p.id === form.project_id);
      const taskFields = { ...form };
      const data = { ...taskFields, project_name: proj?.name || form.project_name || '' };
      await studio.entities.Task.update(task.id, data);
      toast({ title: 'تسک بروزرسانی شد' });
      onSaved();
      onClose();
    } catch (err) {
      console.error(err);
      toast({ title: 'خطا', description: err.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const handleSubtaskChange = (newSubtasks) => {
    setForm((current) => ({ ...current, subtasks: newSubtasks }));
  };

  const copyLink = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: "لینک کپی شد", description: "لینک به اشتراک‌گذاری در کلیپ‌بورد کپی شد." });
    } catch {
      toast({ title: "کپی انجام نشد", description: "لطفاً لینک را به‌صورت دستی کپی کنید.", variant: "destructive" });
    }
  };

  const handleShare = async () => {
    if (form.share_token) {
      setShareLink(`${window.location.origin}/tasks/shared/${form.share_token}`);
      return;
    }
    setSharing(true);
    try {
      const token = Math.random().toString(36).slice(2, 14) + Math.random().toString(36).slice(2, 14);
      await studio.entities.Task.update(task.id, { share_token: token });
      setForm((current) => ({ ...current, share_token: token }));
      setShareLink(`${window.location.origin}/tasks/shared/${token}`);
      toast({ title: "لینک به‌اشتراک‌گذاری ساخت", description: "این لینک را با همکاران به‌اشتراک بگذارید." });
    } catch (err) {
      toast({ title: "ساخت لینک ناموفق بود", description: err.message, variant: "destructive" });
    } finally {
      setSharing(false);
    }
  };

  const handleConvertToTask = async (subtask, index) => {
    const subtaskTitle = (subtask?.title || subtask?.name || '').trim();
    if (!subtaskTitle) {
      toast({ title: 'خطا', description: 'عنوان زیرتسک نمی‌تواند خالی باشد', variant: 'destructive' });
      return;
    }

    setSaving(true);
    try {
      const currentForm = formRef.current || form;
      const remainingSubtasks = normalizeSubtasks(currentForm.subtasks).filter((_, i) => i !== index);

      // 1. Create the new main task
      const newTaskData = {
        title: subtaskTitle,
        project_id: currentForm.project_id || '',
        project_name: currentForm.project_name || '',
        priority: currentForm.priority || 'medium',
        status: 'todo',
        assignees: Array.isArray(currentForm.assignees) ? [...currentForm.assignees] : [],
        assignee: currentForm.assignee || '',
        description: `تبدیل‌شده از زیرتسک در تسک: ${currentForm.title}`,
        tags: Array.isArray(currentForm.tags) ? [...currentForm.tags] : [],
        subtasks: [],
      };
      await studio.entities.Task.create(newTaskData);

      // 2. Update current task without this subtask
      const updatedForm = { ...currentForm, subtasks: remainingSubtasks };
      setForm(updatedForm);
      formRef.current = updatedForm;
      if (initialTaskRef.current) {
        initialTaskRef.current.subtasks = remainingSubtasks;
      }

      const proj = projects.find((p) => p.id === updatedForm.project_id);
      const data = { ...updatedForm, project_name: proj?.name || updatedForm.project_name || '' };
      await studio.entities.Task.update(task.id, data);

      toast({
        title: 'تبدیل به تسک اصلی انجام شد',
        description: `تسک جدید «${subtaskTitle}» با موفقیت ایجاد شد.`,
      });
      onSaved?.();
    } catch (err) {
      console.error('Failed to convert subtask to task:', err);
      toast({ title: 'خطا در تبدیل زیرتسک', description: err.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const addTime = async (hours) => {
    const newTime = (form.time_spent || 0) + hours;
    setForm({ ...form, time_spent: newTime });
    try {
      await studio.entities.Task.update(task.id, { time_spent: newTime });
      toast({ title: `${faNum(hours)} ساعت اضافه شد` });
    } catch (err) {
      console.error(err);
    }
  };

  const selectedTags = Array.isArray(form.tags) ? form.tags : [];
  const setTags = (tags) => setForm((cur) => ({ ...cur, tags: [...new Set(tags.map((t) => t.trim()).filter(Boolean))] }));
  const toggleTag = (tag) => setTags(selectedTags.includes(tag) ? selectedTags.filter((t) => t !== tag) : [...selectedTags, tag]);
  const handleAddTag = async (e) => {
    e?.preventDefault?.();
    const val = newTagInput.trim();
    if (!val) return;
    setTags([...selectedTags, val]);
    setNewTagInput('');
    await persistNewTag(val);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onPointerDown={(event) => { backdropPointerDown.current = event.target === event.currentTarget; }}
      onPointerUp={(event) => {
        if (backdropPointerDown.current && event.target === event.currentTarget) handleClose();
        backdropPointerDown.current = false;
      }}
      onPointerCancel={() => { backdropPointerDown.current = false; }}
    >
      <div dir="rtl" className="flex h-[min(calc(100dvh-1.5rem),52rem)] max-h-[min(calc(100dvh-1.5rem),52rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-overlay text-right" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-border">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={`text-xs px-2 py-1 rounded-full ${statusColors[form?.status || task?.status] || statusColors.todo}`}>
              {statusLabels[form?.status || task?.status] || form?.status}
            </span>
            {task?.task_number && (
              <span className="text-xs text-muted-foreground bg-accent px-2 py-0.5 rounded-full font-mono">
                {task.task_number}
              </span>
            )}
            {(form?.priority || task?.priority) && (
              <span className={`text-xs px-2 py-1 rounded-full ${priorityColors[form?.priority || task?.priority]}`}>
                {priorityLabels[form?.priority || task?.priority]}
              </span>
            )}
            {selectedTags.map((tag) => (
              <span key={tag} className="inline-flex max-w-32 items-center gap-1 truncate rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
                {tag}
                <button type="button" onClick={() => toggleTag(tag)} className="rounded hover:text-destructive" aria-label={`حذف برچسب ${tag}`}>
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={handleShare} disabled={sharing} aria-label="اشتراک‌گذاری تسک" title="اشتراک‌گذاری تسک" className="p-2 rounded-lg hover:bg-accent transition-colors">
              {sharing ? <Share2 className="w-5 h-5 animate-spin" /> : <Share2 className="w-5 h-5" />}
            </button>
            <button onClick={handleClose} aria-label="بستن پنجره" className="p-2 hover:bg-accent rounded-lg">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {shareLink && (
          <div className="border-b border-border p-4 bg-amber-50">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-amber-800">لینک به‌اشتراک‌گذاری</span>
              <div className="flex-1 min-w-0">
                <input
                  type="text"
                  value={shareLink}
                  readOnly
                  dir="ltr"
                  className="w-full border border-input rounded-xl px-3 py-2 text-xs text-right bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
              <button
                onClick={() => copyLink(shareLink)}
                className="p-2 rounded-lg text-amber-600 hover:bg-amber-100 hover:text-amber-700 transition-colors"
                title="کپی لینک"
              >
                <Copy className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div className="border-b border-border">
          <nav className="flex -mb-px" aria-label="Tabs">
            {[
              { id: 'details', label: 'جزئیات', icon: FileText },
              { id: 'comments', label: 'نظرات', icon: MessageSquare, count: task?.comments_count || 0 },
              { id: 'activity', label: 'فعالیت', icon: ArrowUpRight },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
                  activeTab === tab.id
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <tab.icon className="w-4 h-4" />
                {tab.label}
                {tab.count && <span className="text-xs bg-primary/10 text-primary px-1.5 py-0.5 rounded-full">{faNum(tab.count)}</span>}
              </button>
            ))}
          </nav>
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {activeTab === 'details' && (
            <div className="space-y-4">
              <div>
                <label className="text-sm font-medium block mb-1.5">
                  عنوان تسک <span className="text-primary">*</span>
                </label>
                <input
                  type="text"
                  dir="rtl"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="w-full border border-input rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 text-right font-medium"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium block mb-1.5">پروژه(ها)</label>
                  <div className="border border-input rounded-xl p-2.5 bg-card max-h-40 overflow-y-auto space-y-1.5">
                    {projects.length === 0 && <p className="text-xs text-muted-foreground text-center py-2">پروژه‌ای ثبت نشده</p>}
                    {projects.map((p) => {
                      const checked = Array.isArray(form.project_ids) ? form.project_ids.includes(p.id) : String(form.project_id) === String(p.id);
                      return (
                        <label
                          key={p.id}
                          className="flex items-center gap-2 cursor-pointer select-none transition rounded-lg p-1 hover:bg-accent"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              const current = Array.isArray(form.project_ids) ? [...form.project_ids] : (form.project_id ? [form.project_id] : []);
                              const updated = current.includes(p.id)
                                ? current.filter((id) => id !== p.id)
                                : [...current, p.id];
                              const projNames = updated.map((id) => {
                                const pp = projects.find((pr) => String(pr.id) === String(id));
                                return pp ? pp.name : "";
                              }).filter(Boolean);
                              setForm((current) => ({
                                ...current,
                                project_ids: updated,
                                project_id: updated[0] || "",
                                project_name: projNames.join("، "),
                              }));
                            }}
                            className="w-3.5 h-3.5 accent-primary shrink-0"
                          />
                          <span className="truncate text-sm">{p.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1.5">وضعیت</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    <option value="todo">در انتظار</option>
                    <option value="in_progress">در حال انجام</option>
                    <option value="done">انجام شده</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium block mb-1.5">اولویت</label>
                  <select
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: e.target.value })}
                    className="w-full border border-input rounded-xl px-4 py-2.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    <option value="low">کم</option>
                    <option value="medium">متوسط</option>
                    <option value="high">زیاد</option>
                  </select>
                </div>
                <div>
                  <PersianDatePicker
                    label="ددلاین"
                    value={form.due_date || ''}
                    onChange={(val) => setForm({ ...form, due_date: val })}
                    placeholder="تاریخ سررسید"
                    closeOnSelect
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-medium flex items-center gap-1.5">
                    <Tag className="w-4 h-4 text-muted-foreground" />
                    برچسب‌ها
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowTagPicker(!showTagPicker)}
                    className="text-xs text-primary hover:underline"
                  >
                    {showTagPicker ? "بستن انتخابگر" : "+ مدیریت برچسب‌ها"}
                  </button>
                </div>
                {showTagPicker && (
                  <div className="p-3 mb-2 rounded-xl border border-border bg-accent/20 space-y-2.5">
                    <form onSubmit={handleAddTag} className="flex gap-2">
                      <input
                        type="text"
                        value={newTagInput}
                        onChange={(e) => setNewTagInput(e.target.value)}
                        placeholder="افزودن برچسب جدید…"
                        className="flex-1 border border-input rounded-xl px-3 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"
                      />
                      <button
                        type="submit"
                        disabled={!newTagInput.trim()}
                        className="bg-primary text-primary-foreground px-3 py-1.5 rounded-xl text-xs font-medium hover:opacity-90 disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5 inline ml-1" /> افزودن
                      </button>
                    </form>
                    <div className="flex flex-wrap gap-1.5">
                      {[...new Set([...availableTags, ...selectedTags])].map((tag) => {
                        const isChecked = selectedTags.includes(tag);
                        return (
                          <button
                            type="button"
                            key={tag}
                            onClick={() => toggleTag(tag)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                              isChecked
                                ? "bg-primary/10 border-primary text-primary"
                                : "bg-card border-border text-muted-foreground hover:bg-accent"
                            }`}
                          >
                            {isChecked && <Check className="w-3 h-3 text-primary" />}
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {!showTagPicker && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedTags.length === 0 ? (
                      <span className="text-xs text-muted-foreground">برچسبی انتخاب نشده است</span>
                    ) : (
                      selectedTags.map((tag) => (
                        <span key={tag} className="inline-flex items-center gap-1 rounded-lg bg-primary/10 border border-primary/20 px-2.5 py-1 text-xs text-primary font-medium">
                          {tag}
                          <button type="button" onClick={() => toggleTag(tag)} className="hover:text-destructive">
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="text-sm font-medium block mb-2">مسئولین</label>
                <div className="flex flex-wrap gap-2">
                  {employees.length === 0 && <p className="text-xs text-muted-foreground text-center py-3 w-full border border-dashed rounded-xl">کارمندی ثبت نشده</p>}
                  {employees.map((emp) => {
                    const isSelected = (form.assignees || []).includes(emp.name);
                    return (
                      <label
                        key={emp.id}
                        className={`inline-flex items-center gap-2 cursor-pointer rounded-xl border px-3 py-2 text-sm transition select-none ${
                          isSelected
                            ? "border-primary bg-primary/10 text-primary font-medium shadow-sm"
                            : "border-border bg-card hover:bg-accent/60 text-foreground"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {
                            const current = form.assignees || [];
                            const newAssignees = current.includes(emp.name)
                              ? current.filter((a) => a !== emp.name)
                              : [...current, emp.name];
                            setForm({ ...form, assignees: newAssignees, assignee: newAssignees[0] || userName });
                          }}
                          className="w-4 h-4 accent-primary rounded cursor-pointer"
                        />
                        <div className="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/15 text-xs font-bold text-primary">
                          {emp.name.charAt(0).toUpperCase()}
                          {emp.profile_image && (
                            <img
                              src={emp.profile_image}
                              alt=""
                              className="absolute inset-0 h-full w-full object-cover"
                              onError={(event) => { event.currentTarget.style.display = 'none'; }}
                            />
                          )}
                        </div>
                        <span className="truncate max-w-[130px]">{emp.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="text-sm font-medium block mb-1.5">ساعت کار</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={form.time_spent || 0}
                    onChange={(e) => setForm({ ...form, time_spent: Number(e.target.value) })}
                    className="w-24 border border-input rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                  <span className="text-sm text-muted-foreground">ساعت</span>
                  <div className="flex gap-1 ml-auto">
                    {[0.5, 1, 2, 4].map(h => (
                      <button
                        key={h}
                        onClick={() => addTime(h)}
                        className="text-xs bg-accent hover:bg-primary/10 text-muted-foreground hover:text-primary px-2 py-1 rounded-lg"
                      >
                        +{h}h
                      </button>
                    ))}
                  </div>
                </div>
                {form.time_spent && (
                  <p className="text-xs text-muted-foreground mt-1">مجموع ساعت کار: {form.time_spent} ساعت</p>
                )}
              </div>

              <div>
                <label className="text-sm font-medium block mb-1.5">زیرتسک‌ها</label>
                <SubtaskList
                  subtasks={form.subtasks || []}
                  onChange={handleSubtaskChange}
                  onConvertToTask={handleConvertToTask}
                />
              </div>

              <div>
                <label className="text-sm font-medium block mb-1.5">توضیحات</label>
                <textarea
                  value={form.description || ''}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  rows={8}
                  className="min-h-52 w-full resize-y rounded-xl border border-input px-4 py-3 text-sm leading-7 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
            </div>
          )}

          {activeTab === 'comments' && (
            <TaskComments taskId={task.id} />
          )}

          {activeTab === 'activity' && (
            <div className="space-y-3">
              {activities.length === 0 ? (
                <p className="text-center text-muted-foreground py-8 text-sm">هیچ فعالیتی ثبت نشده</p>
              ) : (
                activities.map((a) => (
                  <div key={a.id} className="flex items-start gap-3 p-3 rounded-xl bg-accent/50">
                    <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                      <Clock className="w-4 h-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm">{a.details}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {a.user_name} • {getTimeAgo(a.created_date)}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 border-t border-border bg-card p-4">
          <div className="flex gap-2">
            {task?.archived ? (
              <button onClick={() => setForm({ ...form, archived: false })} className="text-sm text-primary hover:underline">بازگرداندن از بایگانی</button>
            ) : (
              <button onClick={() => setForm({ ...form, archived: true })} className="text-sm text-muted-foreground hover:text-primary">بایگانی</button>
            )}
          </div>
          <button
            onClick={handleSave}
            disabled={saving}
            className="bg-primary text-primary-foreground px-6 py-2.5 rounded-xl font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {saving ? 'در حال ذخیره...' : 'ذخیره تغییرات'}
          </button>
        </div>
      </div>
    </div>
  );
}
