"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Inbox, Menu, Search, Settings, SquarePen, UserCheck } from "lucide-react";
import { useCompose } from "./ComposeProvider";

interface Props {
  sidebar: React.ReactNode;
  topBar: React.ReactNode;
  // Short label for the current view, shown in the phone app bar.
  title: string;
  scope: string;
  list: React.ReactNode | null;
  main: React.ReactNode;
}

// Responsive shell for the inbox.
// - Desktop (md+): [sidebar][search bar / [list][main]].
// - Phone: an app bar (menu, title, search), the list or the open thread, a
//   bottom tab bar and a floating compose button. The open thread brings its
//   own header with a back button, so the app bar and tabs step aside there.
export default function MobileShell({ sidebar, topBar, title, scope, list, main }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const pathname = usePathname();
  const searchKey = useSearchParams().toString();
  const compose = useCompose();

  // /inbox/[scope]/[threadId] => 3+ segments => thread is selected.
  const segments = pathname.split("/").filter(Boolean);
  const onThread = segments[0] === "inbox" && segments.length >= 3;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDrawerOpen(false);
  }, [pathname, searchKey]);

  const showCompose = scope !== "settings" && scope !== "help" && scope !== "contacts";

  return (
    <div className="flex h-[var(--app-h)] relative bg-white dark:bg-neutral-950">
      {drawerOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-neutral-950/30 backdrop-blur-[2px]"
          onClick={() => setDrawerOpen(false)}
          aria-hidden
        />
      )}

      <div
        className={`shrink-0 z-50 flex transition-transform duration-200 ease-out fixed inset-y-0 left-0 bg-neutral-50 dark:bg-neutral-900 md:static md:translate-x-0 ${
          drawerOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}
        style={{
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {sidebar}
      </div>

      <div className="flex flex-col flex-1 min-w-0">
        {/* Phone app bar */}
        <header
          aria-label="Top bar"
          className={`md:hidden shrink-0 bg-white/90 dark:bg-neutral-950/90 backdrop-blur ${
            onThread ? "hidden" : ""
          }`}
          style={{ paddingTop: "env(safe-area-inset-top)" }}
        >
          <div className="flex h-14 items-center gap-1 px-2">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation"
              className="grid h-11 w-11 place-items-center rounded-full text-neutral-700 dark:text-neutral-300 active:bg-neutral-100 dark:active:bg-neutral-900"
            >
              <Menu size={22} strokeWidth={1.75} />
            </button>
            <h1 className="flex-1 min-w-0 truncate text-[17px] font-semibold tracking-tight">
              {title}
            </h1>
            <Link
              href="/search"
              aria-label="Search mail"
              className="grid h-11 w-11 place-items-center rounded-full text-neutral-700 dark:text-neutral-300 active:bg-neutral-100 dark:active:bg-neutral-900"
            >
              <Search size={21} strokeWidth={1.75} />
            </Link>
          </div>
        </header>

        {/* Desktop search bar */}
        <div
          aria-label="Top bar"
          className="hidden md:block shrink-0 border-b border-neutral-200/80 dark:border-neutral-800"
        >
          {topBar}
        </div>

        <div className="flex flex-1 min-h-0">
          {list && (
            <section
              className={`w-full md:w-[380px] md:shrink-0 md:border-r md:border-neutral-200/80 md:dark:border-neutral-800 flex-col ${
                onThread ? "hidden md:flex" : "flex"
              }`}
            >
              {list}
            </section>
          )}
          <main
            className={`flex-1 flex-col overflow-hidden ${
              list ? (onThread ? "flex" : "hidden md:flex") : "flex"
            }`}
          >
            {main}
          </main>
        </div>

        {/* Phone tab bar */}
        {!onThread && (
          <nav
            aria-label="Sections"
            className="md:hidden shrink-0 border-t border-neutral-200/80 dark:border-neutral-800 bg-white/95 dark:bg-neutral-950/95 backdrop-blur"
            style={{ paddingBottom: "max(calc(env(safe-area-inset-bottom) - 14px), 0px)" }}
          >
            <div className="grid grid-cols-4">
              <Tab href="/inbox/all" label="Inbox" active={isMailTab(scope)} icon={Inbox} />
              <Tab href="/inbox/assigned" label="Assigned" active={scope === "assigned"} icon={UserCheck} />
              <Tab href="/search" label="Search" active={false} icon={Search} />
              <Tab href="/inbox/settings" label="Settings" active={scope === "settings"} icon={Settings} />
            </div>
          </nav>
        )}
      </div>

      {showCompose && !onThread && (
        <button
          type="button"
          data-action="compose"
          onClick={() => compose.open({ preferredScope: scope })}
          aria-label="Compose"
          className="md:hidden fixed right-4 z-30 flex h-14 items-center gap-2 rounded-2xl bg-[var(--color-brand)] pl-4 pr-5 text-[15px] font-medium text-white shadow-lg shadow-black/15 active:scale-[0.97] transition-transform"
          style={{ bottom: "calc(max(calc(env(safe-area-inset-bottom) - 14px), 0px) + 72px)" }}
        >
          <SquarePen size={20} strokeWidth={1.9} />
          Compose
        </button>
      )}
    </div>
  );
}

function Tab({
  href,
  label,
  active,
  icon: Icon,
}: {
  href: string;
  label: string;
  active: boolean;
  icon: typeof Inbox;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
        active
          ? "text-[var(--color-brand)]"
          : "text-neutral-500 dark:text-neutral-400 active:text-neutral-900 dark:active:text-neutral-100"
      }`}
    >
      <Icon size={22} strokeWidth={active ? 2 : 1.75} />
      {label}
    </Link>
  );
}

function isMailTab(scope: string): boolean {
  return !["assigned", "settings", "help", "contacts"].includes(scope);
}
