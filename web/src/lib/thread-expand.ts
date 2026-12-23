// Which messages start expanded in the reader. Shared by the reader itself
// and by the server, which only inlines HTML bodies for these messages.
//
// Short threads (≤2 messages) start fully open — collapsing one of two
// messages is more friction than value. Longer threads open only the most
// recent inbound message (what the user most likely wants to read or reply
// to), matching Gmail. With no inbound message (a sent-only thread) the last
// message opens so there is always something to read.
export function defaultExpandedIds(
  messages: { id: string; direction: "inbound" | "outbound" }[],
): string[] {
  if (messages.length === 0) return [];
  if (messages.length <= 2) return messages.map(m => m.id);
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].direction === "inbound") return [messages[i].id];
  }
  return [messages[messages.length - 1].id];
}
