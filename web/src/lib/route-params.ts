// Next hands a dynamic route segment to the page as it appears in the
// address, and some characters arrive still percent-encoded. The one that
// matters here is ":" in `domain:<id>`, which comes through as
// `domain%3A<id>`, so a project's view was taken for an unknown scope and
// showed every inbox. Decode once where the segment enters; a value that is
// not valid encoding is returned as it came.
export function decodeRouteParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
