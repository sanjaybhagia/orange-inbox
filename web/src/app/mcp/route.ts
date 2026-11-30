import { NextRequest, NextResponse } from "next/server";
import { RpcError, handleRpc, resolveMcpUserId } from "@/lib/mcp";

// MCP over Streamable HTTP. Stateless: every POST carries one JSON-RPC
// message and gets a JSON response, so there is no session or SSE stream.
export async function POST(req: NextRequest) {
  const userId = await resolveMcpUserId();
  if (!userId) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "unauthenticated" } },
      { status: 401 },
    );
  }

  const msg = (await req.json().catch(() => null)) as
    | { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: Record<string, unknown> }
    | null;
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.method !== "string") {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } },
      { status: 400 },
    );
  }

  // Notifications (no id), such as notifications/initialized, get no body.
  if (msg.id === undefined || msg.id === null) {
    return new Response(null, { status: 202 });
  }

  try {
    const result = await handleRpc(userId, {
      jsonrpc: "2.0",
      id: msg.id,
      method: msg.method,
      params: msg.params,
    });
    return NextResponse.json({ jsonrpc: "2.0", id: msg.id, result });
  } catch (e) {
    if (e instanceof RpcError) {
      return NextResponse.json({ jsonrpc: "2.0", id: msg.id, error: { code: e.code, message: e.message } });
    }
    console.error("mcp", e);
    return NextResponse.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Internal error" } });
  }
}

// No server-initiated stream.
export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
