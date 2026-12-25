const API = "https://api.lyssna.org";

/** One of the API's word lists, or null when the caller's copy is current. */
export async function fetchGuide(
  name: "syllables" | "capitals",
  etag: unknown,
): Promise<[string, string] | null> {
  const response = await fetch(`${API}/v1/${name}/en`, {
    headers: etag ? { "If-None-Match": String(etag) } : {},
  });
  if (response.status === 304) return null;
  if (!response.ok) throw new Error(`Cannot load the ${name} guide`);
  return [response.headers.get("etag") ?? "", await response.text()];
}
