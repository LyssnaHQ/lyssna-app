import { useEffect, useState, type MouseEvent } from "react";
import { Check } from "lucide-react";
import { rpc } from "./bridge";
import {
  pickerActive,
  PINNABLE_PICKERS,
  QuickEffectMenu,
  type PickerId,
} from "./quick-effects";
import { DEFAULT_SOURCES, SOURCES } from "./settings-window";
import {
  CompactIcon,
  HideArtworkIcon,
  PINNABLE_EFFECTS,
  RetryIcon,
  SourceIcon,
  SwapSidesIcon,
  TranslateIcon,
  VideoIcon,
  WordSyncIcon,
} from "./toolbar-icons";
import type { Settings } from "./types";

type Notify = (message: string, error?: boolean) => void;
type Update = (patch: Partial<Settings>) => void;

const TOGGLES = [
  ["romanized", "Romanization", TranslateIcon],
  ["experimental_word_sync", "Experimental word sync", WordSyncIcon],
  ["lyrics_compact", "Compact lyrics", CompactIcon],
  ["lyrics_hide_artwork", "Hide artwork", HideArtworkIcon],
  ["lyrics_artwork_right", "Artwork on the right", SwapSidesIcon],
] as const;
const LAYOUT = [
  "lyrics_compact",
  "lyrics_hide_artwork",
  "lyrics_artwork_right",
];

/** The toolbar's lyric and layout toggles. `glide` animates the ones that
 *  move the page about. */
export function LyricsToggles({
  settings,
  onSettings,
  glide = (update) => update(),
}: {
  settings: Settings;
  onSettings: Update;
  glide?: (update: () => void) => void;
}) {
  return TOGGLES.map(([key, label, Icon]) => {
    const on = !!settings[key];
    const toggle = () => onSettings({ [key]: !on });
    return (
      <button
        key={key}
        className={`icon-button ${on ? "active" : ""}`}
        data-icon={key}
        title={label}
        aria-pressed={on}
        onClick={() => (LAYOUT.includes(key) ? glide(toggle) : toggle())}
      >
        <Icon />
      </button>
    );
  });
}

/** Turns music videos off and on. It is pinned from the start, and shows only
 *  while a YouTube Music song plays. */
export function YtmVideoToggle({
  uri,
  settings,
  onSettings,
}: {
  uri: string | undefined;
  settings: Settings;
  onSettings: Update;
}) {
  if (!uri?.startsWith("ytm:") || settings.ytm_video_button === false)
    return null;
  const on = settings.ytm_music_videos !== false;
  return (
    <button
      className={`icon-button ${on ? "active" : ""}`}
      data-icon="ytm_music_videos"
      title="Music videos"
      aria-pressed={on}
      onClick={() => onSettings({ ytm_music_videos: !on })}
    >
      <VideoIcon />
    </button>
  );
}

/** The effects pinned in Settings. The list a picker opens is separate: it
 *  belongs outside the toolbar, whose glass would clip it. */
export function usePinnedEffects(settings: Settings, onSettings: Update) {
  const [open, setOpen] = useState<{
    id: PickerId;
    anchor: HTMLElement;
  } | null>(null);
  const buttons = (settings.pinned_lyric_effects ?? []).map((key) => {
    if (key in PINNABLE_PICKERS) {
      const id = key as PickerId;
      const { label, Icon } = PINNABLE_PICKERS[id];
      return (
        <button
          key={id}
          className={`icon-button ${open?.id === id || pickerActive(id, settings) ? "active" : ""}`}
          data-icon={id}
          title={label}
          aria-haspopup="menu"
          aria-expanded={open?.id === id}
          onClick={(event) => setOpen({ id, anchor: event.currentTarget })}
        >
          <Icon />
        </button>
      );
    }
    if (!(key in PINNABLE_EFFECTS)) return null;
    const toggle = key as keyof typeof PINNABLE_EFFECTS;
    const effect = PINNABLE_EFFECTS[toggle];
    const on = !!settings[toggle];
    return (
      <button
        key={key}
        className={`icon-button ${on ? "active" : ""}`}
        data-icon={key}
        title={effect.label}
        aria-pressed={on}
        onClick={() => onSettings({ [key]: !on })}
      >
        <effect.Icon />
      </button>
    );
  });
  const menu = open && (
    <QuickEffectMenu
      id={open.id}
      anchor={open.anchor}
      settings={settings}
      onSettings={onSettings}
      onClose={() => setOpen(null)}
    />
  );
  return { buttons, menu, open: !!open };
}

/** The button and menu that pick one song's lyrics source. */
export function useSourcePicker(
  uri: string | undefined,
  order: string[] | undefined,
  notify: Notify,
) {
  const [source, setSource] = useState<string | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    setSource(null);
    if (!uri) return;
    let active = true;
    void rpc<string | null>("lyrics_song_source", { uri }).then(
      (source) => active && setSource(source ?? null),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [uri]);
  const choose = (next: string | null) => {
    setAt(null);
    void rpc("set_lyrics_song_source", { source: next }).then(
      () => {
        setSource(next);
        notify(
          next
            ? `${SOURCES[next]?.name ?? next} lyrics for this song whenever it has them.`
            : "This song follows your source order again.",
        );
      },
      (error) => notify(String(error), true),
    );
  };
  const button = (
    <button
      className={`icon-button ${source || at ? "active" : ""}`}
      title="Lyrics source"
      data-icon="source"
      aria-haspopup="menu"
      aria-expanded={!!at}
      onClick={(event: MouseEvent<HTMLElement>) => {
        if (at) return setAt(null);
        const box = event.currentTarget.getBoundingClientRect();
        setAt({ x: box.left, y: box.bottom + 8 });
        // Another window may have changed it.
        if (uri)
          void rpc<string | null>("lyrics_song_source", { uri }).then(
            (source) => setSource(source ?? null),
            () => {},
          );
      }}
    >
      <SourceIcon />
    </button>
  );
  const sources = [...(order ?? DEFAULT_SOURCES), ...DEFAULT_SOURCES]
    .filter((id, index, all) => SOURCES[id] && all.indexOf(id) === index)
    .map((id) => ({ id, name: SOURCES[id].name }));
  const menu = at && (
    <>
      <div className="popover-dismiss" onClick={() => setAt(null)} />
      <div
        className="song-menu popover source-menu"
        role="menu"
        aria-label="Lyrics source"
        style={{ left: at.x, top: at.y }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setAt(null);
        }}
      >
        {[{ id: null, name: "Your source order" }, ...sources].map(
          ({ id, name }) => (
            <button
              key={id ?? ""}
              role="menuitemradio"
              aria-checked={source === id}
              className={source === id ? "active" : ""}
              onClick={() => choose(id)}
            >
              {name}
              {source === id && <Check className="menu-chevron" size={16} />}
            </button>
          ),
        )}
      </div>
    </>
  );
  return { button, menu, open: !!at };
}

const REFRESH = {
  song: "Refresh lyrics (clears this song's saved copy)",
  reload: "Reload lyrics (keeps saved copies)",
  all: "Refresh lyrics (clears every saved copy)",
} as const;

/** What the button clears before fetching again is a setting. */
export function RefreshLyrics({
  settings,
  notify,
}: {
  settings: Settings;
  notify: Notify;
}) {
  if (settings.lyrics_cache_button === false) return null;
  const action = settings.lyrics_cache_action ?? "song";
  return (
    <button
      className="icon-button"
      title={REFRESH[action]}
      data-icon="retry"
      onClick={() =>
        void (
          action === "all"
            ? rpc("clear_lyrics_cache")
            : rpc("refresh_lyrics", { keepSaved: action === "reload" })
        ).then(
          () => notify("Fetching fresh lyrics…"),
          (error) => notify(String(error), true),
        )
      }
    >
      <RetryIcon />
    </button>
  );
}
