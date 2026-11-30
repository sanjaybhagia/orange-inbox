// Mail lives in the single D1 database bound as `DB`. Upstream supports
// overflow mail databases; this fork runs one, so these helpers return
// env.DB without a lookup. They keep upstream's names so upstream changes
// still merge cleanly.

import type { Env } from "./types";

export function getMailDbForThread(env: Env, threadId: string): D1Database {
  void threadId;
  return env.DB;
}

export function getMailDbForNewThread(env: Env): { db: D1Database; mailDbId: string } {
  return { db: env.DB, mailDbId: "primary" };
}

export function getActiveMailDbs(env: Env): { id: string; db: D1Database }[] {
  return [{ id: "primary", db: env.DB }];
}

export interface ThreadIndexUpsert {
  threadId: string;
  mailboxId: string;
  mailDbId: string;
  subjectNormalized: string;
  lastMessageAt: number;
  unreadDelta: number;
  lastMessageId: string;
  lastSubject: string | null;
  lastFromAddr: string | null;
  lastFromName: string | null;
  lastSnippet: string | null;
  createdAt?: number;
  // Three-state on UPDATE (INSERT only honours `true` — new rows default to
  // archived = 0):
  //   true       — set archived = 1 (muted / blocked-sender stays out of inbox)
  //   false      — set archived = 0 (new inbound re-surfaces a previously
  //                archived thread; matches the store.ts comments that only
  //                muted/blocked threads stay archived on new activity)
  //   undefined  — leave the existing archived value alone (no caller today)
  forceArchived?: boolean;
  // Opt-in auto-archive (0055). When set, stamps threads_index.auto_archived_at
  // on INSERT so the digest banner can count "filed in the last day" and the
  // UI can offer undo. Only ever passed for new marketing/quiet threads, which
  // always take the INSERT branch — so we don't touch it in the conflict UPDATE.
  autoArchivedAt?: number;
}

export async function upsertThreadIndex(env: Env, p: ThreadIndexUpsert): Promise<void> {
  const created = p.createdAt ?? Math.floor(Date.now() / 1000);
  const archivedClause =
    p.forceArchived === true
      ? ", archived = 1"
      : p.forceArchived === false
        ? ", archived = 0"
        : "";
  const insertArchived = p.forceArchived === true ? 1 : 0;
  await env.DB
    .prepare(
      `INSERT INTO threads_index
         (thread_id, mailbox_id, mail_db_id, subject_normalized,
          last_message_at, message_count, unread_count,
          archived, starred,
          last_message_id, last_subject, last_from_addr, last_from_name, last_snippet,
          created_at, auto_archived_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (thread_id) DO UPDATE SET
         last_message_at  = MAX(threads_index.last_message_at, excluded.last_message_at),
         message_count    = threads_index.message_count + 1,
         unread_count     = threads_index.unread_count + ?,
         last_message_id  = excluded.last_message_id,
         last_subject     = excluded.last_subject,
         last_from_addr   = excluded.last_from_addr,
         last_from_name   = excluded.last_from_name,
         last_snippet     = excluded.last_snippet${archivedClause}`,
    )
    .bind(
      p.threadId, p.mailboxId, p.mailDbId, p.subjectNormalized,
      p.lastMessageAt, p.unreadDelta, insertArchived,
      p.lastMessageId, p.lastSubject, p.lastFromAddr, p.lastFromName, p.lastSnippet,
      created, p.autoArchivedAt ?? null,
      p.unreadDelta,
    )
    .run();
}

// Read the muted flag for a thread from threads_index. Returns false for
// new threads (no row yet) and on lookup failure.
export async function isThreadMuted(env: Env, threadId: string): Promise<boolean> {
  try {
    const row = await env.DB
      .prepare("SELECT muted FROM threads_index WHERE thread_id = ?")
      .bind(threadId)
      .first<{ muted: number }>();
    return row?.muted === 1;
  } catch {
    return false;
  }
}
