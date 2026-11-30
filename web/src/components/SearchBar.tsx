"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";

interface MailboxOption {
  id: string;
  local_part: string;
  domain_name: string;
}

interface Props {
  defaultQuery?: string;
  defaultScope?: string;
  mailboxes?: MailboxOption[];
  placeholder?: string;
  autoFocus?: boolean;
}

// Top-of-page search input. Behaviour is context-aware: when the user has
// the Contacts view open, the search filters that view's data
// in-place rather than jumping to the mail FTS results page.
//
// Mode → destination + placeholder:
//   mail     → /search?q=<v>[&scope=<mailbox>]
//   contacts → /inbox/contacts?q=<v>
//
// The mailbox-scope dropdown only appears in mail mode; contacts doesn't
// have a sub-scope concept.
export default function SearchBar({
  defaultQuery = "",
  defaultScope = "all",
  mailboxes = [],
  placeholder,
  autoFocus = false,
}: Props) {
  const [value, setValue] = useState(defaultQuery);
  // Mode is fixed by the current scope at render time — the user can't
  // switch modes from the search bar, they navigate to the relevant
  // section and the placeholder/destination updates with the route.
  const mode: "mail" | "contacts" = defaultScope === "contacts" ? "contacts" : "mail";

  // Mail-mode mailbox dropdown only. Non-mail modes ignore scope entirely.
  const initialScope = mailboxes.some(m => m.id === defaultScope) ? defaultScope : "all";
  const [scope, setScope] = useState(initialScope);
  const router = useRouter();

  const resolvedPlaceholder =
    placeholder ??
    (mode === "contacts" ? "Search contacts" : "Search mail");

  function submit() {
    const q = value.trim();
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (mode === "contacts") {
      const qs = params.toString();
      router.push(qs ? `/inbox/contacts?${qs}` : "/inbox/contacts");
      return;
    }
    if (scope !== "all") params.set("scope", scope);
    const qs = params.toString();
    router.push(qs ? `/search?${qs}` : "/search");
  }

  return (
    <form
      role="search"
      onSubmit={e => {
        e.preventDefault();
        submit();
      }}
      className="flex w-full items-center gap-2"
    >
      <label className="sr-only" htmlFor="orange-search-input">
        {resolvedPlaceholder}
      </label>
      <div className="relative flex-1 min-w-0">
        <Search
          size={17}
          strokeWidth={1.9}
          aria-hidden
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400"
        />
        <input
          id="orange-search-input"
          type="search"
          enterKeyHint="search"
          autoFocus={autoFocus}
          value={value}
          onChange={e => setValue(e.target.value)}
          placeholder={resolvedPlaceholder}
          title={mode === "mail" ? SEARCH_OPERATOR_HINT : undefined}
          className="h-10 w-full rounded-full border border-transparent bg-neutral-100 dark:bg-neutral-900 pl-10 pr-4 text-sm placeholder:text-neutral-500 focus:border-neutral-300 dark:focus:border-neutral-700 focus:bg-white dark:focus:bg-neutral-950 focus:outline-none"
        />
      </div>
      {mode === "mail" && mailboxes.length > 0 && (
        <>
          <label className="sr-only" htmlFor="orange-search-scope">
            Search scope
          </label>
          <select
            id="orange-search-scope"
            value={scope}
            onChange={e => setScope(e.target.value)}
            className="hidden sm:block shrink-0 max-w-[12rem] h-10 rounded-full border border-neutral-200 dark:border-neutral-800 bg-transparent px-3 text-sm text-neutral-600 dark:text-neutral-300 focus:outline-none"
          >
            <option value="all">All inboxes</option>
            {mailboxes.map(m => (
              <option key={m.id} value={m.id}>
                {m.local_part}@{m.domain_name}
              </option>
            ))}
          </select>
        </>
      )}
    </form>
  );
}

const SEARCH_OPERATOR_HINT = [
  "Search operators:",
  "  from:alice    to:bob    subject:invoice",
  "  has:attachment",
  "  is:unread     is:starred",
  "  before:2024-12-31    after:2024-01-01",
  "  mailbox:hello (or hello@example.com)",
  "",
  'Quote values with spaces: from:"Long Name"',
].join("\n");
