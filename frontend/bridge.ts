import { invoke, type InvokeArgs } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { AppEvent } from "./types";

export const rpc = <T = void>(command: string, args?: InvokeArgs) =>
  invoke<T>(command, args);

type Listener = (event: AppEvent) => void;
const listeners = new Set<Listener>();
let sharedUnlisten: Promise<UnlistenFn> | null = null;

function ensureSharedListener() {
  if (!sharedUnlisten) {
    sharedUnlisten = listen<AppEvent>("lyssna", (event) => {
      const payload = event.payload;
      for (const listener of listeners) listener(payload);
    }).catch((error) => {
      sharedUnlisten = null;
      throw error;
    });
  }
  return sharedUnlisten;
}

export async function subscribe(callback: Listener): Promise<UnlistenFn> {
  listeners.add(callback);
  await ensureSharedListener();
  return () => {
    listeners.delete(callback);
    if (!listeners.size && sharedUnlisten) {
      const pending = sharedUnlisten;
      sharedUnlisten = null;
      void pending.then((unlisten) => unlisten()).catch(() => {});
    }
  };
}
