import { NextRequest, NextResponse } from "next/server";
import { UnauthenticatedError, requireUser } from "@/lib/auth";
import { ServerTiming } from "@/lib/server-timing";
import { BUNDLE_BATCH_MAX, getThreadBundles } from "@/lib/thread-bundle";

// Batched read of everything the reader needs for a set of threads. The
// browser calls this for the visible list so opening a thread renders from
// memory. POST because the id list is a body, not because it changes
// anything. Threads the caller cannot read are left out of `bundles`.
export async function POST(req: NextRequest) {
  try {
    const timing = new ServerTiming();
    const user = await timing.time("auth", () => requireUser());
    const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64)
      : [];
    if (ids.length === 0) {
      return NextResponse.json({ error: "ids required" }, { status: 400 });
    }
    if (ids.length > BUNDLE_BATCH_MAX) {
      return NextResponse.json({ error: `at most ${BUNDLE_BATCH_MAX} ids` }, { status: 400 });
    }
    const bundles = await getThreadBundles(user.id, ids, { timing });
    return NextResponse.json(
      { bundles: Object.fromEntries(bundles) },
      { headers: { "Cache-Control": "private, no-store", "Server-Timing": timing.header() } },
    );
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    console.error(e);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
