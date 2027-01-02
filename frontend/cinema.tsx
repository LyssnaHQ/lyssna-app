import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import "./styles.css";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Settings as SettingsIcon, X } from "lucide-react";
import { rpc } from "./bridge";
import { LyricsPage } from "./components";
import { lastSettingsTab } from "./settings-place";
const SettingsWindow = lazy(() =>
  import("./settings-window").then((m) => ({ default: m.SettingsWindow })),
);
import { useAppFonts } from "./custom-fonts";
import { GlassRefractionFilter } from "./glass-refraction";
import { IS_MAC } from "./platform";
import { sendPlayer, useDesktopState } from "./desktop-state";
import { FullScreenIcon, UploadIcon } from "./toolbar-icons";
import {
  LyricsToggles,
  RefreshLyrics,
  usePinnedEffects,
  YtmVideoToggle,
  useSourcePicker,
} from "./lyrics-toolbar";
import { withVideoSetting } from "./youtube-embed";
import { canMarkInstrumental } from "./review-api";
import type { AppState } from "./state";
import type { Album, Artist, Track } from "./types";

/** The view name the desktop gives the Cinema window. */
export const CINEMA_VIEW = "cinema";

/** What the Cinema window asks the main window to do: things that live
 *  there, such as opening a page, importing lyrics or showing settings. */
export type CinemaRequest =
  | { kind: "route"; route: string }
  | { kind: "import" }
  | { kind: "create" }
  | { kind: "database" }
  | { kind: "animator" }
  | { kind: "settings" };

const askMain = (request: CinemaRequest) =>
  void emitTo("main", "cinema-request", request).catch(() => {});

/** Cinema Lyrics, as the pixels-spicy-lyrics fork's: the full screen lyrics
 *  page in a window of its own that can be moved, resized or made full
 *  screen, following the same playback as the main window. Native here, so
 *  it needs no developer tools. */
export function CinemaLyrics() {
  const [rawState, dispatch] = useDesktopState();
  const state = useMemo(() => withVideoSetting(rawState), [rawState]);
  const fonts = useAppFonts(state.settings);
  const track = state.playback.item;
  // Settings open over Cinema, full screen or not, as Spicy Lyrics' do.
  const [settingsTab, setSettingsTab] =
    useState<ReturnType<typeof lastSettingsTab>>();
  const settingsOpen = useRef(false);
  settingsOpen.current = !!settingsTab;
  const menuOpen = useRef(false);
  const [marksInstrumental, setMarksInstrumental] = useState(false);
  useEffect(() => {
    void rpc<{ role: string; tier?: number } | null>("lyssna_account").then(
      (account) =>
        setMarksInstrumental(
          canMarkInstrumental(account?.role, account?.tier ?? 0),
        ),
      () => {},
    );
  }, []);
  const notify = useCallback(
    (message: string, error = false) =>
      dispatch({ type: "notice", message, error }),
    [dispatch],
  );
  const call = useCallback(
    async <T,>(
      command: string,
      args?: Record<string, unknown>,
    ): Promise<T | undefined> => {
      try {
        return await rpc<T>(command, args);
      } catch (error) {
        notify(String(error), true);
        return undefined;
      }
    },
    [notify],
  );
  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => dispatch({ type: "toast_clear" }), 6000);
    return () => clearTimeout(timer);
  }, [state.toast, dispatch]);
  useEffect(() => {
    document.title = track ? `${track.name} · Lyssna Cinema` : "Lyssna Cinema";
  }, [track?.name]);
  const fullscreen = async () => {
    const window = getCurrentWindow();
    await window.setFullscreen(!(await window.isFullscreen()));
  };
  // F11 toggles full screen and Escape leaves it, as in the main window.
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "F11") {
        event.preventDefault();
        void fullscreen();
      } else if (event.key === "Escape" && !settingsOpen.current && !menuOpen.current)
        void getCurrentWindow()
          .isFullscreen()
          .then((on) => {
            if (on) void getCurrentWindow().setFullscreen(false);
          });
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  const updateSettings = (change: Partial<AppState["settings"]>) => {
    const settings = { ...state.settings, ...change };
    dispatch({ type: "settings", settings });
    void rpc("save_settings", { settings }).catch(() => {});
  };
  const pinnedEffects = usePinnedEffects(state.settings, updateSettings);
  const sourcePicker = useSourcePicker(
    track?.uri,
    state.settings.lyrics_source_order,
    notify,
  );
  menuOpen.current = pinnedEffects.open || sourcePicker.open;
  const save = (song: Track) => {
    const saved = !state.saved[song.uri];
    dispatch({ type: "saved", uri: song.uri, saved });
    void rpc("save_item", { uri: song.uri, saved }).catch(() =>
      dispatch({ type: "saved", uri: song.uri, saved: !saved }),
    );
  };
  const open = (route: string) => askMain({ kind: "route", route });
  return (
    <div
      style={fonts}
      className={`application immersive cinema ${IS_MAC ? "macos" : ""} ${state.settings.reduce_motion ? "reduce-motion" : ""} ${state.settings.liquid_glass ? "liquid-glass glass-refraction" : ""}`}
    >
      <div className="workspace">
        <main className="center-panel showing-lyrics">
          <LyricsPage
            state={state}
            immersive
            onPlayer={(request) => sendPlayer(state, request, dispatch)}
            onAlbum={(album: Album) => {
              const id = album.id || album.uri?.split(":")[2];
              if (id) open(`album:${id}`);
            }}
            onArtist={(artist: Artist) => {
              const id = artist.id || artist.uri?.split(":")[2];
              if (id) open(`artist:${id}`);
            }}
            onImport={() => askMain({ kind: "import" })}
            onCreate={() => askMain({ kind: "create" })}
            onRetry={() => void rpc("retry_lyrics").catch(() => {})}
            onSave={save}
            notify={notify}
            marksInstrumental={marksInstrumental}
          >
            <div className="lyrics-toolbar" role="toolbar" aria-label="Lyrics">
              <LyricsToggles
                settings={state.settings}
                onSettings={updateSettings}
              />
              <YtmVideoToggle
                uri={track?.uri}
                settings={state.settings}
                onSettings={updateSettings}
              />
              {pinnedEffects.buttons}
              <span className="toolbar-divider" aria-hidden="true" />
              {sourcePicker.button}
              <button
                className="icon-button"
                title="Load TTML"
                data-icon="upload"
                onClick={() => askMain({ kind: "import" })}
              >
                <UploadIcon />
              </button>
              <RefreshLyrics settings={state.settings} notify={notify} />
              <button
                className="icon-button"
                title="Full screen"
                data-icon="fullscreen"
                onClick={() => void fullscreen()}
              >
                <FullScreenIcon />
              </button>
              <button
                className="icon-button"
                title="Lyssna settings"
                data-icon="settings"
                onClick={() =>
                  setSettingsTab(
                    lastSettingsTab(
                      state.settings.settings_remember_place !== false,
                    ),
                  )
                }
              >
                <SettingsIcon size={18} />
              </button>
              <button
                className="icon-button"
                title="Close Cinema"
                aria-label="Close Cinema"
                onClick={() => void getCurrentWindow().close()}
              >
                <X size={18} />
              </button>
            </div>
          </LyricsPage>
        </main>
      </div>
      {state.profile && settingsTab && (
        <Suspense fallback={null}>
          <SettingsWindow
            state={state}
            initialTab={settingsTab}
            onSettings={updateSettings}
            onLoadTtml={() => {
              setSettingsTab(undefined);
              askMain({ kind: "import" });
            }}
            onDatabase={() => {
              setSettingsTab(undefined);
              askMain({ kind: "database" });
            }}
            onOpen={(url) => void call("open_link", { url })}
            onClose={() => setSettingsTab(undefined)}
            onCall={call}
            onNotice={notify}
            onManageAnimator={() => {
              setSettingsTab(undefined);
              askMain({ kind: "animator" });
            }}
          />
        </Suspense>
      )}
      {pinnedEffects.menu}
      {sourcePicker.menu}
      {state.toast && (
        <div
          className={`toast ${state.toast.error ? "error" : ""}`}
          role="status"
        >
          <span>{state.toast.message}</span>
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => dispatch({ type: "toast_clear" })}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {state.settings.liquid_glass && <GlassRefractionFilter />}
    </div>
  );
}
