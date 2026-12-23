// Durations for a Server-Timing response header, so the browser's network
// panel (and performance.getEntries) shows where a request waited: the
// sign-in check, the database, mail storage. Durations only, no data.
//
// A Worker's clock only advances across I/O, so these measure waiting, which
// is the part that varies between a fast request and a slow one.

// When this isolate served its first request. A response reporting an age of
// 0 came from an isolate that had just been started; module state is lost
// when the isolate is, so this needs no bookkeeping. Not read at module
// scope: outside a request the clock stands still.
let isolateFirstRequestAt: number | null = null;

export class ServerTiming {
  private readonly parts: string[] = [];
  private readonly isolateAgeMs: number;

  constructor() {
    const now = Date.now();
    if (isolateFirstRequestAt === null) isolateFirstRequestAt = now;
    this.isolateAgeMs = now - isolateFirstRequestAt;
  }

  add(name: string, ms: number, desc?: string): void {
    this.parts.push(desc ? `${name};desc="${desc}";dur=${ms}` : `${name};dur=${ms}`);
  }

  async time<T>(name: string, work: () => Promise<T>, desc?: string): Promise<T> {
    const t0 = Date.now();
    try {
      return await work();
    } finally {
      this.add(name, Date.now() - t0, desc);
    }
  }

  header(): string {
    return [...this.parts, `isolate;desc="age";dur=${this.isolateAgeMs}`].join(", ");
  }
}
