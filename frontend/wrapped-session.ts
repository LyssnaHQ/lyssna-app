import { useSyncExternalStore } from "react";

type Session = { account: string; index: number };

let session: Session | undefined;
let left = false;
const listeners = new Set<() => void>();

const setLeft = (value: boolean) => {
  if (left === value) return;
  left = value;
  listeners.forEach((listener) => listener());
};

/** Where this account last was in its Wrapped, for a run that was left. */
export function openWrapped(account: string) {
  if (session?.account !== account) session = { account, index: 0 };
  setLeft(false);
  return session;
}

/** The view went away without being closed. The first story has nothing to
 * come back to. */
export function leaveWrapped() {
  setLeft(!!session && session.index > 0);
}

export function endWrapped() {
  session = undefined;
  setLeft(false);
}

export function useWrappedLeft(account?: string) {
  const waiting = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => left,
  );
  return waiting && session?.account === account;
}
