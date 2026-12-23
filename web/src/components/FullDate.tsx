"use client";

import { useSyncExternalStore } from "react";
import { formatFullDate } from "@/lib/format";

const subscribe = () => () => {};

// A message timestamp in the reader's own time zone. The server has no idea
// what that zone is, so it renders nothing and the browser fills the text in;
// that keeps server and browser output identical during hydration.
export default function FullDate({ ts }: { ts: number }) {
  const text = useSyncExternalStore(
    subscribe,
    () => formatFullDate(ts),
    () => "",
  );
  return <>{text}</>;
}
