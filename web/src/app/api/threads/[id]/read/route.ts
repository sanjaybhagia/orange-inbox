import { NextResponse } from "next/server";
import { UnauthenticatedError, requireUser } from "@/lib/auth";
import { openThreadForRead } from "@/lib/threads-mutate";

// Called by the reader each time a thread is opened. Marks it read (and
// writes the "read" audit row, as rendering the thread page used to) and
// returns the thread's freshness stamp so the browser can tell whether its
// cached copy is current.
export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const opened = await openThreadForRead(user.id, id);
    if (!opened) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(
      { ok: true, wasUnread: opened.wasUnread, stamp: opened.stamp },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    console.error(e);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
