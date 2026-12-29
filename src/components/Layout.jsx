import { useState, useEffect, useMemo } from "react";
import { Outlet, NavLink, useLocation } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { ChevronDown, LayoutDashboard, Wallet, BarChart3, Calendar, Users, FolderKanban, ListTodo, Menu, Shield, LogOut, UserCircle, Sun, Moon, CalendarDays, Settings, AlertTriangle, X, RefreshCw, Send, Inbox, PanelRightClose, PanelRightOpen, BriefcaseBusiness, FileText, Key, Globe, BookOpen, Timer } from "chatcn-icons/duotone";
import { roleLabel } from "@/lib/roles";
import NotificationCenter from "@/components/NotificationCenter";
import { toast } from "@/components/ui/use-toast";
import { studio } from "@/api/studioClient";
import { canAccessModule } from "@/lib/permissions";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const SIDEBAR_STORAGE_KEY = "studio-sidebar-collapsed";
const LEGACY_SIDEBAR_STORAGE_KEY = "studio-sidebar-hidden";

const allNavItems = [
  { to: "/", label: "داشبورد", icon: LayoutDashboard, end: true, adminOnly: false, module: "dashboard" },
  { to: "/accounting", label: "حسابداری", icon: Wallet, adminOnly: true, module: "accounting" },
  { to: "/reports", label: "گزارش", icon: BarChart3, adminOnly: true, module: "reports" },
  { to: "/meetings", label: "جلسه", icon: Calendar, adminOnly: false, module: "meetings" },
  { to: "/tasks", label: "تسک", icon: ListTodo, adminOnly: false, module: "tasks" },
  { to: "/projects", label: "پروژه", icon: FolderKanban, adminOnly: false, module: "projects" },
  { to: "/time-tracker", label: "تایم‌ترکر", icon: Timer, adminOnly: false, module: "time-tracker" },
  { to: "/employees", label: "کارکنان", icon: Users, adminOnly: true, module: "employees" },
  { to: "/leave-requests", label: "مرخصی", icon: CalendarDays, adminOnly: false, module: "leave-requests" },
  { to: "/library", label: "کتابخانه", icon: BookOpen, adminOnly: false, module: "library" },
  { to: "/settings", label: "تنظیمات", icon: Settings, adminOnly: true, module: "settings" },
  { to: "/admin", label: "پنل ادمین", icon: Shield, adminOnly: true, module: "admin" },
  { to: "/website-messages", label: "پیام‌های سایت", icon: Inbox, adminOnly: true, module: "website-messages" },
  { to: "/site-content", label: "نمونه‌کارها", icon: BriefcaseBusiness, adminOnly: true, module: "site-content" },
  { to: "/blog-content", label: "مقالات بلاگ", icon: FileText, adminOnly: true, module: "blog-content" },
  { to: "/passwords", label: "رمز عبور", icon: Key, adminOnly: false, module: "passwords" },
  { to: "/documents", label: "اسناد", icon: FileText, adminOnly: false, module: "documents" },
];

const navGroups = [
  { label: "رموز و اسناد", icon: Key, routes: ["/passwords", "/documents"] },
  { label: "محتوا و وب‌سایت", icon: Globe, routes: ["/site-content", "/blog-content", "/website-messages"] },
  { label: "پروژه و برنامه‌ریزی", icon: FolderKanban, routes: ["/projects", "/tasks", "/meetings", "/time-tracker"] },
  { label: "مالی و گزارش‌ها", icon: Wallet, routes: ["/accounting", "/reports"] },
  { label: "مدیریت و تیم", icon: Users, routes: ["/employees", "/leave-requests", "/library", "/admin", "/settings"] },
];

function CollapsedGroupFlyout({ group, items, active, onNavigate }) {
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const GroupIcon = group.icon;

  return (
    <Popover open={flyoutOpen} onOpenChange={setFlyoutOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={group.label}
              aria-expanded={flyoutOpen}
              className={`mx-auto flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                active
                  ? "bg-primary/10 text-primary"
                  : flyoutOpen
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <GroupIcon className="h-5 w-5 shrink-0" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!flyoutOpen && (
          <TooltipContent side="left" sideOffset={8} dir="rtl">
            {group.label}
          </TooltipContent>
        )}
      </Tooltip>
      <PopoverContent
        side="left"
        align="start"
        sideOffset={10}
        dir="rtl"
        className="w-56 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg"
      >
        <div className="mb-1.5 border-b border-border px-2.5 pb-1.5 text-xs font-semibold text-muted-foreground">
          {group.label}
        </div>
        <div className="space-y-1">
          {items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => {
                setFlyoutOpen(false);
                onNavigate?.();
              }}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
                  isActive
                    ? "bg-primary text-primary-foreground"
                    : "text-foreground hover:bg-accent"
                }`
              }
            >
              <item.icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NavigationGroup({ group, items, pathname, expanded, onToggle, collapsed, onNavigate }) {
  const active = items.some((item) => pathname === item.to || pathname.startsWith(item.to + "/"));
  if (collapsed) {
    return <CollapsedGroupFlyout group={group} items={items} active={active} onNavigate={onNavigate} />;
  }
  const id = group.routes[0].slice(1);
  return (
    <div className="py-1">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={`nav-${id}`}
        onClick={onToggle}
        className={`flex w-full items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold whitespace-nowrap hover:bg-accent transition-colors ${
          active ? "text-primary" : "text-muted-foreground"
        }`}
      >
        <span className="truncate">{group.label}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>
      <div id={`nav-${id}`} hidden={!expanded} className="ms-3 space-y-1 border-s border-border ps-2">
        {items.map((item) => (
          <NavigationItem key={item.to} item={item} pathname={pathname} onNavigate={onNavigate} />
        ))}
      </div>
    </div>
  );
}

function NavigationItem({ item, pathname, collapsed = false, onNavigate }) {
  const isActive = item.end
    ? pathname === item.to
    : pathname === item.to || pathname.startsWith(item.to + "/");
  const link = (
    <NavLink
      to={item.to}
      end={item.end}
      onClick={onNavigate}
      aria-label={collapsed ? item.label : undefined}
      className={`flex items-center rounded-xl text-sm font-medium whitespace-nowrap transition-colors ${
        collapsed
          ? "h-11 w-11 shrink-0 justify-center px-0"
          : "w-full gap-3 px-4 py-3"
      } ${isActive ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-accent"}`}
    >
      <item.icon className="h-5 w-5 shrink-0" />
      {!collapsed && <span>{item.label}</span>}
    </NavLink>
  );

  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="left" sideOffset={8} dir="rtl">
        {item.label}
      </TooltipContent>
    </Tooltip>
  );
}

export default function Layout() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const stored = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored !== null) return stored === "true";
    return localStorage.getItem(LEGACY_SIDEBAR_STORAGE_KEY) === "true";
  });
  const { user, logout, isAdmin, isSuperadmin } = useAuth();
  const navItems = useMemo(
    () => allNavItems.filter((item) => canAccessModule(user, item.module)),
    [user]
  );

  const activeGroupLabel = useMemo(
    () =>
      navGroups.find((g) =>
        g.routes.some((r) => pathname === r || pathname.startsWith(r + "/"))
      )?.label ?? null,
    [pathname]
  );
  const [openGroup, setOpenGroup] = useState(activeGroupLabel);
  useEffect(() => {
    setOpenGroup(activeGroupLabel);
  }, [activeGroupLabel]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = (e) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const isCollapsed = sidebarCollapsed && isDesktop;

  const [darkMode, setDarkMode] = useState(() => {
    if (typeof window === "undefined") return false;
    const stored = localStorage.getItem("theme");
    if (stored) return stored === "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add("dark");
      localStorage.setItem("theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      localStorage.setItem("theme", "light");
    }
  }, [darkMode]);

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      localStorage.removeItem(LEGACY_SIDEBAR_STORAGE_KEY);
      return next;
    });
  };

  const handleLogout = () => {
    logout();
  };

  const handleResendVerification = async () => {
    setResendingVerification(true);
    try {
      await studio.auth.resendOtp(user.email);
      toast({
        title: "ایمیل تایید ارسال شد",
        description: "کد تایید به ایمیل شما ارسال شد. ایمیل خود را بررسی کنید.",
      });
    } catch (err) {
      toast({
        title: "خطا",
        description: err.message || "ارسال ایمیل تایید ناموفق بود",
        variant: "destructive",
      });
    } finally {
      setResendingVerification(false);
    }
  };

  const themeToggleLabel = darkMode ? "حالت روشن" : "حالت تاریک";
  const sidebarToggleLabel = sidebarCollapsed ? "باز کردن نوار کناری" : "جمع کردن نوار کناری";
  const userInitial = (user?.full_name || user?.email || "؟").charAt(0);

  return (
    <TooltipProvider delayDuration={150}>
      <div className="min-h-screen bg-background flex" dir="rtl">
        <aside
          className={`fixed lg:sticky lg:top-0 inset-y-0 start-0 z-50 h-[100dvh] w-72 shrink-0 overflow-hidden bg-card border-e border-border flex flex-col transition-all duration-300 shadow-xl lg:shadow-none ${
            open ? "translate-x-0" : "translate-x-full lg:translate-x-0"
          } ${sidebarCollapsed ? "lg:w-[72px]" : "lg:w-72"}`}
        >
          <div className={`shrink-0 border-b border-border ${isCollapsed ? "px-2 py-4" : "p-6"}`}>
            {isCollapsed ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="mx-auto flex h-11 w-11 items-center justify-center overflow-hidden rounded-2xl bg-black shadow-lg shadow-primary/20">
                    <img src="/flowsee.png" alt="فلوسی" className="h-7 w-7 object-contain" />
                  </div>
                </TooltipTrigger>
                <TooltipContent side="left" sideOffset={8} dir="rtl">
                  استودیو فلوسی
                </TooltipContent>
              </Tooltip>
            ) : (
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 shrink-0 rounded-2xl overflow-hidden flex items-center justify-center shadow-lg shadow-primary/20 bg-black">
                  <img src="/flowsee.png" alt="فلوسی" className="w-7 h-7 object-contain" />
                </div>
                <div className="min-w-0">
                  <h1 className="font-bold text-base leading-tight truncate">استودیو فلوسی</h1>
                  <p className="text-xs text-muted-foreground truncate">
                    {isSuperadmin ? "مدیرعامل" : isAdmin ? "پنل مدیریت" : "پورتال پرسنل"} • {roleLabel(user?.role)}
                  </p>
                </div>
              </div>
            )}
          </div>

          <nav
            className={`flex-1 min-h-0 overflow-y-auto overscroll-contain scrollbar-thin ${
              isCollapsed ? "flex flex-col items-center px-2 py-3 space-y-2" : "p-4 space-y-1"
            }`}
          >
            {navItems
              .filter((item) => item.to === "/")
              .map((item) => (
                <NavigationItem
                  key={item.to}
                  item={item}
                  pathname={pathname}
                  collapsed={isCollapsed}
                  onNavigate={() => setOpen(false)}
                />
              ))}
            {navGroups.map((group) => {
              const items = navItems.filter((item) => group.routes.includes(item.to));
              return items.length ? (
                <NavigationGroup
                  key={group.label}
                  group={group}
                  items={items}
                  pathname={pathname}
                  expanded={openGroup === group.label}
                  onToggle={() =>
                    setOpenGroup((curr) => (curr === group.label ? null : group.label))
                  }
                  collapsed={isCollapsed}
                  onNavigate={() => setOpen(false)}
                />
              ) : null;
            })}
          </nav>

          <div
            className={`shrink-0 border-t border-border ${
              isCollapsed ? "flex flex-col items-center px-2 py-3 space-y-2" : "p-4 space-y-2"
            }`}
          >
            {isCollapsed ? (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary cursor-default">
                      {userInitial}
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={8} dir="rtl">
                    <div className="text-start">
                      <p className="font-medium">{user?.full_name || "کاربر"}</p>
                      {user?.email && <p className="text-[11px] opacity-80">{user.email}</p>}
                    </div>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <NavLink
                      to="/profile"
                      onClick={() => setOpen(false)}
                      aria-label="پروفایل"
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                        pathname === "/profile" || pathname.startsWith("/profile/")
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      <UserCircle className="h-5 w-5 shrink-0" />
                    </NavLink>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={8} dir="rtl">
                    پروفایل
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleLogout}
                      aria-label="خروج"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                    >
                      <LogOut className="h-5 w-5 shrink-0" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={8} dir="rtl">
                    خروج
                  </TooltipContent>
                </Tooltip>
              </>
            ) : (
              <>
                <div className="flex items-center gap-3 px-2 py-1.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                    {userInitial}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{user?.full_name || "کاربر"}</p>
                    <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <NavLink
                    to="/profile"
                    onClick={() => setOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap transition-colors ${
                        isActive ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent"
                      }`
                    }
                  >
                    <UserCircle className="h-4 w-4 shrink-0" /> پروفایل
                  </NavLink>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  >
                    <LogOut className="h-4 w-4 shrink-0" /> خروج
                  </button>
                </div>
              </>
            )}
          </div>
        </aside>

        {open && <div className="fixed inset-0 bg-black/30 z-40 lg:hidden" onClick={() => setOpen(false)} />}

        <div className="flex-1 flex flex-col min-w-0">
          <header className="lg:hidden flex items-center justify-between p-4 bg-card border-b border-border sticky top-0 z-30">
            <span className="font-bold">استودیو فلوسی</span>
            <div className="flex items-center gap-1">
              <NotificationCenter />
              <button
                type="button"
                onClick={() => setDarkMode(!darkMode)}
                aria-label={themeToggleLabel}
                title={themeToggleLabel}
                className="p-2 rounded-lg hover:bg-accent"
              >
                {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>
              <button
                type="button"
                onClick={() => setOpen(true)}
                aria-label="باز کردن منو"
                title="باز کردن منو"
                className="p-2 rounded-lg hover:bg-accent"
              >
                <Menu className="w-6 h-6" />
              </button>
            </div>
          </header>
          <header className="hidden lg:flex lg:items-center lg:justify-between lg:p-4 lg:bg-card lg:border-b lg:border-border lg:sticky lg:top-0 lg:z-30">
            <span className="font-bold">استودیو فلوسی</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                className="p-2 rounded-lg hover:bg-accent"
                aria-label={sidebarToggleLabel}
                title={sidebarToggleLabel}
              >
                {sidebarCollapsed ? <PanelRightOpen className="w-5 h-5" /> : <PanelRightClose className="w-5 h-5" />}
              </button>
              <NotificationCenter />
              <button
                type="button"
                onClick={() => setDarkMode(!darkMode)}
                aria-label={themeToggleLabel}
                title={themeToggleLabel}
                className="p-2 rounded-lg hover:bg-accent"
              >
                {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>
            </div>
          </header>
          {user && !user.is_verified && !bannerDismissed && (
            <div className="bg-orange-50 dark:bg-orange-950/40 border-b border-orange-200 dark:border-orange-900 px-4 py-2.5 flex flex-wrap items-center gap-3">
              <AlertTriangle className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
              <p className="text-sm text-orange-800 dark:text-orange-300 flex-1 min-w-[180px]">
                ایمیل شما تایید نشده است. برای دسترسی کامل، لطفاً ایمیل خود را تایید کنید.
              </p>
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={resendingVerification}
                className="inline-flex items-center gap-1 text-xs font-medium text-orange-700 dark:text-orange-300 hover:underline disabled:text-muted-foreground disabled:no-underline whitespace-nowrap shrink-0"
              >
                {resendingVerification ? (
                  <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
                ) : (
                  <Send className="w-3 h-3 shrink-0" />
                )}
                ارسال مجدد
              </button>
              <button
                type="button"
                onClick={() => setBannerDismissed(true)}
                className="text-orange-500 hover:text-orange-700 dark:hover:text-orange-200 shrink-0"
                aria-label="بستن"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
          <main className="flex-1 p-4 lg:p-8 min-w-0">
            <Outlet />
          </main>
        </div>
      </div>
    </TooltipProvider>
  );
}
