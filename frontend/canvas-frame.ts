import { useSyncExternalStore } from "react";

interface CanvasFrame {
  video: HTMLVideoElement | null;
  /** The frame held, in seconds; missing while the Canvas plays. */
  held?: number;
}

let state: CanvasFrame = { video: null };
const listeners = new Set<() => void>();
function change(next: CanvasFrame) {
  state = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useCanvasFrame = () =>
  useSyncExternalStore(subscribe, () => state);
export const canvasHeld = (video: HTMLVideoElement | null) =>
  !!video && state.video === video && state.held !== undefined;

/** The lyrics page's Canvas, which Settings can hold on one frame. */
export function offerCanvas(video: HTMLVideoElement) {
  change({ video });
  return () => {
    if (state.video === video) change({ video: null });
  };
}
export function holdCanvas(seconds: number) {
  const { video } = state;
  if (!video) return;
  video.pause();
  video.currentTime = seconds;
  change({ video, held: seconds });
}
export const releaseCanvas = () => change({ video: state.video });
