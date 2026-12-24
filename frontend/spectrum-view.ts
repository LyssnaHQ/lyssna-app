export interface SpectrumView {
  zoom: number;
  leftMs: number;
}

const KEY = "lyssna.ttml-spectrum-views";
const KEPT_SONGS = 200;

function entries(): [string, SpectrumView][] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(saved))
      return saved.filter(
        (entry): entry is [string, SpectrumView] =>
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          Number.isFinite(entry[1]?.zoom) &&
          Number.isFinite(entry[1]?.leftMs),
      );
  } catch {
    // Damaged views are dropped.
  }
  return [];
}

export const readSpectrumView = (uri: string) =>
  entries().find(([id]) => id === uri)?.[1];

export function saveSpectrumView(uri: string, view: SpectrumView) {
  const others = entries().filter(([id]) => id !== uri);
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify([[uri, view], ...others.slice(0, KEPT_SONGS - 1)]),
    );
  } catch {
    // The view still holds while the creator is open.
  }
}
