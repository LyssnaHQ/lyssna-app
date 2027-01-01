import "./lyric-cjk.css";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { PinButton } from "./quick-effects";
import { RotateCcw } from "lucide-react";
import type { Settings } from "./types";
import { SettingRow, Toggle } from "./setting-row";
export type StoredFont = { family: string; name: string; data: Blob };
/** Fonts imported before the rename to Lyssna live in this database. */
const LEGACY_DATABASE = "spotiflex-fonts";
/** Custom font families: `LyssnaFont_<sha256>`, or the pre-rename
 * `SpotiFlexFont_<sha256>` still saved in settings and font storage. */
const isCustomFont = (family?: string) =>
  !!family && /^(Lyssna|SpotiFlex)Font_/.test(family);
let database: Promise<IDBDatabase> | undefined;
function openFonts() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("lyssna-fonts", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("fonts", { keyPath: "family" });
    request.onsuccess = () => {
      const db = request.result;
      // A failed import leaves the old fonts in place for the next start.
      importLegacyFonts(db)
        .catch(() => {})
        .finally(() => resolve(db));
    };
    request.onerror = () => {
      database = undefined;
      reject(new Error("Custom font storage is unavailable"));
    };
  }));
}
function allFonts(db: IDBDatabase) {
  return new Promise<StoredFont[]>((resolve, reject) => {
    const request = db.transaction("fonts").objectStore("fonts").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
/** Copies fonts from the pre-rename database into an empty `db`, then
 * deletes the old database. */
async function importLegacyFonts(db: IDBDatabase) {
  if ((await allFonts(db)).length) return;
  if (
    indexedDB.databases &&
    !(await indexedDB.databases()).some(({ name }) => name === LEGACY_DATABASE)
  )
    return;
  const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(LEGACY_DATABASE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (legacy.objectStoreNames.contains("fonts")) {
      const fonts = await allFonts(legacy);
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("fonts", "readwrite");
        for (const font of fonts) transaction.objectStore("fonts").put(font);
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () =>
          reject(transaction.error);
      });
    }
  } finally {
    legacy.close();
  }
  indexedDB.deleteDatabase(LEGACY_DATABASE);
}
export async function storedFonts() {
  return allFonts(await openFonts());
}
const loaded = new Map<string, Promise<void>>();
async function registerFont(font: StoredFont) {
  if (!loaded.has(font.family))
    loaded.set(
      font.family,
      (async () => {
        const face = new FontFace(font.family, await font.data.arrayBuffer(), {
          weight: "100 900",
        });
        await face.load();
        document.fonts.add(face);
      })().catch((error) => {
        loaded.delete(font.family);
        throw error;
      }),
    );
  return loaded.get(font.family);
}
export async function loadSelectedFonts(families: (string | undefined)[]) {
  const wanted = [
    ...new Set(
      families.filter((family): family is string => isCustomFont(family)),
    ),
  ];
  if (!wanted.length) return;
  const fonts = await storedFonts();
  await Promise.all(
    fonts.filter((font) => wanted.includes(font.family)).map(registerFont),
  );
}
const APP_FALLBACK =
  'Metropolis, "Lyssna Vazirmatn", "Segoe UI Variable Text", "Segoe UI", Arial, sans-serif';
const LYRIC_FALLBACK =
  '"Lyssna Hangul", "Inter Variable", "Lyssna Vazirmatn", "Segoe UI", "Lyssna CJK", "Lyssna Han", sans-serif';
export function fontFamily(family?: string, fallback = APP_FALLBACK) {
  if (!family?.trim() || family.length > 100 || /[\x00-\x1f\x7f]/.test(family))
    return undefined;
  return `"${family.trim().replace(/["\\]/g, "\\$&")}", ${fallback}`;
}
/** Whether this computer has a font: text set in a missing one measures the
 *  same as each fallback. */
function fontInstalled(name: string) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return true;
  const family = name.trim().replace(/["\\]/g, "\\$&");
  const sample = "AWilm90 中あ한عאक★";
  return ["monospace", "serif", "sans-serif"].some((fallback) => {
    context.font = `48px ${fallback}`;
    const without = context.measureText(sample).width;
    context.font = `48px "${family}", ${fallback}`;
    return context.measureText(sample).width !== without;
  });
}
type FontField = "ui_font" | "lyric_font";
type FontSwitch = "custom_fonts_enabled" | "lyrics_font_enabled";
const fontSwitch = {
  ui_font: "custom_fonts_enabled",
  lyric_font: "lyrics_font_enabled",
} as const satisfies Record<FontField, FontSwitch>;
/** The chosen font, unless its switch is off. */
export const activeFont = (
  settings: Pick<Settings, FontField | FontSwitch>,
  field: FontField,
) => (settings[fontSwitch[field]] === false ? "" : settings[field]);
/** The fonts to offer: used before, then common ones. */
export function suggestedFonts(settings: Pick<Settings, "font_history">) {
  const seen = new Set<string>();
  return [...(settings.font_history ?? []), ...systemFonts].filter((name) => {
    const key = name.toLowerCase();
    return !seen.has(key) && !!seen.add(key);
  });
}
/** The interface and lyrics fonts a window's root uses, loading chosen
 *  custom fonts, so every window shows lyrics in the same typeface. */
export function useAppFonts(
  settings: Pick<Settings, FontField | FontSwitch>,
): CSSProperties {
  const app = activeFont(settings, "ui_font");
  const lyric = activeFont(settings, "lyric_font");
  useEffect(() => {
    void loadSelectedFonts([app, lyric]).catch(() => {});
  }, [app, lyric]);
  const lyrics = fontFamily(lyric, LYRIC_FALLBACK);
  return {
    fontFamily: fontFamily(app),
    "--lyric-font": lyrics || LYRIC_FALLBACK,
    "--custom-lyric-weight": lyrics ? "400" : undefined,
    // Song details beside the lyrics follow a chosen lyrics font, and
    // otherwise keep the app font (Metropolis).
    "--lyric-detail-font": lyrics,
  } as CSSProperties;
}
export const systemFonts = [
  "Segoe UI",
  "Arial",
  "Georgia",
  "Verdana",
  "Trebuchet MS",
  "Consolas",
];
export function FontSettings({
  settings,
  onSettings,
  onNotice,
}: {
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onNotice: (message: string) => void;
}) {
  const [fonts, setFonts] = useState<StoredFont[]>([]),
    [importing, setImporting] = useState(false),
    // A typed name stays here until it names a font this computer has.
    [typed, setTyped] = useState<{ key: string; name: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let disposed = false;
    void storedFonts()
      .then((fonts) => {
        if (!disposed) setFonts(fonts);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  const checkTyped = () => {
    if (!typed) return;
    setTyped(null);
    onNotice(`${typed.name.trim()} is not installed on this computer.`);
  };
  const remember = (key: FontField) => {
    const name = settings[key];
    const history = settings.font_history ?? [];
    if (!name || isCustomFont(name) || history[0] === name) return;
    onSettings({
      font_history: [
        name,
        ...history.filter((old) => old.toLowerCase() !== name.toLowerCase()),
      ].slice(0, 20),
    });
  };
  const importFont = async (file: File) => {
    setImporting(true);
    try {
      if (
        !/\.(ttf|otf|woff2?)$/i.test(file.name) ||
        file.size > 5 * 1024 * 1024 ||
        !file.size
      )
        throw new Error("Choose a TTF, OTF, WOFF or WOFF2 font up to 5 MB.");
      const hash = await crypto.subtle.digest(
          "SHA-256",
          await file.arrayBuffer(),
        ),
        family = `LyssnaFont_${Array.from(new Uint8Array(hash))
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("")}`;
      if (fonts.length >= 20 && !fonts.some((font) => font.family === family))
        throw new Error("Up to 20 custom fonts can be imported.");
      const font = {
        family,
        name: file.name.replace(/\.(ttf|otf|woff2?)$/i, ""),
        data: file,
      };
      await registerFont(font);
      const db = await openFonts();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("fonts", "readwrite");
        transaction.objectStore("fonts").put(font);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      setFonts((previous) => [
        ...previous.filter((font) => font.family !== family),
        font,
      ]);
      onSettings({ lyric_font: family, lyrics_font_enabled: true });
      onNotice("Font imported and applied to lyrics.");
    } catch (error) {
      onNotice(
        error instanceof Error ? error.message : "Could not import this font.",
      );
    } finally {
      setImporting(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <>
      {(
        [
          ["lyric_font", "Lyrics font", "Used for lyric lines only."],
          ["ui_font", "App font", "Used across menus, lists and the player."],
        ] as const
      ).map(([key, label, help]) => {
        const enabled = settings[fontSwitch[key]] !== false;
        return (
          <SettingRow
            key={key}
            label={label}
            help={`${help} Type an installed font name; it applies once the name matches.`}
            keywords="font typeface"
          >
            <div className="font-control">
              <input
                className="settings-select font-select"
                type="text"
                aria-label={label}
                list={`${key}-fonts`}
                placeholder="Default"
                autoComplete="off"
                spellCheck={false}
                maxLength={100}
                disabled={!enabled}
                value={
                  typed?.key === key
                    ? typed.name
                    : (fonts.find((font) => font.family === settings[key])
                        ?.name ??
                      (isCustomFont(settings[key])
                        ? "Saved custom font"
                        : (settings[key] ?? "")))
                }
                onChange={(event) => {
                  const name = event.target.value;
                  if (/^(default)?$/i.test(name.trim())) {
                    setTyped(null);
                    if (settings[key]) onSettings({ [key]: "" });
                    return;
                  }
                  const imported = fonts.find(
                    (font) => font.name.toLowerCase() === name.toLowerCase(),
                  );
                  if (imported || fontInstalled(name)) {
                    setTyped(null);
                    onSettings({ [key]: imported?.family ?? name });
                  } else setTyped({ key, name });
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  checkTyped();
                  remember(key);
                }}
                onBlur={() => {
                  checkTyped();
                  remember(key);
                }}
              />
              {enabled && settings[key] && (
                <button
                  type="button"
                  className="icon-button font-reset"
                  aria-label={`Use the default ${label.toLowerCase()}`}
                  title="Use the default font"
                  onClick={() => {
                    setTyped(null);
                    onSettings({ [key]: "" });
                  }}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                </button>
              )}
              {key === "lyric_font" && (
                <PinButton
                  id="lyric_font"
                  settings={settings}
                  onSettings={onSettings}
                />
              )}
              <datalist id={`${key}-fonts`}>
                <option value="Default" />
                {suggestedFonts(settings).map((name) => (
                  <option key={name} value={name} />
                ))}
                {fonts.map((font) => (
                  <option key={font.family} value={font.name} />
                ))}
              </datalist>
              <Toggle
                label={`Use custom ${label.toLowerCase()}`}
                checked={enabled}
                onChange={(checked) => {
                  setTyped(null);
                  onSettings({ [fontSwitch[key]]: checked });
                }}
              />
            </div>
          </SettingRow>
        );
      })}
      <SettingRow
        label="Custom fonts"
        help="Import a TTF, OTF, WOFF or WOFF2 file up to 5 MB. It applies to lyrics and can be picked as the app font too."
        keywords="font import upload"
      >
        <input
          ref={input}
          className="file-input"
          type="file"
          accept=".ttf,.otf,.woff,.woff2"
          aria-label="Import custom font"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void importFont(file);
          }}
        />
        <button
          className="pill outline"
          disabled={importing}
          onClick={() => input.current?.click()}
        >
          {importing ? "Importing font…" : "Import custom font"}
        </button>
      </SettingRow>
    </>
  );
}
