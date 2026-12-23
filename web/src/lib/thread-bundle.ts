import type { ServerTiming } from "./server-timing";
import { getDb, getEnv } from "./db";
import type { AttachmentRow, ThreadDetail, ThreadMessage } from "./queries";
import type { ThreadAssignment } from "./assignments";
import type { ThreadNote } from "./thread-notes";
import { defaultExpandedIds } from "./thread-expand";

// Everything the reader needs to show one thread, in one object: the thread
// head, its messages and attachments, the assignment, the internal notes and
// the HTML bodies of the messages that start expanded.
//
// The browser keeps these in memory (see thread-store.ts) and fetches them
// for the whole visible list in a few batched requests, so opening a thread
// renders from memory instead of waiting on a server round trip.
export interface ThreadBundle {
  detail: ThreadDetail;
  assignment: ThreadAssignment | null;
  notes: ThreadNote[];
  // message id -> HTML body. Only messages that start expanded, and only
  // bodies under INLINE_HTML_MAX_BYTES; the rest load on demand from
  // /api/messages/<id>/html as before.
  html: Record<string, string>;
  // Changes whenever anything shown in the reader changes. The browser
  // compares it with the stamp returned by the open call to decide whether
  // its cached copy is still current.
  stamp: string;
}

// Most threads per request. Each thread can cost up to two R2 reads, and a
// Worker request has a subrequest budget, so batches stay small.
export const BUNDLE_BATCH_MAX = 12;
const INLINE_HTML_MAX_BYTES = 400_000;
const INLINE_HTML_MAX_PER_REQUEST = 30;

// One SQL expression for the freshness stamp so the bundle query and the
// open call can never disagree. Covers every field the reader displays that
// can change after the fact: counts and flags on the thread row, the notes
// and the assignment. Per-message read flags are left out on purpose —
// nothing in the reader shows them, and opening a thread changes them.
export const THREAD_STAMP_SQL = `(
  ti.message_count || '.' || ti.last_message_at || '.' || ti.starred || ti.archived || ti.muted || ti.pinned
  || '.' || COALESCE(ti.deleted_at, '') || '.' || ti.follow_up_enabled
  || '.' || COALESCE(ti.follow_up_minutes, '') || '.' || COALESCE(ti.follow_up_days, '')
  || '.' || (SELECT COUNT(*) || ':' || COALESCE(MAX(n.created_at), 0) FROM thread_notes n WHERE n.thread_id = ti.thread_id)
  || '.' || COALESCE((SELECT ta.assignee_id || ':' || ta.assigned_at || ':' || COALESCE(ta.resolved_at, '')
                        FROM thread_assignments ta WHERE ta.thread_id = ti.thread_id), '')
)`;

type HeadRow = ThreadDetail["thread"] & { stamp: string };
type MessageRow = Omit<
  ThreadMessage,
  "attachments" | "sent_by_email" | "sent_by_display_name"
> & { thread_id: string; sent_by_user_id: string | null };
type AssignmentRow = ThreadAssignment;
type NoteRow = ThreadNote;

// Loads bundles for the given threads. Threads the user cannot read (or that
// no longer exist) are simply absent from the result.
//
// Every statement joins user_mailbox_access for the caller, so each one
// enforces access by itself; that is what lets them all run in a single D1
// round trip instead of waiting on a separate access check first.
//
// This fork keeps mail in the control database (see mail-db.ts), so the
// message queries can share the batch. If mail ever moves to overflow
// databases, the message and attachment statements need to be grouped per
// mail database instead.
export async function getThreadBundles(
  userId: string,
  threadIds: string[],
  opts: { inlineHtml?: boolean; timing?: ServerTiming } = {},
): Promise<Map<string, ThreadBundle>> {
  const out = new Map<string, ThreadBundle>();
  const ids = Array.from(new Set(threadIds)).slice(0, BUNDLE_BATCH_MAX);
  if (ids.length === 0) return out;

  const db = getDb();
  const marks = ids.map(() => "?").join(",");

  const batchStartedAt = Date.now();
  const [headRes, messageRes, attachmentRes, assignmentRes, noteRes] = await db.batch([
    db
      .prepare(
        `SELECT ti.thread_id AS id, ti.subject_normalized, ti.last_message_at,
                ti.message_count, ti.unread_count, ti.starred, ti.archived,
                ti.muted, ti.pinned, ti.deleted_at,
                ti.follow_up_enabled, ti.follow_up_days, ti.follow_up_minutes,
                d.name AS domain_name,
                mb.id AS mailbox_id, mb.local_part AS mailbox_local_part,
                uma.role AS user_role,
                ${THREAD_STAMP_SQL} AS stamp
           FROM threads_index ti
           INNER JOIN mailboxes mb ON mb.id = ti.mailbox_id
           INNER JOIN domains d ON d.id = mb.domain_id
           INNER JOIN user_mailbox_access uma
                   ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?
          WHERE ti.thread_id IN (${marks})`,
      )
      .bind(userId, ...ids),
    db
      .prepare(
        `SELECT m.id, m.thread_id, m.message_id_header, m.direction, m.from_addr,
                m.from_name, m.to_json, m.cc_json, m.subject, m.date, m.snippet,
                m.text_body, m.html_r2_key, m.read, m.starred, m.sent_by_user_id,
                m.auth_results, m.first_contact, m.reply_to_addr
           FROM messages m
           INNER JOIN user_mailbox_access uma
                   ON uma.mailbox_id = m.mailbox_id AND uma.user_id = ?
          WHERE m.thread_id IN (${marks})
          ORDER BY m.date ASC`,
      )
      .bind(userId, ...ids),
    db
      .prepare(
        `SELECT a.id, a.message_id, a.filename, a.content_type, a.size,
                a.inline_cid, a.is_executable
           FROM attachments a
           INNER JOIN messages m ON m.id = a.message_id
           INNER JOIN user_mailbox_access uma
                   ON uma.mailbox_id = m.mailbox_id AND uma.user_id = ?
          WHERE m.thread_id IN (${marks})
          ORDER BY a.id ASC`,
      )
      .bind(userId, ...ids),
    db
      .prepare(
        `SELECT ta.thread_id, ta.assignee_id, ta.assigned_by, ta.assigned_at,
                ta.resolved_at, ta.resolved_by,
                u.email         AS assignee_email,
                u.display_name  AS assignee_display_name,
                ru.email        AS resolved_by_email,
                ru.display_name AS resolved_by_display_name
           FROM thread_assignments ta
           INNER JOIN threads_index ti ON ti.thread_id = ta.thread_id
           INNER JOIN user_mailbox_access uma
                   ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?
           LEFT JOIN users u  ON u.id  = ta.assignee_id
           LEFT JOIN users ru ON ru.id = ta.resolved_by
          WHERE ta.thread_id IN (${marks})`,
      )
      .bind(userId, ...ids),
    db
      .prepare(
        `SELECT n.id, n.thread_id, n.user_id, n.body, n.created_at,
                u.email        AS user_email,
                u.display_name AS user_display_name
           FROM thread_notes n
           INNER JOIN threads_index ti ON ti.thread_id = n.thread_id
           INNER JOIN user_mailbox_access uma
                   ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?
           LEFT JOIN users u ON u.id = n.user_id
          WHERE n.thread_id IN (${marks})
          ORDER BY n.created_at ASC`,
      )
      .bind(userId, ...ids),
  ]);

  opts.timing?.add("db", Date.now() - batchStartedAt);

  const heads = (headRes.results ?? []) as unknown as HeadRow[];
  if (heads.length === 0) return out;
  // The head query is the authority on which threads the caller may see.
  const allowed = new Set(heads.map(h => h.id));

  const messageRows = ((messageRes.results ?? []) as unknown as MessageRow[]).filter(m =>
    allowed.has(m.thread_id),
  );
  const allowedMessageIds = new Set(messageRows.map(m => m.id));

  const attachmentsByMessage = new Map<string, AttachmentRow[]>();
  for (const a of (attachmentRes.results ?? []) as unknown as AttachmentRow[]) {
    if (!allowedMessageIds.has(a.message_id)) continue;
    const list = attachmentsByMessage.get(a.message_id);
    if (list) list.push(a);
    else attachmentsByMessage.set(a.message_id, [a]);
  }

  const assignmentByThread = new Map<string, AssignmentRow>();
  for (const a of (assignmentRes.results ?? []) as unknown as AssignmentRow[]) {
    if (allowed.has(a.thread_id)) assignmentByThread.set(a.thread_id, a);
  }

  const notesByThread = new Map<string, NoteRow[]>();
  for (const n of (noteRes.results ?? []) as unknown as NoteRow[]) {
    if (!allowed.has(n.thread_id)) continue;
    const list = notesByThread.get(n.thread_id);
    if (list) list.push(n);
    else notesByThread.set(n.thread_id, [n]);
  }

  const messagesByThread = new Map<string, MessageRow[]>();
  for (const m of messageRows) {
    const list = messagesByThread.get(m.thread_id);
    if (list) list.push(m);
    else messagesByThread.set(m.thread_id, [m]);
  }

  // Second round trip, all in parallel: who sent the outbound messages, and
  // the HTML bodies of the messages that start expanded.
  const senderIds = Array.from(
    new Set(messageRows.map(m => m.sent_by_user_id).filter((x): x is string => !!x)),
  );
  const senderLookup = (async () => {
    const map = new Map<string, { email: string | null; display_name: string | null }>();
    if (senderIds.length === 0) return map;
    const { results } = await db
      .prepare(
        `SELECT id, email, display_name FROM users WHERE id IN (${senderIds.map(() => "?").join(",")})`,
      )
      .bind(...senderIds)
      .all<{ id: string; email: string | null; display_name: string | null }>();
    for (const u of results ?? []) map.set(u.id, { email: u.email, display_name: u.display_name });
    return map;
  })();

  const htmlWanted: { messageId: string; key: string }[] = [];
  if (opts.inlineHtml !== false) {
    // Request order is list order, so the threads at the top of the list get
    // their bodies first if the per-request cap is reached.
    for (const id of ids) {
      const rows = messagesByThread.get(id);
      if (!rows) continue;
      const expanded = new Set(defaultExpandedIds(rows));
      for (const m of rows) {
        if (m.html_r2_key && expanded.has(m.id) && htmlWanted.length < INLINE_HTML_MAX_PER_REQUEST) {
          htmlWanted.push({ messageId: m.id, key: m.html_r2_key });
        }
      }
    }
  }
  const bodiesStartedAt = Date.now();
  const htmlLookup = Promise.all(
    htmlWanted.map(async ({ messageId, key }) => {
      try {
        const obj = await getEnv().RAW_MAIL.get(key);
        if (!obj) return null;
        if (obj.size > INLINE_HTML_MAX_BYTES) {
          // Too big to ship up front; the reader fetches it when shown.
          await obj.body.cancel();
          return null;
        }
        return [messageId, await obj.text()] as const;
      } catch (err) {
        // A missing or unreadable body must not fail the whole batch.
        console.error("thread bundle: html body read failed", err);
        return null;
      }
    }),
  );

  const [senderMap, htmlEntries] = await Promise.all([
    senderLookup,
    htmlLookup.then(entries => {
      if (htmlWanted.length > 0) {
        opts.timing?.add("storage", Date.now() - bodiesStartedAt, `${htmlWanted.length} bodies`);
      }
      return entries;
    }),
  ]);
  const htmlByMessage = new Map<string, string>();
  for (const e of htmlEntries) if (e) htmlByMessage.set(e[0], e[1]);

  for (const head of heads) {
    const { stamp, ...thread } = head;
    const html: Record<string, string> = {};
    const messages: ThreadMessage[] = (messagesByThread.get(head.id) ?? []).map(m => {
      const { sent_by_user_id, thread_id: _thread, ...rest } = m;
      void _thread;
      const sender = sent_by_user_id ? senderMap.get(sent_by_user_id) ?? null : null;
      const body = htmlByMessage.get(m.id);
      if (body !== undefined) html[m.id] = body;
      return {
        ...rest,
        sent_by_email: sender?.email ?? null,
        sent_by_display_name: sender?.display_name ?? null,
        attachments: attachmentsByMessage.get(m.id) ?? [],
      };
    });
    out.set(head.id, {
      detail: { thread, messages },
      assignment: assignmentByThread.get(head.id) ?? null,
      notes: notesByThread.get(head.id) ?? [],
      html,
      stamp,
    });
  }
  return out;
}

export async function getThreadBundle(
  userId: string,
  threadId: string,
): Promise<ThreadBundle | null> {
  return (await getThreadBundles(userId, [threadId])).get(threadId) ?? null;
}
