import { MAX_BACKGROUND_BRIGHTNESS } from "./ambience";
import { holdCanvas, releaseCanvas, useCanvasFrame } from "./canvas-frame";
import { dismissOnBackdrop } from "./backdrop";
import { PINNABLE_EFFECTS } from "./toolbar-icons";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Activity,
  AlignLeft,
  AppWindow,
  Archive,
  ArrowDown,
  ArrowUp,
  AudioLines,
  AudioWaveform,
  BadgeInfo,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  EyeOff,
  FileText,
  Film,
  FlaskConical,
  Gauge,
  Hammer,
  HardDrive,
  Headphones,
  Highlighter,
  Image,
  Languages,
  LayoutTemplate,
  LibraryBig,
  ListFilter,
  ListMusic,
  LogOut,
  Maximize,
  Orbit,
  Palette,
  PanelRight,
  PanelsTopLeft,
  PenLine,
  Pin,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Speaker,
  Star,
  Timer,
  Type,
  UserRound,
  Wrench,
  X,
  Snowflake,
  CheckCheck,
  createLucideIcon,
  type LucideIcon,
} from "lucide-react";
import type { AppState } from "./state";
import type {
  AudioQuality,
  NightlyReport,
  Settings,
  SpotifyPlus,
} from "./types";
import { NightlyDialog, nightlyProgress } from "./nightly-dialog";
import {
  HiddenSettings,
  UnreadSettings,
  SettingRow,
  SettingsQuery,
  SettingsRange,
  Toggle,
} from "./setting-row";
import { cloneElement, isValidElement, type ReactElement } from "react";
import { IS_LINUX, IS_MAC } from "./platform";
import { CREDITS, Credits, PEOPLE } from "./credits";
import { FontSettings } from "./custom-fonts";
import { DEFAULT_MARKER, MARKER_COLOURS } from "./highlighter";
import { OffsetSetting } from "./lyric-offset";
import { CloudSettingsRow } from "./cloud-settings-row";
import { LyssnaAccount, type Account } from "./lyssna-account";
import { LyssnaPlaylistSettings } from "./lyssna-playlist-settings";
import { WinterGimmickSetting } from "./seasonal-admin";
import {
  translationMode,
  translationModes,
  translationPatch,
  type TranslationMode,
} from "./translations";
import {
  expireSettingBadges,
  markSettingsRead,
  subscribeUnreadSettings,
  unreadSettings,
} from "./settings-badges";
import {
  previewSeason,
  seasonalSettings,
  useNewYear,
  type SeasonalPreview,
} from "./new-year";
import { AnimatorPresetRow } from "./animator-settings";
import { SOLOIST_PLAYS, SoloistRows } from "./soloist-settings";
import { SettingsTransferControls } from "./settings-transfer-controls";
import { PinButton, PinToggle } from "./quick-effects";
import { WORD_FILTERS } from "./word-filter";
import { SettingsSections, SettingsTabs } from "./settings-frame";
import { DISCORD_INVITE } from "./discord";
import { downloadText, fileTime } from "./transfer-format";
import { useCloudSettings } from "./cloud-settings";
import { queueDataReset, resetSettings } from "./settings-reset";

/** Default source order; LRCLIB starts off. */
export const DEFAULT_SOURCES = [
  "lyssna",
  "apple",
  "lrcred",
  "spotify",
  "ytmusic",
  "unison",
  "lrclib",
];
const DEFAULT_SOURCES_OFF = ["lrclib"];
/** Lyric sources Lyssna can use, as listed in Sources. */
export const SOURCES: Record<string, { name: string; help: string }> = {
  lyssna: {
    name: "Lyssna",
    help: "Lyrics made by the Lyssna community. Receives the track ID, a random ID kept on this computer to count plays, and your IP address.",
  },
  lrcred: {
    name: "lrc.red",
    help: "Free synced lyrics with word timing, looked up by the song's ISRC. Receives the ISRC.",
  },
  apple: {
    name: "Apple Music",
    help: "Apple Music lyrics, looked up through Lyssna by the song's ISRC. When that finds nothing, the title and artist go to Apple's public search.",
  },
  spotify: {
    name: "Spotify",
    help: "Spotify's own lyrics, through your signed-in session.",
  },
  ytmusic: {
    name: "YouTube Music",
    help: "Synced lyrics from YouTube Music, through your signed-in session.",
  },
  unison: {
    name: "Unison",
    help: "Community syncs from Better Lyrics, for YouTube Music songs. Receives the video ID, then the title, artist and length. For Spotify songs, the track ID and ISRC.",
  },
  lrclib: {
    name: "LRCLIB",
    help: "Free open lyrics database. Receives the title, artist, album and length.",
  },
};

const TABS = [
  ["General", Settings2],
  ["Playback", AudioLines],
  ["Appearance", Palette],
  ["Lyrics", AlignLeft],
  ["Effects", FlaskConical],
  ["Views", AppWindow],
  ["Library", LibraryBig],
  ["Sources", FileText],
  ["Tools", Wrench],
  ["Advanced", SlidersHorizontal],
] as const;
const Firework = createLucideIcon("Firework", [
  [
    "path",
    {
      d: "M12 22v-8m0-8V2M9 7 6 4m9 3 3-3M8 10Q4 8 2 11m14-1q4-2 6 1M9 13q-3 1-3 4m9-4q3 1 3 4",
      key: "burst",
    },
  ],
  [
    "path",
    { d: "M12 10h.01M2 6h.01M22 6h.01M2 16h.01M22 16h.01", key: "sparks" },
  ],
]);
const SECTION_ICONS: Record<string, LucideIcon> = {
  Admin: FlaskConical,
  Winter: Snowflake,
  "New Year": Firework,
  Account: UserRound,
  "Startup and window behaviour": Power,
  Updates: RefreshCw,
  Player: Speaker,
  "Quality and crossfade": AudioWaveform,
  Output: Headphones,
  "Downloads and storage": HardDrive,
  "Your Library": LibraryBig,
  Fonts: Type,
  Background: Palette,
  Artwork: Image,
  "Spotify Canvas": Film,
  Interface: PanelsTopLeft,
  "Animation performance": Gauge,
  Language: Languages,
  Credits: BadgeInfo,
  "Timing and scrolling": Timer,
  "Line layout": LayoutTemplate,
  "Loading and missing lyrics": ListFilter,
  "Animation and text effects": Sparkles,
  "Lyric modes": AlignLeft,
  "Space Gravity": Orbit,
  Highlighter: Highlighter,
  "Music effects": AudioLines,
  "Artwork and layout": LayoutTemplate,
  "Controls and details": SlidersHorizontal,
  "Full screen": Maximize,
  "Separate windows": AppWindow,
  "Now Playing sidebar": PanelRight,
  "Providers and imports": ListMusic,
  "Refresh and cache": RefreshCw,
  "Creator and recording": PenLine,
  Diagnostics: Activity,
  Backups: Archive,
  Preferences: Settings2,
  "Settings and build information": Hammer,
  Reset: RotateCcw,
  "Hidden settings": EyeOff,
};
import {
  lastSettingsTab,
  readPlace,
  writePlace,
  type SettingsTab,
} from "./settings-place";
export { lastSettingsTab, type SettingsTab };
type Tab = SettingsTab;
/** Right-click menu that clears the New and Updated tags it was opened on. */
function ReadMenu({
  x,
  y,
  onClose,
  onRead,
}: {
  x: number;
  y: number;
  onClose: () => void;
  onRead: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(y, window.innerHeight - element.offsetHeight - 8))}px`;
    element.querySelector("button")?.focus({ preventScroll: true });
  }, [x, y]);
  return (
    <div
      style={{ display: "contents" }}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        className="popover-dismiss"
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menu}
        className="song-menu popover settings-read-menu"
        role="menu"
        aria-label="Setting tags"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRead();
            onClose();
          }}
        >
          <CheckCheck size={16} aria-hidden="true" />
          <span>Mark as read</span>
        </button>
      </div>
    </div>
  );
}
const footerLogo = (name: string) =>
  new URL(`./footer-logos/${name}`, import.meta.url).href;
const GITHUB_REPO = "https://github.com/LyssnaHQ/lyssna-app";
const FOOTER_LINKS = [
  {
    label: "Discord",
    href: DISCORD_INVITE,
    logo: footerLogo("discord-symbol.svg"),
    outline: footerLogo("discord-outline.svg"),
    // Each box is its logo's own shape at 24px tall, so no empty edge
    // pushes the logo off the button's centre.
    width: 32.5,
  },
  {
    label: "Support us on Ko-fi",
    href: "https://ko-fi.com/lyssna",
    logo: footerLogo("kofi-cup.png"),
    outline: footerLogo("kofi-outline.svg"),
    width: 30.8,
  },
];

/** Downloads and Music read as Spotify names them; other folders by path. */
function localSourceName(path: string) {
  const last = path.split(/[\\/]/).filter(Boolean).pop();
  return last === "Downloads"
    ? "Downloads"
    : last === "Music"
      ? "Music Library"
      : path;
}
type Flag = {
  [K in keyof Settings]-?: Settings[K] extends boolean | undefined ? K : never;
}[keyof Settings];
type Amount = {
  [K in keyof Settings]-?: Settings[K] extends number | undefined ? K : never;
}[keyof Settings];

function EventClock({ offset }: { offset?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span>
      {new Date(now + (offset ?? 0) * 60_000).toLocaleString(undefined, {
        timeZone: offset === undefined ? undefined : "UTC",
      })}
    </span>
  );
}

const eventOffsets = Array.from({ length: 105 }, (_, index) => {
  const minutes = index * 15 - 720;
  const hours = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0");
  const remainder = String(Math.abs(minutes) % 60).padStart(2, "0");
  return { minutes, label: `UTC${minutes < 0 ? "-" : "+"}${hours}:${remainder}` };
});

/** Holds the lyrics page's Canvas on one frame until reset. */
function CanvasFrameRow({ on }: { on: boolean }) {
  const { video, held } = useCanvasFrame();
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!video) return;
    const update = () => refresh((count) => count + 1);
    const events = ["loadedmetadata", "durationchange", "timeupdate"];
    for (const event of events) video.addEventListener(event, update);
    return () => {
      for (const event of events) video.removeEventListener(event, update);
    };
  }, [video]);
  const length = video?.duration ?? 0;
  const max = Number.isFinite(length)
    ? Math.max(0, Math.ceil(length * 100) - 1) / 100
    : 0;
  const value = Math.min(max, held ?? video?.currentTime ?? 0);
  return (
    <SettingRow
      label="Canvas frame"
      help="Hold the Canvas on the frame you pick. Reset plays it again."
      keywords="canvas freeze frame hold pause still"
      unavailable={
        !on
          ? "Turn on Canvas in lyrics first"
          : max
            ? undefined
            : "Open lyrics with a Canvas playing"
      }
    >
      <SettingsRange
        label="Canvas frame"
        value={Math.round(value * 100) / 100}
        min={0}
        max={max || 1}
        step={0.01}
        unit=" s"
        onReset={held === undefined ? undefined : releaseCanvas}
        onChange={holdCanvas}
      />
    </SettingRow>
  );
}

/** Every Lyssna setting in one window: category tabs, search across all
 *  of them, rows grouped into cards and a footer with links and the build. */
export function SettingsWindow({
  state,
  initialTab = "General",
  onSettings,
  onLoadTtml,
  onDatabase,
  onOpen,
  onClose,
  onCall,
  onNotice,
  onManageAnimator,
  onSoloistSetup,
  onPlaylist,
}: {
  /** Opens a playlist's page; absent in windows that have none. */
  onPlaylist?: (id: string) => void;
  initialTab?: Tab;
  onSoloistSetup?: () => void;
  /** Opens Custom animator tuning beside full screen lyrics. */
  onManageAnimator: () => void;
  state: AppState;
  onSettings: (settings: Partial<Settings>) => void;
  onCall: <T = void>(
    command: string,
    args?: Record<string, unknown>,
  ) => Promise<T | undefined>;
  onNotice: (message: string, error?: boolean) => void;
  onLoadTtml: () => void;
  onDatabase: () => void;
  onOpen: (url: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  // Back on the tab it was left at, Settings scrolls to where it was.
  useLayoutEffect(() => {
    const place = readPlace();
    if (
      place.tab !== initialTab ||
      state.settings.settings_remember_place === false
    ) {
      writePlace(initialTab, 0);
      return;
    }
    // Rows fill in over the first frames (audio outputs, fonts); keep
    // restoring until the page is tall enough or a moment has passed.
    const node = scroll.current;
    const opened = performance.now();
    let frame = 0;
    const restore = () => {
      node?.scrollTo({ top: place.scroll });
      if (
        node &&
        node.scrollHeight - node.clientHeight < place.scroll &&
        performance.now() - opened < 600
      )
        frame = requestAnimationFrame(restore);
    };
    restore();
    return () => cancelAnimationFrame(frame);
    // Only when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [query, setQuery] = useState("");
  const [lyssna, setLyssna] = useState<Account | null>();
  const [lyssnaSignIn, setLyssnaSignIn] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState<string>();
  useEffect(() => {
    let active = true;
    void onCall<Account | null>("lyssna_account")
      .then((account) => active && setLyssna(account ?? null))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [onCall, tab]);
  // Discord status is for accounts that sign in to Lyssna with Discord.
  const discordLinked = !!lyssna?.discord;
  const avatar = lyssna?.avatar_url ?? undefined;
  const scroll = useRef<HTMLDivElement>(null);
  const searching = !!query.trim();
  // Closing records the place too: a scroll right before closing may not
  // have reported yet.
  const place = useRef({ tab, searching });
  place.current = { tab, searching };
  useLayoutEffect(() => {
    const node = scroll.current;
    return () => {
      if (node && !place.current.searching)
        writePlace(place.current.tab, node.scrollTop);
    };
  }, []);
  const settings = state.settings;
  const soloistPlays = settings.soloist ? SOLOIST_PLAYS : undefined;
  // Spotify Free plays up to High without crossfade; the choices stay saved
  // for a Premium account.
  const free = !!state.free_account;
  const needsPremium = free
    ? "Needs Spotify Premium. Your choice comes back on a Premium account."
    : undefined;
  const needsCrossfade =
    needsPremium ??
    (settings.crossfade ? undefined : "Turn on Crossfade songs first");
  const [audioOutputs, setAudioOutputs] = useState<string[] | null>(null);
  const [audioRefresh, setAudioRefresh] = useState(0);
  const [testingOutput, setTestingOutput] = useState(false);
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  // Nightly is built on this computer; the dialog shows its progress.
  const [nightlyOpen, setNightlyOpen] = useState(false);
  const [nightlyStarting, setNightlyStarting] = useState(false);
  const [nightlyStatus, setNightlyStatus] = useState<{
    commit: string | null;
    report: NightlyReport | null;
  }>();
  useEffect(() => {
    void onCall<{ commit: string | null; report: NightlyReport | null }>(
      "nightly_status",
    ).then((status) => status && setNightlyStatus(status));
  }, [onCall]);
  const nightly = state.settings.update_channel === "nightly";
  const nightlyReport = state.nightly ?? nightlyStatus?.report ?? null;
  const nightlyBuilding = nightlyStarting || !!nightlyReport?.running;
  // The channel turns Nightly once the build installs; show the choice
  // from the moment the build starts.
  const nightlyChosen = nightly || nightlyBuilding;
  useEffect(() => {
    if (state.nightly) setNightlyStarting(false);
  }, [state.nightly]);
  const buildNightly = () => {
    setNightlyStarting(true);
    setNightlyOpen(true);
    void onCall<boolean>("nightly_build").then((started) => {
      if (!started) setNightlyStarting(false);
    });
  };
  const chooseChannel = (next: "stable" | "nightly") => {
    if (next === "nightly") setNightlyOpen(true);
    else {
      if (nightlyBuilding) {
        setNightlyStarting(false);
        void onCall("nightly_cancel");
      }
      onSettings({ update_channel: "stable" });
    }
  };
  // Read from Windows each time Settings opens: Task Manager can change it.
  const [launch, setLaunch] = useState<"off" | "open" | "minimized" | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    void onCall<"off" | "open" | "minimized">("autostart").then((value) => {
      if (active && value) setLaunch(value);
    });
    return () => {
      active = false;
    };
  }, [onCall]);
  const [clearingCache, setClearingCache] = useState(false);
  const [downloadBytes, setDownloadBytes] = useState<number | null>(null);
  const [downloadFolder, setDownloadFolder] = useState("");
  const [movingDownloads, setMovingDownloads] = useState(false);
  useEffect(() => {
    let active = true;
    void onCall<{ bytes: number }>("offline_status").then((status) => {
      if (active && typeof status?.bytes === "number")
        setDownloadBytes(status.bytes);
    });
    void onCall<string>("offline_location").then((folder) => {
      if (active && typeof folder === "string") setDownloadFolder(folder);
    });
    return () => {
      active = false;
    };
  }, [onCall]);
  const [clearingNightly, setClearingNightly] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState(false);
  const cancelReset = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (resetOpen) cancelReset.current?.focus();
  }, [resetOpen]);
  const cloud = useCloudSettings();
  const reset = async (allData: boolean) => {
    setResetting(true);
    setResetError(false);
    try {
      if (allData) return await queueDataReset(settings);
      await resetSettings(settings);
      setResetOpen(false);
      onNotice(
        cloud.account
          ? "Settings reset to defaults. Settings sync is off."
          : "Settings reset to defaults.",
      );
    } catch {
      setResetError(true);
    } finally {
      setResetting(false);
    }
  };
  useEffect(() => {
    let active = true;
    void onCall<number>("audio_cache_size").then((bytes) => {
      if (active && typeof bytes === "number") setCacheBytes(bytes);
    });
    return () => {
      active = false;
    };
  }, [onCall]);
  useEffect(() => {
    if (!state.profile?.id) return;
    let active = true;
    void onCall<string[]>("audio_outputs").then((outputs) => {
      if (active && Array.isArray(outputs)) setAudioOutputs(outputs);
    });
    return () => {
      active = false;
    };
  }, [onCall, state.profile?.id, audioRefresh]);
  const plus = settings.spotify_plus ?? {};
  const setPlus = (change: Partial<SpotifyPlus>) =>
    onSettings({ spotify_plus: { ...plus, ...change } });
  const chosenFolders = new Set(plus.playlist_folders ?? []);
  const [buildMenu, setBuildMenu] = useState(false);
  const buildMenuOpen = useRef(false);
  buildMenuOpen.current = buildMenu;
  const footer = useRef<HTMLElement>(null);
  const buildTrigger = useRef<HTMLButtonElement>(null);
  const buildMenuEl = useRef<HTMLDivElement>(null);
  const [buildMenuPos, setBuildMenuPos] = useState<{
    right: number;
    bottom: number;
  } | null>(null);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (buildMenuOpen.current) setBuildMenu(false);
      else onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  useEffect(() => {
    if (!buildMenu) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !footer.current?.contains(target) &&
        !buildMenuEl.current?.contains(target)
      )
        setBuildMenu(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [buildMenu]);
  useLayoutEffect(() => {
    if (!buildMenu) {
      setBuildMenuPos(null);
      return;
    }
    const place = () => {
      const rect = buildTrigger.current?.getBoundingClientRect();
      if (!rect) return;
      setBuildMenuPos({
        right: Math.max(12, window.innerWidth - rect.right),
        bottom: Math.max(12, window.innerHeight - rect.top + 6),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [buildMenu]);
  const [readMenu, setReadMenu] = useState<{
    ids: string[];
    x: number;
    y: number;
  }>();
  const select = (next: Tab) => {
    setTab(next);
    setQuery("");
    scroll.current?.scrollTo({ top: 0 });
    writePlace(next, 0);
  };
  const pinnable = (
    key: keyof typeof PINNABLE_EFFECTS,
    help: string,
    keywords: string,
    unavailable?: string,
  ) => {
    const { label } = PINNABLE_EFFECTS[key];
    return (
      <SettingRow
        key={key}
        label={label}
        help={help}
        keywords={keywords}
        unavailable={unavailable}
      >
        <span className="setting-pin-group">
          <PinButton id={key} settings={settings} onSettings={onSettings} />
          <Toggle
            label={label}
            checked={!!settings[key]}
            onChange={(checked) => onSettings({ [key]: checked })}
          />
        </span>
      </SettingRow>
    );
  };
  const admin = lyssna?.role === "admin";
  const seasonal = seasonalSettings(settings);
  const { midnight: newYear, preview: newYearPreview } = useNewYear(true, seasonal.offset);
  const SeasonalIcon = newYear ? Firework : Snowflake;
  const canBurst = seasonal.fireworks && !seasonal.reduceMotion;
  const canCelebrate = seasonal.countdown || canBurst;
  const previews: [SeasonalPreview, string, boolean][] = [
    ["snow", "Snowfall", seasonal.snowfall],
    ["countdown", "Countdown", seasonal.countdown],
    ["midnight", "Local midnight", canCelebrate],
    ["hour", "Full hour", canCelebrate],
    ["half", "Half hour", canCelebrate],
    ["fireworks", "Fireworks", canBurst],
  ];
  /** A toggle whose shown value may come from another setting while unset. */
  const seasonalFlag = (
    key: Flag,
    checked: boolean,
    label: string,
    help: string,
    keywords: string,
  ) => (
    <SettingRow key={key} label={label} help={help} keywords={keywords}>
      <Toggle
        label={label}
        checked={checked}
        onChange={(value) => onSettings({ [key]: value })}
      />
    </SettingRow>
  );
  const flag = (
    key: Flag,
    label: string,
    help: string,
    keywords = "",
    unavailable?: string,
  ) => (
    <SettingRow
      key={key}
      label={label}
      help={help}
      keywords={keywords}
      unavailable={unavailable}
    >
      <Toggle
        label={label}
        checked={!!settings[key]}
        onChange={(checked) => onSettings({ [key]: checked })}
      />
    </SettingRow>
  );
  /** Rows that only do something with another option on are left out until
   *  then, except in a search or the hidden list, where they say why. */
  const dependents =
    searching || (tab === "Advanced" && !!settings.settings_allow_hiding);
  const shown = (blocked?: string | false) => !blocked || dependents;
  /** A slider row; `off` says what it waits for while it has no effect. */
  const range = (
    key: Amount,
    label: string,
    help: string,
    keywords: string,
    [min, max, step]: [number, number, number],
    fallback: number,
    unit = "",
    off?: string | false,
  ) => {
    if (!shown(off)) return null;
    const value = settings[key] ?? fallback;
    return (
      <SettingRow
        key={key}
        label={label}
        help={help}
        keywords={keywords}
        unavailable={off || undefined}
      >
        <SettingsRange
          label={label}
          value={value}
          min={min}
          max={max}
          step={step}
          unit={unit}
          fallback={fallback}
          onChange={(next) => onSettings({ [key]: next })}
        />
      </SettingRow>
    );
  };
  const lyricSize = settings.lyric_size || 36;
  const order = settings.lyrics_source_order?.length
    ? settings.lyrics_source_order
    : DEFAULT_SOURCES;
  const disabled = new Set(
    settings.lyrics_sources_disabled ?? DEFAULT_SOURCES_OFF,
  );
  const move = (id: string, step: -1 | 1) => {
    const next = [...order];
    const index = next.indexOf(id);
    const to = index + step;
    if (index < 0 || to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to], next[index]];
    onSettings({ lyrics_source_order: next });
  };
  const needsGravity =
    !settings.space_gravity && "Turn on Space Gravity first";
  const needsHighlighter =
    !settings.lyrics_highlighter && "Turn on Highlighter first";
  const needsLinks = needsHighlighter || needsGravity;
  const pool: React.ReactNode[] = [
    <SettingRow
      key="lyrics-cache"
      label="Lyrics cache"
      help="Fetch newly uploaded lyrics. Imported lyrics are kept."
      keywords="lyrics cache clear refresh upload stale saved current this song all"
    >
      <button
        className="pill outline"
        disabled={!state.playback.item}
        onClick={() =>
          void onCall("refresh_lyrics", { keepSaved: false }).then(() =>
            onNotice("Fetching fresh lyrics…"),
          )
        }
      >
        Clear this song
      </button>
      <button
        className="pill outline"
        onClick={() =>
          void onCall("clear_lyrics_cache").then(() =>
            onNotice("Cleared saved lyrics."),
          )
        }
      >
        Clear all
      </button>
    </SettingRow>,
    <SettingRow
      key="theme"
      label="Theme"
      help="Light or dark, or follow Windows. Lyrics and artwork headers stay dark."
      keywords="theme light dark mode colour color system appearance"
    >
      <select
        className="settings-select"
        aria-label="Theme"
        value={settings.theme ?? "dark"}
        onChange={(event) =>
          onSettings({
            theme: event.target.value as "dark" | "light" | "system",
          })
        }
      >
        <option value="dark">Dark</option>
        <option value="light">Light</option>
        <option value="system">Match Windows</option>
      </select>
    </SettingRow>,
    flag(
      "liquid_glass",
      "Liquid Glass",
      "Frosted, translucent panels that pick up colour from the artwork you're playing.",
      "theme glass blur translucent apple transparency",
    ),
    flag(
      "reduce_motion",
      "Reduce motion",
      "Turn off animated backgrounds and word animations.",
      "animation accessibility",
    ),
    flag(
      "animation_fps_cap_enabled",
      "Limit animation frame rate",
      "Cap how often lyrics, scrolling and the moving background redraw, to save power.",
      "fps frame rate limit cap animation power battery",
    ),
    range(
      "animation_fps_cap",
      "Animation frame rate",
      "The most frames per second animations draw while the limit is on.",
      "fps frame rate limit cap animation",
      [15, 240, 1],
      60,
      " fps",
      !settings.animation_fps_cap_enabled &&
        "Turn on Limit animation frame rate first",
    ),
    flag(
      "background_fps_cap",
      "Slower animations in the background",
      "Animations run at 30 fps while you're using another window, leaving more for what you're doing there.",
      "fps frame rate background unfocused battery power",
    ),
    <FontSettings
      key="fonts"
      settings={settings}
      onSettings={onSettings}
      onNotice={onNotice}
    />,
    <SettingRow
      key="size"
      label="Lyric text size"
      help="Make room for every word."
      keywords="lyrics size font scale"
    >
      <SettingsRange
        label="Lyric text size"
        value={lyricSize}
        min={18}
        max={60}
        fallback={36}
        onChange={(lyric_size) => onSettings({ lyric_size })}
      />
    </SettingRow>,
    <SettingRow
      key="background"
      label="Background"
      help="Choose what sits behind the lyrics."
      keywords="background ambience dynamic static colour color"
    >
      <select
        className="settings-select"
        aria-label="Lyrics background"
        value={settings.lyrics_background ?? "animated"}
        onChange={(event) =>
          onSettings({
            lyrics_background: event.target
              .value as Settings["lyrics_background"],
          })
        }
      >
        <option value="animated">Animated artwork</option>
        <option value="static">Still artwork</option>
        <option value="cover">Cover art</option>
        <option value="artist">Artist header</option>
        <option value="color">Cover colour</option>
        <option value="none">None</option>
      </select>
    </SettingRow>,
    range(
      "lyrics_background_brightness",
      "Dynamic background brightness",
      "Brighten or dim the animated and still artwork backgrounds.",
      "background brightness ambience dynamic animated artwork dim",
      [0, MAX_BACKGROUND_BRIGHTNESS, 1],
      100,
      "%",
    ),
    range(
      "lyrics_background_blur",
      "Background blur",
      "Blur the Cover art and Artist header backgrounds.",
      "background blur cover artist header image",
      [0, 48, 1],
      0,
      " px",
      !["cover", "artist"].includes(settings.lyrics_background ?? "") &&
        "Set Background to Cover art or Artist header first",
    ),
    <SettingRow
      key="pinned-footer"
      label="Pinned Lyrics Footer"
      help="Keep source and community credits visible. Full also pins writers."
      keywords="pinned footer written by writers credits source community"
    >
      <select
        className="settings-select"
        aria-label="Pinned Lyrics Footer"
        value={settings.lyrics_pinned_footer ?? "no_writers"}
        onChange={(event) =>
          onSettings({
            lyrics_pinned_footer: event.target
              .value as Settings["lyrics_pinned_footer"],
          })
        }
      >
        <option value="off">Off</option>
        <option value="no_writers">No Writers</option>
        <option value="full">Full</option>
      </select>
    </SettingRow>,
    <SettingRow
      key="year"
      label="Release year position"
      help="Show the year before or after the artists beside the lyrics, or leave it out."
      keywords="year date metadata release hide"
    >
      <select
        className="settings-select"
        aria-label="Release year position"
        value={settings.lyrics_year_position ?? "left"}
        onChange={(event) =>
          onSettings({
            lyrics_year_position: event.target
              .value as Settings["lyrics_year_position"],
          })
        }
      >
        <option value="off">Off</option>
        <option value="left">Left</option>
        <option value="right">Right</option>
      </select>
    </SettingRow>,
    <OffsetSetting
      key="offset"
      settings={settings}
      uri={state.playback.item?.uri}
      title={state.playback.item?.name}
      onSettings={onSettings}
    />,
    flag(
      "lyrics_seek_compensation",
      "Space Gravity seek fade-in compensation",
      "Clicking a floating word seeks 300 ms early, for speakers that fade in after a seek.",
      "seek fade in compensation click lyric early volume",
    ),
    <SettingRow
      key="experimental_word_sync"
      label="Experimental word sync"
      help="Estimate word or syllable timing for line-synced or plain lyrics. Timing may be off."
      keywords="word timing estimate split syllables"
    >
      <select
        className="settings-select"
        aria-label="Experimental word sync"
        value={
          !settings.experimental_word_sync
            ? "off"
            : settings.estimate_syllables
              ? "syllables"
              : "words"
        }
        onChange={(event) => {
          const mode = event.target.value;
          onSettings(
            mode === "off"
              ? { experimental_word_sync: false }
              : {
                  experimental_word_sync: true,
                  estimate_syllables: mode === "syllables",
                },
          );
        }}
      >
        <option value="off">Off</option>
        <option value="words">Words</option>
        <option value="syllables">Syllables</option>
      </select>
    </SettingRow>,
    settings.experimental_word_sync || dependents
      ? flag(
          "split_existing_words",
          "Auto split syllables on existing word syncs",
          "Split words into syllables. Lyssna and Unison syncs stay as made.",
          "experimental word sync syllables",
          settings.experimental_word_sync
            ? undefined
            : "Turn on Experimental word sync first",
        )
      : null,
    flag(
      "lyrics_keep_overlaps",
      "Keep overlapping lines",
      "In Minimal lyrics mode, a line sung over an earlier one stays dimmed instead of fading away.",
      "minimal overlapping lines background vocals keep",
    ),
    flag(
      "romanized",
      "Show romanized lyrics",
      "Show lyrics in the Latin alphabet. Automatic readings are approximate.",
      "romanization transliteration",
    ),
    flag(
      "romanization_below",
      "Romanization under each line",
      "Show the reading under the original lyrics. Off replaces them.",
      "romanization under below line reading row in place replace",
      settings.romanized
        ? undefined
        : "Turn on Show romanized lyrics first",
    ),
    flag(
      "romaji_as_written",
      "Romaji as written",
      "Spell long vowels as written, like kyou. Off uses kyō.",
      "romaji japanese long vowels macron particles wa wo hepburn",
      settings.romanized
        ? undefined
        : "Turn on Show romanized lyrics first",
    ),
    <SettingRow
      key="lyrics_translations"
      label="Translations"
      help="Show translations under each line or in its place."
      keywords="show translation translate language inline replace"
    >
      <span className="setting-pin-group">
        <PinButton
          id="lyrics_translations"
          settings={settings}
          onSettings={onSettings}
        />
        <select
          className="settings-select"
          aria-label="Translations"
          value={translationMode(settings)}
          onChange={(event) =>
            onSettings(translationPatch(event.target.value as TranslationMode))
          }
        >
          {translationModes.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </span>
    </SettingRow>,
    settings.lyrics_translations || dependents
      ? flag(
          "lyrics_translate",
          "Translate automatically",
          "Sends untranslated lines to Google Translate, never lyrics you import or make.",
          "google automatic translate translation language privacy",
          settings.lyrics_translations
            ? undefined
            : "Turn on Translations first",
        )
      : null,
    flag(
      "lyrics_early_scroll",
      "Early scroll",
      "Start moving to the next line a moment before it is sung.",
      "scroll ahead",
    ),
    range(
      "lyrics_early_scroll_ms",
      "Early scroll time",
      "How far ahead Early scroll moves to the next line.",
      "scroll ahead lead milliseconds",
      [0, 800, 1],
      200,
      " ms",
      !settings.lyrics_early_scroll && "Turn on Early scroll first",
    ),
    flag(
      "lyrics_smooth_scroll",
      "Smooth scrolling",
      "Glide between lines on a spring. Off uses plain smooth scrolling.",
      "smooth scroll spring glide",
    ),
    flag(
      "lyrics_compact_snap",
      "Snap when seeking",
      "Lyrics on the Now Playing card jump to the new line instead of gliding there.",
      "seek jump glide instant now playing card compact",
    ),
    flag(
      "lyrics_interactive_menu",
      "Interactive menu in lyrics",
      "Right-click lyrics to copy a line or word, or suggest a syllable split to Lyssna.",
      "context menu copy word line dictionary split suggest",
    ),
    flag(
      "lyrics_follow_button",
      "Show scroll to active button",
      "While you scroll through lyrics, show a button that returns to the current line.",
      "scroll return follow current line button arrow",
    ),
    <SettingRow
      key="lyrics_sections"
      label="Sections and singers"
      help="Show section headings and each singer's colour."
      keywords="sections singers artists chorus verse glow colours colors only headings"
    >
      <select
        className="settings-select"
        aria-label="Sections and singers"
        value={
          settings.lyrics_sections === false
            ? "off"
            : settings.lyrics_section_headings === false
              ? "colours"
              : "on"
        }
        onChange={(event) =>
          onSettings({
            lyrics_sections: event.target.value !== "off",
            lyrics_section_headings: event.target.value !== "colours",
          })
        }
      >
        <option value="off">Off</option>
        <option value="colours">Only colours</option>
        <option value="on">On</option>
      </select>
    </SettingRow>,
    flag(
      "lyrics_rainbow",
      "Rainbow lyrics",
      "Rainbow colours drift across lyrics, song details and credits. They hold still under Reduce motion.",
      "rainbow colors colour gradient text effect",
    ),
    flag(
      "lyrics_text_blur",
      "Lyric text blur",
      "Blur lyrics away from the current line, including in Space Gravity.",
      "sharp text focus",
    ),
    flag(
      "lyrics_simple",
      "Simple lyrics mode",
      "Words fill with a softer gradient and rise gently, without the bounce and glow, and resting lines are dimmer.",
      "simple minimal animation",
    ),
    flag(
      "lyrics_minimal",
      "Minimal lyrics mode",
      "In full screen, sung lines fade away and the lines still to come stay dim.",
      "minimal fullscreen full screen hide sung",
    ),
    pinnable(
      "lyrics_visualiser",
      "Show bars that move with the music behind the lyrics.",
      "visualiser visualizer bars spectrum equalizer audio",
      soloistPlays,
    ),
    flag(
      "lyrics_snowfall",
      "Enable seasonal effects",
      "Show snowfall on winter songs and a countdown and fireworks for New Year.",
      "snow snowflake winter christmas seasonal new year fireworks countdown",
    ),
    range(
      "lyrics_visualiser_opacity",
      "Visualiser opacity",
      "How strongly the visualiser bars show behind the lyrics.",
      "visualiser visualizer opacity transparency bars",
      [5, 100, 1],
      40,
      "%",
      soloistPlays ??
        (!settings.lyrics_visualiser && "Turn on Visualiser first"),
    ),
    flag(
      "lyrics_right_align",
      "Right align lyrics",
      "Line lyrics up on the right instead of the left.",
      "alignment",
    ),
    flag(
      "lyrics_flip_duet",
      "Flip duet sides",
      "Swap which side each duet voice sits on.",
      "duet opposite alignment",
    ),
    flag(
      "lyrics_wide_duet",
      "Wide duet line padding",
      "Separate duet voices into wider columns.",
      "duet padding",
    ),
    flag(
      "lyrics_credits_follow",
      "Credits follow the last singer",
      "Put the credits on the side of the song's last line, so a duet ending on the right keeps them there.",
      "credits duet side align right",
    ),
    flag(
      "lyrics_line_hover",
      "Line hover background",
      "Highlight a line when you point at it.",
      "hover highlight",
    ),
    flag(
      "lyrics_skeleton",
      "Lyrics loading skeleton",
      "Show placeholder lines while lyrics load, instead of a message.",
      "loading placeholder skeleton",
    ),
    flag(
      "lyrics_no_lyrics_notice",
      "No lyrics notice",
      "Say when a song has no lyrics. Off shows only the song; problems reaching a source still show.",
      "no lyrics notice message unavailable missing",
    ),
    pinnable(
      "space_gravity",
      "Words float in zero gravity, drift as they're sung and react when you move the window.",
      "gravity float",
    ),
    range(
      "gravity_word_density",
      "Word density",
      "How many words float around the current line.",
      "space gravity float words density fewer more",
      [50, 150, 1],
      100,
      "%",
      needsGravity ||
        (!!settings.gravity_current_line && "Turn off Current line only first"),
    ),
    range(
      "gravity_max_rotation",
      "Maximum rotation",
      "How far floating words may tilt. 180° lets them turn all the way round.",
      "space gravity float words rotation tilt angle spin",
      [0, 180, 1],
      180,
      "°",
      needsGravity,
    ),
    range(
      "gravity_rotation_speed",
      "Rotation speed",
      "How quickly floating words turn. Zero stops them turning.",
      "space gravity float words rotation spin speed",
      [0, 300, 1],
      100,
      "%",
      needsGravity ||
        (settings.gravity_max_rotation === 0 && "Raise Maximum rotation first"),
    ),
    shown(needsGravity) ? (
      flag(
        "gravity_bounce",
        "Bounce words apart",
        "Words knock each other away when they touch instead of floating across one another.",
        "space gravity float words bounce collide overlap",
        needsGravity || undefined,
      )
    ) : null,
    shown(needsGravity) ? (
      flag(
        "gravity_current_line",
        "Current line only",
        "Show only the words of the line being sung.",
        "space gravity float words active line focus",
        needsGravity || undefined,
      )
    ) : null,
    pinnable(
      "lyrics_highlighter",
      "A marker pen sweeps behind each line as it's sung, row by row, and over each floating word in Space Gravity.",
      "highlighter marker highlight pen lyrics player style",
    ),
    shown(needsHighlighter) ? (
      <MarkerColourRow
        key="highlighter-colour"
        value={settings.lyrics_highlighter_color ?? DEFAULT_MARKER}
        unavailable={needsHighlighter || undefined}
        onChange={(lyrics_highlighter_color) =>
          onSettings({ lyrics_highlighter_color })
        }
      />
    ) : null,
    ...(shown(needsLinks)
      ? [
          flag(
            "gravity_links",
            "Connecting lines",
            "In Space Gravity, a marker line joins each sung word to the next.",
            "highlighter space gravity line link connect brainstorm",
            needsLinks || undefined,
          ),
          range(
            "gravity_link_width",
            "Connecting line thickness",
            "How broad the lines are, as a share of the Highlighter's band.",
            "highlighter space gravity line link thickness width",
            [10, 100, 1],
            100,
            "%",
            needsLinks ||
              (settings.gravity_links === false &&
                "Turn on Connecting lines first"),
          ),
        ]
      : []),
    <AnimatorPresetRow
      key="animator"
      animator={settings.lyrics_animator}
      onChange={(lyrics_animator) => onSettings({ lyrics_animator })}
      onManage={onManageAnimator}
    >
      <PinButton id="animator" settings={settings} onSettings={onSettings} />
    </AnimatorPresetRow>,
    <SettingRow
      key="word-filter"
      label="Unique word filters"
      help="Change the capitals, or respell lyrics as gibberish."
      keywords="word filter lyric styling sentence case capitals lowercase uppercase case meme gibberish wenomechainsama"
    >
      <span className="setting-pin-group">
        <PinButton
          id="word-filter"
          settings={settings}
          onSettings={onSettings}
        />
        <select
          className="settings-select"
          aria-label="Unique word filters"
          value={settings.lyrics_word_filter ?? "off"}
          onChange={(event) =>
            onSettings({
              lyrics_word_filter: event.target
                .value as Settings["lyrics_word_filter"],
            })
          }
        >
          {WORD_FILTERS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </span>
    </SettingRow>,
    flag(
      "canvas_lyrics",
      "Canvas in lyrics",
      "Play the track's Canvas video behind the lyrics page.",
      "video background",
    ),
    <SettingRow
      key="ytm_music_videos"
      label="YouTube Music videos"
      help="Show a YouTube Music song's video in Now playing and on the lyrics page. Off, you see its cover."
      keywords="youtube music video background canvas lyrics cover disable hide toolbar pin"
    >
      <span className="setting-pin-group">
        <PinToggle
          label="Music videos"
          pinned={settings.ytm_video_button !== false}
          onChange={(on) => onSettings({ ytm_video_button: on })}
        />
        <Toggle
          label="YouTube Music videos"
          checked={settings.ytm_music_videos !== false}
          onChange={(on) => onSettings({ ytm_music_videos: on })}
        />
      </span>
    </SettingRow>,
    <SettingRow
      key="animated_covers"
      label="Animated covers"
      help="Canvas also plays them behind the lyrics. Apple sees which albums you play."
      keywords="motion artwork animated album cover video apple music canvas"
    >
      <select
        className="settings-select"
        aria-label="Animated covers"
        value={
          settings.animated_covers === false
            ? "off"
            : settings.animated_covers_in_cover
              ? "cover"
              : "canvas"
        }
        onChange={(event) =>
          onSettings({
            animated_covers: event.target.value !== "off",
            animated_covers_in_cover: event.target.value === "cover",
          })
        }
      >
        <option value="off">Off</option>
        <option value="canvas">Canvas</option>
        <option value="cover">Cover</option>
      </select>
    </SettingRow>,
    settings.canvas_lyrics || dependents ? (
      <CanvasFrameRow key="canvas-frame" on={!!settings.canvas_lyrics} />
    ) : null,
    flag(
      "npv_ambience",
      "Dynamic background in Now playing",
      "Draw the moving artwork, or the Canvas, behind the Now playing panel.",
      "now playing sidebar ambience background dynamic",
    ),
    flag(
      "glass_seek",
      "Glass seek bar",
      "Give the full screen seek bar a frosted glass track and a glowing fill.",
      "seek bar slider progress glass styling fullscreen full screen",
    ),
    flag(
      "cover_animation",
      "Cover art animation",
      "Crossfade the artwork beside the lyrics when the song changes.",
      "cover artwork album fade transition",
    ),
    flag(
      "cinema_lyrics",
      "Enable Cinema Lyrics Window",
      "Add a playback bar button that opens full screen lyrics in their own window.",
      "cinema window external popup big",
    ),
    flag(
      "lyrics_popout_button",
      "Lyrics popout button",
      "Show the button that opens lyrics in a small window on top.",
      "popout pop-out popup window mini playbar button hide",
    ),
    flag(
      "lyrics_compact",
      "Compact lyrics",
      "Use the narrow lyrics layout at any window size.",
      "narrow layout",
    ),
    flag(
      "lyrics_hide_artwork",
      "Hide artwork",
      "Show only the lyrics, without the album cover.",
      "cover",
    ),
    flag(
      "lyrics_artwork_right",
      "Artwork on the right",
      "Put the album cover on the right of the lyrics.",
      "cover side swap",
    ),
    flag(
      "lyrics_up_next",
      "Show Up next",
      "Show the next song beside the lyric credits during the last 30 seconds. Click it to skip to that song.",
      "queue next song upcoming",
    ),
    <SettingRow
      key="toolbar-position"
      label="View controls position"
      help="Where the lyrics toolbar sits outside full screen."
      keywords="toolbar view controls top bottom position"
    >
      <select
        className="settings-select"
        aria-label="View controls position"
        value={settings.lyrics_toolbar_bottom ? "bottom" : "top"}
        onChange={(event) =>
          onSettings({
            lyrics_toolbar_bottom: event.target.value === "bottom",
          })
        }
      >
        <option value="top">Top</option>
        <option value="bottom">Bottom</option>
      </select>
    </SettingRow>,
    flag(
      "lyrics_display_uncurated",
      "Display uncurated lyrics",
      "Show Lyssna syncs that are still waiting for review, where a song has one. A note under the lyrics says so.",
      "lyssna community pending approval review uncurated",
    ),
    <SettingRow
      key="apple-sync"
      label="Apple Music word sync"
      help="When Lyssna and Apple Music both have a sync, offer the other one under the lyrics."
      keywords="prefer apple music community lyssna word sync switch source"
      unavailable={
        disabled.has("apple") || disabled.has("lyssna")
          ? "Turn on Lyssna and Apple Music first"
          : undefined
      }
    >
      <select
        className="settings-select"
        aria-label="Apple Music word sync"
        value={settings.lyrics_apple_sync_preference ?? "off"}
        onChange={(event) =>
          onSettings({
            lyrics_apple_sync_preference: event.target
              .value as Settings["lyrics_apple_sync_preference"],
          })
        }
      >
        <option value="off">Off</option>
        <option value="community">Community first</option>
        <option value="apple">Apple Music first</option>
      </select>
    </SettingRow>,
    <SettingRow
      key="always-show"
      label="Always show in full screen"
      help="Keep the playback controls, the time, or both on screen instead of hiding them when the mouse rests."
      keywords="fullscreen full screen controls time seek hide idle"
    >
      <select
        className="settings-select"
        aria-label="Always show in full screen"
        value={settings.fullscreen_always_show ?? "none"}
        onChange={(event) =>
          onSettings({
            fullscreen_always_show: event.target
              .value as Settings["fullscreen_always_show"],
          })
        }
      >
        <option value="none">None</option>
        <option value="controls">Controls</option>
        <option value="time">Time</option>
        <option value="both">Both</option>
      </select>
    </SettingRow>,
    <SettingRow
      key="fullscreen-volume"
      label="Full screen volume slider"
      help="Add a volume slider to the full screen controls."
      keywords="fullscreen full screen volume slider sound"
    >
      <select
        className="settings-select"
        aria-label="Full screen volume slider"
        value={settings.fullscreen_volume ?? "off"}
        onChange={(event) =>
          onSettings({
            fullscreen_volume: event.target
              .value as Settings["fullscreen_volume"],
          })
        }
      >
        <option value="off">Off</option>
        <option value="left">Left</option>
        <option value="right">Right</option>
        <option value="below">Below</option>
      </select>
    </SettingRow>,
    <SettingRow
      key="escape"
      label="Escape key function"
      help="Where Escape takes you from full screen lyrics."
      keywords="escape key esc exit fullscreen full screen cinema lyrics close"
    >
      <select
        className="settings-select"
        aria-label="Escape key function"
        value={
          settings.lyrics_escape_exits
            ? "fully"
            : settings.lyrics_escape_to_cinema && !__LYSSNA_WEB__
              ? "cinema"
              : "fullscreen"
        }
        onChange={(event) =>
          onSettings({
            lyrics_escape_exits: event.target.value === "fully",
            lyrics_escape_to_cinema: event.target.value === "cinema",
          })
        }
      >
        <option value="fullscreen">Exit full screen</option>
        {!__LYSSNA_WEB__ && <option value="cinema">Exit to Cinema</option>}
        <option value="fully">Exit fully</option>
      </select>
    </SettingRow>,
    flag(
      "fullscreen_animate_close",
      "Animate closing full screen",
      "Slide the lyrics away before full screen closes.",
      "fullscreen full screen close exit animation slide",
    ),
    flag(
      "fullscreen_video_background",
      "Music video as background",
      "In full screen, a music video fills the screen behind the lyrics instead of sitting beside them.",
      "fullscreen full screen music video background behind lyrics",
    ),
    flag(
      "fullscreen_remember_state",
      "Remember full screen",
      "Reopen Lyssna in full screen or Cinema mode if you left it there.",
      "fullscreen full screen restore reopen restart cinema remember",
    ),
    flag(
      "fullscreen_f_shortcut",
      "Press F for full screen",
      "Shift+F opens Cinema mode.",
      "fullscreen full screen keyboard shortcut key cinema",
    ),
    flag(
      "lyrics_hide_npv",
      "Hide lyrics in Now playing",
      "Never show the lyrics card in the Now playing panel.",
      "now playing card sidebar",
    ),
    flag(
      "lyrics_hide_npv_empty",
      "Hide the Now playing card without lyrics",
      "Remove the lyrics card when the current song has no lyrics.",
      "now playing card empty",
    ),
    <SettingRow
      key="sources"
      stacked
      label="Lyric sources"
      help="The best timing wins; your order settles ties."
      keywords="sources priority order lrclib lrc.red ai syncs unison better lyrics"
    >
      <ol className="lyric-sources">
        {order.map((id, index) => {
          const source = SOURCES[id];
          if (!source) return null;
          const on = !disabled.has(id);
          return (
            <li key={id} className={on ? "" : "off"}>
              <span className="lyric-source-rank" aria-hidden="true">
                {index + 1}
              </span>
              <span className="lyric-source-name">
                <strong>{source.name}</strong>
                <small>{source.help}</small>
              </span>
              {id === "unison" && (
                <label className="lyric-source-option">
                  <span>Spotify songs</span>
                  <Toggle
                    label="Unison for Spotify songs"
                    checked={settings.unison_spotify === true}
                    onChange={(unison_spotify) =>
                      onSettings({ unison_spotify })
                    }
                  />
                </label>
              )}
              {id === "lrcred" && (
                <label className="lyric-source-option">
                  <span>Allow AI Syncs</span>
                  <Toggle
                    label="Allow AI Syncs"
                    checked={settings.lrcred_allow_ai_syncs === true}
                    onChange={(lrcred_allow_ai_syncs) =>
                      onSettings({ lrcred_allow_ai_syncs })
                    }
                  />
                </label>
              )}
              <button
                className="icon-button"
                title={`Move ${source.name} up`}
                disabled={index === 0}
                onClick={() => move(id, -1)}
              >
                <ArrowUp size={16} />
              </button>
              <button
                className="icon-button"
                title={`Move ${source.name} down`}
                disabled={index === order.length - 1}
                onClick={() => move(id, 1)}
              >
                <ArrowDown size={16} />
              </button>
              <Toggle
                label={source.name}
                checked={on}
                onChange={(checked) => {
                  const next = new Set(disabled);
                  if (checked) next.delete(id);
                  else next.add(id);
                  onSettings({ lyrics_sources_disabled: [...next] });
                }}
              />
            </li>
          );
        })}
      </ol>
      <footer className="lyric-sources-footer">
        <span className="lyric-source-name">
          <strong>Source priority</strong>
          <small>
            Word-synced lyrics come first, then line-synced, then plain.
            Sources with the same timing follow your order.
          </small>
        </span>
        <button
          className="pill outline"
          onClick={() =>
            onSettings({
              lyrics_source_order: DEFAULT_SOURCES,
              lyrics_sources_disabled: DEFAULT_SOURCES_OFF,
              lrcred_allow_ai_syncs: false,
              unison_spotify: false,
            })
          }
        >
          Reset sources
        </button>
      </footer>
    </SettingRow>,
    <SettingRow
      key="ttml"
      label="Load TTML"
      help="Use your own lyrics file for the playing song."
      keywords="import file"
    >
      <button className="pill outline" onClick={onLoadTtml}>
        Load
      </button>
    </SettingRow>,
    flag(
      "lyrics_cache_button",
      "Lyrics cache button",
      "Show the refresh button in the lyrics toolbar.",
      "cache refresh button toolbar clear reload",
    ),
    <SettingRow
      key="cache-action"
      label="Lyrics cache button action"
      help="What the toolbar's refresh button clears before fetching the song's lyrics again."
      keywords="cache refresh button toolbar clear reload saved"
    >
      <select
        className="settings-select"
        aria-label="Lyrics cache button action"
        value={settings.lyrics_cache_action ?? "song"}
        onChange={(event) =>
          onSettings({
            lyrics_cache_action: event.target
              .value as Settings["lyrics_cache_action"],
          })
        }
      >
        <option value="song">Clear current song</option>
        <option value="reload">Reload current song</option>
        <option value="all">Clear all saved lyrics</option>
      </select>
    </SettingRow>,
    <SettingRow
      key="database"
      label="Browse TTML Database"
      help="Lyrics you loaded, with play, download and delete."
      keywords="saved lyrics database"
    >
      <button className="pill outline" onClick={onDatabase}>
        Browse
      </button>
    </SettingRow>,
    flag(
      "ttml_creator",
      "TTML Creator",
      "Add a button beside Lyrics in the playback bar that turns the lyrics page into a word-by-word TTML maker for the playing song. No download needed, and it can slow the song down while you time it.",
      "ttml creator maker editor sync timing word by word karaoke amll make lyrics",
    ),
    flag(
      "ttml_legacy_word_animations",
      "Legacy word animations",
      "Flash the word highlight at the start and fade it at the end. Reduce motion overrides this setting.",
      "ttml editor playback highlight animation flash fade",
    ),
    flag(
      "ttml_discord_presence",
      "Show syncing on Discord",
      "While the TTML Creator is open, your Discord status shows the song you're syncing and how far along you are. Uses the Discord app on this computer.",
      "discord rich presence rpc status activity ttml creator syncing",
      discordLinked
        ? undefined
        : "Sign in to Lyssna with Discord to use this.",
    ),
    <SettingRow
      key="credits-view"
      label="Credits"
      help="The people behind Lyssna, the projects it builds on and their licences."
      keywords="about credits licence license people contributors"
    >
      <button className="pill outline" onClick={() => select("About")}>
        View
      </button>
    </SettingRow>,
    <SettingRow
      key="update-channel"
      label="Version"
      help={
        nightlyChosen
          ? "Nightly: the newest changes, built by Lyssna on this computer from the latest code."
          : IS_LINUX
            ? "Stable: install Linux builds manually."
            : "Stable: tested releases that update automatically."
      }
      keywords="build version channel stable nightly beta updates source"
    >
      <select
        className="settings-select"
        aria-label="Version"
        value={nightlyChosen ? "nightly" : "stable"}
        onChange={(event) =>
          chooseChannel(event.target.value as "stable" | "nightly")
        }
      >
        <option value="stable">Stable</option>
        <option value="nightly">Nightly</option>
      </select>
    </SettingRow>,
    nightly || nightlyBuilding ? (
      <SettingRow
        key="nightly-build"
        label={
          nightlyBuilding
            ? `Building Nightly · ${nightlyReport ? Math.round(nightlyProgress(nightlyReport) * 100) : 0}%`
            : "Nightly build"
        }
        help={
          nightlyBuilding
            ? "Lyssna restarts into it when it's done."
            : "Build the newest code now."
        }
        keywords="nightly build latest source update"
      >
        <button
          className="pill outline"
          onClick={() =>
            nightlyBuilding ? setNightlyOpen(true) : buildNightly()
          }
        >
          {nightlyBuilding ? "Show progress" : "Build latest"}
        </button>
      </SettingRow>
    ) : null,
    nightly ? (
      <SettingRow
        key="nightly-cache"
        label="Nightly build cache"
        help="Files kept so the next build is quicker. Clear them if a build keeps failing; the next build starts from scratch and takes longer. Rust and the other build tools are kept."
        keywords="nightly build cache clear target source disk space failing"
      >
        <button
          className="pill outline"
          disabled={clearingNightly || nightlyBuilding}
          onClick={() => {
            setClearingNightly(true);
            void onCall<number>("nightly_clear_cache")
              .then((freed) => {
                if (freed !== undefined)
                  onNotice(
                    `Cleared ${Math.round(freed / 1_048_576).toLocaleString()} MB of Nightly build files.`,
                  );
              })
              .finally(() => setClearingNightly(false));
          }}
        >
          Clear cache
        </button>
      </SettingRow>
    ) : null,
    <SettingRow
      key="settings-transfer"
      label="Import and export settings"
      help="Move preferences, animator presets, per-song offsets and saved lyrics between Lyssna and Lyssna Lyrics. Files can hold saved provider tokens, so keep them private."
      keywords="backup restore migrate transfer import export spotify plugin ttml"
    >
      <SettingsTransferControls settings={settings} />
    </SettingRow>,
    flag(
      "settings_remember_place",
      "Remember settings location",
      "Reopen Settings on the tab and at the place it was closed.",
      "settings menu tab location remember reopen",
    ),
    flag(
      "show_connection_status",
      "Show connection status",
      "Put a pill in the top bar with Lyssna's ping and a check of each service it connects to, for sharing when something isn't working.",
      "connection status ping server api network diagnostics troubleshoot",
    ),
    flag(
      "diagnostic_logging",
      "Diagnostic logging",
      "Keep a small log of recent activity on this computer.",
      "diagnostic log troubleshoot support events",
    ),
    <SettingRow
      key="diagnostic-export"
      label="Export diagnostic log"
      help="Save the log for a bug report, with songs, names and links taken out."
      keywords="diagnostic log export share support bug report"
    >
      <button
        type="button"
        className="pill outline"
        onClick={() =>
          void onCall<string>("export_diagnostics").then((text) => {
            if (text)
              downloadText(text, `lyssna-diagnostics-${fileTime()}.txt`);
          })
        }
      >
        Export
      </button>
    </SettingRow>,
    flag(
      "settings_allow_hiding",
      "Allow hiding settings",
      "Hide settings you never change. Hidden ones are listed below, where they can be shown again.",
      "hide hidden settings manage",
    ),
    settings.settings_allow_hiding || searching ? (
      <SettingRow
        key="hide-buttons"
        label="Show hide buttons"
        help="Put a hide button beside each setting's name."
        keywords="hide hidden settings buttons eye"
        unavailable={
          settings.settings_allow_hiding
            ? undefined
            : "Turn on Allow hiding settings first"
        }
      >
        <Toggle
          label="Show hide buttons"
          checked={settings.settings_hide_buttons !== false}
          onChange={(checked) =>
            onSettings({ settings_hide_buttons: checked })
          }
        />
      </SettingRow>
    ) : null,
    flag(
      "developer_mode",
      "Developer mode",
      "Allow the developer tools, opened with F12 or the button below, for inspecting the interface.",
      "developer mode devtools debug inspect console",
    ),
    settings.developer_mode || searching ? (
      <SettingRow
        key="devtools"
        label="Developer tools"
        help="Inspect Lyssna's interface. Anything you run there acts as you."
        keywords="developer devtools debug inspect console"
        unavailable={
          settings.developer_mode ? undefined : "Turn on Developer mode first"
        }
      >
        <button
          className="pill outline"
          onClick={() => void onCall("open_devtools")}
        >
          Open
        </button>
      </SettingRow>
    ) : null,
  ];
  const rows = new Map(
    pool.flatMap((row): [string, React.ReactNode][] =>
      isValidElement(row) && row.key !== null ? [[String(row.key), row]] : [],
    ),
  );
  const rowsFor = (...keys: string[]) => keys.map((key) => rows.get(key));
  const sections: [Tab, string, React.ReactNode[], boolean?][] = [
    [
      "General",
      "Account",
      [
        state.login_issue && !searching ? (
          <div key="login" className="settings-alert" role="alert">
            <p>{state.login_issue.message}</p>
            <button
              className="pill"
              disabled={state.login_pending}
              onClick={() => void onCall("sign_in", { clientId: "" })}
            >
              Sign in again
            </button>
          </div>
        ) : null,
        <SettingRow
          key="account"
          label={state.profile?.display_name || state.profile?.id || "Spotify"}
          help={
            state.connected_providers?.some(
              (p) => p.id === "spotify" && p.state === "connected",
            ) ?? true
              ? "Spotify connected"
              : "Spotify disconnected"
          }
          keywords="account sign out log out profile spotify"
        >
          {state.connected_providers?.some(
            (p) => p.id === "spotify" && p.state === "connected",
          ) ?? true ? (
            <button
              className="pill outline"
              onClick={() => void onCall("disconnect_provider", { provider: "spotify" })}
            >
              <LogOut size={14} />
              Sign out
            </button>
          ) : (
            <button
              className="pill"
              onClick={() => void onCall("connect_provider", { provider: "spotify" })}
            >
              Connect Spotify
            </button>
          )}
        </SettingRow>,
        (() => {
          const ytm = state.connected_providers?.find(
            (p) => p.id === "youtube_music",
          );
          const connected = ytm?.state === "connected";
          const connecting = ytm?.state === "connecting";
          return (
            <SettingRow
              key="youtube-music"
              label={
                connected
                  ? ytm?.profile?.display_name || "YouTube Music"
                  : "YouTube Music"
              }
              help={
                connected
                  ? "YouTube Music connected"
                  : connecting
                    ? "Waiting for Google sign-in..."
                    : ytm?.error || "Connect YouTube Music to search and play songs seamlessly alongside Spotify."
              }
              keywords="youtube music ytm google provider account connect"
            >
              {connected || connecting ? (
                <button
                  className="pill outline"
                  onClick={() =>
                    void onCall("disconnect_provider", {
                      provider: "youtube_music",
                    })
                  }
                >
                  {connected && <LogOut size={14} />}
                  {connected ? "Disconnect" : "Cancel"}
                </button>
              ) : (
                <button
                  className="pill"
                  onClick={() =>
                    void onCall("connect_provider", {
                      provider: "youtube_music",
                    })
                  }
                >
                  Connect YouTube Music
                </button>
              )}
            </SettingRow>
          );
        })(),
        (state.connected_providers?.filter((p) => p.state === "connected")
          .length ?? 0) >= 2 ? (
          <SettingRow
            key="default-provider"
            label="Default music service"
            help="Preferred service when a song is available on both Spotify and YouTube Music."
            keywords="default preferred provider spotify youtube music aggregate"
          >
            <select
              className="settings-select"
              aria-label="Default music service"
              value={state.preferred_provider || "spotify"}
              onChange={(event) =>
                void onCall("set_preferred_provider", {
                  provider: event.target.value,
                })
              }
            >
              <option value="spotify">Spotify</option>
              <option value="youtube_music">YouTube Music</option>
            </select>
          </SettingRow>
        ) : null,
        <SettingRow
          key="ytm-podcasts"
          label="YouTube Music podcasts"
          help="Show podcasts from YouTube Music in search, on Home and in Your Library."
          keywords="youtube music podcast podcasts episode episodes show shows"
        >
          <Toggle
            label="YouTube Music podcasts"
            checked={settings.ytm_podcasts === true}
            onChange={(value) => onSettings({ ytm_podcasts: value })}
          />
        </SettingRow>,
        <SettingRow
          key="ytm-discord-presence"
          label="YouTube Music Discord status"
          help="Show what you're listening to on YouTube Music in Discord. Uses the Discord app on this computer."
          keywords="discord rich presence rpc youtube music status"
        >
          <Toggle
            label="YouTube Music Discord status"
            checked={settings.ytm_discord_presence !== false}
            onChange={(value) => onSettings({ ytm_discord_presence: value })}
          />
        </SettingRow>,
        <LyssnaAccount
          key="lyssna"
          onCall={onCall}
          onNotice={onNotice}
          onAccount={setLyssna}
          signInRequested={lyssnaSignIn}
          onSignInRequestHandled={() => setLyssnaSignIn(false)}
        />,
        lyssna && cloud.running ? (
          <CloudSettingsRow key="cloud-settings" account={lyssna.id} />
        ) : null,
        lyssna && onPlaylist ? (
          <LyssnaPlaylistSettings
            key="lyssna-playlists"
            account={lyssna}
            onPlaylist={onPlaylist}
          />
        ) : null,
        lyssna?.role === "admin" ? (
          <WinterGimmickSetting
            key={`winter:${state.playback.item?.uri ?? ""}`}
            track={state.playback.item ?? undefined}
            songId={state.playback.item ? state.lyrics?.song_id : undefined}
            onNotice={onNotice}
          />
        ) : null,
        !state.can_follow ? (
          <SettingRow
            key="follow"
            label="Artist following"
            help="Allow Lyssna to follow your favourite artists."
            keywords="permissions scopes"
          >
            <button
              className="pill outline"
              onClick={() => void onCall("sign_in", { clientId: "" })}
            >
              Update permissions
              <ExternalLink size={13} />
            </button>
          </SettingRow>
        ) : null,
      ],
    ],
    [
      "General",
      "Startup and window behaviour",
      [
        <SettingRow
          key="autostart"
          label="Open Lyssna automatically after you log into the computer"
          keywords="startup autostart login sign in boot launch minimized"
        >
          <select
            className="settings-select"
            aria-label="Open Lyssna automatically"
            value={launch ?? "off"}
            disabled={launch === null}
            onChange={(event) => {
              const next = event.target.value as "off" | "open" | "minimized";
              setLaunch(next);
              void onCall("set_autostart", { launch: next });
            }}
          >
            <option value="off">No</option>
            <option value="open">Yes</option>
            <option value="minimized">Minimized</option>
          </select>
        </SettingRow>,
        // macOS always keeps Lyssna in the Dock when its window closes.
        IS_MAC
          ? null
          : flag(
              "keep_playing_on_close",
              "Close button should minimize the Lyssna window",
              "",
              "close minimize minimise tray background notification area system tray quit keep playing",
            ),
      ],
    ],
    [
      "General",
      "Updates",
      [
        <SettingRow
          key="version"
          label={`Version ${__APP_VERSION__}${nightlyStatus?.commit ? ` · Nightly ${nightlyStatus.commit.slice(0, 7)}` : ""}`}
          help={
            state.update_version
              ? `${state.update_status} · v${state.update_version}`
              : state.update_status
          }
          keywords="updates version check install"
        >
          <button
            className="pill outline"
            disabled={
              ((IS_MAC || IS_LINUX) && !nightly) ||
              state.update_status.startsWith("Downloading update") ||
              state.update_status.startsWith("Building update")
            }
            onClick={() =>
              void onCall("app_update", {
                action:
                  state.update_status === "Ready to install"
                    ? "install"
                    : state.update_status === "Update available"
                      ? "download"
                      : "check",
              })
            }
          >
            {state.update_status === "Ready to install"
              ? "Install update and restart"
              : state.update_status === "Update available"
                ? "Download update"
                : "Check for updates"}
          </button>
        </SettingRow>,
        (!IS_MAC && !IS_LINUX) || nightly ? (
          <SettingRow
            key="auto-update"
            label={
              nightly
                ? "Build Nightly updates automatically"
                : "Download updates automatically"
            }
            help={
              nightly
                ? "New code is built in the background; you choose when to restart."
                : "New versions are verified before they install."
            }
            keywords="updates auto nightly build"
          >
            <Toggle
              label={
                nightly
                  ? "Build Nightly updates automatically"
                  : "Download updates automatically"
              }
              checked={
                nightly
                  ? settings.auto_build_nightly
                  : settings.auto_download_updates
              }
              onChange={(on) =>
                onSettings(
                  nightly
                    ? { auto_build_nightly: on }
                    : { auto_download_updates: on },
                )
              }
            />
          </SettingRow>
        ) : null,
      ],
    ],
    [
      "Playback",
      "Player",
      [
        <SoloistRows
          key="soloist"
          settings={settings}
          status={state.soloist}
          keysRefused={!!state.keys_refused}
          onSettings={onSettings}
          onCall={onCall}
          onOpen={onOpen}
          onNotice={onNotice}
          onSetup={onSoloistSetup}
        />,
        <SettingRow
          key="native"
          label="Native audio"
          help={
            <span className={state.native_ready ? "native-ready" : ""}>
              {state.native_status}
            </span>
          }
          keywords="native audio reconnect playback engine"
          unavailable={soloistPlays}
        >
          <button
            className="pill outline"
            onClick={() => void onCall("retry_audio")}
          >
            Reconnect native audio
          </button>
        </SettingRow>,
      ],
    ],
    [
      "Playback",
      "Quality and crossfade",
      [
        <SettingRow
          key="audio-quality"
          label="Streaming quality"
          help={
            free
              ? "Spotify Free plays up to High (160 kbps). Your choice comes back on a Premium account."
              : soloistPlays
                ? "Higher sounds better and uses more data. Lossless needs Spotify Premium. Spotify Soloist picks this up the next time playback is paused."
                : settings.audio_quality === "lossless"
                  ? "Lossless plays through Spotify Soloist. Lyssna's own player uses Very high until Soloist is on."
                  : "Higher sounds better and uses more data. Changes from the next song."
          }
          keywords="audio quality bitrate kbps streaming sound very high lossless flac data"
        >
          <QualitySelect
            label="Streaming quality"
            value={settings.audio_quality ?? "very_high"}
            lossless={!!soloistPlays && !free}
            onChange={(audio_quality) => onSettings({ audio_quality })}
          />
        </SettingRow>,
        // Spotify Soloist always plays without crossfade, so the rows only
        // show for Lyssna's own player.
        ...(soloistPlays
          ? []
          : [
              flag(
                "crossfade",
                "Crossfade songs",
                "Fade each song into the next when one runs into the other, as Spotify does.",
                "crossfade fade transition gapless overlap blend",
                needsPremium,
              ),
              (settings.crossfade && !free) || dependents ? (
                <SettingRow
                  key="crossfade-seconds"
                  label="Crossfade length"
                  help="How long the end of one song overlaps the start of the next."
                  keywords="crossfade seconds length duration"
                  unavailable={needsCrossfade}
                >
                  <SettingsRange
                    label="Crossfade seconds"
                    value={settings.crossfade_seconds || 5}
                    min={1}
                    max={12}
                    unit=" s"
                    fallback={5}
                    onChange={(crossfade_seconds) =>
                      onSettings({ crossfade_seconds })
                    }
                  />
                </SettingRow>
              ) : null,
              (settings.crossfade && !free) || dependents
                ? flag(
                    "crossfade_picked",
                    "Crossfade when you pick or skip",
                    "Also fade when you play a song yourself or skip forward or back. Off starts the new song straight away.",
                    "crossfade manual pick skip click play song",
                    needsCrossfade,
                  )
                : null,
            ]),
      ],
    ],
    [
      "Playback",
      "Output",
      [
        <SettingRow
          key="output"
          label="Audio output"
          help="Speakers or headphones for this computer."
          keywords="device speaker headphones sound"
          unavailable={soloistPlays}
        >
          <select
            className="settings-select"
            aria-label="Audio output"
            value={settings.audio_output || ""}
            onChange={(event) =>
              onSettings({ audio_output: event.target.value || null })
            }
          >
            <option value="">System default</option>
            {settings.audio_output &&
              !audioOutputs?.includes(settings.audio_output) && (
                <option value={settings.audio_output}>
                  {settings.audio_output}
                  {audioOutputs ? " (unavailable)" : ""}
                </option>
              )}
            {audioOutputs?.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </SettingRow>,
        <SettingRow
          key="refresh"
          label="New headphones or speakers"
          help="Find outputs you connected while Lyssna was open."
          keywords="audio output device refresh"
          unavailable={soloistPlays}
        >
          <button
            className="pill outline"
            onClick={() => setAudioRefresh((value) => value + 1)}
          >
            Refresh outputs
          </button>
        </SettingRow>,
        <SettingRow
          key="test"
          label="Check output"
          help="Play two quiet tones on the selected output."
          keywords="audio output test sound"
          unavailable={soloistPlays}
        >
          <button
            className="pill outline"
            disabled={testingOutput}
            onClick={async () => {
              setTestingOutput(true);
              try {
                if (await onCall<boolean>("test_audio_output"))
                  onNotice("Test sound sent to the selected output");
              } finally {
                setTestingOutput(false);
              }
            }}
          >
            {testingOutput ? "Playing test sound…" : "Test output"}
          </button>
        </SettingRow>,
      ],
    ],
    [
      "Playback",
      "Downloads and storage",
      [
        <SettingRow
          key="download-quality"
          label="Download quality"
          help="Higher sounds better and takes more space. Songs already downloaded keep theirs."
          keywords="download quality bitrate kbps offline storage very high"
        >
          <QualitySelect
            label="Download quality"
            value={settings.download_quality ?? "very_high"}
            onChange={(download_quality) => onSettings({ download_quality })}
          />
        </SettingRow>,
        <SettingRow
          key="downloads"
          label={`Downloads: ${downloadBytes === null ? "…" : `${Math.round(downloadBytes / 1_048_576).toLocaleString()} MB`}`}
          help="Songs you downloaded to play without a connection."
          keywords="downloads offline storage remove delete disk"
        >
          <button
            className="pill outline"
            disabled={!downloadBytes}
            onClick={() =>
              void onCall<boolean>("offline_remove_all").then((removed) => {
                if (!removed) return;
                setDownloadBytes(0);
                onNotice("Removed all downloads.");
              })
            }
          >
            Remove all downloads
          </button>
        </SettingRow>,
        <SettingRow
          key="offline-location"
          label="Offline storage location"
          help={downloadFolder || "…"}
          keywords="downloads offline storage location folder move drive change"
        >
          <button
            className="pill outline"
            disabled={movingDownloads}
            onClick={() => {
              setMovingDownloads(true);
              void onCall<string | null>("offline_move")
                .then((folder) => {
                  if (folder) {
                    setDownloadFolder(folder);
                    onNotice("Moved downloads.");
                  }
                })
                .finally(() => setMovingDownloads(false));
            }}
          >
            {movingDownloads ? "Moving…" : "Change location"}
          </button>
        </SettingRow>,
        <SettingRow
          key="cache"
          label={`Cache: ${cacheBytes === null ? "…" : `${Math.round(cacheBytes / 1_048_576).toLocaleString()} MB`}`}
          help="Songs you have played, kept so they start faster and use less data."
          keywords="cache storage disk offline data clear"
        >
          <button
            className="pill outline"
            disabled={clearingCache || !cacheBytes}
            onClick={() => {
              setClearingCache(true);
              void onCall<number>("clear_audio_cache")
                .then((freed) => {
                  setCacheBytes(0);
                  onNotice(
                    `Cleared ${Math.round((freed ?? 0) / 1_048_576).toLocaleString()} MB of cached songs.`,
                  );
                })
                .finally(() => setClearingCache(false));
            }}
          >
            Clear cache
          </button>
        </SettingRow>,
      ],
    ],
    [
      "Library",
      "Your Library",
      [
        flag(
          "compact_library",
          "Compact library",
          "Show Your Library as a narrow column of covers.",
          "compact library sidebar",
        ),
        flag(
          "show_local_files",
          "Show Local Files",
          "Songs on this computer appear in Your Library as Local Files.",
          "local files mp3 flac folder computer",
        ),
        ...(settings.show_local_files
          ? (settings.local_sources ?? []).map((source, index) => {
              const name = localSourceName(source.path);
              const sources = settings.local_sources ?? [];
              return (
                <SettingRow
                  key={`local-${source.path}`}
                  label={name}
                  help={
                    index === 0 ? "Show songs from these folders." : undefined
                  }
                  keywords={`local files source folder ${source.path}`}
                >
                  <span className="settings-local-source">
                    {name === source.path ? (
                      <button
                        className="pill outline"
                        onClick={() =>
                          onSettings({
                            local_sources: sources.filter(
                              (item) => item.path !== source.path,
                            ),
                          })
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                    <Toggle
                      label={name}
                      checked={source.enabled}
                      onChange={(enabled) =>
                        onSettings({
                          local_sources: sources.map((item) =>
                            item.path === source.path
                              ? { ...item, enabled }
                              : item,
                          ),
                        })
                      }
                    />
                  </span>
                </SettingRow>
              );
            })
          : []),
        settings.show_local_files ? (
          <SettingRow
            key="local-add"
            label="Add a source"
            help="Choose a folder of music. Songs with a .ttml or .lrc file of the same name get those lyrics."
            keywords="local files add source folder"
          >
            <button
              className="pill outline"
              onClick={async () => {
                const path = await onCall<string | null>("pick_local_folder");
                if (!path) return;
                const sources = settings.local_sources ?? [];
                onSettings({
                  local_sources: sources.some((item) => item.path === path)
                    ? sources.map((item) =>
                        item.path === path ? { ...item, enabled: true } : item,
                      )
                    : [...sources, { path, enabled: true }],
                });
              }}
            >
              Add a source
            </button>
          </SettingRow>
        ) : null,
        state.library_folders?.length ? (
          <SettingRow
            key="playlist-folders-on"
            label="Pick folders for Add to playlist"
            help="Off lists every playlist and remembers your folders."
            keywords="add playlist folders menu pause limit"
          >
            <Toggle
              label="Pick folders for Add to playlist"
              checked={!plus.playlist_folders_paused}
              onChange={(on) => setPlus({ playlist_folders_paused: !on })}
            />
          </SettingRow>
        ) : null,
        plus.playlist_folders_paused && !dependents ? null : <SettingRow
          key="folders"
          stacked
          label="Add to playlist folders"
          help={
            state.library_folders?.length
              ? "Offer only playlists directly inside the folders you choose. Choose none to offer every playlist you can edit."
              : "Your library has no folders."
          }
          keywords="add playlist folders menu"
        >
          <div className="settings-folder-picks">
            {(state.library_folders ?? []).map((folder) => (
              <label key={folder.id}>
                <input
                  type="checkbox"
                  checked={chosenFolders.has(folder.id)}
                  onChange={(event) => {
                    const next = new Set(chosenFolders);
                    if (event.target.checked) next.add(folder.id);
                    else next.delete(folder.id);
                    setPlus({ playlist_folders: [...next] });
                  }}
                />
                <span>
                  {[
                    ...folder.parents.map(
                      (parent) =>
                        state.library_folders?.find(
                          (item) => item.id === parent,
                        )?.name ?? "",
                    ),
                    folder.name,
                  ]
                    .filter(Boolean)
                    .join(" / ")}
                </span>
              </label>
            ))}
          </div>
        </SettingRow>,
      ],
    ],
    [
      "About",
      "About",
      [
        <SettingRow
          key="credits"
          stacked
          label="Credits and licences"
          keywords={`about credits licence license ${CREDITS.map((credit) => `${credit.name} ${credit.by}`).join(" ")} ${PEOPLE.map((person) => person.name).join(" ")}`}
        >
          <Credits onOpen={onOpen} />
        </SettingRow>,
      ],
    ],
    ["Appearance", "Fonts", rowsFor("fonts", "size")],
    [
      "Appearance",
      "Background",
      rowsFor(
        "background",
        "lyrics_background_brightness",
        "lyrics_background_blur",
      ),
    ],
    [
      "Appearance",
      "Artwork",
      rowsFor("animated_covers", "cover_animation"),
      true,
    ],
    [
      "Appearance",
      "Canvas and videos",
      rowsFor("canvas_lyrics", "canvas-frame", "ytm_music_videos"),
    ],
    [
      "Appearance",
      "Interface",
      rowsFor("theme", "liquid_glass", "reduce_motion"),
    ],
    [
      "Appearance",
      "Animation performance",
      rowsFor(
        "animation_fps_cap_enabled",
        "animation_fps_cap",
        "background_fps_cap",
      ),
    ],
    [
      "Lyrics",
      "Language",
      rowsFor(
        "romanized",
        "lyrics_translations",
        "lyrics_translate",
        "romanization_below",
        "romaji_as_written",
      ),
      true,
    ],
    [
      "Lyrics",
      "Credits",
      rowsFor("pinned-footer", "lyrics_credits_follow"),
    ],
    [
      "Lyrics",
      "Timing and scrolling",
      rowsFor(
        "offset",
        "experimental_word_sync",
        "split_existing_words",
        "lyrics_early_scroll",
        "lyrics_early_scroll_ms",
        "lyrics_smooth_scroll",
        "lyrics_compact_snap",
        "lyrics_follow_button",
        "lyrics_interactive_menu",
      ),
    ],
    [
      "Lyrics",
      "Line layout",
      rowsFor(
        "lyrics_right_align",
        "lyrics_flip_duet",
        "lyrics_wide_duet",
        "lyrics_line_hover",
        "lyrics_sections",
      ),
      true,
    ],
    [
      "Lyrics",
      "Loading and missing lyrics",
      rowsFor("lyrics_skeleton", "lyrics_no_lyrics_notice"),
      true,
    ],
    [
      "Effects",
      "Animation and text effects",
      rowsFor("animator", "word-filter", "lyrics_rainbow"),
    ],
    [
      "Effects",
      "Lyric modes",
      rowsFor("lyrics_text_blur", "lyrics_simple", "lyrics_minimal", "lyrics_keep_overlaps"),
      true,
    ],
    [
      "Effects",
      "Space Gravity",
      rowsFor(
        "space_gravity",
        "gravity_word_density",
        "gravity_max_rotation",
        "gravity_rotation_speed",
        "gravity_bounce",
        "gravity_current_line",
        "lyrics_seek_compensation",
      ),
    ],
    [
      "Effects",
      "Highlighter",
      rowsFor(
        "lyrics_highlighter",
        "highlighter-colour",
        "gravity_links",
        "gravity_link_width",
      ),
    ],
    [
      "Effects",
      "Music effects",
      rowsFor("lyrics_visualiser", "lyrics_visualiser_opacity"),
    ],
    [
      "Seasonal effects",
      "Event time zone",
      [
        <SettingRow
          key="seasonal_offset_minutes"
          label="Event time zone"
          stacked
          help="Choose a fixed UTC offset for seasonal effects on this device. Fixed offsets do not adjust for daylight saving."
          keywords="local clock countdown new year time zone"
        >
          <select
            className="settings-select"
            aria-label="Event time zone"
            value={seasonal.offset ?? ""}
            onChange={(event) => onSettings({
              seasonal_offset_minutes: event.target.value === "" ? null : Number(event.target.value),
            })}
          >
            <option value="">Device time</option>
            {eventOffsets.map(({ minutes, label }) => (
              <option key={minutes} value={minutes}>{label}</option>
            ))}
          </select>
          <EventClock offset={seasonal.offset} />
        </SettingRow>,
      ],
    ],
    [
      "Seasonal effects",
      "Admin",
      admin
        ? [
            <SettingRow
              key="seasonal-preview"
              stacked
              label="Preview seasonal events"
              help={
                newYearPreview
                  ? `${previews.find(([mode]) => mode === newYearPreview)?.[1]} is running on this computer only.`
                  : "Start a preview on this computer only. Enable the effects below first. Midnight previews start 12 seconds before the event."
              }
              keywords="test snow countdown fireworks local midnight hour half stop"
            >
              <div className="settings-actions">
                {previews.map(([mode, label, enabled]) => (
                  <button
                    key={mode}
                    type="button"
                    className="pill outline"
                    aria-pressed={newYearPreview === mode}
                    disabled={!enabled}
                    onClick={() => {
                      previewSeason(mode);
                      onClose();
                    }}
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  className="pill outline"
                  disabled={!newYearPreview}
                  onClick={() => previewSeason()}
                >
                  Stop preview
                </button>
              </div>
            </SettingRow>,
          ]
        : [],
    ],
    [
      "Seasonal effects",
      "Winter",
      [
        <SettingRow
          key="lyrics_snowfall"
          label="Snowfall"
          help="Choose which songs get winter effects during the winter event. Reduce motion keeps the snow still."
          keywords="snow snowflake winter christmas seasonal all songs off"
        >
          <select
            className="settings-select"
            aria-label="Snowfall"
            value={
              !seasonal.snowfall ? "off" : seasonal.snowAll ? "all" : "winter"
            }
            onChange={(event) =>
              onSettings({
                lyrics_snowfall: event.target.value !== "off",
                lyrics_snow_all: event.target.value === "all",
              })
            }
          >
            <option value="winter">Winter songs</option>
            <option value="all">All songs</option>
            <option value="off">Off</option>
          </select>
        </SettingRow>,
        range(
          "lyrics_snow_density",
          "Snow density",
          "Adjust how many flakes appear.",
          "winter snowfall amount",
          [25, 200, 1],
          100,
          "%",
        ),
        range(
          "lyrics_snow_size",
          "Flake size",
          "Choose fine snow or larger crystals.",
          "winter snowfall",
          [50, 200, 1],
          100,
          "%",
        ),
        range(
          "lyrics_snow_speed",
          "Fall speed",
          "Set how quickly snow falls.",
          "winter snowfall",
          [25, 200, 1],
          100,
          "%",
        ),
        range(
          "lyrics_snow_wind",
          "Wind",
          "Negative values blow flakes left. Positive values blow them right.",
          "winter snowfall drift",
          [-100, 100, 1],
          0,
          "%",
        ),
        seasonalFlag(
          "lyrics_snow_music",
          seasonal.music,
          "React to music",
          "Let snow brighten, drift and fall faster with the beat.",
          "winter snowfall bass",
        ),
        seasonalFlag(
          "lyrics_snow_frost",
          seasonal.frost,
          "Frosted edges",
          "Add frost around the lyrics view.",
          "winter snowfall ice",
        ),
        seasonalFlag(
          "lyrics_snow_glow",
          seasonal.glow,
          "Icy lyric glow",
          "Give the words being sung a cool blue glow.",
          "winter snowfall frost",
        ),
      ],
    ],
    [
      "Seasonal effects",
      "New Year",
      newYear || admin
        ? [
            seasonalFlag(
              "lyrics_new_year_countdown",
              seasonal.countdown,
              "New Year countdown",
              "Count down the last 24 hours to local midnight, then follow the next cities until every time zone reaches New Year.",
              "seasonal clock",
            ),
            seasonalFlag(
              "lyrics_new_year_fireworks",
              seasonal.fireworks,
              "New Year fireworks",
              "Celebrate midnight in each time zone, including half-hour and quarter-hour offsets. Reduce motion turns off fireworks.",
              "seasonal",
            ),
            range(
              "lyrics_new_year_firework_volume",
              "New Year sound volume",
              "Hear a distant crowd count down the last ten seconds and cheer, then the fireworks. Set to 0% for silence. Always silent while Lyssna is minimized.",
              "seasonal new year firework countdown audio sound effects",
              [0, 100, 1],
              30,
              "%",
              !seasonal.fireworks &&
                !seasonal.countdown &&
                "Turn on the countdown or fireworks first",
            ),
            seasonalFlag(
              "lyrics_new_year_lower_music",
              seasonal.lowerMusic,
              "Turn music down for the countdown",
              "Ease the volume down a little for the last ten seconds, then back up after the fireworks. Changing the volume yourself takes over.",
              "seasonal new year duck quieter volume",
            ),
            seasonalFlag(
              "lyrics_new_year_every_midnight",
              seasonal.everyMidnight,
              "Full celebration in every time zone",
              "Show the big ten-second countdown, New Year greeting and 12-second fireworks finale at every midnight. Uses your countdown and fireworks settings.",
              "seasonal stream friends world",
            ),
          ]
        : [],
    ],
    [
      "Views",
      "Artwork and layout",
      rowsFor(
        "lyrics_compact",
        "lyrics_hide_artwork",
        "lyrics_artwork_right",
        "lyrics_up_next",
      ),
      true,
    ],
    ["Views", "Controls and details", rowsFor("toolbar-position", "year")],
    [
      "Views",
      "Full screen",
      rowsFor(
        "always-show",
        "fullscreen-volume",
        "escape",
        "fullscreen_animate_close",
        "fullscreen_video_background",
        "fullscreen_remember_state",
        "fullscreen_f_shortcut",
        "glass_seek",
      ),
    ],
    ["Views", "Separate windows", rowsFor("cinema_lyrics", "lyrics_popout_button")],
    [
      "Views",
      "Now Playing sidebar",
      rowsFor("lyrics_hide_npv", "lyrics_hide_npv_empty", "npv_ambience"),
      true,
    ],
    [
      "Sources",
      "Providers and imports",
      rowsFor(
        "sources",
        "apple-sync",
        "lyrics_display_uncurated",
        "ttml",
        "database",
      ),
    ],
    [
      "Sources",
      "Refresh and cache",
      rowsFor("lyrics_cache_button", "cache-action", "lyrics-cache"),
    ],
    [
      "Tools",
      "Creator and recording",
      rowsFor(
        "ttml_creator",
        "ttml_legacy_word_animations",
        "ttml_discord_presence",
      ),
    ],
    ["Tools", "Diagnostics", rowsFor(
        "diagnostic_logging",
        "diagnostic-export",
        "developer_mode",
        "devtools",
      )],
    ["Advanced", "Backups", rowsFor("settings-transfer")],
    ["Advanced", "Troubleshooting", rowsFor("show_connection_status")],
    [
      "Advanced",
      "Preferences",
      rowsFor(
        "settings_remember_place",
        "settings_allow_hiding",
        "hide-buttons",
      ),
      true,
    ],
    [
      "Advanced",
      "Settings and build information",
      rowsFor("credits-view", "update-channel", "nightly-build", "nightly-cache"),
    ],
    [
      "Advanced",
      "Reset",
      [
        <SettingRow
          key="reset"
          label="Reset Lyssna"
          help="Restore default settings or delete your Lyssna data."
          keywords="factory reset restore defaults clear delete data"
        >
          <button
            type="button"
            className="pill outline"
            aria-haspopup="dialog"
            onClick={() => {
              setResetError(false);
              setResetOpen(true);
            }}
          >
            Reset
          </button>
        </SettingRow>,
      ],
    ],
  ];
  // Rows built from SettingRow can be hidden, named by their React key.
  const hidden = new Set(settings.hidden_settings ?? []);
  const hiddenRows: React.ReactNode[] = [];
  // Tools and Advanced rows stay, so hiding can always be turned off again.
  for (const section of sections.filter(
    ([tab]) => tab !== "Tools" && tab !== "Advanced",
  ))
    section[2] = section[2].map((row) => {
      if (
        !isValidElement(row) ||
        row.type !== SettingRow ||
        row.key === null ||
        row.key === "seasonal-preview"
      )
        return row;
      const id = String(row.key);
      if (hidden.has(id))
        hiddenRows.push(
          cloneElement(row as ReactElement<{ onShow?: () => void }>, {
            key: `hidden-${id}`,
            onShow: () =>
              onSettings({
                hidden_settings: [...hidden].filter((item) => item !== id),
              }),
          }),
        );
      return cloneElement(row as ReactElement<{ hideId?: string }>, {
        hideId: id,
      });
    });
  const unread = useSyncExternalStore(subscribeUnreadSettings, unreadSettings);
  const unreadIn = (category: string, title?: string) =>
    sections
      .filter(
        ([key, name]) =>
          key === category && (title === undefined || name === title),
      )
      .flatMap(([, , rows]) =>
        rows.flatMap((row) =>
          isValidElement(row) && unread.has(String(row.key))
            ? [String(row.key)]
            : [],
        ),
      );
  const unreadTabs = new Set(
    sections
      .map(([key]) => key as string)
      .filter((key) => unreadIn(key).length > 0),
  );
  const openedUnread = searching ? "" : unreadIn(tab).join(" ");
  useEffect(() => {
    if (openedUnread) expireSettingBadges(openedUnread.split(" "));
  }, [openedUnread]);
  const openReadMenu = (event: ReactMouseEvent, category: string, title?: string) => {
    const ids = unreadIn(category, title);
    if (!ids.length) return;
    event.preventDefault();
    event.stopPropagation();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const pointer = event.clientX || event.clientY;
    setReadMenu({
      ids,
      x: pointer ? event.clientX : left,
      y: pointer ? event.clientY : bottom,
    });
  };
  const hiding = useMemo(
    () => ({
      allow: !!settings.settings_allow_hiding,
      buttons: settings.settings_hide_buttons !== false,
      hidden,
      hide: (id: string) =>
        onSettings({ hidden_settings: [...new Set([...hidden, id])] }),
    }),
    [
      settings.settings_allow_hiding,
      settings.settings_hide_buttons,
      hidden,
      onSettings,
    ],
  );
  if (hiding.allow)
    sections.push([
      "Advanced",
      "Hidden settings",
      hiddenRows.length
        ? hiddenRows
        : [
            <SettingRow
              key="hidden-none"
              label="No hidden settings"
              help="Use the hide button beside a setting's name to hide it."
              keywords="hidden"
            />,
          ],
    ]);
  for (const section of sections)
    section[2] = section[2].map((row) =>
      isValidElement(row) && row.type === SettingRow && row.key !== null
        ? cloneElement(row as ReactElement<{ settingId?: string }>, {
            settingId: String(row.key),
          })
        : row,
    );
  const about = tab === "About" && !searching;
  const visible = sections.filter(
    ([key, , rows]) => rows.length > 0 && (searching || key === tab),
  );
  const status =
    state.update_status === "Up to date"
      ? ["latest", "Latest"]
      : state.update_status === "Update available" ||
          state.update_status === "Ready to install"
        ? ["outdated", "Update available"]
        : undefined;
  const commit = import.meta.env.DEV ? null : nightlyStatus?.commit;
  const build = `${import.meta.env.DEV ? "Development" : commit ? "Nightly" : "Stable"} · v${__APP_VERSION__}${commit ? `-${commit.slice(0, 7)}` : ""}`;
  return (
    <>
    <div className="modal-backdrop lyrics-settings-backdrop" {...dismissOnBackdrop(onClose)}>
      <section
        className="lyrics-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-window-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="lyrics-settings-head">
          <h2 id="settings-window-title">
            <Settings2 size={20} />
            Lyssna settings
          </h2>
          <div className="lyrics-settings-head-actions">
            <button
              type="button"
              className="lyrics-settings-seasonal"
              title="Seasonal effects"
              aria-label={
                unreadTabs.has("Seasonal effects")
                  ? "Seasonal effects, unread settings"
                  : "Seasonal effects"
              }
              data-unread={unreadTabs.has("Seasonal effects") || undefined}
              onContextMenu={(event) => openReadMenu(event, "Seasonal effects")}
              aria-pressed={tab === "Seasonal effects" && !searching}
              onClick={() => select("Seasonal effects")}
            >
              <SeasonalIcon size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="lyrics-settings-account"
              aria-label={
                lyssna
                  ? `Lyssna account, ${lyssna.username || "signed in"}`
                  : lyssna === null
                    ? "Sign in to Lyssna"
                    : "Lyssna account"
              }
              onClick={() => {
                select("General");
                if (lyssna === null) setLyssnaSignIn(true);
              }}
            >
              {avatar && avatar !== failedAvatar ? (
                <img src={avatar} alt="" onError={() => setFailedAvatar(avatar)} />
              ) : (
                <UserRound size={16} aria-hidden="true" />
              )}
              <span>
                {lyssna
                  ? lyssna.username || "Account"
                  : lyssna === null
                    ? "Sign in"
                    : "Account"}
              </span>
            </button>
            <label className="lyrics-settings-search">
              <Search size={15} />
              <input
                aria-label="Search settings"
                placeholder="Search settings…"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  scroll.current?.scrollTo({ top: 0 });
                }}
              />
            </label>
          </div>
          <button
            className="icon-button"
            aria-label="Close settings"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <SettingsTabs
          tabs={TABS}
          active={searching || tab === "About" ? null : tab}
          onSelect={select}
          unread={unreadTabs}
          onMenu={openReadMenu}
        />
        <div className="lyrics-settings-scroll" ref={scroll}>
          <HiddenSettings.Provider value={hiding}>
            <UnreadSettings.Provider value={unread}>
            <SettingsQuery.Provider value={query}>
              {about ? (
                <section className="lyrics-settings-about" aria-label="About">
                  <button
                    className="text-link lyrics-settings-back"
                    onClick={() => select("General")}
                  >
                    <ChevronLeft size={16} />
                    Settings
                  </button>
                  <Credits onOpen={onOpen} />
                </section>
              ) : (
                <SettingsSections
                  sections={visible}
                  searching={searching}
                  icons={SECTION_ICONS}
                  onMenu={openReadMenu}
                />
              )}
            </SettingsQuery.Provider>
            </UnreadSettings.Provider>
          </HiddenSettings.Provider>
        </div>
        <footer className="lyrics-settings-footer" ref={footer}>
          <nav className="settings-footer-links" aria-label="Lyssna links">
            {FOOTER_LINKS.map(({ label, href, logo, outline, width }) => (
              <a
                key={href}
                className="settings-footer-action"
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  onOpen(href);
                }}
              >
                <span
                  className="settings-footer-logo"
                  style={
                    {
                      "--footer-logo-outline": `url("${outline}")`,
                      width,
                    } as CSSProperties
                  }
                >
                  <img src={logo} alt="" width={width} height={24} />
                </span>
                {label}
              </a>
            ))}
            <a
              className="settings-footer-action settings-footer-github"
              href={GITHUB_REPO}
              onClick={(event) => {
                event.preventDefault();
                onOpen(GITHUB_REPO);
              }}
            >
              <Star size={24} aria-hidden="true" />
              Star us on GitHub
            </a>
          </nav>
          <button
            ref={buildTrigger}
            type="button"
            className="settings-footer-action settings-build-trigger"
            aria-haspopup="dialog"
            aria-expanded={buildMenu}
            title={status ? `${build} · ${status[1]}` : build}
            onClick={() => setBuildMenu((open) => !open)}
          >
            {status?.[0] === "outdated" && (
              <span className="settings-build-dot" aria-hidden="true" />
            )}
            <span>{build}</span>
            <ChevronUp size={13} aria-hidden="true" />
          </button>
        </footer>
      </section>
      {readMenu && (
        <ReadMenu
          x={readMenu.x}
          y={readMenu.y}
          onClose={() => setReadMenu(undefined)}
          onRead={() => markSettingsRead(readMenu.ids)}
        />
      )}
      {nightlyOpen && (
        <NightlyDialog
          report={nightlyStarting ? null : nightlyReport}
          starting={nightlyStarting}
          onStart={buildNightly}
          onCancelBuild={() => void onCall("nightly_cancel")}
          onHide={() => setNightlyOpen(false)}
          onLog={() => void onCall("nightly_log")}
        />
      )}
      {resetOpen && (
        <div
          className="modal-backdrop settings-reset-backdrop"
          {...dismissOnBackdrop(() => {
            if (!resetting) setResetOpen(false);
          })}
        >
          <section
            className="dialog load-ttml settings-reset-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="settings-reset-title"
            aria-describedby="settings-reset-description"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              if (!resetting) setResetOpen(false);
            }}
          >
            <header className="load-ttml-head">
              <h2 id="settings-reset-title">Reset Lyssna?</h2>
            </header>
            <div className="load-ttml-body">
              <div
                className="settings-reset-copy"
                id="settings-reset-description"
              >
                <p>This cannot be undone.</p>
                <p>
                  <strong>Reset all settings</strong> restores defaults for
                  preferences, song offsets and the Lyrics Creator's options
                  and shortcuts. Your accounts, sign-ins, downloads, playlist
                  folders, saved animator presets and Creator drafts stay.
                </p>
                <p>
                  <strong>Reset all Lyssna data</strong> also deletes saved
                  lyrics, Creator drafts, animator presets, imported fonts and
                  caches, and signs you out of Lyssna. Lyssna reloads. Your
                  music service sign-ins, downloads and playlist folders stay.
                </p>
              </div>
              {resetError && (
                <p className="settings-reset-error" role="alert">
                  Could not reset Lyssna. Try again.
                </p>
              )}
              <div className="load-ttml-actions settings-reset-actions">
                <button
                  ref={cancelReset}
                  type="button"
                  disabled={resetting}
                  onClick={() => setResetOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => void reset(false)}
                >
                  Reset all settings
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => void reset(true)}
                >
                  Reset all Lyssna data
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
    {buildMenu && (
      <div
        ref={buildMenuEl}
        className="settings-build-menu"
        role="dialog"
        aria-label="Builds"
        style={
          buildMenuPos
            ? { right: buildMenuPos.right, bottom: buildMenuPos.bottom }
            : undefined
        }
      >
        <div className="lyrics-settings-group">
          {(["stable", "nightly"] as const).map((channel) => {
            const current =
              channel === (nightlyChosen ? "nightly" : "stable");
            const building = channel === "nightly" && nightlyBuilding;
            return (
              <SettingRow
                key={channel}
                label={channel === "stable" ? "Stable" : "Nightly"}
                help={
                  channel === "stable"
                    ? IS_LINUX
                      ? "Install Linux builds manually."
                      : "Tested releases that update automatically."
                    : building
                      ? `Building · ${nightlyReport ? Math.round(nightlyProgress(nightlyReport) * 100) : 0}%`
                      : "The newest changes, built on this computer."
                }
              >
                <button
                  className="pill outline"
                  disabled={current && !building}
                  onClick={() =>
                    building
                      ? setNightlyOpen(true)
                      : chooseChannel(channel)
                  }
                >
                  {building
                    ? "Show progress"
                    : current
                      ? "Current"
                      : "Switch"}
                </button>
              </SettingRow>
            );
          })}
        </div>
        <p className="settings-build-status">
          {state.update_version
            ? `${state.update_status} · v${state.update_version}`
            : state.update_status}
          {status && (
            <span className={`lyrics-settings-status ${status[0]}`}>
              {status[1]}
            </span>
          )}
        </p>
        <button
          className="settings-footer-action settings-build-about"
          onClick={() => {
            setBuildMenu(false);
            select(about ? "General" : "About");
          }}
        >
          {about ? "Back to settings" : "About and credits"}
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    )}
    </>
  );
}

/** The Highlighter's marker colour: a preset, the cover's colour, or any
 *  colour from the picker. */
function MarkerColourRow({
  value,
  unavailable,
  onChange,
}: {
  value: string;
  unavailable?: string;
  onChange: (colour: string) => void;
}) {
  const preset =
    value === "cover" || MARKER_COLOURS.some(([hex]) => hex === value)
      ? value
      : "custom";
  return (
    <SettingRow
      label="Marker colour"
      help="The Highlighter's ink. Cover colour follows the artwork; Custom takes any colour."
      keywords="highlighter marker colour color ink custom cover"
      unavailable={unavailable}
    >
      <span className="marker-colour">
        <select
          className="settings-select"
          aria-label="Marker colour"
          value={preset}
          onChange={(event) =>
            onChange(
              event.target.value === "custom"
                ? value === "cover"
                  ? DEFAULT_MARKER
                  : value
                : event.target.value,
            )
          }
        >
          {MARKER_COLOURS.map(([hex, name]) => (
            <option key={hex} value={hex}>
              {name}
            </option>
          ))}
          <option value="cover">Cover colour</option>
          <option value="custom">Custom</option>
        </select>
        <input
          type="color"
          aria-label="Custom marker colour"
          value={value === "cover" ? DEFAULT_MARKER : value}
          disabled={value === "cover"}
          onChange={(event) => onChange(event.target.value)}
        />
      </span>
    </SettingRow>
  );
}

function QualitySelect({
  label,
  value,
  lossless = false,
  onChange,
}: {
  label: string;
  value: AudioQuality;
  /** Offer Lossless, which only Spotify Soloist plays. */
  lossless?: boolean;
  onChange: (value: AudioQuality) => void;
}) {
  return (
    <select
      className="settings-select"
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as AudioQuality)}
    >
      <option value="normal">Normal (96 kbps)</option>
      <option value="high">High (160 kbps)</option>
      <option value="very_high">Very high (320 kbps)</option>
      {(lossless || value === "lossless") && (
        <option value="lossless">Lossless (up to 24-bit/44.1 kHz)</option>
      )}
    </select>
  );
}
