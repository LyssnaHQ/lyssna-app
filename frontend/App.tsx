import { volumeDuck } from "./volume-duck";
import {
  clearLivePosition,
  livePosition,
  publishLivePosition,
} from "./live-position";
import { dismissOnBackdrop } from "./backdrop";
import { isThisComputer } from "./local-device";
import { followPlaying, type PlayingRow } from "./playing-row";
import { IS_MAC, MODIFIER } from "./platform";
import { useBackgroundBrightness } from "./ambience";
import { useMacMenu } from "./mac-menu";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ignoredReviews } from "./review-ignore";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { DJRequest } from "./DJRequest";
import { createDJReminder } from "./djHint";
import {
  Check,
  Settings as SettingsIcon,
  ChevronDown,
  ChevronUp,
  Clock3,
  FolderPlus,
  Heart,
  Code,
  Bell,
  ClipboardCheck,
  Home,
  ImagePlus,
  Pencil,
  Library,
  LoaderCircle,
  Maximize2,
  PanelRight,
  CirclePlus,
  CircleCheck,
  Mic2,
  Minus,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Speaker,
  Square,
  Volume2,
  VolumeX,
  X,
  ListMusic,
  ListStart,
  ExternalLink,
  Pin,
  ChevronRight,
  ChevronLeft,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Folder,
  Copy,
  Plus,
  Radio,
  Users,
  FilePenLine,
} from "lucide-react";
import { rpc, subscribe } from "./bridge";
import { DeviceIcon } from "./device-icons";
import { DeviceMenu, deviceKind, devicePlatform } from "./device-menu";
import { LevelBars } from "./level-bars";
import { isJamLink } from "./jam-link";
import { listen } from "@tauri-apps/api/event";
import type { CinemaRequest } from "./cinema";
import {
  readViewSession,
  saveViewSession,
  type FullscreenMode,
} from "./view-session";
import { startIdleTrim } from "./memory-trim";
import { rowsScrolled, scrollToRows, useRowWindow } from "./track-window";
import { animateLayout, slideSidePanel } from "./layout-transition";
import { YtmTimingPopover } from "./ytm-timing";
import { controlSongVideo, useSongVideo } from "./song-video";
import { withVideoSetting } from "./youtube-embed";
import {
  LyricsToggles,
  YtmVideoToggle,
  RefreshLyrics,
  usePinnedEffects,
  useSourcePicker,
} from "./lyrics-toolbar";
import {
  CinemaIcon,
  CinemaModeIcon,
  PopoutIcon,
  FullScreenIcon,
  TimingIcon,
  UploadIcon,
} from "./toolbar-icons";
import { HomePage, Shelf } from "./HomePage";
import { ScrollRow } from "./scroll-row";
const WrappedView = lazy(() =>
  import("./WrappedView").then((m) => ({ default: m.WrappedView })),
);
import { WrappedResume } from "./WrappedResume";
import { loadWrapped } from "./wrapped";
import { SearchPage } from "./SearchPage";
import { SpotifyText } from "./SpotifyText";
import {
  DownloadButton,
  DownloadedMark,
  DownloadingBar,
  inDownloads,
  isDownloaded,
  useDownloads,
} from "./download-button";
import { CoverViewer } from "./cover-viewer";
import { Logo, MicLoader } from "./brand";
import { playingRoute } from "./playing-context";
import { keys, shortcutFor, type Shortcut } from "./shortcuts";
import { LegalLinks } from "./app-links";
import { usePlaylistColumns } from "./playlist-columns";
import { useStandIns } from "./stand-ins";
import { menuArrows } from "./menu-keys";
import { Welcome } from "./welcome";
const ShortcutsDialog = lazy(() =>
  import("./shortcuts-dialog").then((m) => ({ default: m.ShortcutsDialog })),
);
import {
  browseService as shownService,
  emptyState,
  reducer,
  formatTime,
  nextToggle,
  sessionScreen,
  type ToggleIntent,
} from "./state";
import type { AppState } from "./state";
import type {
  FolderRef,
  Album,
  Artist,
  PlayerRequest,
  Playlist,
  Settings,
  Snapshot,
  Track,
  Jam,
  HomeItem,
  AppEvent,
  Profile,
  Lyrics,
  PlaylistPrivacy,
} from "./types";
import {
  Ambience,
  ArtistLinks,
  Cover,
  titleSize,
  DislikeButton,
  LikeButton,
  LyricsPage,
  Marquee,
  NowPlaying,
  TimedLyricsPreview,
  QueuePanel,
  DJPresentation,
  DJArtwork,
  TrackTitle,
  artistNames,
  imageOf,
  preloadCanvas,
  prefetchCanvas,
  prefetchPage,
  cancelPrefetch,
  useLoadedImage,
  useStickyLoadedImage,
  preloadImage,
  ExplicitBadge,
  HistoryChevron,
  VerifiedBadge,
  usePosition,
} from "./components";
import { useMotionCover } from "./motion-cover";
import "./styles.css";
import "./pages.css";
import "./settings.css";
import "./soloist-setup.css";
import "./glass.css";
import { VolumeControl } from "./volume-control";
import { DJButton } from "./dj-button";
import {
  DJ_ID,
  withoutDJ,
  accountOrder,
  customOrder,
  libraryItems,
  playlistForManualPlay,
  recordManualPlay,
  saveAccountOrder,
  togglePlaylistPin,
  forgetPlaylist,
  LOCAL_FILES,
  recordPlayed,
  toggleLocalPin,
} from "./library-order";
import { useAppFonts } from "./custom-fonts";
import { UpdatePrompt } from "./update-prompt";
const ReviewPanel = lazy(() =>
  import("./review-panel").then((m) => ({ default: m.ReviewPanel })),
);
import { reviewEditor } from "./review-editor";
import { youtubeMusicUploadBlock } from "./ttml-submission";
import { NightlyButton } from "./nightly-button";
import { ConnectionPill } from "./connection-pill";
const NightlyDialog = lazy(() =>
  import("./nightly-dialog").then((m) => ({ default: m.NightlyDialog })),
);
import { Confetti } from "./confetti";
import { PulledSyncsNotice } from "./pulled-syncs-notice";
import { GlassBackdrop } from "./liquid-glass";
import { BrowsePage } from "./BrowsePage";
import {
  SearchPlayButton,
  SearchSuggestions,
  type SuggestionKeys,
} from "./SearchSuggestions";
import { setWindowActivity, setWindowPosition } from "./window-activity";
import { useArtworkColor } from "./artwork-color";
import { SongSortMenu } from "./song-sort-menu";
import { settingsChanged, startCloudSettings } from "./cloud-settings";
import { setSpotifyLibrary, startLyssnaPlaylists } from "./lyssna-playlists";
import { stopActingAs, useActingAs, watchActingAs } from "./acting-as";
import { ProfileMenu } from "./profile-menu";
import { ProfilePage } from "./profile-page";
import { SetupAmbience } from "./setup-ambience";
import { coverJpeg } from "./playlist-cover";
import {
  embedCode,
  cleanSongLink,
  inChosenFolders,
  songAndArtist,
  trackIds,
} from "./spotify-plus";
import { lastSettingsTab, type SettingsTab } from "./settings-place";
const SettingsWindow = lazy(() =>
  import("./settings-window").then((m) => ({ default: m.SettingsWindow })),
);
import { AppMenu, type AppMenuGroup } from "./app-menu";
const AboutDialog = lazy(() =>
  import("./about-dialog").then((m) => ({ default: m.AboutDialog })),
);
import { presetOf } from "./animator-tuning";
import { setBackgroundFrameCap, setFrameCap } from "./frame-cap";
const AnimatorPanel = lazy(() =>
  import("./animator-settings").then((m) => ({ default: m.AnimatorPanel })),
);
import {
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  RepeatIcon,
  ShuffleIcon,
} from "./player-icons";
import { GlassRefractionFilter } from "./glass-refraction";
import { RecentsPage } from "./recents-page";
import type { ReleaseMenu } from "./whats-new-panel";
const WhatsNewPanel = lazy(() =>
  import("./whats-new-panel").then((m) => ({ default: m.WhatsNewPanel })),
);
import { useUnseenReleases, watchReleases } from "./whats-new-feed";
import { ReviewQuoteArea } from "./review-quote-menu";
import { startNotifications, useNotifications } from "./lyssna-notifications";
import type { SongQueue } from "./discography-queue";
import { DiscographyPage } from "./discography-page";
import { AlternatePicker } from "./alternate-picker";
import {
  addedLabel,
  collectionQueue,
  collectionTracks,
  nextHeaderSort,
  headerSorts,
  type SortColumn,
  playable,
  playedUri,
  contextRadio,
  songRadio,
} from "./collection";
import {
  albumKind,
  albumMatches,
  albumTypeLabel,
  discographyReleases,
} from "./album-type";
import { DEFAULT_ZOOM, useAppZoom } from "./app-zoom";
import { PlaylistFlyout } from "./playlist-flyout";
import { popPin } from "./pin-pop";

const holdingKey = (tracks: Track[]) =>
  tracks
    .map((track) => track.uri)
    .filter((uri) => uri.startsWith("spotify:track:"))
    .join();
import type { LoadMode, SavedLyrics } from "./load-ttml";
const LoadTtml = lazy(() =>
  import("./load-ttml").then((m) => ({ default: m.LoadTtml })),
);

// Lyssna roles whose uploads skip review; only these get "Submit to Lyssna" in Load TTML.
const PUBLISHING_ROLES = ["uploader", "reviewer", "moderator", "admin"];
import type { BulkLyric } from "./bulk-ttml";
const TtmlCreator = lazy(() =>
  import("./ttml-creator").then((m) => ({ default: m.TtmlCreator })),
);
import { dismissDraft, draftPreview, onDraftDismissed } from "./ttml-working";
import {
  clearTemporaryLoad,
  markTemporaryLoad,
  reviewerSettings,
} from "./ttml-reviewer";
import {
  MODERATOR_ROLES,
  canMarkInstrumental,
  canReview,
  reviewQueue,
} from "./review-api";
import { libraryTree, type LibraryEntry } from "./library-tree";
import {
  entryAdded,
  entryRecency,
  sortLibrary,
  type LibraryFacts,
  type Recency,
} from "./library-recents";
import { LibrarySortMenu } from "./library-sort-menu";
import {
  loadRecentSearches,
  rememberSearch,
  saveRecentSearches,
  type RecentSearch,
} from "./recent-searches";
import { SOLOIST_DEVICE } from "./soloist-settings";
import { SoloistSetup, type SoloistReason } from "./soloist-setup";
import { creatorTransport } from "./creator-player";
import type { SearchEntry } from "./search-results";
import { ServiceSwitch } from "./service-switch";
import type { ProviderId } from "./types";

const SOLOIST_BOOT_LIMIT = 90_000;
/** Lyrics use Inter unless the user picks a lyrics font. */
/** Inputs that take no typing, so Space still toggles playback. */
const NON_TEXT_INPUTS = new Set([
  "range",
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "color",
  "file",
]);

/** Whether a key event belongs to typing rather than the app's shortcuts. */
const isTextInput = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (!!target.closest('textarea,select,[contenteditable="true"]') ||
    (target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type)));

type Center = "browse" | "lyrics" | "profile" | "ttml" | "wrapped";
const LAYOUT_BEFORE_TTML = "lyssna.layout-before-ttml";
// A history entry opened from the lyrics view; Back returns to the lyrics.
const FROM_LYRICS = "lyrics>";
type EntityMenu = {
  kind: "playlist" | "album" | "artist" | "liked" | "episode";
  id: string;
  name: string;
  playable?: boolean;
  x: number;
  y: number;
};
const windowHandle = () => getCurrentWindow();
/** How long the lyrics take to slide away when full screen closes. */
const FULLSCREEN_EXIT_MS = 450;
/** Fit menus using their rendered size, including newly added actions. */
const keepOnScreen = (menu: HTMLElement | null, x: number, y: number) => {
  if (!menu) return;
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
};
/** Spotify-style total length: "1 hr 42 min" or "38 min 12 sec". */
const longDuration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)} hr ${minutes % 60} min`
    : `${minutes} min ${Math.floor(ms / 1000) % 60} sec`;
};
/** Exact [song count, length] per list, kept so revisits show it at once. */
const listDurations = new Map<string, [number, number]>();

/** The Jam to show: `next`, unless it is an older view of the same Jam,
 * as a reply sent before Spotify's latest change report can be. */
const newerJam = (shown: Jam | null, next: Jam | null) =>
  shown &&
  next &&
  shown.session_id === next.session_id &&
  next.timestamp < shown.timestamp
    ? shown
    : next;

function routeToContextUri(route: string): string {
  for (const kind of ["playlist", "album", "artist"] as const) {
    const prefix = `${kind}:ytm:`;
    if (route.startsWith(prefix)) {
      return `ytm:${kind}:${route.slice(prefix.length)}`;
    }
  }
  return `spotify:${route}`;
}

const EMPTY_FACTS: AppState["facts"] = {};

function splitRoute(route: string): [string, string] {
  const idx = route.indexOf(":");
  return idx < 0 ? [route, ""] : [route.slice(0, idx), route.slice(idx + 1)];
}

function entityIdFromUri(uri: string | undefined): string {
  if (!uri) return "";
  const parts = uri.split(":");
  if (parts[0] === "ytm" && parts.length >= 3)
    return `ytm:${parts.slice(2).join(":")}`;
  return parts[2] ?? "";
}

function isOwnedPlaylist(playlist: Playlist, state: AppState): boolean {
  if (playlist.owner.id === state.profile?.id) return true;
  return Boolean(
    state.connected_providers?.some(
      (p) =>
        p.state === "connected" &&
        p.profile?.id &&
        p.profile.id === playlist.owner.id,
    ),
  );
}

function App({ dataReset }: { dataReset?: Promise<boolean> }) {
  const [djRequest, setDJRequest] = useState(false);
  const [entityMenu, setEntityMenu] = useState<EntityMenu | null>(null);
  const [rawState, dispatch] = useReducer(reducer, emptyState);
  const rawStateRef = useRef(rawState);
  rawStateRef.current = rawState;
  const songVideo = useSongVideo(rawState);
  const songVideoUrl = songVideo.video?.url;
  const songVideoClock = songVideo.clock;
  const songVideoRevision = songVideo.revision;
  const songVideoDuration =
    songVideoClock?.durationMs || songVideo.video?.duration_ms || 0;
  const songVideoLyricShift = songVideo.lyricShiftMs;
  // In video mode a Spotify song shows its music video, uses its duration and
  // native audio clock, and shifts lyrics to YouTube Music's offset.
  const state = useMemo(() => {
    if (!songVideoUrl) return withVideoSetting(rawState);
    const item =
      rawState.playback.item && songVideoDuration > 0
        ? { ...rawState.playback.item, duration_ms: songVideoDuration }
        : rawState.playback.item;
    const playback = songVideoClock
      ? {
          ...rawState.playback,
          item,
          is_playing: songVideoClock.playing,
          progress_ms: songVideoClock.positionMs,
        }
      : item !== rawState.playback.item
        ? { ...rawState.playback, item }
        : rawState.playback;
    const settings = songVideoLyricShift
      ? {
          ...rawState.settings,
          lyric_offset_ms:
            (rawState.settings.lyric_offset_ms ?? 0) + songVideoLyricShift,
        }
      : rawState.settings;
    return {
      ...rawState,
      canvas_url: songVideoUrl,
      playback,
      observed_at: songVideoClock
        ? songVideoClock.observedAt
        : rawState.observed_at,
      clock_revision: rawState.clock_revision + songVideoRevision,
      settings,
    };
  }, [
    rawState,
    songVideoUrl,
    songVideoClock,
    songVideoRevision,
    songVideoDuration,
    songVideoLyricShift,
  ]);
  useEffect(() => setDJRequest(false), [state.profile?.id, state.native_ready]);
  const [center, setCenter] = useState<Center>("browse");
  const centerRef = useRef(center);
  centerRef.current = center;
  const [canvasInLyrics, setCanvasInLyrics] = useState(false);
  const plus = state.settings.spotify_plus ?? {};
  const editablePlaylists = state.playlists.filter(
    (playlist) => isOwnedPlaylist(playlist, state) || playlist.collaborative,
  );
  const copyText = (text: string, done: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => notify(done))
      .catch(() => notify("Could not copy that.", true));
  const copyIsrc = async (track: Track) => {
    try {
      const isrc = await rpc<string | null>("track_isrc", { track });
      if (isrc) copyText(isrc, "ISRC copied.");
      else notify("No ISRC available for this song.", true);
    } catch {
      notify("Couldn't look up the ISRC.", true);
    }
  };
  // Like Spotify, the window title names the playing song so external
  // tools can read it.
  const windowTitle =
    state.profile && state.playback.is_playing && state.playback.item
      ? `${state.playback.item.name} - ${state.playback.item.artists
          .map((artist) => artist.name)
          .join(", ")}`
      : "Lyssna";
  useEffect(() => {
    document.title = windowTitle;
    void windowHandle()
      .setTitle(windowTitle)
      .catch(() => {});
  }, [windowTitle]);
  // The profile on screen, and the profiles visited before it for Back.
  const [profileView, setProfileView] = useState<{
    user: string;
    hint?: Profile;
    section?: string;
  }>();
  const profileTrail = useRef<
    { user: string; hint?: Profile; section?: string }[]
  >([]);
  // Another account never sees the previous one's profile trail.
  useEffect(() => {
    profileTrail.current = [];
    setProfileView(undefined);
    setCenter((current) => (current === "profile" ? "browse" : current));
  }, [state.profile?.id]);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  // A suggestion's song menu borrows focus; the suggestions stay open and
  // get it back once the menu closes.
  const menuFromSearch = useRef(false);
  const [suggestionsClosed, setSuggestionsClosed] = useState(false);
  const suggestionKeys = useRef<SuggestionKeys>(null);
  const [recentSearches, setRecentSearches] = useState<RecentSearch[]>([]);
  const [libraryQuery, setLibraryQuery] = useState("");
  // No chip by default: Your Library lists everything, as in Spotify.
  const [libraryFilter, setLibraryFilter] = useState("");
  const [collectionReload, setCollectionReload] = useState(0);
  // Saved albums and followed artists, shown unless a playlist chip is on.
  const [savedCollection, setSavedCollection] = useState<{
    albums: Album[];
    artists: Artist[];
    recency: Recency;
  } | null>(null);
  // The Spotify folders opened in Your Library, outermost first.
  const [folderPath, setFolderPath] = useState<string[]>([]);
  // Where a press on the empty top bar began, until it becomes a drag.
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  // Now playing stays open or closed across restarts.
  const sidebar = state.settings.now_playing_open !== false;
  const setSidebar = (open: boolean) =>
    updateSettings({ now_playing_open: open });
  // The right panel shows Now playing, the queue or, for reviewers, review.
  const [panel, setPanel] = useState<"now" | "queue" | "review" | "whats-new">(
    "now",
  );
  // The Spotify Jam this computer is in, shown above the queue.
  const [jam, setJam] = useState<Jam | null>(null);
  const [jamInvite, setJamInvite] = useState(false);
  // Join a Jam from a link made by Spotify or Lyssna.
  const joinJam = (link: string) =>
    rpc<Jam>("jam", { action: "join", link: link.trim() })
      .then((joined) => {
        setJam(joined);
        setJamInvite(false);
        setPanel("queue");
        setSidebar(true);
        const host = joined.members.find(
          (member) => member.id === joined.owner_id,
        );
        notify(
          host
            ? `You joined ${host.display_name || host.username}'s Jam.`
            : "You joined the Jam.",
        );
      })
      .catch((error) => notify(String(error), true));
  const joinJamRef = useRef(joinJam);
  joinJamRef.current = joinJam;
  // Pasting a Jam link anywhere joins it.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text") ?? "";
      if (!isJamLink(text)) return;
      event.preventDefault();
      void joinJamRef.current(text);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);
  // Find a Jam already running after sign-in, then follow guests joining and
  // leaving while one is on.
  const jamOn = !!jam;
  useEffect(() => {
    if (!state.profile || !state.native_ready) {
      setJam(null);
      return;
    }
    let live = true;
    const check = () =>
      rpc<Jam | null>("jam", { action: "current" })
        .then((current) => live && setJam((shown) => newerJam(shown, current)))
        .catch(() => {});
    if (!jamOn) {
      void check();
      return () => {
        live = false;
      };
    }
    const timer = window.setInterval(check, 5000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [state.profile?.id, state.native_ready, jamOn]);
  // Spotify reports guests joining and leaving and the Jam ending at once,
  // without waiting for the next check.
  const jamRevision = state.jam_revision ?? 0;
  useEffect(() => {
    if (!jamRevision || !state.profile || !state.native_ready) return;
    // The report names who is in the Jam now, as Spotify's app shows it;
    // asking again fills in the rest.
    const report = state.jam_report;
    if (report)
      setJam((shown) =>
        shown && shown.session_id === report.session_id
          ? newerJam(shown, {
              ...shown,
              owner_id: report.owner_id || shown.owner_id,
              is_owner: report.is_owner,
              members: report.members,
              timestamp: report.timestamp,
            })
          : shown,
      );
    let live = true;
    rpc<Jam | null>("jam", { action: "current" })
      .then((current) => live && setJam((shown) => newerJam(shown, current)))
      .catch(() => {});
    return () => {
      live = false;
    };
    // Only a new report asks again; sign-in changes are covered above.
  }, [jamRevision]);
  const toggleQueue = () => {
    if (sidebar && panel === "queue") setPanel("now");
    else {
      setPanel("queue");
      setSidebar(true);
    }
  };
  const workspaceRef = useRef<HTMLDivElement>(null);
  const savedRight = state.settings.now_playing_width;
  const savedLeft = state.settings.library_width;
  const rightWidth = savedRight ? Math.max(300, Math.min(520, savedRight)) : 360;
  const leftWidth = savedLeft ? Math.max(250, Math.min(480, savedLeft)) : null;
  const [target, setTarget] = useState("native");
  const [deviceMenu, setDeviceMenu] = useState(false);
  /** A move to another device that Spotify has yet to confirm. */
  const [moving, setMoving] = useState<{ from: string; to: string } | null>(
    null,
  );
  // At launch, the client waits for Soloist so the first Play has a player
  // to go to. Only once: a later Soloist restart leaves the client usable.
  const [soloistBooted, setSoloistBooted] = useState(false);
  const soloistBooting =
    !soloistBooted &&
    !!state.profile &&
    !!state.settings.soloist &&
    (!state.soloist ||
      state.soloist.state === "starting" ||
      state.soloist.state === "installing");
  useEffect(() => {
    if (!state.profile) return;
    if (!soloistBooting) {
      setSoloistBooted(true);
      return;
    }
    const timer = setTimeout(() => setSoloistBooted(true), SOLOIST_BOOT_LIMIT);
    return () => clearTimeout(timer);
  }, [state.profile, soloistBooting]);
  // Controls follow the device Spotify reports active, so a failed
  // transfer does not leave them aimed at an unreachable speaker.
  // The device list can lag a handoff from a phone; playback moving to
  // this computer wins, or seeks go to the phone that gave it up.
  const here =
    (!!state.local_device_name &&
      isThisComputer(state, state.playback.device)) ||
    state.playback.device.id === "ytm";
  const playingHere = here && state.playback.is_playing;
  useEffect(() => {
    if (here) setTarget("native");
  }, [here]);
  useEffect(() => {
    const active = state.devices.find((device) => device.is_active);
    if (!active || playingHere) return;
    setTarget(
      isThisComputer(state, active) || !active.id ? "native" : active.id,
    );
  }, [state.devices, state.local_device_name, state.local_device_id]);
  useEffect(() => {
    if (!moving) return;
    const timer = setTimeout(() => setMoving(null), 8000);
    return () => clearTimeout(timer);
  }, [moving]);
  const activeDevice =
    playingHere || (here && moving?.to === "native")
      ? "native"
      : state.devices.find((device) => device.is_active)?.id;
  useEffect(() => {
    if (!moving) return;
    if (activeDevice === moving.to) setDeviceMenu(false);
    setMoving(null);
  }, [state.devices, activeDevice]);
  useEffect(() => {
    if (!deviceMenu) return;
    // Clicking anywhere outside the device popup closes it. The Devices
    // button toggles it itself, so it is left out here.
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (
        !target?.closest('.device-menu, [title="Devices"], .playing-elsewhere')
      )
        setDeviceMenu(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [deviceMenu]);
  const [picker, setPicker] = useState<{
    tracks: Track[];
    x: number;
    y: number;
  } | null>(null);
  const [folderDialog, setFolderDialog] = useState(false);
  const [folderMenu, setFolderMenu] = useState<{
    folder: FolderRef;
    x: number;
    y: number;
  } | null>(null);
  const [folderPicker, setFolderPicker] = useState<{
    playlist: string;
    x: number;
    y: number;
  } | null>(null);
  const folderPlaylist = state.playlists.find(
    (playlist) => playlist.id === folderPicker?.playlist,
  );
  const [renameFolder, setRenameFolder] = useState<{
    folder: FolderRef;
    name: string;
  } | null>(null);
  const [deleteFolder, setDeleteFolder] = useState<FolderRef | null>(null);
  const [duplicate, setDuplicate] = useState<{
    playlist: Playlist;
    tracks: Track[];
  } | null>(null);
  const [holding, setHolding] = useState<{ key: string; ids: Set<string> }>();
  const [editDialog, setEditDialog] = useState<{
    playlist: Playlist;
    name: string;
    description: string;
    /** New cover as a JPEG data URL, once the user picks one. */
    cover?: string;
  } | null>(null);
  // Covers just saved, shown at once while Spotify takes a few seconds.
  const [coverPreviews, setCoverPreviews] = useState<Record<string, string>>(
    {},
  );
  // Row being dragged and where it would land, for playlist reordering.
  const dragRow = useRef<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [removeDialog, setRemoveDialog] = useState<{
    id: string;
    name: string;
    own: boolean;
  } | null>(null);
  const [folderName, setFolderName] = useState("");
  useEffect(() => {
    setEntityMenu(null);
    setFolderDialog(false);
    setFolderMenu(null);
    setRenameFolder(null);
    setFolderPicker(null);
    setDeleteFolder(null);
  }, [state.profile?.id]);
  // Songs highlighted in the list, as in Spotify: click, Ctrl/Cmd-click and
  // Shift-click select, and nothing counts them.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectAnchor = useRef<number | null>(null);
  const [songMenu, setSongMenu] = useState<{
    track: Track;
    /** The selected songs, when the menu opened on a multi-song selection. */
    tracks?: Track[];
    /** Opened on a song in the queue that can be taken out of it. */
    removable?: boolean;
    fromList?: boolean;
    x: number;
    y: number;
  } | null>(null);
  const editableRef = useRef<string[]>([]);
  const wrappedPlaylists = useMemo(
    () =>
      new Map(
        state.playlists.map((playlist) => [
          playlist.name,
          { id: playlist.id, image: playlist.images[0]?.url },
        ]),
      ),
    [state.playlists],
  );
  editableRef.current = state.playlists
    .filter(
      (playlist) =>
        playlist.owner.id === state.profile?.id || playlist.collaborative,
    )
    .map((playlist) => playlist.id);
  useEffect(() => {
    if (!songMenu) return;
    const uris = (songMenu.tracks ?? [songMenu.track])
      .map((track) => track.uri)
      .filter((uri) => uri.startsWith("spotify:track:"));
    if (!uris.length || !editableRef.current.length) return;
    let live = true;
    rpc<string[]>("playlists_holding", {
      playlists: editableRef.current,
      uris,
    })
      .then((ids) => {
        if (live) setHolding({ key: uris.join(), ids: new Set(ids) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [songMenu]);
  const [immersive, setImmersive] = useState(false);
  // Cinema mode: the same view filling Lyssna's window, not the screen.
  const [windowed, setWindowed] = useState(false);
  const fullscreenBusy = useRef(false);
  const [albumFilter, setAlbumFilter] = useState("all");
  const [allAlbums, setAllAlbums] = useState(false);
  const [popularMore, setPopularMore] = useState(false);
  const [coverView, setCoverView] = useState(false);
  // The TTML Creator swaps the player bar for its waveform bar, unless asked
  // to show the player bar instead.
  // The creator works in the player bar, like the Spicetify plugin; only
  // its spectrogram needs a bar of its own.
  const [creatorWave, setCreatorWave] = useState<HTMLElement | null>(null);
  const [creatorSpeed, setCreatorSpeed] = useState<HTMLElement | null>(null);
  const [creatorExtras, setCreatorExtras] = useState<HTMLElement | null>(null);
  const [creatorPlay, setCreatorPlay] = useState<HTMLElement | null>(null);
  const closeCoverView = useCallback(() => setCoverView(false), []);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [ttmlOpen, setTtmlOpen] = useState<false | "load" | "database">(false);
  const [timingMenu, setTimingMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const ytmTimingUri =
    (state.playback.item?.uri.startsWith("ytm:") || !!songVideo.video) &&
    state.lyrics?.source === "lyssna" &&
    state.lyrics.song_id
      ? state.playback.item?.uri
      : undefined;
  // undefined while checking, null when signed out of Lyssna.
  const [lyssnaRole, setLyssnaRole] = useState<string | null | undefined>();
  const reviewer = canReview(lyssnaRole);
  const [lyssnaTier, setLyssnaTier] = useState(0);
  const marksInstrumental = canMarkInstrumental(lyssnaRole, lyssnaTier);
  const [waitingIds, setWaitingIds] = useState<string[]>([]);
  const ignoredReview = useSyncExternalStore(
    ignoredReviews.subscribe,
    ignoredReviews.all,
  );
  const reviewWaiting = waitingIds.filter((id) => !ignoredReview[id]).length;
  const unreadNotices = useNotifications().unread;
  const unseenReleases = useUnseenReleases();
  const releaseAccount = state.native_ready ? state.profile?.id : undefined;
  useEffect(() => {
    if (releaseAccount) return watchReleases();
  }, [releaseAccount]);
  const lyssnaNews = [
    reviewWaiting && `${reviewWaiting} waiting for review`,
    unreadNotices && `${unreadNotices} unread`,
  ]
    .filter(Boolean)
    .join(", ");
  const [reviewCheck, setReviewCheck] = useState(0);
  // Checking again doesn't close the sidebar, only signing out does.
  const lyssnaMember = useRef(lyssnaRole);
  if (lyssnaRole !== undefined) lyssnaMember.current = lyssnaRole;
  const lyssnaOut = lyssnaRole === null;
  useEffect(() => {
    if (lyssnaOut && panel === "review") setPanel("now");
  }, [lyssnaOut, panel]);
  const reviewing = sidebar && panel === "review" && !!lyssnaMember.current;
  const reviewingRef = useRef(reviewing);
  // Lyssna and What's New both stay beside the TTML Creator.
  reviewingRef.current = reviewing || (sidebar && panel === "whats-new");
  // Closing review puts the right panel back as it was before review opened.
  const beforeReview = useRef<{ open: boolean; panel: "now" | "queue" }>({
    open: false,
    panel: "now",
  });
  const whatsNewOpen = sidebar && panel === "whats-new";
  useEffect(() => watchActingAs(), []);
  const acting = useActingAs();
  useEffect(() => startNotifications(), []);
  useEffect(() => startLyssnaPlaylists(), []);
  const spotifyAccount =
    (state.connected_providers?.some(
      (provider) => provider.id === "spotify" && provider.state === "connected",
    ) ?? true)
      ? state.profile?.id
      : undefined;
  useEffect(
    () => setSpotifyLibrary(spotifyAccount, state.playlists),
    [spotifyAccount, state.playlists],
  );
  // Only opening or closing the right panel morphs. Swapping what an open
  // panel shows applies at once: mid-transition its glass has no backdrop
  // to blur, so it flashed as a grey box with the page showing through.
  const changeSide = (update: () => void, staysOpen: boolean) =>
    staysOpen
      ? update()
      : slideSidePanel(!sidebar, update, state.settings.reduce_motion);
  const toggleSide = (kind: "review" | "whats-new") => {
    const closing = kind === "review" ? reviewing : whatsNewOpen;
    changeSide(
      () => {
        if (closing) {
          setPanel(beforeReview.current.panel);
          if (!beforeReview.current.open) setSidebar(false);
        } else {
          if (!sidebar || panel === "now" || panel === "queue")
            beforeReview.current = {
              open: sidebar,
              panel: sidebar && panel === "queue" ? "queue" : "now",
            };
          setPanel(kind);
          setSidebar(true);
        }
      },
      closing ? beforeReview.current.open : sidebar,
    );
  };
  // Lyssna sends reviewers no notice of new submissions, so the app counts
  // the queue itself every few minutes.
  useEffect(() => {
    let live = true;
    const check = () => {
      if (document.hidden) return;
      void rpc<{ id?: string; role: string; tier?: number } | null>(
        "lyssna_account",
      )
        .then((account) => {
          if (!live) return;
          setLyssnaRole(account?.role ?? null);
          setLyssnaTier(account?.tier ?? 0);
          if (!account || !canReview(account.role)) return setWaitingIds([]);
          return Promise.all([
            reviewQueue("priority", 200),
            reviewQueue("backlog", 200),
          ]).then(
            ([priority, backlog]) =>
              live &&
              setWaitingIds(
                [...(priority ?? []), ...(backlog ?? [])]
                  .filter(
                    (item) => !account.id || item.submitter_id !== account.id,
                  )
                  .map((item) => item.id),
              ),
          );
        })
        .catch(() => {});
    };
    check();
    const timer = setInterval(check, 5 * 60_000);
    // Signing in happens in the Settings window, and roles change on
    // lyssna.org, so check again whenever either could have happened.
    const stop = subscribe((event) => {
      if (event.type === "lyssna_account") check();
    });
    window.addEventListener("focus", check);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", check);
      void stop.then((unlisten) => unlisten());
    };
  }, [reviewCheck]);
  useEffect(() => {
    if (!ttmlOpen) return;
    let live = true;
    setLyssnaRole(undefined);
    void rpc<{ role: string; tier?: number } | null>("lyssna_account").then(
      (account) => {
        if (!live) return;
        setLyssnaRole(account?.role ?? null);
        setLyssnaTier(account?.tier ?? 0);
      },
      () => live && setLyssnaRole(null),
    );
    return () => {
      live = false;
    };
  }, [ttmlOpen]);
  // A draft edited in the TTML Creator shows on the Lyrics page behind it.
  const [draftDismissed, setDraftDismissed] = useState(0);
  // Approval drops the draft from outside App, so the published lyrics show.
  useEffect(
    () => onDraftDismissed(() => setDraftDismissed((count) => count + 1)),
    [],
  );
  const playingUri = state.playback.item?.uri;
  const draftLyrics = useMemo(
    () => (center === "lyrics" ? draftPreview(playingUri) : null),
    [center, playingUri, draftDismissed],
  );
  const lyricsSource = (draftLyrics ?? state.lyrics)?.source;
  const [reviewerOverride, setReviewerOverride] = useState<boolean>();
  useEffect(
    () => setReviewerOverride(undefined),
    [playingUri, state.settings.ttml_reviewer],
  );
  const draftReviewer = draftLyrics
    ? (reviewerOverride ?? (state.settings.ttml_reviewer ?? "off") !== "off")
    : undefined;
  const lyricsSettings = useMemo(
    () =>
      reviewerSettings(
        state.settings,
        playingUri,
        lyricsSource,
        !!draftLyrics,
        draftReviewer,
      ),
    [state.settings, playingUri, lyricsSource, draftLyrics, draftReviewer],
  );
  const draftSettings = useMemo(
    () => reviewerSettings(state.settings, playingUri, undefined, true),
    [state.settings, playingUri],
  );
  // The Lyssna settings window and the tab it opened on.
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [animatorPanel, setAnimatorPanel] = useState(false);
  // Manage enters full screen only for tuning; closing leaves it again
  // unless full screen was already on.
  const animatorFullscreen = useRef(false);
  useEffect(() => setSettingsTab(null), [state.profile?.id]);
  const [about, setAbout] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Let WebView2 drop its caches once the user rests after browsing.
  useEffect(
    () => startIdleTrim(() => void rpc("trim_memory").catch(() => {})),
    [],
  );
  const [aboutPhoto, setAboutPhoto] = useState(0);
  // The artist header has scrolled away; show the compact sticky bar.
  const [heroGone, setHeroGone] = useState(false);
  const heroRef = useRef<HTMLElement>(null);
  const [songSearch, setSongSearch] = useState(false);
  const [songQuery, setSongQuery] = useState(""),
    [songAge, setSongAge] = useState(""),
    [songLength, setSongLength] = useState("");
  // Each page remembers its own sort across restarts, like Spotify.
  const songSort = state.settings.song_sorts?.[state.route] ?? "order";
  // Random reshuffles every launch, when a page is opened and when picked
  // again. Coming back to a page with Back keeps its order.
  const shuffleSeeds = useRef(new Map<string, number>());
  const [, reshuffled] = useState(0);
  let shuffleSeed = shuffleSeeds.current.get(state.route);
  if (shuffleSeed === undefined) {
    shuffleSeed = Math.random() * 2 ** 32;
    shuffleSeeds.current.set(state.route, shuffleSeed);
  }
  const setSongSort = (sort: string) => {
    if (sort === "random") {
      shuffleSeeds.current.delete(state.route);
      reshuffled((count) => count + 1);
    }
    const song_sorts = { ...state.settings.song_sorts };
    if (sort === "order") delete song_sorts[state.route];
    else song_sorts[state.route] = sort;
    updateSettings({ song_sorts });
  };
  useEffect(() => {
    setSongSearch(false);
    setSongQuery("");
    setSongAge("");
    setSongLength("");
  }, [state.route]);
  const generation = useRef(0),
    bootRoute = useRef("home"),
    loadedAccount = useRef(""),
    history = useRef<string[]>([]),
    future = useRef<string[]>([]),
    routeRef = useRef("home"),
    stateRef = useRef(state),
    fileInput = useRef<HTMLInputElement>(null),
    searchInput = useRef<HTMLInputElement>(null),
    mainScroll = useRef<HTMLDivElement>(null),
    pageScroll = useRef(0),
    trackTable = useRef<HTMLDivElement>(null),
    // Liked Songs started from the sidebar plays once its songs arrive.
    likedPlay = useRef(false),
    pageSentinel = useRef<HTMLDivElement>(null),
    pendingPage = useRef<string>("");
  stateRef.current = state;
  const fonts = useAppFonts(state.settings);
  routeRef.current = state.route;
  const notify = useCallback(
    (message: string, error = false, lively = false) =>
      dispatch({ type: "notice", message, error, lively }),
    [],
  );
  useEffect(() => {
    void dataReset?.then((done) =>
      done
        ? notify("All Lyssna data was reset.")
        : notify("Some Lyssna data could not be deleted. Try again.", true),
    );
  }, [dataReset, notify]);
  // Reviewers reach the creator's Review panel even with the creator off.
  useEffect(() => {
    if (center === "ttml" && !state.settings.ttml_creator && !reviewer)
      setCenter("lyrics");
  }, [center, state.settings.ttml_creator, reviewer]);
  const setSpeed = useCallback(async (rate: number) => {
    const percent = await rpc<number>("playback_speed", {
      percent: Math.round(rate * 100),
    });
    dispatch({ type: "playback_rate", rate: percent / 100 });
  }, []);
  const djReminder = useMemo(
    () =>
      createDJReminder({
        getItem: (key) => window.localStorage.getItem(key),
        setItem: (key, value) => window.localStorage.setItem(key, value),
      }),
    [],
  );
  useEffect(() => {
    if (state.narrating && state.profile && djReminder(state.profile.id))
      notify("Hold the DJ button to ask for music.");
  }, [state.narrating, state.profile, djReminder, notify]);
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
  const [soloistSetup, setSoloistSetup] = useState<{
    reason: SoloistReason;
    mandatory: boolean;
  } | null>(null);
  const [soloistSupported, setSoloistSupported] = useState(true);
  useEffect(() => {
    void rpc<boolean>("soloist_supported").then(
      (value) => setSoloistSupported(value !== false),
      () => undefined,
    );
  }, []);
  useEffect(() => {
    if (state.soloist_prompt)
      setSoloistSetup({ reason: "refused", mandatory: true });
  }, [state.soloist_prompt]);
  // Free accounts can't play in Lyssna's own player, so the guide opens
  // until Soloist is set up, picking up where an earlier launch left off.
  const freeAsked = useRef(false);
  useEffect(() => {
    if (!state.free_account || !soloistSupported || freeAsked.current) return;
    const step = state.soloist?.state;
    if (
      state.settings.soloist &&
      step !== "needs_key" &&
      step !== "needs_pairing"
    )
      return;
    freeAsked.current = true;
    setSoloistSetup({ reason: "free", mandatory: true });
  }, [
    state.free_account,
    state.settings.soloist,
    state.soloist?.state,
    soloistSupported,
  ]);
  const loadAccounts = useCallback(() => rpc<Profile[]>("saved_accounts"), []);
  const removeAccount = useCallback(
    (id: string) =>
      rpc("remove_account", { id }).then(
        () => undefined,
        (error) => {
          notify(String(error), true);
          throw error;
        },
      ),
    [notify],
  );
  const [nightlyCommit, setNightlyCommit] = useState<string | null>(null);
  const [linkSignal, setLinkSignal] = useState(0);
  const followingNightly = state.settings.update_channel === "nightly";
  // Builds started from Settings show their progress in the Nightly dialog.
  const installingNightly =
    state.nightly?.running && state.nightly.mode === "install";
  const [firstBuildOpen, setFirstBuildOpen] = useState(false);
  const [checkingNightly, setCheckingNightly] = useState(false);
  useEffect(() => {
    void rpc<{ commit: string | null }>("nightly_status")
      .then((status) => setNightlyCommit(status?.commit ?? null))
      .catch(() => setNightlyCommit(null));
  }, []);
  const checkNightly = useCallback(async () => {
    setCheckingNightly(true);
    const found = await call<string>("nightly_check");
    setCheckingNightly(false);
    if (found === "current") notify("You're on the latest Nightly.");
    else if (found === "available" || found === "building" || found === "ready")
      window.dispatchEvent(new Event("lyssna:show-update"));
    else if (found) notify(found);
  }, [call, notify]);
  const navigate = useCallback(
    (key: string, push = true) => {
      if (!stateRef.current.profile) return;
      // Opening a page shuffles Random anew; Back and Forward keep it.
      if (push) shuffleSeeds.current.delete(key);
      if (push && routeRef.current !== key) {
        if (centerRef.current === "lyrics")
          history.current.push(FROM_LYRICS + routeRef.current);
        else if (!(
          routeRef.current.startsWith("search:") && key.startsWith("search:")
        ))
          history.current.push(routeRef.current);
        future.current = [];
      }
      setCenter("browse");
      setAlbumFilter("all");
      setAllAlbums(false);
      setPopularMore(false);
      setCoverView(false);
      setSongMenu(null);
      setSelected(new Set());
      selectAnchor.current = null;
      const next = ++generation.current;
      const hint = stateRef.current.home?.sections
        .flatMap((section) => section.items)
        .find((item) => item.route === key);
      if (hint && (key.startsWith("artist:") || key.startsWith("album:")))
        dispatch({
          type: "info_prefetch",
          info: {
            key,
            title: hint.name,
            subtitle: hint.subtitle,
            images: hint.images,
            albums: [],
          },
        });
      openedAt.current = { key, at: performance.now() };
      dispatch({ type: "navigate", key, generation: next });
      pageScroll.current = 0;
      mainScroll.current?.scrollTo({ top: 0 });
      void call("browse", {
        key,
        generation: next,
        offset: 0,
        browse: shownService(stateRef.current),
      });
    },
    [call],
  );
  const navigateRef = useRef(navigate);
  /** When the open page was clicked, for the diagnostics log. */
  const openedAt = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    const opened = openedAt.current;
    if (!opened || opened.key !== state.route || !state.tracks.length) return;
    openedAt.current = null;
    const songs = state.tracks.length;
    // After the list is painted.
    requestAnimationFrame(() =>
      setTimeout(
        () =>
          void rpc("page_shown", {
            kind: opened.key,
            songs,
            ms: Math.round(performance.now() - opened.at),
          }).catch(() => {}),
      ),
    );
  }, [state.route, state.tracks]);
  /** A song a `lyssna://` link named, to select once its album lists it. */
  const linkedSong = useRef<string | null>(null);
  navigateRef.current = navigate;
  // Songs found in Local Files folders, for Your Library's row.
  const [localCount, setLocalCount] = useState(0);
  const downloads = useDownloads(!!state.profile);
  const hasProfile = !!state.profile;
  useEffect(() => {
    if (!hasProfile) return;
    rpc<number>("local_files_count").then(
      (count) => setLocalCount(count ?? 0),
      () => undefined,
    );
  }, [hasProfile]);
  useEffect(() => {
    let disposed = false,
      unlisten: (() => void) | undefined;
    void (async () => {
      let bootstrapped = false;
      const pending: AppEvent[] = [];
      const receive = (event: AppEvent) => {
        if (event.type === "window_activity") {
          setWindowActivity(event);
          return;
        }
        if (event.type === "window_moved") {
          setWindowPosition(event.x, event.y);
          return;
        }
        // Listen on a creator's profile plays the song here.
        // On YouTube Music it plays that service's copy of the recording
        // rather than switching back to Spotify.
        if (event.type === "play_uri") {
          if (
            shownService(stateRef.current) !== "youtube_music" ||
            event.uri.startsWith("ytm:")
          ) {
            playRef.current?.({ command: "play", uri: event.uri });
            return;
          }
          void rpc<Track>("ytm_match_spotify", { uri: event.uri })
            .then(({ uri }) => playRef.current?.({ command: "play", uri }))
            .catch((problem) => notify(String(problem), true));
          return;
        }
        // A `lyssna://` link: taken below once signed in and ready.
        if (event.type === "link") {
          setLinkSignal((count) => count + 1);
          return;
        }
        // A folder scan finished: count the row and refresh the open page.
        if (event.type === "local_files") {
          setLocalCount(event.count);
          if (routeRef.current === "local") navigateRef.current("local", false);
          return;
        }
        if (event.type === "canvas_prefetch") preloadCanvas(event.url);
        // Upcoming artists' About photos, decoded before their songs start.
        if (event.type === "artist_about")
          void preloadImage(
            event.about.gallery_image || event.about.image || undefined,
          );
        if (event.type === "session")
          void preloadImage(imageOf(event.profile.images));
        if (event.type === "browse_info" || event.type === "info_prefetch") {
          void preloadImage(imageOf(event.info.images));
          void preloadImage(event.info.overview?.header_image);
        }
        if (event.type === "native_position") {
          const cur = rawStateRef.current;
          if (
            event.playing === undefined &&
            !event.seeked &&
            !cur.pending &&
            cur.playback.is_playing &&
            event.uri === cur.playback.item?.uri
          ) {
            publishLivePosition({
              uri: event.uri,
              position_ms: event.position_ms,
              observed_at:
                typeof event.observed_at === "number" &&
                Number.isFinite(event.observed_at)
                  ? event.observed_at
                  : Date.now(),
            });
            return;
          }
          clearLivePosition();
        } else if (event.type === "playback") {
          clearLivePosition();
        }
        dispatch(event);
      };
      try {
        unlisten = await subscribe((event) => {
          if (disposed) return;
          if (!bootstrapped) {
            pending.push(event);
            return;
          }
          receive(event);
        });
        const snapshot = await rpc<Snapshot>("bootstrap");
        void preloadImage(imageOf(snapshot.profile?.images));
        void preloadImage(snapshot.browse_info?.overview?.header_image);
        if (!disposed) {
          generation.current = snapshot.generation;
          bootRoute.current = snapshot.route || "home";
          setQuery(
            snapshot.route.startsWith("search:") ? snapshot.route.slice(7) : "",
          );
          dispatch({ type: "bootstrap", snapshot });
          bootstrapped = true;
          pending.splice(0).forEach(receive);
        }
      } catch (error) {
        if (!disposed)
          notify(`Cannot connect to desktop services: ${String(error)}`, true);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [notify]);
  useEffect(() => {
    if (state.profile && loadedAccount.current !== state.profile.id) {
      loadedAccount.current = state.profile.id;
      navigate(bootRoute.current, false);
      void call("refresh");
    }
    if (!state.profile) loadedAccount.current = "";
  }, [state.profile, navigate, call]);
  useEffect(() => {
    if (state.toast) {
      const timer = setTimeout(() => dispatch({ type: "toast_clear" }), 6000);
      return () => clearTimeout(timer);
    }
  }, [state.toast]);
  const updateSettings = useCallback(
    (changes: Partial<Settings>) => {
      if (!rawStateRef.current.booted) return;
      const previous = rawStateRef.current.settings;
      const settings = { ...previous, ...changes };
      rawStateRef.current = { ...rawStateRef.current, settings };
      stateRef.current = { ...stateRef.current, settings };
      dispatch({ type: "settings", settings });
      void rpc("save_settings", { settings }).catch((error) => {
        // Revert rejected settings so one invalid field cannot poison later saves.
        rawStateRef.current = { ...rawStateRef.current, settings: previous };
        stateRef.current = { ...stateRef.current, settings: previous };
        dispatch({ type: "settings", settings: previous });
        notify(String(error), true);
      });
    },
    [notify],
  );
  const applyCloud = useRef(updateSettings);
  applyCloud.current = updateSettings;
  useEffect(
    () =>
      startCloudSettings(
        () =>
          rawStateRef.current.booted ? rawStateRef.current.settings : undefined,
        (changed) => applyCloud.current(changed),
      ),
    [],
  );
  useEffect(() => settingsChanged(), [state.settings, state.booted]);
  const pinnedEffects = usePinnedEffects(state.settings, updateSettings);
  const sourcePicker = useSourcePicker(
    state.playback.item?.uri,
    state.settings.lyrics_source_order,
    notify,
  );
  // The TTML Creator takes the room of Now playing and a full library, and
  // gives back whatever layout was there before it opened. That layout is
  // kept on disk too, since closing the app inside the Creator never leaves it.
  const layoutBeforeTtml = useRef<Partial<Settings> | null>(null);
  useEffect(() => {
    if (!state.booted) return;
    const kept = () => {
      try {
        return JSON.parse(
          localStorage.getItem(LAYOUT_BEFORE_TTML) ?? "null",
        ) as Partial<Settings> | null;
      } catch {
        return null;
      }
    };
    const keep = (layout: Partial<Settings> | null) => {
      try {
        if (layout)
          localStorage.setItem(LAYOUT_BEFORE_TTML, JSON.stringify(layout));
        else localStorage.removeItem(LAYOUT_BEFORE_TTML);
      } catch {
        // The layout still comes back within this session.
      }
    };
    const settings = stateRef.current.settings;
    if (center === "ttml" && !layoutBeforeTtml.current) {
      layoutBeforeTtml.current = kept() ?? {
        now_playing_open: settings.now_playing_open !== false,
        compact_library: !!settings.compact_library,
      };
      keep(layoutBeforeTtml.current);
      // An open review stays beside the submission it loads.
      updateSettings({
        now_playing_open: reviewingRef.current,
        compact_library: true,
      });
    } else if (center !== "ttml") {
      const before = layoutBeforeTtml.current ?? kept();
      if (!before) return;
      updateSettings(
        reviewingRef.current ? { ...before, now_playing_open: true } : before,
      );
      layoutBeforeTtml.current = null;
      keep(null);
    }
  }, [center, updateSettings, state.booted]);
  // Styles that differ between animator presets key off the root.
  useEffect(() => {
    setFrameCap(
      state.settings.animation_fps_cap_enabled
        ? (state.settings.animation_fps_cap ?? 60)
        : 0,
    );
  }, [
    state.settings.animation_fps_cap_enabled,
    state.settings.animation_fps_cap,
  ]);
  useEffect(() => {
    setBackgroundFrameCap(state.settings.background_fps_cap === true);
  }, [state.settings.background_fps_cap]);
  useBackgroundBrightness(state.settings.lyrics_background_brightness);
  const animatorPreset = presetOf(state.settings.lyrics_animator);
  useEffect(() => {
    document.documentElement.dataset.animator = animatorPreset;
  }, [animatorPreset]);
  const browsing =
    state.route === "browse" || state.route.startsWith("browse:");
  const theme = state.settings.theme ?? "dark";
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useAppZoom(
    state.settings.ui_zoom_percent ?? DEFAULT_ZOOM,
    (percent) => updateSettings({ ui_zoom_percent: percent }),
    notify,
  );
  const togglePin = useCallback(
    (playlist: Playlist) => {
      try {
        const current = stateRef.current;
        if (!current.profile) return;
        updateSettings(
          saveAccountOrder(
            current,
            togglePlaylistPin(accountOrder(current), playlist),
          ),
        );
      } catch (error) {
        notify(
          error instanceof Error ? error.message : "Could not pin playlist",
          true,
        );
      }
    },
    [notify, updateSettings],
  );
  const toggleLocalFilesPin = useCallback(() => {
    try {
      const current = stateRef.current;
      if (!current.profile) return;
      updateSettings(
        saveAccountOrder(current, toggleLocalPin(accountOrder(current))),
      );
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "Could not pin Local Files",
        true,
      );
    }
  }, [notify, updateSettings]);
  const songMenuElement = useRef<HTMLDivElement>(null);
  const entityMenuElement = useRef<HTMLDivElement>(null);
  const [privacy, setPrivacy] = useState<Record<string, PlaylistPrivacy>>({});
  const ownPlaylistId = (id: string | undefined) =>
    id &&
    !id.startsWith("ytm:") &&
    state.playlists.some(
      (item) => item.id === id && isOwnedPlaylist(item, state),
    )
      ? id
      : undefined;
  const ownMenuPlaylist =
    entityMenu?.kind === "playlist" ? ownPlaylistId(entityMenu.id) : undefined;
  const ownPagePlaylist = state.route.startsWith("playlist:")
    ? ownPlaylistId(state.route.slice("playlist:".length))
    : undefined;
  const loadPrivacy = useCallback(
    (id: string) =>
      rpc<PlaylistPrivacy>("playlist_privacy", { id })
        .then((now) => setPrivacy((known) => ({ ...known, [id]: now })))
        .catch(() => {}),
    [],
  );
  // Read as the page opens, so its ⋯ menu shows every item at once.
  useEffect(() => {
    if (ownPagePlaylist) void loadPrivacy(ownPagePlaylist);
  }, [ownPagePlaylist, loadPrivacy]);
  useEffect(() => {
    if (ownMenuPlaylist) void loadPrivacy(ownMenuPlaylist);
  }, [ownMenuPlaylist, loadPrivacy]);
  // A menu whose privacy is not known yet waits briefly rather than growing.
  const [privacyWait, setPrivacyWait] = useState(false);
  useLayoutEffect(() => {
    if (!ownMenuPlaylist) return;
    setPrivacyWait(true);
    const timer = setTimeout(() => setPrivacyWait(false), 400);
    return () => clearTimeout(timer);
  }, [entityMenu, ownMenuPlaylist]);
  const menuWaiting =
    !!ownMenuPlaylist && privacyWait && !privacy[ownMenuPlaylist];
  const changePrivacy = (
    command: "set_playlist_private" | "set_playlist_on_profile",
    id: string,
    args: Record<string, boolean>,
    done: string,
  ) =>
    rpc<PlaylistPrivacy>(command, { id, ...args })
      .then((now) => {
        setPrivacy((known) => ({ ...known, [id]: now }));
        notify(done);
      })
      .catch((error) => notify(String(error), true));
  useEffect(() => {
    if (songMenu || entityMenu || !menuFromSearch.current) return;
    menuFromSearch.current = false;
    searchInput.current?.focus();
  }, [songMenu, entityMenu]);
  useLayoutEffect(() => {
    if (!entityMenu && !songMenu) return;
    const position = () => {
      if (songMenu)
        keepOnScreen(songMenuElement.current, songMenu.x, songMenu.y);
      if (entityMenu)
        keepOnScreen(entityMenuElement.current, entityMenu.x, entityMenu.y);
    };
    position();
    document.querySelector<HTMLButtonElement>(".song-menu button")?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setEntityMenu(null);
        setSongMenu(null);
      }
    };
    window.addEventListener("resize", position);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("keydown", close);
    };
  }, [entityMenu, songMenu, menuWaiting]);
  const ytmConnected = Boolean(
    state.connected_providers?.some(
      (p) => p.id === "youtube_music" && p.state === "connected",
    ),
  );
  const spotifyProviderConnected = Boolean(
    state.connected_providers?.some(
      (p) => p.id === "spotify" && p.state === "connected",
    ),
  );
  const anyProviderReady = state.native_ready || ytmConnected;
  const toggleIntent = useRef<ToggleIntent | undefined>(undefined);
  const refreshHome = useCallback(
    (overrideService?: ProviderId) => {
      const current = stateRef.current;
      const ready =
        current.native_ready ||
        Boolean(
          current.connected_providers?.some(
            (p) => p.id === "youtube_music" && p.state === "connected",
          ),
        );
      if (!current.profile || !ready) return;
      const timezone =
        Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const shown = overrideService ?? shownService(current);
      void call("home", { timezone, browse: shown });
      // The other service's Home loads too, so the switch shows it at once.
      const both =
        (current.connected_providers?.filter((p) => p.state === "connected")
          .length ?? 0) >= 2;
      const other = shown === "spotify" ? "youtube_music" : "spotify";
      if (both && current.home_cache?.[other]?.account !== current.profile.id)
        void call("home", { timezone, browse: other });
    },
    [call],
  );
  useEffect(() => {
    if (
      state.profile &&
      anyProviderReady &&
      center === "browse" &&
      state.route === "home"
    )
      refreshHome();
    // Home refreshes on entry and return, as Spotify's does; skipping songs
    // while it is open no longer reloads its shelves.
  }, [
    state.profile?.id,
    state.native_ready,
    anyProviderReady,
    ytmConnected,
    // Spotify's Home is asked for only once Spotify itself reports connected,
    // which can come after playback is ready.
    spotifyProviderConnected,
    // Podcast shelves come and go with their setting.
    state.settings.ytm_podcasts,
    center,
    state.route,
    refreshHome,
  ]);
  // Custom animator tuning sits beside full screen lyrics; Settings and the
  // Cinema window both open it.
  const manageAnimator = useRef(() => {});
  // The Cinema window hands over what lives here: opening a page, importing
  // lyrics and settings. The main window comes forward to show it.
  useEffect(() => {
    let disposed = false,
      unlisten: (() => void) | undefined;
    void listen<CinemaRequest>("cinema-request", ({ payload }) => {
      const window = windowHandle();
      void window.unminimize().then(() => window.setFocus());
      if (payload.kind === "route") navigate(payload.route);
      else if (payload.kind === "import") setTtmlOpen("load");
      else if (payload.kind === "create") {
        if (!stateRef.current.settings.ttml_creator)
          updateSettings({ ttml_creator: true });
        setCenter("ttml");
      } else if (payload.kind === "database") setTtmlOpen("database");
      else if (payload.kind === "animator") manageAnimator.current();
      else
        setSettingsTab(
          lastSettingsTab(
            stateRef.current.settings.settings_remember_place !== false,
          ),
        );
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigate]);
  const metadataKeys = useMemo(
    () =>
      [
        ...new Set([
          ...(state.playback.item?.artists.flatMap((artist) =>
            artist.id ? [`artist:${artist.id}`] : [],
          ) || []),
          ...(state.playback.item?.album.id
            ? [`album:${state.playback.item.album.id}`]
            : []),
          ...state.tracks
            .slice(0, 8)
            .flatMap((track) =>
              track.artists.flatMap((artist) =>
                artist.id ? [`artist:${artist.id}`] : [],
              ),
            ),
          ...(state.home?.account === state.profile?.id
            ? state.home?.sections.flatMap((section) =>
                section.items
                  .filter(
                    (item) => item.kind === "artist" || item.kind === "album",
                  )
                  .map((item) => item.route),
              ) || []
            : []),
        ]),
      ].slice(0, 8),
    [state.playback.item?.uri, state.tracks, state.home, state.profile?.id],
  );
  const metadataSignature = metadataKeys.join("|");
  // Featured Home albums show a saved mark; ask for their status.
  const featuredAlbums = (state.home?.sections ?? [])
    .filter(
      (section) =>
        section.items.length === 1 && section.items[0].kind === "album",
    )
    .map((section) => section.items[0].uri)
    .join("|");
  useEffect(() => {
    if (state.profile && state.native_ready && featuredAlbums)
      void rpc("saved_status", { uris: featuredAlbums.split("|") }).catch(
        () => {},
      );
  }, [state.profile?.id, state.native_ready, featuredAlbums]);
  useEffect(() => {
    if (state.profile && state.native_ready && metadataKeys.length)
      void rpc("prefetch_metadata", { keys: metadataKeys }).catch(() => {});
  }, [state.profile?.id, state.native_ready, metadataSignature]);
  const playRequests = useRef(0);
  const play = useCallback(
    (request: PlayerRequest) => {
      if (!["volume", "shuffle", "repeat"].includes(request.command))
        playRequests.current++;
      if (creatorTransport.current?.handle(request)) return;
      if (controlSongVideo(request)) return;
      if (request.command === "volume") volumeDuck.noticed();
      // The native side takes whole milliseconds; seek bars and the
      // interpolated song clock report fractions.
      if (request.positionMs !== undefined)
        request = {
          ...request,
          positionMs: Math.max(0, Math.round(request.positionMs)),
        };
      const current = stateRef.current,
        item = playlistForManualPlay(current, request);
      if (item && current.profile)
        updateSettings(
          saveAccountOrder(
            current,
            recordManualPlay(accountOrder(current), item),
          ),
        );
      if (
        current.profile &&
        current.route === "local" &&
        request.command === "play_uris"
      )
        updateSettings(
          saveAccountOrder(
            current,
            recordPlayed(accountOrder(current), LOCAL_FILES, Date.now()),
          ),
        );
      if (
        request.command === "pause" ||
        (request.command === "play" && !request.uri)
      )
        toggleIntent.current = {
          wanted: request.command === "play",
          at: performance.now(),
        };
      if (request.track)
        dispatch({ type: "play_requested", track: request.track });
      if (request.command === "dj") dispatch({ type: "dj_requested" });
      rpc("player", { request, target }).catch((error) => {
        if (request.track) dispatch({ type: "play_failed" });
        dispatch({
          type: "notice",
          message: String(error),
          error: true,
          stalled: true,
        });
      });
    },
    [target, updateSettings],
  );
  /** Plays a song whose list is still loading, unless something else is
   *  asked for first. */
  const playQueued = useCallback(
    async (track: Track, loading: Promise<SongQueue | undefined>) => {
      if (!playable(track)) return;
      const request = ++playRequests.current;
      dispatch({ type: "play_requested", track });
      const queue = await loading;
      if (playRequests.current !== request) return;
      if (queue) play({ command: "play_uris", ...queue, track });
      else dispatch({ type: "play_failed" });
    },
    [play],
  );
  const playRef = useRef(play);
  playRef.current = play;
  const volumeKnown = state.playback.device.volume_percent !== undefined;
  useEffect(() => {
    if (!volumeKnown) return;
    volumeDuck.recover({
      read: () => stateRef.current.playback.device.volume_percent ?? 0,
      send: (volume) => playRef.current({ command: "volume", volume }),
    });
  }, [volumeKnown]);
  // Never leave the play button spinning forever if a remote/Soloist start is dropped silently.
  const pendingAt = state.pending?.at;
  useEffect(() => {
    if (pendingAt === undefined) return;
    const wait = Math.max(0, 8500 - (Date.now() - pendingAt));
    const timer = setTimeout(() => dispatch({ type: "play_failed" }), wait);
    return () => clearTimeout(timer);
  }, [pendingAt]);
  // Restarted by an update mid-song: carry on from where it stopped. Asked
  // as soon as the song is restored; the player starts it the moment it
  // connects rather than waiting for the app to say it is ready.
  const restoredUri = state.playback.item?.uri;
  useEffect(() => {
    if (!state.profile || !restoredUri) return;
    rpc<boolean>("resume_after_restart")
      .then((resume) => {
        if (resume) playRef.current({ command: "play" });
      })
      .catch(() => {});
  }, [state.profile?.id, restoredUri]);
  // A card already knows its name and picture: show them at once while
  // Spotify sends the rest of the page (about half a second for artists).
  const openCard = useCallback(
    (route: string, item?: HomeItem) => {
      const [kind, id] = splitRoute(route);
      if (
        item &&
        id &&
        (kind === "artist" || kind === "album") &&
        !stateRef.current.pages[route]?.info?.title
      )
        dispatch({
          type: "info_prefetch",
          info: {
            key: route,
            title: item.name,
            subtitle: kind === "artist" ? "Artist" : item.subtitle,
            images: item.images,
            albums: [],
            ...(kind === "artist"
              ? {
                  artist: {
                    id,
                    uri: item.uri,
                    name: item.name,
                    images: item.images,
                  },
                }
              : {}),
          },
        });
      navigate(route);
    },
    [navigate],
  );
  const homeNavigate = useCallback(
    (route: string, item?: HomeItem) =>
      route === "playlist:37i9dQZF1EYkqdzj48dyYq"
        ? play({ command: "dj" })
        : openCard(route, item),
    [openCard, play],
  );
  const homePlay = useCallback(
    (item: HomeItem) => {
      if (!item.playable) return;
      if (item.route === "liked") navigate("liked");
      else
        play(
          item.uri === "spotify:playlist:37i9dQZF1EYkqdzj48dyYq"
            ? { command: "dj" }
            : { command: "play_home", context: item.uri },
        );
    },
    [navigate, play],
  );
  const startDJ = useCallback(() => play({ command: "dj" }), [play]);
  const [hasWrapped, setHasWrapped] = useState(false);
  useEffect(() => {
    setHasWrapped(false);
    const account = state.profile?.id;
    if (!account || !state.native_ready) return;
    let live = true;
    let timer = 0;
    const check = (wait: number) =>
      loadWrapped(account).then(
        (wrapped) => live && setHasWrapped(wrapped.stories.length > 0),
        () => {
          if (live)
            timer = window.setTimeout(
              () => void check(Math.min(wait * 2, 600_000)),
              wait,
            );
        },
      );
    void check(30_000);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [state.profile?.id, state.native_ready]);
  // A song played on its own, like one under review, has nothing after it and
  // sits paused at its end; Play there would only reach the end again.
  const resume = useCallback(() => {
    const { is_playing, item, progress_ms } = stateRef.current.playback;
    const duration = item?.duration_ms ?? 0;
    if (!is_playing && duration > 5000 && (progress_ms ?? 0) >= duration - 1500)
      play({ command: "seek", positionMs: 0 });
    play({ command: "play" });
  }, [play]);
  const toggle = useCallback(() => {
    if (creatorTransport.current) {
      creatorTransport.current.toggle();
      return;
    }
    const intent = nextToggle(
      stateRef.current.playback.is_playing,
      toggleIntent.current,
      performance.now(),
    );
    if (intent.wanted) resume();
    else play({ command: "pause" });
  }, [play, resume]);
  useEffect(() => {
    if (!state.dj_pending) return;
    const timer = setTimeout(
      () => dispatch({ type: "dj_pending_expired" }),
      5000,
    );
    return () => clearTimeout(timer);
  }, [state.dj_pending]);
  // Taskbar buttons, media keys and the Windows media flyout.
  useEffect(() => {
    let unlisten: (() => void) | undefined,
      disposed = false;
    void subscribe((event) => {
      if (event.type !== "media_control" || !stateRef.current.profile) return;
      if (event.action === "toggle") toggle();
      else if (event.action === "seek") {
        if (event.position_ms != null)
          play({ command: "seek", positionMs: event.position_ms });
      } else play({ command: event.action });
    }).then((stop) => (disposed ? stop() : (unlisten = stop)));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [toggle, play]);
  const item = state.playback.item;
  useEffect(() => {
    void rpc("media_state", {
      state: {
        title: state.narrating ? "DJ" : (item?.name ?? ""),
        artists: item?.artists.map((artist) => artist.name).join(", ") ?? "",
        album: item?.album.name ?? "",
        cover: item?.album.images?.[0]?.url ?? "",
        durationMs: item?.duration_ms ?? 0,
        positionMs: Math.round(state.playback.progress_ms ?? 0),
        playing: state.playback.is_playing,
        loaded: !!item,
      },
    }).catch(() => {});
  }, [
    item?.uri,
    state.narrating,
    state.playback.is_playing,
    state.clock_revision,
  ]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      // Only typing keeps Space and Escape; a focused button or slider still
      // leaves Space for play and pause.
      const editing = isTextInput(event.target);
      if (
        (event.ctrlKey || event.metaKey) &&
        ["k", "l"].includes(event.key.toLowerCase())
      ) {
        event.preventDefault();
        searchInput.current?.focus();
        return;
      }
      // F5 is the one refresh, as in a browser: the library and the open
      // page, picking up changes from other devices.
      if (event.key === "F5") {
        event.preventDefault();
        if (!stateRef.current.profile) return;
        void call("refresh");
        setCollectionReload((count) => count + 1);
        if (stateRef.current.route === "home") refreshHome();
        else navigate(stateRef.current.route, false);
        return;
      }
      if (!stateRef.current.profile || editing) return;
      if (event.code === "Space") {
        // Space always plays or pauses, even on a focused button.
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle();
      }
      // An open popover inside a dialog closes itself first.
      if (
        event.key === "Escape" &&
        document.querySelector("[data-owns-escape]")
      )
        return;
      if (event.key === "Escape") {
        setSongMenu(null);
        setDeviceMenu(false);
        setPicker(null);
        setFolderDialog(false);
        setRemoveDialog(null);
        setEditDialog(null);
        setTtmlOpen(false);
        setFolderMenu(null);
        setRenameFolder(null);
        setAboutOpen(false);
        setFolderPicker(null);
        setDeleteFolder(null);
      }
    };
    // A focused button activates on Space keyup; cancel that so Space never
    // also presses whatever button was clicked last.
    const keyup = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.code === "Space" &&
        !target?.closest("dialog[open]") &&
        !target?.closest('textarea,select,[contenteditable="true"]') &&
        !(
          target instanceof HTMLInputElement &&
          !NON_TEXT_INPUTS.has(target.type)
        )
      )
        event.preventDefault();
    };
    // A mouse click must not leave the button focused, or Space and Enter
    // would press it again; Space is only for play and pause. Runs after
    // React's handlers, and skips buttons that moved focus elsewhere.
    const click = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        'button,[role="button"],[role="menuitem"],[role="tab"],[role="option"],summary',
      );
      if (
        event.detail > 0 &&
        button &&
        !button.closest("dialog[open]") &&
        document.activeElement === button
      )
        button.blur();
    };
    document.addEventListener("click", click);
    // Capture so no other handler can see or stop Space first.
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      document.removeEventListener("click", click);
    };
  }, [toggle, call, navigate, refreshHome]);
  const prefetchOn = useCallback(
    (key: string) => ({
      onMouseEnter: () => {
        const current = stateRef.current;
        if (
          current.profile &&
          key !== current.route &&
          !current.pages[key]?.tracks
        )
          prefetchPage(key);
      },
      onMouseLeave: cancelPrefetch,
    }),
    [],
  );
  const openArtist = useCallback(
    (artist: Artist) => {
      const id = artist.id || entityIdFromUri(artist.uri);
      if (id) {
        const known =
          stateRef.current.details.artists.find(
            (item) => item.id === id && item.images?.length,
          ) || artist;
        dispatch({
          type: "info_prefetch",
          info: {
            key: `artist:${id}`,
            title: artist.name,
            subtitle: "Artist",
            images: known.images || [],
            artist: known,
            albums: [],
          },
        });
        navigate(`artist:${id}`);
      } else setQuery(artist.name);
    },
    [navigate],
  );
  const openAlbum = useCallback(
    (album: Album) => {
      const id = album.id || entityIdFromUri(album.uri);
      if (id) navigate(`album:${id}`);
      else {
        const current = stateRef.current,
          track = [current.playback.item, ...current.tracks].find(
            (track) => track?.album === album,
          );
        if (track)
          void call("resolve_album", { uri: track.uri }).then((value) => {
            const resolved = value as Album | undefined;
            const resolvedId = resolved?.id || entityIdFromUri(resolved?.uri);
            if (resolvedId) navigate(`album:${resolvedId}`);
            else if (
              track.artists[0] &&
              (track.artists[0].id || entityIdFromUri(track.artists[0].uri))
            )
              openArtist(track.artists[0]);
            else if (album.name || track.name)
              setQuery(album.name || track.name);
          });
        else if (album.name) setQuery(album.name);
      }
    },
    [navigate, call, openArtist],
  );
  const follow = useCallback(
    (artist: Artist) => {
      if (!artist.id) return;
      const isYtm =
        artist.id.startsWith("ytm:") || Boolean(artist.uri?.startsWith("ytm:"));
      if (!isYtm && !stateRef.current.can_follow) {
        setSettingsTab("General");
        notify(
          "Enable artist following by updating Spotify permissions in Settings.",
        );
        return;
      }
      const uri = artist.uri || routeToContextUri(`artist:${artist.id}`);
      void call("save_item", { uri, saved: !stateRef.current.saved[uri] });
    },
    [call, notify],
  );
  const save = useCallback(
    (track: Track) => {
      const saved = !stateRef.current.saved[track.uri];
      // Apply at once; the worker reports the old state back on failure.
      dispatch({ type: "saved", uri: track.uri, saved });
      void call("save_item", { uri: track.uri, saved });
    },
    [call],
  );
  const openEditDialog = useCallback((playlist: Playlist) => {
    const current = stateRef.current;
    setEditDialog({
      playlist,
      name: playlist.name,
      description:
        current.browse_info?.key === `playlist:${playlist.id}`
          ? current.browse_info.subtitle
          : "",
    });
  }, []);
  const moveInPlaylist = useCallback(
    (from: number, to: number) => {
      const current = stateRef.current,
        playlist = current.playlists.find(
          (item) => `playlist:${item.id}` === current.route,
        ),
        track = current.tracks[from];
      if (!playlist || !track || from === to) return;
      dispatch({ type: "track_moved", key: current.route, from, to });
      void call("move_playlist_song", {
        playlist,
        from,
        uri: track.uri,
        to,
      });
    },
    [call],
  );
  const removeFromPlaylist = useCallback(
    (track: Track) => {
      const current = stateRef.current,
        playlist = current.playlists.find(
          (item) => `playlist:${item.id}` === current.route,
        ),
        index = current.tracks.indexOf(track);
      if (!playlist || index < 0) return;
      dispatch({ type: "track_removed", key: current.route, index });
      void call("remove_from_playlist", { playlist, index, uri: track.uri });
    },
    [call],
  );
  const submitToLyssna = async (file: File, track: Track) => {
    if (file.size > 2_000_000) {
      notify("Lyric file exceeds 2 MB", true);
      return;
    }
    try {
      const result = await rpc<{
        song_title: string;
        kind: "new" | "edit";
        status: string;
      }>("lyssna_submit", {
        ttml: await file.text(),
        track,
        authoredAt: file.lastModified
          ? new Date(file.lastModified).toISOString()
          : undefined,
        // A file built on the Apple Music lyrics showing now is an edit of them, credited to Apple.
        appleOriginal:
          stateRef.current.lyrics_uri === track.uri
            ? stateRef.current.lyrics?.apple_original
            : undefined,
      });
      setTtmlOpen(false);
      notify(
        result.status === "approved"
          ? `${result.song_title} is live on Lyssna.`
          : `${result.kind === "edit" ? "Your edit to " : ""}${result.song_title} is waiting for review on Lyssna.`,
      );
    } catch (error) {
      notify(String(error), true);
    }
  };
  const importFile = async (file: File, mode: LoadMode = "persistent") => {
    if (file.size > 2_000_000) {
      notify("Lyric file exceeds 2 MB", true);
      return;
    }
    const sent = await rpc("import_lyrics", {
      filename: file.name,
      contents: await file.text(),
      mode,
    }).then(
      () => true,
      (error) => {
        notify(String(error), true);
        return false;
      },
    );
    if (!sent) return;
    if (mode === "persistent") clearTemporaryLoad(state.playback.item?.uri);
    else markTemporaryLoad(state.playback.item?.uri);
    setTtmlOpen(false);
    notify(
      mode === "persistent"
        ? "Lyrics saved for this song."
        : mode === "session"
          ? "Lyrics applied until Lyssna restarts."
          : "Lyrics applied until they reload.",
    );
  };
  const listSavedLyrics = useCallback(
    () => rpc<SavedLyrics[]>("saved_lyrics"),
    [],
  );
  const back = () => {
    const previous =
      center === "profile" ? profileTrail.current.pop() : undefined;
    if (previous) {
      setProfileView(previous);
      return;
    }
    if (center !== "browse") {
      setCenter("browse");
      return;
    }
    const key = history.current.pop();
    if (!key) return;
    future.current.push(state.route);
    if (key.startsWith(FROM_LYRICS)) {
      const route = key.slice(FROM_LYRICS.length);
      if (route !== state.route) navigate(route, false);
      setCenter("lyrics");
    } else navigate(key, false);
  };
  const forward = () => {
    const key = future.current.pop();
    if (key) {
      history.current.push(
        center === "lyrics" ? FROM_LYRICS + state.route : state.route,
      );
      navigate(key, false);
    }
  };
  // Spotify's "⋯" menu. Edit actions act on the field that had focus.
  const edit = (command: string) => () => document.execCommand(command);
  const zoomBy = (step: number) =>
    updateSettings({
      ui_zoom_percent: Math.min(
        200,
        Math.max(75, (state.settings.ui_zoom_percent ?? DEFAULT_ZOOM) + step),
      ),
    });
  const songPosition = () => {
    const live = livePosition();
    const useLive =
      !!live &&
      live.uri === state.playback.item?.uri &&
      live.observed_at > state.observed_at;
    const progress = useLive
      ? live.position_ms
      : (state.playback.progress_ms ?? 0);
    const observed = useLive ? live.observed_at : state.observed_at;
    return progress + (state.playback.is_playing ? Date.now() - observed : 0);
  };
  const volume = state.playback.device.volume_percent ?? 100;
  const signedIn = !!state.profile;
  const menuGroups: AppMenuGroup[] = [
    {
      label: "File",
      items: [
        {
          label: "New playlist",
          disabled: !signedIn,
          onSelect: () =>
            void call("create_playlist", {
              name: `My Playlist #${
                state.playlists.filter(
                  (playlist) => playlist.owner.id === state.profile?.id,
                ).length + 1
              }`,
              tracks: [],
            }),
        },
        {
          label: "New playlist folder",
          disabled: !signedIn,
          onSelect: () => setFolderDialog(true),
        },
        {
          label: "Log out",
          divider: true,
          disabled: !signedIn,
          onSelect: () => void call("sign_out"),
        },
        { label: "Exit", onSelect: () => void rpc("quit_app").catch(() => {}) },
      ],
    },
    {
      label: "Edit",
      items: [
        { label: "Undo", shortcut: `${MODIFIER}+Z`, onSelect: edit("undo") },
        {
          label: "Redo",
          shortcut: IS_MAC ? "Cmd+Shift+Z" : "Ctrl+Y",
          onSelect: edit("redo"),
        },
        {
          label: "Cut",
          shortcut: `${MODIFIER}+X`,
          divider: true,
          onSelect: edit("cut"),
        },
        { label: "Copy", shortcut: `${MODIFIER}+C`, onSelect: edit("copy") },
        {
          label: "Paste",
          shortcut: `${MODIFIER}+V`,
          onSelect: () =>
            void navigator.clipboard
              .readText()
              .then((text) => document.execCommand("insertText", false, text))
              .catch(() => notify("Clipboard is unavailable.", true)),
        },
        { label: "Delete", shortcut: "Del", onSelect: edit("delete") },
        {
          label: "Select all",
          shortcut: `${MODIFIER}+A`,
          onSelect: edit("selectAll"),
        },
        {
          label: "Search",
          shortcut: `${MODIFIER}+K`,
          divider: true,
          onSelect: () => searchInput.current?.focus(),
        },
        {
          label: "Settings",
          onSelect: () =>
            setSettingsTab(
              lastSettingsTab(state.settings.settings_remember_place !== false),
            ),
        },
      ],
    },
    {
      label: "View",
      items: [
        {
          label: "Zoom in",
          shortcut: `${MODIFIER}+=`,
          onSelect: () => zoomBy(10),
        },
        {
          label: "Zoom out",
          shortcut: `${MODIFIER}+-`,
          onSelect: () => zoomBy(-10),
        },
        {
          label: "Reset zoom",
          shortcut: `${MODIFIER}+0`,
          onSelect: () => updateSettings({ ui_zoom_percent: DEFAULT_ZOOM }),
        },
        {
          label: state.settings.compact_library
            ? "Expand Your Library"
            : "Compact Your Library",
          divider: true,
          onSelect: () =>
            updateSettings({
              compact_library: !state.settings.compact_library,
            }),
        },
        {
          label: sidebar ? "Hide Now playing view" : "Show Now playing view",
          onSelect: () => {
            setSidebar(!sidebar);
            setPanel("now");
          },
        },
        {
          label: center === "lyrics" ? "Hide lyrics" : "Lyrics",
          disabled: !signedIn,
          onSelect: () => setCenter(center === "lyrics" ? "browse" : "lyrics"),
        },
        { label: "Queue", disabled: !signedIn, onSelect: toggleQueue },
        {
          label: "Full screen",
          shortcut: "F11",
          onSelect: () => void fullscreen(),
        },
        {
          label: "Cinema mode",
          shortcut: "Shift+F11",
          disabled: !signedIn,
          onSelect: () => void fullscreen(undefined, "cinema"),
        },
      ],
    },
    {
      label: "Playback",
      items: [
        {
          label: state.playback.is_playing ? "Pause" : "Play",
          shortcut: "Space",
          disabled: !signedIn,
          onSelect: toggle,
        },
        {
          label: "Next",
          disabled: !signedIn,
          onSelect: () => play({ command: "next" }),
        },
        {
          label: "Previous",
          disabled: !signedIn,
          onSelect: () => play({ command: "previous" }),
        },
        {
          label: "Seek forward",
          divider: true,
          disabled: !state.playback.item,
          onSelect: () =>
            play({ command: "seek", positionMs: songPosition() + 10_000 }),
        },
        {
          label: "Seek backward",
          disabled: !state.playback.item,
          onSelect: () =>
            play({
              command: "seek",
              positionMs: Math.max(0, songPosition() - 10_000),
            }),
        },
        {
          label: state.playback.shuffle_state ? "Shuffle off" : "Shuffle",
          divider: true,
          disabled: !signedIn,
          onSelect: () =>
            play({
              command: "shuffle",
              enabled: !state.playback.shuffle_state,
            }),
        },
        {
          label:
            state.playback.repeat_state === "track"
              ? "Repeat off"
              : state.playback.repeat_state === "context"
                ? "Repeat one"
                : "Repeat",
          disabled: !signedIn,
          onSelect: () =>
            play({
              command: "repeat",
              repeat:
                state.playback.repeat_state === "off" ||
                !state.playback.repeat_state
                  ? "context"
                  : state.playback.repeat_state === "context"
                    ? "track"
                    : "off",
            }),
        },
        {
          label: "Volume up",
          divider: true,
          disabled: !signedIn,
          onSelect: () =>
            play({ command: "volume", volume: Math.min(100, volume + 10) }),
        },
        {
          label: "Volume down",
          disabled: !signedIn,
          onSelect: () =>
            play({ command: "volume", volume: Math.max(0, volume - 10) }),
        },
      ],
    },
    {
      label: "Help",
      items: [
        {
          label: "About Lyssna",
          onSelect: () => setAbout(true),
        },
        {
          label: "Check for updates",
          disabled: IS_MAC,
          onSelect: () => void call("app_update", { action: "check" }),
        },
        {
          label: "Keyboard shortcuts",
          shortcut: `${MODIFIER}+/`,
          onSelect: () => setShortcutsOpen(true),
        },
      ],
    },
  ];
  const nativeMenuReady = useMacMenu(menuGroups, (message) =>
    notify(message, true),
  );
  const fullscreen = async (
    force?: boolean,
    mode: FullscreenMode = "display",
  ) => {
    if (fullscreenBusy.current) return;
    fullscreenBusy.current = true;
    // Animate closing full screen: the lyrics slide down out of view first.
    let leaving: HTMLElement | null = null;
    try {
      const current =
        immersive && windowed
          ? "cinema"
          : (await windowHandle().isFullscreen())
            ? "display"
            : undefined;
      const next = (force ?? current !== mode) ? mode : undefined;
      leaving =
        !next &&
        state.settings.fullscreen_animate_close &&
        !state.settings.reduce_motion
          ? document.querySelector<HTMLElement>(".immersive .lyrics-page")
          : null;
      if (leaving) {
        leaving.classList.add("fullscreen-exit");
        await new Promise((resolve) => setTimeout(resolve, FULLSCREEN_EXIT_MS));
      }
      // The backend leaves and restores maximized without the window
      // shrinking to its restore size on the way.
      if (next === "display" || current !== "cinema")
        await rpc("window_fullscreen", { enabled: next === "display" });
      setImmersive(!!next);
      setWindowed(next === "cinema");
      if (next) setCenter("lyrics");
    } catch (error) {
      notify(String(error), true);
    } finally {
      leaving?.classList.remove("fullscreen-exit");
      fullscreenBusy.current = false;
    }
  };
  const restoredView = useRef(__LYSSNA_WEB__);
  const signedInView = sessionScreen(state) === "client";
  useEffect(() => {
    if (!signedInView || restoredView.current) return;
    restoredView.current = true;
    const { lyrics, fullscreen: mode } = readViewSession();
    if (!lyrics || centerRef.current !== "browse") return;
    setCenter("lyrics");
    if (mode && state.settings.fullscreen_remember_state && !document.hidden)
      void Promise.all([
        windowHandle().isMinimized(),
        windowHandle().isVisible(),
      ]).then(
        ([minimized, visible]) => {
          if (!minimized && visible !== false) void fullscreen(true, mode);
        },
        () => {},
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedInView]);
  useEffect(() => {
    if (__LYSSNA_WEB__ || !signedInView || !restoredView.current) return;
    saveViewSession({
      lyrics: center === "lyrics",
      fullscreen: immersive ? (windowed ? "cinema" : "display") : undefined,
    });
  }, [signedInView, center, immersive, windowed]);
  manageAnimator.current = () => {
    setAnimatorPanel(true);
    animatorFullscreen.current = !immersive;
    if (!immersive) void fullscreen(true);
    else setCenter("lyrics");
  };
  useEffect(() => {
    void windowHandle()
      .isFullscreen()
      .then((value) => setImmersive(!!value));
  }, []);
  // The website's full screen is only the Lyrics page, so leaving that page
  // leaves it too, and the creator gets its player bar back.
  useEffect(() => {
    if (__LYSSNA_WEB__ && immersive && center !== "lyrics")
      void fullscreen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center, immersive]);
  const closeAnimatorPanel = () => {
    setAnimatorPanel(false);
    if (animatorFullscreen.current) void fullscreen(false);
    animatorFullscreen.current = false;
  };
  useEffect(() => {
    // Escape Key Function: Exit fully also leaves the lyrics page, in or
    // out of full screen, unless a dialog, menu or text field has Escape.
    // Checked while capturing, before a dialog's own Escape removes it.
    const exitFully = !!state.settings.lyrics_escape_exits;
    const toCinema =
      !!state.settings.lyrics_escape_to_cinema && !exitFully && !__LYSSNA_WEB__;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "F12" && state.settings.developer_mode) {
        event.preventDefault();
        void call("open_devtools");
        return;
      }
      const pressedF =
        !!state.settings.fullscreen_f_shortcut &&
        event.key.toLowerCase() === "f" &&
        !(event.ctrlKey || event.altKey || event.metaKey || event.repeat) &&
        // The Creator has its own keys.
        center !== "ttml" &&
        !isTextInput(event.target) &&
        !document.querySelector('dialog[open], [role="dialog"], [role="menu"]');
      if (
        pressedF ||
        event.key === "F11" ||
        (event.key === "Escape" && immersive)
      ) {
        event.preventDefault();
        if (event.key === "Escape" && toCinema) {
          // Held down, Escape would pass straight through Cinema.
          if (!event.repeat) void fullscreen(!windowed, "cinema");
          return;
        }
        void fullscreen(
          event.key === "Escape" ? false : undefined,
          event.shiftKey && !__LYSSNA_WEB__ ? "cinema" : "display",
        );
        if (event.key === "Escape" && exitFully) setCenter("browse");
      }
    };
    const leave = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        exitFully &&
        !immersive &&
        center === "lyrics" &&
        !isTextInput(event.target) &&
        !document.querySelector('dialog[open], [role="dialog"], [role="menu"]')
      )
        setCenter("browse");
    };
    window.addEventListener("keydown", handler);
    window.addEventListener("keydown", leave, true);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("keydown", leave, true);
    };
  }, [
    immersive,
    windowed,
    center,
    state.settings.fullscreen_f_shortcut,
    state.settings.lyrics_escape_exits,
    state.settings.lyrics_escape_to_cinema,
    state.settings.developer_mode,
  ]);
  const playlist = state.playlists.find(
    (playlist) => state.route === `playlist:${playlist.id}`,
  );
  const albumFallback = state.route.startsWith("album:")
    ? state.tracks.find((track) => track.album.id === state.route.slice(6))
        ?.album
    : undefined;
  const fallbackInfo: typeof state.browse_info = albumFallback
    ? {
        key: state.route,
        title: albumFallback.name,
        subtitle: "",
        images: albumFallback.images,
        album: albumFallback,
        albums: [],
      }
    : undefined;
  const entity: typeof state.browse_info = state.browse_info
    ? {
        ...fallbackInfo,
        ...state.browse_info,
        title: state.browse_info.title || fallbackInfo?.title || "",
        images: state.browse_info.images?.length
          ? state.browse_info.images
          : (fallbackInfo?.images ?? []),
        album: state.browse_info.album ?? fallbackInfo?.album,
      }
    : fallbackInfo;
  const artistBanner = useStickyLoadedImage(
    entity?.overview?.header_image,
    state.route,
  );
  const artistPage = state.route.startsWith("artist:");
  const artistFallback =
    artistPage && (!entity?.overview?.header_image || !artistBanner);
  const artistVerified = entity?.overview?.verified ?? entity?.artist?.verified;
  const monthlyListeners =
    entity?.overview?.monthly_listeners ?? entity?.artist?.monthly_listeners;
  const coverPreview = playlist && coverPreviews[playlist.id];
  const heroImages = coverPreview
    ? [{ url: coverPreview }]
    : entity?.images.length
      ? entity.images
      : playlist?.images;
  // Liked Songs, or one artist's songs in it ("Liked Songs by Eminem").
  const likedArtist = state.route.startsWith("liked-artist:")
    ? state.route.slice(13)
    : "";
  const likedRoute = state.route === "liked" || !!likedArtist;
  const localRoute = state.route === "local";
  const artistId = artistPage ? state.route.slice(7) : "";
  const shownAlbums = (
    entity?.artist
      ? discographyReleases(
          entity.albums,
          entity.overview?.discography,
          albumFilter,
        )
      : (entity?.album_details?.more || []).filter((album) =>
          albumMatches(album.album_type, albumFilter),
        )
  ).slice(0, allAlbums ? undefined : 10);
  const [likedTotal, setLikedTotal] = useState<number>();
  useEffect(() => {
    if (state.route !== "liked" || !state.profile) return;
    let live = true;
    rpc<number>("liked_songs_count").then(
      (count) => live && setLikedTotal(count),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [state.route, state.profile]);
  // The exact length comes from the whole list at once, so big playlists
  // never show a figure that grows as their pages load.
  const durationKey =
    state.route === "liked" || state.route.startsWith("playlist:")
      ? state.route
      : "";
  const [listDuration, setListDuration] = useState<{
    key: string;
    count: number;
    ms: number;
  }>();
  useEffect(() => {
    if (!durationKey || !state.profile) return;
    let live = true;
    const known = listDurations.get(durationKey);
    if (known)
      setListDuration({ key: durationKey, count: known[0], ms: known[1] });
    rpc<[number, number]>("list_duration", { key: durationKey }).then(
      (result) => {
        listDurations.set(durationKey, result);
        if (live)
          setListDuration({
            key: durationKey,
            count: result[0],
            ms: result[1],
          });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [durationKey, state.profile]);
  const dislike = useCallback(
    (track: Track) => {
      const disliked = !stateRef.current.disliked[track.uri];
      dispatch({ type: "disliked", uri: track.uri, disliked });
      void call("dislike_song", { uri: track.uri, disliked });
    },
    [call],
  );
  const [artistLiked, setArtistLiked] = useState<{
    id: string;
    count: number;
  } | null>(null);
  const likedArtistNames = useRef(new Map<string, string>());
  // Count again when a song on the page is liked or unliked.
  const savedHere = (entity?.overview?.popular ?? [])
    .map((item) => (state.saved[item.track.uri] ? "1" : "0"))
    .join("");
  useEffect(() => {
    if (!artistId || !state.profile) return;
    let live = true;
    rpc<number>("artist_liked_count", { id: artistId }).then(
      (count) => live && setArtistLiked({ id: artistId, count }),
      () => live && setArtistLiked({ id: artistId, count: 0 }),
    );
    return () => {
      live = false;
    };
  }, [artistId, savedHere, state.profile]);
  const likedHere = artistLiked?.id === artistId ? artistLiked.count : 0;
  const openLikedByArtist = (id: string, name: string) => {
    likedArtistNames.current.set(id, name);
    navigate(`liked-artist:${id}`);
  };
  const likedArtistName =
    likedArtist &&
    (likedArtistNames.current.get(likedArtist) ||
      state.tracks
        .flatMap((track) => track.artists)
        .find((artist) => artist.id === likedArtist)?.name);
  const artworkColor = useArtworkColor(
    likedRoute || localRoute ? undefined : imageOf(heroImages),
  );
  const heroColor = likedRoute
    ? "rgb(80 56 160)"
    : localRoute
      ? "rgb(36 56 110)"
      : (artworkColor ?? "rgb(83 83 83)");
  const playlistInfo = entity?.playlist;
  const personalizedMix = playlistInfo?.format.startsWith("daily-mix");
  const listTotal =
    playlistInfo?.total_tracks ??
    (state.route === "liked" ? likedTotal : undefined) ??
    (state.tracks.length > 0 && !state.more ? state.tracks.length : undefined);
  const exactList =
    listDuration?.key === state.route ? listDuration : undefined;
  const playlistDuration = useMemo(() => {
    if (exactList && exactList.ms > 0) return exactList.ms;
    if (!listTotal || !(playlistInfo || state.route === "liked" || localRoute))
      return undefined;
    let count = 0;
    let sum = 0;
    for (let i = 0; i < state.tracks.length; i++) {
      const ms = state.tracks[i].duration_ms;
      if (ms > 0) {
        count++;
        sum += ms;
      }
    }
    return count >= listTotal ? sum : undefined;
  }, [exactList, listTotal, playlistInfo, state.route, localRoute, state.tracks]);
  const heroSongCount = entity?.album?.total_tracks ?? listTotal;
  const heroDuration = entity?.album_details?.complete_duration
    ? entity.album_details.duration_ms
    : playlistDuration;
  const title =
    entity?.title ||
    playlist?.name ||
    (state.route === "liked"
      ? "Liked Songs"
      : localRoute
        ? "Local Files"
        : likedArtist
          ? likedArtistName
            ? `Liked Songs by ${likedArtistName}`
            : "Liked Songs"
          : state.route === "queue"
            ? "Queue"
            : state.route === "recent"
              ? "Recently played"
              : state.route.startsWith("search:")
                ? `Results for “${state.route.slice(7)}”`
                : state.route.startsWith("playlist:")
                  ? "Playlist"
                  : state.route.startsWith("artist:")
                    ? state.playback.item?.artists.find(
                        (artist) => artist.id === state.route.slice(7),
                      )?.name || "Artist"
                    : state.route.startsWith("album:")
                      ? "Album"
                      : "Good to see you");
  const profileName = state.profile?.display_name || state.profile?.id || "You";
  const account = state.profile?.id ?? "";
  useEffect(() => setRecentSearches(loadRecentSearches(account)), [account]);
  const updateRecentSearches = (
    change: (list: RecentSearch[]) => RecentSearch[],
  ) =>
    setRecentSearches((list) => {
      const next = change(list);
      saveRecentSearches(account, next);
      return next;
    });
  // `lyssna://` links open a page, as Spotify's own do, and never start
  // playback. A song opens its album with the song selected. One that
  // opened Lyssna waits until it is signed in and ready.
  useEffect(() => {
    if (!state.profile || !state.native_ready) return;
    rpc<{ kind: "open"; value: string; select?: string } | null>("take_link")
      .then((link) => {
        if (!link) return;
        if (link.value.startsWith("user:")) {
          const user = link.value.slice(5);
          profileTrail.current = [];
          setProfileView({ user, hint: { id: user } });
          setCenter("profile");
        } else {
          setCenter("browse");
          navigateRef.current(link.value);
          // Opening a page clears the selection, so the song is picked
          // once its album has listed it.
          linkedSong.current = link.select ?? null;
        }
      })
      .catch((error) => notify(String(error), true));
  }, [state.profile?.id, state.native_ready, linkSignal]);
  const searchPlaying = (item: RecentSearch) =>
    item.track
      ? state.playback.item?.uri === item.uri
      : state.playback.context === item.uri;
  const playSearch = (item: RecentSearch, current: boolean) => {
    if (current)
      play({ command: state.playback.is_playing ? "pause" : "play" });
    else if (item.track)
      play({ command: "play", uri: item.track.uri, track: item.track });
    else play({ command: "play_home", context: item.uri });
  };
  const openRecentSearch = (item: RecentSearch) => {
    setSearchFocused(false);
    searchInput.current?.blur();
    if (item.track)
      play({ command: "play", uri: item.track.uri, track: item.track });
    else if (item.route.startsWith("user:")) {
      const user = item.route.slice(5);
      profileTrail.current = [];
      setProfileView({
        user,
        hint: { id: user, display_name: item.name, images: item.images },
      });
      setCenter("profile");
    } else navigate(item.route);
  };
  // Native playlist info gives the owner's user ID; show their display name.
  const ownerId = playlistInfo?.owner || playlist?.owner.id;
  const creatorProfile = playlistInfo?.owner_profile;
  const creator =
    creatorProfile?.id && creatorProfile.id === ownerId
      ? creatorProfile
      : undefined;
  const ownerName =
    likedRoute || localRoute || (ownerId && ownerId === state.profile?.id)
      ? profileName
      : ownerId === "spotify"
        ? "Spotify"
        : creator?.display_name ||
          (playlist?.owner.id === ownerId && playlist?.owner.display_name) ||
          state.playlists.find(
            (item) => item.owner.id === ownerId && item.owner.display_name,
          )?.owner.display_name ||
          ownerId ||
          "Your collection";
  const profileImage = useLoadedImage(imageOf(state.profile?.images));
  const ownerImage = useLoadedImage(
    imageOf(
      likedRoute || localRoute || ownerId === state.profile?.id
        ? state.profile?.images
        : creator?.images,
    ),
  );
  const collection =
    likedRoute || localRoute || state.route.startsWith("playlist:");
  // Compact rows drop the artwork and set the artists beside the title.
  const compactSongs =
    !!collection && !entity?.artist && state.settings.songs_view === "compact";
  const collectionPlays =
    collection &&
    !likedRoute &&
    (playlist
      ? playlist.owner.id === "spotify"
      : entity?.playlist?.owner === "Spotify");
  // Your Top Songs and similar lists carry the listener's own play counts,
  // shown beside the artists like Spotify does instead of everyone's plays.
  const listenerPlays =
    !!collection && state.tracks.some((track) => track.listener_plays != null);
  // YouTube Music's view counts make a column only in lists of its own
  // songs; Spotify's Liked Songs and playlists have none.
  const hasTrackPlays =
    !!collection &&
    state.tracks.length > 0 &&
    state.tracks.every((track) => track.uri.startsWith("ytm:")) &&
    state.tracks.some((track) => state.facts[track.uri]?.plays != null);
  const showPlays = (collectionPlays || hasTrackPlays) && !listenerPlays;
  // Spotify's generated lists (Your Top Songs, Blends) and YouTube Music lists have no added dates.
  const dated =
    !!collection &&
    !(
      (collectionPlays ||
        state.route.startsWith("playlist:ytm:") ||
        (likedRoute && hasTrackPlays)) &&
      !state.tracks.some((track) => !!track.added_at)
    );
  const columns = usePlaylistColumns(
    [
      "album",
      ...(dated ? ["added" as const] : []),
      ...(showPlays ? ["plays" as const] : []),
    ],
    !!collection && !entity?.artist,
  );
  const filtering = !!(
    songQuery.trim() ||
    songAge ||
    songLength ||
    songSort !== "order"
  );

  const ownPlaylist = state.playlists.find(
    (item) =>
      `playlist:${item.id}` === state.route && isOwnedPlaylist(item, state),
  );
  // Rows drag into place only in the playlist's own order, unfiltered.
  const reorderable =
    !filtering &&
    state.playlists.some(
      (item) =>
        `playlist:${item.id}` === state.route &&
        (isOwnedPlaylist(item, state) || item.collaborative),
    );
  // Spotify's offline mode: only downloaded songs (and local files) play.
  const offline = state.native_status.startsWith("Offline");
  const notDownloaded = (track: Track) =>
    offline && !track.is_local && !downloads.songs.has(track.uri);
  const needsTrackFacts =
    !!songAge ||
    songSort === "popular" ||
    songSort === "newest" ||
    songSort === "oldest";
  const activeFacts = needsTrackFacts ? state.facts : EMPTY_FACTS;
  const pageTracks = useMemo(
    () =>
      entity?.artist
        ? (entity.overview?.popular.map((item) => item.track) ?? [])
        : collection
          ? collectionTracks(state.tracks, activeFacts, {
              query: songQuery,
              genre: "",
              age: songAge,
              length: songLength,
              sort: songSort,
              seed: shuffleSeed,
            })
          : state.tracks,
    [
      entity,
      collection,
      state.tracks,
      activeFacts,
      songQuery,
      songAge,
      songLength,
      songSort,
      shuffleSeed,
    ],
  );
  const standIns = useStandIns(
    pageTracks,
    collection && !localRoute && state.native_ready,
  );
  const displayTracks = useMemo(
    () =>
      offline || standIns.size
        ? pageTracks.map((track) => {
            const stand_in = track.unavailable && standIns.get(track.uri);
            if (stand_in) return { ...track, stand_in };
            return offline && !track.is_local && !downloads.songs.has(track.uri)
              ? { ...track, unavailable: true }
              : track;
          })
        : pageTracks,
    [offline, pageTracks, downloads.songs, standIns],
  );
  const playingRow = useRef<PlayingRow | undefined>(undefined);
  const [pickedRow, setPickedRow] = useState(0);
  const playingIndex = useMemo(() => {
    const found = followPlaying(
      playingRow.current,
      state.route,
      displayTracks,
      playingUri,
      !state.playback.shuffle_state,
    );
    playingRow.current = found.row;
    return found.index;
  }, [
    pickedRow,
    state.route,
    displayTracks,
    playingUri,
    state.playback.shuffle_state,
  ]);
  const playTrack = useCallback(
    (track: Track, index?: number) => {
      if (!playable(track)) return;
      const current = stateRef.current;
      const complete = current.browse_info?.album
        ? { ...track, album: current.browse_info.album }
        : (track.stand_in ?? track);
      const repeated =
        collection &&
        index !== undefined &&
        displayTracks.some(
          (item, row) => row !== index && item.uri === track.uri,
        );
      const uri = playedUri(track);
      // Spotify's own playlist would skip songs that a local file replaces.
      const replaced = displayTracks.some((item) => item.stand_in);
      playingRow.current =
        index === undefined
          ? undefined
          : { route: current.route, uri, track, index };
      setPickedRow((count) => count + 1);
      // Random is already shuffled: playing it shuffled again would not
      // follow the order shown.
      if (collection && songSort === "random" && current.playback.shuffle_state)
        play({ command: "shuffle", enabled: false });
      if (
        current.route.startsWith("album:") ||
        (current.route.startsWith("playlist:") &&
          !filtering &&
          !repeated &&
          !replaced)
      )
        play({
          command: "play_context",
          context: routeToContextUri(current.route),
          uri: track.uri,
          track: complete,
        });
      else {
        const queue =
          collection || index !== undefined
            ? collectionQueue(displayTracks, track, index)
            : undefined;
        if (queue)
          play({
            command: "play_uris",
            ...queue,
            ...(likedRoute
              ? { context: "liked" }
              : current.route.startsWith("playlist:")
                ? { context: routeToContextUri(current.route) }
                : {}),
            track: complete,
          });
        else play({ command: "play", uri, track: complete });
      }
    },
    [play, collection, likedRoute, displayTracks, filtering, songSort],
  );
  // Title, Album, Date added and duration headers sort like Spotify's on
  // playlists and Liked Songs: ascending, descending, then the playlist's own order.
  const headerSort = (
    column: SortColumn,
    label: string,
    content: ReactNode = label,
  ) => {
    if (!collection) return content;
    const [ascending, descending] = headerSorts(column);
    const direction =
      songSort === ascending ? "up" : songSort === descending ? "down" : null;
    return (
      <button
        className={`column-sort ${direction ? "active" : ""}`}
        title={`Sort by ${label}`}
        aria-label={`Sort by ${label}${direction === "up" ? ", ascending" : direction === "down" ? ", descending" : ""}`}
        onClick={() => setSongSort(nextHeaderSort(column, songSort))}
      >
        {content}
        {direction === "up" && <ChevronUp size={14} />}
        {direction === "down" && <ChevronDown size={14} />}
      </button>
    );
  };
  const librarySort = state.settings.library_sort ?? "recents";
  const libraryView = state.settings.library_view ?? "list";
  // DJ only plays in Lyssna's own Spotify player, so Soloist and non-Spotify sessions leave it out.
  const soloistOn = !!state.settings.soloist;
  const spotifyConnected =
    state.native_ready ||
    Boolean(
      state.connected_providers?.some(
        (p) => p.id === "spotify" && p.state === "connected",
      ),
    );
  const hideDJ = soloistOn || !spotifyConnected;
  // Jams are Spotify's; a YouTube Music song starts a radio instead.
  const menuRadio =
    songMenu && !songMenu.tracks ? songRadio(songMenu.track) : undefined;
  // With both services connected, Home and Your Library show one at a time.
  const bothServices =
    (state.connected_providers?.filter(
      (p) => p.state === "connected" || p.state === "connecting",
    ).length ?? 0) >= 2;
  const browseService: ProviderId | null = bothServices
    ? (state.settings.browse_provider ?? state.preferred_provider ?? "spotify")
    : null;
  const inBrowse = (id?: string, uri?: string) =>
    !browseService ||
    (browseService === "youtube_music") ===
      (!!id?.startsWith("ytm:") || !!uri?.startsWith("ytm:"));
  const visibleLibrary = useMemo(() => {
    const query = libraryQuery.toLowerCase();
    return libraryItems(state)
      .filter((playlist) => !hideDJ || playlist.id !== DJ_ID)
      .filter(
        (playlist) =>
          playlist.id === LOCAL_FILES ||
          !browseService ||
          (browseService === "youtube_music") ===
            playlist.id.startsWith("ytm:"),
      )
      .filter((playlist) => playlist.name.toLowerCase().includes(query))
      .filter((playlist) =>
        libraryFilter === "owned"
          ? playlist.owner.id === state.profile?.id
          : libraryFilter === "downloaded"
            ? inDownloads(downloads.status, `spotify:playlist:${playlist.id}`)
            : libraryFilter === "collaborative"
              ? playlist.collaborative
              : libraryFilter === "" || libraryFilter === "playlists",
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.playlists,
    state.settings.library_order,
    state.profile?.id,
    hideDJ,
    browseService,
    libraryQuery,
    libraryFilter,
    downloads.status,
  ]);
  const showingPlaylists = [
    "",
    "playlists",
    "owned",
    "collaborative",
    "downloaded",
  ].includes(libraryFilter);
  const showingCollection = ["", "albums", "artists", "downloaded"].includes(
    libraryFilter,
  );
  const likedUri = `spotify:user:${state.profile?.id}:collection`;
  const routeUri =
    state.route === "liked"
      ? likedUri
      : /^(playlist|album):/.test(state.route)
        ? `spotify:${state.route}`
        : "";
  const routeDownloaded = !!routeUri && inDownloads(downloads.status, routeUri);
  // Opening a downloaded list catches up with changes made since, as
  // Spotify keeps downloaded playlists in step.
  useEffect(() => {
    if (routeDownloaded && state.native_ready)
      void rpc("offline_refresh", { uri: routeUri }).catch(() => undefined);
  }, [routeUri, routeDownloaded, state.native_ready]);
  // Saving or following elsewhere changes what these chips list.
  const collectionKey = useMemo(
    () =>
      Object.keys(state.saved)
        .filter(
          (uri) =>
            state.saved[uri] && /^(spotify|ytm):(album|artist):/.test(uri),
        )
        .sort()
        .join(),
    [state.saved],
  );
  const homeData = useMemo(
    () => (hideDJ ? withoutDJ(state.home) : state.home),
    [hideDJ, state.home],
  );
  const openWrapped = useCallback(() => setCenter("wrapped"), [setCenter]);
  const isAlbum = (album: Album, uri: string) =>
    [album, ...(album.alternates ?? [])].some(
      (item) => (item.uri || `spotify:album:${item.id}`) === uri,
    );
  /** Whether an album is in the library: as last saved or opened here, or
   *  else as the library lists it. */
  const albumSaved = (uri: string) =>
    state.saved[uri] ??
    !!savedCollection?.albums.some((album) => isAlbum(album, uri));
  const saveAlbum = (uri: string) => {
    const saved = !albumSaved(uri);
    // YouTube Music answers once it is done, and the library is read again
    // then; asking sooner would list it as it was.
    if (!uri.startsWith("ytm:")) dispatch({ type: "saved", uri, saved });
    if (!saved)
      setSavedCollection(
        (items) =>
          items && {
            ...items,
            albums: items.albums.filter((album) => !isAlbum(album, uri)),
          },
      );
    void call("save_item", { uri, saved });
  };
  const handleHomeSave = useCallback(
    (item: { uri: string }) => {
      const saved = !stateRef.current.saved[item.uri];
      dispatch({ type: "saved", uri: item.uri, saved });
      void call("save_item", { uri: item.uri, saved });
    },
    [call],
  );
  // Loaded with every view: its play times order playlists too. A new
  // context reloads it so Spotify's play history moves what was played.
  useEffect(() => {
    if (!state.profile || !anyProviderReady) return;
    let active = true;
    rpc<{ albums: Album[]; artists: Artist[]; recency: Recency }>(
      "library_items",
    )
      .then((items) => active && setSavedCollection(items))
      .catch(
        () =>
          active &&
          setSavedCollection(
            (items) => items ?? { albums: [], artists: [], recency: {} },
          ),
      );
    return () => {
      active = false;
    };
  }, [
    state.profile?.id,
    anyProviderReady,
    ytmConnected,
    collectionKey,
    collectionReload,
    state.playback.context,
  ]);
  // What is playing now counts as most recent, as in Spotify, before its
  // play reaches Spotify's history.
  const playingSince = useMemo(() => Date.now(), [state.playback.context]);
  const playingContext = state.playback.is_playing
    ? state.playback.context
    : undefined;
  const notedContext = useRef<string>(undefined);
  useEffect(() => {
    const current = stateRef.current;
    if (
      !playingContext ||
      !current.profile ||
      notedContext.current === playingContext
    )
      return;
    notedContext.current = playingContext;
    updateSettings(
      saveAccountOrder(
        current,
        recordPlayed(accountOrder(current), playingContext, Date.now()),
      ),
    );
  }, [playingContext, updateSettings]);
  const accountPlayed = accountOrder(state).played;
  const recency: Recency = useMemo(() => {
    const map: Recency = { ...savedCollection?.recency };
    for (const [context, at] of Object.entries(accountPlayed ?? {}))
      map[context] = Math.max(map[context] ?? 0, at);
    if (state.playback.context)
      map[state.playback.context] = Math.max(
        map[state.playback.context] ?? 0,
        playingSince,
      );
    return map;
  }, [savedCollection?.recency, accountPlayed, state.playback.context, playingSince]);
  const collectionRows = useMemo<
    ({ kind: "album"; item: Album } | { kind: "artist"; item: Artist })[]
  >(() => {
    const queryLower = libraryQuery.toLowerCase();
    return [
      ...(libraryFilter !== "artists" && showingCollection
        ? (savedCollection?.albums ?? [])
            .filter((album) => inBrowse(album.id, album.uri))
            .filter((album) =>
              `${album.name} ${(album.artists ?? []).map((artist) => artist.name).join(" ")}`
                .toLowerCase()
                .includes(queryLower),
            )
            .filter(
              (album) =>
                libraryFilter !== "downloaded" ||
                inDownloads(downloads.status, `spotify:album:${album.id}`),
            )
            .map((item) => ({ kind: "album" as const, item }))
        : []),
      ...(libraryFilter !== "albums" &&
      libraryFilter !== "downloaded" &&
      showingCollection
        ? (savedCollection?.artists ?? [])
            .filter((artist) => inBrowse(artist.id, artist.uri))
            .filter((artist) => artist.name.toLowerCase().includes(queryLower))
            .map((item) => ({ kind: "artist" as const, item }))
        : []),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    libraryFilter,
    showingCollection,
    savedCollection,
    libraryQuery,
    downloads.status,
    browseService,
  ]);
  // Show the artist's sticky bar once the header has scrolled under it.
  useEffect(() => {
    setHeroGone(false);
    setAboutOpen(false);
    const hero = heroRef.current,
      root = mainScroll.current;
    if (!state.route.startsWith("artist:") || !hero || !root) return;
    const observer = new IntersectionObserver(
      ([entry]) => setHeroGone(!entry.isIntersecting),
      { root, rootMargin: "-72px 0px 0px 0px" },
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, [state.route, center]);
  // Play straight from the sidebar cover, like Spotify's Your Library.
  // Like Spotify's library, the playing row is green with a speaker, and
  // its cover button pauses or resumes instead of starting over.
  const nowPlayingRoute = playingRoute(
    state.playback.context,
    !!state.dj_context,
  );
  // Spotify's desktop shortcuts. The reference dialog shows this same
  // list, so what it lists is what works.
  const seekBy = (ms: number) =>
    play({ command: "seek", positionMs: Math.max(0, songPosition() + ms) });
  const playReviewSong = (uri: string, positionMs?: number) => {
    const current = stateRef.current.playback;
    if (current.item?.uri !== uri)
      return play({ command: "play", uri, positionMs });
    if (positionMs !== undefined) play({ command: "seek", positionMs });
    else if (!current.is_playing) resume();
  };
  const playRelease = (uri: string) =>
    play(
      uri.startsWith("spotify:episode:")
        ? { command: "play_uris", uris: [uri], offset: 0 }
        : { command: "play_home", context: uri },
    );
  const openTrackOrAlbumMenu: ReleaseMenu = (target, x, y) => {
    if ("episode" in target) {
      setSongMenu(null);
      setEntityMenu({
        kind: "episode",
        id: target.episode.uri.slice("spotify:episode:".length),
        name: target.episode.name,
        playable: target.episode.playable,
        x,
        y,
      });
    } else if ("track" in target) {
      setEntityMenu(null);
      setSongMenu({ track: target.track, x, y });
    } else {
      setSongMenu(null);
      setEntityMenu({
        kind: "album",
        id: target.album,
        name: target.name,
        x,
        y,
      });
    }
  };
  const libraryChip = (key: string) => () => {
    if (state.settings.compact_library)
      updateSettings({ compact_library: false });
    setLibraryFilter(key);
  };
  const playingItem = state.playback.item;
  const shortcuts: Shortcut[] = [
    {
      keys: keys("Ctrl+N"),
      label: "Create new playlist",
      section: "Basic",
      disabled: !signedIn,
      run: menuGroups[0].items[0].onSelect,
    },
    {
      keys: keys("Ctrl+Shift+N"),
      label: "Create new folder",
      section: "Basic",
      disabled: !signedIn,
      run: () => setFolderDialog(true),
    },
    {
      keys: keys("Ctrl+K"),
      label: "Search",
      section: "Basic",
      listed: true,
    },
    {
      keys: IS_MAC ? "Cmd+," : ["Ctrl+P", "Ctrl+,"],
      label: "Settings",
      section: "Basic",
      whileTyping: true,
      run: () =>
        setSettingsTab(
          lastSettingsTab(state.settings.settings_remember_place !== false),
        ),
    },
    {
      keys: keys("Ctrl+Shift+W"),
      label: "Log out",
      section: "Basic",
      disabled: !signedIn,
      run: () => void call("sign_out"),
    },
    {
      keys: keys("Ctrl+/"),
      label: "Keyboard shortcuts",
      section: "Basic",
      whileTyping: true,
      run: () => setShortcutsOpen((open) => !open),
    },
    {
      keys: "Space",
      label: "Play or pause",
      section: "Playback",
      listed: true,
    },
    {
      keys: keys("Alt+Shift+B"),
      label: "Like or unlike the song",
      section: "Playback",
      disabled: !signedIn || !playingItem,
      run: () => {
        if (playingItem) save(playingItem);
      },
    },
    {
      keys: keys("Ctrl+S"),
      label: "Shuffle",
      section: "Playback",
      disabled: !signedIn,
      run: () =>
        play({ command: "shuffle", enabled: !state.playback.shuffle_state }),
    },
    {
      keys: keys("Ctrl+R"),
      label: "Repeat",
      section: "Playback",
      disabled: !signedIn,
      run: () =>
        play({
          command: "repeat",
          repeat:
            state.playback.repeat_state === "context"
              ? "track"
              : state.playback.repeat_state === "track"
                ? "off"
                : "context",
        }),
    },
    {
      keys: keys("Ctrl+Left"),
      label: "Skip to previous",
      section: "Playback",
      disabled: !signedIn,
      run: () => play({ command: "previous" }),
    },
    {
      keys: keys("Ctrl+Right"),
      label: "Skip to next",
      section: "Playback",
      disabled: !signedIn,
      run: () => play({ command: "next" }),
    },
    {
      keys: ["Left", keys("Shift+Left", "Cmd+Shift+Left")],
      label: "Seek backward",
      section: "Playback",
      disabled: !playingItem,
      run: () => seekBy(-5_000),
    },
    {
      keys: ["Right", keys("Shift+Right", "Cmd+Shift+Right")],
      label: "Seek forward",
      section: "Playback",
      disabled: !playingItem,
      run: () => seekBy(5_000),
    },
    {
      keys: keys("Ctrl+Up"),
      label: "Raise volume",
      section: "Playback",
      disabled: !signedIn,
      run: () =>
        play({ command: "volume", volume: Math.min(100, volume + 10) }),
    },
    {
      keys: keys("Ctrl+Down"),
      label: "Lower volume",
      section: "Playback",
      disabled: !signedIn,
      run: () => play({ command: "volume", volume: Math.max(0, volume - 10) }),
    },
    {
      keys: keys("Alt+Shift+H"),
      label: "Home",
      section: "Navigation",
      disabled: !signedIn,
      run: () => {
        setCenter("browse");
        navigate("home");
      },
    },
    {
      keys: keys("Alt+Left", "Cmd+["),
      label: "Back",
      section: "Navigation",
      disabled: !signedIn,
      run: back,
    },
    {
      keys: keys("Alt+Right", "Cmd+]"),
      label: "Forward",
      section: "Navigation",
      disabled: !signedIn,
      run: forward,
    },
    {
      keys: keys("Alt+Shift+J"),
      label: "Currently playing",
      section: "Navigation",
      disabled: !signedIn || !nowPlayingRoute,
      run: () => {
        if (!nowPlayingRoute) return;
        setCenter("browse");
        navigate(nowPlayingRoute);
      },
    },
    {
      keys: keys("Alt+Shift+S"),
      label: "Liked Songs",
      section: "Navigation",
      disabled: !signedIn,
      run: () => {
        setCenter("browse");
        navigate("liked");
      },
    },
    {
      keys: keys("Alt+Shift+Q"),
      label: "Queue",
      section: "Navigation",
      disabled: !signedIn,
      run: toggleQueue,
    },
    {
      keys: keys("Alt+Shift+1"),
      label: "Your playlists",
      section: "Navigation",
      disabled: !signedIn,
      run: libraryChip("playlists"),
    },
    {
      keys: keys("Alt+Shift+3"),
      label: "Your artists",
      section: "Navigation",
      disabled: !signedIn,
      run: libraryChip("artists"),
    },
    {
      keys: keys("Alt+Shift+4"),
      label: "Your albums",
      section: "Navigation",
      disabled: !signedIn,
      run: libraryChip("albums"),
    },
    {
      keys: keys("Alt+Shift+L"),
      label: "Collapse or expand Your Library",
      section: "Layout",
      run: () =>
        updateSettings({ compact_library: !state.settings.compact_library }),
    },
    {
      keys: keys("Alt+Shift+R"),
      label: "Show or hide Now playing view",
      section: "Layout",
      run: () => {
        setSidebar(!sidebar);
        setPanel("now");
      },
    },
    { keys: "F11", label: "Full screen", section: "Layout", listed: true },
    {
      keys: "Shift+F11",
      label: "Cinema mode",
      section: "Layout",
      listed: true,
    },
    ...(state.settings.fullscreen_f_shortcut
      ? [
          {
            keys: "F",
            label: "Full screen",
            section: "Layout" as const,
            listed: true,
          },
        ]
      : []),
    { keys: keys("Ctrl+="), label: "Zoom in", section: "Layout", listed: true },
    {
      keys: keys("Ctrl+-"),
      label: "Zoom out",
      section: "Layout",
      listed: true,
    },
    {
      keys: keys("Ctrl+0"),
      label: "Reset zoom",
      section: "Layout",
      listed: true,
    },
    { keys: "F5", label: "Refresh", section: "Layout", listed: true },
  ];
  const shortcutList = useRef(shortcuts);
  shortcutList.current = shortcuts;
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const found = shortcutFor(
        event,
        shortcutList.current,
        isTextInput(event.target),
      );
      // Bare arrows still move sliders, menus, tabs and Wrapped's stories,
      // and whatever already handled the press keeps it.
      const bareArrow =
        (event.code === "ArrowLeft" || event.code === "ArrowRight") &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey;
      if (
        bareArrow &&
        (event.defaultPrevented ||
          document.querySelector(".wrapped-view") ||
          (event.target instanceof Element &&
            event.target.closest(
              'input, select, textarea, [contenteditable="true"], [role="slider"], [role="menu"], [role="menubar"], [role="listbox"], [role="tablist"], [role="radiogroup"], [role="grid"], [role="tree"]',
            )))
      )
        return;
      // TTML Creator seeks and moves its own cursor with these keys.
      if (
        !found ||
        (found.section === "Playback" &&
          document.querySelector(".ttml-creator"))
      )
        return;
      // Even when it cannot run, the webview must not reload, print or
      // save the page on Ctrl+R, Ctrl+P and Ctrl+S.
      event.preventDefault();
      const repeats =
        found.label.startsWith("Seek") || /volume/.test(found.label);
      if (
        found.disabled ||
        (event.repeat && !repeats) ||
        (document.querySelector('dialog[open], [aria-modal="true"]') &&
          found.label !== "Keyboard shortcuts")
      )
        return;
      found.run?.();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  const playingMark = (route: string) =>
    nowPlayingRoute === route &&
    state.playback.is_playing && (
      <Volume2 className="library-playing" size={16} aria-label="Playing" />
    );
  const coverPlay = (name: string, start: () => void, route: string) => {
    // Compact library rows open their playlist, as in Spotify; there is no
    // room to tell playing from opening apart.
    if (state.settings.compact_library) return null;
    const active = nowPlayingRoute === route,
      pausing = active && state.playback.is_playing;
    return (
      <button
        className="library-cover-play"
        aria-label={`${pausing ? "Pause" : "Play"} ${name}`}
        title={`${pausing ? "Pause" : "Play"} ${name}`}
        onClick={(event) => {
          event.stopPropagation();
          if (active) play({ command: pausing ? "pause" : "play" });
          else start();
        }}
      >
        {pausing ? (
          <PauseIcon size={18} />
        ) : (
          <Play size={20} fill="currentColor" />
        )}
      </button>
    );
  };
  const playLiked = () => {
    const first = displayTracks.find(playable);
    if (stateRef.current.route === "liked" && first)
      playTrack(first, displayTracks.indexOf(first));
    else {
      likedPlay.current = true;
      navigate("liked");
    }
  };
  useEffect(() => {
    if (!likedPlay.current) return;
    // Leaving Liked Songs before its songs load cancels the start.
    if (state.route !== "liked") {
      likedPlay.current = false;
      return;
    }
    const first = displayTracks.find(playable);
    if (!first) return;
    likedPlay.current = false;
    playTrack(first, displayTracks.indexOf(first));
  }, [state.route, displayTracks, playTrack]);
  const playlistRow = (playlist: Playlist) => (
    <div
      className={`library-row ${nowPlayingRoute === `playlist:${playlist.id}` ? "playing" : ""}`}
      key={playlist.id}
      data-playlist-id={playlist.id}
      data-context-route={`playlist:${playlist.id}`}
      data-context-name={playlist.name}
    >
      <button
        className={`library-item ${state.route === `playlist:${playlist.id}` ? "current" : ""}`}
        onClick={() =>
          playlist.id === DJ_ID
            ? play({ command: "dj" })
            : navigate(`playlist:${playlist.id}`)
        }
        {...(playlist.id === DJ_ID
          ? {}
          : prefetchOn(`playlist:${playlist.id}`))}
      >
        {playlist.id === DJ_ID ? (
          <DJArtwork />
        ) : (
          <Cover images={playlist.images} />
        )}
        <div>
          <strong>{playlist.name}</strong>
          <small>
            {accountOrder(state).pinned.includes(playlist.id) && (
              <Pin size={12} className="pinned-mark" />
            )}
            {isDownloaded(
              downloads.status,
              `spotify:playlist:${playlist.id}`,
            ) && <DownloadedMark />}
            {playlist.id === DJ_ID
              ? "Click to start listening"
              : playlist.owner.display_name
                ? `Playlist · ${playlist.owner.display_name}`
                : // An unresolved owner is only a raw user ID.
                  "Playlist"}
          </small>
        </div>
      </button>
      <button
        className={`library-pin icon-button ${accountOrder(state).pinned.includes(playlist.id) ? "pinned" : ""}`}
        title={`${accountOrder(state).pinned.includes(playlist.id) ? "Unpin" : "Pin"} ${playlist.name}`}
        aria-pressed={accountOrder(state).pinned.includes(playlist.id)}
        onClick={(event) => {
          popPin(event.currentTarget);
          togglePin(playlist);
        }}
      >
        <Pin size={14} />
      </button>
      {playingMark(`playlist:${playlist.id}`)}
      {playlist.id !== DJ_ID &&
        coverPlay(
          playlist.name,
          () =>
            play({
              command: "play_home",
              context: routeToContextUri(`playlist:${playlist.id}`),
            }),
          `playlist:${playlist.id}`,
        )}
    </div>
  );
  const pinnedIds = accountOrder(state).pinned;
  const libraryEntries: LibraryEntry[] = useMemo(
    () =>
      libraryQuery || (libraryFilter !== "" && libraryFilter !== "playlists")
        ? visibleLibrary.map((playlist) => ({ kind: "playlist", playlist }))
        : libraryTree(
            librarySort === "custom"
              ? customOrder(visibleLibrary, state.playlists, pinnedIds)
              : visibleLibrary,
            state.playlists,
            pinnedIds,
            state.library_folders,
          ),
    [
      libraryQuery,
      libraryFilter,
      visibleLibrary,
      librarySort,
      state.playlists,
      pinnedIds,
      state.library_folders,
    ],
  );
  type FolderEntry = Extract<LibraryEntry, { kind: "folder" }>;
  let openFolder: FolderEntry | undefined;
  if (!libraryQuery && (libraryFilter === "" || libraryFilter === "playlists"))
    for (const id of folderPath) {
      const next = (openFolder?.entries ?? libraryEntries).find(
        (entry): entry is FolderEntry =>
          entry.kind === "folder" && entry.folder.id === id,
      );
      if (!next) break;
      openFolder = next;
    }
  // Spotify remembers each folder's sort; a folder starts in its own order.
  const folderSort = openFolder
    ? (state.settings.library_folder_sorts?.[openFolder.folder.id] ?? "custom")
    : librarySort;
  const collectionEntry = ({
    kind,
    item,
  }: (typeof collectionRows)[number]): ReactNode => {
    const route = `${kind}:${item.id}`;
    return (
      <button
        key={item.uri}
        className={`library-item ${state.route === route ? "current" : ""}`}
        data-context-route={route}
        data-context-name={item.name}
        onClick={() => navigate(route)}
        {...prefetchOn(route)}
      >
        <Cover
          images={item.images}
          className={kind === "artist" ? "artist-cover" : ""}
        />
        <div>
          <strong>{item.name}</strong>
          <small>
            {kind === "album" &&
              isDownloaded(downloads.status, `spotify:album:${item.id}`) && (
                <DownloadedMark />
              )}
            {kind === "album"
              ? `Album · ${((item as Album).artists ?? []).map((artist) => artist.name).join(", ")}`
              : "Artist"}
          </small>
        </div>
      </button>
    );
  };
  type LibraryRow =
    | { entry: LibraryEntry; row?: undefined; local?: undefined }
    | {
        entry?: undefined;
        row: (typeof collectionRows)[number];
        local?: undefined;
      }
    | { entry?: undefined; row?: undefined; local: true };
  const showingLocal =
    state.settings.show_local_files &&
    libraryFilter !== "downloaded" &&
    showingPlaylists &&
    "local files".includes(libraryQuery.trim().toLowerCase());
  const entryFacts = useCallback(
    (entry: LibraryEntry): LibraryFacts =>
      entry.kind === "playlist"
        ? {
            recent: entryRecency(entry, recency),
            added: entryAdded(entry),
            name: entry.playlist.name,
            creator: entry.playlist.owner.display_name ?? entry.playlist.owner.id,
          }
        : {
            recent: entryRecency(entry, recency),
            added: entryAdded(entry),
            name: entry.folder.name,
            creator: "",
          },
    [recency],
  );
  const libraryRows = useMemo(
    () =>
      sortLibrary<LibraryRow>(
        [
          ...libraryEntries.map((entry) => ({ entry })),
          ...(showingLocal ? [{ local: true as const }] : []),
          ...collectionRows.map((row) => ({ row })),
        ],
        librarySort,
        (item) => {
          if (item.local) {
            const time = recency[LOCAL_FILES] ?? 0;
            return { recent: time, added: time, name: "Local Files", creator: "" };
          }
          if (item.entry) return entryFacts(item.entry);
          const { kind, item: saved } = item.row;
          const time = recency[saved.uri ?? ""] ?? 0;
          return {
            recent: time,
            added: time,
            name: saved.name,
            creator:
              kind === "album"
                ? ((saved as Album).artists ?? [])
                    .map((artist) => artist.name)
                    .join(", ")
                : saved.name,
          };
        },
        ({ entry, local }) =>
          local
            ? pinnedIds.includes(LOCAL_FILES)
            : entry?.kind === "playlist" && pinnedIds.includes(entry.playlist.id),
      ),
    [
      libraryEntries,
      showingLocal,
      collectionRows,
      librarySort,
      recency,
      entryFacts,
      pinnedIds,
    ],
  );
  const localFilesRow = (
    <div className="library-row library-local" key="local-files">
      <button
        className={`library-item ${localRoute ? "current" : ""}`}
        data-context-route="local"
        data-context-name="Local Files"
        onClick={() => navigate("local")}
      >
        <div className="liked-cover local-cover">
          <Folder size={22} fill="currentColor" />
        </div>
        <div>
          <strong>Local Files</strong>
          <small>
            {pinnedIds.includes(LOCAL_FILES) && (
              <Pin size={12} className="pinned-mark" />
            )}
            Playlist · {localCount} {localCount === 1 ? "track" : "tracks"}
          </small>
        </div>
      </button>
      <button
        className={`library-pin icon-button ${pinnedIds.includes(LOCAL_FILES) ? "pinned" : ""}`}
        title={`${pinnedIds.includes(LOCAL_FILES) ? "Unpin" : "Pin"} Local Files`}
        aria-pressed={pinnedIds.includes(LOCAL_FILES)}
        onClick={(event) => {
          popPin(event.currentTarget);
          toggleLocalFilesPin();
        }}
      >
        <Pin size={14} />
      </button>
    </div>
  );
  // Like Spotify, a folder opens as its own list of playlists.
  const libraryEntry = (entry: LibraryEntry): ReactNode =>
    entry.kind === "playlist" ? (
      playlistRow(entry.playlist)
    ) : (
      <button
        className="library-item spotify-folder"
        key={entry.folder.id}
        onClick={() => setFolderPath((path) => [...path, entry.folder.id])}
        onContextMenu={(event) => {
          event.preventDefault();
          setSongMenu(null);
          setEntityMenu(null);
          setFolderMenu({
            folder: entry.folder,
            x: event.clientX,
            y: event.clientY,
          });
        }}
      >
        <div className="folder-cover">
          <Folder size={22} />
        </div>
        <div>
          <strong>{entry.folder.name}</strong>
          <small>
            Folder · {entry.count} playlist{entry.count === 1 ? "" : "s"}
          </small>
        </div>
      </button>
    );
  const loadMore = useCallback(() => {
    const current = stateRef.current;
    const key = `${current.generation}:${current.tracks.length}`;
    if (current.loading || !current.more || pendingPage.current === key) return;
    pendingPage.current = key;
    dispatch({ type: "page_loading", generation: current.generation });
    void rpc("browse", {
      key: current.route,
      generation: current.generation,
      offset: current.tracks.length,
      browse: shownService(current),
    }).catch((error) =>
      dispatch({
        type: "tracks_failed",
        generation: current.generation,
        message: String(error),
      }),
    );
  }, []);
  useEffect(() => {
    if (!state.loading) pendingPage.current = "";
  }, [state.loading, state.tracks.length, state.generation]);
  // Playlists, Liked Songs and albums load every page at once, like Spotify.
  const loadAll = collection || state.route.startsWith("album:");
  useEffect(() => {
    if (loadAll && state.more && !state.loading) loadMore();
  }, [loadAll, state.more, state.loading, state.tracks.length, loadMore]);
  useEffect(() => {
    const sentinel = pageSentinel.current,
      root = mainScroll.current;
    if (center !== "browse" || !sentinel || !root || !state.more) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root, rootMargin: "1200px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    center,
    state.route,
    state.more,
    state.loading,
    state.tracks.length,
    loadMore,
  ]);
  const resizeRight = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    let width: number | null = null;
    const move = (event: PointerEvent) => {
      width = Math.round(
        Math.max(300, Math.min(520, window.innerWidth - event.clientX - 8)),
      );
      workspaceRef.current?.style.setProperty("--right-width", `${width}px`);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (width !== null) updateSettings({ now_playing_width: width });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeLeft = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const left =
      event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    let kept: number | null = null;
    const move = (event: PointerEvent) => {
      const width = event.clientX - left - 8;
      const compact = width < 170;
      if (compact !== !!stateRef.current.settings.compact_library)
        updateSettings({ compact_library: compact });
      if (!compact) {
        kept = Math.round(Math.max(250, Math.min(480, width)));
        workspaceRef.current?.style.setProperty("--left-width", `${kept}px`);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (kept !== null) updateSettings({ library_width: kept });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const libraryIds = useMemo(
    () => new Set(state.playlists.map((item) => item.id)),
    [state.playlists],
  );
  const showTrackList =
    state.route !== "home" && (!entity?.artist || displayTracks.length > 0);
  const listedTracks =
    entity?.artist && !popularMore ? displayTracks.slice(0, 5) : displayTracks;
  const albumId = state.route.startsWith("album:") ? state.route.slice(6) : "";
  const albumTrack = albumId
    ? displayTracks.find((track) => track.uri.startsWith("spotify:track:"))
    : undefined;
  const heroMotion = useMotionCover(
    albumTrack && {
      ...albumTrack,
      album: { ...albumTrack.album, id: albumId, name: entity?.title ?? "" },
    },
    state.settings.animated_covers !== false && !state.settings.reduce_motion,
  );
  // Lyrics and other views unmount the page, so its scroll position is put
  // back on return, before useRowWindow picks which rows to render.
  useLayoutEffect(() => {
    const scroll = mainScroll.current;
    if (center !== "browse" || !scroll) return;
    scroll.scrollTop = pageScroll.current;
    const remember = () => {
      if (scroll.isConnected) pageScroll.current = scroll.scrollTop;
    };
    scroll.addEventListener("scroll", remember, { passive: true });
    return () => scroll.removeEventListener("scroll", remember);
  }, [center, state.route]);
  const rows = useRowWindow(
    mainScroll,
    trackTable,
    listedTracks.length,
    `${center}:${state.route}:${compactSongs}`,
  );
  // Switching between List and Compact keeps the same song at the top.
  const rowsAbove = useRef<number | null>(null);
  useLayoutEffect(() => {
    const rows = rowsAbove.current;
    rowsAbove.current = null;
    if (rows != null && mainScroll.current && trackTable.current)
      scrollToRows(mainScroll.current, trackTable.current, rows);
  }, [compactSongs]);
  const selectRow = (
    index: number,
    keys: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => {
    const uri = listedTracks[index]?.uri;
    if (!uri) return;
    const add = keys.ctrlKey || keys.metaKey,
      anchor = selectAnchor.current;
    if (keys.shiftKey && anchor !== null) {
      const range = listedTracks
        .slice(Math.min(anchor, index), Math.max(anchor, index) + 1)
        .map((track) => track.uri);
      setSelected((old) => new Set([...(add ? old : []), ...range]));
      return;
    }
    selectAnchor.current = index;
    setSelected((old) => {
      if (!add) return new Set([uri]);
      const next = new Set(old);
      if (next.has(uri)) next.delete(uri);
      else next.add(uri);
      return next;
    });
  };
  const listedRef = useRef(listedTracks);
  listedRef.current = listedTracks;
  useEffect(() => {
    const uri = linkedSong.current;
    const index = uri
      ? listedTracks.findIndex((track) => track.uri === uri)
      : -1;
    if (!uri || index < 0) return;
    linkedSong.current = null;
    setSelected(new Set([uri]));
    selectAnchor.current = index;
    requestAnimationFrame(() =>
      mainScroll.current
        ?.querySelector<HTMLElement>(
          `.track-row[data-uri="${CSS.escape(uri)}"]`,
        )
        ?.scrollIntoView({ block: "center" }),
    );
  }, [listedTracks]);
  const anySelected = selected.size > 0;
  useEffect(() => {
    if (!anySelected) return;
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      !!target.closest("input, textarea, select, [contenteditable=true]");
    const key = (event: KeyboardEvent) => {
      if (typing(event.target)) return;
      if (event.key === "Escape") setSelected(new Set());
      else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "a"
      ) {
        event.preventDefault();
        setSelected(new Set(listedRef.current.map((track) => track.uri)));
      }
    };
    // Clicking anywhere but a song or a menu clears the selection.
    const outside = (event: PointerEvent) => {
      if (
        !(event.target as HTMLElement).closest?.(
          ".track-row, .popover, .popover-dismiss, [role=menu]",
        )
      )
        setSelected(new Set());
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
    };
  }, [anySelected]);
  const startingUp =
    sessionScreen(state) === "restoring" ||
    (sessionScreen(state) === "client" && soloistBooting);
  return (
    <div
      className={`application ${startingUp ? "starting-up" : ""} ${IS_MAC ? "macos" : ""} ${state.settings.reduce_motion ? "reduce-motion" : ""} ${immersive ? "immersive" : ""} ${immersive && windowed ? "windowed" : ""} ${state.settings.liquid_glass ? "liquid-glass" : ""} ${state.settings.liquid_glass ? "glass-refraction" : ""}`}
      style={fonts}
      onDragOver={(event) => event.preventDefault()}
      onContextMenu={(event) => {
        if (event.defaultPrevented) return;
        setSongMenu(null);
        setEntityMenu(null);
        const target = event.target as HTMLElement;
        if (target.closest('input,textarea,[contenteditable="true"]')) {
          setSongMenu(null);
          setEntityMenu(null);
          return;
        }
        event.preventDefault();
        if (!stateRef.current.profile) return;
        if (target.closest("[data-ask-dj]")) {
          if (stateRef.current.native_ready) setDJRequest(true);
          return;
        }
        const element = target.closest<HTMLElement>("[data-context-route]");
        const route = element?.dataset.contextRoute;
        if (!element || !route) {
          setSongMenu(null);
          setEntityMenu(null);
          return;
        }
        const match =
          /^(playlist|album|artist|track):([A-Za-z0-9]{22}|ytm:[A-Za-z0-9_-]{2,128})$/.exec(
            route,
          );
        if (match?.[1] === "track") {
          const current = stateRef.current,
            trackId = match[2],
            trackUri = trackId.startsWith("ytm:")
              ? `ytm:track:${trackId.slice(4)}`
              : `spotify:track:${trackId}`,
            track = [
              ...current.tracks,
              ...current.details.queue,
              ...(current.playback.item ? [current.playback.item] : []),
            ].find((item) => item.id === trackId || item.uri === trackUri);
          if (track) {
            setEntityMenu(null);
            setSongMenu({
              track,
              removable: element.dataset.removable === "true",
              x: event.clientX,
              y: event.clientY,
            });
          }
          return;
        }
        if (match || route === "liked") {
          if (target.closest(".recent-searches")) menuFromSearch.current = true;
          setSongMenu(null);
          setEntityMenu({
            kind:
              route === "liked" ? "liked" : (match![1] as EntityMenu["kind"]),
            id: match?.[2] ?? "",
            name:
              element.dataset.contextName || element.textContent?.trim() || "",
            x: event.clientX,
            y: event.clientY,
          });
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file) void importFile(file);
      }}
    >
      {state.settings.liquid_glass && <GlassRefractionFilter />}
      {state.settings.liquid_glass &&
        !(immersive && center === "lyrics" && state.playback.item) && (
          <GlassBackdrop
            track={state.playback.item}
            playing={state.playback.is_playing}
            reduceMotion={state.settings.reduce_motion}
            animatedCovers={state.settings.animated_covers !== false}
          />
        )}
      <header
        className={`topbar ${sessionScreen(state) === "client" ? "" : "signed-out"}`}
        // Empty top-bar space moves the window, but only once the pointer
        // actually moves: starting a drag on press made Windows restore a
        // maximized window on a plain click.
        onPointerDown={(event) => {
          if (event.button === 0 && event.target === event.currentTarget)
            dragStart.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerMove={(event) => {
          const start = dragStart.current;
          if (
            start &&
            Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4
          ) {
            dragStart.current = null;
            void windowHandle().startDragging();
          }
        }}
        onPointerUp={() => {
          dragStart.current = null;
        }}
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget)
            void windowHandle().toggleMaximize();
        }}
      >
        {!nativeMenuReady && <AppMenu groups={menuGroups} />}
        <div className="history-buttons">
          <button
            className="icon-button"
            title="Go back"
            disabled={
              center === "browse" &&
              !profileTrail.current.length &&
              !history.current.length
            }
            onClick={back}
          >
            <HistoryChevron back />
          </button>
          <button
            className="icon-button"
            title="Go forward"
            disabled={!future.current.length}
            onClick={forward}
          >
            <HistoryChevron back={false} />
          </button>
          {browseService && (
            <ServiceSwitch
              value={browseService}
              onChange={(service) => {
                updateSettings({ browse_provider: service });
                refreshHome(service);
                if (service === "spotify" && stateRef.current.playback.ad)
                  void call("release_ytm_ad");
                if (stateRef.current.route === "liked")
                  navigate("liked", false);
              }}
            />
          )}
        </div>
        <div className="search-group">
          <button
            className={`icon-button home-button ${state.route === "home" && center === "browse" ? "active" : ""}`}
            title="Home"
            onClick={() => navigate("home")}
          >
            {state.route === "home" && center === "browse" ? (
              // Filled while Home is open, as Spotify's is.
              <svg
                width={23}
                height={23}
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinejoin="round"
              >
                <path d="M12 3 3.5 9.8V20h5.5v-6h6v6h5.5V9.8z" />
              </svg>
            ) : (
              <Home size={23} />
            )}
          </button>
          <div className="search-box">
            <Search size={21} />
            <input
              ref={searchInput}
              aria-label="Search Spotify"
              placeholder="What do you want to play?"
              value={query}
              disabled={!state.profile}
              onChange={(event) => {
                setQuery(event.target.value);
                setSuggestionsClosed(false);
              }}
              onFocus={() => {
                setSearchFocused(true);
                setSuggestionsClosed(false);
              }}
              onBlur={(event) => {
                if (
                  (event.relatedTarget as HTMLElement | null)?.closest(
                    ".song-menu",
                  )
                )
                  return;
                setSearchFocused(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") event.currentTarget.blur();
                if (!suggestionsClosed && suggestionKeys.current?.handle(event))
                  return;
                if (event.key === "Enter" && query.trim()) {
                  event.preventDefault();
                  setSuggestionsClosed(true);
                  navigate(`search:${query.trim()}`);
                }
              }}
            />
            {!query && state.profile && (
              <span className="search-shortcut" aria-hidden="true">
                <kbd>{MODIFIER}</kbd>
                <kbd>L</kbd>
              </span>
            )}
            {query && (
              <button
                className="icon-button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery("");
                  if (state.route.startsWith("search:")) navigate("home");
                }}
              >
                <X size={17} />
              </button>
            )}
            <span className="search-divider" aria-hidden="true" />
            <button
              className={`icon-button search-browse ${browsing ? "active" : ""}`}
              aria-label="Browse"
              aria-pressed={browsing}
              title="Browse"
              disabled={!state.profile}
              onClick={() => navigate("browse")}
            >
              <svg
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {browsing ? (
                  <g fill="currentColor" strokeWidth="1.2">
                    <rect x="5.1" y="2.6" width="13.8" height="3.9" rx="0.9" />
                    <path
                      fillRule="evenodd"
                      strokeWidth="2"
                      d="M3.1 10.4h17.8l-1.8 10H5zM7.6 16a4.4 3.6 0 1 0 8.8 0a4.4 3.6 0 1 0-8.8 0z"
                    />
                  </g>
                ) : (
                  <g strokeWidth="1.4">
                    <path d="M5.4 6.7V3.7q0-1 1-1h11.2q1 0 1 1v3" />
                    <path d="M2.7 10.2h18.6l-1.9 11.1H5.1z" />
                    <ellipse
                      cx="12"
                      cy="15.7"
                      rx="2.9"
                      ry="1.9"
                      fill="currentColor"
                      stroke="none"
                    />
                  </g>
                )}
              </svg>
            </button>
            {searchFocused &&
              !suggestionsClosed &&
              !!query.trim() &&
              !!state.profile && (
                <SearchSuggestions
                  query={query}
                  keys={suggestionKeys}
                  saved={state.saved}
                  save={save}
                  menu={(track, x, y) => {
                    menuFromSearch.current = true;
                    setEntityMenu(null);
                    setSongMenu({ track, x, y });
                  }}
                  searchFor={(term) => {
                    setQuery(term);
                    setSuggestionsClosed(true);
                    navigate(`search:${term}`);
                  }}
                  open={(entry) => {
                    updateRecentSearches((list) => rememberSearch(list, entry));
                    openRecentSearch(entry);
                  }}
                  playing={{
                    track: state.playback.item?.uri,
                    context: state.playback.context,
                    playing: state.playback.is_playing,
                  }}
                  play={(entry, current) => {
                    updateRecentSearches((list) => rememberSearch(list, entry));
                    playSearch(entry, current);
                  }}
                />
              )}
            {searchFocused && !query && recentSearches.length > 0 && (
              <div
                className="recent-searches popover"
                role="listbox"
                aria-label="Recent searches"
                // Keep focus in the box so clicks land before it closes.
                onMouseDown={(event) => event.preventDefault()}
              >
                <h3>Recent searches</h3>
                {recentSearches.map((item) => (
                  <div
                    className="recent-search"
                    key={item.uri}
                    data-context-route={item.track ? undefined : item.route}
                    data-context-name={item.name}
                    onContextMenu={(event) => {
                      if (!item.track) return;
                      event.preventDefault();
                      menuFromSearch.current = true;
                      setEntityMenu(null);
                      setSongMenu({
                        track: item.track,
                        x: event.clientX,
                        y: event.clientY,
                      });
                    }}
                  >
                    <button
                      role="option"
                      aria-selected={false}
                      onClick={() => openRecentSearch(item)}
                    >
                      <Cover
                        images={item.images}
                        className={
                          item.kind === "Artist" || item.kind === "Profile"
                            ? "round"
                            : ""
                        }
                      />
                      <span>
                        <strong>{item.name}</strong>
                        <small>
                          {item.kind}
                          {item.subtitle &&
                          item.kind !== "Artist" &&
                          item.kind !== "Profile"
                            ? ` • ${item.subtitle}`
                            : ""}
                        </small>
                      </span>
                    </button>
                    <SearchPlayButton
                      item={item}
                      pausing={searchPlaying(item) && state.playback.is_playing}
                      onClick={() => playSearch(item, searchPlaying(item))}
                    />
                    <button
                      className="icon-button"
                      aria-label={`Remove ${item.name} from recent searches`}
                      onClick={() =>
                        updateRecentSearches((list) =>
                          list.filter((entry) => entry.uri !== item.uri),
                        )
                      }
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))}
                <button
                  className="recent-searches-clear"
                  onClick={() => updateRecentSearches(() => [])}
                >
                  Clear recent searches
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="top-actions">
          {state.settings.show_connection_status && (
            <ConnectionPill
              app={{
                providers: state.connected_providers ?? [],
                loginIssue: state.login_issue?.message,
                nativeReady: state.native_ready,
                nativeStatus: state.native_status,
                lyricError: state.lyric_error,
                keysRefused: Boolean(state.keys_refused),
              }}
            />
          )}
          {(followingNightly || installingNightly) && (
            <NightlyButton
              status={
                !installingNightly &&
                state.update_version?.startsWith("Nightly ")
                  ? state.update_status
                  : ""
              }
              report={state.nightly}
              checking={checkingNightly}
              automatic={state.settings.auto_build_nightly}
              onCheck={() => void checkNightly()}
              onShow={() =>
                installingNightly
                  ? setFirstBuildOpen(true)
                  : window.dispatchEvent(new Event("lyssna:show-update"))
              }
              onRestart={() => void call("app_update", { action: "install" })}
            />
          )}
          {lyssnaMember.current && (
            <button
              className="icon-button review-button"
              title={lyssnaNews ? `Lyssna: ${lyssnaNews}` : "Lyssna"}
              aria-label={lyssnaNews ? `Lyssna, ${lyssnaNews}` : "Lyssna"}
              aria-pressed={reviewing}
              onClick={() => toggleSide("review")}
            >
              <ClipboardCheck size={20} />
              {reviewWaiting + unreadNotices > 0 && (
                <span className="review-count">
                  {reviewWaiting + unreadNotices > 99
                    ? "99+"
                    : reviewWaiting + unreadNotices}
                </span>
              )}
            </button>
          )}
          <button
            className={`icon-button review-button whats-new-button ${whatsNewOpen ? "active" : ""}`}
            title={
              unseenReleases
                ? `What's New: ${unseenReleases} new release${unseenReleases === 1 ? "" : "s"}`
                : "What's New"
            }
            aria-label={
              unseenReleases
                ? `What's New, ${unseenReleases} new`
                : "What's New"
            }
            aria-pressed={whatsNewOpen}
            onClick={() => toggleSide("whats-new")}
          >
            <Bell size={20} />
            {unseenReleases > 0 && (
              <span className="review-count">
                {unseenReleases > 99 ? "99+" : unseenReleases}
              </span>
            )}
          </button>
          <ProfileMenu
            name={profileName}
            image={profileImage}
            acting={acting}
            onStopActing={() => void stopActingAs().catch(() => {})}
            current={state.profile?.id}
            loadAccounts={loadAccounts}
            onSwitch={(id) => void call("switch_account", { id })}
            onAddAccount={() => {
              const hasSpotify = Boolean(
                state.connected_providers?.some(
                  (p) => p.id === "spotify" && p.state === "connected",
                ),
              );
              if (!hasSpotify) {
                setSettingsTab("General");
              } else {
                void call("switch_account", { id: null });
              }
            }}
            onRemoveAccount={removeAccount}
            onAction={(action) => {
              const hasSpotify = Boolean(
                state.connected_providers?.some(
                  (p) => p.id === "spotify" && p.state === "connected",
                ),
              );
              if (action === "account") {
                if (!hasSpotify) {
                  setSettingsTab("General");
                } else {
                  void call("open_link", {
                    url: "https://www.spotify.com/account/overview/",
                  });
                }
              } else if (action === "profile" && state.profile) {
                if (state.profile.id.startsWith("ytm:")) {
                  setSettingsTab("General");
                } else {
                  profileTrail.current = [];
                  setProfileView({
                    user: state.profile.id,
                    hint: state.profile,
                  });
                  setCenter("profile");
                }
              } else if (action === "recents") navigate("recent");
              else if (action === "settings")
                setSettingsTab(
                  lastSettingsTab(
                    state.settings.settings_remember_place !== false,
                  ),
                );
              else void call("sign_out");
            }}
          />
        </div>
        {!IS_MAC && (
          <div className="window-controls">
            <button
              aria-label="Minimize window"
              onClick={() => void windowHandle().minimize()}
            >
              <Minus size={15} />
            </button>
            <button
              aria-label="Maximize or restore window"
              onClick={() => void windowHandle().toggleMaximize()}
            >
              <Square size={13} />
            </button>
            <button
              className="window-close"
              aria-label="Close window"
              onClick={() => void windowHandle().close()}
            >
              <X size={18} />
            </button>
          </div>
        )}
      </header>
      <div
        ref={workspaceRef}
        className="workspace"
        style={
          {
            "--right-width": `${sidebar ? rightWidth : 0}px`,
            ...(leftWidth ? { "--left-width": `${leftWidth}px` } : {}),
          } as CSSProperties
        }
        inert={!state.profile}
      >
        <aside
          className={`library-panel ${state.settings.compact_library ? "compact-library" : ""}`}
        >
          <DownloadingBar
            status={downloads.status}
            compact={state.settings.compact_library}
          />
          <div className="library-heading">
            <button
              className="text-link"
              onClick={() =>
                updateSettings({
                  compact_library: !state.settings.compact_library,
                })
              }
            >
              <Library size={20} />
              <strong>Your Library</strong>
            </button>
            <div>
              <button
                className="icon-button"
                title="Create folder"
                onClick={() => setFolderDialog(true)}
              >
                <FolderPlus size={18} />
              </button>
            </div>
          </div>
          <div className="library-filters">
            {[
              ["playlists", "Playlists"],
              ["owned", "By you"],
              ["collaborative", "Collaborative"],
              ["albums", "Albums"],
              ["artists", "Artists"],
              // Spotify offers this chip once something is downloaded.
              ...(downloads.status.collections.length
                ? [["downloaded", "Downloaded"]]
                : []),
            ].map(([key, label]) => (
              <button
                key={key}
                className={`chip ${libraryFilter === key ? "selected" : ""}`}
                aria-pressed={libraryFilter === key}
                // Clicking the chosen chip again shows everything.
                onClick={() =>
                  setLibraryFilter((current) => (current === key ? "" : key))
                }
              >
                {label}
              </button>
            ))}
          </div>
          <div className="library-tools">
            <label className="library-search">
              <Search size={16} />
              <input
                placeholder="Search in your library"
                aria-label="Search library"
                value={libraryQuery}
                onChange={(event) => setLibraryQuery(event.target.value)}
              />
            </label>
            <LibrarySortMenu
              sort={folderSort}
              view={libraryView}
              onSort={(sort) =>
                updateSettings(
                  openFolder
                    ? {
                        library_folder_sorts: {
                          ...state.settings.library_folder_sorts,
                          [openFolder.folder.id]: sort,
                        },
                      }
                    : { library_sort: sort },
                )
              }
              onView={(library_view) => updateSettings({ library_view })}
            />
          </div>
          <div className={`library-list library-view-${libraryView}`}>
            {openFolder && (
              <div className="library-folder-header">
                <button
                  className="icon-button"
                  title="Back"
                  aria-label="Back"
                  onClick={() => setFolderPath((path) => path.slice(0, -1))}
                >
                  <ChevronLeft size={20} />
                </button>
                <strong>{openFolder.folder.name}</strong>
              </div>
            )}
            <div
              className={`library-liked ${nowPlayingRoute === "liked" ? "playing" : ""}`}
              hidden={
                !!openFolder ||
                !showingPlaylists ||
                browseService === "youtube_music" ||
                (libraryFilter === "downloaded" &&
                  !inDownloads(downloads.status, likedUri))
              }
            >
              <button
                className={`library-item ${state.route === "liked" ? "current" : ""}`}
                data-context-route="liked"
                data-context-name="Liked Songs"
                onClick={() => navigate("liked")}
                {...prefetchOn("liked")}
              >
                <div className="liked-cover">
                  <Heart size={22} fill="currentColor" />
                </div>
                <div>
                  <strong>Liked Songs</strong>
                  <small>
                    {isDownloaded(downloads.status, likedUri) && (
                      <DownloadedMark />
                    )}
                    Playlist · Pinned
                  </small>
                </div>
              </button>
              {playingMark("liked")}
              {coverPlay("Liked Songs", playLiked, "liked")}
            </div>
            {openFolder ? (
              <>
                {sortLibrary(openFolder.entries, folderSort, entryFacts).map(
                  libraryEntry,
                )}
                {!openFolder.entries.length && (
                  <p className="empty-library">This folder is empty.</p>
                )}
              </>
            ) : (
              libraryRows.map((item) =>
                item.local
                  ? localFilesRow
                  : item.entry
                    ? libraryEntry(item.entry)
                    : collectionEntry(item.row),
              )
            )}
            {!openFolder &&
              showingPlaylists &&
              state.settings.folders.map((folder, index) => (
                <details
                  className="library-folder"
                  key={`${folder.name}-${index}`}
                >
                  <summary>
                    {folder.name}
                    <span>{folder.playlist_ids.length}</span>
                  </summary>
                  {state.playlists
                    .filter((playlist) =>
                      folder.playlist_ids.includes(playlist.id),
                    )
                    .map((playlist) => (
                      <button
                        className="library-item"
                        key={playlist.id}
                        data-context-route={`playlist:${playlist.id}`}
                        data-context-name={playlist.name}
                        onClick={() => navigate(`playlist:${playlist.id}`)}
                        {...prefetchOn(`playlist:${playlist.id}`)}
                      >
                        <Cover images={playlist.images} />
                        <div>
                          <strong>{playlist.name}</strong>
                          <small>Playlist</small>
                        </div>
                      </button>
                    ))}
                </details>
              ))}
            {(libraryFilter === "albums" || libraryFilter === "artists") &&
              savedCollection &&
              !collectionRows.length && (
                <p className="empty-library">
                  {libraryQuery
                    ? "Nothing matches."
                    : libraryFilter === "albums"
                      ? "Albums you save appear here."
                      : "Artists you follow appear here."}
                </p>
              )}
            {(libraryFilter === "albums" || libraryFilter === "artists") &&
              !savedCollection && <p className="empty-library">Loading…</p>}
            {showingPlaylists &&
              !visibleLibrary.length &&
              !collectionRows.length &&
              state.playlists.length > 0 && (
                <p className="empty-library">
                  {libraryFilter === ""
                    ? "Nothing matches."
                    : libraryFilter === "downloaded" && !libraryQuery
                      ? "Playlists and albums you download appear here."
                      : "No playlists match."}
                </p>
              )}
          </div>
        </aside>
        <div
          className="panel-resizer library-resizer"
          title="Resize Your Library"
          onPointerDown={resizeLeft}
        />
        <main
          className={`center-panel ${center === "lyrics" ? "showing-lyrics" : ""}`}
        >
          {offline && (
            <div className="offline-banner" role="status">
              You're offline. Only downloaded songs play.
            </div>
          )}
          {(center === "browse" || center === "profile") && (
            <WrappedResume account={state.profile?.id} onResume={openWrapped} />
          )}
          {center === "wrapped" && state.profile ? (
            <Suspense fallback={null}>
              <WrappedView
              account={state.profile.id}
              playingUri={state.playback.item?.uri}
              playing={state.playback.is_playing}
              track={state.playback.item ?? undefined}
              positionMs={state.playback.progress_ms ?? 0}
              observedAt={state.observed_at}
              volume={
                state.playback.device.volume_percent ??
                state.settings.volume_percent ??
                100
              }
              reduceMotion={!!state.settings.reduce_motion}
              animatedCovers={
                state.settings.animated_covers !== false &&
                !state.settings.reduce_motion
              }
              canvasUrl={state.canvas_url}
              playlists={wrappedPlaylists}
              libraryIds={libraryIds}
              lyrics={
                sidebar ? undefined : (
                  <TimedLyricsPreview state={state} onPlayer={play} />
                )
              }
              onPause={() => play({ command: "pause" })}
              onResume={() => play({ command: "play" })}
              onSeek={(positionMs) => play({ command: "seek", positionMs })}
              onOpenPlaylist={(id) => {
                setCenter("browse");
                navigate(`playlist:${id}`);
              }}
              onAddPlaylist={async (id) => {
                await rpc("wrapped_save_playlist", { id });
                // The library refresh then fills in its cover.
                const { playlists } = stateRef.current;
                if (!playlists.some((item) => item.id === id))
                  dispatch({
                    type: "library",
                    playlists: [
                      {
                        id,
                        name: `Your Top Songs ${new Date().getFullYear()}`,
                        images: [],
                        owner: { id: "spotify", display_name: "Spotify" },
                        collaborative: false,
                        added_at: Date.now(),
                      },
                      ...playlists,
                    ],
                  });
              }}
              onPlay={(uris, offset) =>
                play({ command: "play_uris", uris, offset })
              }
              onPlayAt={(uri, positionMs) =>
                play({ command: "play", uri, positionMs })
              }
              isSaved={(uri) => !!state.saved[uri]}
              onSaveSong={(uri) => {
                dispatch({ type: "saved", uri, saved: true });
                void call("save_item", { uri, saved: true });
              }}
              onClose={() => setCenter("browse")}
            />
            </Suspense>
          ) : center === "ttml" ? (
            <Suspense fallback={null}>
              <TtmlCreator
              state={state}
              onPlayer={play}
              onToggle={toggle}
              onSpeed={setSpeed}
              playbar={
                center === "ttml"
                  ? {
                      wave: creatorWave,
                      speed: creatorSpeed,
                      extras: creatorExtras,
                      play: creatorPlay,
                    }
                  : undefined
              }
              onClose={() => setCenter("lyrics")}
              reviewer={reviewer}
              moderator={MODERATOR_ROLES.includes(lyssnaRole ?? "")}
              admin={lyssnaRole === "admin"}
              publishes={PUBLISHING_ROLES.includes(lyssnaRole ?? "")}
              signedOut={lyssnaRole === null}
              marksInstrumental={marksInstrumental}
              unmarksInstrumental={marksInstrumental}
              onReview={() => {
                if (!reviewing) toggleSide("review");
              }}
              renderPreview={(lyrics, live) => (
                <ReviewQuoteArea
                  uri={state.playback.item?.uri}
                  lyrics={lyrics}
                  onNotice={notify}
                >
                  <LyricsPage
                    state={{
                      ...state,
                      ...live,
                      settings: draftSettings,
                      lyrics,
                      lyric_error: "",
                    }}
                    onCanvasActive={setCanvasInLyrics}
                    immersive={immersive}
                    onPlayer={play}
                    onAlbum={openAlbum}
                    onArtist={openArtist}
                    onImport={() => {}}
                    onRetry={() => {}}
                    onSave={save}
                  />
                </ReviewQuoteArea>
              )}
              notify={notify}
              onParse={(filename, contents, durationMs) =>
                rpc<Lyrics>("parse_lyric_file", {
                  filename,
                  contents,
                  durationMs,
                })
              }
              onApply={(filename, contents) =>
                rpc("import_lyrics", {
                  filename,
                  contents,
                  mode: "persistent",
                }).then(
                  () => {
                    notify("Lyrics saved for this song.");
                    return true;
                  },
                  (error) => {
                    notify(String(error), true);
                    return false;
                  },
                )
              }
            />
            </Suspense>
          ) : center === "lyrics" ? (
            <ReviewQuoteArea
              interactive={state.settings.lyrics_interactive_menu}
              moderator={MODERATOR_ROLES.includes(lyssnaRole ?? "")}
              uri={state.playback.item?.uri}
              lyrics={draftLyrics ?? state.lyrics}
              onNotice={notify}
            >
              <LyricsPage
                state={
                  draftLyrics
                    ? {
                        ...state,
                        settings: lyricsSettings,
                        lyrics: draftLyrics,
                        lyric_error: "",
                      }
                    : lyricsSettings === state.settings
                      ? state
                      : { ...state, settings: lyricsSettings }
                }
                onCanvasActive={setCanvasInLyrics}
                immersive={immersive}
                onPlayer={play}
                onAlbum={openAlbum}
                onArtist={openArtist}
                onImport={() => setTtmlOpen("load")}
                onRetry={() => void call("retry_lyrics")}
                notify={notify}
                marksInstrumental={marksInstrumental}
                onCreate={() => {
                  if (!state.settings.ttml_creator)
                    updateSettings({ ttml_creator: true });
                  setCenter("ttml");
                }}
                onSave={save}
                queueOpen={sidebar && panel === "queue"}
                // The website reaches the Lyrics page only from the
                // creator, so the way back always shows there.
                banner={
                  (draftLyrics || __LYSSNA_WEB__) &&
                  playingUri && (
                    <div className="ttml-draft-banner" role="status">
                      <span>Showing your TTML draft</span>
                      <button onClick={() => setCenter("ttml")}>
                        Back to Creator
                      </button>
                      {!__LYSSNA_WEB__ && (
                        <button
                          onClick={() => {
                            dismissDraft(playingUri);
                          }}
                        >
                          Original lyrics
                        </button>
                      )}
                      <button
                        aria-pressed={draftReviewer}
                        title="Show the draft with the TTML Reviewer's settings"
                        onClick={() => setReviewerOverride(!draftReviewer)}
                      >
                        Reviewer mode
                      </button>
                    </div>
                  )
                }
              >
                <div
                  className="lyrics-toolbar"
                  role="toolbar"
                  aria-label="Lyrics"
                >
                  <LyricsToggles
                    settings={state.settings}
                    onSettings={updateSettings}
                    glide={(update) =>
                      animateLayout(
                        update,
                        "lyrics",
                        state.settings.reduce_motion,
                      )
                    }
                  />
                  <YtmVideoToggle
                    uri={playingUri}
                    settings={state.settings}
                    onSettings={updateSettings}
                  />
                  {pinnedEffects.buttons}
                  <span className="toolbar-divider" aria-hidden="true" />
                  {sourcePicker.button}
                  {ytmTimingUri && (
                    <button
                      className={`icon-button ${timingMenu || (songVideo.video ? songVideo.draft !== null : state.settings.lyric_song_offsets?.[ytmTimingUri]) ? "active" : ""}`}
                      title="YouTube Music timing"
                      data-icon="timing"
                      aria-haspopup="dialog"
                      aria-expanded={!!timingMenu}
                      onClick={(event) => {
                        if (timingMenu) return setTimingMenu(null);
                        const box = event.currentTarget.getBoundingClientRect();
                        setTimingMenu({ x: box.left, y: box.bottom + 8 });
                      }}
                    >
                      <TimingIcon />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    title="Load TTML"
                    data-icon="upload"
                    onClick={() => setTtmlOpen("load")}
                  >
                    <UploadIcon />
                  </button>
                  <RefreshLyrics settings={state.settings} notify={notify} />
                  {!__LYSSNA_WEB__ && (
                    <button
                      className={`icon-button ${windowed ? "active" : ""}`}
                      title={windowed ? "Exit Cinema mode" : "Cinema mode"}
                      data-icon="cinema-mode"
                      aria-pressed={windowed}
                      onClick={() => void fullscreen(undefined, "cinema")}
                    >
                      <CinemaModeIcon />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    title="Full screen"
                    data-icon="fullscreen"
                    onClick={(event) =>
                      void fullscreen(
                        undefined,
                        event.shiftKey && !__LYSSNA_WEB__
                          ? "cinema"
                          : "display",
                      )
                    }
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
                </div>
              </LyricsPage>
            </ReviewQuoteArea>
          ) : center === "profile" ? (
            profileView && (
              <ProfilePage
                key={`${profileView.user}:${profileView.section ?? ""}`}
                user={profileView.user}
                hint={profileView.hint}
                section={profileView.section}
                ready={state.native_ready}
                onNavigate={homeNavigate}
                onPlay={homePlay}
                onUser={(user, hint) => {
                  profileTrail.current.push(profileView);
                  setProfileView({ user, hint });
                }}
                onSection={(section) => {
                  profileTrail.current.push(profileView);
                  setProfileView({ ...profileView, section });
                }}
                onOpen={(url) => void call("open_link", { url })}
                onNotice={notify}
              />
            )
          ) : state.route.startsWith("artist-shelf:") ? (
            <div className="browse-scroll" ref={mainScroll}>
              {(() => {
                const rest = state.route.slice("artist-shelf:".length);
                const sep = rest.lastIndexOf(":");
                const artist = sep >= 0 ? rest.slice(0, sep) : rest;
                const index = sep >= 0 ? rest.slice(sep + 1) : "0";
                const section =
                  state.pages[`artist:${artist}`]?.info?.overview?.sections?.[
                    Number(index)
                  ];
                return section ? (
                  <div className="artist-shelf-page">
                    <h1>{section.title}</h1>
                    <Shelf
                      section={section}
                      navigate={openCard}
                      play={homePlay}
                      ready={anyProviderReady}
                      defaultExpanded
                      page
                    />
                  </div>
                ) : (
                  <p className="discography-message">
                    Open the artist again to see this list.
                  </p>
                );
              })()}
            </div>
          ) : state.route.startsWith("discography:") ? (
            <div className="browse-scroll" ref={mainScroll}>
              <DiscographyPage
                artistId={state.route.slice("discography:".length)}
                artistName={
                  state.pages[
                    `artist:${state.route.slice("discography:".length)}`
                  ]?.info?.title ?? "Discography"
                }
                ready={anyProviderReady}
                onOpenAlbum={openAlbum}
                onPlay={(context) => play({ command: "play_home", context })}
                onPlaySong={playQueued}
              />
            </div>
          ) : state.route === "browse" || state.route.startsWith("browse:") ? (
            <div className="browse-scroll" ref={mainScroll}>
              <BrowsePage
                route={state.route}
                navigate={homeNavigate}
                play={homePlay}
                ready={anyProviderReady}
              />
            </div>
          ) : state.route === "recent" ? (
            <div className="browse-scroll" ref={mainScroll}>
              <RecentsPage
                tracks={state.tracks}
                playlists={state.playlists}
                loading={state.loading}
                onOpen={(route) => navigate(route)}
                onPlay={playTrack}
              />
            </div>
          ) : state.route.startsWith("search:") ? (
            <div className="browse-scroll search-scroll" ref={mainScroll}>
              <SearchPage
                key={state.route}
                state={state}
                navigate={homeNavigate}
                play={homePlay}
                playTrack={playTrack}
                openArtist={openArtist}
                openAlbum={openAlbum}
                save={save}
                follow={follow}
                retry={() => navigate(state.route, false)}
                remember={(entry: SearchEntry) =>
                  updateRecentSearches((list) => rememberSearch(list, entry))
                }
                openUser={(user, hint) => {
                  profileTrail.current = [];
                  setProfileView({ user, hint });
                  setCenter("profile");
                }}
                addResults={(results) =>
                  dispatch({ type: "search_more", key: state.route, results })
                }
                notify={notify}
              />
            </div>
          ) : (
            <div className="browse-scroll" ref={mainScroll}>
              {state.route === "home" ? (
                <HomePage
                  data={homeData}
                  playlists={state.playlists}
                  loading={state.home_loading}
                  error={state.home_error}
                  ready={anyProviderReady}
                  navigate={homeNavigate}
                  play={homePlay}
                  dj={hideDJ ? undefined : startDJ}
                  wrapped={hasWrapped ? openWrapped : undefined}
                  refresh={refreshHome}
                  saved={state.saved}
                  onSave={handleHomeSave}
                />
              ) : (
                <>
                  {artistPage && (
                    <div
                      className={`artist-sticky ${heroGone ? "shown" : ""}`}
                      style={{ "--hero": heroColor } as CSSProperties}
                      aria-hidden={!heroGone}
                    >
                      <button
                        className="primary-play"
                        tabIndex={heroGone ? 0 : -1}
                        aria-label={`Play ${title}`}
                        onClick={() =>
                          play({
                            command: "play_home",
                            context: routeToContextUri(state.route),
                          })
                        }
                      >
                        <Play size={22} fill="currentColor" />
                      </button>
                      <strong>{title}</strong>
                    </div>
                  )}
                  <div
                    className={`entity-header ${artistPage ? "artist-header" : ""}`}
                    style={{ "--hero": heroColor } as CSSProperties}
                  >
                    <section
                      ref={heroRef}
                      className={`page-hero ${artistPage ? `artist-hero ${artistFallback ? "artist-fallback" : ""}` : ""}`}
                      style={
                        artistPage && !artistFallback && artistBanner
                          ? {
                              backgroundImage: `linear-gradient(0deg,#000c,#0000 65%),url("${artistBanner}")`,
                            }
                          : undefined
                      }
                    >
                      {artistFallback ? (
                        <Cover
                          images={heroImages}
                          className="hero-cover"
                          contextRoute={state.route}
                          contextName={title}
                        />
                      ) : likedRoute ? (
                        <div className="liked-cover hero-cover">
                          <Heart size={84} fill="currentColor" />
                        </div>
                      ) : localRoute ? (
                        <div className="liked-cover local-cover hero-cover">
                          <Folder size={84} fill="currentColor" />
                        </div>
                      ) : ownPlaylist && !artistPage ? (
                        // Like Spotify, your own playlist's cover opens Edit details.
                        <button
                          className="hero-cover hero-cover-edit"
                          aria-label="Choose photo"
                          onClick={() => openEditDialog(ownPlaylist)}
                        >
                          <Cover
                            images={heroImages ?? []}
                            contextRoute={state.route}
                            contextName={title}
                          />
                          <span className="hero-cover-hint" aria-hidden="true">
                            <Pencil size={40} />
                            Choose photo
                          </span>
                        </button>
                      ) : (
                        (!!entity?.images.length ||
                          !!playlist?.images.length) &&
                        !artistPage && (
                          <button
                            className="hero-cover hero-cover-zoom"
                            aria-label="View cover"
                            onClick={() => setCoverView(true)}
                          >
                            <Cover
                              images={heroImages}
                              motion={heroMotion}
                              contextRoute={state.route}
                              contextName={title}
                            />
                          </button>
                        )
                      )}
                      {coverView && heroImages?.length && (
                        <CoverViewer
                          images={heroImages}
                          title={title}
                          motion={heroMotion}
                          onClose={closeCoverView}
                        />
                      )}
                      <div className="hero-copy">
                        {!artistPage && (
                          <span className="eyebrow">
                            {state.route.startsWith("album:")
                              ? albumTypeLabel(entity?.album?.album_type)
                              : state.route.startsWith("search:")
                                ? "Search"
                                : state.route === "queue"
                                  ? "Up next"
                                  : "Playlist"}
                          </span>
                        )}
                        <h1 className={titleSize(title)}>
                          <span
                            data-context-route={state.route}
                            data-context-name={title}
                            className={
                              ownPlaylist ? "editable-title" : undefined
                            }
                            title={ownPlaylist ? "Edit details" : undefined}
                            onClick={
                              ownPlaylist
                                ? () => openEditDialog(ownPlaylist)
                                : undefined
                            }
                          >
                            {title}
                          </span>
                        </h1>
                        {artistPage && artistVerified && (
                          <p className="artist-verified">
                            <VerifiedBadge />
                            <span>Verified by Spotify</span>
                          </p>
                        )}
                        {artistPage && monthlyListeners != null && (
                          <p className="artist-monthly">
                            {monthlyListeners.toLocaleString(undefined, {
                              notation: "compact",
                              maximumFractionDigits: 1,
                            })}{" "}
                            monthly listeners
                          </p>
                        )}
                        {state.route.startsWith("playlist:") &&
                          entity?.subtitle &&
                          entity.subtitle !== playlistInfo?.owner && (
                            <p className="hero-description">
                              <SpotifyText
                                text={entity.subtitle}
                                navigate={homeNavigate}
                              />
                            </p>
                          )}
                        {!artistPage && (
                          <p
                            className={`hero-meta ${entity?.album ? "" : "playlist-meta"}`}
                          >
                            {entity?.album ? (
                              <strong>
                                <ArtistLinks
                                  artists={entity.album.artists || []}
                                  onArtist={openArtist}
                                />
                              </strong>
                            ) : (
                              <>
                                {ownerImage && (
                                  <img
                                    className="hero-owner"
                                    src={ownerImage}
                                    alt=""
                                  />
                                )}
                                <strong>
                                  {personalizedMix
                                    ? `Made for ${profileName}`
                                    : ownerName}
                                </strong>
                              </>
                            )}
                            {entity?.album?.release_date && (
                              <span>
                                {entity.album.release_date.slice(0, 4)}
                              </span>
                            )}
                            {heroSongCount != null && (
                              <span>
                                {heroSongCount} songs
                                {heroDuration != null &&
                                  `, ${longDuration(heroDuration)}`}
                              </span>
                            )}
                          </p>
                        )}
                      </div>
                    </section>
                    {!state.route.startsWith("search:") && (
                      <div className="browse-actions">
                        <button
                          className="primary-play"
                          title={`Play ${title}`}
                          onClick={() => {
                            if (state.route.startsWith("artist:"))
                              play({
                                command: "play_context",
                                context: routeToContextUri(state.route),
                              });
                            else {
                              const index = displayTracks.findIndex(playable);
                              if (index >= 0)
                                playTrack(displayTracks[index], index);
                            }
                          }}
                        >
                          <Play fill="currentColor" size={24} />
                        </button>
                        <button
                          className={`icon-button action-icon ${state.playback.shuffle_state ? "active" : ""}`}
                          title={
                            state.playback.shuffle_state
                              ? "Turn off shuffle"
                              : "Turn on shuffle"
                          }
                          onClick={() =>
                            play({
                              command: "shuffle",
                              enabled: !state.playback.shuffle_state,
                            })
                          }
                        >
                          <Shuffle size={28} />
                        </button>
                        {(/^(playlist|album):/.test(state.route) ||
                          (state.route === "liked" && state.profile)) && (
                          <DownloadButton
                            status={downloads.status}
                            uri={
                              state.route === "liked"
                                ? `spotify:user:${state.profile?.id}:collection`
                                : `spotify:${state.route}`
                            }
                            name={title}
                            image={heroImages?.[0]?.url}
                            tracks={state.tracks.map((track) => track.uri)}
                          />
                        )}
                        {state.route.startsWith("playlist:") &&
                          (() => {
                            const [, playlistId] = splitRoute(state.route);
                            const inLibrary = state.playlists.some(
                              (item) => item.id === playlistId,
                            );
                            const playlistUri = routeToContextUri(state.route);
                            return (
                              <button
                                className={`icon-button action-icon save-track ${inLibrary ? "is-saved" : ""}`}
                                title={
                                  inLibrary
                                    ? "Remove from Your Library"
                                    : "Add to Your Library"
                                }
                                aria-label={
                                  inLibrary
                                    ? `Remove ${title} from Your Library`
                                    : `Add ${title} to Your Library`
                                }
                                onClick={() => {
                                  if (inLibrary) {
                                    const entry = state.playlists.find(
                                      (item) => item.id === playlistId,
                                    );
                                    if (entry)
                                      setRemoveDialog({
                                        id: entry.id,
                                        name: entry.name,
                                        own: isOwnedPlaylist(entry, state),
                                      });
                                  } else {
                                    void call("save_item", {
                                      uri: playlistUri,
                                      saved: true,
                                    });
                                  }
                                }}
                              >
                                {inLibrary ? (
                                  <CircleCheck
                                    size={26}
                                    fill="currentColor"
                                    stroke="#000"
                                  />
                                ) : (
                                  <CirclePlus size={26} />
                                )}
                              </button>
                            );
                          })()}
                        {state.route.startsWith("album:") &&
                          (() => {
                            const uri = routeToContextUri(state.route);
                            const inLibrary = albumSaved(uri);
                            const label = inLibrary
                              ? "Remove from Your Library"
                              : "Add to Your Library";
                            return (
                              <button
                                className={`icon-button action-icon save-track ${inLibrary ? "is-saved" : ""}`}
                                title={label}
                                aria-pressed={inLibrary}
                                onClick={() => saveAlbum(uri)}
                              >
                                {inLibrary ? (
                                  <CircleCheck
                                    size={26}
                                    fill="currentColor"
                                    stroke="#000"
                                  />
                                ) : (
                                  <CirclePlus size={26} />
                                )}
                              </button>
                            );
                          })()}
                        {/^(playlist|album|artist):/.test(state.route) && (
                          <button
                            className="icon-button action-icon"
                            title="More options"
                            aria-label={`More options for ${title}`}
                            aria-haspopup="menu"
                            onClick={(event) => {
                              const rect =
                                event.currentTarget.getBoundingClientRect();
                              const [kind, id] = splitRoute(state.route);
                              setSongMenu(null);
                              setEntityMenu({
                                kind: kind as EntityMenu["kind"],
                                id,
                                name: title,
                                x: rect.left,
                                y: rect.bottom + 6,
                              });
                            }}
                          >
                            <MoreHorizontal size={28} />
                          </button>
                        )}
                        {entity?.artist &&
                          (() => {
                            const artist = entity.artist;
                            const following =
                              !!state.saved[
                                artist.uri || `spotify:artist:${artist.id}`
                              ];
                            return (
                              <button
                                className="pill outline"
                                aria-pressed={following}
                                onClick={() => follow(artist)}
                              >
                                {following ? "Following" : "Follow"}
                              </button>
                            );
                          })()}
                        {collection && (
                          <div className="song-filters">
                            <small aria-live="polite">
                              {filtering
                                ? `${displayTracks.length} songs${state.more ? " · loading the rest…" : ""}`
                                : ""}
                            </small>
                            {songSearch || songQuery ? (
                              <label className="playlist-search">
                                <Search size={16} />
                                <input
                                  autoFocus
                                  aria-label="Search songs in this playlist"
                                  placeholder="Search in playlist"
                                  value={songQuery}
                                  onChange={(event) =>
                                    setSongQuery(event.target.value)
                                  }
                                  onBlur={() => setSongSearch(false)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Escape") {
                                      setSongQuery("");
                                      setSongSearch(false);
                                    }
                                  }}
                                />
                                {songQuery && (
                                  <button
                                    type="button"
                                    className="playlist-search-clear"
                                    aria-label="Clear search"
                                    title="Clear search"
                                    // Keeps the input focused so the box stays open for a new search.
                                    onMouseDown={(event) =>
                                      event.preventDefault()
                                    }
                                    onClick={() => setSongQuery("")}
                                  >
                                    <X size={14} />
                                  </button>
                                )}
                              </label>
                            ) : (
                              <button
                                className="icon-button"
                                title="Search in playlist"
                                onClick={() => setSongSearch(true)}
                              >
                                <Search size={18} />
                              </button>
                            )}
                            <SongSortMenu
                              sort={songSort}
                              age={songAge}
                              length={songLength}
                              view={state.settings.songs_view ?? "list"}
                              onView={(songs_view) => {
                                if (mainScroll.current && trackTable.current)
                                  rowsAbove.current = rowsScrolled(
                                    mainScroll.current,
                                    trackTable.current,
                                  );
                                updateSettings({ songs_view });
                              }}
                              onSort={setSongSort}
                              onAge={setSongAge}
                              onLength={setSongLength}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
              <div className={entity?.artist ? "artist-top" : "track-section"}>
                <section>
                  {entity?.artist && displayTracks.length > 0 && (
                    <div className="browse-section-title">
                      <h2>Popular</h2>
                    </div>
                  )}
                  {showTrackList && (
                    <>
                      <div
                        ref={trackTable}
                        className={`track-table ${showPlays ? "collection-table" : ""} ${dated ? "dated-table" : ""} ${entity?.album ? "album-table" : ""} ${compactSongs ? "compact" : ""} ${columns.movable ? "ordered-columns" : ""}`}
                        style={columns.style}
                      >
                        <div className="track-table-head">
                          <span>#</span>
                          {compactSongs ? (
                            <span className="track-title-head">
                              <span>{headerSort("title", "Title")}</span>
                              <span>Artist</span>
                            </span>
                          ) : (
                            <span>{headerSort("title", "Title")}</span>
                          )}
                          <span {...columns.heading("album")}>
                            {entity?.artist
                              ? "Streams"
                              : entity?.album
                                ? "Plays"
                                : headerSort("album", "Album")}
                          </span>
                          {dated && (
                            <span {...columns.heading("added")}>
                              {headerSort("added", "Date added")}
                            </span>
                          )}
                          {showPlays && (
                            <span {...columns.heading("plays")}>Plays</span>
                          )}
                          <span>
                            {headerSort(
                              "duration",
                              "Duration",
                              <Clock3 size={16} />,
                            )}
                          </span>
                        </div>
                        {rows.before > 0 && (
                          <div
                            className="track-spacer"
                            style={{ height: rows.before }}
                            aria-hidden="true"
                          />
                        )}
                        {listedTracks
                          .slice(rows.start, rows.end)
                          .map((track, offset) => {
                            const index = rows.start + offset;
                            const current =
                              playedUri(track) === playingUri &&
                              (playingIndex ?? index) === index;
                            return (
                              <div
                                title={
                                  notDownloaded(track)
                                    ? "Not downloaded. Connect to the internet to play it."
                                    : track.stand_in
                                      ? "Plays from your Local Files"
                                      : track.unavailable
                                        ? "This song is not available on Spotify"
                                        : undefined
                                }
                                aria-selected={selected.has(track.uri)}
                                data-uri={track.uri}
                                className={`track-row ${current ? "playing" : ""} ${selected.has(track.uri) ? "selected" : ""} ${track.unavailable && !track.stand_in ? "unavailable" : ""} ${reorderable && dropAt === index ? "drop-before" : ""} ${reorderable && dropAt === displayTracks.length && index === displayTracks.length - 1 ? "drop-after" : ""}`}
                                key={`${track.uri}-${index}`}
                                draggable={reorderable}
                                onDragStart={(event) => {
                                  // Unfiltered playlist order: row = position.
                                  dragRow.current = index;
                                  event.dataTransfer.effectAllowed = "move";
                                }}
                                onDragOver={(event) => {
                                  if (dragRow.current === null) return;
                                  event.preventDefault();
                                  const box =
                                    event.currentTarget.getBoundingClientRect();
                                  setDropAt(
                                    event.clientY > box.top + box.height / 2
                                      ? index + 1
                                      : index,
                                  );
                                }}
                                onDrop={(event) => {
                                  event.preventDefault();
                                  const from = dragRow.current;
                                  dragRow.current = null;
                                  setDropAt(null);
                                  if (from === null || dropAt === null) return;
                                  // Dropping before `dropAt` in the old order.
                                  moveInPlaylist(
                                    from,
                                    dropAt > from ? dropAt - 1 : dropAt,
                                  );
                                }}
                                onDragEnd={() => {
                                  dragRow.current = null;
                                  setDropAt(null);
                                }}
                                onClick={(event) => {
                                  // Links and buttons keep their own clicks.
                                  if (
                                    (event.target as HTMLElement).closest(
                                      "a, button",
                                    )
                                  )
                                    return;
                                  selectRow(index, event);
                                }}
                                onDoubleClick={(event) => {
                                  // The title already played on its first click.
                                  if (
                                    !(event.target as HTMLElement).closest(
                                      ".track-name",
                                    )
                                  )
                                    playTrack(track, index);
                                }}
                                onMouseEnter={() => prefetchCanvas(track.uri)}
                                onContextMenu={(event) => {
                                  // Anywhere on the row opens the song menu;
                                  // artist and album links keep their own menus.
                                  const link = (
                                    event.target as HTMLElement
                                  ).closest<HTMLElement>(
                                    "[data-context-route]",
                                  );
                                  if (
                                    link &&
                                    !link.dataset.contextRoute?.startsWith(
                                      "track:",
                                    )
                                  )
                                    return;
                                  event.preventDefault();
                                  setEntityMenu(null);
                                  // The menu acts on the whole selection when
                                  // opened on one of its songs; otherwise the
                                  // song alone is selected, as in Spotify.
                                  const group =
                                    selected.has(track.uri) && selected.size > 1
                                      ? listedTracks.filter((item) =>
                                          selected.has(item.uri),
                                        )
                                      : undefined;
                                  if (!selected.has(track.uri)) {
                                    selectAnchor.current = index;
                                    setSelected(new Set([track.uri]));
                                  }
                                  setSongMenu({
                                    track,
                                    tracks: group,
                                    fromList: true,
                                    x: event.clientX,
                                    y: event.clientY,
                                  });
                                }}
                              >
                                <div className="track-number">
                                  <span>
                                    {current && state.playback.is_playing ? (
                                      <LevelBars
                                        className="equalizer"
                                        live={playingHere}
                                      />
                                    ) : (
                                      index + 1
                                    )}
                                  </span>
                                  <button
                                    className="row-play"
                                    disabled={!playable(track)}
                                    title={
                                      current && state.playback.is_playing
                                        ? "Pause"
                                        : "Play"
                                    }
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      if (current && state.playback.is_playing)
                                        play({ command: "pause" });
                                      else playTrack(track, index);
                                    }}
                                  >
                                    {current && state.playback.is_playing ? (
                                      <Pause size={17} fill="currentColor" />
                                    ) : (
                                      <Play size={17} fill="currentColor" />
                                    )}
                                  </button>
                                </div>
                                <div className="track-cell">
                                  <Cover
                                    images={
                                      track.album.images.length
                                        ? track.album.images
                                        : entity?.album?.images
                                    }
                                  />
                                  <div>
                                    {compactSongs && (
                                      <ExplicitBadge track={track} />
                                    )}
                                    <button
                                      className="text-link track-name"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        // stopPropagation skips the global
                                        // blur-after-click, so blur here.
                                        if (event.detail > 0)
                                          event.currentTarget.blur();
                                        selectRow(index, event);
                                        // Ctrl and Shift clicks only select.
                                        if (
                                          event.ctrlKey ||
                                          event.metaKey ||
                                          event.shiftKey
                                        )
                                          return;
                                        // The first click plays; the rest of a
                                        // double-click must not load it again.
                                        if (event.detail <= 1)
                                          playTrack(track, index);
                                      }}
                                    >
                                      {track.name}
                                    </button>
                                    <div className="track-artists">
                                      {downloads.songs.has(track.uri) && (
                                        <DownloadedMark />
                                      )}
                                      {!compactSongs && (
                                        <ExplicitBadge track={track} />
                                      )}
                                      {track.listener_plays != null && (
                                        <>
                                          <span
                                            className="listener-plays"
                                            style={
                                              track.listener_colour
                                                ? ({
                                                    "--listener":
                                                      track.listener_colour,
                                                  } as CSSProperties)
                                                : undefined
                                            }
                                            title={
                                              track.listener_note ??
                                              "How often you played it"
                                            }
                                          >
                                            {track.listener_plays.toLocaleString()}{" "}
                                            {track.listener_plays === 1
                                              ? "listen"
                                              : "listens"}
                                          </span>
                                          <span aria-hidden="true"> • </span>
                                        </>
                                      )}
                                      <ArtistLinks
                                        artists={track.artists}
                                        onArtist={openArtist}
                                      />
                                    </div>
                                  </div>
                                </div>
                                {entity?.album ? (
                                  <span
                                    className="track-streams"
                                    title="Play count"
                                  >
                                    {entity.album_details?.streams[
                                      track.uri
                                    ]?.toLocaleString() ?? "—"}
                                  </span>
                                ) : (
                                  <button
                                    className="text-link album-link"
                                    data-context-route={
                                      (entity?.album || track.album).id
                                        ? `album:${(entity?.album || track.album).id}`
                                        : (
                                            entity?.album || track.album
                                          ).uri?.replace("spotify:", "")
                                    }
                                    data-context-name={
                                      (entity?.album || track.album).name
                                    }
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      openAlbum(entity?.album || track.album);
                                    }}
                                  >
                                    {entity?.artist
                                      ? entity.overview?.popular[
                                          index
                                        ].streams?.toLocaleString()
                                      : track.album.name || entity?.album?.name}
                                  </button>
                                )}
                                {dated && (
                                  <span
                                    className="track-added"
                                    title={
                                      track.added_at
                                        ? new Date(
                                            track.added_at,
                                          ).toLocaleString()
                                        : undefined
                                    }
                                  >
                                    {addedLabel(track.added_at)}
                                  </span>
                                )}
                                {showPlays && (
                                  <span
                                    className="track-streams"
                                    title={`${track.uri.startsWith("ytm:") ? "YouTube Music view count" : "Spotify play count"}${state.facts[track.uri]?.plays == null ? " unavailable" : ""}`}
                                  >
                                    {state.facts[
                                      track.uri
                                    ]?.plays?.toLocaleString() ?? "—"}
                                  </span>
                                )}
                                <div className="row-end">
                                  {track.alternates &&
                                    track.alternates.length > 0 && (
                                      <AlternatePicker
                                        label={track.name}
                                        primary={{
                                          item: track,
                                          provider: track.provider,
                                          uri: track.uri,
                                        }}
                                        alternates={track.alternates.map(
                                          (alt) => ({
                                            item: alt,
                                            provider: alt.provider,
                                            uri: alt.uri,
                                          }),
                                        )}
                                        onSelect={(chosen) =>
                                          play({
                                            command: "play",
                                            uri: chosen.uri,
                                          })
                                        }
                                      />
                                    )}
                                  <span>
                                    {track.duration_ms > 0
                                      ? formatTime(track.duration_ms)
                                      : ""}
                                  </span>
                                  <button
                                    className="icon-button"
                                    title="Song options"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setSongMenu({
                                        track,
                                        fromList: true,
                                        x: event.clientX - 160,
                                        y: event.clientY,
                                      });
                                    }}
                                  >
                                    <MoreHorizontal size={19} />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        {rows.after > 0 && (
                          <div
                            className="track-spacer"
                            style={{ height: rows.after }}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      {entity?.artist && displayTracks.length > 5 && (
                        <button
                          className="text-link see-more"
                          onClick={() => setPopularMore(!popularMore)}
                        >
                          {popularMore ? "Show less" : "See more"}
                        </button>
                      )}
                    </>
                  )}
                </section>
                {entity?.artist && (likedHere > 0 || entity.overview?.pick) && (
                  <aside className="artist-liked">
                    {likedHere > 0 && (
                      <div className="artist-aside-block">
                        <h2>You Liked</h2>
                        <div className="artist-liked-row">
                          <div className="liked-artist-image">
                            <Cover images={entity.images} />
                            <Heart
                              className="liked-heart"
                              fill="currentColor"
                              size={25}
                            />
                          </div>
                          <span>
                            <button
                              className="artist-liked-count"
                              onClick={() =>
                                openLikedByArtist(
                                  artistId,
                                  entity.artist?.name || entity.title,
                                )
                              }
                            >
                              {likedHere} song{likedHere === 1 ? "" : "s"}
                            </button>
                            <small>By {entity.artist.name}</small>
                          </span>
                        </div>
                      </div>
                    )}
                    {entity.overview?.pick && (
                      <div className="artist-aside-block">
                        <h2>Artist pick</h2>
                        <button
                          className={
                            entity.overview.pick_background
                              ? "artist-pick has-background"
                              : "artist-pick"
                          }
                          style={
                            entity.overview.pick_background
                              ? ({
                                  "--pick-background": `url("${entity.overview.pick_background}")`,
                                } as CSSProperties)
                              : undefined
                          }
                          data-context-route={entity.overview.pick.route}
                          data-context-name={entity.overview.pick.name}
                          onClick={() =>
                            entity.overview!.pick!.kind === "track"
                              ? homePlay(entity.overview!.pick!)
                              : navigate(entity.overview!.pick!.route)
                          }
                        >
                          <Cover images={entity.overview.pick.images} />
                          <span>
                            <span className="artist-pick-posted">
                              {(entity.overview.avatar_image ||
                                imageOf(entity.images)) && (
                                <img
                                  src={
                                    entity.overview.avatar_image ||
                                    imageOf(entity.images)
                                  }
                                  alt=""
                                />
                              )}
                              {entity.overview.pick_comment ? (
                                <span className="artist-pick-comment">
                                  {entity.overview.pick_comment}
                                </span>
                              ) : (
                                <>Posted By {entity.artist.name}</>
                              )}
                            </span>
                            <strong>{entity.overview.pick.name}</strong>
                            <small>{entity.overview.pick.subtitle}</small>
                          </span>
                        </button>
                      </div>
                    )}
                  </aside>
                )}
              </div>
              {entity?.album && (
                <section className="album-release-details">
                  <p>
                    {entity.album.release_date?.length === 10
                      ? new Date(
                          `${entity.album.release_date}T00:00:00`,
                        ).toLocaleDateString(undefined, {
                          year: "numeric",
                          month: "long",
                          day: "numeric",
                        })
                      : entity.album.release_date}
                  </p>
                  {(entity.album.copyrights?.length
                    ? entity.album.copyrights
                    : entity.album_details?.copyrights || []
                  ).map((credit, index) => (
                    <small key={index}>{credit.text}</small>
                  ))}
                </section>
              )}
              {(entity?.artist || !!entity?.album_details?.more?.length) && (
                <>
                  <div className="browse-section-title">
                    <h2>
                      {entity?.artist
                        ? "Discography"
                        : `More by ${entity?.album?.artists?.[0]?.name ?? "this artist"}`}
                    </h2>
                    <button
                      className="text-link muted"
                      onClick={() =>
                        entity?.artist
                          ? navigate(`discography:${artistId}`)
                          : setAllAlbums(!allAlbums)
                      }
                    >
                      {allAlbums ? "Show less" : "Show all"}
                    </button>
                  </div>
                  <div className="discography-filters">
                    {[
                      ["all", "Popular releases"],
                      ["album", "Albums"],
                      ["single", "Singles and EPs"],
                      ...(entity?.overview?.discography?.compilations.length ||
                      (entity?.artist ? entity.albums : []).some(
                        (album) =>
                          albumKind(album.album_type) === "compilation",
                      )
                        ? [["compilation", "Compilations"]]
                        : []),
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        className={`pill ${albumFilter === value ? "active" : ""}`}
                        onClick={() => setAlbumFilter(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <ScrollRow
                    key={albumFilter}
                    className="album-grid"
                    count={shownAlbums.length}
                    expanded={allAlbums}
                  >
                    {shownAlbums.map((album) => (
                      <button
                        key={album.id}
                        className="album-tile"
                        onClick={() => openAlbum(album)}
                        {...prefetchOn(`album:${album.id}`)}
                      >
                        <Cover images={album.images} />
                        <strong>{album.name}</strong>
                        <small>
                          {albumFilter === "all" &&
                          album.uri ===
                            entity?.overview?.discography?.latest?.uri
                            ? "Latest Release"
                            : album.release_date?.slice(0, 4)}{" "}
                          · {albumTypeLabel(album.album_type)}
                        </small>
                      </button>
                    ))}
                  </ScrollRow>
                </>
              )}
              {entity?.overview &&
                entity.artist &&
                (() => {
                  const overview = entity.overview;
                  const sections = overview.sections ?? [];
                  const shelf = (section: (typeof sections)[number]) => (
                    <div className="artist-shelf" key={section.uri}>
                      <Shelf
                        section={section}
                        navigate={openCard}
                        play={homePlay}
                        ready={anyProviderReady}
                        onShowAll={() =>
                          navigate(
                            `artist-shelf:${artistId}:${sections.indexOf(section)}`,
                          )
                        }
                      />
                    </div>
                  );
                  const photo =
                    overview.gallery_image ||
                    overview.header_image ||
                    overview.avatar_image;
                  return (
                    <>
                      {sections
                        .filter((section) =>
                          section.title.startsWith("Featuring "),
                        )
                        .map(shelf)}
                      <section className="artist-about">
                        <h2>About</h2>
                        <button
                          className="artist-about-card"
                          style={
                            photo
                              ? {
                                  backgroundImage: `linear-gradient(transparent 35%, #000b), url("${photo}")`,
                                }
                              : undefined
                          }
                          aria-label={`About ${entity.artist.name}`}
                          onClick={() => {
                            setAboutPhoto(0);
                            setAboutOpen(true);
                          }}
                        >
                          {overview.world_rank != null && (
                            <span className="artist-rank">
                              <strong>#{overview.world_rank}</strong>
                              in the world
                            </span>
                          )}
                          <span className="artist-about-copy">
                            {overview.monthly_listeners != null && (
                              <strong>
                                {overview.monthly_listeners.toLocaleString()}{" "}
                                monthly listeners
                              </strong>
                            )}
                            {overview.biography && (
                              <span>{overview.biography}</span>
                            )}
                          </span>
                        </button>
                      </section>
                      {sections
                        .filter(
                          (section) => !section.title.startsWith("Featuring "),
                        )
                        .map(shelf)}
                      {aboutOpen && (
                        <div
                          className="modal-backdrop"
                          {...dismissOnBackdrop(() => setAboutOpen(false))}
                        >
                          <section
                            className="dialog artist-about-dialog"
                            role="dialog"
                            aria-label={`About ${entity.artist.name}`}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <button
                              className="icon-button artist-about-close"
                              aria-label="Close"
                              onClick={() => setAboutOpen(false)}
                            >
                              <X size={20} />
                            </button>
                            {(() => {
                              const photos = overview.gallery?.length
                                ? overview.gallery
                                : photo
                                  ? [photo]
                                  : [];
                              if (!photos.length) return null;
                              const shown = aboutPhoto % photos.length;
                              return (
                                <div className="artist-about-gallery">
                                  <img
                                    src={photos[shown]}
                                    alt={`${entity.artist.name}, photo ${shown + 1} of ${photos.length}`}
                                  />
                                  {photos.length > 1 && (
                                    <>
                                      {shown > 0 && (
                                        <button
                                          className="gallery-step previous"
                                          aria-label="Previous photo"
                                          onClick={() =>
                                            setAboutPhoto(
                                              (shown + photos.length - 1) %
                                                photos.length,
                                            )
                                          }
                                        >
                                          <ChevronLeft size={24} />
                                        </button>
                                      )}
                                      <button
                                        className="gallery-step next"
                                        aria-label="Next photo"
                                        onClick={() =>
                                          setAboutPhoto(
                                            (shown + 1) % photos.length,
                                          )
                                        }
                                      >
                                        <ChevronRight size={24} />
                                      </button>
                                    </>
                                  )}
                                </div>
                              );
                            })()}
                            <div className="artist-about-body">
                              <aside className="artist-about-facts">
                                {overview.world_rank != null && (
                                  <span className="artist-rank">
                                    <strong>#{overview.world_rank}</strong>
                                    in the world
                                  </span>
                                )}
                                {overview.followers != null && (
                                  <p className="artist-fact">
                                    <strong>
                                      {overview.followers.toLocaleString()}
                                    </strong>
                                    Followers
                                  </p>
                                )}
                                {overview.monthly_listeners != null && (
                                  <p className="artist-fact">
                                    <strong>
                                      {overview.monthly_listeners.toLocaleString()}
                                    </strong>
                                    Monthly Listeners
                                  </p>
                                )}
                                {overview.top_cities?.map((city) => (
                                  <p
                                    className="artist-city"
                                    key={`${city.city}-${city.country}`}
                                  >
                                    <strong>
                                      {city.city}
                                      {city.country ? `, ${city.country}` : ""}
                                    </strong>
                                    {city.listeners.toLocaleString()} listeners
                                  </p>
                                ))}
                              </aside>
                              <div className="artist-about-text">
                                {(overview.biography_html ||
                                  overview.biography) && (
                                  <p>
                                    <SpotifyText
                                      text={
                                        overview.biography_html ||
                                        overview.biography
                                      }
                                      navigate={(route) => {
                                        setAboutOpen(false);
                                        navigate(route);
                                      }}
                                    />
                                  </p>
                                )}
                                <button
                                  className="text-link muted"
                                  onClick={() =>
                                    void call("open_link", {
                                      url: overview.source_url,
                                    })
                                  }
                                >
                                  Source: Spotify · Updated{" "}
                                  {new Date(
                                    overview.fetched_at * 1000,
                                  ).toLocaleString()}
                                </button>
                              </div>
                            </div>
                          </section>
                        </div>
                      )}
                    </>
                  );
                })()}
              {state.route.startsWith("artist:") && !entity?.overview && (
                <div className="artist-loading" role="status">
                  <LoaderCircle className="spin" size={18} />
                  Loading artist details…
                </div>
              )}
              {state.loading &&
                !state.tracks.length &&
                !state.route.startsWith("artist:") && (
                  <div
                    className="skeleton-rows"
                    role="status"
                    aria-label={
                      state.route.startsWith("search:")
                        ? "Searching Spotify"
                        : "Loading"
                    }
                  >
                    {Array.from({ length: 8 }, (_, index) => (
                      <div className="skeleton-row" key={index}>
                        <i />
                        <i />
                        <div>
                          <i />
                          <i />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              {!state.loading && state.pageError && (
                <div className="empty-page">
                  <h2>Couldn’t load this page</h2>
                  <p>{state.pageError}</p>
                  <button
                    className="pill"
                    onClick={() => navigate(state.route, false)}
                  >
                    Try again
                  </button>
                </div>
              )}
              {state.route !== "home" &&
                !state.route.startsWith("artist:") &&
                !state.loading &&
                !state.pageError &&
                !state.tracks.length &&
                (!state.route.startsWith("search:") ||
                  (!state.search_playlists_loading &&
                    !state.search_playlists.length)) &&
                !entity?.artist && (
                  <div className="empty-page">
                    <Search size={32} />
                    <h2>
                      {state.route.startsWith("search:")
                        ? "No songs found"
                        : "Nothing here yet"}
                    </h2>
                    <p>
                      {state.route.startsWith("search:")
                        ? "Try another song, album or artist name."
                        : "Choose something from your library."}
                    </p>
                  </div>
                )}
              <div
                ref={pageSentinel}
                className="page-sentinel"
                aria-hidden="true"
              />
            </div>
          )}
        </main>
        {sidebar && (
          <>
            <div className="panel-resizer" onPointerDown={resizeRight} />
            {reviewing ? (
              <aside className="now-playing review-sidebar">
                <Suspense fallback={null}>
                  <ReviewPanel
                  key={String(canReview(lyssnaMember.current))}
                  reviewer={canReview(lyssnaMember.current)}
                  waiting={reviewWaiting}
                  unread={unreadNotices}
                  onNavigate={(route) => navigate(route)}
                  onMenu={openTrackOrAlbumMenu}
                  playing={state.playback.item ?? undefined}
                  audible={state.playback.is_playing}
                  provider={
                    ytmConnected &&
                    (!spotifyConnected ||
                      browseService === "youtube_music" ||
                      state.playback.item?.uri.startsWith("ytm:track:"))
                      ? "youtube_music"
                      : "spotify"
                  }
                  onPlay={playReviewSong}
                  onOpen={(open) => {
                    reviewEditor.open(open);
                    if (!state.settings.ttml_creator)
                      updateSettings({ ttml_creator: true });
                    setCenter("ttml");
                  }}
                  onParse={(contents, durationMs) =>
                    rpc<Lyrics>("parse_lyric_file", {
                      filename: "review.ttml",
                      contents,
                      durationMs,
                    })
                  }
                  onDecided={() => setReviewCheck((count) => count + 1)}
                  notify={notify}
                  onClose={() => toggleSide("review")}
                />
                </Suspense>
              </aside>
            ) : panel === "whats-new" ? (
              <aside className="now-playing review-sidebar">
                <Suspense fallback={null}>
                  <WhatsNewPanel
                  account={state.profile?.id}
                  ready={state.native_ready}
                  saved={state.saved}
                  onOpen={(route) => navigate(route)}
                  onPlay={playRelease}
                  onSave={(uri, saved) => {
                    dispatch({ type: "saved", uri, saved });
                    void call("save_item", { uri, saved });
                  }}
                  onMenu={openTrackOrAlbumMenu}
                  onClose={() => toggleSide("whats-new")}
                />
                </Suspense>
              </aside>
            ) : panel === "queue" ? (
              <QueuePanel
                state={state}
                onPlayer={play}
                onClose={() => setPanel("now")}
                jam={jam}
                jamInvite={jamInvite}
                onJamInvite={setJamInvite}
                onJamJoin={
                  spotifyConnected
                    ? () =>
                        rpc<string>("read_clipboard")
                          .catch(() => "")
                          .then((text) =>
                            isJamLink(text)
                              ? joinJam(text)
                              : notify(
                                  "Copy a Jam link from Spotify or Lyssna, then press Join a Jam.",
                                  true,
                                ),
                          )
                    : undefined
                }
                onJamCopy={() =>
                  jam && copyText(jam.invite_url, "Jam link copied.")
                }
                onJamEnd={() => {
                  if (!jam) return;
                  rpc("jam", {
                    action: jam.is_owner ? "end" : "leave",
                    id: jam.session_id,
                  })
                    .then(() => {
                      setJam(null);
                      setJamInvite(false);
                    })
                    .catch((error) => notify(String(error), true));
                }}
                onJamControl={(allowed) => {
                  if (!jam) return;
                  setJam({ ...jam, queue_only: !allowed });
                  rpc<Jam | null>("jam", { action: "control", allowed })
                    .then((next) => next && setJam(next))
                    .catch((error) => {
                      setJam(jam);
                      notify(String(error), true);
                    });
                }}
              />
            ) : (
              <NowPlaying
                state={state}
                canvasInLyrics={center === "lyrics" && canvasInLyrics}
                onPlayer={play}
                onAlbum={openAlbum}
                onArtist={openArtist}
                onLyrics={() => setCenter("lyrics")}
                onQueue={() => setPanel("queue")}
                onFollow={follow}
                onSave={save}
                onDislike={dislike}
                foldLyrics={center === "ttml"}
                showLyricsPreview={
                  center !== "lyrics" &&
                  !state.settings.lyrics_hide_npv &&
                  !(
                    state.settings.lyrics_hide_npv_empty &&
                    !state.lyrics?.lines.length
                  )
                }
              />
            )}
          </>
        )}
      </div>
      {state.creator_profile_open && (
        // The profile sheet is a separate window; clicking here moves focus
        // back to this window, which closes it.
        <div className="creator-profile-dim" aria-hidden="true" />
      )}
      {djRequest && state.profile && state.native_ready && (
        <DJRequest
          key={state.profile.id}
          account={state.profile.id}
          onClose={() => setDJRequest(false)}
          onSuccess={(transcript) =>
            notify(transcript ? `DJ heard: “${transcript}”` : "DJ request sent")
          }
        />
      )}
      <PlayerBar
        state={state}
        onPlayer={play}
        onDJRequest={() => setDJRequest(true)}
        creatorSlots={
          center === "ttml"
            ? {
                wave: setCreatorWave,
                speed: setCreatorSpeed,
                extras: setCreatorExtras,
                play: setCreatorPlay,
              }
            : undefined
        }
        onToggle={toggle}
        onAlbum={openAlbum}
        onArtist={openArtist}
        onSave={save}
        onDislike={dislike}
        onLyrics={() => setCenter(center === "lyrics" ? "browse" : "lyrics")}
        onTtml={
          state.settings.ttml_creator
            ? () => setCenter(center === "ttml" ? "lyrics" : "ttml")
            : undefined
        }
        ttmlActive={center === "ttml"}
        onQueue={toggleQueue}
        onDevices={() => {
          setDeviceMenu(!deviceMenu);
          if (!deviceMenu) void call("refresh");
        }}
        onSidebar={() =>
          changeSide(
            () => {
              if (sidebar && panel !== "now") setPanel("now");
              else {
                setSidebar(!sidebar);
                setPanel("now");
              }
            },
            sidebar && panel !== "now",
          )
        }
        onFullscreen={(cinema) =>
          void fullscreen(
            undefined,
            cinema && !__LYSSNA_WEB__ ? "cinema" : "display",
          )
        }
        lyricsActive={center === "lyrics"}
        queueActive={sidebar && panel === "queue"}
        devicesActive={deviceMenu}
        sidebarActive={sidebar && panel === "now"}
      />
      {deviceMenu && (
        <DeviceMenu
          devices={state.devices}
          isLocal={(device) => isThisComputer(state, device)}
          localDesktop={state.local_desktop}
          target={moving?.from ?? target}
          moving={moving?.to}
          playing={state.playback.is_playing}
          nativeStatus={
            state.native_ready && !offline
              ? "Ready for native playback"
              : state.native_status
          }
          onPick={(next) => {
            if (moving) return;
            if (next === target) return setDeviceMenu(false);
            setMoving({ from: target, to: next });
            setTarget(next);
            void call("player", {
              request: { command: "transfer", uri: next },
              target: next,
            });
          }}
        />
      )}
      {timingMenu && ytmTimingUri && (
        <YtmTimingPopover
          x={timingMenu.x}
          y={timingMenu.y}
          uri={ytmTimingUri}
          video={
            songVideo.video
              ? {
                  id: songVideo.video.video_id,
                  offset: songVideo.video.offset_ms,
                  linked: songVideo.video.linked,
                  draft: songVideo.draft,
                  onDraft: songVideo.setDraft,
                  onSaved: songVideo.saved,
                }
              : undefined
          }
          settings={state.settings}
          onSettings={updateSettings}
          onClose={() => setTimingMenu(null)}
        />
      )}
      {pinnedEffects.menu}
      {sourcePicker.menu}
      {songMenu && (
        <>
          <div
            className="popover-dismiss"
            onClick={() => {
              setSongMenu(null);
              setPicker(null);
            }}
          />
          <div
            ref={songMenuElement}
            className="song-menu popover"
            role="menu"
            aria-label="Song actions"
            style={{
              left: songMenu.x,
              top: songMenu.y,
            }}
            onKeyDown={menuArrows}
          >
            {[
              [
                "Play",
                Play,
                () =>
                  songMenu.fromList
                    ? playTrack(songMenu.track)
                    : play({
                        command: "play",
                        uri: songMenu.track.uri,
                        track: songMenu.track,
                      }),
              ],
              ...(!songMenu.track.uri.startsWith("ytm:")
                ? [
                    [
                      state.saved[songMenu.track.uri]
                        ? "Remove from Liked Songs"
                        : "Save to Liked Songs",
                      Heart,
                      () => save(songMenu.track),
                    ],
                  ]
                : [
                    [
                      state.saved[songMenu.track.uri] ? "Remove like" : "Like",
                      ThumbsUp,
                      () => save(songMenu.track),
                    ],
                    [
                      state.disliked[songMenu.track.uri]
                        ? "Remove dislike"
                        : "Dislike",
                      ThumbsDown,
                      () => dislike(songMenu.track),
                    ],
                  ]),
              // Spotify's own queue takes songs only at its end.
              ...(playingUri?.startsWith("ytm:")
                ? [
                    [
                      "Play next",
                      ListStart,
                      () => {
                        // Each goes right after the playing song, so the
                        // last one sent plays first.
                        for (const track of [
                          ...(songMenu.tracks ?? [songMenu.track]),
                        ].reverse())
                          if (playable(track))
                            play({
                              command: "play_next",
                              uri: playedUri(track),
                            });
                      },
                    ],
                  ]
                : []),
              [
                "Add to queue",
                ListMusic,
                () => {
                  for (const track of songMenu.tracks ?? [songMenu.track])
                    if (playable(track))
                      play({ command: "enqueue", uri: playedUri(track) });
                },
              ],
              ...(menuRadio
                ? [
                    [
                      "Start radio",
                      Radio,
                      () =>
                        play(
                          state.playback.item?.uri === menuRadio.uri
                            ? menuRadio
                            : { ...menuRadio, track: songMenu.track },
                        ),
                    ],
                  ]
                : []),
              ...(jam
                ? [
                    [
                      "Invite to Jam",
                      Users,
                      () => {
                        setJamInvite(true);
                        setPanel("queue");
                        setSidebar(true);
                        copyText(jam.invite_url, "Jam link copied.");
                      },
                    ],
                  ]
                : !spotifyConnected ||
                    playedUri(songMenu.track).startsWith("ytm:")
                  ? []
                  : [
                      [
                        "Start a Jam",
                        Users,
                        () => {
                          // Like Spotify, the Jam starts on this song.
                          if (state.playback.item?.uri !== songMenu.track.uri) {
                            if (songMenu.fromList) playTrack(songMenu.track);
                            else
                              play({
                                command: "play",
                                uri: songMenu.track.uri,
                                track: songMenu.track,
                              });
                          }
                          rpc<Jam>("jam", { action: "start" })
                            .then((started) => {
                              setJam(started);
                              setJamInvite(true);
                              setPanel("queue");
                              setSidebar(true);
                              copyText(started.invite_url, "Jam link copied.");
                            })
                            .catch((error) => notify(String(error), true));
                        },
                      ],
                    ]),
              ...(songMenu.removable
                ? [
                    [
                      "Remove from queue",
                      Trash2,
                      () =>
                        play({
                          command: "remove_from_queue",
                          uri: songMenu.track.uri,
                        }),
                    ],
                  ]
                : []),
              ["Add to playlist", Plus, () => {}],
              ...(songMenu.fromList &&
              state.playlists.some(
                (item) =>
                  `playlist:${item.id}` === state.route &&
                  (item.owner.id === state.profile?.id || item.collaborative),
              )
                ? [
                    [
                      "Remove from this playlist",
                      Trash2,
                      () => removeFromPlaylist(songMenu.track),
                    ],
                  ]
                : []),
              ["Open album", Music2, () => openAlbum(songMenu.track.album)],
              [
                "Go to artist",
                Music2,
                () => {
                  const artist = songMenu.track.artists[0];
                  if (artist) openArtist(artist);
                },
              ],
              ...(cleanSongLink(songMenu.track)
                ? [
                    [
                      "Copy clean link",
                      Copy,
                      () =>
                        copyText(
                          cleanSongLink(songMenu.track)!,
                          "Song link copied.",
                        ),
                    ],
                  ]
                : []),
              [
                "Copy song & artist name",
                Copy,
                () =>
                  copyText(
                    songAndArtist(songMenu.track),
                    "Song and artist copied.",
                  ),
              ],
              songMenu.tracks
                ? [
                    "Copy song IDs",
                    Copy,
                    () => copyText(trackIds(songMenu.tracks!), "IDs copied."),
                  ]
                : [
                    "Copy song ID",
                    Copy,
                    () =>
                      copyText(
                        songMenu.track.id ||
                          entityIdFromUri(songMenu.track.uri),
                        "Song ID copied.",
                      ),
                  ],
              ...(songMenu.tracks
                ? []
                : [["Copy ISRC", Copy, () => void copyIsrc(songMenu.track)]]),
              ...(cleanSongLink(songMenu.track)?.startsWith(
                "https://open.spotify.com/",
              )
                ? [
                    [
                      "Copy embed code",
                      Code,
                      () =>
                        copyText(
                          embedCode(
                            "track",
                            songMenu.track.id ||
                              entityIdFromUri(songMenu.track.uri),
                          ),
                          "Embed code copied.",
                        ),
                    ],
                  ]
                : []),
            ].map(([label, Icon, action]) => {
              const ItemIcon = Icon as typeof Play;
              // Add to playlist opens a flyout beside the menu, like Spotify.
              const submenu = label === "Add to playlist";
              const openFlyout = (button: HTMLElement) => {
                const rect = button.getBoundingClientRect(),
                  right = rect.right + 300 + 8 <= window.innerWidth;
                setPicker({
                  tracks: songMenu.tracks ?? [songMenu.track],
                  x: right ? rect.right + 4 : rect.left - 304,
                  y: rect.top - 8,
                });
              };
              return (
                <button
                  key={String(label)}
                  role="menuitem"
                  aria-haspopup={submenu ? "menu" : undefined}
                  aria-expanded={submenu ? !!picker : undefined}
                  className={submenu && picker ? "active" : undefined}
                  onMouseEnter={(event) =>
                    submenu ? openFlyout(event.currentTarget) : setPicker(null)
                  }
                  onKeyDown={(event) => {
                    if (!submenu || event.key !== "ArrowRight") return;
                    event.preventDefault();
                    openFlyout(event.currentTarget);
                  }}
                  onClick={(event) => {
                    if (submenu) return openFlyout(event.currentTarget);
                    (action as () => void)();
                    setSongMenu(null);
                  }}
                >
                  <ItemIcon size={17} />
                  {String(label)}
                  {submenu && (
                    <ChevronRight size={17} className="menu-chevron" />
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
      {entityMenu &&
        (() => {
          const menu = entityMenu,
            current = stateRef.current;
          const playlist =
            menu.kind === "playlist"
              ? libraryItems(current).find((item) => item.id === menu.id) ||
                playlistForManualPlay(current, {
                  command: "play_home",
                  context: `spotify:playlist:${menu.id}`,
                }) || {
                  id: menu.id,
                  name: menu.name,
                  images: [],
                  owner: { id: "" },
                  collaborative: false,
                }
              : undefined;
          const actions: { label: string; run: () => void }[] = [];
          if (menu.kind === "liked")
            actions.push({
              label: "Open Liked Songs",
              run: () => navigate("liked"),
            });
          else if (menu.kind === "episode") {
            const uri = `spotify:episode:${menu.id}`;
            const isSaved = !!current.saved[uri];
            if (menu.playable !== false)
              actions.push(
                { label: "Play", run: () => playRelease(uri) },
                {
                  label: "Add to queue",
                  run: () => play({ command: "enqueue", uri }),
                },
              );
            actions.push(
              {
                label: isSaved
                  ? "Remove from Your Library"
                  : "Save to Your Library",
                run: () => {
                  dispatch({ type: "saved", uri, saved: !isSaved });
                  void call("save_item", { uri, saved: !isSaved });
                },
              },
              {
                label: "Copy link to episode",
                run: () =>
                  copyText(
                    `https://open.spotify.com/episode/${menu.id}`,
                    "Link copied.",
                  ),
              },
            );
          } else {
            actions.push({
              label: `Go to ${menu.kind}`,
              run: () =>
                menu.id === DJ_ID
                  ? play({ command: "dj" })
                  : navigate(`${menu.kind}:${menu.id}`),
            });
            if (menu.id === DJ_ID && current.native_ready)
              actions.push({ label: "Ask DJ", run: () => setDJRequest(true) });
            actions.push({
              label: "Play",
              run: () =>
                play(
                  menu.id === DJ_ID
                    ? { command: "dj" }
                    : {
                        command: "play_home",
                        context: routeToContextUri(`${menu.kind}:${menu.id}`),
                      },
                ),
            });
            const radio = contextRadio(
              routeToContextUri(`${menu.kind}:${menu.id}`),
            );
            if (radio)
              actions.push({ label: "Start radio", run: () => play(radio) });
            if (playlist)
              actions.push({
                label: accountOrder(current).pinned.includes(playlist.id)
                  ? "Unpin playlist"
                  : "Pin playlist",
                run: () => togglePin(playlist),
              });
            const saved =
              menu.kind === "playlist" &&
              current.playlists.find((item) => item.id === menu.id);
            if (
              saved &&
              ((current.library_folders?.length ?? 0) > 0 ||
                !!saved.folders?.length)
            )
              actions.push({
                label: "Move to folder",
                run: () =>
                  setFolderPicker({ playlist: saved.id, x: menu.x, y: menu.y }),
              });
            if (saved) {
              const own = isOwnedPlaylist(saved, current);
              const known =
                own && !saved.id.startsWith("ytm:")
                  ? privacy[saved.id]
                  : undefined;
              if (known && !known.private)
                actions.push({
                  label: known.on_profile
                    ? "Remove from profile"
                    : "Add to profile",
                  run: () =>
                    void changePrivacy(
                      "set_playlist_on_profile",
                      saved.id,
                      { shown: !known.on_profile },
                      known.on_profile
                        ? "Removed from your profile."
                        : "Added to your profile.",
                    ),
                });
              if (own)
                actions.push({
                  label: "Edit details",
                  run: () => openEditDialog(saved),
                });
              if (known)
                actions.push({
                  label: known.private ? "Make public" : "Make private",
                  run: () =>
                    void changePrivacy(
                      "set_playlist_private",
                      saved.id,
                      { private: !known.private },
                      known.private
                        ? "The playlist is public."
                        : "The playlist is private.",
                    ),
                });
              actions.push({
                label: own ? "Delete" : "Remove from Your Library",
                run: () =>
                  setRemoveDialog({ id: saved.id, name: saved.name, own }),
              });
            } else if (menu.kind === "playlist" && menu.id !== DJ_ID) {
              actions.push({
                label: "Add to Your Library",
                run: () =>
                  void call("save_item", {
                    uri: routeToContextUri(`playlist:${menu.id}`),
                    saved: true,
                  }),
              });
            }
            if (menu.kind === "album") {
              const albumUri = routeToContextUri(`album:${menu.id}`);
              actions.push({
                label: albumSaved(albumUri)
                  ? "Remove from Your Library"
                  : "Add to Your Library",
                run: () => saveAlbum(albumUri),
              });
            }
            if (menu.kind === "artist") {
              const artistUri = routeToContextUri(`artist:${menu.id}`);
              actions.push({
                label: current.saved[artistUri]
                  ? "Unfollow artist"
                  : "Follow artist",
                run: () =>
                  follow({
                    id: menu.id,
                    name: menu.name,
                    uri: artistUri,
                  }),
              });
            }
            actions.push({
              label: `Copy link to ${menu.kind}`,
              run: () =>
                copyText(
                  `https://open.spotify.com/${menu.kind}/${menu.id}`,
                  "Link copied.",
                ),
            });
            const kind = menu.kind;
            actions.push({
              label: "Copy embed code",
              run: () =>
                copyText(embedCode(kind, menu.id), "Embed code copied."),
            });
          }
          return (
            <>
              <div
                className="popover-dismiss"
                onClick={() => setEntityMenu(null)}
              />
              <div
                ref={entityMenuElement}
                role="menu"
                aria-label={`${menu.kind} actions`}
                className="song-menu popover entity-menu"
                style={{
                  left: menu.x,
                  top: menu.y,
                  visibility: menuWaiting ? "hidden" : undefined,
                }}
                onKeyDown={menuArrows}
              >
                {actions.map((action) => (
                  <button
                    role="menuitem"
                    key={action.label}
                    onClick={() => {
                      action.run();
                      setEntityMenu(null);
                    }}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            </>
          );
        })()}
      {picker && (
        <>
          {!songMenu && (
            <div className="popover-dismiss" onClick={() => setPicker(null)} />
          )}
          <PlaylistFlyout
            key={`${picker.x}:${picker.y}`}
            x={picker.x}
            y={picker.y}
            every={editablePlaylists}
            playlists={inChosenFolders(
              editablePlaylists,
              state.library_folders,
              plus.playlist_folders_paused ? [] : plus.playlist_folders,
            )}
            onClose={() => {
              setPicker(null);
              songMenuElement.current
                ?.querySelector<HTMLElement>('[aria-haspopup="menu"]')
                ?.focus();
            }}
            holding={
              holding?.key === holdingKey(picker.tracks)
                ? holding.ids
                : undefined
            }
            onPick={(playlist) => {
              if (
                holding?.key === holdingKey(picker.tracks) &&
                holding.ids.has(playlist.id)
              )
                setDuplicate({ playlist, tracks: picker.tracks });
              else void call("add_tracks", { playlist, tracks: picker.tracks });
              setPicker(null);
              setSongMenu(null);
            }}
            onCreate={() => {
              const own = state.playlists.filter(
                (playlist) => playlist.owner.id === state.profile?.id,
              ).length;
              void call("create_playlist", {
                name:
                  picker.tracks.length === 1
                    ? picker.tracks[0].name
                    : `My Playlist #${own + 1}`,
                tracks: picker.tracks,
              });
              setPicker(null);
              setSongMenu(null);
            }}
          />
        </>
      )}
      {folderMenu && (
        <>
          <div
            className="popover-dismiss"
            onClick={() => setFolderMenu(null)}
          />
          <div
            role="menu"
            aria-label="Folder actions"
            className="song-menu popover entity-menu"
            style={{
              left: Math.max(
                8,
                Math.min(folderMenu.x, window.innerWidth - 250),
              ),
              top: Math.max(
                8,
                Math.min(folderMenu.y, window.innerHeight - 160),
              ),
            }}
          >
            <button
              role="menuitem"
              onClick={() => {
                setRenameFolder({
                  folder: folderMenu.folder,
                  name: folderMenu.folder.name,
                });
                setFolderMenu(null);
              }}
            >
              Rename
            </button>
            <button
              role="menuitem"
              onClick={() => {
                setDeleteFolder(folderMenu.folder);
                setFolderMenu(null);
              }}
            >
              Delete folder
            </button>
          </div>
        </>
      )}
      {duplicate && (
        <div
          className="modal-backdrop"
          {...dismissOnBackdrop(() => setDuplicate(null))}
        >
          <section
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="duplicate-title"
            aria-describedby="duplicate-description"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="duplicate-title">
              {duplicate.tracks.length === 1
                ? "Already in this playlist"
                : "Some are already there"}
            </h2>
            <p id="duplicate-description">
              {duplicate.tracks.length === 1
                ? `"${duplicate.tracks[0].name}" is already in ${duplicate.playlist.name}.`
                : `Some of these songs are already in ${duplicate.playlist.name}.`}
            </p>
            <div className="inline-actions">
              {duplicate.tracks.length === 1 ? (
                <button
                  className="pill"
                  autoFocus
                  onClick={() => setDuplicate(null)}
                >
                  Don&apos;t add
                </button>
              ) : (
                <button
                  className="pill"
                  autoFocus
                  onClick={() => {
                    void call("add_tracks", {
                      playlist: duplicate.playlist,
                      tracks: duplicate.tracks,
                    });
                    setDuplicate(null);
                  }}
                >
                  Add new ones
                </button>
              )}
              <button
                className="pill primary"
                onClick={() => {
                  void call("add_tracks", {
                    playlist: duplicate.playlist,
                    tracks: duplicate.tracks,
                    again: true,
                  });
                  setDuplicate(null);
                }}
              >
                {duplicate.tracks.length === 1 ? "Add anyway" : "Add all"}
              </button>
            </div>
          </section>
        </div>
      )}
      {state.profile && deleteFolder && (
        <div
          className="modal-backdrop"
          {...dismissOnBackdrop(() => setDeleteFolder(null))}
        >
          <section
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-folder-title"
            aria-describedby="delete-folder-description"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== "Tab") return;
              const buttons = event.currentTarget.querySelectorAll("button");
              const first = buttons[0],
                last = buttons[buttons.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }}
          >
            <h2 id="delete-folder-title">Delete folder?</h2>
            <p id="delete-folder-description">
              Delete &quot;{deleteFolder.name}&quot; from your Spotify library?
              Playlists and subfolders inside will move up one level and remain
              in Your Library.
            </p>
            <div className="inline-actions">
              <button
                className="pill"
                autoFocus
                onClick={() => setDeleteFolder(null)}
              >
                Cancel
              </button>
              <button
                className="pill primary"
                onClick={() => {
                  void call("delete_folder", { id: deleteFolder.id });
                  setDeleteFolder(null);
                }}
              >
                Delete folder
              </button>
            </div>
          </section>
        </div>
      )}
      {state.profile && folderPicker && folderPlaylist && (
        <>
          <div
            className="popover-dismiss"
            onClick={() => setFolderPicker(null)}
          />
          <div
            role="menu"
            aria-label="Move to folder"
            className="song-menu popover entity-menu folder-picker"
            style={{
              left: Math.max(
                8,
                Math.min(folderPicker.x, window.innerWidth - 270),
              ),
              top: Math.max(
                8,
                Math.min(folderPicker.y, window.innerHeight - 360),
              ),
            }}
          >
            {!!folderPlaylist.folders?.length && (
              <button
                role="menuitem"
                onClick={() => {
                  void call("move_to_folder", {
                    playlist: folderPlaylist.id,
                    folder: null,
                  });
                  setFolderPicker(null);
                }}
              >
                Remove from folder
              </button>
            )}
            {(state.library_folders ?? []).map((folder) => {
              const current = folderPlaylist.folders?.at(-1)?.id === folder.id;
              return (
                <button
                  role="menuitem"
                  key={folder.id}
                  disabled={current}
                  style={{ paddingLeft: 12 + folder.parents.length * 16 }}
                  onClick={() => {
                    void call("move_to_folder", {
                      playlist: folderPlaylist.id,
                      folder: folder.id,
                    });
                    setFolderPicker(null);
                  }}
                >
                  <Folder size={16} />
                  {folder.name}
                </button>
              );
            })}
          </div>
        </>
      )}
      {renameFolder && (
        <div
          className="modal-backdrop"
          {...dismissOnBackdrop(() => setRenameFolder(null))}
        >
          <form
            className="dialog edit-playlist"
            aria-labelledby="rename-folder-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              if (!renameFolder.name.trim()) return;
              void call("rename_folder", {
                id: renameFolder.folder.id,
                name: renameFolder.name.trim(),
              });
              setRenameFolder(null);
            }}
          >
            <h2 id="rename-folder-title">Rename folder</h2>
            <label>
              <span>Name</span>
              <input
                className="field"
                autoFocus
                maxLength={100}
                value={renameFolder.name}
                onChange={(event) =>
                  setRenameFolder({ ...renameFolder, name: event.target.value })
                }
              />
            </label>
            <div className="inline-actions">
              <button
                type="button"
                className="pill"
                onClick={() => setRenameFolder(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="pill primary"
                disabled={!renameFolder.name.trim()}
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}
      <Suspense fallback={null}>
      {shortcutsOpen && (
        <ShortcutsDialog
          shortcuts={shortcuts}
          onClose={() => setShortcutsOpen(false)}
        />
      )}
      {about && (
        <AboutDialog
          updateStatus={state.update_status}
          updateVersion={state.update_version}
          onUpdate={() => void call("app_update", { action: "install" })}
          onNotice={notify}
          onClose={() => setAbout(false)}
        />
      )}
      {state.profile && settingsTab && (
        <SettingsWindow
          state={state}
          initialTab={settingsTab}
          onSettings={updateSettings}
          onLoadTtml={() => {
            setSettingsTab(null);
            setTtmlOpen("load");
          }}
          onDatabase={() => {
            setSettingsTab(null);
            setTtmlOpen("database");
          }}
          onOpen={(url) => void call("open_link", { url })}
          onClose={() => setSettingsTab(null)}
          onPlaylist={(id) => {
            setSettingsTab(null);
            navigate(`playlist:${id}`);
          }}
          onCall={call}
          onNotice={notify}
          onManageAnimator={() => {
            setSettingsTab(null);
            manageAnimator.current();
          }}
          onSoloistSetup={() => {
            setSettingsTab(null);
            setSoloistSetup({
              reason: state.keys_refused ? "refused" : "manual",
              mandatory: false,
            });
          }}
        />
      )}
      {state.profile && soloistSetup && (
        <SoloistSetup
          settings={state.settings}
          status={state.soloist}
          reason={soloistSetup.reason}
          mandatory={soloistSetup.mandatory}
          supported={soloistSupported}
          onSettings={updateSettings}
          onCall={call}
          onOpen={(url) => void call("open_link", { url })}
          onClose={() => setSoloistSetup(null)}
        />
      )}
      {state.profile && animatorPanel && (
        <AnimatorPanel
          animator={state.settings.lyrics_animator}
          onChange={(lyrics_animator) => updateSettings({ lyrics_animator })}
          onBack={() => {
            closeAnimatorPanel();
            setSettingsTab("Effects");
          }}
          onClose={closeAnimatorPanel}
        />
      )}
      {ttmlOpen && (
        <LoadTtml
          initialView={ttmlOpen}
          song={state.playback.item?.name ?? "No song playing"}
          localTrack={
            state.playback.item?.is_local ? state.playback.item : undefined
          }
          onLoad={(file, mode) => importFile(file, mode)}
          reviewer={state.settings.ttml_reviewer ?? "off"}
          onReviewer={(ttml_reviewer) => updateSettings({ ttml_reviewer })}
          onSubmit={(file) =>
            state.playback.item
              ? submitToLyssna(file, state.playback.item)
              : Promise.resolve()
          }
          submitBlocked={
            lyssnaRole === undefined
              ? "Checking your Lyssna account…"
              : lyssnaRole === null
                ? "Sign in to Lyssna in Settings to submit lyrics"
                : !PUBLISHING_ROLES.includes(lyssnaRole)
                  ? "Only Uploaders and above can submit from here"
                  : !state.playback.item
                    ? "Play the song you want to submit lyrics for"
                    : (youtubeMusicUploadBlock(state.playback.item) ?? null)
          }
          onReset={() => {
            clearTemporaryLoad(state.playback.item?.uri);
            void call("reset_lyrics").then(() =>
              notify("Imported lyrics cleared for this song."),
            );
            setTtmlOpen(false);
          }}
          onGuide={() =>
            void call("open_link", {
              url: "https://lyssna.org/guides",
            })
          }
          listSaved={listSavedLyrics}
          deleteSaved={async (key) => {
            await call("delete_saved_lyrics", { key });
          }}
          onPlay={(uri) => play({ command: "play", uri })}
          onDownload={(item) =>
            void rpc<[string, string]>("saved_lyrics_file", {
              key: item.key,
            }).then(
              ([filename, contents]) => {
                const link = document.createElement("a");
                link.href = URL.createObjectURL(
                  new Blob([contents], {
                    type:
                      item.kind === "ttml"
                        ? "application/ttml+xml"
                        : "text/plain",
                  }),
                );
                link.download = filename;
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
              },
              (error) => notify(String(error), true),
            )
          }
          onClose={() => setTtmlOpen(false)}
          onBulk={(files) =>
            rpc<BulkLyric[]>("bulk_lyrics", { files }).catch((why) => {
              notify(String(why), true);
              return files.map((file) => ({
                filename: file.filename,
                song: null,
                query: "",
                error: String(why),
              }));
            })
          }
          searchSongs={(query) =>
            rpc<{ results: { tracks: Track[] } }>("search_page", {
              query,
              kind: "tracks",
              offset: 0,
            }).then((page) => page.results.tracks.slice(0, 6))
          }
          attachSong={(file, track) =>
            rpc("attach_lyrics", {
              filename: file.filename,
              contents: file.contents,
              track,
            }).then(() => undefined)
          }
        />
      )}
      </Suspense>
      {editDialog && (
        <div
          className="modal-backdrop"
          {...dismissOnBackdrop(() => setEditDialog(null))}
        >
          <form
            className="dialog edit-playlist"
            aria-labelledby="edit-playlist-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              if (!editDialog.name.trim()) return;
              void call("edit_playlist", {
                playlist: editDialog.playlist,
                name: editDialog.name,
                description: editDialog.description,
                cover: editDialog.cover?.split(",", 2)[1] ?? null,
              });
              const cover = editDialog.cover;
              if (cover) {
                const id = editDialog.playlist.id;
                setCoverPreviews((current) => ({ ...current, [id]: cover }));
                dispatch({
                  type: "library",
                  playlists: state.playlists.map((item) =>
                    item.id === id
                      ? { ...item, images: [{ url: cover }] }
                      : item,
                  ),
                });
              }
              setEditDialog(null);
            }}
          >
            <h2 id="edit-playlist-title">Edit details</h2>
            <div className="edit-playlist-body">
              <label className="edit-playlist-cover" title="Choose photo">
                {editDialog.cover ? (
                  <img src={editDialog.cover} alt="" />
                ) : (
                  <Cover images={editDialog.playlist.images} />
                )}
                <span className="edit-playlist-cover-hint">
                  <ImagePlus size={28} />
                  Choose photo
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  aria-label="Choose playlist cover"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    coverJpeg(file).then(
                      (cover) =>
                        setEditDialog((current) =>
                          current ? { ...current, cover } : current,
                        ),
                      (error) => notify(String(error.message ?? error), true),
                    );
                  }}
                />
              </label>
              <div className="edit-playlist-fields">
                <label>
                  <span>Name</span>
                  <input
                    className="field"
                    autoFocus
                    maxLength={100}
                    value={editDialog.name}
                    onChange={(event) =>
                      setEditDialog({ ...editDialog, name: event.target.value })
                    }
                  />
                </label>
                <label>
                  <span>Description</span>
                  <textarea
                    className="field"
                    rows={4}
                    maxLength={300}
                    placeholder="Add an optional description"
                    value={editDialog.description}
                    onChange={(event) =>
                      setEditDialog({
                        ...editDialog,
                        description: event.target.value,
                      })
                    }
                  />
                </label>
              </div>
            </div>
            {editDialog.cover && (
              <p className="edit-playlist-legal">
                By saving, you confirm you have the right to use this image.
              </p>
            )}
            <div className="inline-actions">
              <button
                type="button"
                className="pill"
                onClick={() => setEditDialog(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="pill primary"
                disabled={!editDialog.name.trim()}
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}
      {removeDialog && (
        <div
          className="modal-backdrop"
          {...dismissOnBackdrop(() => setRemoveDialog(null))}
        >
          <section
            className="dialog"
            role="alertdialog"
            aria-labelledby="remove-playlist-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="remove-playlist-title">
              {removeDialog.own
                ? "Delete from Your Library?"
                : "Remove from Your Library?"}
            </h2>
            <p>
              {removeDialog.own
                ? `This will delete ${removeDialog.name} from Your Library.`
                : `${removeDialog.name} will be removed from Your Library.`}
            </p>
            <div className="inline-actions">
              <button
                className="pill"
                autoFocus
                onClick={() => setRemoveDialog(null)}
              >
                Cancel
              </button>
              <button
                className="pill primary"
                onClick={() => {
                  void call("remove_playlist", {
                    id: removeDialog.id,
                    name: removeDialog.name,
                  });
                  updateSettings(
                    saveAccountOrder(
                      state,
                      forgetPlaylist(accountOrder(state), removeDialog.id),
                    ),
                  );
                  if (state.route === `playlist:${removeDialog.id}`)
                    navigate("home");
                  setRemoveDialog(null);
                }}
              >
                {removeDialog.own ? "Delete" : "Remove"}
              </button>
            </div>
          </section>
        </div>
      )}
      {folderDialog && (
        <div
          className="modal-backdrop"
          {...dismissOnBackdrop(() => setFolderDialog(false))}
        >
          <section
            className="dialog"
            onClick={(event) => event.stopPropagation()}
          >
            <h2>Create a folder</h2>
            <p>Adds a folder to Your Library on Spotify.</p>
            <input
              className="field"
              placeholder="Folder name"
              value={folderName}
              onChange={(event) => setFolderName(event.target.value)}
              autoFocus
            />
            <div className="inline-actions">
              <button className="pill" onClick={() => setFolderDialog(false)}>
                Cancel
              </button>
              <button
                className="pill primary"
                disabled={!folderName.trim()}
                onClick={() => {
                  void call("create_folder", { name: folderName.trim() });
                  setFolderName("");
                  setFolderDialog(false);
                }}
              >
                Create folder
              </button>
            </div>
          </section>
        </div>
      )}
      {sessionScreen(state) === "restoring" && (
        <div
          className="startup-screen"
          role="status"
          aria-label="Restoring session"
        >
          <MicLoader size={56} />
          <strong>Lyssna</strong>
          <span>Restoring session…</span>
        </div>
      )}
      {sessionScreen(state) === "client" && soloistBooting && (
        <div
          className="startup-screen"
          role="status"
          aria-label="Starting Spotify Soloist"
        >
          <MicLoader size={56} />
          <strong>Lyssna</strong>
          <span>
            {state.soloist?.state === "installing"
              ? "Downloading Spotify Soloist…"
              : "Starting Spotify Soloist…"}
          </span>
        </div>
      )}
      {sessionScreen(state) === "setup" && (
        <Setup
          state={state}
          onSignIn={(clientId) => {
            dispatch({ type: "login_pending" });
            void rpc("sign_in", { clientId }).catch((error) =>
              dispatch({
                type: "login_failed",
                issue: { message: String(error), retry_saved: false },
              }),
            );
          }}
          onConnectYtm={() => {
            void rpc("connect_provider", { provider: "youtube_music" }).catch(
              (error) =>
                dispatch({
                  type: "login_failed",
                  issue: { message: String(error), retry_saved: false },
                }),
            );
          }}
          onRetry={() => {
            dispatch({ type: "login_pending", restoring: true });
            void rpc("retry_sign_in").catch((error) =>
              dispatch({
                type: "login_failed",
                issue: { message: String(error), retry_saved: true },
              }),
            );
          }}
          onCancel={() => void call("cancel_sign_in")}
          loadAccounts={loadAccounts}
          onSwitch={(id) => void call("switch_account", { id })}
          onOpenDashboard={() =>
            void call("open_link", {
              url: "https://developer.spotify.com/dashboard",
            })
          }
        />
      )}
      {state.prompt_default_provider && sessionScreen(state) === "client" && (
        <div
          className="notice-banner"
          role="dialog"
          aria-label="Choose default music service"
          style={{
            position: "fixed",
            bottom: 96,
            right: 20,
            zIndex: 900,
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "12px 16px",
            borderRadius: 12,
            background: "var(--surface-elevated, #1e1e26)",
            border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
            boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
            maxWidth: 460,
          }}
        >
          <span style={{ fontSize: 13, lineHeight: 1.4 }}>
            You are now connected to both Spotify and YouTube Music. Make{" "}
            <strong>
              {state.prompt_default_provider === "youtube_music"
                ? "YouTube Music"
                : "Spotify"}
            </strong>{" "}
            your default service?
          </span>
          <button
            className="pill primary"
            onClick={() =>
              void call("set_preferred_provider", {
                provider: state.prompt_default_provider,
              })
            }
          >
            Set default
          </button>
          <button
            className="pill outline"
            onClick={() => void call("dismiss_default_provider_prompt")}
          >
            Keep current
          </button>
        </div>
      )}
      <UpdatePrompt
        state={state}
        enabled={sessionScreen(state) !== "restoring"}
        current={nightlyCommit}
      />
      {sessionScreen(state) === "client" && <PulledSyncsNotice />}
      <Welcome screen={sessionScreen(state)} />
      {firstBuildOpen && installingNightly && (
        <Suspense fallback={null}>
          <NightlyDialog
            report={state.nightly ?? null}
            starting={false}
            onStart={() => void call("nightly_build")}
            onCancelBuild={() => void call("nightly_cancel")}
            onHide={() => setFirstBuildOpen(false)}
            onLog={() => void call("nightly_log")}
          />
        </Suspense>
      )}
      {state.toast && (
        <div
          key={state.toast.lively ? state.toast.serial : undefined}
          className={`toast ${state.toast.error ? "error" : ""}`}
          data-lively={state.toast.lively || undefined}
          role="status"
        >
          {state.toast.lively && !state.toast.error && <Confetti />}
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
      <input
        className="file-input"
        type="file"
        accept=".ttml,.xml,.lrc"
        ref={fileInput}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void importFile(file);
          event.target.value = "";
        }}
      />
    </div>
  );
}

/** Where the pointer sits along a slider, 0 to 1. Sets `--hover` for the
 * light preview fill Spotify shows ahead of the current value. */
function hoverPreview(input: HTMLInputElement, clientX: number) {
  const box = input.getBoundingClientRect();
  const at = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  input.style.setProperty("--hover", `${at * 100}%`);
  return at;
}
/** The player bar's song time and seek bar: the only part that follows
 *  song time every frame, so the rest of the bar does not render again. */
function SeekRow({
  state,
  onPlayer,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
}) {
  const ad = state.playback.ad;
  const track = state.playback.item;
  // Every frame would restyle and lay out the page 240 times a second on
  // fast displays; the bar moves well under a pixel in this step.
  const current = usePosition(
    state,
    Math.min(250, Math.max(50, (track?.duration_ms ?? 0) / 1500)),
  );
  const [seeking, setSeeking] = useState<number | null>(null),
    [seekHover, setSeekHover] = useState<number | null>(null);
  const dragging = useRef(false);
  const pendingSeek = useRef<number | null>(null);
  const seek = () => {
    dragging.current = false;
    const target = pendingSeek.current;
    pendingSeek.current = null;
    setSeeking(null);
    if (target !== null) onPlayer({ command: "seek", positionMs: target });
  };
  const cancelSeek = () => {
    dragging.current = false;
    pendingSeek.current = null;
    setSeeking(null);
  };
  useEffect(() => {
    cancelSeek();
  }, [track?.uri, ad?.title]);
  if (ad) {
    const duration = Math.max(1, ad.duration_ms || 1);
    const progress = Math.min(duration, ad.progress_ms || 0);
    return (
      <div className="seek-row is-ad">
        <time>{formatTime(progress)}</time>
        <div className="seek-track">
          <input
            aria-label="Advertisement progress"
            type="range"
            min="0"
            max={duration}
            value={progress}
            disabled
            style={
              { "--range": `${(progress / duration) * 100}%` } as CSSProperties
            }
          />
        </div>
        <time>{formatTime(ad.duration_ms || 0)}</time>
      </div>
    );
  }
  return (
    <div className="seek-row">
      <time>{formatTime(seeking ?? current)}</time>
      <div className="seek-track">
        {seekHover !== null && track?.duration_ms ? (
          <span
            className="seek-tooltip"
            style={{ left: `${seekHover * 100}%` }}
            aria-hidden="true"
          >
            {formatTime(seekHover * track.duration_ms)}
          </span>
        ) : null}
        <input
          aria-label="Seek position"
          type="range"
          min="0"
          max={track?.duration_ms || 1}
          value={seeking ?? current}
          style={
            {
              "--range": `${((seeking ?? current) / Math.max(1, track?.duration_ms || 1)) * 100}%`,
            } as CSSProperties
          }
          onChange={(event) => {
            // Chromium fires change on mouseup, after the release has
            // seeked and the bar has gone back to song time; seeking to
            // that would undo the click.
            if (event.nativeEvent.type === "change") return;
            const value = Number(event.target.value);
            if (dragging.current) {
              pendingSeek.current = value;
              setSeeking(value);
            } else {
              pendingSeek.current = null;
              setSeeking(null);
              onPlayer({ command: "seek", positionMs: value });
            }
          }}
          onPointerDown={(event) => {
            dragging.current = true;
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {}
          }}
          onPointerUp={seek}
          onKeyUp={seek}
          onPointerCancel={cancelSeek}
          onLostPointerCapture={seek}
          onBlur={seek}
          onPointerMove={(event) =>
            setSeekHover(hoverPreview(event.currentTarget, event.clientX))
          }
          onPointerLeave={(event) => {
            event.currentTarget.style.removeProperty("--hover");
            setSeekHover(null);
          }}
        />
      </div>
      <time>{formatTime(track?.duration_ms || 0)}</time>
    </div>
  );
}

function PlayerBar({
  state,
  onPlayer,
  onDJRequest,
  creatorSlots,
  onToggle,
  onAlbum,
  onArtist,
  onSave,
  onDislike,
  onLyrics,
  onTtml,
  ttmlActive,
  onQueue,
  onDevices,
  onSidebar,
  onFullscreen,
  lyricsActive,
  sidebarActive,
  queueActive,
  devicesActive,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  onDJRequest: () => void;
  creatorSlots?: Record<
    "wave" | "speed" | "extras" | "play",
    (slot: HTMLElement | null) => void
  >;
  onToggle: () => void;
  onAlbum: (album: Album) => void;
  onArtist: (artist: Artist) => void;
  onSave: (track: Track) => void;
  onDislike: (track: Track) => void;
  onLyrics: () => void;
  onTtml?: () => void;
  ttmlActive: boolean;
  onQueue: () => void;
  onDevices: () => void;
  onSidebar: () => void;
  onFullscreen: (cinema: boolean) => void;
  lyricsActive: boolean;
  sidebarActive: boolean;
  queueActive: boolean;
  devicesActive: boolean;
}) {
  const track = state.playback.item;
  const [volume, setVolume] = useState(
    state.playback.device.volume_percent ?? state.settings.volume_percent ?? 70,
  );
  // The level Unmute brings back; a drag to zero passes through every level
  // on the way down, so only where one ends counts.
  const audible = useRef(volume || state.settings.volume_percent || 70);
  const draggingVolume = useRef(false);
  if (volume && !draggingVolume.current) audible.current = volume;
  const volumeCallback = useRef(onPlayer);
  volumeCallback.current = onPlayer;
  const volumeControl = useMemo(
    () =>
      new VolumeControl(
        (value) => volumeCallback.current({ command: "volume", volume: value }),
        setVolume,
      ),
    [],
  );
  useEffect(() => () => volumeControl.dispose(), [volumeControl]);
  const saved = track && state.saved[track.uri];
  const elsewhere =
    !!state.playback.device.name &&
    state.playback.device.is_active &&
    state.playback.device.id !== "ytm" &&
    !isThisComputer(state, state.playback.device) &&
    !(state.settings.soloist && state.playback.device.name === SOLOIST_DEVICE);
  // The playback state lacks the platform; the device list has it.
  const playingOn =
    state.devices.find((device) =>
      state.playback.device.id
        ? device.id === state.playback.device.id
        : device.name === state.playback.device.name,
    ) ?? state.playback.device;
  useEffect(() => {
    volumeControl.observe(
      state.playback.device.volume_percent ??
        (state.settings.soloist ? state.settings.volume_percent : undefined),
      state.playback.device.id ?? state.playback.device.name,
    );
  }, [
    state.playback.device.volume_percent,
    state.playback.device.id,
    state.playback.device.name,
    state.settings.soloist,
    state.settings.volume_percent,
    volumeControl,
  ]);
  // While timing in Repeat One, Previous and Next go to the song's edges
  // instead of leaving it.
  const songEdges =
    !!creatorSlots && state.playback.repeat_state === "track" && !!track;
  return (
    <footer
      className={`player-bar ${elsewhere ? "has-elsewhere" : ""}${creatorSlots ? " creator-mode" : ""}`}
      inert={!state.profile}
    >
      <div className="player-song">
        {state.playback.ad ? (
          <>
            {state.playback.ad.thumbnail_url ? (
              <div className="player-ad-thumb">
                <img
                  src={state.playback.ad.thumbnail_url}
                  alt={state.playback.ad.title || "Advertisement"}
                />
                <span className="player-ad-pill">AD</span>
              </div>
            ) : (
              <div className="player-ad-badge" aria-label="Advertisement">
                AD
              </div>
            )}
            <div className="player-ad-meta">
              <strong className="player-ad-title">
                {state.playback.ad.title || "Advertisement"}
              </strong>
              <span className="player-ad-author">
                {state.playback.ad.author || "YouTube Music"}
              </span>
            </div>
            {state.playback.ad.skippable ? (
              <button
                type="button"
                className="pill outline player-ad-skip"
                onClick={() => onPlayer({ command: "skip_ad" })}
              >
                Skip ad
              </button>
            ) : state.playback.ad.skip_in_sec != null &&
              state.playback.ad.skip_in_sec > 0 ? (
              <span className="player-ad-countdown">
                Skip in {state.playback.ad.skip_in_sec}s
              </span>
            ) : null}
          </>
        ) : state.narrating ? (
          <DJPresentation playing={state.playback.is_playing} />
        ) : track ? (
          <>
            <Cover
              images={track.album.images}
              contextRoute={
                track.album.id
                  ? `album:${track.album.id}`
                  : track.album.uri?.replace("spotify:", "")
              }
              contextName={track.album.name}
              onClick={() => onAlbum(track.album)}
            />
            <div>
              <TrackTitle
                track={track}
                onAlbum={onAlbum}
                reduceMotion={state.settings.reduce_motion}
              />
              <Marquee
                text={artistNames(track)}
                reduceMotion={state.settings.reduce_motion}
              >
                <ExplicitBadge track={track} />
                <ArtistLinks artists={track.artists} onArtist={onArtist} />
              </Marquee>
            </div>
            {track.uri.startsWith("ytm:") ? (
              <>
                <LikeButton
                  liked={!!saved}
                  size={18}
                  onClick={() => onSave(track)}
                />
                <DislikeButton
                  disliked={!!state.disliked[track.uri]}
                  size={18}
                  onClick={() => onDislike(track)}
                />
              </>
            ) : (
              <button
                className={`icon-button ${saved ? "is-saved" : ""}`}
                title="Save to Liked Songs"
                onClick={() => onSave(track)}
              >
                {saved ? (
                  <CircleCheck size={20} fill="currentColor" stroke="#000" />
                ) : (
                  <CirclePlus size={20} />
                )}
              </button>
            )}
          </>
        ) : (
          <div className="player-placeholder">
            Make room for your next favourite.
          </div>
        )}
      </div>
      <div className="player-transport">
        <div className="transport-buttons">
          <button
            className={`icon-button ${state.playback.shuffle_state ? "active" : ""}`}
            title="Shuffle"
            disabled={!!state.playback.ad}
            onClick={() =>
              onPlayer({
                command: "shuffle",
                enabled: !state.playback.shuffle_state,
              })
            }
          >
            <ShuffleIcon size={18} />
          </button>
          <button
            className="icon-button"
            title={songEdges ? "Song start" : "Previous song"}
            disabled={!!state.playback.ad}
            onClick={() =>
              onPlayer(
                songEdges
                  ? { command: "seek", positionMs: 0 }
                  : { command: "previous" },
              )
            }
          >
            <PreviousIcon size={16.5} />
          </button>
          {creatorSlots ? (
            // The creator may play the song itself; its button shows that.
            <span className="creator-play-slot" ref={creatorSlots.play} />
          ) : (
            <button
              className="play-toggle"
              aria-label={state.playback.is_playing ? "Pause" : "Play"}
              title="Play / pause · Space"
              onClick={onToggle}
              disabled={!track && !state.playback.ad}
            >
              {state.pending ? (
                <LoaderCircle className="spin" size={18} />
              ) : state.playback.is_playing ? (
                <PauseIcon size={18} />
              ) : (
                <PlayIcon size={18} />
              )}
            </button>
          )}
          <button
            className="icon-button"
            title={songEdges ? "Song end" : "Next song"}
            disabled={!!state.playback.ad}
            onClick={() => {
              if (!songEdges || !track?.duration_ms)
                return onPlayer({ command: "next" });
              onPlayer({ command: "pause" });
              onPlayer({
                command: "seek",
                positionMs: Math.max(0, track.duration_ms - 1),
              });
            }}
          >
            <NextIcon size={16.5} />
          </button>
          <button
            className={`icon-button ${state.playback.repeat_state !== "off" && state.playback.repeat_state ? "active" : ""}`}
            title="Repeat"
            disabled={!!state.playback.ad}
            onClick={() =>
              onPlayer({
                command: "repeat",
                repeat:
                  state.playback.repeat_state === "off" ||
                  !state.playback.repeat_state
                    ? "context"
                    : state.playback.repeat_state === "context"
                      ? "track"
                      : "off",
              })
            }
          >
            {state.playback.repeat_state === "track" ? (
              <RepeatIcon one size={18} />
            ) : (
              <RepeatIcon size={18} />
            )}
          </button>
        </div>
        {creatorSlots ? (
          <div className="creator-wave-row">
            <div className="creator-wave-slot" ref={creatorSlots.wave} />
            <div className="creator-speed-slot" ref={creatorSlots.speed} />
          </div>
        ) : (
          <SeekRow state={state} onPlayer={onPlayer} />
        )}
      </div>
      <div className="player-extras">
        {(state.dj_context || state.narrating || state.dj_pending) && (
          <DJButton
            onRefresh={() => onPlayer({ command: "dj" })}
            onHold={onDJRequest}
          />
        )}
        {creatorSlots && (
          <span className="creator-extras-slot" ref={creatorSlots.extras} />
        )}
        <button
          className={`icon-button ${lyricsActive ? "active" : ""}`}
          title="Lyrics"
          onClick={onLyrics}
        >
          <Mic2 size={20} />
        </button>
        <button
          className={`icon-button ${queueActive ? "active" : ""}`}
          title="Queue"
          onClick={onQueue}
        >
          <ListMusic size={21} />
        </button>
        <button
          className={`icon-button devices-button${devicesActive ? " active" : ""}${elsewhere ? " connected" : ""}`}
          title="Devices"
          onClick={onDevices}
        >
          {elsewhere ? (
            <DeviceIcon
              kind={deviceKind(playingOn)}
              platform={devicePlatform(playingOn)}
              size={21}
            />
          ) : (
            <Speaker size={20} />
          )}
        </button>
        <button
          className={`icon-button ${sidebarActive ? "active" : ""}`}
          title="Now playing"
          onClick={onSidebar}
        >
          <PanelRight size={20} />
        </button>
        <button
          className="icon-button volume-button"
          title={volume ? "Mute" : "Unmute"}
          onClick={() => {
            volumeControl.edit(volume ? 0 : audible.current);
            volumeControl.finish();
          }}
        >
          {volume ? <Volume2 size={21} /> : <VolumeX size={21} />}
        </button>
        <input
          className="volume-range"
          aria-label="Volume"
          type="range"
          min="0"
          max="100"
          value={volume}
          onPointerDown={() => {
            draggingVolume.current = true;
            volumeControl.begin();
          }}
          onPointerUp={() => {
            draggingVolume.current = false;
            if (volume) audible.current = volume;
            volumeControl.finish();
          }}
          onPointerCancel={() => {
            draggingVolume.current = false;
            volumeControl.finish();
          }}
          onKeyUp={() => volumeControl.finish()}
          onBlur={() => volumeControl.finish()}
          style={{ "--range": `${volume}%` } as CSSProperties}
          onPointerMove={(event) =>
            hoverPreview(event.currentTarget, event.clientX)
          }
          onPointerLeave={(event) =>
            event.currentTarget.style.removeProperty("--hover")
          }
          onChange={(event) => {
            const next = Number(event.target.value);
            volumeControl.edit(next);
          }}
        />
        {state.settings.cinema_lyrics && (
          <button
            className="icon-button"
            title="Cinema Lyrics"
            aria-label="Cinema Lyrics"
            onClick={() => void rpc("toggle_cinema_lyrics").catch(() => {})}
          >
            <CinemaIcon />
          </button>
        )}
        {state.settings.lyrics_popout_button !== false && (
          <button
            className="icon-button"
            title="Lyrics popout"
            aria-label="Lyrics popout"
            onClick={() => void rpc("toggle_lyrics_popout").catch(() => {})}
          >
            <PopoutIcon />
          </button>
        )}
        {onTtml && (
          <button
            className={`icon-button ttml-button ${ttmlActive ? "active" : ""}`}
            title="TTML Creator"
            onClick={onTtml}
          >
            <FilePenLine size={19} />
          </button>
        )}
        <button
          className="icon-button"
          title="Full screen lyrics"
          onClick={(event) => onFullscreen(event.shiftKey)}
        >
          <Maximize2 size={19} />
        </button>
      </div>
      {/* Like Spotify, a green bar names the speaker playing when it is
          not this computer, and opens the device list. */}
      {elsewhere && (
        <button
          className="playing-elsewhere"
          onClick={onDevices}
          title="Connect to a device"
        >
          <DeviceIcon
            kind={deviceKind(playingOn)}
            platform={devicePlatform(playingOn)}
            size={16}
          />
          Playing on {state.playback.device.name}
        </button>
      )}
    </footer>
  );
}

function Setup({
  state,
  onSignIn,
  onConnectYtm,
  onRetry,
  onCancel,
  onOpenDashboard,
  loadAccounts,
  onSwitch,
}: {
  state: AppState;
  onSignIn: (id: string) => void;
  onConnectYtm: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onOpenDashboard: () => void;
  loadAccounts: () => Promise<Profile[]>;
  onSwitch: (id: string) => void;
}) {
  const [id, setId] = useState(state.settings.client_id);
  const [developerMode, setDeveloperMode] = useState(false);
  const [accounts, setAccounts] = useState<Profile[]>([]);
  useEffect(() => {
    if (state.login_pending) return;
    let live = true;
    void loadAccounts()
      .then((list) => live && setAccounts(list ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [state.login_pending, loadAccounts]);
  useEffect(() => {
    setId(state.settings.client_id);
  }, [state.settings.client_id]);
  return (
    <div className="setup-backdrop">
      <SetupAmbience
        still={
          state.settings.reduce_motion ||
          window.matchMedia("(prefers-reduced-motion: reduce)").matches
        }
      />
      <section
        className="setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.stopPropagation();
        }}
      >
        <div className="setup-logo">
          <Logo size={40} />
        </div>
        <h1 id="setup-title">
          {state.login_issue ? "Reconnect Spotify" : "Log in to Lyssna"}
        </h1>
        <p>Use your Spotify account to play your music.</p>
        <p className="setup-premium">
          Spotify Premium, or Spotify Free with Spotify Soloist
        </p>
        {state.login_issue && (
          <div className="setup-recovery" role="alert">
            <p>{state.login_issue.message}</p>
            {state.login_issue.retry_saved &&
              id === state.settings.client_id && (
                <button
                  className="pill"
                  disabled={state.login_pending}
                  onClick={onRetry}
                >
                  Retry saved sign-in
                </button>
              )}
          </div>
        )}
        {!state.login_pending && !developerMode && accounts.length > 0 && (
          <div
            className="setup-accounts"
            aria-label="Accounts on this computer"
          >
            {accounts.map((account) => (
              <button
                key={account.id}
                className="pill setup-account"
                onClick={() => onSwitch(account.id)}
              >
                Continue as {account.display_name || account.id}
              </button>
            ))}
          </div>
        )}
        {developerMode && (
          <div className="setup-steps">
            <button className="text-link" onClick={onOpenDashboard}>
              1. Create an app in Spotify Developer Dashboard{" "}
              <ExternalLink size={14} />
            </button>
            <label>
              2. Add this redirect URI
              <code>http://127.0.0.1:43821/callback</code>
            </label>
            <label htmlFor="client-id">3. Enter your Client ID</label>
            <input
              className="field"
              id="client-id"
              value={id}
              onChange={(event) => setId(event.target.value.trim())}
              placeholder="32-character Spotify Client ID"
              autoComplete="off"
              spellCheck={false}
              disabled={state.login_pending}
            />
          </div>
        )}
        <button
          className="pill primary setup-sign-in"
          disabled={
            state.login_pending ||
            !state.booted ||
            (developerMode && !/^[a-fA-F0-9]{32}$/.test(id))
          }
          onClick={() => onSignIn(developerMode ? id : "")}
        >
          {state.login_pending || !state.booted ? (
            <>
              <LoaderCircle size={18} className="spin" />
              Connecting…
            </>
          ) : state.login_issue ? (
            "Sign in again"
          ) : (
            "Sign in with Spotify"
          )}
        </button>
        {!state.login_pending && !developerMode && (
          <button
            className="pill outline setup-sign-in"
            disabled={!state.booted}
            onClick={onConnectYtm}
          >
            Sign in with YouTube Music
          </button>
        )}
        {state.login_pending ? (
          <>
            <p className="setup-help">
              Complete sign-in in your browser.
              {developerMode
                ? " Audio playback may request another authorization."
                : " Return here when Spotify finishes signing you in."}
            </p>
            <button className="text-link muted" onClick={onCancel}>
              Cancel sign-in
            </button>
          </>
        ) : (
          <button
            className="text-link muted setup-mode"
            aria-expanded={developerMode}
            onClick={() => setDeveloperMode(!developerMode)}
          >
            {developerMode
              ? "Use Spotify account sign-in"
              : "Developer connection (optional)"}
          </button>
        )}
        <small>No password or client secret is stored in Lyssna.</small>
        <div className="legal-links">
          <LegalLinks />
        </div>
      </section>
    </div>
  );
}

export default App;
