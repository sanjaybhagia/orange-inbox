"use client";

import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { usePathname } from "next/navigation";
import { shallowPush } from "@/lib/thread-store";
import { useReader } from "./Reader";

// Renders only on mobile; navigates one URL segment up.
// e.g. /inbox/all/<threadId>  ->  /inbox/all
export default function BackToListButton({ label = "Back" }: { label?: string }) {
  const pathname = usePathname();
  const reader = useReader();
  const parts = pathname.split("/");
  const href = parts.slice(0, -1).join("/") || "/";

  return (
    <Link
      href={href}
      onClick={e => {
        // The list is already on screen behind the thread; going back to it
        // only needs the address to change.
        if (
          reader.enabled &&
          e.button === 0 &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.shiftKey &&
          !e.altKey
        ) {
          e.preventDefault();
          shallowPush(href);
        }
      }}
      aria-label={label}
      className="md:hidden grid h-10 w-10 place-items-center shrink-0 rounded-full text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900"
    >
      <ChevronLeft size={24} strokeWidth={1.75} />
    </Link>
  );
}
