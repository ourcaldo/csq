// ATTCos dashboard shell - clean CRM look matching the reference design.
// White sidebar (w-64) with grouped Phosphor-icon nav + ATTCos wordmark; top header
// with search, action icons, and an avatar menu (role + Keluar). Each page wraps
// its content with this shell; the title/description/actions render in a page
// header inside main, not the global header.
//
// Client-side: session user comes from useSession() (pages are SSR-guarded by
// withAuth, so a session always exists once mounted). Sidebar is static on md+
// and a togglable overlay on mobile.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import { useSession, signOut } from "next-auth/react";
import {
  ChartBar,
  ChatCircleDots,
  WhatsappLogo,
  Package,
  Stack,
  ShoppingCart,
  AddressBook,
  Tag,
  Books,
  Brain,
  Robot,
  SealCheck,
  ClockCounterClockwise,
  Gear,
  Users,
  Wallet,
  MagnifyingGlass,
  CaretDown,
  SignOut,
  List,
  Kanban,
  FlowArrow,
  Notepad,
  Megaphone,
  Lifebuoy,
  Target,
  SidebarSimple,
} from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";
import { Seo } from "@attcos/ui/components/seo";
import type { PlanFeature } from "@attcos/core/types/entitlements";
import type { PermissionKey } from "@attcos/core/lib/permissions-catalog";
import { useApi } from "@/hooks/use-api";
import {
  EntitlementsProvider,
  type EntitlementsView,
} from "@/components/dashboard/entitlements-context";
import { QuotaMenu } from "@/components/dashboard/quota-menu";
import { NotificationsProvider } from "@/components/dashboard/notifications/notifications-context";
import { NotificationBell } from "@/components/dashboard/notifications/notification-bell";
import { NotificationPrefsMenu } from "@/components/dashboard/notifications/notification-prefs-menu";

// The shell remounts on every route change, which recreates the nav and
// snaps it back to the top. Module scope survives client-side navigation, so
// the scroll position is remembered across pages.
let navScrollTop = 0;
// Same remount pattern as navScrollTop: cache the last entitlements payload
// so feature-gated nav entries do not flash in/out on every route change.
let cachedEntitlements: EntitlementsView | null = null;

type NavItem = {
  href: string;
  label: string;
  icon: ReactNode;
  feature?: PlanFeature;
  // PRD 29: the section's read permission - the nav hides what the role
  // cannot see. The page/API gates remain the real enforcement.
  permission?: PermissionKey;
};
type NavGroup = { label: string; items: NavItem[] };

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Utama",
    items: [
      { href: "/dashboard", label: "Ringkasan", icon: <ChartBar size={18} /> },
      { href: "/dashboard/inbox", label: "Percakapan", icon: <ChatCircleDots size={18} />, permission: "inbox.lihat" },
      { href: "/dashboard/tickets", label: "Tiket", icon: <Lifebuoy size={18} />, permission: "tiket.lihat" },
      { href: "/dashboard/campaigns", label: "Kampanye", icon: <Megaphone size={18} />, feature: "campaigns", permission: "kampanye.lihat" },
      { href: "/dashboard/templates", label: "Template Pesan", icon: <Notepad size={18} />, permission: "template.lihat" },
      { href: "/dashboard/saluran", label: "Saluran", icon: <WhatsappLogo size={18} />, permission: "saluran.lihat" },
      { href: "/dashboard/pipeline", label: "Manajemen Pipeline", icon: <Kanban size={18} />, feature: "pipeline", permission: "pipeline.lihat" },
      { href: "/dashboard/kpi", label: "KPI", icon: <Target size={18} />, permission: "kpi.lihat" },
    ],
  },
  {
    label: "Data Bisnis",
    items: [
      { href: "/dashboard/products", label: "Produk", icon: <Package size={18} />, permission: "produk.lihat" },
      { href: "/dashboard/inventory", label: "Inventaris", icon: <Stack size={18} />, permission: "inventaris.lihat" },
      { href: "/dashboard/orders", label: "Pesanan", icon: <ShoppingCart size={18} />, permission: "pesanan.lihat" },
      { href: "/dashboard/contacts", label: "Kontak", icon: <AddressBook size={18} />, permission: "kontak.lihat" },
      { href: "/dashboard/tags", label: "Tag", icon: <Tag size={18} />, permission: "tag.lihat" },
    ],
  },
  {
    label: "Pengetahuan",
    items: [
      { href: "/dashboard/knowledge", label: "Pengetahuan", icon: <Books size={18} />, permission: "pengetahuan.kelola" },
      { href: "/dashboard/memory", label: "Memori", icon: <Brain size={18} />, permission: "memori.lihat" },
    ],
  },
  {
    label: "Agent",
    items: [
      { href: "/dashboard/agents", label: "Agent", icon: <Robot size={18} />, permission: "agent.lihat" },
      { href: "/dashboard/scenarios", label: "Skenario", icon: <FlowArrow size={18} />, feature: "scenarios", permission: "skenario.lihat" },
      { href: "/dashboard/approvals", label: "Approval", icon: <SealCheck size={18} />, permission: "approval.lihat" },
      { href: "/dashboard/activity", label: "Aktivitas", icon: <ClockCounterClockwise size={18} />, permission: "aktivitas.lihat" },
    ],
  },
];

const NAV_BOTTOM: NavItem[] = [
  // Owner decision 2026-11-26: Pengaturan is visible to every member; the
  // settings pages render read-only without their write permissions.
  { href: "/dashboard/pengaturan", label: "Pengaturan", icon: <Gear size={18} /> },
];

type DashboardShellProps = {
  title: string;
  description?: string;
  actions?: ReactNode;
  /** Full-width content rendered below the title/actions row, inside the page
      header. Used for things like a mobile action dropdown that should span
      the header edge-to-edge. Ignored in flush mode. */
  headerExtra?: ReactNode;
  /** Flush mode: full-bleed content (no page header/padding). For the inbox. */
  flush?: boolean;
  children: ReactNode;
};

export function DashboardShell({ title, description, actions, headerExtra, flush, children }: DashboardShellProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const [navOpen, setNavOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // Restore the nav scroll before paint so the sidebar does not flash to top
  // on navigation (the module variable was saved by the previous instance).
  useLayoutEffect(() => {
    if (navRef.current) navRef.current.scrollTop = navScrollTop;
  }, []);

  // PRD 28 Part E: collapsible sidebar. Persisted per browser; collapsed
  // shows icon-only items with title tooltips.
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    setCollapsed(localStorage.getItem("attcos-sidebar-collapsed") === "1");
  }, []);
  function toggleCollapsed() {
    setCollapsed((v) => {
      localStorage.setItem("attcos-sidebar-collapsed", v ? "0" : "1");
      return !v;
    });
  }

  function isActive(href: string) {
    if (href === "/dashboard") return router.pathname === "/dashboard";
    return router.pathname === href || router.pathname.startsWith(href + "/");
  }

  // Close the avatar menu on outside click.
  useEffect(() => {
    if (!menuOpen) return;
    function onDocClick(e: MouseEvent) {
      if (menuRef.current && (!(e.target instanceof Node) || !menuRef.current.contains(e.target))) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [menuOpen]);

  const userName = session?.user?.name ?? session?.user?.email ?? "Pengguna";
  const userInitial = (session?.user?.name ?? session?.user?.email ?? "U").charAt(0).toUpperCase();

  // PRD 29: nav visibility follows the session's permission set (the page
  // and API gates remain the real enforcement).
  const hasPerm = (key?: PermissionKey) =>
    !key || !!session?.user?.isOwner || !!session?.user?.permissions?.includes(key);

  // Feature visibility follows the tenant's plan. While entitlements load we
  // reuse the cached payload across route changes; a plan without a feature
  // removes its entry. The page guard is the real gate.
  const { data: fetchedEntitlements } = useApi<EntitlementsView>(
    "/api/dashboard/entitlements"
  );
  const [entitlements, setEntitlements] = useState<EntitlementsView | null>(
    cachedEntitlements
  );
  useEffect(() => {
    if (!fetchedEntitlements) return;
    cachedEntitlements = fetchedEntitlements;
    setEntitlements(fetchedEntitlements);
  }, [fetchedEntitlements]);
  // Hide feature-gated entries until the tenant's entitlements are known;
  // showing them optimistically makes the nav flash then disappear.
  const canUse = (feature?: PlanFeature) =>
    !feature || (!!entitlements && entitlements.features.includes(feature));
  const navGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => canUse(item.feature) && hasPerm(item.permission)),
  })).filter((group) => group.items.length > 0);
  const bottomItems = NAV_BOTTOM.filter((item) => hasPerm(item.permission));

  return (
    <EntitlementsProvider value={entitlements ?? null}>
      {/* PRD 30: notifications provider wraps the whole shell so the bell
          and the Pengaturan > Umum row share one SSE/push subscription. */}
      <NotificationsProvider>
      <div className="flex h-screen overflow-hidden bg-slate-50 text-slate-800">
      {/* Document title + meta for this dashboard route. Auth-gated pages are
          noindex; the title prop becomes the browser-tab title ("… - ATTCos"). */}
      <Seo title={title} description={description} path={router.pathname} noindex />
      {/* Sidebar (PRD 28 Part E: collapsible - w-64 expanded, w-16 icon rail
          collapsed; persisted per browser via localStorage). Width animates
          smoothly; the expand/collapse control lives on the logo area in BOTH
          states (owner request 2026-11-21: hover the logo when collapsed to
          reveal it). */}
      <aside
        className={cn(
          "group fixed inset-y-0 left-0 z-40 flex shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-white transition-[width] duration-300 ease-in-out md:translate-x-0",
          collapsed ? "w-16" : "w-64",
          navOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {/* Logo + collapse toggle */}
        <div className={cn(
          "flex h-16 shrink-0 items-center gap-2 border-b border-slate-100",
          collapsed ? "justify-center px-2" : "px-6"
        )}>
          {/* Logo tile doubles as the expand button when collapsed: hover the
              rail (group-hover) and the tile's icon swaps to the expand arrow
              IN place - the control lives on the logo itself (owner request
              2026-11-21). */}
          <button
            onClick={collapsed ? toggleCollapsed : undefined}
            aria-label={collapsed ? "Lebarkan sidebar" : undefined}
            title={collapsed ? "Lebarkan sidebar" : undefined}
            className={cn(
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-green-600 text-white transition-colors",
              collapsed && "cursor-pointer hover:bg-green-700"
            )}
          >
            {collapsed ? (
              // Cross-fade: chat icon fades out, expand arrow fades in - both
              // stacked inside the same 8x8 tile.
              <span className="relative block h-5 w-5">
                <ChatCircleDots
                  size={20}
                  weight="fill"
                  className="absolute inset-0 transition-opacity duration-200 group-hover:opacity-0"
                />
                <SidebarSimple
                  size={20}
                  className="absolute inset-0 rotate-180 opacity-0 transition-opacity duration-200 group-hover:opacity-100"
                />
              </span>
            ) : (
              <ChatCircleDots size={20} weight="fill" />
            )}
          </button>
          {!collapsed && <span className="text-xl font-bold tracking-tight text-slate-900">ATTCos</span>}
          {!collapsed && (
            <button
              onClick={toggleCollapsed}
              aria-label="Sempitkan sidebar"
              title="Sempitkan sidebar"
              className="ml-auto rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            >
              <SidebarSimple size={16} />
            </button>
          )}
        </div>

        {/* Nav groups */}
        <nav
          ref={navRef}
          onScroll={(e) => {
            navScrollTop = e.currentTarget.scrollTop;
          }}
          className="scrollbar-slim flex-1 space-y-4 overflow-y-auto overflow-x-hidden py-4 px-3"
        >
          {navGroups.map((group) => (
            <div key={group.label}>
              {!collapsed && (
                <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {group.label}
                </p>
              )}
              <div className="space-y-0.5">
                {group.items.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setNavOpen(false)}
                    title={collapsed ? item.label : undefined}
                    className={cn(
                      "flex items-center rounded-lg text-sm transition-colors",
                      collapsed ? "justify-center px-0 py-2" : "gap-3 px-3 py-2",
                      isActive(item.href)
                        ? "nav-item-active"
                        : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    )}
                  >
                    <span className="shrink-0 text-slate-500">{item.icon}</span>
                    {/* Label fades with the width transition; overflow-hidden
                        on the aside clips it - no pop in/out. w-0/opacity-0
                        in rail mode so the icon stays centered. */}
                    <span
                      className={cn(
                        "truncate whitespace-nowrap transition-all duration-200",
                        collapsed ? "w-0 opacity-0" : "w-auto opacity-100"
                      )}
                      aria-hidden={collapsed}
                    >
                      {item.label}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>

        {/* Bottom actions */}
        <div className={cn("space-y-0.5 border-t border-slate-200 p-3", collapsed && "px-2")}>
          {bottomItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setNavOpen(false)}
              title={collapsed ? item.label : undefined}
              className={cn(
                "flex items-center rounded-lg text-sm transition-colors",
                collapsed ? "justify-center px-0 py-2" : "gap-3 px-3 py-2",
                isActive(item.href)
                  ? "nav-item-active"
                  : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              )}
            >
              <span className="shrink-0 text-slate-500">{item.icon}</span>
              <span
                className={cn(
                  "truncate whitespace-nowrap transition-all duration-200",
                  collapsed ? "w-0 opacity-0" : "w-auto opacity-100"
                )}
                aria-hidden={collapsed}
              >
                {item.label}
              </span>
            </Link>
          ))}
          {/* The bottom expand toggle is redundant with the logo-area one -
              removed so the rail stays clean. */}
        </div>
      </aside>

      {navOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
          onClick={() => setNavOpen(false)}
          aria-hidden
        />
      )}

      {/* Main - the content offset animates in lockstep with the sidebar
          width transition so the layout glides instead of snapping. */}
      <div className={cn(
        "flex min-w-0 flex-1 flex-col transition-[padding] duration-300 ease-in-out",
        collapsed ? "md:pl-16" : "md:pl-64"
      )}>
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 md:px-6">
          <button
            className="rounded-md p-2 text-slate-600 hover:bg-slate-100 md:hidden"
            onClick={() => setNavOpen(true)}
            aria-label="Buka menu"
          >
            <List size={20} />
          </button>

          {/* Search - hidden on mobile (decorative; no handler) to keep the
              header from overflowing on 360px. Visible from sm up. */}
          <div className="relative mx-2 hidden w-full max-w-xl sm:block">
            <MagnifyingGlass
              size={18}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="text"
              placeholder="Cari atau ketik perintah…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-10 pr-4 text-sm placeholder-slate-400 focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-200"
            />
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-3 md:gap-4">
            {!!session?.user?.isOwner && <QuotaMenu entitlements={entitlements ?? null} />}
            {/* PRD 30: live inbox notification bell (scope + permission). */}
            <NotificationBell />
            <div className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" />
            <div className="relative" ref={menuRef}>
              <button
                className="flex items-center gap-2 rounded-md p-1 hover:bg-slate-100"
                onClick={() => setMenuOpen((o) => !o)}
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-green-600 text-sm font-semibold text-white">
                  {userInitial}
                </div>
                <CaretDown size={14} className="hidden text-slate-400 sm:block" />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-12 z-50 w-56 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                  <div className="border-b border-slate-100 px-3 py-2">
                    <p className="truncate text-sm font-semibold text-slate-900">{userName}</p>
                    <p className="text-xs text-slate-500">
                      {session?.user?.isOwner ? "Pemilik" : "Staf"}
                    </p>
                  </div>
                  {/* PRD 30: personal browser-notification prefs, every role. */}
                  <NotificationPrefsMenu />
                  <button
                    className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    onClick={() => signOut({ callbackUrl: "/login" })}
                  >
                    <SignOut size={16} />
                    Keluar
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className={flush ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "scrollbar-slim flex-1 overflow-y-auto"}>
          {!flush && (
            <div className="border-b border-slate-200 bg-white px-4 py-4 md:px-6">
              {headerExtra ? (
                <div>
                  {/* Title + status badge locked on one row (no wrap), badge
                      top-right aligned with the title. Description and the
                      full-width dropdown sit on their own lines below. */}
                  <div className="flex items-center justify-between gap-4">
                    <h1 className="text-xl font-bold text-slate-900">{title}</h1>
                    {actions && <div className="flex shrink-0 items-center justify-end gap-2">{actions}</div>}
                  </div>
                  {description && (
                    <p className="mt-0.5 text-sm text-slate-500">{description}</p>
                  )}
                  <div className="mt-3">{headerExtra}</div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-y-3 gap-x-4">
                  <div className="min-w-0">
                    <h1 className="text-xl font-bold text-slate-900">{title}</h1>
                    {description && (
                      <p className="mt-0.5 text-sm text-slate-500">{description}</p>
                    )}
                  </div>
                  {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
                </div>
              )}
            </div>
          )}

          <div className={flush ? "flex min-h-0 flex-1 flex-col" : "p-4 md:p-6"}>
            {children}
          </div>
        </main>
      </div>
      </div>
      </NotificationsProvider>
    </EntitlementsProvider>
  );
}
