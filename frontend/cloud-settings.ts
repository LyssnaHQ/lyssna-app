import { useSyncExternalStore } from "react";
import { actingAs, onActingAs } from "./acting-as";
import { rpc } from "./bridge";
import {
  applyPreferences,
  changes,
  localPreferences,
  merged,
  namesAddedSince,
  preparePatch,
  same,
  sharedNames,
  sharedPreferences,
  startedAgain,
  supportedPreferences,
  withAddedNames,
} from "./cloud-preferences";
import {
  cachedLyssnaAccountId,
  onLyssnaAccountChange,
  peekLyssnaAccountId,
} from "./lyssna-notifications";
import { watchLyssna } from "./review-lock";
import { isRecord, type SettingsRecord } from "./transfer-format";
import type { Settings } from "./types";

export const CLOUD_SETTINGS_KEY = "lyssna.cloud-settings";
const PATH = "/v1/me/settings";
const CHANGE_WAIT_MS = 800;
// The Creator stores its preferences without an event.
const CHECK_MS = 25_000;
const RETRY_MS = 60_000;

/** The account settings sync with. The rest is missing until its first sync. */
interface Pairing {
  account: string;
  synced?: {
    rev: number;
    /** The cloud's settings and this device's, as they were then. */
    cloud: SettingsRecord;
    local: SettingsRecord;
    /** The names that synced then. Missing from before they were recorded. */
    names?: string[];
  };
}
interface Cloud {
  settings: SettingsRecord;
  rev: number;
}
type Source = "cloud" | "device";
interface Status {
  /** This window syncs; Cinema leaves it to the main one. */
  running: boolean;
  account?: string;
  busy: boolean;
  message: string;
  /** The first sync waits for which settings to keep. */
  choose?: (source: Source) => void;
}

function readPairing(): Pairing | undefined {
  try {
    const saved = JSON.parse(
      localStorage.getItem(CLOUD_SETTINGS_KEY) ?? "null",
    ) as Partial<Pairing> | null;
    if (typeof saved?.account !== "string") return undefined;
    const { account, synced } = saved;
    return synced &&
      Number.isSafeInteger(synced.rev) &&
      isRecord(synced.cloud) &&
      isRecord(synced.local)
      ? { account, synced }
      : { account };
  } catch {
    return undefined;
  }
}
const savePairing = (pairing: Pairing) =>
  localStorage.setItem(CLOUD_SETTINGS_KEY, JSON.stringify(pairing));

let status: Status = { running: false, busy: false, message: "" };
const listeners = new Set<() => void>();
function report(next: Partial<Status>) {
  status = {
    ...status,
    account: readPairing()?.account,
    busy: false,
    message: "",
    choose: undefined,
    ...next,
  };
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useCloudSettings = () =>
  useSyncExternalStore(subscribe, () => status);

let runner:
  { restart: () => void; changed: () => void; sync: () => void } | undefined;

export function setCloudSettings(account: string, on: boolean) {
  if (actingAs()) return;
  if (on) savePairing({ account });
  else localStorage.removeItem(CLOUD_SETTINGS_KEY);
  runner?.restart();
}
export function stopCloudSettings() {
  localStorage.removeItem(CLOUD_SETTINGS_KEY);
  runner?.restart();
}
export const syncSettingsNow = () => runner?.sync();
export const settingsChanged = () => runner?.changed();

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const synced = () => `Synced at ${clock.format(Date.now())}.`;

async function request(patch?: SettingsRecord): Promise<Cloud> {
  const answer = await rpc<Cloud | null>("lyssna_review", {
    method: patch ? "patch" : "get",
    path: PATH,
    body: patch,
  });
  if (!isRecord(answer?.settings) || !Number.isSafeInteger(answer.rev))
    throw new Error("Lyssna returned invalid settings");
  return { settings: answer.settings, rev: answer.rev };
}

/** One refused value fails the whole change, so it is left out and stays on
 *  this device. Lyssna's answer starts with its name. */
async function send(patch: SettingsRecord) {
  const rest = { ...patch };
  const refused: string[] = [];
  for (;;) {
    try {
      return { cloud: await request(rest), refused };
    } catch (error) {
      const name = /^([a-z_]+)[.:[]/.exec(messageOf(error))?.[1];
      if (!name || !Object.hasOwn(rest, name)) throw error;
      delete rest[name];
      refused.push(name);
    }
  }
}
/** Lyssna's answer when an account's settings reach their size limit. */
const isFull = (message: string) =>
  /^settings may take at most /i.test(message);
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Keeps this device's settings and the account's cloud copy the same. */
export function startCloudSettings(
  read: () => Settings | undefined,
  apply: (changed: Partial<Settings>) => void,
) {
  let generation = 0;
  let running = false;
  let again = false;
  let force = false;
  let stuck = false;
  /** This device's settings when they last didn't fit in the cloud. */
  let full: SettingsRecord | undefined;
  let incoming: number | undefined;
  let timer: number | undefined;
  let unwatch: (() => void) | undefined;

  const schedule = (wait: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), wait);
  };
  const local = () => localPreferences(read()! as unknown as SettingsRecord);

  function listen(active: () => boolean) {
    unwatch ??= watchLyssna("/v1/me/sync/events", (event, data) => {
      if (!active() || !isRecord(data)) return;
      const rev =
        event === "state"
          ? data.settings_rev
          : event === "settings"
            ? data.rev
            : undefined;
      if (typeof rev !== "number") return;
      incoming = rev;
      if (running || rev !== readPairing()?.synced?.rev) void run();
    });
  }

  async function run(choice?: { source: Source; rev: number }) {
    if (status.choose && !choice) return;
    if (running) {
      again = true;
      return;
    }
    const pairing = readPairing();
    if (!pairing || !read() || actingAs()) {
      if (!pairing && status.account) restart();
      return;
    }
    running = true;
    const current = generation;
    const { account } = pairing;
    const active = () =>
      current === generation &&
      peekLyssnaAccountId() === account &&
      !actingAs() &&
      readPairing()?.account === account;
    try {
      const signedIn = await cachedLyssnaAccountId();
      if (current !== generation) return;
      if (signedIn && signedIn !== account) {
        localStorage.removeItem(CLOUD_SETTINGS_KEY);
        report({});
        return;
      }
      if (!active()) return;
      let last = pairing.synced;
      // Trying again helps only once something changed, here or in the cloud.
      if (
        full &&
        !choice &&
        !force &&
        (incoming === undefined || incoming === last?.rev) &&
        same(full, local())
      )
        return;
      let cloud: Cloud | undefined;
      let patch: SettingsRecord = {};
      const defaults = async () =>
        sharedPreferences({
          ...(await rpc<SettingsRecord>("default_settings")),
          // Without a default of its own: a new device has it on.
          lyrics_translate: true,
        });
      if (!last) {
        report({ busy: true, message: "Checking your cloud settings…" });
        cloud = await request();
        const plain = await defaults();
        if (!active()) return;
        if (cloud.rev && choice?.rev !== cloud.rev) {
          const { rev } = cloud;
          report({
            message: choice
              ? "The cloud settings just changed. Choose again."
              : "Your account already has settings.",
            choose: (source) => {
              if (active()) void run({ source, rev });
            },
          });
          return;
        }
        const now = local();
        last = { rev: 0, cloud: {}, local: now };
        if (!cloud.rev) patch = changes({ ...plain, creator: {} }, now);
        else if (choice?.source === "device") {
          const theirs = supportedPreferences(cloud.settings);
          patch = changes({ ...plain, ...theirs }, now);
        }
        patch = preparePatch(patch, cloud.settings, plain);
      }
      const snapshot = local();
      const added = pairing.synced
        ? namesAddedSince(
            pairing.synced.names ?? Object.keys(pairing.synced.local),
          )
        : [];
      if (added.length) {
        cloud = await request();
        const plain = await defaults();
        if (!active()) return;
        last = {
          ...last,
          local: withAddedNames(last.local, snapshot, added, cloud, plain),
        };
      }
      if (pairing.synced) {
        const changed = changes(last.local, snapshot);
        if (Object.keys(changed).length)
          patch = preparePatch(changed, last.cloud, await defaults());
        if (!active()) return;
      }
      listen(active);
      const upload = Object.keys(patch).length > 0;
      if (
        !upload &&
        !cloud &&
        !force &&
        (incoming === undefined || incoming === last.rev)
      ) {
        if (!status.message) report({ message: synced() });
        return;
      }
      report({ busy: true, message: "Syncing…" });
      incoming = undefined;
      force = false;
      let refused: string[] = [];
      if (upload) ({ cloud, refused } = await send(patch));
      else cloud ??= await request();
      if (!active()) return;
      if (Object.keys(changes(snapshot, local())).length) {
        // Changed meanwhile: the newer change goes up before anything is taken.
        savePairing({
          account,
          synced: { ...last, local: snapshot, names: sharedNames() },
        });
        force = true;
        again = true;
        return;
      }
      if (cloud.rev) {
        const before = startedAgain(last.cloud, cloud.settings)
          ? {}
          : last.cloud;
        const theirs = { ...cloud.settings };
        for (const name of refused) delete theirs[name];
        const changed = applyPreferences(
          read()! as unknown as SettingsRecord,
          merged(snapshot, before, theirs),
        );
        if (Object.keys(changed).length) apply(changed as Partial<Settings>);
      }
      savePairing({
        account,
        synced: {
          rev: cloud.rev,
          cloud: cloud.settings,
          local: local(),
          names: sharedNames(),
        },
      });
      full = undefined;
      report({ message: synced() });
    } catch (error) {
      if (current !== generation) return;
      const message = messageOf(error);
      if (isFull(message)) {
        full = local();
        force = false;
        report({
          message:
            "Your cloud settings are full, so your latest changes stay on this device.",
        });
        return;
      }
      force = true;
      // Only signing in again helps, which restarts this.
      stuck = /sign in again/i.test(message);
      report({ message: `${message.replace(/\.$/, "")}.` });
      if (!stuck) schedule(RETRY_MS);
    } finally {
      running = false;
      if (again) {
        again = false;
        schedule(CHANGE_WAIT_MS);
      }
    }
  }

  function restart() {
    generation++;
    unwatch?.();
    unwatch = undefined;
    incoming = undefined;
    force = false;
    stuck = false;
    full = undefined;
    window.clearTimeout(timer);
    report({
      running: true,
      message: actingAs() ? "Paused while acting as someone else." : "",
    });
    if (!status.account) return;
    if (running) again = true;
    else void run();
  }
  const idle = () => !status.account || !!status.choose || stuck;
  const changed = () => {
    if (!idle()) schedule(CHANGE_WAIT_MS);
  };
  const check = () => {
    if (!idle() && !running && !force) void run();
  };
  // The Cinema window turns syncing off when it resets the settings.
  const stored = (event: StorageEvent) => {
    if (event.key === CLOUD_SETTINGS_KEY && !event.newValue) restart();
  };
  runner = {
    restart,
    changed,
    sync: () => {
      force = true;
      stuck = false;
      void run();
    },
  };
  const stopAccount = onLyssnaAccountChange(restart);
  const stopActing = onActingAs(restart);
  const poll = window.setInterval(check, CHECK_MS);
  window.addEventListener("blur", check);
  window.addEventListener("online", restart);
  window.addEventListener("storage", stored);
  restart();
  return () => {
    generation++;
    runner = undefined;
    again = false;
    stopAccount();
    stopActing();
    unwatch?.();
    window.clearTimeout(timer);
    window.clearInterval(poll);
    window.removeEventListener("blur", check);
    window.removeEventListener("online", restart);
    window.removeEventListener("storage", stored);
    report({ running: false });
  };
}
