"use client";

import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { usePathname } from "next/navigation";

// Renders only on mobile; navigates one URL segment up.
// e.g. /inbox/all/<threadId>  ->  /inbox/all
export default function BackToListButton({ label = "Back" }: { label?: string }) {
  const pathname = usePathname();
  const parts = pathname.split("/");
  const href = parts.slice(0, -1).join("/") || "/";

  return (
    <Link
      href={href}
      aria-label={label}
      className="md:hidden grid h-10 w-10 place-items-center shrink-0 rounded-full text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900"
    >
      <ChevronLeft size={24} strokeWidth={1.75} />
    </Link>
  );
}
