// Remove a credit only when the track itself confirms every artist.
// Keep subtitles and version labels even when they follow a credit.
export function geniusTitle(title: string, artists: string[]) {
  const names = new Set(artists.map(name => name.trim().toLowerCase()).filter(Boolean));
  return title.replace(/\s*[([]\s*(?:with|feat\.?|ft\.?|featuring)\s+([^()[\]]+)[)\]]/gi, (part, credit: string) => {
    const list = credit.trim().toLowerCase();
    if (names.has(list)) return "";
    const guests = list.split(/[,&]|\s+and\s+/).map(name => name.trim()).filter(Boolean);
    return guests.length && guests.every(name => names.has(name)) ? "" : part;
  }).trim() || title;
}

function words(title: string): string[] {
  return title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// A medley can contain the entire requested title and credit every artist.
export function otherVersion(title: string, page?: { title?: string | null; url?: string | null }) {
  if (!page) return false;
  const found = page.title || "";
  const wanted = words(title);
  if (!wanted.length) return false;
  // Only use the last slug word. The rest can include the artists' names.
  const suffix = /-([a-z]+)-lyrics\/?(?:[?#]|$)/i.exec(page.url || "")?.[1];
  const result = words(found);
  if (suffix) result.push(suffix.toLowerCase());
  if (result.some(word => /^(?:mix|mixed|remix|mashup|medley)$/.test(word) && !wanted.includes(word))) return true;
  return !title.includes("/") && found.includes("/") &&
    words(found).join(" ") !== wanted.join(" ") &&
    found.split("/").some(part => words(part).join(" ") === wanted.join(" "));
}
