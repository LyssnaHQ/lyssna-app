export type FullscreenMode = "display" | "cinema";
export type ViewSession = { lyrics: boolean; fullscreen?: FullscreenMode };

const KEY = "lyssna.view-session";

/** Whether the lyrics page was open when Lyssna closed, and how. */
export function readViewSession(): ViewSession {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved?.lyrics === true)
      return {
        lyrics: true,
        fullscreen: ["display", "cinema"].includes(saved.fullscreen)
          ? saved.fullscreen
          : undefined,
      };
  } catch {
    // Unreadable or unavailable: Lyssna opens on its last page.
  }
  return { lyrics: false };
}

export function saveViewSession(session: ViewSession) {
  try {
    localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // Reopening where it was left is a convenience only.
  }
}
