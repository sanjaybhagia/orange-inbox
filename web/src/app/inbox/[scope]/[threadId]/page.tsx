import { decodeRouteParam } from "@/lib/route-params";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { getThreadBundle } from "@/lib/thread-bundle";
import { getContactForUser, listThreadsForContactEmail } from "@/lib/contacts";
import { listIdentities } from "@/lib/identities";
import ContactDetail from "@/components/ContactDetail";
import ThreadPane from "@/components/ThreadPane";

export default async function ScopedDetailPage({
  params,
}: {
  params: Promise<{ scope: string; threadId: string }>;
}) {
  const { scope: rawScope, threadId } = await params;
  const scope = decodeRouteParam(rawScope);
  const user = await requireUser();

  // /inbox/contacts/<id> shares this dynamic segment with thread detail —
  // branch up front so we don't try to load a thread for a contact uuid.
  if (scope === "contacts") {
    const contact = await getContactForUser(user.id, threadId);
    if (!contact) notFound();
    const [threads, identities] = await Promise.all([
      listThreadsForContactEmail(user.id, contact.email),
      listIdentities(user.id),
    ]);
    // ContactDetail's mailbox picker only deals with mailbox-scoped contacts;
    // alias identities share their parent mailbox so listing them would
    // duplicate options.
    const mailboxIdentities = identities.filter(i => i.kind === "mailbox");
    return (
      <ContactDetail contact={contact} threads={threads} identities={mailboxIdentities} />
    );
  }

  // The thread itself is shown by ThreadPane in the browser, which also
  // marks it read (POST /api/threads/<id>/read), so rendering this page has
  // no side effects.
  //
  // A full page load (a bookmark, a notification, a new tab) gets the thread
  // rendered into the HTML. Navigations and refreshes inside the app get only
  // the shell: the browser either holds the thread already or fetches it
  // while this response is on its way, and refreshes happen after every
  // action, so loading the thread here each time would be wasted work.
  const isDocumentRequest = (await headers()).get("sec-fetch-dest") === "document";
  if (!isDocumentRequest) return <ThreadPane threadId={threadId} />;

  const bundle = await getThreadBundle(user.id, threadId);
  if (!bundle) notFound();
  return <ThreadPane threadId={threadId} initialBundle={bundle} />;
}
