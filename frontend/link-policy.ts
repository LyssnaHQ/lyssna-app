import { useEffect, useSyncExternalStore } from "react";
import { rpc } from "./bridge";

export interface LinkPolicy {
  hosts: {
    domain: string;
    blocked_paths: string[];
    blocked_params: string[];
  }[];
}

const only = (domain: string, ...blocked_paths: string[]) => ({
  domain,
  blocked_paths,
  blocked_params: [],
});
/** Used until Lyssna sends its own list. */
const DEFAULT: LinkPolicy = {
  hosts: [
    only("lyssna.org"),
    only("open.spotify.com"),
    only("genius.com"),
    only("music.apple.com"),
    only("youtube.com", "/redirect"),
  ],
};
const FRESH_MS = 10 * 60_000;
let policy = DEFAULT;
let askedAt = -Infinity;
const listeners = new Set<() => void>();

function refresh() {
  if (performance.now() - askedAt < FRESH_MS) return;
  askedAt = performance.now();
  rpc<LinkPolicy | null>("lyssna_link_policy").then(
    (next) => {
      if (!Array.isArray(next?.hosts)) return;
      policy = next;
      listeners.forEach((listener) => listener());
    },
    () => {},
  );
}

/** The sites whose addresses may be links in comments. */
export function useLinkPolicy(wanted: boolean) {
  useEffect(() => {
    if (wanted) refresh();
  }, [wanted]);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => policy,
  );
}

const FORWARDS = /^(?:https?:|\/\/|https?%3a)/i;

/** The address to open for `value`, unless its site isn't listed or it would
 *  forward somewhere else. */
export function allowedLink(value: string, { hosts }: LinkPolicy = policy) {
  const url = URL.parse(value);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    value.includes("\\")
  )
    return;
  const name = url.hostname.toLowerCase().replace(/\.$/, "");
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Compared as written.
  }
  const parts: string[] = [];
  for (const part of path.toLowerCase().split("/"))
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  path = `/${parts.join("/")}`;
  const listed = hosts.filter(
    ({ domain }) => name === domain || name.endsWith(`.${domain}`),
  );
  const blocked = listed.some(
    (host) =>
      host.blocked_paths.some(
        (start) => path === start || path.startsWith(`${start}/`),
      ) ||
      host.blocked_params.some((key) =>
        url.searchParams.getAll(key).some((next) => FORWARDS.test(next)),
      ),
  );
  if (listed.length && !blocked) return url.href;
}
