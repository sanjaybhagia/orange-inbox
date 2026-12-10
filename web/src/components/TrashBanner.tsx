"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";

export const TRASH_RETENTION_DAYS = 30;

// Shown above a trashed thread: when it will be purged, plus Restore and
// Delete forever.
export default function TrashBanner({ threadId, deletedAt }: { threadId: string; deletedAt: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowSec] = useState(() => Date.now() / 1000);
  const daysLeft = Math.max(
    0,
    Math.ceil((deletedAt + TRASH_RETENTION_DAYS * 86400 - nowSec) / 86400),
  );

  async function run(req: Promise<Response>, then: string) {
    setBusy(true);
    setError(null);
    const res = await req.catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError("That didn't work. Try again.");
      return;
    }
    router.push(then);
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-neutral-200/80 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 px-4 py-2.5 text-sm">
      <span className="flex-1 min-w-0 text-neutral-600 dark:text-neutral-400">
        {error ??
          `In Trash. Deleted forever in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.`}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(
            fetch(`/api/threads/${threadId}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ trashed: false }),
            }),
            `/inbox/all/${threadId}`,
          )
        }
        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-medium text-[var(--color-brand)] hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
      >
        <RotateCcw size={16} strokeWidth={1.9} />
        Restore
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (!confirm("Delete this conversation forever? This can't be undone.")) return;
          void run(fetch(`/api/threads/${threadId}?permanent=1`, { method: "DELETE" }), "/inbox/trash");
        }}
        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-medium text-red-600 dark:text-red-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
      >
        <Trash2 size={16} strokeWidth={1.9} />
        Delete forever
      </button>
    </div>
  );
}
