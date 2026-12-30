import { getDb } from "./db";
import { getActiveMailDbs, getMailDbForThread } from "./mail-db";

export interface DomainRow {
  id: string;
  name: string;
  display_name: string | null;
}

// Domains the user can see — they have access to at least one mailbox on the
// domain. Admins should use `listAllDomains` instead so they can manage
// domains they have no mailbox access on.
export async function listDomainsForUser(userId: string): Promise<DomainRow[]> {
  const { results } = await getDb()
    .prepare(
      `SELECT DISTINCT d.id, d.name, d.display_name
         FROM domains d
         INNER JOIN mailboxes mb ON mb.domain_id = d.id
         INNER JOIN user_mailbox_access uma
           ON uma.mailbox_id = mb.id AND uma.user_id = ?
        ORDER BY d.name`,
    )
    .bind(userId)
    .all<DomainRow>();
  return results ?? [];
}

// Every domain in the system. Admin-only entry point for the management UI.
export async function listAllDomains(): Promise<DomainRow[]> {
  const { results } = await getDb()
    .prepare(`SELECT id, name, display_name FROM domains ORDER BY name`)
    .all<DomainRow>();
  return results ?? [];
}

export interface MailboxRow {
  id: string;
  domain_id: string;
  domain_name: string;
  local_part: string;
  display_name: string | null;
  is_catch_all: number;
  role: "owner" | "member" | "reader";
  member_count: number;
  is_shared: number;
  // Number of unread threads currently visible in this mailbox's inbox view —
  // i.e. matching the same archived filter as `listThreads`. Muted
  // threads are intentionally counted: a per-mailbox badge that ignores muted
  // can leave the user wondering where the unread count came from on the "all
  // inboxes" badge. The per-mailbox listing hides muted, but the count keeps
  // them so the badge math is consistent across views.
  unread_count: number;
  // User's manual sort position from drag-to-reorder (issue #52). 0 means
  // "unordered" — keep alphabetical default. Non-zero values lead the
  // alphabetical tail in the sidebar.
  sort_order: number;
}

// Mailboxes the user can read from. The sidebar groups these under domain
// headers. `is_shared` is just `member_count > 1`, surfaced for the UI badge.
//
// `unread_count` is the number of threads in `threads_index` for this mailbox
// that have unread_count > 0 and are visible in the inbox listing (not
// archived). Computed via a correlated subquery so
// each row stays a single round-trip — `threads_index` already has
// `(mailbox_id, archived, last_message_at)` covered by the listing index.
export async function listMailboxesForUser(userId: string): Promise<MailboxRow[]> {
  const { results } = await getDb()
    .prepare(
      `SELECT mb.id, mb.domain_id, d.name AS domain_name, mb.local_part,
              mb.display_name, mb.is_catch_all, uma.role, uma.sort_order,
              (SELECT COUNT(*) FROM user_mailbox_access WHERE mailbox_id = mb.id) AS member_count,
              CASE WHEN (SELECT COUNT(*) FROM user_mailbox_access WHERE mailbox_id = mb.id) > 1
                   THEN 1 ELSE 0 END AS is_shared,
              (SELECT COUNT(*) FROM threads_index ti
                WHERE ti.mailbox_id = mb.id
                  AND ti.unread_count > 0
                  AND ti.archived = 0
                  AND ti.deleted_at IS NULL
              ) AS unread_count
         FROM mailboxes mb
         INNER JOIN user_mailbox_access uma ON uma.mailbox_id = mb.id
         INNER JOIN domains d ON d.id = mb.domain_id
        WHERE uma.user_id = ?
        -- sort_order = 0 is the "unordered" default → those rows fall
        -- through to the alphabetical tie-break below. Any row the user
        -- has explicitly dragged (sort_order >= 1) leads.
        ORDER BY CASE WHEN uma.sort_order = 0 THEN 1 ELSE 0 END,
                 uma.sort_order, d.name, mb.local_part`,
    )
    .bind(userId)
    .all<MailboxRow>();
  return results ?? [];
}

export interface ThreadListItem {
  id: string;
  subject_normalized: string;
  last_message_at: number;
  message_count: number;
  unread_count: number;
  starred: number;
  archived: number;
  muted: number;
  pinned: number;
  // Follow-up (issue #26). When `follow_up_enabled = 1` the thread is
  // a candidate for the Follow-ups view: it surfaces once `last_message_at`
  // is older than the configured cadence AND the most-recent message is
  // outbound (latter check happens at listDueFollowups time — not stored
  // here). `follow_up_minutes` (migration 0051) supersedes `follow_up_days`
  // when set; NULL on both means "use the global default" (4 days = 5760
  // minutes). The legacy days column lingers so older callers keep working
  // until they migrate to minutes.
  follow_up_enabled: number;
  follow_up_days: number | null;
  follow_up_minutes: number | null;
  domain_id: string;
  domain_name: string;
  mailbox_id: string;
  mailbox_local_part: string;
  last_subject: string | null;
  last_from_addr: string | null;
  last_from_name: string | null;
  last_snippet: string | null;
  // Labels applied to any message in this thread, deduped by label id.
  // Populated by listThreads via JSON_GROUP_ARRAY; see ThreadList rendering.
  labels: { id: string; name: string; color: string | null }[];
}

interface ThreadListRow extends Omit<ThreadListItem, "labels"> {
  labels_json: string | null;
}

// Threads in mailboxes the user has read access to. `mailboxId` filters to
// a single mailbox; absence means "everything I can see" (the All inboxes
// view). Joining user_mailbox_access enforces visibility, so an unauthorised
// mailboxId silently returns empty.
//
// This reads exclusively from the control DB (`threads_index` + `thread_labels`
// + `mailboxes` + `domains` + `user_mailbox_access`). The actual messages live
// in whichever mail DB the thread was created in (resolved per-thread via
// `thread_locations`); listing never has to fan out across mail DBs because
// every field needed for a row in the inbox view is denormalised here.
export async function listThreads(
  userId: string,
  opts: {
    mailboxId?: string;
    domainId?: string;
    limit?: number;
    includeMuted?: boolean;
    // Include archived threads alongside active ones.
    includeArchived?: boolean;
    // Dedicated Archived view — show ONLY archived threads, overriding
    // includeArchived. Used by the /inbox/archived scope so users can browse
    // and restore archived mail.
    archivedOnly?: boolean;
    // Sent view — threads containing a message sent from this app, archived
    // or not.
    sentOnly?: boolean;
    // Trash view — only trashed threads. Every other listing hides them.
    trashedOnly?: boolean;
    // Inbox views: threads with unread mail come before the rest (after
    // pinned ones), newest first within each group.
    unreadFirst?: boolean;
  } = {},
): Promise<ThreadListItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const where = ["uma.user_id = ?"];
  where.push(opts.trashedOnly ? "ti.deleted_at IS NOT NULL" : "ti.deleted_at IS NULL");
  if (opts.trashedOnly) {
    // Trash shows archived and unarchived threads alike.
  } else if (opts.sentOnly) {
    where.push(
      "EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = ti.thread_id AND m.direction = 'outbound')",
    );
  } else if (opts.archivedOnly) {
    where.push("ti.archived = 1");
  } else if (!opts.includeArchived) {
    where.push("ti.archived = 0");
  }
  const binds: unknown[] = [userId];

  // Muted threads are visible in the unified "all" view but hidden from
  // per-mailbox inboxes — caller decides which by passing includeMuted.
  if (!opts.includeMuted) {
    where.push("ti.muted = 0");
  }

  if (opts.mailboxId) {
    where.push("ti.mailbox_id = ?");
    binds.push(opts.mailboxId);
  }

  if (opts.domainId) {
    where.push("mb.domain_id = ?");
    binds.push(opts.domainId);
  }

  // Labels per thread come from `thread_labels` (the cache maintained by the
  // label-apply path). Aggregated via JSON_GROUP_ARRAY to keep the row shape
  // flat — same wire format as before.
  const sql = `
    SELECT
      ti.thread_id AS id,
      ti.subject_normalized,
      ti.last_message_at,
      ti.message_count,
      ti.unread_count,
      ti.starred,
      ti.archived,
      ti.muted,
      ti.pinned,
      ti.follow_up_enabled,
      ti.follow_up_days,
      ti.follow_up_minutes,
      d.id   AS domain_id,
      d.name AS domain_name,
      mb.id  AS mailbox_id,
      mb.local_part AS mailbox_local_part,
      ti.last_subject   AS last_subject,
      ti.last_from_addr AS last_from_addr,
      ti.last_from_name AS last_from_name,
      ti.last_snippet   AS last_snippet,
      (
        SELECT JSON_GROUP_ARRAY(
                 JSON_OBJECT('id', l.id, 'name', l.name, 'color', l.color)
               )
          FROM (
            SELECT l.id, l.name, l.color
              FROM thread_labels tl
              INNER JOIN labels l ON l.id = tl.label_id
             WHERE tl.thread_id = ti.thread_id
             ORDER BY l.name
          ) AS l
      ) AS labels_json
    FROM threads_index ti
    INNER JOIN mailboxes mb ON mb.id = ti.mailbox_id
    INNER JOIN domains d   ON d.id = mb.domain_id
    INNER JOIN user_mailbox_access uma ON uma.mailbox_id = ti.mailbox_id
    WHERE ${where.join(" AND ")}
    ORDER BY ti.pinned DESC,${opts.unreadFirst ? " (ti.unread_count > 0) DESC," : ""} ti.last_message_at DESC
    LIMIT ?
  `;
  binds.push(limit);

  const { results } = await getDb().prepare(sql).bind(...binds).all<ThreadListRow>();
  return (results ?? []).map(parseThreadListRow);
}

function parseThreadListRow(row: ThreadListRow): ThreadListItem {
  let labels: ThreadListItem["labels"] = [];
  if (row.labels_json) {
    try {
      const parsed = JSON.parse(row.labels_json) as ThreadListItem["labels"];
      if (Array.isArray(parsed)) labels = parsed;
    } catch {
      labels = [];
    }
  }
  const { labels_json: _unused, ...rest } = row;
  void _unused;
  return { ...rest, labels };
}

export interface ThreadDetail {
  thread: {
    id: string;
    subject_normalized: string;
    last_message_at: number;
    message_count: number;
    unread_count: number;
    starred: number;
    archived: number;
    muted: number;
    pinned: number;
    // Unix seconds when the thread was moved to Trash; null when not trashed.
    deleted_at: number | null;
    domain_name: string;
    mailbox_id: string;
    mailbox_local_part: string;
    // Caller's role on the thread's mailbox — drives "can the Reply button
    // appear" and similar gates in the reader UI.
    user_role: "owner" | "member" | "reader";
    // Follow-up state (issue #26 + sub-day cadences via migration 0051).
    // `follow_up_enabled` is the per-thread opt-in; `follow_up_minutes`
    // is the cadence override (preferred); `follow_up_days` is the
    // legacy column kept for read-fallback.
    follow_up_enabled: number;
    follow_up_days: number | null;
    follow_up_minutes: number | null;
  };
  messages: ThreadMessage[];
}

export interface AttachmentRow {
  id: string;
  message_id: string;
  filename: string | null;
  content_type: string | null;
  size: number;
  inline_cid: string | null;
  // 1 = parser flagged as executable / dangerous (see email-worker's
  // attachment-safety.ts). UI uses this to render a warning badge and gate
  // the download behind a confirm modal.
  is_executable: number;
}

export interface ThreadMessage {
  id: string;
  message_id_header: string;
  direction: "inbound" | "outbound";
  from_addr: string;
  from_name: string | null;
  to_json: string;
  cc_json: string | null;
  subject: string | null;
  date: number;
  snippet: string | null;
  text_body: string | null;
  html_r2_key: string | null;
  read: number;
  starred: number;
  // Internal attribution for shared mailboxes — populated for outbound only.
  sent_by_email: string | null;
  sent_by_display_name: string | null;
  // 0018: trust signals. Populated for inbound only; outbound rows leave
  // these as null/0 since we don't compute auth on our own sends.
  //   auth_results   — JSON {spf,dkim,dmarc,from_domain} or null
  //   first_contact  — 1 the first time this from_addr was seen in the mailbox
  //   reply_to_addr  — bare Reply-To, only when it differs from from_addr
  auth_results: string | null;
  first_contact: number;
  reply_to_addr: string | null;
  attachments: AttachmentRow[];
}

// The thread head (visibility check + listing-style fields) comes from the
// control DB — `threads_index` already has everything the reader header
// needs, and joining mailboxes/domains/uma there enforces access.
//
// Messages and attachments live in the thread's mail DB, which we resolve
// via `thread_locations` (defaulting to 'primary' when no row exists). The
// `users` join — needed for `sent_by_email/display_name` on outbound
// messages — happens in the control DB after the message rows come back,
// rather than as a JOIN, since users live in control and messages don't.
export async function getThreadDetail(userId: string, threadId: string): Promise<ThreadDetail | null> {
  // The access check (head) and the mail-DB lookup are independent, so they
  // run together; no message data is read until head confirms access.
  const headQuery = getDb()
    .prepare(
      `SELECT ti.thread_id AS id, ti.subject_normalized, ti.last_message_at,
              ti.message_count, ti.unread_count, ti.starred, ti.archived,
              ti.muted, ti.pinned, ti.deleted_at,
              ti.follow_up_enabled, ti.follow_up_days, ti.follow_up_minutes,
              d.name AS domain_name,
              mb.id AS mailbox_id, mb.local_part AS mailbox_local_part,
              uma.role AS user_role
         FROM threads_index ti
         INNER JOIN mailboxes mb ON mb.id = ti.mailbox_id
         INNER JOIN domains d ON d.id = mb.domain_id
         INNER JOIN user_mailbox_access uma ON uma.mailbox_id = ti.mailbox_id
        WHERE ti.thread_id = ? AND uma.user_id = ?`,
    )
    .bind(threadId, userId)
    .first<ThreadDetail["thread"]>();
  const [head, mailDb] = await Promise.all([headQuery, getMailDbForThread(threadId)]);
  if (!head) return null;

  // sent_by_user_id is resolved to email + display_name with a follow-up
  // users lookup below.
  type RawMessageRow = Omit<
    ThreadMessage,
    | "attachments"
    | "sent_by_email"
    | "sent_by_display_name"
  > & {
    sent_by_user_id: string | null;
  };

  // Messages and attachments only need the thread id, so fetch both at once.
  const messagesQuery = mailDb
    .prepare(
      `SELECT m.id, m.message_id_header, m.direction, m.from_addr, m.from_name,
              m.to_json, m.cc_json, m.subject, m.date, m.snippet, m.text_body,
              m.html_r2_key, m.read, m.starred, m.sent_by_user_id,
              m.auth_results, m.first_contact, m.reply_to_addr
         FROM messages m
        WHERE m.thread_id = ?
        ORDER BY m.date ASC`,
    )
    .bind(threadId)
    .all<RawMessageRow>();
  // One round-trip for all attachments in the thread; bucket by message_id.
  // Avoids an N+1 across messages without joining/duplicating message columns.
  const attachmentsQuery = mailDb
    .prepare(
      `SELECT a.id, a.message_id, a.filename, a.content_type, a.size, a.inline_cid,
              a.is_executable
         FROM attachments a
         INNER JOIN messages m ON m.id = a.message_id
        WHERE m.thread_id = ?
        ORDER BY a.id ASC`,
    )
    .bind(threadId)
    .all<AttachmentRow>();
  const [{ results }, { results: attachmentRows }] = await Promise.all([
    messagesQuery,
    attachmentsQuery,
  ]);

  const messageRows = results ?? [];

  // Resolve sent_by_user_id → email/display_name via the control DB. Done
  // with a single `WHERE id IN (...)` query rather than N+1.
  const senderIds = Array.from(
    new Set(messageRows.map(m => m.sent_by_user_id).filter((x): x is string => !!x)),
  );
  const senderMap = new Map<string, { email: string | null; display_name: string | null }>();
  // Started before bucketing attachments and awaited just before the
  // messages are assembled.
  const senderLookup = (async () => {
    if (senderIds.length > 0) {
      const placeholders = senderIds.map(() => "?").join(",");
      const { results: userRows } = await getDb()
        .prepare(
          `SELECT id, email, display_name FROM users WHERE id IN (${placeholders})`,
        )
        .bind(...senderIds)
        .all<{ id: string; email: string | null; display_name: string | null }>();
      for (const u of userRows ?? []) {
        senderMap.set(u.id, { email: u.email, display_name: u.display_name });
      }
    }
  })();

  const attachmentsByMessage = new Map<string, AttachmentRow[]>();
  for (const a of attachmentRows ?? []) {
    const list = attachmentsByMessage.get(a.message_id);
    if (list) list.push(a);
    else attachmentsByMessage.set(a.message_id, [a]);
  }

  await senderLookup;

  const messages: ThreadMessage[] = messageRows.map(m => {
    const sender = m.sent_by_user_id ? senderMap.get(m.sent_by_user_id) ?? null : null;
    const { sent_by_user_id: _drop, ...rest } = m;
    void _drop;
    return {
      ...rest,
      sent_by_email: sender?.email ?? null,
      sent_by_display_name: sender?.display_name ?? null,
      attachments: attachmentsByMessage.get(m.id) ?? [],
    };
  });

  return { thread: head, messages };
}

// Threads currently assigned to the given user (issue #27). Powers the
// "Assigned to me" sidebar entry + view. Cross-mailbox by design: a single
// user can be a member of multiple shared mailboxes, and the dashboard wants
// "all the threads I owe somebody a response on" regardless of which mailbox
// the work landed in.
//
// Access is implicit: thread_assignments is gated on assignThread checking
// that the assignee is a member of the mailbox, so anything returned here is
// already visible to `userId`. We still join user_mailbox_access defensively
// in case the user has been removed from a mailbox after being assigned a
// thread there — without the join we'd surface threads the user can no
// longer read.
export async function listAssignedToUser(
  userId: string,
  opts: { limit?: number } = {},
): Promise<ThreadListItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const sql = `
    SELECT
      ti.thread_id AS id,
      ti.subject_normalized,
      ti.last_message_at,
      ti.message_count,
      ti.unread_count,
      ti.starred,
      ti.archived,
      ti.muted,
      ti.pinned,
      d.id   AS domain_id,
      d.name AS domain_name,
      mb.id  AS mailbox_id,
      mb.local_part AS mailbox_local_part,
      ti.last_subject   AS last_subject,
      ti.last_from_addr AS last_from_addr,
      ti.last_from_name AS last_from_name,
      ti.last_snippet   AS last_snippet,
      (
        SELECT JSON_GROUP_ARRAY(
                 JSON_OBJECT('id', l.id, 'name', l.name, 'color', l.color)
               )
          FROM (
            SELECT l.id, l.name, l.color
              FROM thread_labels tl
              INNER JOIN labels l ON l.id = tl.label_id
             WHERE tl.thread_id = ti.thread_id
             ORDER BY l.name
          ) AS l
      ) AS labels_json
    FROM thread_assignments ta
    INNER JOIN threads_index ti ON ti.thread_id = ta.thread_id
    INNER JOIN mailboxes mb     ON mb.id = ti.mailbox_id
    INNER JOIN domains d        ON d.id = mb.domain_id
    INNER JOIN user_mailbox_access uma
            ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?1
    WHERE ta.assignee_id = ?1
      AND ta.resolved_at IS NULL
      AND ti.archived = 0
      AND ti.deleted_at IS NULL
    ORDER BY ti.pinned DESC, ta.assigned_at DESC
    LIMIT ?
  `;
  const { results } = await getDb()
    .prepare(sql)
    .bind(userId, limit)
    .all<ThreadListRow>();
  return (results ?? []).map(parseThreadListRow);
}

// Count of threads currently assigned to the given user. Used by the sidebar
// "Assigned to me" badge. Mirrors the listing's filters (non-archived, user
// still has mailbox access) so the badge can't out-of-sync the view.
export async function countAssignedToUser(userId: string): Promise<number> {
  const row = await getDb()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM thread_assignments ta
         INNER JOIN threads_index ti ON ti.thread_id = ta.thread_id
         INNER JOIN user_mailbox_access uma
                 ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?1
        WHERE ta.assignee_id = ?1
          AND ta.resolved_at IS NULL
          AND ti.archived = 0
          AND ti.deleted_at IS NULL`,
    )
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Threads the user has starred via the ★ button in the reader toolbar.
// Cross-mailbox by design — the star is a personal-organisation primitive
// (analogous to VIPs), so the view spans every mailbox the user can read.
// Archived threads stay in scope: starring is how users save things they
// want to revisit independently of inbox/archive state.
export async function listStarredThreads(
  userId: string,
  opts: { limit?: number } = {},
): Promise<ThreadListItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const sql = `
    SELECT
      ti.thread_id AS id,
      ti.subject_normalized,
      ti.last_message_at,
      ti.message_count,
      ti.unread_count,
      ti.starred,
      ti.archived,
      ti.muted,
      ti.pinned,
      ti.follow_up_enabled,
      ti.follow_up_days,
      ti.follow_up_minutes,
      d.id   AS domain_id,
      d.name AS domain_name,
      mb.id  AS mailbox_id,
      mb.local_part AS mailbox_local_part,
      ti.last_subject   AS last_subject,
      ti.last_from_addr AS last_from_addr,
      ti.last_from_name AS last_from_name,
      ti.last_snippet   AS last_snippet,
      (
        SELECT JSON_GROUP_ARRAY(
                 JSON_OBJECT('id', l.id, 'name', l.name, 'color', l.color)
               )
          FROM (
            SELECT l.id, l.name, l.color
              FROM thread_labels tl
              INNER JOIN labels l ON l.id = tl.label_id
             WHERE tl.thread_id = ti.thread_id
             ORDER BY l.name
          ) AS l
      ) AS labels_json
    FROM threads_index ti
    INNER JOIN mailboxes mb ON mb.id = ti.mailbox_id
    INNER JOIN domains d   ON d.id = mb.domain_id
    INNER JOIN user_mailbox_access uma ON uma.mailbox_id = ti.mailbox_id
    WHERE uma.user_id = ?
      AND ti.starred = 1
      AND ti.deleted_at IS NULL
    ORDER BY ti.last_message_at DESC
    LIMIT ?
  `;
  const { results } = await getDb()
    .prepare(sql)
    .bind(userId, limit)
    .all<ThreadListRow>();
  return (results ?? []).map(parseThreadListRow);
}

// Threads where the user has personally hit "Report spam" on at least one
// message. Backs the /inbox/spam scope — the reported messages were already
// archived by the report-spam handler, so this is the only way to find them
// again. spam_reported_by_user_id lives in the mail-plane DBs, so we fan out
// across active mail DBs to collect candidate thread_ids, then resolve them
// back through threads_index in the control DB.
//
// Includes archived threads by design (every reported-spam thread is
// archived — that's the whole point of giving the user a place to review).
export async function listSpamReportedThreads(
  userId: string,
  opts: { limit?: number } = {},
): Promise<ThreadListItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);

  const mailDbs = await getActiveMailDbs();
  const threadIds = new Set<string>();
  for (const { db } of mailDbs) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT thread_id
           FROM messages
          WHERE spam_reported_by_user_id = ?`,
      )
      .bind(userId)
      .all<{ thread_id: string }>();
    for (const r of results ?? []) threadIds.add(r.thread_id);
  }
  if (threadIds.size === 0) return [];

  const ids = Array.from(threadIds);
  const placeholders = ids.map(() => "?").join(",");
  const sql = `
    SELECT
      ti.thread_id AS id,
      ti.subject_normalized,
      ti.last_message_at,
      ti.message_count,
      ti.unread_count,
      ti.starred,
      ti.archived,
      ti.muted,
      ti.pinned,
      d.id   AS domain_id,
      d.name AS domain_name,
      mb.id  AS mailbox_id,
      mb.local_part AS mailbox_local_part,
      ti.last_subject   AS last_subject,
      ti.last_from_addr AS last_from_addr,
      ti.last_from_name AS last_from_name,
      ti.last_snippet   AS last_snippet,
      (
        SELECT JSON_GROUP_ARRAY(
                 JSON_OBJECT('id', l.id, 'name', l.name, 'color', l.color)
               )
          FROM (
            SELECT l.id, l.name, l.color
              FROM thread_labels tl
              INNER JOIN labels l ON l.id = tl.label_id
             WHERE tl.thread_id = ti.thread_id
             ORDER BY l.name
          ) AS l
      ) AS labels_json
    FROM threads_index ti
    INNER JOIN mailboxes mb ON mb.id = ti.mailbox_id
    INNER JOIN domains d   ON d.id = mb.domain_id
    INNER JOIN user_mailbox_access uma
            ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?
    WHERE ti.thread_id IN (${placeholders})
      AND ti.deleted_at IS NULL
    ORDER BY ti.last_message_at DESC
    LIMIT ?
  `;
  const { results } = await getDb()
    .prepare(sql)
    .bind(userId, ...ids, limit)
    .all<ThreadListRow>();
  return (results ?? []).map(parseThreadListRow);
}

// ─── Follow-up (issue #26) ───────────────────────────────────────────────
//
// "You sent this N days ago and they haven't replied — bump?" Surfaces
// threads where:
//   - follow_up_enabled = 1 (user has opted this thread in)
//   - last_message_at is older than `follow_up_days` (per-thread override)
//     or `defaultDays` (global fallback)
//   - the thread isn't archived or muted (those views are deliberately
//     quiet — nudging them defeats the point)
//   - the most-recent message in the thread is outbound (we're waiting on
//     them, not the other way around)
//
// The first three conditions are decided in SQL against threads_index. The
// last one needs the mail DB: we fan out per-candidate using
// getMailDbForThread and check the most-recent message's direction. The
// candidate set is already filtered by the partial index from migration
// 0034 (only `follow_up_enabled = 1` rows), so this fan-out is bounded by
// "how many threads has the user marked for follow-up" rather than the
// inbox at large. A cached `last_direction` column on threads_index can
// land later if this query gets hot; for v1 the fan-out is fine.
export async function listDueFollowups(
  userId: string,
  // Default cadence in minutes (was days before migration 0051's
  // sub-day support). 4 days = 5760 minutes.
  defaultMinutes = 4 * 1440,
): Promise<ThreadListItem[]> {
  // Cap at 100 so the fan-out below stays bounded even if the user has
  // turned on follow-ups for hundreds of threads. Most-recently-due first
  // (i.e. oldest waiting threads sort to the top so the user attacks the
  // longest-waiting ones first).
  const limit = 100;
  const sql = `
    SELECT
      ti.thread_id AS id,
      ti.subject_normalized,
      ti.last_message_at,
      ti.message_count,
      ti.unread_count,
      ti.starred,
      ti.archived,
      ti.muted,
      ti.pinned,
      ti.follow_up_enabled,
      ti.follow_up_days,
      ti.follow_up_minutes,
      d.id   AS domain_id,
      d.name AS domain_name,
      mb.id  AS mailbox_id,
      mb.local_part AS mailbox_local_part,
      ti.last_subject   AS last_subject,
      ti.last_from_addr AS last_from_addr,
      ti.last_from_name AS last_from_name,
      ti.last_snippet   AS last_snippet,
      (
        SELECT JSON_GROUP_ARRAY(
                 JSON_OBJECT('id', l.id, 'name', l.name, 'color', l.color)
               )
          FROM (
            SELECT l.id, l.name, l.color
              FROM thread_labels tl
              INNER JOIN labels l ON l.id = tl.label_id
             WHERE tl.thread_id = ti.thread_id
             ORDER BY l.name
          ) AS l
      ) AS labels_json
    FROM threads_index ti
    INNER JOIN mailboxes mb ON mb.id = ti.mailbox_id
    INNER JOIN domains d   ON d.id = mb.domain_id
    INNER JOIN user_mailbox_access uma ON uma.mailbox_id = ti.mailbox_id
    WHERE uma.user_id = ?
      AND ti.follow_up_enabled = 1
      AND ti.archived = 0
      AND ti.deleted_at IS NULL
      AND ti.muted = 0
      AND ti.last_message_at < (
        unixepoch() -
        (COALESCE(ti.follow_up_minutes, ti.follow_up_days * 1440, ?) * 60)
      )
    ORDER BY ti.last_message_at ASC
    LIMIT ?
  `;
  const { results } = await getDb()
    .prepare(sql)
    .bind(userId, defaultMinutes, limit)
    .all<ThreadListRow>();
  const candidates = (results ?? []).map(parseThreadListRow);
  if (candidates.length === 0) return [];

  // Filter to threads whose latest message is outbound. Per-thread fan-out
  // against each mail DB — single round-trip per candidate. We could batch
  // by mail DB id, but the candidate cap above plus the partial index keep
  // this O(opted-in threads), which is small in practice.
  const out: ThreadListItem[] = [];
  for (const t of candidates) {
    const db = await getMailDbForThread(t.id);
    const row = await db
      .prepare(
        `SELECT direction FROM messages
          WHERE thread_id = ?
          ORDER BY date DESC
          LIMIT 1`,
      )
      .bind(t.id)
      .first<{ direction: "inbound" | "outbound" }>();
    if (row?.direction === "outbound") out.push(t);
  }
  return out;
}

