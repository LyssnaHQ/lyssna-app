import { useSyncExternalStore } from "react";
import { rpc, subscribe } from "./bridge";

export interface ActAs {
  id: string;
  username: string;
  /** When it ends, Unix milliseconds. */
  until: number;
}
/** The account an admin acts as for a while. */
export interface ActingAs extends ActAs {
  avatar?: string;
}

let acting: ActingAs | undefined;
let generation = 0;
let expiry: number | undefined;
const listeners = new Set<() => void>();
const publish = (next?: ActingAs) => {
  acting = next;
  listeners.forEach((listener) => listener());
};

export const actingAs = () => acting;
export const stopActingAs = () => rpc("lyssna_act_as_clear");

async function read() {
  const current = ++generation;
  const next = await rpc<ActAs | null>("lyssna_act_as");
  if (current !== generation) return;
  window.clearTimeout(expiry);
  if (next)
    expiry = window.setTimeout(
      () => void stopActingAs(),
      Math.max(0, next.until - Date.now()),
    );
  if (next?.id === acting?.id) return;
  publish(next ?? undefined);
  if (!next) return;
  const profile = await rpc<{ avatar_url?: string } | null>("lyssna_review", {
    method: "get",
    path: `/v1/users/${next.id}`,
  });
  if (current === generation && profile?.avatar_url?.startsWith("https://"))
    publish({ ...next, avatar: profile.avatar_url });
}

export function watchActingAs() {
  const refresh = () => void read().catch(() => {});
  const stop = subscribe((event) => {
    if (event.type === "lyssna_account") refresh();
  });
  refresh();
  return () => {
    window.clearTimeout(expiry);
    void stop.then((unlisten) => unlisten());
  };
}

export function onActingAs(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useActingAs = () => useSyncExternalStore(onActingAs, actingAs);
