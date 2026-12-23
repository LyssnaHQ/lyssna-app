import * as engine from "./lyric-engine";

// Version 1 wire format shared by both Lyssna apps.
export type SettingsRecord = Record<string, unknown>;
export type TransferLyrics = {
  uri: string;
  kind: "ttml" | "lrc" | "json";
  text: string;
  key?: string;
  name?: string;
  artists?: string;
  image?: string;
};
export type PluginPreferences = {
  settings: SettingsRecord;
  uiState: SettingsRecord;
  songOffsets: Record<string, number>;
  enhancements: SettingsRecord;
  playlistFolders: unknown[];
};
export type SettingsTransfer = {
  format: "lyssna-settings";
  version: 1;
  source: "plugin" | "standalone";
  exportedAt: string;
  plugin?: PluginPreferences;
  standalone?: { settings: SettingsRecord; storage?: Record<string, string> };
  lyrics: TransferLyrics[];
};

export const TRANSFER_LIMIT = 100 * 1024 * 1024;
export function isRecord(value: unknown): value is SettingsRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unwrap<T>(raw: string): T {
  const result = JSON.parse(raw) as { ok?: T; error?: string };
  if (result.error !== undefined) throw new Error(result.error);
  return result.ok as T;
}

export function parseTransfer(text: string): SettingsTransfer {
  return unwrap<SettingsTransfer>(engine.parseTransfer(text));
}

export function pluginPreferences(file: SettingsTransfer): PluginPreferences {
  return unwrap<PluginPreferences>(engine.pluginPreferences(JSON.stringify(file)));
}

export function standalonePreferences(file: SettingsTransfer): SettingsRecord {
  return unwrap<SettingsRecord>(engine.standalonePreferences(JSON.stringify(file)));
}

/** Settings with Lyssna Lyrics' names added, so it reads them the same way. */
export function sharedSettings(settings: SettingsRecord): SettingsRecord {
  return unwrap<SettingsRecord>(engine.sharedSettings(JSON.stringify(settings)));
}

export function mergeLyrics(
  preserved: TransferLyrics[],
  current: TransferLyrics[],
): TransferLyrics[] {
  const records = new Map(preserved.map((item) => [item.uri || item.key!, item]));
  for (const item of current) records.set(item.uri || item.key!, item);
  return [...records.values()];
}

export function downloadTransfer(
  file: SettingsTransfer,
  prefix = "lyssna-settings",
): void {
  const text = JSON.stringify(file, null, 2);
  parseTransfer(text);
  downloadText(text, `${prefix}-${fileTime()}.lyssna.json`, "application/json");
}

/** Now, as a file name can hold it. */
export const fileTime = () => new Date().toISOString().replace(/[:.]/g, "-");

export function downloadText(
  text: string,
  name: string,
  type = "text/plain",
): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
