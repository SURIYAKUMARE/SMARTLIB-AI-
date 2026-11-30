"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ScanBarcode,
  BookOpen,
  Layers,
  FileSpreadsheet,
  Download,
  History,
  Wrench,
  BarChart3,
  Settings,
  Users,
  LogOut,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Wifi,
  WifiOff,
  RefreshCw,
  Library,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { useToast } from "@/components/ui/toast";
import type { Profile } from "@/types";

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { label: "Scan Book", href: "/scan", icon: ScanBarcode },
  { label: "All Books", href: "/books", icon: BookOpen },
  { label: "Bulk Entry", href: "/bulk-entry", icon: Layers },
  { label: "Excel Import", href: "/import", icon: FileSpreadsheet },
  { label: "Excel Export", href: "/export", icon: Download },
  { label: "Scan History", href: "/history", icon: History },
  { label: "Scanner Test", href: "/scanner-test", icon: Wrench },
  { label: "Reports", href: "/reports", icon: BarChart3 },
  { label: "Settings", href: "/settings", icon: Settings },
  { label: "User Management", href: "/users", icon: Users, adminOnly: true },
];

export function AppShell({
  user,
  configured,
  libraryName = "SmartLib AI",
  children,
}: {
  user: Profile | null;
  configured: boolean;
  libraryName?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { toast } = useToast();
  const { isOnline, pendingCount, isSyncing, syncNow } = useOnlineStatus();
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  React.useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  React.useEffect(() => {
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.adminOnly || user?.role === "administrator"
  );

  const handleLogout = async () => {
    const supabase = createSupabaseBrowserClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    router.push("/login");
    router.refresh();
  };

  const handleSync = async () => {
    const report = await syncNow();
    if (!report) {
      toast({
        title: "Offline",
        description: "Connect to the internet to synchronize queued books.",
        variant: "warning",
      });
      return;
    }
    toast({
      title: "Sync Complete",
      description: `${report.syncedCount} synced, ${report.conflictCount} conflicts, ${report.errorCount} errors.`,
      variant:
        report.conflictCount > 0 || report.errorCount > 0 ? "warning" : "success",
    });
    router.refresh();
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          "hidden lg:flex flex-col border-r border-slate-200 bg-white transition-all duration-200 sticky top-0 h-screen shrink-0",
          collapsed ? "w-[74px]" : "w-64"
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
          <Link href="/dashboard" className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#065F46] text-white shadow-xs">
              <Library className="h-5 w-5" />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <p className="truncate text-sm font-bold tracking-tight text-[#0F172A]">
                  SmartLib AI
                </p>
                <p className="truncate text-[11px] text-[#64748B]">{libraryName}</p>
              </div>
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                title={collapsed ? item.label : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
                  active
                    ? "bg-[#065F46] text-white shadow-xs"
                    : "text-[#64748B] hover:bg-slate-100 hover:text-[#0F172A]",
                  collapsed && "justify-center px-2"
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-3">
          {!collapsed && user && (
            <div className="mb-2.5 rounded-xl bg-slate-50 px-3 py-2">
              <p className="truncate text-xs font-semibold text-[#0F172A]">
                {user.full_name || user.email}
              </p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <Badge variant={user.role === "administrator" ? "default" : "secondary"}>
                  {user.role === "administrator" ? "Administrator" : "Librarian"}
                </Badge>
              </div>
            </div>
          )}
          <Button
            variant="ghost"
            onClick={handleLogout}
            className={cn(
              "w-full justify-start text-red-600 hover:bg-red-50 hover:text-red-700",
              collapsed && "justify-center px-2"
            )}
            title="Logout"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Logout</span>}
          </Button>
        </div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#065F46] text-white">
                  <Library className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">SmartLib AI</p>
                  <p className="text-[11px] text-[#64748B]">{libraryName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
                aria-label="Close navigation menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={cn(
                      "flex items-center gap-3 rounded-xl px-3.5 py-3 text-sm font-medium",
                      active
                        ? "bg-[#065F46] text-white"
                        : "text-[#64748B] hover:bg-slate-100 hover:text-[#0F172A]"
                    )}
                  >
                    <Icon className="h-5 w-5 shrink-0" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
            <div className="border-t border-slate-200 p-4">
              {user && (
                <div className="mb-3 text-xs text-[#64748B]">
                  Signed in as <strong className="text-[#0F172A]">{user.email}</strong> (
                  {user.role})
                </div>
              )}
              <Button
                variant="outline"
                onClick={handleLogout}
                className="w-full text-red-600 border-red-200 hover:bg-red-50"
              >
                <LogOut className="h-4 w-4" />
                Logout
              </Button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 backdrop-blur-xs px-4 lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-xl p-2 text-slate-600 hover:bg-slate-100 lg:hidden cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 lg:hidden">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#065F46] text-white">
                <Library className="h-4 w-4" />
              </div>
              <span className="font-bold text-sm text-[#0F172A]">SmartLib AI</span>
            </div>
            <div className="hidden lg:block min-w-0">
              <p className="text-xs font-medium text-[#64748B] truncate">
                {libraryName} · Smart Barcode & Accession Management
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {/* Online / Offline Status */}
            <div
              className={cn(
                "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium border",
                isOnline
                  ? "border-emerald-200 bg-emerald-50 text-[#065F46]"
                  : "border-amber-200 bg-amber-50 text-[#D97706]"
              )}
            >
              {isOnline ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{isOnline ? "Online" : "Offline"}</span>
            </div>

            {pendingCount > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={handleSync}
                disabled={!isOnline || isSyncing}
                className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", isSyncing && "animate-spin")} />
                <span>Sync ({pendingCount})</span>
              </Button>
            )}

            <Button asChild size="sm" className="hidden sm:inline-flex">
              <Link href="/scan">
                <ScanBarcode className="h-4 w-4" />
                <span>Scan Book</span>
              </Link>
            </Button>
          </div>
        </header>

        {!configured && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 lg:px-6">
            <strong>Database Configuration Required:</strong> Add{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5">NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{" "}
            in <code className="rounded bg-amber-100 px-1 py-0.5">.env.local</code> and apply{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5">
              supabase/migrations/001_initial_schema.sql
            </code>{" "}
            to enable authentication and persistent storage.
          </div>
        )}

        <main className="flex-1 p-4 pb-24 sm:p-6 lg:pb-8">{children}</main>

        {/* Mobile Bottom Quick Navigation */}
        <nav className="fixed bottom-0 left-0 right-0 z-30 flex items-center justify-around border-t border-slate-200 bg-white py-2 lg:hidden">
          {[
            { label: "Home", href: "/dashboard", icon: LayoutDashboard },
            { label: "Scan", href: "/scan", icon: ScanBarcode },
            { label: "Bulk", href: "/bulk-entry", icon: Layers },
            { label: "Books", href: "/books", icon: BookOpen },
            { label: "Export", href: "/export", icon: Download },
          ].map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-medium",
                  active ? "text-[#065F46]" : "text-[#64748B]"
                )}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
