"use client";

import { createContext, useCallback, useContext, useMemo, useRef } from "react";
import { usePathname, useSelectedLayoutSegment } from "next/navigation";
import type { ContactsLookup } from "@/lib/contacts";
import { loadBundle, shallowPush, threadIdFromPath } from "@/lib/thread-store";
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
  // Thread in the address bar, or null on the list itself.
  activeThreadId: string | null;
  contacts: ContactsLookup;
  currentUserId: string;
  // Changes each time the server re-renders the layout (router.refresh()).
  epoch: number;
  open: (threadId: string) => void;
  // Start loading a thread the user is about to open.
  warm: (threadId: string) => void;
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
  activeThreadId: null,
  contacts: EMPTY_CONTACTS,
  currentUserId: "",
  epoch: 0,
  open: () => {},
  warm: () => {},
  openedHere: () => false,
});

export function useReader(): ReaderApi {
  return useContext(ReaderContext);
}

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
  const pathname = usePathname();
  const activeThreadId = enabled ? threadIdFromPath(pathname) : null;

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
    },
    [scope],
  );
  const warm = useCallback((threadId: string) => {
    void loadBundle(threadId);
  }, []);
  const openedHere = useCallback((threadId: string) => opened.current.has(threadId), []);

  const api = useMemo<ReaderApi>(
    () => ({
      enabled,
      scope,
      activeThreadId,
      contacts: lookup,
      currentUserId,
      epoch,
      open,
      warm,
      openedHere,
    }),
    [enabled, scope, activeThreadId, lookup, currentUserId, epoch, open, warm, openedHere],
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
  // The thread the router's own tree is on (null on the list page). After a
  // pushState this lags behind the address bar, which is the point: it says
  // whether `children` is the server-rendered page for the thread in view.
  const routedThreadId = useSelectedLayoutSegment();

  if (!reader.enabled) return <>{children}</>;

  const id = reader.activeThreadId;
  if (!id) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-neutral-500">
        {placeholder}
      </div>
    );
  }
  // Reached by a full page load or a router navigation: the server page is
  // for this thread, so show it.
  if (routedThreadId === id && !reader.openedHere(id)) return <>{children}</>;
  return <ThreadPane key={id} threadId={id} />;
}
