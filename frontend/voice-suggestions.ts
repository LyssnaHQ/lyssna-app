import { useEffect, useMemo, useSyncExternalStore } from "react";
import { rpc } from "./bridge";
import { artistNames, voicesOf } from "./song-parts";
import {
  artistKey,
  suggestVoiceColors,
  validVoiceColor,
  voiceKey,
  withoutStoredColors,
  type StoredVoiceColor,
} from "./voice-palette";

export type VoiceColorAnswer = Record<string, StoredVoiceColor>;

// Artists' colours and the suggestions turned down, until the app closes.
let state = {
  stored: new Map<string, StoredVoiceColor>() as ReadonlyMap<
    string,
    StoredVoiceColor
  >,
  dismissed: new Map<string, ReadonlySet<string>>() as ReadonlyMap<
    string,
    ReadonlySet<string>
  >,
};
const asked = new Set<string>();
// A late answer must not undo a reviewer's own change.
const changedHere = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const update = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
};

export function learnVoiceColors(answer?: VoiceColorAnswer | null) {
  const found = Object.values(answer ?? {}).filter(
    (each) =>
      each?.name &&
      !changedHere.has(artistKey(each.name)) &&
      validVoiceColor(each.color ?? ""),
  );
  if (!found.length) return;
  const stored = new Map(state.stored);
  // Keyed again here: Go and JavaScript lowercase a few letters differently.
  for (const each of found)
    stored.set(artistKey(each.name), {
      ...each,
      color: each.color.toLowerCase(),
    });
  update({ stored });
}

const API_NAMES = 100;

async function fetchVoiceColors(names: ReadonlyMap<string, string>) {
  const wanted = [...names].filter(
    ([key, name]) =>
      key && name.length <= 200 && !asked.has(key) && !state.stored.has(key),
  );
  for (let at = 0; at < wanted.length; at += API_NAMES) {
    const batch = wanted.slice(at, at + API_NAMES);
    batch.forEach(([key]) => asked.add(key));
    try {
      const answer = await rpc<{ colors?: VoiceColorAnswer } | null>(
        "lyssna_voice_colors",
        { names: batch.map(([, name]) => name) },
      );
      // A default saved meanwhile is newer than this answer.
      learnVoiceColors(
        Object.fromEntries(
          Object.entries(answer?.colors ?? {}).filter(
            ([, each]) => !state.stored.has(artistKey(each.name)),
          ),
        ),
      );
    } catch {
      // Suggestions are optional; the next edit asks again.
      batch.forEach(([key]) => asked.delete(key));
    }
  }
}

const REFRESH_MS = 3000;

async function refreshVoiceColors(names: ReadonlyMap<string, string>) {
  const wanted = [...names].filter(([key, name]) => key && name.length <= 200);
  for (let at = 0; at < wanted.length; at += API_NAMES) {
    const batch = wanted.slice(at, at + API_NAMES);
    // Asked after any change made here, so this answer includes it.
    batch.forEach(([key]) => changedHere.delete(key));
    const answer = await rpc<{ colors?: VoiceColorAnswer } | null>(
      "lyssna_voice_colors",
      { names: batch.map(([, name]) => name) },
    );
    const stored = new Map(state.stored);
    for (const [key] of batch) {
      asked.add(key);
      if (changedHere.has(key)) continue;
      stored.delete(key);
    }
    update({ stored });
    learnVoiceColors(answer?.colors);
  }
}

/** The picked colours an opened submission keeps: Lyssna's stored colours,
 *  asked for afresh, win over the ones it was sent with. */
export async function submissionPalette(
  uri: string,
  voices: readonly string[],
  sent: ReadonlyMap<string, string>,
) {
  const names = new Map(
    voices
      .flatMap((voice) => artistNames(voice))
      .map((name) => [artistKey(name), name] as const),
  );
  if (names.size)
    await Promise.race([
      // Offline, the colours already known still apply.
      refreshVoiceColors(names).catch(() => {}),
      new Promise((resolve) => window.setTimeout(resolve, REFRESH_MS)),
    ]);
  dismissSuggestions(
    uri,
    new Map(voices.map((voice) => [voiceKey(voice), false])),
  );
  return withoutStoredColors(voices, sent, state.stored);
}

const voiceColorPath = (name: string) =>
  `/v1/voice-colors/${encodeURIComponent(name)}`;

export async function saveVoiceColor(name: string, color: string) {
  await rpc("lyssna_review", {
    method: "put",
    path: voiceColorPath(name),
    body: { color },
  });
  const key = artistKey(name);
  changedHere.delete(key);
  learnVoiceColors({ [name]: { name, color, source: "reviewer" } });
  changedHere.add(key);
}

export async function clearVoiceColor(name: string) {
  await rpc("lyssna_review", { method: "delete", path: voiceColorPath(name) });
  const stored = new Map(state.stored);
  stored.delete(artistKey(name));
  changedHere.add(artistKey(name));
  asked.add(artistKey(name));
  update({ stored });
}

export function dismissSuggestions(
  uri: string,
  changes: ReadonlyMap<string, boolean>,
) {
  if (!changes.size) return;
  const keys = new Set(state.dismissed.get(uri));
  for (const [key, dismissed] of changes)
    if (dismissed) keys.add(key);
    else keys.delete(key);
  update({ dismissed: new Map(state.dismissed).set(uri, keys) });
}

const NONE: ReadonlySet<string> = new Set();

export function useStoredVoiceColors(uri?: string) {
  const { stored, dismissed } = useSyncExternalStore(subscribe, () => state);
  return { stored, dismissed: (uri && dismissed.get(uri)) || NONE };
}

/** Asks for the colours of a song's artists once a run of edits settles. */
export function useVoiceColorFetch(voices: readonly string[]) {
  const names = useMemo(() => {
    if (!voices.some((voice) => voiceKey(voice))) return "";
    return JSON.stringify(
      [
        ...new Map(
          voices
            .flatMap((voice) => artistNames(voice))
            .map((name) => [artistKey(name), name] as const),
        ),
      ].sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  }, [voices]);
  useEffect(() => {
    if (!names) return;
    const timer = window.setTimeout(
      () => void fetchVoiceColors(new Map(JSON.parse(names))),
      400,
    );
    return () => window.clearTimeout(timer);
  }, [names]);
}

export const headingVoices = (
  lines: readonly { part?: string; singer?: string }[],
) =>
  lines.flatMap((line) =>
    line.part && line.singer ? voicesOf(line.singer) : [],
  );

/** A song's picks with the suggestions it shows where nothing is picked. */
export function shownVoicePalette(
  voices: readonly string[],
  picked: ReadonlyMap<string, string>,
  stored: ReadonlyMap<string, StoredVoiceColor>,
  dismissed: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const shown = new Map(picked);
  for (const [key, { color }] of suggestVoiceColors(
    voices,
    picked,
    stored,
    dismissed,
  ))
    if (!picked.has(key) && !dismissed.has(key)) shown.set(key, color);
  return shown;
}
