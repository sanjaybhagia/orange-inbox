import type { AttachmentRow, ThreadDetail, ThreadMessage } from "@/lib/queries";
import type { ContactsLookup } from "@/lib/contacts";
import type { ThreadAssignment } from "@/lib/assignments";
import type { ThreadNote } from "@/lib/thread-notes";
import { formatFullDate, senderLabel } from "@/lib/format";
import { checkLookalike, type LookalikeFinding } from "@/lib/lookalike";
import { CircleCheck, Pin, ShieldAlert, ShieldCheck, TriangleAlert, UserCheck, UserRound } from "lucide-react";
import ApplyLabelButton from "./ApplyLabelButton";
import AttachmentPreview from "./AttachmentPreview";
import Avatar from "./Avatar";
import BackToListButton from "./BackToListButton";
import ExecutableAttachment from "./ExecutableAttachment";
import MessageThread, { type MessageSummary } from "./MessageThread";
import ReplySplitButton from "./ReplySplitButton";
import RelativeTime from "./RelativeTime";
import ThreadActions from "./ThreadActions";
import ThreadNotes from "./ThreadNotes";
import TrashBanner from "./TrashBanner";
import MessageHtmlFrame from "./MessageHtmlFrame";
import MessageMenu from "./MessageMenu";

interface Props {
  detail: ThreadDetail;
  mailboxId: string;
  // Address-book lookup. Drives the "In contacts" sender badge and the
  // contact-domain comparison inside checkLookalike (warns when a sender's
  // domain is a typo of a domain you actually correspond with).
  contacts: ContactsLookup;
  // Team workflow (#27). currentUserId for "Claim" vs "Reassign" rendering;
  // assignment is the SSR'd snapshot (null when unassigned); notes is the
  // SSR'd internal-notes list (empty array when no notes).
  currentUserId: string;
  assignment: ThreadAssignment | null;
  notes: ThreadNote[];
}

export default function ThreadView({
  detail,
  mailboxId,
  contacts,
  currentUserId,
  assignment,
  notes,
}: Props) {
  const { thread, messages } = detail;
  const subject = messages[0]?.subject || thread.subject_normalized;
  const lastInbound = [...messages].reverse().find(m => m.direction === "inbound");

  const reply =
    lastInbound && thread.user_role !== "reader"
      ? (() => {
          const originalTo = parseAddrs(lastInbound.to_json).map(a => a.addr);
          const originalCc = lastInbound.cc_json
            ? parseAddrs(lastInbound.cc_json).map(a => a.addr)
            : [];
          const quoted = {
            fromAddr: lastInbound.from_addr,
            fromName: lastInbound.from_name,
            date: lastInbound.date,
            // text_body is missing for HTML-only messages — fall back to the
            // snippet so the user at least sees what they're replying to.
            text: lastInbound.text_body || lastInbound.snippet || "",
          };
          return (
            <ReplySplitButton
              replyToMessageId={lastInbound.id}
              preferredMailboxId={mailboxId}
              threadId={thread.id}
              // Reply goes to Reply-To when the sender set one (e.g. a form
              // notification whose Reply-To is the submitter).
              replyToAddrs={[lastInbound.reply_to_addr || lastInbound.from_addr]}
              fromAddr={lastInbound.from_addr}
              originalToAddrs={originalTo}
              originalCcAddrs={originalCc}
              subject={lastInbound.subject || ""}
              quoted={quoted}
            />
          );
        })()
      : null;

  const assignmentChip = assignment
    ? (() => {
        const isMine = assignment.assignee_id === currentUserId;
        const assigneeLabel =
          assignment.assignee_display_name?.trim() || assignment.assignee_email || "user";
        if (assignment.resolved_at != null) {
          return <Chip icon={<CircleCheck size={13} />}>Resolved</Chip>;
        }
        return (
          <Chip
            icon={<UserCheck size={13} />}
            tone={isMine ? "emerald" : "sky"}
          >
            {isMine ? "Assigned to you" : assigneeLabel}
          </Chip>
        );
      })()
    : null;

  return (
    <article className="flex-1 flex flex-col min-h-0 bg-white dark:bg-neutral-950">
      <div
        role="toolbar"
        aria-label="Thread actions"
        className="shrink-0 border-b border-neutral-200/80 dark:border-neutral-800 pt-top-inset"
      >
        <div className="flex h-14 items-center gap-0.5 px-1.5 md:px-3">
          <BackToListButton label="Back to list" />
          <div className="flex-1" />
          <ApplyLabelButton threadId={thread.id} />
          <ThreadActions
            threadId={thread.id}
            initialStarred={thread.starred === 1}
            initialArchived={thread.archived === 1}
            initialMuted={thread.muted === 1}
            initialPinned={thread.pinned === 1}
            initialFollowUpEnabled={thread.follow_up_enabled === 1}
            initialFollowUpMinutes={
              thread.follow_up_minutes ??
              (thread.follow_up_days != null ? thread.follow_up_days * 1440 : null)
            }
            mailboxId={thread.mailbox_id}
            currentUserId={currentUserId}
            initialAssignment={
              assignment
                ? {
                    assignee_id: assignment.assignee_id,
                    assignee_email: assignment.assignee_email,
                    assignee_display_name: assignment.assignee_display_name,
                    resolved_at: assignment.resolved_at,
                    resolved_by: assignment.resolved_by,
                    resolved_by_email: assignment.resolved_by_email,
                    resolved_by_display_name: assignment.resolved_by_display_name,
                  }
                : null
            }
          />
        </div>
      </div>

      {thread.deleted_at != null && <TrashBanner threadId={thread.id} deletedAt={thread.deleted_at} />}

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
      <header className="px-5 pt-5 pb-3 md:px-8">
        <h1 className="text-[22px] leading-tight font-semibold tracking-tight break-words text-neutral-950 dark:text-white">
          {subject || "(no subject)"}
        </h1>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Chip title={`${thread.mailbox_local_part}@${thread.domain_name}`}>
            {thread.mailbox_local_part}@{thread.domain_name}
          </Chip>
          {thread.pinned === 1 && <Chip icon={<Pin size={13} />}>Pinned</Chip>}
          {assignmentChip}
        </div>
      </header>

      {thread.muted === 1 && (
        <div className="border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/50 px-4 py-2 sm:px-6 text-xs text-neutral-600 dark:text-neutral-400">
          Muted — new replies stay archived and won&apos;t show in your inbox.
        </div>
      )}

      {/*
        Internal notes (#27) render above the message list with a yellow tint
        so they read as "team scratchpad" rather than part of the email thread.
        Always mounted — even when notes is empty — so the "Add note" button
        is always one click away for mailbox members.
      */}
      <ThreadNotes
        threadId={thread.id}
        currentUserId={currentUserId}
        initialNotes={notes.map(n => ({
          id: n.id,
          thread_id: n.thread_id,
          user_id: n.user_id,
          body: n.body,
          created_at: n.created_at,
          user_email: n.user_email,
          user_display_name: n.user_display_name,
        }))}
      />

      {/*
        Collapsed-conversation view (#37). MessageThread is a client
        component that owns per-message expand/collapse state. Default-expanded:
        the last message in the thread, plus any `?focus=<id>` match (handled
        inside MessageThread via the `next-url` shim). For 1- and 2-message
        threads everything is expanded and the toolbar is hidden.
      */}
      <MessageThread
        defaultExpandedIds={defaultExpandedIds(messages)}
        messages={messages.map(m => ({
          summary: summarizeMessage(m),
          full: (
            <MessageBlock
              m={m}
              contacts={contacts}
            />
          ),
        }))}
      />
      </div>

      {reply && (
        <div
          className="shrink-0 border-t border-neutral-200/80 dark:border-neutral-800 bg-white/95 dark:bg-neutral-950/95 backdrop-blur px-4 pt-3 md:px-8"
          style={{ paddingBottom: "max(calc(env(safe-area-inset-bottom) - 8px), 0.75rem)" }}
        >
          {reply}
        </div>
      )}
    </article>
  );
}

function Chip({
  children,
  icon,
  tone = "neutral",
  title,
}: {
  children: React.ReactNode;
  icon?: React.ReactNode;
  tone?: "neutral" | "emerald" | "sky";
  title?: string;
}) {
  const tones = {
    neutral: "bg-neutral-100 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400",
    emerald: "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300",
    sky: "bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300",
  };
  return (
    <span
      title={title}
      className={`inline-flex max-w-full items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${tones[tone]}`}
    >
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

// Default-expanded heuristic: short threads (≤2 messages) start fully open
// — collapsing one of two messages is more friction than value. For longer
// threads only the most-recent inbound message expands by default (the
// thing the user most likely wants to read / reply to), matching Gmail.
// If there's no inbound (e.g. a sent-only thread) we fall back to the last
// message overall so the user still sees *something* without clicking. The
// `?focus=<id>` override is layered on inside MessageThread once the URL
// is available on the client.
function defaultExpandedIds(messages: ThreadMessage[]): string[] {
  if (messages.length === 0) return [];
  if (messages.length <= 2) return messages.map(m => m.id);
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].direction === "inbound") return [messages[i].id];
  }
  return [messages[messages.length - 1].id];
}

function summarizeMessage(m: ThreadMessage): MessageSummary {
  return {
    id: m.id,
    senderText: senderLabel(m.from_addr, m.from_name),
    senderAddr: m.from_addr || "",
    snippet: (m.snippet || m.text_body || "").replace(/\s+/g, " ").trim(),
    date: formatFullDate(m.date),
  };
}

function MessageBlock({
  m,
  contacts,
}: {
  m: ThreadMessage;
  contacts: ContactsLookup;
}) {
  const to = parseAddrs(m.to_json);
  const isOutbound = m.direction === "outbound";
  const sentByLabel =
    isOutbound && (m.sent_by_display_name || m.sent_by_email)
      ? m.sent_by_display_name || m.sent_by_email
      : null;

  // Inline (cid:) attachments are rewritten into the HTML body and hidden
  // from the explicit attachment list — Gmail-style.
  const inlineAtts = m.attachments.filter(a => a.inline_cid != null);
  const fileAtts = m.attachments.filter(a => a.inline_cid == null);

  // Address seeds the color (stable across display-name variants); label is
  // the first letter of whatever name we actually render.
  const senderText = senderLabel(m.from_addr, m.from_name);
  const avatarSeed = m.from_addr || senderText;

  // Trust signals — inbound only. Outbound messages we wrote ourselves
  // never get a chip or banner; auth_results/first_contact/reply_to_addr
  // are populated by the email worker on inbound ingest only.
  const isInbound = m.direction === "inbound";
  const auth = isInbound ? parseAuthResults(m.auth_results) : null;
  const showFirstContact = isInbound && m.first_contact === 1;
  const showReplyToWarn =
    isInbound && !!m.reply_to_addr && m.reply_to_addr !== m.from_addr;
  // Lookalike-domain check: punycode / mixed-script / brand-spoof. Runs
  // independently of auth-results — DKIM/DMARC can pass on the attacker's
  // own lookalike domain, so a green "Verified" chip alone isn't enough.
  // Prefer the auth-aligned from_domain (DMARC d=) when available; fall
  // back to the visible From header's domain.
  const senderDomain = auth?.from_domain || domainOf(m.from_addr) || "";
  const lookalike = isInbound && senderDomain
    ? checkLookalike(senderDomain, contacts.domains)
    : null;
  // "In contacts" badge — rendered only for inbound, only when the sender's
  // exact email is in the user's address book. Domain match alone isn't
  // enough since the whole point is to verify the *person*, not a coworker.
  const fromAddrLc = m.from_addr.trim().toLowerCase();
  const inAddressBook = isInbound && contacts.emails.has(fromAddrLc);
  // "Their local time" pill (#88) — same gating as the In-contacts badge:
  // only inbound senders, and only when we have a resolved tz on the
  // matching contact row. Outbound from the user themselves never gets a
  // pill (that's *your* time).
  const senderTz = isInbound ? contacts.tzByEmail.get(fromAddrLc) : undefined;

  return (
    <section className="px-5 py-4 md:px-8">
      <div className="flex items-start gap-3">
        <Avatar seed={avatarSeed} label={senderText} size="lg" title={m.from_addr} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="min-w-0 truncate text-[15px] font-semibold text-neutral-950 dark:text-white">
              {senderText}
            </span>
            {auth && <AuthChip auth={auth} fromAddr={m.from_addr} />}
            <span className="ml-auto shrink-0 text-xs text-neutral-500 tabular-nums">
              {formatFullDate(m.date)}
            </span>
          </div>
          <div className="truncate text-[13px] text-neutral-500" title={m.from_addr}>
            {m.from_name && m.from_name.trim() ? m.from_addr : null}
            {to.length > 0 && (
              <>
                {m.from_name && m.from_name.trim() ? " · " : ""}
                to {to.map(a => a.name || a.addr).join(", ")}
              </>
            )}
          </div>
          {(inAddressBook || senderTz || sentByLabel) && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500">
              {inAddressBook && <InContactsChip />}
              {senderTz && <RelativeTime tz={senderTz.tz} source={senderTz.source} />}
              {sentByLabel && (
                <span title="Internal attribution — recipients see only the mailbox address">
                  sent by {sentByLabel}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="-mr-2 -mt-1.5 shrink-0">
          <MessageMenu messageId={m.id} fromAddr={m.from_addr} direction={m.direction} />
        </div>
      </div>

      {(showFirstContact || showReplyToWarn || lookalike) && (
        <TrustBanner
          firstContact={showFirstContact}
          replyToAddr={showReplyToWarn ? m.reply_to_addr : null}
          lookalike={lookalike}
          senderDomain={senderDomain}
        />
      )}

      {m.html_r2_key ? (
        <MessageHtmlFrame
          messageId={m.id}
          inlineAttachments={inlineAtts.map(a => ({ id: a.id, cid: a.inline_cid! }))}
          fallback={m.text_body || m.snippet}
        />
      ) : (
        <pre className="mt-4 whitespace-pre-wrap break-words font-sans text-[15px] leading-relaxed text-neutral-800 dark:text-neutral-200">
          {m.text_body || m.snippet || "(no body)"}
        </pre>
      )}

      {fileAtts.length > 0 && <AttachmentsList attachments={fileAtts} />}
    </section>
  );
}

// ─── Trust signals (#5 + #22) ───────────────────────────────────────────────
//
// AuthChip renders a tiny pill matching LabelChip's `xs` size next to the
// From line. Three states map to colors (green/red/gray) with no third-
// party styling — same Tailwind utilities the rest of the reader uses.

interface ParsedAuth {
  spf: string;
  dkim: string;
  dmarc: string;
  from_domain: string | null;
}

function parseAuthResults(json: string | null): ParsedAuth | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<ParsedAuth>;
    if (
      typeof parsed.spf === "string" &&
      typeof parsed.dkim === "string" &&
      typeof parsed.dmarc === "string"
    ) {
      return {
        spf: parsed.spf,
        dkim: parsed.dkim,
        dmarc: parsed.dmarc,
        from_domain:
          typeof parsed.from_domain === "string" ? parsed.from_domain : null,
      };
    }
  } catch {
    /* fall through */
  }
  return null;
}

function AuthChip({ auth, fromAddr }: { auth: ParsedAuth; fromAddr: string }) {
  const allPass =
    auth.spf === "pass" && auth.dkim === "pass" && auth.dmarc === "pass";
  const dmarcBad = auth.dmarc === "fail" || auth.dmarc === "softfail";

  const tooltip = `SPF: ${auth.spf} · DKIM: ${auth.dkim} · DMARC: ${auth.dmarc}`;
  const sizing = "px-1.5 py-px text-[10px]";

  if (allPass) {
    // Use the verdict's from_domain when present (DMARC alignment), else
    // fall back to the visible From's domain part — same thing in 99% of
    // cases, but the alignment-checked one is the one we want to show.
    const domain = auth.from_domain || domainOf(fromAddr) || "";
    return (
      <span
        className="shrink-0 self-center text-emerald-600 dark:text-emerald-400"
        title={`Verified${domain ? ` ${domain}` : ""} — ${tooltip}`}
        aria-label={`Verified sender${domain ? ` ${domain}` : ""}`}
      >
        <ShieldCheck size={15} strokeWidth={2} />
      </span>
    );
  }

  if (dmarcBad) {
    return (
      <span
        className={`inline-flex items-center rounded-full font-medium bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 ${sizing}`}
        title={tooltip}
      >
        <ShieldAlert size={12} className="mr-0.5" aria-hidden />
        DMARC failed
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center rounded-full font-medium bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 ${sizing}`}
      title={tooltip}
    >
      Unverified
    </span>
  );
}

function domainOf(addr: string): string | null {
  const at = addr.lastIndexOf("@");
  if (at === -1) return null;
  return addr.slice(at + 1).toLowerCase() || null;
}

function InContactsChip() {
  return (
    <span
      className="inline-flex items-center gap-1 text-xs text-neutral-500"
      title="Sender is in your address book"
    >
      <UserRound size={12} aria-hidden />
      In contacts
    </span>
  );
}

function TrustBanner({
  firstContact,
  replyToAddr,
  lookalike,
  senderDomain,
}: {
  firstContact: boolean;
  replyToAddr: string | null;
  lookalike: LookalikeFinding | null;
  senderDomain: string;
}) {
  // A skeleton-match (e.g. paypa1.com posing as paypal.com, or a domain that
  // resembles one in your address book) is the highest-confidence phishing
  // signal we have — escalate the whole banner to red so the user can't miss
  // it. Other signals (first-contact, reply-to mismatch, punycode,
  // mixed-script) stay amber.
  const severe = lookalike?.kind === "skeleton_match";
  const tone = severe
    ? "border-rose-300 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-900/20 text-rose-900 dark:text-rose-200"
    : "border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-900/20 text-amber-900 dark:text-amber-200";
  return (
    <div
      className={`mt-3 rounded-lg border px-3 py-2.5 text-xs ${tone}`}
      role={severe ? "alert" : "note"}
    >
      <ul className="space-y-1">
        {lookalike?.kind === "skeleton_match" && (
          <li>
            <TriangleAlert size={13} aria-hidden className="mr-1.5 inline -mt-0.5" />
            <strong>Possible impersonation:</strong>{" "}
            <span className="font-mono break-all">{senderDomain}</span> looks
            like{" "}
            <span className="font-mono break-all">{lookalike.resembles}</span>
            {" "}but isn&apos;t.
          </li>
        )}
        {lookalike?.kind === "punycode" && (
          <li>
            <TriangleAlert size={13} aria-hidden className="mr-1.5 inline -mt-0.5" />
            Sender domain uses non-ASCII characters{" "}
            <span className="font-mono break-all">({senderDomain})</span> —
            could disguise a lookalike.
          </li>
        )}
        {lookalike?.kind === "mixed_script" && (
          <li>
            <TriangleAlert size={13} aria-hidden className="mr-1.5 inline -mt-0.5" />
            Sender domain mixes scripts{" "}
            <span className="font-mono break-all">({senderDomain})</span> —
            classic homograph attack.
          </li>
        )}
        {firstContact && (
          <li>
            <TriangleAlert size={13} aria-hidden className="mr-1.5 inline -mt-0.5" />
            First time you&apos;ve heard from this sender.
          </li>
        )}
        {replyToAddr && (
          <li>
            <TriangleAlert size={13} aria-hidden className="mr-1.5 inline -mt-0.5" />
            Reply-To differs from From:{" "}
            <span className="font-mono break-all">{replyToAddr}</span>
          </li>
        )}
      </ul>
    </div>
  );
}

function AttachmentsList({ attachments }: { attachments: AttachmentRow[] }) {
  // Split: images and PDFs are handed to the client previewer (thumbnails +
  // chip+Preview button + lightbox); executables go through the confirm-
  // modal client component; everything else stays as a plain download chip
  // rendered server-side.
  //
  // An executable image/pdf is unusual but possible (e.g. a renamed payload
  // with a misleading content-type) — the safety flag wins over previewable
  // so we never auto-render the bytes.
  const executable = attachments.filter(a => a.is_executable === 1);
  const safe = attachments.filter(a => a.is_executable !== 1);
  const previewable = safe.filter(a => isPreviewable(a.content_type));
  const other = safe.filter(a => !isPreviewable(a.content_type));

  return (
    <>
      {previewable.length > 0 && (
        <AttachmentPreview
          attachments={previewable.map(a => ({
            id: a.id,
            filename: a.filename,
            content_type: a.content_type,
            size: a.size,
          }))}
        />
      )}
      {(other.length > 0 || executable.length > 0) && (
        <ul className="mt-3 flex flex-wrap gap-2">
          {executable.map(a => (
            <li key={a.id}>
              <ExecutableAttachment
                id={a.id}
                filename={a.filename}
                size={a.size}
              />
            </li>
          ))}
          {other.map(a => (
            <li key={a.id}>
              <a
                href={`/api/attachments/${a.id}`}
                download={a.filename ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-neutral-200 dark:border-neutral-800 px-3 py-2 text-xs hover:bg-neutral-50 dark:hover:bg-neutral-900"
              >
                <span className="font-medium truncate max-w-[16rem]">
                  {a.filename || "attachment"}
                </span>
                <span className="text-neutral-500">{formatBytes(a.size)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function isPreviewable(contentType: string | null): boolean {
  if (!contentType) return false;
  return contentType.startsWith("image/") || contentType === "application/pdf";
}

function parseAddrs(json: string): Array<{ addr: string; name?: string }> {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
