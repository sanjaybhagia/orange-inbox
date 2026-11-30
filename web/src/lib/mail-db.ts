import { getDb } from "./db";

// Mail lives in the single D1 database bound as `DB`. Upstream supports
// spreading threads across overflow databases; this fork runs one database,
// so these helpers return the primary binding without a lookup. They keep
// upstream's names so upstream changes still merge cleanly.

interface MailDbRow {
  id: string;
  binding_name: string;
  display_name: string | null;
  soft_max_bytes: number | null;
  hard_max_bytes: number | null;
  byte_estimate: number;
  active: number;
}

export const PRIMARY_MAIL_DB_ID = "primary";

export function getMailDbForThread(threadId: string): D1Database {
  void threadId;
  return getDb();
}

export function getMailDbForNewThread(): { db: D1Database; mailDbId: string } {
  return { db: getDb(), mailDbId: PRIMARY_MAIL_DB_ID };
}

export function getActiveMailDbs(): { id: string; db: D1Database }[] {
  return [{ id: PRIMARY_MAIL_DB_ID, db: getDb() }];
}

export function getAllMailDbs(): { id: string; db: D1Database; binding_name: string }[] {
  return [{ id: PRIMARY_MAIL_DB_ID, db: getDb(), binding_name: "DB" }];
}

// Storage stats for the UI capacity bar. Returns one row per registered DB
// plus an aggregate so the sidebar can show a single bar without a second
// fetch.
export interface StorageStats {
  total_used: number;
  total_soft: number;     // sum of soft_max_bytes (treating NULL as 0 for the bar denominator)
  total_hard: number;
  any_warning: boolean;   // some DB > 80% of its soft cap
  any_soft_full: boolean; // some DB at/above soft cap
  any_hard_full: boolean; // some DB at/above hard cap
  dbs: {
    id: string;
    display_name: string | null;
    binding_name: string;
    byte_estimate: number;
    soft_max_bytes: number | null;
    hard_max_bytes: number | null;
    active: number;
    state: "ok" | "warning" | "soft_full" | "hard_full";
  }[];
}

export async function getStorageStats(): Promise<StorageStats> {
  const { results } = await getDb()
    .prepare(
      `SELECT id, binding_name, display_name, soft_max_bytes, hard_max_bytes,
              byte_estimate, active
         FROM mail_dbs
        ORDER BY created_at`,
    )
    .all<MailDbRow>();
  const rows = results ?? [];
  const dbs = rows.map(r => ({
    id: r.id,
    display_name: r.display_name,
    binding_name: r.binding_name,
    byte_estimate: r.byte_estimate,
    soft_max_bytes: r.soft_max_bytes,
    hard_max_bytes: r.hard_max_bytes,
    active: r.active,
    state: stateFor(r),
  }));
  return {
    total_used: rows.reduce((a, r) => a + r.byte_estimate, 0),
    total_soft: rows.reduce((a, r) => a + (r.soft_max_bytes ?? 0), 0),
    total_hard: rows.reduce((a, r) => a + (r.hard_max_bytes ?? 0), 0),
    any_warning: dbs.some(d => d.state !== "ok"),
    any_soft_full: dbs.some(d => d.state === "soft_full" || d.state === "hard_full"),
    any_hard_full: dbs.some(d => d.state === "hard_full"),
    dbs,
  };
}

function stateFor(r: MailDbRow): "ok" | "warning" | "soft_full" | "hard_full" {
  if (r.hard_max_bytes != null && r.byte_estimate >= r.hard_max_bytes) return "hard_full";
  if (r.soft_max_bytes != null && r.byte_estimate >= r.soft_max_bytes) return "soft_full";
  if (r.soft_max_bytes != null && r.byte_estimate >= r.soft_max_bytes * 0.8) return "warning";
  return "ok";
}

// Upserts a thread row in `threads_index` (control DB). Called by both the
// outbound send path and the inbound email-worker after they've written the
// message itself into the thread's mail DB. Bumps message_count, refreshes
// last-message snippet fields, and conditionally bumps unread_count when the
// new message was inbound.
export interface ThreadIndexUpsert {
  threadId: string;
  mailboxId: string;
  mailDbId: string;
  subjectNormalized: string;
  lastMessageAt: number;
  unreadDelta: number;                   // 0 for outbound, 1 for inbound
  lastMessageId: string;
  lastSubject: string | null;
  lastFromAddr: string | null;
  lastFromName: string | null;
  lastSnippet: string | null;
  // For new-thread inserts only — created_at on the row.
  createdAt?: number;
}

export async function upsertThreadIndex(p: ThreadIndexUpsert): Promise<void> {
  const created = p.createdAt ?? Math.floor(Date.now() / 1000);
  await getDb()
    .prepare(
      `INSERT INTO threads_index
         (thread_id, mailbox_id, mail_db_id, subject_normalized,
          last_message_at, message_count, unread_count,
          archived, starred,
          last_message_id, last_subject, last_from_addr, last_from_name, last_snippet,
          created_at)
       VALUES
         (?, ?, ?, ?,
          ?, 1, ?,
          0, 0,
          ?, ?, ?, ?, ?,
          ?)
       ON CONFLICT (thread_id) DO UPDATE SET
         last_message_at  = MAX(threads_index.last_message_at, excluded.last_message_at),
         message_count    = threads_index.message_count + 1,
         unread_count     = threads_index.unread_count + ?,
         last_message_id  = excluded.last_message_id,
         last_subject     = excluded.last_subject,
         last_from_addr   = excluded.last_from_addr,
         last_from_name   = excluded.last_from_name,
         last_snippet     = excluded.last_snippet`,
    )
    .bind(
      p.threadId,
      p.mailboxId,
      p.mailDbId,
      p.subjectNormalized,
      p.lastMessageAt,
      p.unreadDelta,
      p.lastMessageId,
      p.lastSubject,
      p.lastFromAddr,
      p.lastFromName,
      p.lastSnippet,
      created,
      p.unreadDelta,
    )
    .run();
}
