import { rpc } from "./bridge";

const RETRY_MS = 60_000;

/** A word list Lyssna's API keeps. The last download is saved, so it still
 *  works offline; `fallback` has the rules without any words. */
export function cachedGuide<Data, Guide extends { version: string }>(
  command: string,
  key: string,
  fallback: Guide,
  compile: (data: Data) => Guide,
) {
  let active: Guide | undefined;
  let etag = "";
  let checked = false;
  let pending: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  function get() {
    if (!active) {
      active = fallback;
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? "null");
        if (saved) {
          active = compile(saved.data);
          etag = saved.etag;
        }
      } catch {
        /* An unreadable or older copy is downloaded again. */
      }
    }
    return active;
  }

  function install(data: Data) {
    active = compile(data);
    listeners.forEach((listener) => listener());
  }

  async function download() {
    try {
      const result = await rpc<[string, string] | null>(command, {
        etag: etag || null,
      });
      checked = true;
      if (!result) return;
      const data = JSON.parse(result[1]);
      install(data);
      etag = result[0];
      localStorage.setItem(key, JSON.stringify({ etag, data }));
    } catch {
      /* Offline, unsupported or storage full. Keep the last working copy. */
    }
  }

  /** Checks once per run, or again when the API names a newer version. */
  function refresh(version?: string): Promise<void> {
    if (pending) return pending;
    const held = get().version;
    if (version ? version === held : held && checked) return Promise.resolve();
    clearTimeout(retry);
    pending = download().finally(() => {
      pending = undefined;
      if (!get().version) retry = setTimeout(() => void refresh(), RETRY_MS);
    });
    return pending;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return { get, install, refresh, subscribe };
}
