// Browser-side cache of thread bundles (see thread-bundle.ts).
//
// The inbox list hands this module the ids it is showing; they are fetched in
// a few batched requests and kept in memory, so opening a thread renders at
// once instead of waiting on the server. Freshness is kept three ways:
//   - the list compares each row with the cached copy and drops copies that
//     no longer match (a new reply, a flag changed elsewhere);
//   - opening a thread returns the server's current stamp, and a cached copy
//     with a different stamp is refetched;
//   - the reader refetches its own thread whenever the page's server data is
//     refreshed, which every mutation in the app already triggers.
//
// Client only: nothing here may run during server rendering, where module
// state would be shared between requests. The hooks return "nothing cached"
// on the server.

import { useSyncExternalStore } from "react";
import type { ThreadBundle } from "./thread-bundle";
import type { ThreadListItem } from "./queries";

// Kept in step with BUNDLE_BATCH_MAX on the server (12).
const BATCH_SIZE = 10;
// Enough for a whole page of the list (50 rows) to load in one wave.
const MAX_PARALLEL_BATCHES = 5;
const MAX_CACHED_THREADS = 200;

const bundles = new Map<string, ThreadBundle>();
// Ids the server answered for but returned nothing: deleted, or no access.
const missing = new Set<string>();
const inflight = new Map<string, Promise<void>>();
const queue: string[] = [];
let activeBatches = 0;

const html = new Map<string, string>();
const frameHeights = new Map<string, number>();

const bundleListeners = new Set<() => void>();
function notifyBundles() {
  for (const l of bundleListeners) l();
}
function subscribeBundles(cb: () => void) {
  bundleListeners.add(cb);
  return () => {
    bundleListeners.delete(cb);
  };
}

function sameBundle(a: ThreadBundle, b: ThreadBundle): boolean {
  if (a.stamp !== b.stamp) return false;
  return (
    JSON.stringify([a.detail, a.assignment, a.notes]) ===
    JSON.stringify([b.detail, b.assignment, b.notes])
  );
}

function put(bundle: ThreadBundle): boolean {
  const id = bundle.detail.thread.id;
  for (const [messageId, body] of Object.entries(bundle.html)) html.set(messageId, body);
  missing.delete(id);
  const existing = bundles.get(id);
  // Keep the object the reader already holds when nothing changed, so a
  // background refetch that finds no difference causes no re-render.
  if (existing && sameBundle(existing, bundle)) return false;
  bundles.delete(id);
  bundles.set(id, bundle);
  if (bundles.size > MAX_CACHED_THREADS) {
    for (const [oldId, old] of bundles) {
      if (bundles.size <= MAX_CACHED_THREADS) break;
      if (oldId === id) continue;
      bundles.delete(oldId);
      for (const m of old.detail.messages) {
        html.delete(m.id);
        frameHeights.delete(m.id);
      }
    }
  }
  return true;
}

async function fetchBatch(ids: string[]): Promise<void> {
  const res = await fetch("/api/threads/bundles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { bundles?: Record<string, ThreadBundle> };
  let changed = false;
  for (const id of ids) {
    const bundle = data.bundles?.[id];
    if (bundle) {
      if (put(bundle)) changed = true;
    } else {
      if (bundles.delete(id)) changed = true;
      if (!missing.has(id)) {
        missing.add(id);
        changed = true;
      }
    }
  }
  if (changed) notifyBundles();
}

function startBatch(ids: string[]): Promise<void> {
  const p = fetchBatch(ids)
    // A failed batch is not remembered: the ids fall out of `inflight` and
    // the next prefetch or open tries again.
    .catch(() => {})
    .finally(() => {
      for (const id of ids) if (inflight.get(id) === p) inflight.delete(id);
    });
  for (const id of ids) inflight.set(id, p);
  return p;
}

function pump() {
  while (activeBatches < MAX_PARALLEL_BATCHES && queue.length > 0) {
    const ids = queue.splice(0, BATCH_SIZE);
    activeBatches += 1;
    void startBatch(ids).finally(() => {
      activeBatches -= 1;
      pump();
    });
  }
}

// Queue threads for background loading, in the order given (list order, so
// the top of the list arrives first). Already cached, queued or in-flight ids
// are skipped.
export function prefetchBundles(ids: string[]): void {
  if (typeof window === "undefined") return;
  for (const id of ids) {
    if (bundles.has(id) || missing.has(id) || inflight.has(id) || queue.includes(id)) continue;
    queue.push(id);
  }
  pump();
}

// Load one thread now, ahead of anything queued. Used when a thread is
// opened (or about to be: pointer down, hover) and is not cached yet.
export function loadBundle(id: string): Promise<ThreadBundle | null> {
  const cached = bundles.get(id);
  if (cached) return Promise.resolve(cached);
  let p = inflight.get(id);
  if (!p) {
    const queued = queue.indexOf(id);
    if (queued !== -1) queue.splice(queued, 1);
    missing.delete(id);
    p = startBatch([id]);
  }
  return p.then(() => bundles.get(id) ?? null);
}

// Refetch a thread and swap it in. The cached copy stays visible meanwhile.
export function revalidateBundle(id: string): Promise<void> {
  // No cached copy but a request queued or under way: the list has just
  // dropped the copy as out of date and asked for it again. That request is
  // the refetch.
  if (!bundles.has(id)) {
    const pending = inflight.get(id);
    if (pending) return pending;
    if (queue.includes(id)) return Promise.resolve();
  }
  // Registered as the in-flight request for this thread, so anything that
  // asks for the thread meanwhile waits for this one instead of sending
  // another.
  return startBatch([id]);
}

// Put a bundle the server rendered into the page into the cache.
export function seedBundle(bundle: ThreadBundle): void {
  if (put(bundle)) notifyBundles();
}

export function peekBundle(id: string): ThreadBundle | undefined {
  return bundles.get(id);
}

export function isMissing(id: string): boolean {
  return missing.has(id);
}

// The cached bundle for a thread, or undefined. Re-renders when it changes.
export function useBundle(id: string): ThreadBundle | undefined {
  return useSyncExternalStore(
    subscribeBundles,
    () => bundles.get(id),
    () => undefined,
  );
}

export function useIsMissing(id: string): boolean {
  return useSyncExternalStore(
    subscribeBundles,
    () => missing.has(id),
    () => false,
  );
}

// Drop cached copies that no longer match what the list shows. Rows carry a
// subset of the thread head; only fields present on the row are compared
// (some listings leave the follow-up columns out).
export function reconcileWithList(rows: ThreadListItem[], opts: { inTrash: boolean }): void {
  let changed = false;
  for (const row of rows) {
    const cached = bundles.get(row.id);
    if (!cached) {
      // A row is proof the thread exists; forget an earlier "not found".
      missing.delete(row.id);
      continue;
    }
    const head = cached.detail.thread;
    const stale =
      row.message_count !== head.message_count ||
      row.last_message_at !== head.last_message_at ||
      row.starred !== head.starred ||
      row.archived !== head.archived ||
      row.muted !== head.muted ||
      row.pinned !== head.pinned ||
      (row.follow_up_enabled !== undefined && row.follow_up_enabled !== head.follow_up_enabled) ||
      (row.follow_up_minutes !== undefined && row.follow_up_minutes !== head.follow_up_minutes) ||
      opts.inTrash !== (head.deleted_at != null);
    if (stale) {
      bundles.delete(row.id);
      changed = true;
    }
  }
  if (changed) notifyBundles();
}

// ── Message HTML bodies and measured frame heights ─────────────────────────
// Bodies never change once a message is stored, so they are cached for the
// life of the page. Heights let a message reopen at its final size instead of
// growing after load.

export function peekHtml(messageId: string): string | undefined {
  return html.get(messageId);
}

// Fetch a body that did not come with its thread (a message the user
// expanded by hand, or one too large to send along). Concurrent callers share
// one request.
const htmlInflight = new Map<string, Promise<string>>();
export function loadHtml(messageId: string): Promise<string> {
  const cached = html.get(messageId);
  if (cached !== undefined) return Promise.resolve(cached);
  let p = htmlInflight.get(messageId);
  if (!p) {
    p = fetch(`/api/messages/${messageId}/html`, { credentials: "include" })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then(text => {
        html.set(messageId, text);
        return text;
      })
      .finally(() => {
        htmlInflight.delete(messageId);
      });
    htmlInflight.set(messageId, p);
  }
  return p;
}

export function peekFrameHeight(messageId: string): number | undefined {
  return frameHeights.get(messageId);
}

export function rememberFrameHeight(messageId: string, height: number): void {
  frameHeights.set(messageId, height);
}

// ── Opening a thread ───────────────────────────────────────────────────────
// Rows the user has opened show as read straight away, before the server has
// confirmed it. Entries last only until the list next hears from the server.

const locallyRead = new Set<string>();
const openPending = new Set<string>();
const readListeners = new Set<() => void>();
let readVersion = 0;
function notifyRead() {
  readVersion += 1;
  for (const l of readListeners) l();
}

export function useLocallyReadVersion(): number {
  return useSyncExternalStore(
    cb => {
      readListeners.add(cb);
      return () => {
        readListeners.delete(cb);
      };
    },
    () => readVersion,
    () => 0,
  );
}

export function isLocallyRead(id: string): boolean {
  return locallyRead.has(id);
}

// Called when the list receives fresh rows from the server: from here on the
// rows are the truth, so every entry whose server call has finished goes.
export function reconcileLocallyRead(): void {
  if (locallyRead.size === 0) return;
  let changed = false;
  for (const id of locallyRead) {
    if (!openPending.has(id)) {
      locallyRead.delete(id);
      changed = true;
    }
  }
  if (changed) notifyRead();
}

// Tell the server a thread was opened: marks it read and writes the audit
// row. Calls for the same thread within a second collapse into one (React
// runs effects twice in development). `onUnread` fires when the thread had
// unread mail, so the caller can refresh counts.
const lastReported = new Map<string, number>();
export function reportOpened(id: string, onUnread: () => void): void {
  const now = Date.now();
  const last = lastReported.get(id);
  if (last !== undefined && now - last < 1000) return;
  lastReported.set(id, now);

  if (!locallyRead.has(id)) {
    locallyRead.add(id);
    notifyRead();
  }
  openPending.add(id);
  void (async () => {
    try {
      const res = await fetch(`/api/threads/${encodeURIComponent(id)}/read`, { method: "POST" });
      if (!res.ok) return;
      const data = (await res.json()) as { wasUnread?: boolean; stamp?: string };
      const cached = bundles.get(id);
      if (cached && data.stamp && cached.stamp !== data.stamp) void revalidateBundle(id);
      if (data.wasUnread) onUnread();
    } catch {
      // Offline or signed out; the thread is marked read on the next open.
    } finally {
      openPending.delete(id);
    }
  })();
}

// ── Paths ──────────────────────────────────────────────────────────────────

// Scopes whose second path segment is not a thread id.
const NON_THREAD_SCOPES = new Set([
  "contacts",
  "drafts",
  "templates",
  "settings",
  "help",
  "aliases",
  "scheduled",
]);

// The thread id in an inbox path (/inbox/<scope>/<threadId>), or null.
export function threadIdFromPath(pathname: string | null): string | null {
  if (!pathname) return null;
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length !== 3 || parts[0] !== "inbox") return null;
  let scope: string;
  let id: string;
  try {
    scope = decodeURIComponent(parts[1]);
    id = decodeURIComponent(parts[2]);
  } catch {
    return null;
  }
  if (NON_THREAD_SCOPES.has(scope)) return null;
  return id;
}

// Change the address without asking the server for anything.
//
// Next.js keeps usePathname() in step with history.pushState, but it does so
// in a transition, which React renders at low priority a frame or so later.
// The pushed path is therefore also published here straight away, so the
// reader and the list can render inside the same task as the click.
let pushedPath: string | null = null;
const pathListeners = new Set<() => void>();
function notifyPath() {
  for (const l of pathListeners) l();
}
let listeningForPop = false;
function subscribePath(cb: () => void) {
  // Back/forward changes the address under us; whatever was pushed is no
  // longer what the address bar shows.
  if (!listeningForPop) {
    listeningForPop = true;
    window.addEventListener("popstate", notifyPath);
  }
  pathListeners.add(cb);
  return () => {
    pathListeners.delete(cb);
  };
}

export function shallowPush(href: string): void {
  if (window.location.pathname + window.location.search === href) return;
  window.history.pushState(null, "", href);
  pushedPath = window.location.pathname;
  notifyPath();
}

// The path last set by shallowPush, for as long as the address bar still
// shows it; null otherwise (the router's own pathname is then the truth).
// Checking against the address bar means a later navigation of any kind
// retires the pushed path without anyone having to clear it.
export function usePushedPath(): string | null {
  return useSyncExternalStore(
    subscribePath,
    () => (pushedPath !== null && window.location.pathname === pushedPath ? pushedPath : null),
    () => null,
  );
}

// ── Pressed thread ─────────────────────────────────────────────────────────
// A mouse button going down on a row is a click about a tenth of a second
// from finishing. The reader uses that time to build the thread out of sight
// (message frames included), so the click itself only has to show it.

let pressedId: string | null = null;
const pressedListeners = new Set<() => void>();

export function setPressedThread(id: string | null): void {
  if (pressedId === id) return;
  pressedId = id;
  for (const l of pressedListeners) l();
}

export function usePressedThread(): string | null {
  return useSyncExternalStore(
    cb => {
      pressedListeners.add(cb);
      return () => {
        pressedListeners.delete(cb);
      };
    },
    () => pressedId,
    () => null,
  );
}

// ── Server clock ───────────────────────────────────────────────────────────
// How long ago the server rendered a layout, given the time it stamped on it.
// The two clocks are not compared directly: the first stamp seen after a page
// load is by definition fresh, and fixes the offset between them.

let clockOffset: number | null = null;
export function serverAgeMs(stamp: number): number {
  if (clockOffset === null) clockOffset = Date.now() - stamp;
  return Date.now() - clockOffset - stamp;
}
