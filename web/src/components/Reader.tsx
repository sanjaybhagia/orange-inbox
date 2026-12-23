"use client";

import { Activity, createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { usePathname, useRouter, useSelectedLayoutSegment } from "next/navigation";
import type { ContactsLookup } from "@/lib/contacts";
import {
  loadBundle,
  serverAgeMs,
  setPressedThread,
  shallowPush,
  threadIdFromPath,
  usePressedThread,
  usePushedPath,
} from "@/lib/thread-store";
import ThreadPane from "./ThreadPane";

// The reading pane, driven from the browser.
//
// Opening a thread from the list used to be a server navigation: the click
// waited for the thread page to render on the server, then the message body
// was fetched in a second request. Now the list keeps the threads it shows in
// memory (thread-store.ts) and a click only changes the address with
// history.pushState; ReaderPane sees the new path and renders the thread from
// memory. Direct loads and links from elsewhere (search, notifications) still
// go through the server page, which renders the same ThreadPane.
//
// Nothing in the context below changes when a thread is opened; the thread in
// view comes from useActiveThreadId(). That keeps an open from re-rendering
// every row of the list.

// Address-book lookup in a shape that can cross from the server layout to
// this client provider.
export interface SerializedContacts {
  emails: string[];
  tz: [email: string, tz: string, source: "manual" | "signature" | "domain"][];
}

interface ReaderApi {
  // False outside the mail list views (settings, contacts, drafts, …); thread
  // rows then behave as ordinary links.
  enabled: boolean;
  scope: string;
  contacts: ContactsLookup;
  currentUserId: string;
  // Changes each time the server re-renders the layout (router.refresh()).
  epoch: number;
  open: (threadId: string) => void;
  // Start loading a thread the user is about to open.
  warm: (threadId: string) => void;
  // The mouse button went down on a thread's row: build it out of sight so
  // the click that follows only has to reveal it.
  press: (threadId: string) => void;
  openedHere: (threadId: string) => boolean;
}

const EMPTY_CONTACTS: ContactsLookup = {
  emails: new Set(),
  domains: new Set(),
  tzByEmail: new Map(),
};

const ReaderContext = createContext<ReaderApi>({
  enabled: false,
  scope: "all",
  contacts: EMPTY_CONTACTS,
  currentUserId: "",
  epoch: 0,
  open: () => {},
  warm: () => {},
  press: () => {},
  openedHere: () => false,
});

export function useReader(): ReaderApi {
  return useContext(ReaderContext);
}

// Thread in the address bar, or null on the list itself. Follows a click in
// the list at once, ahead of the router (see usePushedPath).
export function useActiveThreadId(): string | null {
  const { enabled } = useReader();
  const pathname = usePathname();
  const pushed = usePushedPath();
  return enabled ? threadIdFromPath(pushed ?? pathname) : null;
}

// A list older than this when it comes on screen is asked for again.
const STALE_LIST_MS = 5_000;
// Floor between two such refreshes, whatever the clocks say.
const MIN_REFRESH_GAP_MS = 3_000;
let lastStaleRefresh = 0;

export function ReaderProvider({
  enabled,
  scope,
  contacts,
  currentUserId,
  epoch,
  children,
}: {
  enabled: boolean;
  scope: string;
  contacts: SerializedContacts;
  currentUserId: string;
  epoch: number;
  children: React.ReactNode;
}) {
  const router = useRouter();

  // The sidebar's links are fetched ahead of time, so switching mailbox shows
  // a copy of the list from the router's cache, which can be a few minutes
  // old. Show it, then ask the server for the current one.
  useEffect(() => {
    if (!enabled) return;
    if (serverAgeMs(epoch) < STALE_LIST_MS) return;
    const now = Date.now();
    if (now - lastStaleRefresh < MIN_REFRESH_GAP_MS) return;
    lastStaleRefresh = now;
    router.refresh();
  }, [enabled, scope, epoch, router]);

  // A thread built ahead of a click belongs to this list; drop it with it.
  useEffect(() => () => setPressedThread(null), []);

  const lookup = useMemo<ContactsLookup>(() => {
    const emails = new Set(contacts.emails);
    const domains = new Set<string>();
    for (const email of contacts.emails) {
      const at = email.lastIndexOf("@");
      if (at !== -1 && at < email.length - 1) domains.add(email.slice(at + 1));
    }
    const tzByEmail: ContactsLookup["tzByEmail"] = new Map();
    for (const [email, tz, source] of contacts.tz) tzByEmail.set(email, { tz, source });
    return { emails, domains, tzByEmail };
  }, [contacts]);

  // Threads opened from the list in this view. ReaderPane keeps rendering
  // these itself even after a refresh makes the server page match the
  // address, so the pane is not torn down and rebuilt under the user.
  const opened = useRef<Set<string>>(new Set());

  const open = useCallback(
    (threadId: string) => {
      opened.current.add(threadId);
      void loadBundle(threadId);
      shallowPush(`/inbox/${encodeURIComponent(scope)}/${threadId}`);
      // Whatever was being built ahead of this click has served its purpose
      // (or was for a row the user moved off).
      setPressedThread(null);
    },
    [scope],
  );
  const warm = useCallback((threadId: string) => {
    void loadBundle(threadId);
  }, []);
  const press = useCallback((threadId: string) => {
    void loadBundle(threadId);
    setPressedThread(threadId);
  }, []);
  const openedHere = useCallback((threadId: string) => opened.current.has(threadId), []);

  const api = useMemo<ReaderApi>(
    () => ({
      enabled,
      scope,
      contacts: lookup,
      currentUserId,
      epoch,
      open,
      warm,
      press,
      openedHere,
    }),
    [enabled, scope, lookup, currentUserId, epoch, open, warm, press, openedHere],
  );

  return <ReaderContext.Provider value={api}>{children}</ReaderContext.Provider>;
}

// Fills the main column. `children` is whatever the router rendered for the
// current route; it is shown as-is except when this pane has a thread of its
// own to show.
export function ReaderPane({
  placeholder,
  children,
}: {
  placeholder: string;
  children: React.ReactNode;
}) {
  const reader = useReader();
  const id = useActiveThreadId();
  const pressed = usePressedThread();
  // The thread the router's own tree is on (null on the list page). After a
  // pushState this lags behind the address bar, which is the point: it says
  // whether `children` is the server-rendered page for the thread in view.
  const routedThreadId = useSelectedLayoutSegment();

  if (!reader.enabled) return <>{children}</>;

  // Reached by a full page load or a router navigation: the server page is
  // for this thread, so show it.
  const serverPage = id !== null && routedThreadId === id && !reader.openedHere(id);

  // Threads this pane renders itself: the one in view, and the one a mouse
  // button is down on, kept hidden until the click lands. They share one
  // keyed list, so the pressed thread becomes the visible one without being
  // built a second time.
  const panes: string[] = [];
  if (id !== null && !serverPage) panes.push(id);
  if (pressed !== null && pressed !== id) panes.push(pressed);

  return (
    <>
      {id === null ? (
        <div className="flex-1 flex items-center justify-center text-sm text-neutral-500">
          {placeholder}
        </div>
      ) : serverPage ? (
        children
      ) : null}
      {panes.map(threadId => (
        <Activity key={threadId} mode={threadId === id ? "visible" : "hidden"}>
          <ThreadPane threadId={threadId} />
        </Activity>
      ))}
    </>
  );
}
