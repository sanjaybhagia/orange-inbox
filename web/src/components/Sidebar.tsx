"use client";

import Link from "next/link";
import {
  Archive,
  AtSign,
  BellRing,
  CircleHelp,
  Clock,
  Send,
  Trash2,
  File,
  Inbox,
  LayoutTemplate,
  Mail,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Star,
  UserCheck,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { DomainRow, MailboxRow } from "@/lib/queries";
import type { SavedSearchRow } from "@/lib/saved-searches";
import { colorForSeed } from "./Avatar";
import ComposeButton from "./ComposeButton";

const COLLAPSED_COOKIE = "sidebar-collapsed";
const SMART_MAILBOXES_COOKIE = "smart-mailboxes-open";
const DOMAIN_EXPANDED_PREFIX = "sidebar-domain-expanded:";

// Read the persisted collapse state from the cookie on the client.
// Navigating to /inbox/contacts swaps the layout's
// SectionDrawerWrap between a Fragment and a context Provider, which
// changes the element type above this component and forces React to
// remount it. A plain useState(initialCollapsed) would then reset from
// the layout's *cached* RSC prop (captured at first load, before the
// user collapsed the rail) and the drawer would spring back open. By
// seeding from the live cookie we keep the user's choice across that
// remount. Returns null during SSR (no document) so the initializer
// falls back to the server-provided prop and hydration stays stable.
function readCollapsedCookie(): boolean | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${COLLAPSED_COOKIE}=([^;]*)`),
  );
  return match ? match[1] === "1" : null;
}

// MIME types used by the native HTML5 DnD payload. We carry only an opaque
// id string; the actual reorder logic reads it from React state, not from
// the DataTransfer object (the browser strips data on dragover in some
// engines). The MIME type tag is namespaced so we can ignore drops that
// originated outside the sidebar.
const DRAG_MIME_DOMAIN = "application/x-orange-domain-id";
const DRAG_MIME_MAILBOX = "application/x-orange-mailbox-id";

// Public shape of the drag-handlers bundle produced by useRowDrag, passed
// into row components so the row's <Link>/<div> can attach them. We type
// the event handlers loosely (HTMLElement) because they're shared across
// <Link>, <div>, and child elements with different concrete event types.
type RowDragHandler = (e: React.DragEvent<HTMLElement>) => void;
interface RowDrag {
  onDragStart: RowDragHandler;
  onDragOver: RowDragHandler;
  onDragLeave: RowDragHandler;
  onDrop: RowDragHandler;
  onDragEnd: RowDragHandler;
  // Tailwind classes for the row's visual state: "" most of the time,
  // "opacity-40" while this row is the one being dragged, or
  // "outline outline-2 outline-[var(--color-brand)]" while a compatible
  // drag is hovering over it.
  dragClass: string;
}

// Shared HTML5 DnD plumbing for both "drag a whole domain entry at the
// top level" and "drag a child mailbox within its expanded group".
//
// Each row has one of two `kind`s ("domain" or "mailbox") which doubles as
// a drop-compatibility filter — drops only fire when the dragged row's
// kind matches the drop target's kind. That stops users from accidentally
// dragging an alias out from under its domain header (which the data
// model doesn't support), and stops a domain row from landing inside
// another domain's child list.
//
// The DataTransfer payload also carries the row id, but we keep a
// matching React state copy because Safari and some Chromium versions
// strip the payload during `dragover` (only `drop` can read it). Without
// the React-side cache, we couldn't decide compatibility on hover, which
// in turn would break the drop-indicator highlight.
function useRowDrag(
  kind: "domain" | "mailbox",
  id: string,
  onMove: (fromId: string, toId: string) => void,
): RowDrag {
  const [isDragging, setIsDragging] = useState(false);
  const [isOver, setIsOver] = useState(false);
  const mime = kind === "domain" ? DRAG_MIME_DOMAIN : DRAG_MIME_MAILBOX;

  const onDragStart: RowDragHandler = e => {
    e.dataTransfer.setData(mime, id);
    e.dataTransfer.setData("text/plain", id);
    e.dataTransfer.effectAllowed = "move";
    // Stop the event from bubbling to an ancestor row (a child mailbox
    // sits inside an ExpandableDomainGroup which is itself draggable).
    // Without this, dragging an alias would pick up the whole domain.
    e.stopPropagation();
    setIsDragging(true);
  };

  const onDragOver: RowDragHandler = e => {
    // Reject drops from a different kind (mailbox vs domain). Without
    // this check, dropping a domain row onto a child mailbox would
    // silently no-op and look like a UI bug.
    if (!e.dataTransfer.types.includes(mime)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    e.stopPropagation();
    if (!isOver) setIsOver(true);
  };

  const onDragLeave: RowDragHandler = () => {
    if (isOver) setIsOver(false);
  };

  const onDrop: RowDragHandler = e => {
    if (!e.dataTransfer.types.includes(mime)) return;
    e.preventDefault();
    e.stopPropagation();
    const fromId = e.dataTransfer.getData(mime);
    setIsOver(false);
    if (fromId && fromId !== id) {
      onMove(fromId, id);
    }
  };

  const onDragEnd: RowDragHandler = () => {
    setIsDragging(false);
    setIsOver(false);
  };

  // Ghost the dragged row, outline the drop target. The outline is
  // applied at the wrapper level (not on the inner Link) so it works
  // for both the row-as-<Link> case and the group-as-<div> case.
  const dragClass = isDragging
    ? "opacity-40"
    : isOver
      ? "outline outline-2 -outline-offset-2 outline-[var(--color-brand)] rounded-md"
      : "";

  return { onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd, dragClass };
}

interface Props {
  domains: DomainRow[];
  mailboxes: MailboxRow[];
  scope: string;
  initialCollapsed?: boolean;
  isAdmin: boolean;
  savedSearches?: SavedSearchRow[];
  initialSmartOpen?: boolean;
  // "Assigned to me" badge (#27). Optional so existing call sites stay
  // compatible; defaults to 0 = no badge rendered.
  assignedCount?: number;
  // Context-aware drawer slot. When provided, this replaces the default
  // mail-nav block (All inboxes / Mailboxes / Layouts / Smart Mailboxes)
  // — the layout passes a section-specific body for
  // /inbox/contacts, /inbox/settings. Top (logo + Compose) and bottom
  // utility row stay constant either way so users can always switch
  // sections from the bottom row.
  sectionBody?: React.ReactNode;
}

export default function Sidebar({
  domains,
  mailboxes,
  scope,
  initialCollapsed = false,
  isAdmin,
  savedSearches = [],
  initialSmartOpen = true,
  assignedCount = 0,
  sectionBody,
}: Props) {
  const [collapsed, setCollapsed] = useState(
    () => readCollapsedCookie() ?? initialCollapsed,
  );
  const [smartOpen, setSmartOpen] = useState(initialSmartOpen);
  // Locally-mirrored mailbox order so drag-to-reorder (issue #52) can
  // optimistically update the sidebar before the PATCH lands. Server is
  // the source of truth, but we don't want to wait a round-trip for the
  // row to settle into its new spot.
  //
  // We resync whenever the prop changes (e.g. mailbox added/removed via
  // Settings) by comparing the prop reference against a stash. Updating
  // state during render — rather than via useEffect — is the React-19
  // recommended pattern for "derive state from props but allow it to
  // diverge": it avoids the cascading-renders lint and runs in the same
  // commit as the prop change instead of one render late.
  const [orderedMailboxes, setOrderedMailboxes] = useState<MailboxRow[]>(mailboxes);
  const [lastMailboxesRef, setLastMailboxesRef] = useState(mailboxes);
  if (lastMailboxesRef !== mailboxes) {
    setLastMailboxesRef(mailboxes);
    setOrderedMailboxes(mailboxes);
  }

  function toggleSmart() {
    const next = !smartOpen;
    setSmartOpen(next);
    document.cookie = `${SMART_MAILBOXES_COOKIE}=${next ? "1" : "0"};path=/;max-age=31536000;samesite=lax`;
  }

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${COLLAPSED_COOKIE}=${next ? "1" : "0"};path=/;max-age=31536000;samesite=lax`;
  }

  // Group mailboxes by domain so we can render single-mailbox domains as a flat
  // row and multi-mailbox domains as expandable groups. Domains with no
  // accessible mailboxes are dropped — admins should add a mailbox via Settings.
  //
  // Domain ordering follows the user-defined mailbox order (issue #52): a
  // domain's slot is the position of its first child in `orderedMailboxes`.
  // That way reordering the underlying mailbox array via drag-and-drop also
  // moves the domain header it belongs to, without us needing a parallel
  // "domain sort_order" column. Mailboxes inside a group preserve their
  // own relative order from the array.
  const { domainEntries, totalUnread } = useMemo(() => {
    const byDomain = new Map<string, MailboxRow[]>();
    const firstIndex = new Map<string, number>();
    orderedMailboxes.forEach((mb, idx) => {
      const list = byDomain.get(mb.domain_id) ?? [];
      list.push(mb);
      byDomain.set(mb.domain_id, list);
      if (!firstIndex.has(mb.domain_id)) firstIndex.set(mb.domain_id, idx);
    });

    const entries = domains
      .map(d => ({ domain: d, list: byDomain.get(d.id) ?? [] }))
      .filter(e => e.list.length > 0)
      .sort((a, b) => {
        const ai = firstIndex.get(a.domain.id) ?? Number.MAX_SAFE_INTEGER;
        const bi = firstIndex.get(b.domain.id) ?? Number.MAX_SAFE_INTEGER;
        return ai - bi;
      });

    const total = orderedMailboxes.reduce((sum, mb) => sum + (mb.unread_count ?? 0), 0);
    return { domainEntries: entries, totalUnread: total };
  }, [orderedMailboxes, domains]);

  // Persist the new order to the server. Fire-and-forget — the optimistic
  // local state has already moved the row; if the PATCH fails we log it
  // (and the next page load will resync from the server anyway).
  function persistOrder(next: MailboxRow[]) {
    const order = next.map(mb => mb.id);
    fetch("/api/me/mailbox-order", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order }),
    }).catch(err => {
      // Keep the optimistic UI; log so it shows up in devtools.
      console.error("mailbox-order PATCH failed", err);
    });
  }

  // Move a whole domain entry (and the mailboxes it contains) from one
  // position to another in the top-level domain list. Single-mailbox
  // domains move just one row; multi-mailbox domains move all their
  // children as a contiguous block, preserving their internal order.
  function moveDomain(fromDomainId: string, toDomainId: string) {
    if (fromDomainId === toDomainId) return;
    const groups = new Map<string, MailboxRow[]>();
    const order: string[] = [];
    for (const mb of orderedMailboxes) {
      if (!groups.has(mb.domain_id)) {
        groups.set(mb.domain_id, []);
        order.push(mb.domain_id);
      }
      groups.get(mb.domain_id)!.push(mb);
    }
    const fromIdx = order.indexOf(fromDomainId);
    const toIdx = order.indexOf(toDomainId);
    if (fromIdx < 0 || toIdx < 0) return;
    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, fromDomainId);
    const next = order.flatMap(id => groups.get(id) ?? []);
    setOrderedMailboxes(next);
    persistOrder(next);
  }

  // Move a single mailbox within its parent domain (intra-group drag).
  // Cross-domain drags are not supported — a mailbox belongs to its
  // domain, and rendering a mailbox under the wrong domain group would
  // be confusing.
  function moveMailboxWithinDomain(fromId: string, toId: string) {
    if (fromId === toId) return;
    const from = orderedMailboxes.find(mb => mb.id === fromId);
    const to = orderedMailboxes.find(mb => mb.id === toId);
    if (!from || !to || from.domain_id !== to.domain_id) return;
    const next = [...orderedMailboxes];
    const fromIdx = next.indexOf(from);
    next.splice(fromIdx, 1);
    const toIdx = next.indexOf(to);
    next.splice(toIdx, 0, from);
    setOrderedMailboxes(next);
    persistOrder(next);
  }

  return (
    <aside
      data-no-print
      className={`sidebar shrink-0 md:border-r border-neutral-200/80 dark:border-neutral-800 flex flex-col transition-[width] duration-150 ${
        collapsed ? "w-16" : "w-[288px] md:w-64"
      }`}
    >
      <div className={`h-14 px-3 flex items-center ${collapsed ? "justify-center" : "gap-2.5 pl-4"}`}>
        {!collapsed && (
          <>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-[var(--color-brand)] text-white">
              <Mail size={16} strokeWidth={2.25} />
            </span>
            <span className="text-[15px] font-semibold tracking-tight truncate">
              Orange Inbox
            </span>
          </>
        )}
        <button
          type="button"
          onClick={toggle}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          aria-controls="orange-sidebar-nav"
          className={`${
            collapsed ? "" : "ml-auto"
          } hidden md:grid h-9 w-9 place-items-center rounded-lg text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-neutral-100`}
        >
          {collapsed ? <PanelLeftOpen size={18} strokeWidth={1.75} /> : <PanelLeftClose size={18} strokeWidth={1.75} />}
        </button>
      </div>

      <div className={`hidden md:block pb-3 ${collapsed ? "px-2" : "px-3"}`}>
        <SectionPrimaryAction scope={scope} collapsed={collapsed} />
      </div>

      {/*
        Extra right-padding so the WebKit scrollbar doesn't overlap row content
        in the collapsed rail (the icons are nearly the column's full width).
      */}
      <nav
        id="orange-sidebar-nav"
        aria-label={sectionBody ? sectionLabel(scope) : "Mailboxes"}
        className={`flex-1 overflow-y-auto overflow-x-hidden pb-2 ${collapsed ? "px-1.5 pr-2.5" : "px-2"}`}
      >
        {sectionBody ? sectionBody : (
          <MailNavBody
            scope={scope}
            collapsed={collapsed}
            totalUnread={totalUnread}
            assignedCount={assignedCount}
            domainEntries={domainEntries}
            moveDomain={moveDomain}
            moveMailboxWithinDomain={moveMailboxWithinDomain}
            smartOpen={smartOpen}
            toggleSmart={toggleSmart}
            savedSearches={savedSearches}
          />
        )}
      </nav>


      {/*
        Settings + Help sit at the bottom of the drawer — common Gmail/Slack
        pattern, and an out-of-the-way home for things you only touch
        occasionally (mailbox access, signatures, labels, domains, install
        instructions, storage usage).
      */}
      <div className="border-t border-neutral-200 dark:border-neutral-800 p-2">
        <div
          className={
            collapsed
              ? "flex flex-col items-center gap-1"
              : "flex items-center justify-around"
          }
        >
          <UtilityIcon
            href="/inbox/all"
            label="Mail"
            active={isMailScope(scope)}
            icon={<Mail size={18} strokeWidth={1.75} />}
          />
          <UtilityIcon
            href="/inbox/contacts"
            label="Contacts"
            active={scope === "contacts"}
            icon={<Users size={18} strokeWidth={1.75} />}
          />
          <UtilityIcon
            href="/inbox/settings"
            label="Settings"
            active={scope === "settings"}
            icon={<Settings size={18} strokeWidth={1.75} />}
          />
          <UtilityIcon
            href="/inbox/help"
            label="Help"
            active={scope === "help"}
            icon={<CircleHelp size={18} strokeWidth={1.75} />}
          />
        </div>
      </div>
    </aside>
  );
}

// Scope-aware primary CTA. Mail scopes get the standard Compose button
// (which opens the global compose modal). Contacts dispatches
// a CustomEvent that the page's manager component listens for and uses
// to open its own create modal — that keeps modal state colocated with
// the form it controls. Settings has nothing to "create", so we render
// nothing there.
function SectionPrimaryAction({ scope, collapsed }: { scope: string; collapsed: boolean }) {
  if (scope === "contacts") {
    return (
      <SectionEventButton
        collapsed={collapsed}
        eventName="orange:contacts:new-contact"
        label="New contact"
      />
    );
  }
  if (scope === "settings" || scope === "help") {
    // Nothing meaningful to create from a Settings/Help drawer; suppress
    // the slot rather than render an inactive shell.
    return null;
  }
  return <ComposeButton scope={scope} collapsed={collapsed} />;
}

function SectionEventButton({
  collapsed,
  eventName,
  label,
}: {
  collapsed: boolean;
  eventName: string;
  label: string;
}) {
  function fire() {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(eventName));
  }
  if (collapsed) {
    return (
      <button
        type="button"
        onClick={fire}
        title={label}
        aria-label={label}
        className="w-full h-10 flex items-center justify-center rounded-md bg-[var(--color-brand)] text-white hover:brightness-95"
      >
        <Plus size={16} strokeWidth={2} />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={fire}
      className="w-full inline-flex items-center justify-center gap-1 rounded-md bg-[var(--color-brand)] px-3 py-2 text-sm font-medium text-white hover:brightness-95"
    >
      <Plus size={16} strokeWidth={2} /> {label}
    </button>
  );
}


function sectionLabel(scope: string): string {
  if (scope === "contacts") return "Contact filters";
  if (scope === "settings") return "Settings sections";
  if (scope === "help") return "Help sections";
  return "Section";
}

interface MailNavBodyProps {
  scope: string;
  collapsed: boolean;
  totalUnread: number;
  assignedCount: number;
  domainEntries: { domain: DomainRow; list: MailboxRow[] }[];
  moveDomain: (fromDomainId: string, toDomainId: string) => void;
  moveMailboxWithinDomain: (fromId: string, toId: string) => void;
  smartOpen: boolean;
  toggleSmart: () => void;
  savedSearches: SavedSearchRow[];
}

function MailNavBody({
  scope,
  collapsed,
  totalUnread,
  assignedCount,
  domainEntries,
  moveDomain,
  moveMailboxWithinDomain,
  smartOpen,
  toggleSmart,
  savedSearches,
}: MailNavBodyProps) {
  return (
    <>
      <SpecialLink
        href="/inbox/all"
        preload
        label="All inboxes"
        active={scope === "all"}
        icon={<Inbox size={18} strokeWidth={1.75} />}
        collapsed={collapsed}
        unreadCount={totalUnread}
      />
        <SpecialLink
          href="/inbox/starred"
          preload
          label="Starred"
          active={scope === "starred"}
          icon={<Star size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/followups"
          preload
          label="Follow-ups"
          active={scope === "followups"}
          icon={<BellRing size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/assigned"
          preload
          label="Assigned to me"
          active={scope === "assigned"}
          icon={<UserCheck size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
          unreadCount={assignedCount}
        />
        <div className="my-2 mx-3 border-t border-neutral-200 dark:border-neutral-800" />
        <SpecialLink
          href="/inbox/drafts"
          label="Drafts"
          active={scope === "drafts"}
          icon={<File size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/templates"
          label="Templates"
          active={scope === "templates"}
          icon={<LayoutTemplate size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/aliases"
          label="Aliases"
          active={scope === "aliases"}
          icon={<AtSign size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/sent"
          preload
          label="Sent"
          active={scope === "sent"}
          icon={<Send size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/scheduled"
          label="Scheduled"
          active={scope === "scheduled"}
          icon={<Clock size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/spam"
          preload
          label="Spam"
          active={scope === "spam"}
          icon={<ShieldAlert size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/archived"
          preload
          label="Archived"
          active={scope === "archived"}
          icon={<Archive size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />
        <SpecialLink
          href="/inbox/trash"
          preload
          label="Trash"
          active={scope === "trash"}
          icon={<Trash2 size={18} strokeWidth={1.75} />}
          collapsed={collapsed}
        />

        {!collapsed && domainEntries.length > 0 && (
          <div className="mt-6 mb-1.5 px-3 text-xs font-medium text-neutral-500">
            Projects
          </div>
        )}

        {domainEntries.map(({ domain, list }) => (
          <DomainEntry
            key={domain.id}
            domain={domain}
            mailboxes={list}
            scope={scope}
            collapsed={collapsed}
            onMoveDomain={moveDomain}
            onMoveMailbox={moveMailboxWithinDomain}
          />
        ))}

        <SmartMailboxes
          collapsed={collapsed}
          open={smartOpen}
          onToggle={toggleSmart}
          savedSearches={savedSearches}
        />
    </>
  );
}

function UtilityIcon({
  href,
  label,
  active,
  icon,
}: {
  href: string;
  label: string;
  active: boolean;
  icon: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      title={label}
      aria-label={label}
      className={`flex items-center justify-center w-9 h-9 rounded-md ${
        active
          ? "bg-[var(--color-brand)]/15 text-[var(--color-brand)]"
          : "text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60 hover:text-neutral-900 dark:hover:text-neutral-100"
      }`}
    >
      {icon}
    </Link>
  );
}

// A link to a mail view. Mail views are rendered per request, so by default
// the router fetches one only when its link is clicked, and the click waits
// on the server. This link has the router fetch the whole view as soon as the
// pointer (or a finger) reaches it, so that by the time the click lands the
// list is usually there and shows at once.
//
// Only the link under the pointer is fetched ahead. Fetching every link in
// the sidebar was tried: the router throws those copies away on every
// refresh, which this app does after each change, and fetches them all again.
function MailViewLink({
  onPointerEnter,
  onPointerLeave,
  onTouchStart,
  ...rest
}: React.ComponentProps<typeof Link>) {
  const [intent, setIntent] = useState(false);
  return (
    <Link
      {...rest}
      prefetch={intent ? true : undefined}
      onPointerEnter={e => {
        setIntent(true);
        onPointerEnter?.(e);
      }}
      onPointerLeave={e => {
        setIntent(false);
        onPointerLeave?.(e);
      }}
      onTouchStart={e => {
        setIntent(true);
        onTouchStart?.(e);
      }}
    />
  );
}

function SpecialLink({
  href,
  label,
  active,
  icon,
  collapsed,
  unreadCount,
  preload = false,
}: {
  href: string;
  label: string;
  active: boolean;
  icon: React.ReactNode;
  collapsed: boolean;
  unreadCount?: number;
  // A mail view: fetch it ahead of the click (see MailViewLink).
  preload?: boolean;
}) {
  const hasUnread = (unreadCount ?? 0) > 0;
  const NavLink = preload ? MailViewLink : Link;
  if (collapsed) {
    return (
      <NavLink
        href={href}
        title={hasUnread ? `${label} (${unreadCount} unread)` : label}
        aria-label={hasUnread ? `${label}, ${unreadCount} unread` : label}
        className={`relative flex items-center justify-center w-10 h-10 mx-auto my-0.5 rounded-md ${
          active
            ? "bg-[var(--color-brand)]/15 text-[var(--color-brand)]"
            : "text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
        }`}
      >
        {icon}
        {hasUnread && (
          <span
            aria-hidden
            className="absolute top-1 right-1 inline-block h-2 w-2 rounded-full bg-[var(--color-brand)]"
          />
        )}
      </NavLink>
    );
  }
  return (
    <NavLink
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 items-center gap-3 rounded-lg px-3 text-sm ${
        active
          ? "bg-[color-mix(in_srgb,var(--color-brand)_12%,transparent)] text-[var(--color-brand)] font-medium"
          : "text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
      }`}
    >
      <span className={`shrink-0 ${active ? "" : "text-neutral-500 dark:text-neutral-400"}`}>{icon}</span>
      <span className={`truncate flex-1 ${hasUnread && !active ? "font-semibold text-neutral-900 dark:text-neutral-100" : ""}`}>
        {label}
      </span>
      {hasUnread && <UnreadBadge count={unreadCount ?? 0} active={active} />}
    </NavLink>
  );
}

// Renders one domain's worth of sidebar entries.
//
// Single mailbox → render the mailbox row directly (no domain wrapper).
//
// Multiple mailboxes → render an expandable group: the header itself links to
// `/inbox/domain:<id>` (a unified view across the domain's mailboxes) and a
// chevron toggles the children. Expansion is persisted per domain in
// localStorage, and auto-opens when the active scope is one of its children.
function DomainEntry({
  domain,
  mailboxes,
  scope,
  collapsed,
  onMoveDomain,
  onMoveMailbox,
}: {
  domain: DomainRow;
  mailboxes: MailboxRow[];
  scope: string;
  collapsed: boolean;
  onMoveDomain: (fromDomainId: string, toDomainId: string) => void;
  onMoveMailbox: (fromMailboxId: string, toMailboxId: string) => void;
}) {
  const domainScope = `domain:${domain.id}`;
  const domainActive = scope === domainScope;
  const childActive = mailboxes.some(mb => mb.id === scope);
  const totalUnread = mailboxes.reduce((s, mb) => s + (mb.unread_count ?? 0), 0);
  const domainDrag = useRowDrag("domain", domain.id, onMoveDomain);

  if (mailboxes.length === 1) {
    // Single-mailbox domain: drag/drop is for the *whole entry*, not the
    // mailbox-within-a-group. We tag the drag with the domain MIME so
    // top-level rows only swap with other top-level rows (not children
    // of an expanded group). The mailbox row component itself doesn't
    // accept drops in this case — the wrapper handles them.
    return (
      <SidebarMailbox
        mb={mailboxes[0]}
        active={scope === mailboxes[0].id}
        collapsed={collapsed}
        drag={domainDrag}
      />
    );
  }

  if (collapsed) {
    // Collapsed sidebar: one icon per multi-mailbox domain (clickable to the
    // unified view). Drilling into individual mailboxes requires expanding.
    return (
      <MailViewLink
        href={`/inbox/${domainScope}`}
        title={domain.name}
        aria-label={domain.name}
        aria-current={domainActive ? "page" : undefined}
        className={`relative flex items-center justify-center w-10 h-10 mx-auto my-0.5 rounded-md ${
          domainActive || childActive
            ? "bg-[var(--color-brand)]/15"
            : "hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
        } ${domainDrag.dragClass}`}
        draggable
        onDragStart={domainDrag.onDragStart}
        onDragOver={domainDrag.onDragOver}
        onDragLeave={domainDrag.onDragLeave}
        onDrop={domainDrag.onDrop}
        onDragEnd={domainDrag.onDragEnd}
      >
        <DomainAvatar domain={domain} active={domainActive || childActive} />
        {totalUnread > 0 && (
          <span
            aria-hidden
            className="absolute top-1 right-1 inline-block h-2 w-2 rounded-full bg-[var(--color-brand)]"
          />
        )}
      </MailViewLink>
    );
  }

  return (
    <ExpandableDomainGroup
      domain={domain}
      mailboxes={mailboxes}
      scope={scope}
      domainScope={domainScope}
      domainActive={domainActive}
      childActive={childActive}
      totalUnread={totalUnread}
      domainDrag={domainDrag}
      onMoveMailbox={onMoveMailbox}
    />
  );
}

function ExpandableDomainGroup({
  domain,
  mailboxes,
  scope,
  domainScope,
  domainActive,
  childActive,
  totalUnread,
  domainDrag,
  onMoveMailbox,
}: {
  domain: DomainRow;
  mailboxes: MailboxRow[];
  scope: string;
  domainScope: string;
  domainActive: boolean;
  childActive: boolean;
  totalUnread: number;
  domainDrag: RowDrag;
  onMoveMailbox: (fromMailboxId: string, toMailboxId: string) => void;
}) {
  const storageKey = `${DOMAIN_EXPANDED_PREFIX}${domain.id}`;
  // Default expanded if a child is active (so users can see where they are).
  // Otherwise, defer to the persisted preference (read after mount).
  const [expanded, setExpanded] = useState(() => childActive);
  useEffect(() => {
    if (childActive) {
      setExpanded(true);
      return;
    }
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved === "1") setExpanded(true);
      else if (saved === "0") setExpanded(false);
    } catch {
      // localStorage may be unavailable (private mode / quota); keep default.
    }
  }, [storageKey, childActive]);

  function toggle(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setExpanded(prev => {
      const next = !prev;
      try {
        window.localStorage.setItem(storageKey, next ? "1" : "0");
      } catch {
        // best-effort
      }
      return next;
    });
  }

  return (
    <div
      className={`mt-1 ${domainDrag.dragClass}`}
      draggable
      onDragStart={domainDrag.onDragStart}
      onDragOver={domainDrag.onDragOver}
      onDragLeave={domainDrag.onDragLeave}
      onDrop={domainDrag.onDrop}
      onDragEnd={domainDrag.onDragEnd}
    >
      <div className="group flex items-stretch">
        <MailViewLink
          href={`/inbox/${domainScope}`}
          aria-current={domainActive ? "page" : undefined}
          className={`flex-1 flex h-10 items-center gap-3 rounded-lg px-3 text-sm min-w-0 ${
            domainActive
              ? "bg-[color-mix(in_srgb,var(--color-brand)_12%,transparent)] text-[var(--color-brand)] font-medium"
              : "text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
          }`}
        >
          <DomainAvatar domain={domain} active={domainActive} />
          <span className="truncate flex-1">{domain.name}</span>
          {totalUnread > 0 && <UnreadBadge count={totalUnread} active={domainActive} />}
        </MailViewLink>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          aria-label={expanded ? `Collapse ${domain.name}` : `Expand ${domain.name}`}
          className="ml-0.5 grid w-9 place-items-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
        >
          <ChevronToggle expanded={expanded} />
        </button>
      </div>
      {expanded && (
        <ul className="mt-0.5 space-y-0.5">
          {mailboxes.map(mb => (
            <ChildMailboxRow
              key={mb.id}
              mb={mb}
              active={scope === mb.id}
              onMoveMailbox={onMoveMailbox}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

// Wraps SidebarMailbox so each child gets its own `useRowDrag` hook —
// React requires hooks at a stable position, so we can't call the hook
// inside the parent's `.map`. The component is intentionally minimal;
// it exists purely to give each row an independent drag-state slot.
function ChildMailboxRow({
  mb,
  active,
  onMoveMailbox,
}: {
  mb: MailboxRow;
  active: boolean;
  onMoveMailbox: (fromMailboxId: string, toMailboxId: string) => void;
}) {
  const drag = useRowDrag("mailbox", mb.id, onMoveMailbox);
  return (
    <li>
      <SidebarMailbox mb={mb} active={active} collapsed={false} indent drag={drag} />
    </li>
  );
}

function SidebarMailbox({
  mb,
  active,
  collapsed,
  indent = false,
  drag,
}: {
  mb: MailboxRow;
  active: boolean;
  collapsed: boolean;
  indent?: boolean;
  drag?: RowDrag;
}) {
  const fullAddress = `${mb.local_part}@${mb.domain_name}`;
  const customName = mb.display_name?.trim();
  // Display-name preference order:
  //   - When a custom display_name is set, use it verbatim and keep the email
  //     in the tooltip (full disambiguation is one hover away).
  //   - Otherwise fall back to the address: indented children show
  //     `local@` since the domain header is right above them; top-level rows
  //     show the full `local@domain`.
  const fallback = indent
    ? mb.is_catch_all
      ? `${mb.local_part}@ (catch-all)`
      : `${mb.local_part}@`
    : mb.is_catch_all
      ? `${fullAddress} (catch-all)`
      : fullAddress;
  const label = customName || fallback;
  const tooltip = customName
    ? `${customName} — ${fullAddress}${mb.is_catch_all ? " (catch-all)" : ""}`
    : mb.is_catch_all
      ? `${fullAddress} (catch-all)`
      : fullAddress;
  const hasUnread = mb.unread_count > 0;
  const ariaLabel = hasUnread ? `${label}, ${mb.unread_count} unread` : label;
  const collapsedTitle = hasUnread ? `${tooltip} (${mb.unread_count} unread)` : tooltip;

  if (collapsed) {
    return (
      <MailViewLink
        href={`/inbox/${mb.id}`}
        title={collapsedTitle}
        aria-label={ariaLabel}
        aria-current={active ? "page" : undefined}
        draggable={drag ? true : undefined}
        onDragStart={drag?.onDragStart}
        onDragOver={drag?.onDragOver}
        onDragLeave={drag?.onDragLeave}
        onDrop={drag?.onDrop}
        onDragEnd={drag?.onDragEnd}
        className={`relative flex items-center justify-center w-10 h-10 mx-auto my-0.5 rounded-md ${
          active
            ? "bg-[var(--color-brand)]/15"
            : "hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
        } ${drag?.dragClass ?? ""}`}
      >
        <MailboxAvatar mb={mb} active={active} />
        {hasUnread && (
          <span
            aria-hidden
            className="absolute top-1 right-1 inline-block h-2 w-2 rounded-full bg-[var(--color-brand)]"
          />
        )}
      </MailViewLink>
    );
  }

  return (
    <MailViewLink
      href={`/inbox/${mb.id}`}
      aria-label={ariaLabel}
      aria-current={active ? "page" : undefined}
      title={tooltip}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragOver={drag?.onDragOver}
      onDragLeave={drag?.onDragLeave}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onDragEnd}
      className={`flex h-9 items-center gap-3 rounded-lg text-sm min-w-0 ${
        indent ? "pl-11 pr-3" : "px-3"
      } ${
        active
          ? "bg-[color-mix(in_srgb,var(--color-brand)_12%,transparent)] text-[var(--color-brand)] font-medium"
          : "text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
      } ${drag?.dragClass ?? ""}`}
    >
      {!indent && <MailboxAvatar mb={mb} active={active} />}
      <span
        className={`truncate flex-1 ${
          hasUnread && !active ? "font-semibold text-neutral-900 dark:text-neutral-100" : ""
        }`}
      >
        {label}
      </span>
      {mb.is_shared === 1 && (
        <span
          title={`${mb.member_count} members`}
          className="ml-1 shrink-0 text-xs text-neutral-500"
        >
          Shared
        </span>
      )}
      {hasUnread && <UnreadBadge count={mb.unread_count} active={active} />}
    </MailViewLink>
  );
}

// Pill-style unread count, modelled on LabelChip's chip styling so the sidebar
// stays visually consistent. Caps at 99+ to keep the chip from blowing out the
// row width on busy mailboxes.
function UnreadBadge({ count, active }: { count: number; active: boolean }) {
  const display = count > 99 ? "99+" : String(count);
  const tone = active
    ? "bg-[var(--color-brand)] text-white"
    : "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200";
  return (
    <span
      aria-hidden
      className={`ml-1 shrink-0 inline-flex items-center justify-center rounded-full px-1.5 py-px text-[10px] font-medium tabular-nums min-w-[18px] ${tone}`}
    >
      {display}
    </span>
  );
}

// Mailbox avatar: 2-letter chip seeded by domain so all mailboxes on the same
// domain share a tint, with the local-part initial in front to differentiate
// siblings (e.g. hello@example.com → "HE", support@example.com → "SE").
function MailboxAvatar({ mb }: { mb: MailboxRow; active?: boolean }) {
  return <ProjectMark name={mb.domain_name} />;
}

// Domain avatar (used for multi-mailbox domain headers): 2-letter chip seeded
// by domain so its colour matches its child mailboxes.
function DomainAvatar({ domain }: { domain: DomainRow; active?: boolean }) {
  return <ProjectMark name={domain.name} />;
}

// One-letter rounded tile per project, tinted from the domain so a project
// keeps the same colour everywhere in the drawer.
function ProjectMark({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className={`grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[11px] font-semibold ${colorForSeed(name)}`}
    >
      {(name[0] ?? "?").toUpperCase()}
    </span>
  );
}

function SmartMailboxes({
  collapsed,
  open,
  onToggle,
  savedSearches,
}: {
  collapsed: boolean;
  open: boolean;
  onToggle: () => void;
  savedSearches: SavedSearchRow[];
}) {
  if (collapsed) return null;

  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-1 px-3 pb-1.5 text-xs font-medium text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300"
      >
        <ChevronTwistyIcon open={open} />
        <span className="truncate">Saved searches</span>
      </button>
      {open && (
        savedSearches.length === 0 ? (
          <p className="px-3 py-1 text-xs text-neutral-500">
            Save a search to see it here
          </p>
        ) : (
          savedSearches.map(s => <SmartMailboxLink key={s.id} saved={s} />)
        )
      )}
    </div>
  );
}

function SmartMailboxLink({ saved }: { saved: SavedSearchRow }) {
  const href = `/search?q=${encodeURIComponent(saved.query)}`;
  return (
    <Link
      href={href}
      title={saved.query}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60"
    >
      <Search size={16} strokeWidth={1.75} className="text-neutral-400" />
      <span className="truncate flex-1">{saved.name}</span>
    </Link>
  );
}


function ChevronTwistyIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden
      className={`transition-transform ${open ? "rotate-90" : ""}`}
    >
      <path d="M5.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 1 1-1.06-1.06L8.94 8 5.22 4.28a.75.75 0 0 1 0-1.06Z" />
    </svg>
  );
}

function ChevronToggle({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden
      className={`transition-transform ${expanded ? "rotate-90" : ""}`}
    >
      <path d="M5.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 1 1-1.06-1.06L8.94 8 5.22 4.28a.75.75 0 0 1 0-1.06Z" />
    </svg>
  );
}



















// Treat "everything mail-related" as the active state for the Mail bottom-row
// icon: All inboxes, per-mailbox views, drafts/templates/scheduled/
// aliases and the unified domain views. The
// only scopes that *aren't* mail are the dedicated section pages.
function isMailScope(scope: string): boolean {
  if (
    scope === "settings" ||
    scope === "help" ||
    scope === "contacts" ||
    scope === "storage"
  ) {
    return false;
  }
  return true;
}

