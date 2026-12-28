export interface LivePosition {
  uri: string;
  position_ms: number;
  observed_at: number;
}

type Listener = (pos: LivePosition) => void;

let latest: LivePosition | null = null;
const listeners = new Set<Listener>();

export const livePosition = () => latest;

export function publishLivePosition(pos: LivePosition) {
  latest = pos;
  listeners.forEach((listener) => listener(pos));
}

export function clearLivePosition() {
  latest = null;
}

export function onLivePosition(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
