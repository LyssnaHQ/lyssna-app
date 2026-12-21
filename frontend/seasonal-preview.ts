import { useSyncExternalStore } from "react";

export type SeasonalPreview = "off" | "snow" | "new-year";

let preview: SeasonalPreview = "off";
let startedAt = 0;
const listeners = new Set<() => void>();

export function setSeasonalPreview(next: SeasonalPreview) {
  preview = next;
  startedAt = Date.now();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** An admin's look at an effect out of season; kept in memory only. */
export function useSeasonalPreview() {
  const shown = useSyncExternalStore(subscribe, () => preview);
  return { preview: shown, startedAt };
}
