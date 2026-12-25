import { useCallback, useState } from "react";

/** Every toolbar button that can be left out, by where it sits. */
export const CREATOR_BUTTONS = [
  [
    "files",
    "Files",
    [
      ["saves", "Saves"],
      ["metadata", "Metadata"],
      ["copy", "Copy"],
      ["genius", "Genius"],
      ["import", "Import"],
      ["export", "Export"],
      ["instrumental", "Mark instrumental"],
      ["check", "Check"],
    ],
  ],
  [
    "timing",
    "Timing",
    [
      ["syncMode", "Word or line sync"],
      ["calibrate", "Calibrate"],
      ["romanization", "Romanization"],
      ["undo", "Undo"],
      ["redo", "Redo"],
      ["clearTiming", "Clear timings"],
      ["autoFetch", "Auto fetch"],
      ["source", "Reset to source"],
    ],
  ],
  [
    "editing",
    "Editing",
    [
      ["preview", "Show preview"],
      ["seed", "Start from current lyrics"],
      ["clearDraft", "Clear draft"],
      ["text", "Edit as text"],
      ["brackets", "Brackets to background"],
      ["split", "Split all syllables"],
      ["japanese", "Split Japanese per symbol"],
      ["romanize", "Auto romanize"],
      ["translate", "Auto translate"],
    ],
  ],
  [
    "spectrogram",
    "Spectrogram",
    [
      ["zoomOut", "Zoom out"],
      ["zoomIn", "Zoom in"],
      ["everyLine", "Show every line"],
      ["follow", "Follow playback"],
      ["center", "Center playhead"],
      ["voice", "Voice view"],
      ["logPitch", "Log pitch"],
      ["logVolume", "Log volume"],
      ["exportImage", "Export spectrogram"],
      ["beat", "Tempo"],
      ["colors", "Colors"],
    ],
  ],
] as const;

export type CreatorButton = (typeof CREATOR_BUTTONS)[number][2][number][0];

const KEY = "lyssna.ttml-unpinned-buttons";

export function readUnpinned(saved: string | null) {
  const unpinned = new Set<CreatorButton>();
  try {
    const ids: unknown = JSON.parse(saved ?? "[]");
    if (Array.isArray(ids))
      for (const [, , group] of CREATOR_BUTTONS)
        for (const [id] of group) if (ids.includes(id)) unpinned.add(id);
  } catch {
    // Damaged settings show every button.
  }
  return unpinned;
}

export function usePinnedButtons() {
  const [unpinned, setUnpinned] = useState(() => {
    try {
      return readUnpinned(localStorage.getItem(KEY));
    } catch {
      return new Set<CreatorButton>();
    }
  });
  const pin = useCallback((ids: readonly CreatorButton[], on: boolean) => {
    setUnpinned((old) => {
      const next = new Set(old);
      for (const id of ids)
        if (on) next.delete(id);
        else next.add(id);
      try {
        if (next.size) localStorage.setItem(KEY, JSON.stringify([...next]));
        else localStorage.removeItem(KEY);
      } catch {
        // The choice still holds until the creator closes.
      }
      return next;
    });
  }, []);
  return [unpinned, pin] as const;
}
