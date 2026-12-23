"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ThreadBundle } from "@/lib/thread-bundle";
import {
  isMissing,
  loadBundle,
  peekBundle,
  reportOpened,
  revalidateBundle,
  seedBundle,
  useBundle,
  useIsMissing,
} from "@/lib/thread-store";
import { useReader } from "./Reader";
import { ThreadDetailSkeleton } from "./Skeletons";
import ThreadView from "./ThreadView";

interface Props {
  threadId: string;
  // Present when the server rendered this thread into the page (a direct
  // load); otherwise the thread comes from the in-memory cache.
  initialBundle?: ThreadBundle | null;
}

// One open thread. Renders from the in-memory cache when the thread is there
// (the list preloads what it shows), and loads it otherwise.
export default function ThreadPane({ threadId, initialBundle }: Props) {
  const reader = useReader();
  const router = useRouter();
  const cached = useBundle(threadId);
  const gone = useIsMissing(threadId);
  const [failed, setFailed] = useState(false);

  // The last bundle shown stays on screen while a dropped cache entry is
  // being reloaded, so a refresh never flashes the skeleton.
  const [last, setLast] = useState<ThreadBundle | null>(initialBundle ?? null);
  if (cached && cached !== last) setLast(cached);
  const bundle = cached ?? last;

  useEffect(() => {
    if (initialBundle) seedBundle(initialBundle);
  }, [initialBundle]);

  useEffect(() => {
    if (cached || gone || peekBundle(threadId)) return;
    let cancelled = false;
    void loadBundle(threadId).then(loaded => {
      if (!cancelled) setFailed(!loaded && !isMissing(threadId));
    });
    return () => {
      cancelled = true;
    };
  }, [threadId, cached, gone]);

  // Opening marks the thread read on the server. If it had unread mail the
  // layout is refreshed so the sidebar counts follow.
  useEffect(() => {
    reportOpened(threadId, () => router.refresh());
  }, [threadId, router]);

  // Every mutation in the app ends with router.refresh(), which re-renders
  // the layout and bumps the epoch. Refetch this thread then, as the server
  // page used to be re-rendered.
  const seenEpoch = useRef(reader.epoch);
  useEffect(() => {
    if (seenEpoch.current === reader.epoch) return;
    seenEpoch.current = reader.epoch;
    void revalidateBundle(threadId);
  }, [reader.epoch, threadId]);

  if (gone) {
    return (
      <div className="flex-1 flex items-center justify-center px-6 text-center text-sm text-neutral-500">
        This conversation is no longer available.
      </div>
    );
  }
  if (!bundle) {
    if (failed) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-neutral-500">
          <p>Couldn&apos;t load this conversation.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-full border border-neutral-300 dark:border-neutral-700 px-4 py-1.5 text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-900"
          >
            Reload
          </button>
        </div>
      );
    }
    return <ThreadDetailSkeleton />;
  }

  return (
    <ThreadView
      detail={bundle.detail}
      mailboxId={bundle.detail.thread.mailbox_id}
      contacts={reader.contacts}
      currentUserId={reader.currentUserId}
      assignment={bundle.assignment}
      notes={bundle.notes}
      html={bundle.html}
    />
  );
}
