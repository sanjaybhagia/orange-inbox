import { cookies, headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import {
  countAssignedToUser,
  listAssignedToUser,
  listDomainsForUser,
  listDueFollowups,
  listMailboxesForUser,
  listSpamReportedThreads,
  listStarredThreads,
  listThreads,
  type ThreadListItem,
} from "@/lib/queries";
import { getContactsLookup } from "@/lib/contacts";
import { threadGroupLabel } from "@/lib/format";
import { decodeRouteParam } from "@/lib/route-params";
import { listAssignedToUserResolved } from "@/lib/assignments";
import AssignmentStatusTabs, {
  parseAssignmentStatus,
  type AssignmentStatus,
} from "@/components/AssignmentStatusTabs";
import ResolvedAssignmentsList from "@/components/ResolvedAssignmentsList";
import { listIdentities } from "@/lib/identities";
import { listDraftsForUser } from "@/lib/drafts";
import { listSavedSearches } from "@/lib/saved-searches";
import Sidebar from "@/components/Sidebar";
import ThreadList from "@/components/ThreadList";
import DraftsList from "@/components/DraftsList";
import ComposeProvider from "@/components/ComposeProvider";
import { DismissedThreadsProvider } from "@/components/DismissedThreadsProvider";
import { ReaderPane, ReaderProvider, type SerializedContacts } from "@/components/Reader";
import { ToastProvider } from "@/components/ToastProvider";
import ComposeFromUrl from "@/components/ComposeFromUrl";
import SearchBar from "@/components/SearchBar";
import OfflineIndicator from "@/components/OfflineIndicator";
import MobileShell from "@/components/MobileShell";
import AppBadgeSync from "@/components/AppBadgeSync";
import KeyboardShortcuts from "@/components/KeyboardShortcuts";
import { ContactsUIProvider } from "@/components/ContactsUIContext";
import ContactsSidebarBody from "@/components/sidebar/ContactsSidebarBody";
import SettingsSidebarBody from "@/components/sidebar/SettingsSidebarBody";
import HelpSidebarBody from "@/components/sidebar/HelpSidebarBody";
import { buildSettingsSections } from "@/lib/settings-sections";

export default async function InboxLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ scope: string }>;
}) {
  const scope = decodeRouteParam((await params).scope);
  const user = await getCurrentUser();
  if (!user) return <SignInPrompt />;

  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  // Assignment status tab (#99). Same next-url workaround — `?status=resolved`
  // on /inbox/assigned switches the list query from active to resolved.
  const assignmentStatus = readAssignmentStatusFromHeaders(headerStore);

  // Everything below goes to the database in one round. The list for this
  // scope is requested alongside the sidebar data instead of after it: for a
  // mailbox or domain scope that means before the scope has been checked
  // against what the user can see, so that result is only used once the
  // check further down has passed.
  const requestedDomainId = scope.startsWith("domain:") ? scope.slice("domain:".length) : null;
  const showResolvedAssignments = scope === "assigned" && assignmentStatus === "resolved";
  // The mail views show threads in the reading pane, which needs the address
  // book for its sender badges.
  const readerEnabled = scope !== "drafts" && !FULL_PAGE_SCOPES.has(scope);
  const [
    domains,
    mailboxes,
    identities,
    savedSearches,
    assignedCount,
    requestedThreads,
    drafts,
    resolvedAssignments,
    contactsLookup,
  ] = await Promise.all([
    listDomainsForUser(user.id),
    listMailboxesForUser(user.id),
    listIdentities(user.id),
    listSavedSearches(user.id),
    // Sidebar badge for "Assigned to me" — keep with the rest of the layout
    // data fetches so it's a single round-trip from the layout's perspective.
    countAssignedToUser(user.id),
    loadThreads(user.id, scope, requestedDomainId, showResolvedAssignments),
    scope === "drafts" ? listDraftsForUser(user.id) : Promise.resolve([]),
    // Resolved-history tab (#99) on /inbox/assigned. Fetched separately from
    // the main `threads` array because the row shape is different (resolved
    // metadata + Reopen action) and rendered by ResolvedAssignmentsList
    // rather than ThreadList.
    showResolvedAssignments ? listAssignedToUserResolved(user.id) : Promise.resolve([]),
    readerEnabled ? getContactsLookup(user.id) : Promise.resolve(null),
  ]);
  const sidebarCollapsed = cookieStore.get("sidebar-collapsed")?.value === "1";

  // Default open: this section is the whole point of the saved-search feature,
  // and it's empty for new users so collapsing-by-default would hide the
  // discoverability hint. Toggling writes a cookie that flips the default.
  const smartMailboxesOpen = cookieStore.get("smart-mailboxes-open")?.value !== "0";
  // Validate the scope: "all", "vips", "drafts", "contacts", "templates",
  // "subscriptions", "settings", "help", "storage", "aliases", or a mailbox
  // the user has access to. Anything else falls back to "all" rather than
  // 404'ing the layout.
  const SPECIAL_SCOPES = new Set([
    "all",
    "assigned",
    "drafts",
    "contacts",
    "templates",
    "settings",
    "help",
    "aliases",
    "scheduled",
    // Follow-ups (issue #26): threads the user opted into follow-up that
    // have passed the per-thread day threshold without a reply. Listing
    // logic lives in queries.ts → listDueFollowups.
    "followups",
    // Spam (issue #74): threads the user reported as spam. Reported-spam
    // messages are auto-archived, so this scope is the only place to
    // review/restore them. Listing logic in queries.ts → listSpamReportedThreads.
    "spam",
    // Starred: threads the user has hit ★ on. Cross-mailbox, includes
    // archived rows (starring is how users save things to revisit).
    "starred",
    // Archived view (issue #125): dedicated browse / restore surface for
    // archived threads. The default inbox listing hides archived, so this
    // scope is the only place to see them on their own.
    "archived",
    // Sent: threads with a message sent from this app, archived or not.
    "sent",
    // Trash: deleted threads, restorable until purged after 30 days.
    "trash",
  ]);
  // `domain:<id>` is a unified view across every mailbox the user can read on
  // a given domain — picked up below in the listThreads filter.
  const matchedDomain = requestedDomainId
    ? domains.find(d => d.id === requestedDomainId) ?? null
    : null;
  const isValidScope =
    SPECIAL_SCOPES.has(scope) ||
    mailboxes.some(mb => mb.id === scope) ||
    matchedDomain !== null;
  const effectiveScope = isValidScope ? scope : "all";

  const isDrafts = effectiveScope === "drafts";
  const isFollowups = effectiveScope === "followups";
  const isAssigned = effectiveScope === "assigned";
  const isSpam = effectiveScope === "spam";
  const isStarred = effectiveScope === "starred";
  const isArchived = effectiveScope === "archived";
  const isSent = effectiveScope === "sent";
  const isTrash = effectiveScope === "trash";
  const isDomainScope = matchedDomain !== null && effectiveScope === scope;
  // Full-page scopes own the main area — no middle column, no thread/draft fetch.
  const isFullPage = FULL_PAGE_SCOPES.has(effectiveScope);
  // An unrecognised scope shows the unified inbox; that is the one case
  // where the list requested above is not the list to show.
  const threads = isValidScope ? requestedThreads : await loadThreads(user.id, "all", null, false);

  if (
    domains.length === 0 &&
    effectiveScope !== "settings" &&
    effectiveScope !== "help" &&
    effectiveScope !== "aliases" &&
    effectiveScope !== "scheduled"
  ) {
    return (
      <ToastProvider>
        <ComposeProvider
          identities={identities}
          undoSendSeconds={user.undo_send_seconds}
        >
          <ComposeFromUrl />
          <AppBadgeSync />
          <MobileShell
            sidebar={
              <Sidebar
                domains={[]}
                mailboxes={[]}
                scope={effectiveScope}
                initialCollapsed={sidebarCollapsed}
                isAdmin={user.is_admin}
                savedSearches={savedSearches}
                initialSmartOpen={smartMailboxesOpen}
                assignedCount={assignedCount}
              />
            }
            topBar={<TopBar mailboxes={[]} scope={effectiveScope} />}
            title="Inbox"
            scope={effectiveScope}
            list={null}
            main={<FirstMailboxPrompt />}
          />
        </ComposeProvider>
      </ToastProvider>
    );
  }

  const scopeLabel = isDrafts
    ? "Drafts"
    : isFollowups
        ? "Follow-ups"
        : isAssigned
          ? "Assigned to me"
          : isSpam
          ? "Spam"
          : isStarred
          ? "Starred"
          : isArchived
          ? "Archived"
          : isSent
          ? "Sent"
          : isTrash
          ? "Trash"
          : effectiveScope === "all"
          ? "Inbox"
          : PAGE_TITLES[effectiveScope]
          ? PAGE_TITLES[effectiveScope]
          : isDomainScope
            ? matchedDomain!.name
            : (() => {
                const mb = mailboxes.find(m => m.id === effectiveScope);
                return mb ? `${mb.local_part}@${mb.domain_name}` : "Inbox";
              })();

  const searchMailboxes = mailboxes.map(mb => ({
    id: mb.id,
    local_part: mb.local_part,
    domain_name: mb.domain_name,
  }));

  // Context-aware drawer (#TBD): /inbox/contacts and
  // /inbox/settings render their section controls inside the global
  // Sidebar's `sectionBody` slot instead of as in-page chrome. The
  // mail-nav block (All inboxes / Mailboxes / Layouts / Smart
  // Mailboxes) is hidden while one of these is active; the bottom
  // utility row stays so users can still jump between sections.
  const contactsMode = effectiveScope === "contacts";
  const settingsMode = effectiveScope === "settings";
  const helpMode = effectiveScope === "help";
  const mailboxIdentities = identities.filter(i => i.kind === "mailbox");
  const settingsSections = settingsMode
    ? buildSettingsSections({
        isAdmin: user.is_admin,
        // Mirror the same flag derivation used by SettingsRoute in
        // page.tsx — drawer must hide the same rows the in-page list
        // would have hidden, otherwise the drawer would link to
        // anchors that don't exist.
        hasOwnedMailboxes: identities.some(
          i => i.role === "owner" && i.kind === "mailbox",
        ),
        hasAuditAccess: identities.some(i => i.kind === "mailbox"),
      })
    : null;
  const sectionBody: React.ReactNode = contactsMode ? (
    <ContactsSidebarBody />
  ) : settingsMode && settingsSections ? (
    <SettingsSidebarBody sections={settingsSections} />
  ) : helpMode ? (
    <HelpSidebarBody />
  ) : null;
  const initialContactsMailbox = readMailboxParamFromHeaders(headerStore);


  // Stamps this render of the layout. The open thread refetches itself when
  // it changes, which is after every router.refresh(). A server render
  // happens once per request, so reading the clock here is the intent.
  // eslint-disable-next-line react-hooks/purity
  const renderedAt = Date.now();
  // The inbox views (everything, one project, one mailbox) list unread
  // threads first; see loadThreads. The other views keep plain date order.
  const unreadFirst =
    effectiveScope === "all" || isDomainScope || mailboxes.some(mb => mb.id === effectiveScope);

  const listContent = isFullPage ? null : (
    <>
      <header className="hidden md:flex h-12 shrink-0 items-center px-5">
        <h1 className="text-[15px] font-semibold tracking-tight truncate">{scopeLabel}</h1>
      </header>
      {isAssigned && <AssignmentStatusTabs />}
      {isDrafts ? (
        <DraftsList drafts={drafts} />
      ) : showResolvedAssignments ? (
        <ResolvedAssignmentsList items={resolvedAssignments} />
      ) : (
        <>
          <ThreadList
            threads={threads}
            scope={effectiveScope}
            showDomain={effectiveScope === "all"}
            unreadFirst={unreadFirst}
            serverBuckets={threads.map(t => threadGroupLabel(t, renderedAt, unreadFirst))}
            serverNow={renderedAt}
          />
        </>
      )}
    </>
  );

  return (
    <ToastProvider>
      <ComposeProvider
        identities={identities}
        undoSendSeconds={user.undo_send_seconds}
      >
        <DismissedThreadsProvider>
        <ReaderProvider
          enabled={readerEnabled}
          scope={effectiveScope}
          contacts={serializeContacts(contactsLookup)}
          currentUserId={user.id}
          epoch={renderedAt}
        >
        <ComposeFromUrl />
        <AppBadgeSync />
        <KeyboardShortcuts />
        <SectionDrawerWrap
          mode={contactsMode ? "contacts" : "none"}
          contactsIdentities={mailboxIdentities}
          initialContactsMailbox={initialContactsMailbox}
        >
          <MobileShell
            sidebar={
              <Sidebar
                domains={domains}
                mailboxes={mailboxes}
                scope={effectiveScope}
                initialCollapsed={sidebarCollapsed}
                isAdmin={user.is_admin}
                savedSearches={savedSearches}
                initialSmartOpen={smartMailboxesOpen}
                assignedCount={assignedCount}
                sectionBody={sectionBody}
              />
            }
            topBar={<TopBar mailboxes={searchMailboxes} scope={effectiveScope} />}
            title={scopeLabel}
            scope={effectiveScope}
            list={listContent}
            main={
              <ReaderPane placeholder="Select a thread to read it.">{children}</ReaderPane>
            }
          />
        </SectionDrawerWrap>
        </ReaderProvider>
        </DismissedThreadsProvider>
      </ComposeProvider>
    </ToastProvider>
  );
}

// Scopes that own the whole main area: no thread list, no reading pane.
const FULL_PAGE_SCOPES = new Set([
  "contacts",
  "templates",
  "settings",
  "help",
  "aliases",
  "scheduled",
]);

// The thread list for a scope. `scope` is one of the named scopes, a
// `domain:<id>` scope (pass its id as `domainId`) or a mailbox id. Every
// query here joins user_mailbox_access for the caller, so a mailbox or domain
// the user cannot read yields no rows.
function loadThreads(
  userId: string,
  scope: string,
  domainId: string | null,
  showResolvedAssignments: boolean,
): Promise<ThreadListItem[]> {
  if (scope === "drafts" || FULL_PAGE_SCOPES.has(scope)) return Promise.resolve([]);
  switch (scope) {
    case "followups":
      // Follow-ups (issue #26): threads opted into follow-up that are now
      // overdue without a reply. Cross-mailbox by design.
      return listDueFollowups(userId);
    case "assigned":
      // Assigned-to-me (#27) spans every mailbox the user is a member of,
      // filtered on thread_assignments.assignee_id. The resolved tab uses its
      // own list component, so the thread list stays empty there.
      return showResolvedAssignments ? Promise.resolve([]) : listAssignedToUser(userId);
    case "spam":
      // Spam (#74) spans every mailbox — reported-spam messages were
      // auto-archived so this view is the only place to review them.
      return listSpamReportedThreads(userId);
    case "starred":
      // Starred view — cross-mailbox listing of every thread the user has
      // hit ★ on. Includes archived rows so it doubles as a "saved for later"
      // stash. See listStarredThreads.
      return listStarredThreads(userId);
    case "archived":
      // Archived view (#125): only archived threads — cross-mailbox so
      // anything the user has previously archived is findable in one place,
      // with includeMuted so muted-and-archived rows surface too.
      return listThreads(userId, { archivedOnly: true, includeMuted: true });
    case "sent":
      return listThreads(userId, { sentOnly: true, includeMuted: true });
    case "trash":
      return listThreads(userId, { trashedOnly: true, includeMuted: true });
    case "all":
      return listThreads(userId, { includeMuted: true, unreadFirst: true });
  }
  // Per-mailbox views hide muted threads; the unified "all" / domain views
  // show them so muted mail is still findable without leaving the inbox UI.
  if (domainId !== null) {
    return listThreads(userId, { domainId, includeMuted: true, unreadFirst: true });
  }
  return listThreads(userId, { mailboxId: scope, includeMuted: false, unreadFirst: true });
}

// The address-book lookup holds Sets and a Map, which cannot be passed to a
// client component; ReaderProvider rebuilds them from these arrays.
function serializeContacts(
  lookup: Awaited<ReturnType<typeof getContactsLookup>> | null,
): SerializedContacts {
  if (!lookup) return { emails: [], tz: [] };
  return {
    emails: Array.from(lookup.emails),
    tz: Array.from(lookup.tzByEmail, ([email, v]) => [email, v.tz, v.source]),
  };
}

// Conditionally wraps the layout body in the section's UI context
// provider. Contacts has a drawer body that needs
// to share state with the page body — the provider hosts that. Settings
// doesn't need one (its drawer is purely scroll-anchor based).
function SectionDrawerWrap({
  mode,
  contactsIdentities,
  initialContactsMailbox,
  children,
}: {
  mode: "contacts" | "none";
  contactsIdentities: Awaited<ReturnType<typeof listIdentities>>;
  initialContactsMailbox: string;
  children: React.ReactNode;
}) {
  if (mode === "contacts") {
    return (
      <ContactsUIProvider
        identities={contactsIdentities}
        initialMailboxFilter={initialContactsMailbox}
      >
        {children}
      </ContactsUIProvider>
    );
  }
  return <>{children}</>;
}

interface SearchMailbox {
  id: string;
  local_part: string;
  domain_name: string;
}

const PAGE_TITLES: Record<string, string> = {
  settings: "Settings",
  contacts: "Contacts",
  templates: "Templates",
  help: "Help",
  aliases: "Aliases",
  scheduled: "Scheduled",
};

function TopBar({ mailboxes, scope }: { mailboxes: SearchMailbox[]; scope: string }) {
  return (
    <div className="px-4 py-2.5">
      <div className="max-w-2xl flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SearchBar mailboxes={mailboxes} defaultScope={scope} />
        </div>
        <OfflineIndicator />
      </div>
    </div>
  );
}

// Categories the auto-categorizer emits. Anything outside this set in the
// URL is silently ignored and we fall back to "primary".
function readAssignmentStatusFromHeaders(
  headerStore: Awaited<ReturnType<typeof headers>>,
): AssignmentStatus {
  const candidate =
    headerStore.get("next-url") ?? headerStore.get("referer") ?? null;
  if (!candidate) return "active";
  try {
    const u = new URL(candidate, "http://localhost");
    return parseAssignmentStatus(u.searchParams.get("status"));
  } catch {
    return "active";
  }
}

function readMailboxParamFromHeaders(
  headerStore: Awaited<ReturnType<typeof headers>>,
): string {
  const candidate =
    headerStore.get("next-url") ?? headerStore.get("referer") ?? null;
  if (!candidate) return "all";
  try {
    const u = new URL(candidate, "http://localhost");
    return u.searchParams.get("mailbox") ?? "all";
  } catch {
    return "all";
  }
}

function SignInPrompt() {
  return (
    <div className="flex h-screen items-center justify-center text-center px-6">
      <div className="max-w-md">
        <h1 className="text-xl font-semibold mb-2">Sign in required</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          orange-inbox expects Cloudflare Access in front of the host Worker. In production,
          Access redirects unauthenticated users to log in. For local development, set the
          <code className="mx-1 px-1.5 py-0.5 bg-neutral-200 dark:bg-neutral-800 rounded">DEV_USER_EMAIL</code>
          environment variable.
        </p>
      </div>
    </div>
  );
}

function FirstMailboxPrompt() {
  return (
    <div className="flex-1 flex items-center justify-center text-center px-6">
      <div className="max-w-md">
        <h2 className="text-lg font-semibold mb-2">Add your first mail domain</h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
          Open <a href="/inbox/settings" className="text-[var(--color-brand)] underline">Settings</a> to
          add a mail domain. Adding a domain creates a default catch-all mailbox you own. Once
          Email Routing on that domain points at the orange-inbox-email Worker, mail starts
          landing here.
        </p>
      </div>
    </div>
  );
}
