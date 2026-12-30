"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ThreadListItem } from "@/lib/queries";
import { UNREAD_GROUP, formatThreadDate, senderLabel, threadGroupLabel } from "@/lib/format";
import { Archive, Check, ListChecks, MailOpen, RotateCcw, Star, Tag, Trash2, X } from "lucide-react";
import Avatar from "./Avatar";
import { useDismissedThreads } from "./DismissedThreadsProvider";
import EmptyState from "./EmptyState";
import LabelChip from "./LabelChip";
import { useActiveThreadId, useReader } from "./Reader";
import UndoToast from "./UndoToast";
import {
  isLocallyRead,
  prefetchBundles,
  reconcileLocallyRead,
  reconcileWithList,
  useLocallyReadVersion,
} from "@/lib/thread-store";

interface Props {
  threads: ThreadListItem[];
  scope: string;
  activeThreadId?: string;
  showDomain: boolean;
  // Date-group label for each thread, in list order, as worked out on the
  // server, and the server's clock at that moment. Used only for the first
  // render in the browser; see useHydrated.
  serverBuckets?: string[];
  serverNow?: number;
  // The server sent threads with unread mail first (the inbox views). They
  // are grouped under one "Unread" heading instead of by date.
  unreadFirst?: boolean;
}

// False while the server-rendered HTML is being taken over by React, true
// from then on. Dates depend on the reader's time zone and locale, which the
// server does not know, so anything date-based renders in a server-agreed
// form first and switches to local time once this turns true. Without that
// the first browser render disagrees with the HTML and React throws the
// whole page away and builds it again.
const subscribeNever = () => () => {};
function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
}

interface AppliableLabel {
  id: string;
  name: string;
  color: string | null;
}

const BULK_BTN =
  "grid h-11 w-11 md:h-9 md:w-9 shrink-0 place-items-center rounded-full text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-40";

const SWIPE_THRESHOLD_PX = 80;
const SWIPE_MAX_VERTICAL_PX = 30;
const SWIPE_UNDO_SECONDS = 5;

// sessionStorage key prefix for thread-list scroll memory. We key on the
// list's own path (scope, without any open thread) plus search, so each
// filtered view (e.g. ?view=quiet_humans) has its own remembered scroll
// position and opening a thread does not change the key.
const SCROLL_KEY_PREFIX = "orange-inbox:threadlist-scroll:";
const SCROLL_SAVE_DEBOUNCE_MS = 120;

// Threads loaded into memory as soon as the list arrives, from the top: a
// whole page of the list. Anything beyond is loaded as it scrolls near the
// viewport, or on hover/touch.
const EAGER_PRELOAD_ROWS = 100;
const PRELOAD_SCROLL_THROTTLE_MS = 150;

// Default cadence for follow-up (issue #26 + sub-day support via
// migration 0051). Kept in sync with listDueFollowups' defaultMinutes
// so the inline "Waiting N days" badge agrees with the server's
// "this thread is due" check.
const DEFAULT_FOLLOWUP_MINUTES = 4 * 1440;

export default function ThreadList({
  threads: serverThreads,
  scope,
  activeThreadId,
  showDomain,
  serverBuckets,
  serverNow,
  unreadFirst = false,
}: Props) {
  const router = useRouter();
  const hydrated = useHydrated();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const reader = useReader();
  const readerEnabled = reader.enabled;
  const readerThreadId = useActiveThreadId();
  // Re-render when a thread is opened so its row stops showing as unread.
  useLocallyReadVersion();

  // Opening an unread thread marks it read and refreshes the list, and in an
  // unread-first list the fresh order would drop that row out of the Unread
  // group while the person is still looking at it. So a thread opened from
  // the Unread group is held there, shown as read, until the reader is
  // closed or the list changes scope.
  const heldKey = `${scope}|${readerThreadId ?? ""}`;
  const [held, setHeld] = useState<{ key: string; scope: string; ids: ReadonlySet<string> }>(
    () => ({ key: "", scope, ids: new Set() }),
  );
  if (held.key !== heldKey) {
    // Adjusting state while rendering (not in an effect) so the held order is
    // in place before the refreshed list is ever painted.
    let ids: ReadonlySet<string> = new Set();
    if (unreadFirst && readerThreadId && held.scope === scope) {
      const opened = serverThreads.find(t => t.id === readerThreadId);
      ids =
        opened && opened.unread_count > 0 && !held.ids.has(opened.id)
          ? new Set([...held.ids, opened.id])
          : held.ids;
    } else if (unreadFirst && readerThreadId) {
      const opened = serverThreads.find(t => t.id === readerThreadId);
      if (opened && opened.unread_count > 0) ids = new Set([opened.id]);
    }
    setHeld({ key: heldKey, scope, ids });
  }
  const heldIds = held.key === heldKey ? held.ids : null;
  const rawThreads = useMemo(() => {
    if (!heldIds || heldIds.size === 0) return serverThreads;
    const inUnread = (t: ThreadListItem) => t.unread_count > 0 || heldIds.has(t.id);
    // Same order as the query, with held threads counted as unread. The sort
    // is stable, so rows the server already ordered keep their places.
    return [...serverThreads].sort(
      (a, b) =>
        b.pinned - a.pinned ||
        Number(inUnread(b)) - Number(inUnread(a)) ||
        b.last_message_at - a.last_message_at,
    );
  }, [serverThreads, heldIds]);

  // Keep the in-memory threads in step with the list. Cached copies that no
  // longer match their row are dropped, then the top of the list is loaded
  // so opening one of those threads needs no request.
  useEffect(() => {
    if (!readerEnabled) return;
    reconcileWithList(rawThreads, { inTrash: scope === "trash" });
    reconcileLocallyRead();
    prefetchBundles(rawThreads.slice(0, EAGER_PRELOAD_ROWS).map(t => t.id));
  }, [rawThreads, scope, readerEnabled]);
  // Optimistic-archive UX. We add a thread id to the shared dismissed set
  // the moment the user archives (or bulk-archives/deletes) so the row
  // disappears immediately instead of waiting on the server roundtrip and
  // router.refresh() cycle. The set is shared (DismissedThreadsProvider) so
  // the detail-pane Archive button in ThreadActions can dismiss too —
  // otherwise /inbox/all (which intentionally includes archived threads)
  // keeps showing the just-archived row until the user navigates away.
  // Single archive rolls back on failure; bulk actions surface the error
  // via the existing bulkError banner and leave the dismissal in place
  // (the user can reload to recover failed ids).
  const dismissed = useDismissedThreads();
  // Animated removal. A dismissed thread is NOT dropped from the DOM
  // immediately — it stays mounted and plays a collapse-and-fade exit (see
  // [data-thread-exit] in globals.css), then a per-row timer adds its id to
  // `removed`, which is the set that actually drops it from render. Timer-driven
  // (not animationend) so reduced-motion users — for whom the animation is
  // suppressed — still get the row removed after the same short beat.
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const onExited = useCallback((id: string) => {
    setRemoved(prev => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);
  const rawIdSet = useMemo(() => new Set(rawThreads.map(t => t.id)), [rawThreads]);
  // Self-heal `removed`: keep an id flagged removed only while it's still both
  // present in the server data AND dismissed. This resurrects a row when an
  // archive is undone (dismissed.restore flips it back) — without it the undo
  // would leave the row hidden forever — and prunes ids the server has since
  // dropped so the set can't grow unbounded across a session.
  useEffect(() => {
    // Reconciling local removal state against server data + the dismissed set
    // is a genuine external-sync effect; the functional updater no-ops (returns
    // prev) when nothing changed, so it can't cascade.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRemoved(prev => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (rawIdSet.has(id) && dismissed.isDismissed(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [rawIdSet, dismissed]);
  // What we actually render: server threads minus the fully-removed ones. This
  // still includes rows mid-exit (dismissed but not yet timed out) so they can
  // animate. Groups, the select-all header, and the empty-state check all key
  // off this so an exiting row keeps its place until the collapse finishes.
  const renderThreads = useMemo(
    () => rawThreads.filter(t => !removed.has(t.id)),
    [rawThreads, removed],
  );
  // Logical view (exiting rows excluded) — drives selection and counts so a row
  // on its way out can't be (de)selected or counted.
  const threads = useMemo(
    () =>
      dismissed.hasDismissed
        ? renderThreads.filter(t => !dismissed.isDismissed(t.id))
        : renderThreads,
    [renderThreads, dismissed],
  );
  // Clear optimistic dismissals when the user changes scope. The provider
  // persists across scope nav (it lives in the layout), so without this an
  // item archived from /inbox/all would still be hidden when the user
  // visits /inbox/archived where it legitimately belongs.
  const clearDismissed = dismissed.clear;
  useEffect(() => {
    clearDismissed();
    // Reset removal state alongside the dismissed set on scope change.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRemoved(new Set());
  }, [scope, clearDismissed]);

  // Scroll memory — the <ul> is the scroller. We persist its scrollTop to
  // sessionStorage keyed by the list's path+search so navigating into a
  // thread and back restores position without bleeding across mailboxes or
  // triage tabs.
  const listRef = useRef<HTMLUListElement>(null);
  // "/inbox/<scope>", with or without a thread open.
  const listPath = useMemo(() => pathname.split("/").slice(0, 3).join("/"), [pathname]);
  const threadOpen = pathname !== listPath;
  const scrollKey = useMemo(
    () => `${SCROLL_KEY_PREFIX}${listPath}?${searchParams.toString()}`,
    [listPath, searchParams],
  );

  // Restore on mount / whenever the scroll key changes (e.g. user toggles
  // triage tab, which swaps the scope filter and remounts threads), and on
  // coming back from a thread (on a phone the list is hidden meanwhile and
  // loses its position). Opening a thread leaves the list where it is.
  useEffect(() => {
    if (threadOpen) return;
    const el = listRef.current;
    if (!el) return;
    try {
      const raw = sessionStorage.getItem(scrollKey);
      const top = raw ? Number(raw) : 0;
      if (Number.isFinite(top) && top > 0) {
        el.scrollTop = top;
      } else {
        el.scrollTop = 0;
      }
    } catch {
      // sessionStorage may throw in private mode / quota — best effort only.
    }
  }, [scrollKey, threadOpen]);

  // Debounced save on scroll. We attach the listener via the effect (rather
  // than React's onScroll prop) so we can rebind cleanly when the key changes
  // and avoid React re-renders on every scroll tick.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function onScroll() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          // A hidden list (phone, thread open) reports 0; don't record that.
          if (el && el.offsetParent !== null) {
            sessionStorage.setItem(scrollKey, String(el.scrollTop));
          }
        } catch {
          // Ignore — see note above.
        }
      }, SCROLL_SAVE_DEBOUNCE_MS);
    }
    // A tap on a row right after a flick would otherwise beat the debounce
    // and leave an older position saved; record it before the row opens.
    function onClick() {
      try {
        if (el && el.offsetParent !== null) {
          sessionStorage.setItem(scrollKey, String(el.scrollTop));
        }
      } catch {
        // Ignore — see note above.
      }
    }
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("click", onClick, true);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("click", onClick, true);
      if (timer) clearTimeout(timer);
    };
  }, [scrollKey]);

  // Load threads into memory as they scroll near the viewport, so rows past
  // the eagerly loaded top of the list also open without a request.
  const hasRows = rawThreads.length > 0;
  useEffect(() => {
    if (!readerEnabled || !hasRows) return;
    const el = listRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function onScroll() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (!el) return;
        const view = el.getBoundingClientRect();
        if (view.height === 0) return;
        const ids: string[] = [];
        for (const row of el.querySelectorAll<HTMLElement>("li[data-thread-id]")) {
          const r = row.getBoundingClientRect();
          // The viewport plus one more screen below it.
          if (r.bottom >= view.top && r.top <= view.bottom + view.height) {
            const id = row.dataset.threadId;
            if (id) ids.push(id);
          }
        }
        prefetchBundles(ids);
      }, PRELOAD_SCROLL_THROTTLE_MS);
    }
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (timer) clearTimeout(timer);
    };
  }, [readerEnabled, hasRows]);

  const [rawSelected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const [availableLabels, setAvailableLabels] = useState<AppliableLabel[] | null>(null);
  const labelMenuRef = useRef<HTMLDivElement>(null);

  // Swipe-to-archive (mobile only). The toast key bumps each time so a fresh
  // mount happens per archive — UndoToast's countdown anchors on mount and
  // reusing a key would let an old timer run on a new archive.
  const [swipeUndo, setSwipeUndo] = useState<{
    threadId: string;
    key: number;
  } | null>(null);
  const swipeUndoSeq = useRef(0);

  // Filter the stored selection through the *current* thread set so a router
  // refresh that drops a row also drops it from selection — without needing
  // an effect to mutate state when threads change. Stale ids in `rawSelected`
  // get garbage-collected the next time the user actually edits selection.
  const threadIdSet = useMemo(() => new Set(threads.map(t => t.id)), [threads]);
  const selected = useMemo(() => {
    const next = new Set<string>();
    for (const id of rawSelected) if (threadIdSet.has(id)) next.add(id);
    return next;
  }, [rawSelected, threadIdSet]);

  // Close label popover on outside click.
  useEffect(() => {
    if (!labelMenuOpen) return;
    function onDown(e: MouseEvent) {
      if (labelMenuRef.current && !labelMenuRef.current.contains(e.target as Node)) {
        setLabelMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [labelMenuOpen]);

  // Last row toggled without Shift; Shift+click selects the range from it.
  const anchorRef = useRef<string | null>(null);

  function toggleOne(id: string, on: boolean, range = false) {
    const ids = threads.map(t => t.id);
    const from = range && anchorRef.current ? ids.indexOf(anchorRef.current) : -1;
    const to = ids.indexOf(id);
    if (!range || from < 0) anchorRef.current = id;
    setSelected(prev => {
      const next = new Set(prev);
      const span = from >= 0 && to >= 0
        ? ids.slice(Math.min(from, to), Math.max(from, to) + 1)
        : [id];
      for (const x of span) {
        if (on) next.add(x);
        else next.delete(x);
      }
      return next;
    });
  }

  const allSelected = threads.length > 0 && selected.size === threads.length;

  // Escape leaves selection mode.
  const hasSelection = selected.size > 0;
  useEffect(() => {
    if (!hasSelection) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setSelected(new Set());
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasSelection]);


  async function runBulk(action: (id: string) => Promise<Response>) {
    if (selected.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    setBulkError(null);
    const ids = Array.from(selected);
    try {
      const results = await Promise.all(ids.map(id => action(id).catch(() => null)));
      const failures = results.filter(r => !r || !r.ok).length;
      if (failures > 0) {
        setBulkError(
          failures === ids.length
            ? "All actions failed"
            : `${failures} of ${ids.length} failed`,
        );
      } else {
        setSelected(new Set());
      }
      router.refresh();
    } finally {
      setBulkBusy(false);
    }
  }

  function bulkArchive() {
    // Optimistically dismiss the selected ids so the rows vanish instantly.
    // runBulk's router.refresh() re-syncs from the server; any failures are
    // surfaced via the bulkError banner.
    const ids = Array.from(selected);
    dismissed.dismissMany(ids);
    void runBulk(id =>
      fetch(`/api/threads/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ archived: true }),
      }),
    );
  }

  // Outside Trash, Delete moves to Trash (recoverable, so no confirm). In
  // Trash it deletes forever.
  const inTrash = scope === "trash";
  function bulkDelete() {
    if (selected.size === 0 || bulkBusy) return;
    if (
      inTrash &&
      !confirm(`Delete ${selected.size} conversation${selected.size === 1 ? "" : "s"} forever? This can't be undone.`)
    ) {
      return;
    }
    const ids = Array.from(selected);
    dismissed.dismissMany(ids);
    void runBulk(id =>
      fetch(`/api/threads/${id}${inTrash ? "?permanent=1" : ""}`, { method: "DELETE" }),
    );
  }

  function bulkRestore() {
    const ids = Array.from(selected);
    dismissed.dismissMany(ids);
    void runBulk(id =>
      fetch(`/api/threads/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trashed: false }),
      }),
    );
  }

  function bulkMarkRead() {
    void runBulk(id =>
      fetch(`/api/threads/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ read: true }),
      }),
    );
  }

  async function openLabelMenu() {
    setLabelMenuOpen(true);
    if (availableLabels !== null) return;
    const res = await fetch("/api/labels");
    if (!res.ok) {
      setBulkError("Failed to load labels");
      return;
    }
    const body = (await res.json()) as { labels: AppliableLabel[] };
    setAvailableLabels(body.labels);
  }

  function bulkApplyLabel(labelId: string) {
    setLabelMenuOpen(false);
    void runBulk(id =>
      fetch(`/api/threads/${id}/labels`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label_id: labelId }),
      }),
    );
  }

  function archiveOneFromSwipe(threadId: string) {
    // Optimistically dismiss so the swipe-to-archive feels instant. Roll
    // back on failure since a single archive has a clear blast radius.
    dismissed.dismiss(threadId);
    void fetch(`/api/threads/${threadId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true }),
    }).then(res => {
      if (!res.ok) {
        dismissed.restore(threadId);
        setBulkError("Archive failed");
        return;
      }
      swipeUndoSeq.current += 1;
      setSwipeUndo({ threadId, key: swipeUndoSeq.current });
      router.refresh();
    });
  }

  async function undoSwipeArchive(threadId: string) {
    const res = await fetch(`/api/threads/${threadId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: false }),
    });
    setSwipeUndo(null);
    if (!res.ok) {
      setBulkError("Undo failed");
      return;
    }
    // Bring the row back into view; otherwise the optimistic dismiss from
    // archiveOneFromSwipe keeps it hidden client-side even though the
    // server has re-surfaced it.
    dismissed.restore(threadId);
    router.refresh();
  }


  // Group threads into contiguous date buckets. We iterate in arrival order
  // (the server already sorts by last_message_at desc) and emit a new group
  // each time the bucket label changes — this preserves overall ordering
  // even if a row's bucket doesn't strictly follow the server sort. A
  // stable `now` is captured on each render so all rows in this paint share
  // the same "today".
  const groups = useMemo(() => {
    const now = Date.now();
    const serverLabels =
      !hydrated && serverBuckets
        ? new Map(serverThreads.map((t, i) => [t.id, serverBuckets[i]]))
        : null;
    const out: { label: string; items: ThreadListItem[] }[] = [];
    // Group `renderThreads` (not the logical `threads`) so a row mid-exit keeps
    // its place in its date bucket while it collapses.
    for (const t of renderThreads) {
      const label =
        heldIds?.has(t.id) && !t.pinned
          ? UNREAD_GROUP
          : (serverLabels?.get(t.id) ?? threadGroupLabel(t, now, unreadFirst));
      const last = out[out.length - 1];
      if (last && last.label === label) {
        last.items.push(t);
      } else {
        out.push({ label, items: [t] });
      }
    }
    return out;
  }, [renderThreads, hydrated, serverBuckets, serverThreads, heldIds, unreadFirst]);

  // Rows are memoized so that opening a thread re-renders two of them (the
  // one left and the one entered) rather than the whole list. That needs the
  // callbacks they receive to keep their identity, so the rows get these
  // fixed wrappers, which call whatever the latest render defined.
  const rowHandlers = useRef({ toggleOne, archiveOneFromSwipe });
  useEffect(() => {
    rowHandlers.current = { toggleOne, archiveOneFromSwipe };
  });
  const onRowToggleSelect = useCallback(
    (id: string, on: boolean, range?: boolean) => rowHandlers.current.toggleOne(id, on, range),
    [],
  );
  const onRowSwipeArchive = useCallback(
    (id: string) => rowHandlers.current.archiveOneFromSwipe(id),
    [],
  );

  // Flat position of each rendered row, used to stagger the entrance animation.
  const orderIndex = useMemo(() => {
    const m = new Map<string, number>();
    renderThreads.forEach((t, i) => m.set(t.id, i));
    return m;
  }, [renderThreads]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {selected.size > 0 && (
        <div className="sticky top-0 z-20 flex h-14 items-center gap-1 md:gap-0.5 border-b border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-2">
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            disabled={bulkBusy}
            aria-label="Clear selection"
            className={BULK_BTN}
          >
            <X size={20} strokeWidth={1.75} />
          </button>
          <span className="flex-1 min-w-0 truncate whitespace-nowrap text-[15px] md:text-sm font-semibold tabular-nums">
            {selected.size} selected
          </span>
          <button
            type="button"
            onClick={() => setSelected(allSelected ? new Set() : new Set(threads.map(t => t.id)))}
            disabled={bulkBusy}
            aria-pressed={allSelected}
            aria-label={allSelected ? "Select none" : "Select all"}
            title={allSelected ? "Select none" : "Select all"}
            className={`${BULK_BTN} ${allSelected ? "text-[var(--color-brand)]" : ""}`}
          >
            <ListChecks size={20} strokeWidth={1.75} />
          </button>
          {inTrash ? (
            <button type="button" onClick={bulkRestore} disabled={bulkBusy} aria-label="Restore" title="Restore" className={BULK_BTN}>
              <RotateCcw size={20} strokeWidth={1.75} />
            </button>
          ) : (
          <>
          <button type="button" onClick={bulkArchive} disabled={bulkBusy} aria-label="Archive" title="Archive" className={BULK_BTN}>
            <Archive size={20} strokeWidth={1.75} />
          </button>
          <button type="button" onClick={bulkMarkRead} disabled={bulkBusy} aria-label="Mark as read" title="Mark as read" className={BULK_BTN}>
            <MailOpen size={20} strokeWidth={1.75} />
          </button>
          <div ref={labelMenuRef} className="relative">
            <button
              type="button"
              onClick={() => (labelMenuOpen ? setLabelMenuOpen(false) : void openLabelMenu())}
              disabled={bulkBusy}
              aria-label="Apply label"
              title="Apply label"
              className={BULK_BTN}
            >
              <Tag size={20} strokeWidth={1.75} />
            </button>
            {labelMenuOpen && (
              <div
                className="absolute right-0 top-full mt-1 z-30 w-56 max-h-64 overflow-y-auto rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl"
                role="menu"
              >
                {availableLabels === null && (
                  <div className="px-3 py-2 text-xs text-neutral-500">Loading…</div>
                )}
                {availableLabels && availableLabels.length === 0 && (
                  <div className="px-3 py-2 text-xs text-neutral-500">No labels yet.</div>
                )}
                {availableLabels && availableLabels.length > 0 && (
                  <ul className="py-1">
                    {availableLabels.map(l => (
                      <li key={l.id}>
                        <button
                          type="button"
                          onClick={() => bulkApplyLabel(l.id)}
                          className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900"
                        >
                          <span
                            aria-hidden
                            className="inline-block w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: l.color ?? "#9ca3af" }}
                          />
                          <span className="truncate">{l.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          </>
          )}
          <button
            type="button"
            onClick={bulkDelete}
            disabled={bulkBusy}
            aria-label={inTrash ? "Delete forever" : "Move to Trash"}
            title={inTrash ? "Delete forever" : "Move to Trash"}
            className={`${BULK_BTN} text-red-600 dark:text-red-400`}
          >
            <Trash2 size={20} strokeWidth={1.75} />
          </button>
        </div>
      )}

      {bulkError && (
        <div className="px-3 py-1.5 text-xs text-red-600 bg-red-50 dark:bg-red-950/30 border-b border-red-200 dark:border-red-900/40">
          {bulkError}
        </div>
      )}

      {renderThreads.length === 0 ? (
        <EmptyState
          // The unified inbox reaching empty gets the celebratory inbox_zero
          // treatment; per-mailbox empties keep the quiet neutral styling.
          variant={scope === "all" ? "inbox_zero" : "inbox"}
        />
      ) : (
        <ul
          ref={listRef}
          className="flex-1 overflow-y-auto overscroll-contain pb-28 md:pb-4"
        >
          {groups.map((group, groupIndex) => (
            // Fragment-grouped so the sticky header <li> and row <li>s remain
            // direct children of the outer <ul> (valid HTML, divide-y still
            // applies between rows). A label can come up twice (pinned
            // threads sit above the rest under their own dates), hence the
            // index in the key.
            <Fragment key={`${groupIndex}:${group.label}`}>
              <li
                role="separator"
                aria-label={group.label}
                // top-0 inside the scrolling <ul>; z-10 so headers sit above
                // row content but below the bulk-action bar (z-20).
                className="sticky top-0 z-10 px-5 pt-4 pb-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400 bg-white/95 dark:bg-neutral-950/95 backdrop-blur"
              >
                {group.label}
              </li>
              {group.items.map(t => (
                <ThreadRow
                  key={t.id}
                  thread={t}
                  scope={scope}
                  showDomain={showDomain}
                  isActive={(activeThreadId ?? readerThreadId) === t.id}
                  readHere={isLocallyRead(t.id)}
                  localTime={hydrated}
                  serverNow={serverNow}
                  isSelected={selected.has(t.id)}
                  selectionMode={selected.size > 0}
                  isExiting={dismissed.isDismissed(t.id)}
                  enterIndex={orderIndex.get(t.id) ?? 0}
                  onExited={onExited}
                  onToggleSelect={onRowToggleSelect}
                  onSwipeArchive={onRowSwipeArchive}
                />
              ))}
            </Fragment>
          ))}
        </ul>
      )}

      {swipeUndo && (
        <UndoToast
          key={`swipe-archive-${swipeUndo.key}`}
          message="Conversation archived"
          delaySeconds={SWIPE_UNDO_SECONDS}
          onUndo={() => undoSwipeArchive(swipeUndo.threadId)}
          onDismiss={() => setSwipeUndo(null)}
        />
      )}
    </div>
  );
}

// Exit timing. Slightly longer than the [data-thread-exit] CSS animation
// (150ms) so the collapse visually finishes before the row unmounts. Drives
// removal even under prefers-reduced-motion, where the animation is suppressed.
const EXIT_REMOVE_MS = 170;
// Entrance stagger. Each row's delay = index * STEP, capped at MAX_STEPS so a
// long list reveals over ~0.25s rather than rippling indefinitely.
const ENTER_STEP_MS = 18;
const ENTER_MAX_STEPS = 14;

interface ThreadRowProps {
  thread: ThreadListItem;
  scope: string;
  showDomain: boolean;
  isActive: boolean;
  // Opened in this session, before the server has confirmed it as read.
  readHere: boolean;
  // False for the first render in the browser, when dates must match the
  // server's HTML: the row then shows no date and measures against the
  // server's clock.
  localTime: boolean;
  serverNow?: number;
  isSelected: boolean;
  selectionMode: boolean;
  // True once the thread is optimistically dismissed (archived/deleted). The
  // row stays mounted to play its collapse animation; `onExited` then drops it.
  isExiting: boolean;
  // Flat position in the list, used to stagger the entrance animation.
  enterIndex: number;
  onExited: (id: string) => void;
  onToggleSelect: (id: string, on: boolean, range?: boolean) => void;
  onSwipeArchive: (id: string) => void;
}

// Hold this long on a row (touch) to start selecting. iOS never fires
// contextmenu on links, so long-press needs its own timer.
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

const ThreadRow = memo(function ThreadRow({
  thread: t,
  scope,
  showDomain,
  isActive,
  readHere,
  localTime,
  serverNow,
  isSelected,
  selectionMode,
  isExiting,
  enterIndex,
  onExited,
  onToggleSelect,
  onSwipeArchive,
}: ThreadRowProps) {
  const reader = useReader();
  // Once exiting, schedule the actual removal. Timer-based (not animationend)
  // so reduced-motion users — whose collapse animation is suppressed — still
  // get the row dropped. Cancels if the dismissal is undone before it fires.
  useEffect(() => {
    if (!isExiting) return;
    const id = t.id;
    const timer = setTimeout(() => onExited(id), EXIT_REMOVE_MS);
    return () => clearTimeout(timer);
  }, [isExiting, t.id, onExited]);
  const sender = senderLabel(t.last_from_addr, t.last_from_name);
  const subject = t.last_subject || "(no subject)";
  const isUnread = t.unread_count > 0 && !readHere;
  const avatarSeed = t.last_from_addr || sender;
  // Per-sender color flair (issue #48). The hue is hashed from the canonical
  // email so the same sender stays the same color even when their display
  // name varies across messages. We only render the bar on unread rows —
  // read rows would just be visual noise. The hsl() values use a low
  // saturation in light mode and a slightly lower lightness in dark so the
  // flair reads as a tint, not a stripe of paint.

  // Follow-up (issue #26). When the user has opted this thread in AND
  // `last_message_at` is older than the configured cadence, show a
  // subtle "Waiting on reply" badge. We can't tell here whether the
  // most-recent message is outbound — that check lives server-side in
  // listDueFollowups — so the badge may show on threads where the other
  // side replied but a server hop hasn't refreshed yet. Cheap, harmless:
  // the badge is informational, not actionable.
  const followUpThresholdMinutes =
    t.follow_up_enabled === 1
      ? t.follow_up_minutes ??
        (t.follow_up_days != null ? t.follow_up_days * 1440 : DEFAULT_FOLLOWUP_MINUTES)
      : null;
  const waitingMinutes =
    followUpThresholdMinutes !== null
      ? Math.floor(((localTime ? Date.now() : serverNow ?? Date.now()) / 1000 - t.last_message_at) / 60)
      : 0;
  // Floor display in days for the badge label (UI doesn't need
  // sub-day precision — a sub-day-cadence thread that crosses the
  // bar reads as "Waiting 0 days", which still flags the row).
  const waitingDays = Math.floor(waitingMinutes / 1440);
  const showWaitingBadge =
    followUpThresholdMinutes !== null && waitingMinutes >= followUpThresholdMinutes;

  // Swipe state lives per-row so simultaneous swipes don't fight. Translate
  // is applied as inline style during the gesture for fluidity, then snapped
  // back via a CSS transition class once the gesture ends.
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const [dragX, setDragX] = useState(0);
  const [animating, setAnimating] = useState(false);

  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when a long-press toggled the row, so the click that follows the
  // finger lifting doesn't also open the thread or toggle it back.
  const longPressFired = useRef(false);
  function cancelLongPress() {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  }
  useEffect(() => cancelLongPress, []);

  function onTouchStart(e: React.TouchEvent<HTMLLIElement>) {
    const t0 = e.touches[0];
    startRef.current = { x: t0.clientX, y: t0.clientY };
    setAnimating(false);
    // A finger on the row is the earliest sign it may be opened.
    if (reader.enabled) reader.warm(t.id);
    longPressFired.current = false;
    cancelLongPress();
    longPressTimer.current = setTimeout(() => {
      longPressTimer.current = null;
      longPressFired.current = true;
      onToggleSelect(t.id, !isSelected);
      navigator.vibrate?.(10);
    }, LONG_PRESS_MS);
  }

  function onTouchMove(e: React.TouchEvent<HTMLLIElement>) {
    const start = startRef.current;
    if (!start) return;
    const t0 = e.touches[0];
    const dx = t0.clientX - start.x;
    const dy = t0.clientY - start.y;
    if (Math.abs(dx) > LONG_PRESS_SLOP_PX || Math.abs(dy) > LONG_PRESS_SLOP_PX) cancelLongPress();
    // Lock out vertical drags so the page can still scroll naturally.
    if (Math.abs(dy) > SWIPE_MAX_VERTICAL_PX && Math.abs(dy) > Math.abs(dx)) {
      startRef.current = null;
      setDragX(0);
      return;
    }
    // Only track left swipes — right swipe could become its own gesture later.
    if (dx >= 0) {
      setDragX(0);
      return;
    }
    setDragX(dx);
  }

  function onTouchEnd() {
    cancelLongPress();
    const start = startRef.current;
    startRef.current = null;
    if (!start) {
      setDragX(0);
      return;
    }
    setAnimating(true);
    if (dragX <= -SWIPE_THRESHOLD_PX) {
      // Slide out fully then trigger archive — visually finishes the gesture
      // before the row disappears via router refresh.
      setDragX(-window.innerWidth);
      setTimeout(() => {
        setDragX(0);
        onSwipeArchive(t.id);
      }, 150);
    } else {
      setDragX(0);
    }
  }

  function onTouchCancel() {
    cancelLongPress();
    startRef.current = null;
    setAnimating(true);
    setDragX(0);
  }

  const swiping = dragX < 0;
  const archiveRevealed = dragX <= -SWIPE_THRESHOLD_PX / 2;

  return (
    <li
      data-thread-id={t.id}
      // Exit (collapse+fade) vs entrance (staggered fade-rise) are mutually
      // exclusive — see the [data-thread-exit] / [data-thread-enter] rules in
      // globals.css. The entrance delay is set inline from the row's position.
      {...(isExiting
        ? { "data-thread-exit": "" }
        : { "data-thread-enter": "" })}
      style={
        isExiting
          ? undefined
          : { animationDelay: `${Math.min(enterIndex, ENTER_MAX_STEPS) * ENTER_STEP_MS}ms` }
      }
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
      className="relative overflow-hidden"
    >
      {swiping && (
        <div
          aria-hidden
          className={`md:hidden absolute inset-y-0 right-0 flex items-center justify-end pr-6 ${
            archiveRevealed
              ? "bg-[var(--color-brand)] text-white"
              : "bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300"
          }`}
          style={{ width: Math.min(-dragX, window.innerWidth) }}
        >
          <Archive size={20} strokeWidth={1.9} />
        </div>
      )}
      <div
        style={{
          transform: swiping ? `translateX(${dragX}px)` : undefined,
          transition: animating ? "transform 150ms ease-out" : undefined,
        }}
        className={`group relative ${
          isActive || isSelected
            ? "bg-[color-mix(in_srgb,var(--color-brand)_8%,transparent)]"
            : "bg-white dark:bg-neutral-950 md:hover:bg-neutral-50 md:dark:hover:bg-neutral-900/60"
        }`}
      >
        <div className="flex items-stretch">
          <button
            type="button"
            onClick={e => {
              if (longPressFired.current) {
                longPressFired.current = false;
                return;
              }
              onToggleSelect(t.id, !isSelected, e.shiftKey);
            }}
            aria-pressed={isSelected}
            aria-label={isSelected ? `Deselect ${sender}` : `Select ${sender}`}
            title="Select"
            className="shrink-0 pl-4 pr-3 pt-3.5 self-start"
          >
            {isSelected ? (
              <span className="grid h-10 w-10 place-items-center rounded-full bg-[var(--color-brand)] text-white">
                <Check size={20} strokeWidth={2.25} />
              </span>
            ) : (
              // The avatar turns into an empty checkbox while selecting, or on
              // hover with a mouse, so it's clear the avatar is the selector.
              <span className="relative block h-10 w-10">
                <span className={selectionMode ? "invisible" : "md:group-hover:invisible"}>
                  <Avatar seed={avatarSeed} label={sender} size="lg" />
                </span>
                <span
                  aria-hidden
                  className={`absolute inset-0 rounded-full border-2 border-neutral-300 bg-white dark:border-neutral-600 dark:bg-neutral-950 ${
                    selectionMode ? "block" : "hidden md:group-hover:block"
                  }`}
                />
              </span>
            )}
          </button>
          <Link
            data-thread-row
            href={`/inbox/${encodeURIComponent(scope)}/${t.id}`}
            // The reader shows threads from memory; the router has nothing
            // to preload for a row.
            prefetch={reader.enabled ? false : undefined}
            onPointerEnter={e => {
              if (reader.enabled && e.pointerType === "mouse") reader.warm(t.id);
            }}
            onPointerDown={e => {
              // A plain left press is a click about to complete: have the
              // reader build the thread now. Touch is left out, since a
              // finger going down is as likely a scroll.
              if (
                reader.enabled &&
                e.pointerType === "mouse" &&
                e.button === 0 &&
                !selectionMode &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.shiftKey &&
                !e.altKey
              ) {
                reader.press(t.id);
              }
            }}
            onClick={e => {
              if (longPressFired.current) {
                longPressFired.current = false;
                e.preventDefault();
                return;
              }
              // In selection mode a tap toggles the row instead of opening it.
              if (selectionMode) {
                e.preventDefault();
                onToggleSelect(t.id, !isSelected, e.shiftKey);
                return;
              }
              // A plain click opens the thread in place, with no server
              // round trip. Modified clicks (new tab, new window) are left
              // to the browser.
              if (
                reader.enabled &&
                e.button === 0 &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.shiftKey &&
                !e.altKey
              ) {
                e.preventDefault();
                reader.open(t.id);
              }
            }}
            onContextMenu={e => {
              // Right-click starts selection. A touch long-press is handled by
              // the row's timer, which may already have fired.
              if (longPressFired.current) {
                e.preventDefault();
                return;
              }
              if (!selectionMode) {
                e.preventDefault();
                onToggleSelect(t.id, true);
              }
            }}
            style={{
              paddingTop: "var(--row-py)",
              paddingBottom: "var(--row-py)",
            }}
            // No iOS link preview or text selection on long-press; that gesture selects.
            className="flex-1 min-w-0 block pr-5 border-b border-neutral-100 dark:border-neutral-900 max-md:select-none max-md:[-webkit-touch-callout:none]"
          >
            <div className="flex items-center gap-2">
              <span
                className={`truncate flex-1 text-[15px] ${
                  isUnread
                    ? "font-semibold text-neutral-950 dark:text-white"
                    : "text-neutral-700 dark:text-neutral-300"
                }`}
              >
                {sender}
                {t.message_count > 1 && (
                  <span className="ml-1.5 text-xs font-normal text-neutral-400 tabular-nums">
                    {t.message_count}
                  </span>
                )}
              </span>
              <span
                className={`shrink-0 text-xs tabular-nums ${
                  isUnread ? "font-medium text-[var(--color-brand)]" : "text-neutral-400"
                }`}
              >
                {showDomain && t.domain_name && (
                  <span className="font-normal text-neutral-400">{projectName(t.domain_name)} · </span>
                )}
                {localTime ? formatThreadDate(t.last_message_at) : ""}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 min-w-0">
              <span
                className={`truncate flex-1 text-sm ${
                  isUnread
                    ? "font-medium text-neutral-900 dark:text-neutral-100"
                    : "text-neutral-600 dark:text-neutral-400"
                }`}
              >
                {subject}
              </span>
              {t.starred === 1 && (
                <Star
                  size={14}
                  aria-label="Starred"
                  className="shrink-0 fill-amber-400 text-amber-400"
                />
              )}
              {isUnread && (
                <span
                  aria-label="Unread"
                  className="shrink-0 h-2 w-2 rounded-full bg-[var(--color-brand)]"
                />
              )}
            </div>
            <div className="mt-0.5 line-clamp-1 text-[13px] text-neutral-500 dark:text-neutral-500">
              {t.last_snippet || ""}
            </div>
            {(t.labels.length > 0 || showWaitingBadge) && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {t.labels.map(l => (
                  <LabelChip key={l.id} name={l.name} color={l.color} />
                ))}
                {showWaitingBadge && (
                  <span
                    className="inline-flex items-center rounded-md bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300 px-1.5 py-0.5 text-[11px] font-medium"
                    title={`Waiting on reply — ${waitingDays} day${waitingDays === 1 ? "" : "s"}`}
                  >
                    Waiting {waitingDays}d
                  </span>
                )}
              </div>
            )}
          </Link>
        </div>
      </div>
    </li>
  );
});

// "kumbaa.app" -> "Kumbaa". The project name reads better than a raw domain
// on a phone-width row; the full address is one tap away in the thread.
function projectName(domain: string): string {
  const base = domain.split(".")[0] ?? domain;
  return base.charAt(0).toUpperCase() + base.slice(1);
}
