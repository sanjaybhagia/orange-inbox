import { NextRequest, NextResponse } from "next/server";
import { UnauthenticatedError, requireUser } from "@/lib/auth";
import { removeLabelFromThread } from "@/lib/labels";

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string; labelId: string }> },
) {
  try {
    const user = await requireUser();
    const { id: threadId, labelId } = await ctx.params;

    // Same access predicate as apply: any role on the thread's mailbox plus
    // the label being applicable to that mailbox.
    if (!(await removeLabelFromThread(user.id, labelId, threadId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    console.error(e);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
