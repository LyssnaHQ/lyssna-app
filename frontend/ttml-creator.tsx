import { clippedTitle } from "./clipped-title";
import { isThisComputer } from "./local-device";
import { carryDrag, wheeledLately } from "./pointer-drag";
import { voicesOf } from "./song-parts";
import { resolveSongVoices, voiceStyleFor } from "./voice-colors";
import {
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ChevronDown,
  Copy,
  Download,
  Ellipsis,
  Eye,
  FileInput,
  EyeOff,
  History,
  ClipboardCheck,
  AudioWaveform,
  Pause,
  AlignStartVertical,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Send,
  Settings,
  Tags,
  Trash2,
  Type,
  Upload,
  Languages,
  Captions,
  Undo2,
  Wand2,
  Scissors,
  Globe,
  Headphones,
  Layers,
  X,
  TextSelect,
  Pencil,
  Eraser,
  MessageSquare,
  BetweenHorizontalStart,
  BetweenHorizontalEnd,
  Users,
  BookmarkPlus,
  TimerOff,
  Replace,
  CornerDownLeft,
  Space,
  Link2,
  Merge,
  Check,
  LoaderCircle,
  WandSparkles,
  PilcrowLeft,
  PilcrowRight,
} from "lucide-react";
import { reviewEditor, type ReviewOpen } from "./review-editor";
import { feedbackChanged } from "./submission-feedback";
import { sectionsForUpload, youtubeMusicUploadBlock } from "./ttml-submission";
import {
  matchingReviewLines,
  matchingWordQuote,
  type ReviewQuoteWord,
} from "./review-quotes";
import { Cover, lyricSourceName, usePlaybackClock } from "./components";
import { onWindowActivity, windowActivity } from "./window-activity";
import type { AppState } from "./state";
import type {
  AppleOriginal,
  Line,
  Lyrics,
  PlayerRequest,
  Track,
} from "./types";
import {
  dismissDraft,
  forgetWorking,
  markWorking,
  setShowsPreview,
  showLive,
  showsPreview,
} from "./ttml-working";
import { IS_MAC, MODIFIER } from "./platform";
import {
  applyIssueFix,
  autoFix,
  clearFix,
  disputeKey,
  inSongCase,
  issueCursor,
  type FormatCheck,
  type FormatIssue,
} from "./format-check";
import {
  FormatCheckButton,
  spotifyAlbum,
  useFormatCheck,
  useSongCase,
} from "./format-check-panel";
import {
  AutoFetchPrompt,
  automationAllowed,
  type AutomationStart,
  readAutomationStart,
  rememberAutomation,
  saveAutomationStart,
} from "./auto-fetch";
import {
  assistReport,
  importedFeatures,
  withAssist,
  type AssistFeature,
  type DraftAssist,
} from "./ttml-assist";
import { GeniusLinkForm, openGenius } from "./genius-link";
import { TOUR_KEY, TtmlTour } from "./ttml-tour";
import {
  type CreatorLine,
  type Cursor,
  type MetaEntry,
  type SongMeta,
  AUTHOR_KEYS,
  defaultMetadata,
  withSongwriters,
  withRelease,
  breakLine,
  clampCursor,
  clearAll,
  toLyrics,
  clearTiming,
  duplicateLine,
  insertLineCopies,
  wholeSections,
  editUnit,
  appendWords,
  fileName,
  formatTime,
  fromLyrics,
  geniusBackgrounds,
  addMissing,
  type GeniusChanges,
  type GeniusDiffer,
  bracketsToBackground,
  type GeniusKind,
  unmarkGenius,
  mergeNext,
  splitAllWords,
  hasJapanese,
  splitJapanese,
  readingsFrom,
  insertBlankLine,
  creatorDirection,
  joinHyphenated,
  cursorAt,
  keepTimings,
  lineSpan,
  lineTimingOnly,
  adjacentLine,
  detectLineSync,
  hasWordTiming,
  markLine,
  singingAt,
  markEnd,
  markNext,
  timingCursor,
  markStart,
  moveLines,
  moveSectionHeading,
  moveWord,
  moveWords,
  deletePicked,
  applyRomanized,
  nextCursor,
  romanizeRequest,
  sameReadings,
  setUnitRoman,
  splitReadings,
  romanParts,
  romanPieces,
  parseText,
  unknownSections,
  previousCursor,
  problems,
  progress,
  removeLine,
  setLineText,
  textOf,
  splitMatching,
  replaceMatching,
  splitUnit,
  adjustSplit,
  timed,
  toText,
  toTtml,
  toggleJoin,
  toggleLine,
  wordBounds,
  moveSpace,
  setLineFlag,
  shiftLines,
  clearLines,
  removeLines,
  canSeed,
  sectionStart,
  setUnitVoice,
  setLineVoice,
  unitVoice,
  lineVoice,
  sectionVoices,
  songArtists,
  togetherOf,
  setSection,
  fillSectionSingers,
  removeSpaces,
  songwriterNames,
  setSectionSingers,
  DEFAULT_PRIMARY_SHARE,
  duetsFromSingers,
  wantsSections,
  onlyTimingDiffers,
  withLatestTimings,
  sectionEnd,
  TOGETHER,
  fixSplits,
} from "./ttml-creator-model";
import { romanizeLyrics } from "./romanization";
import {
  GENIUS_SIGN_IN,
  geniusAlign,
  geniusFailure,
  type GeniusPage,
  geniusLyrics,
  localLink,
} from "./genius";
import { MetadataDialog } from "./ttml-metadata";
import { CreatorSpeed, TtmlWave } from "./ttml-bar";
import { PauseIcon, PlayIcon } from "./player-icons";
import { TtmlSpectrogram } from "./ttml-spectrogram";
import {
  AUTO_BPM_KEY,
  findTempos,
  saveBeat,
  savedBeat,
  tidyBeat,
} from "./ttml-beat-controls";
import { snapTime, type Beat } from "./beat-tempo";
import {
  readTimingAssistance,
  type TimingAssistance,
  timingAssistanceKey,
} from "./timing-assistance";
import { createPortal } from "react-dom";
import { refreshGuide, syllableGuide } from "./syllable-guide";
import { rpc } from "./bridge";
import { CreatorSyncLock, SyncButton, useCreatorSync } from "./creator-sync";
import { askSignIn } from "./sign-in-request";
import {
  hasLyrics,
  MarkInstrumental,
  markedInstrumental,
} from "./mark-instrumental";
import { creatorTransport, direct, useCreatorPlayer } from "./creator-player";
import { SOLOIST_DEVICE } from "./soloist-settings";
import {
  type ExportFormat,
  type WordFormat,
  EXPORT_FORMATS,
  WORD_FORMATS,
  exportLyrics,
  formatOf,
  parseWordFormat,
} from "./ttml-formats";

const FORMAT_NAMES: Record<ExportFormat | "ttml", string> = {
  ttml: "TTML",
  lrc: "LRC (lines only)",
  qrc: "QRC",
  yrc: "YRC",
  lys: "Lyricify Syllable",
  eslrc: "ESLyric",
};
import {
  type KeyAction,
  type KeyMap,
  CreatorSettingsDialog,
  actionFor,
  keyLabel,
  loadKeys,
  saveKeys,
} from "./ttml-keys";
import {
  type DraftReview,
  type DraftVersion,
  type SavedSong,
  addVersion,
  deleteSaves,
  forgetReview,
  listDrafts,
  listVersions,
  loadDraft,
  packDrafts,
  newVersionDue,
  savedLabel,
  writeDraft,
} from "./ttml-saves";
import { reviewSubmission, revisionTtml, saveReviewTtml } from "./review-api";
import {
  SubmitCheck,
  type CreditEstimate,
  type SubmitBaseline,
} from "./submit-check";
import { wordTimed } from "./sync-diff";
import {
  type LearnedSplits,
  cutAt,
  fitSplitToTiming,
  suggestSplit,
  readLearnedSplits,
  SPLITS_KEY,
} from "./ttml-syllables";
import {
  type MenuAction,
  type SplitChoice,
  SplitDialog,
  GeniusReview,
  ReadingSplitDialog,
  ReplaceDialog,
  type ReplaceChoice,
  WordMenu,
} from "./ttml-word-menu";
import "./ttml-creator.css";
import { dismissOnBackdrop } from "./backdrop";
import { useCreatorAutomations } from "./creator-automations";
import { estimateWordTimes, useSeedLyrics } from "./seed-lyrics";
import {
  canShowReadings,
  parseRomanView,
  ROMAN_VIEWS,
  useReadings,
} from "./creator-readings";
import { useEmDash } from "./em-dash";
import { usePinnedButtons, type CreatorButton } from "./creator-buttons";
import { applyVoicePalette, voiceKey, voicePalette } from "./voice-palette";
import {
  dismissSuggestions,
  headingVoices,
  shownVoicePalette,
  submissionPalette,
  useStoredVoiceColors,
  useVoiceColorFetch,
} from "./voice-suggestions";
import { SuggestionInput } from "./suggestion-input";
import {
  boxColor,
  SectionSingers,
  singerBoxes,
  type SingerBox,
} from "./section-singers";

const JUMP_HOLD_MS = 7000;
const MIN_SPEED = 0.25;
const MAX_SPEED = 1.5;
// Covers the time each player takes to act on a pause.
const SOLOIST_END_LEAD_MS = 500;
const OWN_END_LEAD_MS = 200;
const clampSpeed = (value: number) =>
  Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(value * 20) / 20));
const SPECTROGRAM_KEY = "lyssna.ttml-spectrogram";
const SCRUB_CLIP_MS = 180;
const SYNC_ROMAN_KEY = "lyssna.ttml-sync-roman";
const GLIDE_MS = 550;
const WINDOW_FROM = 45;
const LINE_GUESS_PX = 72;
const OFFSET_KEY = "lyssna.ttml-offset";
const CLASSIC_KEY = "lyssna.ttml-classic-tabs";
const PREDICT_AFTER_PAUSE_KEY = "lyssna.ttml-predict-after-pause";
// Renamed from "suggest-duet" so everyone starts with it off.
const SUGGEST_DUET_KEY = "lyssna.ttml-suggested-duet";
const PRIMARY_SHARE_KEY = "lyssna.ttml-duet-primary-share";
const NO_COLORS: ReturnType<typeof useStoredVoiceColors>["stored"] = new Map();
const ESTIMATED_NOTE =
  "Word times are estimates. Check them by ear before you submit.";
const AUTO_SPLIT_KEY = "lyssna.ttml-auto-split-new-drafts";
const FIX_SPLITS_KEY = "lyssna.ttml-show-fix-ing-splits";
const REPLAY_ON_DOUBLE_CLICK_KEY = "lyssna.ttml-replay-on-double-click";
const WORD_ROMAN_KEY = "lyssna.ttml-word-roman";
const DIVIDE_KEY = "lyssna.ttml-beat-divide";
const VOICE_CLASS = ["", " sung-second", " sung-third"];
const WORD_VOICE_CLASS = [" sung-first", " sung-second", " sung-third"];
const voiceClass = (classes: string[], index: number) =>
  index === TOGETHER ? " sung-together" : (classes[index] ?? "");
type Tab = "write" | "sync" | "preview";
const HISTORY_LIMIT = 200;

/** What Clear, Reset, an import and such replace along with the lines. */
interface DraftState {
  text: string;
  metadata?: MetaEntry[];
  appleOriginal?: AppleOriginal;
  assist?: DraftAssist;
  review?: ReviewEdit;
}
interface HistoryStep {
  lines: CreatorLine[];
  assist?: DraftAssist;
  /** The word a timing key timed, which undo goes back to. */
  timedAt?: Cursor;
  draft?: DraftState;
}

const serialized = new WeakMap<CreatorLine, string>();
const serializedLine = (line: CreatorLine) => {
  let text = serialized.get(line);
  if (text === undefined) {
    text = JSON.stringify(line);
    serialized.set(line, text);
  }
  return text;
};
const sameLines = (a: CreatorLine[], b: CreatorLine[]) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (line, index) =>
        line === b[index] || serializedLine(line) === serializedLine(b[index]),
    ));

type LineDrag = {
  kind: "line";
  line: number;
  selected: ReadonlySet<number>;
  /** Headings that go along. */
  sections: ReadonlySet<number>;
};
type Drag =
  | LineDrag
  | { kind: "heading"; line: number }
  | { kind: "word" | "space"; at: Cursor; group?: Cursor[] };

const firstHalf = (event: ReactDragEvent, vertical: boolean) => {
  const box = event.currentTarget.getBoundingClientRect();
  return vertical
    ? event.clientY < box.top + box.height / 2
    : event.clientX < box.left + box.width / 2 !==
        event.currentTarget.matches(":dir(rtl)");
};

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private storage is a convenience; settings still apply this session.
  }
}

const AUTHOR_KEY = "lyssna.ttml-author";
const loadAuthor = (): MetaEntry[] => {
  try {
    const author = JSON.parse(readStorage(AUTHOR_KEY) ?? "[]");
    return Array.isArray(author) ? author : [];
  } catch {
    return [];
  }
};
const contentOf = (
  lines: CreatorLine[],
  text: string,
  metadata: MetaEntry[] | undefined,
) => JSON.stringify({ lines, text, metadata });

interface LyssnaSubmission {
  id: string;
  song_title: string;
  kind: "new" | "edit";
  status: string;
  head_revision_id?: string;
}

const lineWords = (line: CreatorLine) =>
  line.units
    .map((unit, index) => (index && !unit.joined ? " " : "") + unit.text)
    .join("");

function selectedLineIndexes(
  lines: CreatorLine[],
  picked: ReadonlySet<number>,
  active: number,
) {
  const indexes = [...picked]
    .filter((index) => lines[index])
    .sort((a, b) => a - b);
  return indexes.length ? indexes : lines[active] ? [active] : [];
}
const isTextInput = (target: unknown): target is HTMLInputElement =>
  target instanceof HTMLInputElement &&
  /^(text|search|number|password|email|url|tel)$/.test(target.type);

const holdsTyping = (row: Element) =>
  [...row.querySelectorAll("input")].some(
    (box) =>
      box === document.activeElement ||
      (isTextInput(box) && box.value !== box.defaultValue),
  );

const meta = (track: Track): SongMeta => ({
  name: track.name,
  artists: track.artists.map((artist) => artist.name),
  album: track.album?.name,
  spotifyId: track.uri.startsWith("ytm:track:") ? undefined : track.id,
  durationMs: track.duration_ms,
  songwriters: track.songwriters,
});

// React 19 rewrites an input's name and type on every update, so the adder
// on each line re-renders only when its line does.
const LineAdder = memo(function LineAdder({
  line,
  onFocus,
  onKeyDown,
}: {
  line: number;
  onFocus: (line: number) => void;
  onKeyDown: (
    event: ReactKeyboardEvent<HTMLInputElement>,
    line: number,
  ) => void;
}) {
  return (
    <input
      className="ttml-chip-add"
      aria-label={`Add words to line ${line + 1}`}
      placeholder="Type word here"
      spellCheck={false}
      draggable={false}
      onDragStart={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onFocus={() => onFocus(line)}
      onKeyDown={(event) => onKeyDown(event, line)}
    />
  );
});

const EMPTY_COVERED: [number, number][] = [];

const TimePill = memo(function TimePill({
  ms,
  end,
  reduceMotion = false,
}: {
  ms?: number;
  end?: boolean;
  reduceMotion?: boolean;
}) {
  const pill = useRef<HTMLSpanElement>(null);
  const shown = useRef(ms);
  useEffect(() => {
    if (shown.current === ms) return;
    shown.current = ms;
    if (ms === undefined || reduceMotion) return;
    pill.current?.animate([{ background: "#1ed76073", color: "#fff" }, {}], {
      duration: 500,
      easing: "ease-out",
    });
  }, [ms, reduceMotion]);
  return (
    <span
      ref={pill}
      className={`ttml-pill${end ? " end" : ""}${ms === undefined ? " empty" : ""}`}
    >
      {ms === undefined ? "--:--.---" : formatTime(ms)}
    </span>
  );
});

function sameHyphenStructure(a: CreatorLine[], b: CreatorLine[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const ua = a[i].units;
    const ub = b[i].units;
    if (ua === ub) continue;
    if (ua.length !== ub.length) return false;
    for (let j = 0; j < ua.length; j++) {
      if (ua[j] === ub[j]) continue;
      if (ua[j].text !== ub[j].text || ua[j].joined !== ub[j].joined)
        return false;
    }
  }
  return true;
}

function sameVoiceStructure(a: CreatorLine[], b: CreatorLine[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (
      a[i].part !== b[i].part ||
      a[i].singer !== b[i].singer ||
      a[i].sungBy !== b[i].sungBy ||
      a[i].voiceColors !== b[i].voiceColors
    )
      return false;
    const ua = a[i].units;
    const ub = b[i].units;
    if (ua === ub) continue;
    if (ua.length !== ub.length) return false;
    for (let j = 0; j < ua.length; j++) {
      if (ua[j] === ub[j]) continue;
      if (ua[j].sungBy !== ub[j].sungBy) return false;
    }
  }
  return true;
}

const sameStrings = (a: string[], b: string[]) =>
  a === b || (a.length === b.length && a.every((v, i) => v === b[i]));

interface CreatorRowActions {
  linesNow: { current: CreatorLine[] };
  clickedLine: { current: boolean };
  pickedFrom: { current: number };
  holdLine: { current: number | null };
  isPlaying: boolean;
  drag: Drag | null;
  pickProps: (index: number) => {
    onMouseDown: (event: ReactMouseEvent) => void;
    onClickCapture: (event: ReactMouseEvent) => void;
  };
  dragLines: (event: ReactDragEvent, line: number) => void;
  dragHeading: (event: ReactDragEvent, line: number) => void;
  selectSection: (index: number) => void;
  editSection: (index: number) => void;
  over: (event: ReactDragEvent, key: string) => void;
  canJoinSection: (moving: LineDrag, index: number) => boolean;
  landHeading: (event: ReactDragEvent, from: number, before: number) => void;
  landLines: (
    event: ReactDragEvent,
    moving: LineDrag,
    before: number,
    joinSection?: boolean,
  ) => void;
  setSectionMenu: (menu: { x: number; y: number; line: number } | null) => void;
  openLineMenu: (event: ReactMouseEvent, line: number) => void;
  setCursor: (next: Cursor | ((prev: Cursor) => Cursor)) => void;
  setPicked: (
    next:
      | ReadonlySet<number>
      | ((prev: ReadonlySet<number>) => ReadonlySet<number>),
  ) => void;
  setGroup: (next: Cursor[] | ((prev: Cursor[]) => Cursor[])) => void;
  setSpaces: (next: Cursor[] | ((prev: Cursor[]) => Cursor[])) => void;
  land: (event: ReactDragEvent, next: CreatorLine[]) => void;
  moveDragged: (moving: { at: Cursor; group?: Cursor[] }, to: Cursor) => CreatorLine[];
  pickSpace: (event: ReactMouseEvent, at: Cursor) => void;
  pickedWords: () => Cursor[];
  startDrag: (event: ReactDragEvent, next: Drag) => void;
  focusInlineWord: (event: ReactFocusEvent<HTMLInputElement>) => void;
  setInline: (next: (Cursor & { caretAtEnd?: boolean }) | null) => void;
  commitWord: (at: Cursor, value: string) => void;
  dragWords: (event: ReactDragEvent, at: Cursor) => void;
  clickPick: (event: ReactMouseEvent, at: Cursor) => boolean;
  mergePicked: (event: ReactMouseEvent, at: Cursor) => boolean;
  openMenu: (event: ReactMouseEvent, at: Cursor) => void;
  setLines: (
    next: CreatorLine[] | ((previous: CreatorLine[]) => CreatorLine[]),
    colors?: ReadonlyMap<string, string>,
    timedAt?: Cursor,
  ) => void;
  seek: (ms: number) => void;
  flagLine: (index: number, key: "background" | "opposite") => void;
  addBlankLine: (index: number) => void;
}

const CreatorLineRow = memo(function CreatorLineRow({
  line,
  lineIndex,
  spanStart,
  spanEnd,
  lineVoiceIdx,
  rowUnitVoices,
  voiceColour,
  lineReadings,
  hasSplitReading,
  isCurrent,
  cursorUnit,
  cursorPart,
  isPlayingLine,
  isSingingLine,
  liveWordUnit,
  liveWordStart,
  liveUnitsKey,
  livePiecesKey,
  isPicked,
  hasSpaces,
  groupKey,
  spacesKey,
  inlineUnit,
  isLineDragging,
  dragWordUnit,
  dragHasGroup,
  dropForLine,
  showSync,
  lineSync,
  writing,
  syncRoman,
  wordRoman,
  reduceMotion,
  replayOnDoubleClick,
  windowed,
  watchLine,
  focusAdder,
  adderKeyDown,
  actionsRef,
}: {
  line: CreatorLine;
  lineIndex: number;
  spanStart?: number;
  spanEnd?: number;
  lineVoiceIdx: number;
  rowUnitVoices?: number[];
  voiceColour?: ReturnType<typeof resolveSongVoices>[number];
  lineReadings?: string[];
  hasSplitReading: boolean;
  isCurrent: boolean;
  cursorUnit: number;
  cursorPart: number;
  isPlayingLine: boolean;
  isSingingLine: boolean;
  liveWordUnit: number;
  liveWordStart: number;
  liveUnitsKey: string;
  livePiecesKey: string;
  isPicked: boolean;
  hasSpaces: boolean;
  groupKey: string;
  spacesKey: string;
  inlineUnit: number;
  isLineDragging: boolean;
  dragWordUnit: number;
  dragHasGroup: boolean;
  dropForLine: string;
  showSync: boolean;
  lineSync: boolean;
  writing: boolean;
  syncRoman: boolean;
  wordRoman: boolean;
  reduceMotion: boolean;
  replayOnDoubleClick: boolean;
  windowed: boolean;
  watchLine: (element: HTMLElement | null) => void;
  focusAdder: (line: number) => void;
  adderKeyDown: (
    event: ReactKeyboardEvent<HTMLInputElement>,
    line: number,
  ) => void;
  actionsRef: { current: CreatorRowActions };
}) {
  const act = () => actionsRef.current;
  const dropClass = (key: string) =>
    dropForLine && dropForLine.startsWith(`${key}:`)
      ? ` drop-${dropForLine.slice(key.length + 1)}`
      : "";
  const inGroupUnit = (unitIndex: number) =>
    groupKey.length > 0 && groupKey.includes(`,${unitIndex},`);
  const isSpaceUnit = (unitIndex: number) =>
    spacesKey.length > 0 && spacesKey.includes(`,${unitIndex},`);
  const voiceStyle = (rgb?: string) =>
    rgb ? ({ "--voice-rgb": rgb } as CSSProperties) : undefined;
  const wordRgbFor = (unitIndex: number) => {
    const { lineRgb, voiceRgbs } = voiceColour ?? {};
    if (!voiceRgbs) return lineRgb;
    const own = rowUnitVoices?.[unitIndex] ?? -1;
    return own === TOGETHER
      ? voiceRgbs.at(-1)
      : own >= 0
        ? voiceRgbs[own]
        : lineRgb;
  };
  const livePieceMap = livePiecesKey
    ? new Map(
        livePiecesKey
          .split(",")
          .filter(Boolean)
          .map((pair) => {
            const [u, p] = pair.split(":");
            return [Number(u), Number(p)] as const;
          }),
      )
    : null;
  const adder = (
    <>
      <LineAdder
        line={lineIndex}
        onFocus={focusAdder}
        onKeyDown={adderKeyDown}
      />
      <button
        type="button"
        className="ttml-line-select"
        aria-label={`Select line ${lineIndex + 1}`}
        aria-pressed={isPicked}
        title={`Select line. Shift-click to select a range. ${MODIFIER}-click to add or remove it. Drag to move it.`}
        draggable
        onDragStart={(event) => act().dragLines(event, lineIndex)}
        onClick={() => {
          const a = act();
          a.pickedFrom.current = lineIndex;
          a.setPicked(new Set([lineIndex]));
          if (!isCurrent) {
            a.clickedLine.current = true;
            a.setCursor(
              clampCursor(a.linesNow.current, { line: lineIndex, unit: 0 }),
            );
          }
        }}
      />
    </>
  );
  return (
    <Fragment>
      {line.part && (
        <p
          className={`ttml-part${dropClass(`section:${lineIndex}`)}`}
          role="button"
          tabIndex={0}
          title={`Click to edit. ${MODIFIER}-click to select its lines. Drag to move the heading, or Shift+drag to move the whole section.`}
          draggable
          onDragStart={(event) => act().dragHeading(event, lineIndex)}
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey)
              act().selectSection(lineIndex);
            else act().editSection(lineIndex);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            act().editSection(lineIndex);
          }}
          onDragOver={(event) => {
            const a = act();
            if (a.drag?.kind === "heading")
              a.over(event, `section:${lineIndex}:before`);
            if (a.drag?.kind !== "line") return;
            const join =
              a.canJoinSection(a.drag, lineIndex) && !firstHalf(event, true);
            a.over(event, `section:${lineIndex}:${join ? "after" : "before"}`);
          }}
          onDrop={(event) => {
            const a = act();
            if (a.drag?.kind === "heading")
              a.landHeading(event, a.drag.line, lineIndex);
            if (a.drag?.kind !== "line") return;
            a.landLines(
              event,
              a.drag,
              lineIndex,
              a.canJoinSection(a.drag, lineIndex) && !firstHalf(event, true),
            );
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            act().setSectionMenu({
              x: event.clientX,
              y: event.clientY,
              line: lineIndex,
            });
          }}
        >
          {line.part}
          {line.singer && " - "}
          {line.singer &&
            (voiceColour?.headingVoices?.length
              ? voiceColour.headingVoices.map((voice, index) => (
                  <Fragment key={index}>
                    {voice.before}
                    <span className="ttml-voice" style={voiceStyle(voice.rgb)}>
                      {voice.name}
                    </span>
                  </Fragment>
                ))
              : line.singer)}
        </p>
      )}
      <div
        ref={windowed ? watchLine : undefined}
        data-line={lineIndex}
        data-line-sync={
          (showSync && lineSync && !hasWordTiming(line)) || undefined
        }
        dir={creatorDirection(line)}
        onMouseDown={(event) => act().pickProps(lineIndex).onMouseDown(event)}
        onClickCapture={(event) =>
          act().pickProps(lineIndex).onClickCapture(event)
        }
        onContextMenu={(event) => act().openLineMenu(event, lineIndex)}
        className={`ttml-card ttml-line${voiceClass(VOICE_CLASS, lineVoiceIdx)}${line.background ? " background" : ""}${line.opposite ? " opposite" : ""}${isCurrent ? " current" : ""}${line.units.length ? "" : " empty"}${isPlayingLine || isSingingLine ? " playing" : ""}${isPicked ? " picked" : ""}${isLineDragging ? " dragging" : ""}${dropClass(`line:${lineIndex}`)}`}
        onClick={(event) => {
          const a = act();
          const target = event.target as Element;
          if (!isCurrent && !target.closest("button, input")) {
            a.clickedLine.current = true;
            a.setCursor(
              clampCursor(a.linesNow.current, { line: lineIndex, unit: 0 }),
            );
          }
          if (
            target.closest(".ttml-card-number") &&
            !event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey
          ) {
            a.pickedFrom.current = lineIndex;
            a.setPicked(new Set([lineIndex]));
          }
        }}
        onPointerDown={(event) => {
          event.currentTarget.draggable = !(event.target as Element).closest(
            "button, input",
          );
        }}
        onDragStart={(event) =>
          event.target === event.currentTarget &&
          act().dragLines(event, lineIndex)
        }
        onDragOver={(event) => {
          const a = act();
          if (a.drag?.kind === "line") {
            const before = firstHalf(event, true);
            const aboveHeading =
              before && line.part && !a.canJoinSection(a.drag, lineIndex);
            a.over(
              event,
              `${aboveHeading ? "section" : "line"}:${lineIndex}:${before ? "before" : "after"}`,
            );
          } else if (a.drag?.kind === "heading") {
            const before = firstHalf(event, true);
            a.over(
              event,
              `${before && line.part ? "section" : "line"}:${lineIndex}:${before ? "before" : "after"}`,
            );
          } else if (a.drag?.kind === "word")
            a.over(event, `line:${lineIndex}:end`);
        }}
        onDrop={(event) => {
          const a = act();
          if (a.drag?.kind === "line") {
            const before = firstHalf(event, true);
            a.landLines(
              event,
              a.drag,
              before ? lineIndex : lineIndex + 1,
              before && a.canJoinSection(a.drag, lineIndex),
            );
          } else if (a.drag?.kind === "heading") {
            a.landHeading(
              event,
              a.drag.line,
              firstHalf(event, true) ? lineIndex : lineIndex + 1,
            );
          } else if (a.drag?.kind === "word")
            a.land(
              event,
              a.moveDragged(a.drag, {
                line: lineIndex,
                unit: line.units.length,
              }),
            );
        }}
      >
        <span
          className="ttml-card-number"
          title={`${isPlayingLine ? "Playback line. " : ""}Drag to move lines. Select a line and press Delete to remove it.`}
          draggable
          onDragStart={(event) => act().dragLines(event, lineIndex)}
        >
          {isPlayingLine && (
            <Play size={10} fill="currentColor" aria-label="Playback line" />
          )}
          {lineIndex + 1}
        </span>
        {writing ? (
          <div className="ttml-card-body">
            <div className="ttml-chips">
              {line.units.map((unit, unitIndex) => {
                const at = { line: lineIndex, unit: unitIndex };
                const editing = inlineUnit === unitIndex;
                const chosen =
                  (isCurrent && cursorUnit === unitIndex && !hasSpaces) ||
                  inGroupUnit(unitIndex);
                const draggingWord =
                  dragWordUnit === unitIndex ||
                  (dragHasGroup && inGroupUnit(unitIndex));
                return (
                  <Fragment key={unitIndex}>
                    {unitIndex > 0 && !unit.joined && (
                      <button
                        className={`ttml-space${isSpaceUnit(unitIndex) ? " chosen" : ""}${dropClass(`gap:${lineIndex}:${unitIndex}`)}`}
                        draggable
                        onClick={(event) => act().pickSpace(event, at)}
                        onDragStart={(event) => {
                          const a = act();
                          const words = a.pickedWords();
                          if (isSpaceUnit(unitIndex) && words.length)
                            a.startDrag(event, {
                              kind: "word",
                              at: words[0],
                              ...(words.length > 1 && { group: words }),
                            });
                          else a.startDrag(event, { kind: "space", at });
                        }}
                        onDragOver={(event) =>
                          act().drag?.kind === "word" &&
                          act().over(
                            event,
                            `gap:${lineIndex}:${unitIndex}:word`,
                          )
                        }
                        onDrop={(event) => {
                          const a = act();
                          if (a.drag?.kind === "word")
                            a.land(event, a.moveDragged(a.drag, at));
                        }}
                      >
                        Space
                      </button>
                    )}
                    <span
                      className={
                        wordRoman ? "ttml-chip-stack" : "ttml-chip-plain"
                      }
                    >
                      {editing ? (
                        <input
                          className="ttml-chip-edit"
                          aria-label={`Edit ${unit.text}`}
                          autoFocus
                          defaultValue={unit.text}
                          spellCheck={false}
                          onFocus={(event) => act().focusInlineWord(event)}
                          onBlur={(event) => {
                            const value = event.currentTarget.value;
                            act().setInline(null);
                            if (value !== unit.text) act().commitWord(at, value);
                          }}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Escape") {
                              event.preventDefault();
                              event.currentTarget.value = unit.text;
                              event.currentTarget.blur();
                            } else if (event.key === "Enter") {
                              event.preventDefault();
                              event.currentTarget.blur();
                            }
                          }}
                        />
                      ) : (
                        <button
                          className={`ttml-chip${unit.joined ? " joined" : ""}${chosen ? " chosen" : ""}${draggingWord ? " dragging" : ""}${dropClass(`unit:${lineIndex}:${unitIndex}`)}`}
                          title={
                            unit.joined
                              ? "Syllable. Double-click to edit; right-click to make it its own word."
                              : "Double-click to edit; drag to move"
                          }
                          draggable
                          onDragStart={(event) => act().dragWords(event, at)}
                          onDragOver={(event) => {
                            const a = act();
                            if (a.drag?.kind === "word")
                              a.over(
                                event,
                                `unit:${lineIndex}:${unitIndex}:${firstHalf(event, false) ? "before" : "after"}`,
                              );
                            else if (
                              a.drag?.kind === "space" &&
                              unit.joined &&
                              a.drag.at.line === lineIndex
                            )
                              a.over(
                                event,
                                `unit:${lineIndex}:${unitIndex}:space`,
                              );
                          }}
                          onDrop={(event) => {
                            const a = act();
                            if (a.drag?.kind === "word") {
                              const word = wordBounds(line.units, unitIndex);
                              a.land(
                                event,
                                a.moveDragged(a.drag, {
                                  line: lineIndex,
                                  unit: firstHalf(event, false)
                                    ? word.start
                                    : word.end,
                                }),
                              );
                            } else if (
                              a.drag?.kind === "space" &&
                              unit.joined
                            )
                              a.land(
                                event,
                                moveSpace(a.linesNow.current, a.drag.at, at),
                              );
                          }}
                          onClick={(event) => {
                            const a = act();
                            if (a.clickPick(event, at)) return;
                            a.setGroup((old) => (old.length ? [] : old));
                            a.setSpaces((old) => (old.length ? [] : old));
                            a.setPicked((old) => (old.size ? new Set() : old));
                            a.setCursor(at);
                          }}
                          onDoubleClick={(event) => {
                            const a = act();
                            if (a.mergePicked(event, at)) return;
                            a.setCursor(at);
                            a.setInline({ ...at, caretAtEnd: true });
                          }}
                          onContextMenu={(event) => act().openMenu(event, at)}
                        >
                          {unit.text}
                        </button>
                      )}
                      {wordRoman && (
                        <input
                          className="ttml-roman"
                          key={unit.roman ?? ""}
                          aria-label={`Romanization of ${unit.text}`}
                          defaultValue={unit.roman ?? ""}
                          placeholder="–"
                          spellCheck={false}
                          onBlur={(event) =>
                            event.target.value !== (unit.roman ?? "") &&
                            act().setLines(
                              setUnitRoman(
                                act().linesNow.current,
                                at,
                                event.target.value,
                              ),
                            )
                          }
                          onKeyDown={(event) =>
                            event.key === "Enter" && event.currentTarget.blur()
                          }
                        />
                      )}
                    </span>
                  </Fragment>
                );
              })}
              {line.spaceAfter && (
                <button
                  className={`ttml-space${isSpaceUnit(line.units.length) ? " chosen" : ""}`}
                  onClick={(event) =>
                    act().pickSpace(event, {
                      line: lineIndex,
                      unit: line.units.length,
                    })
                  }
                >
                  Space
                </button>
              )}
              {adder}
            </div>
            {(["translation", "romanization"] as const).map((key) => (
              <label key={key} className="ttml-card-extra">
                {key === "translation" ? "Translation:" : "Romanization:"}
                <input
                  key={line[key] ?? ""}
                  defaultValue={line[key] ?? ""}
                  aria-label={`${key === "translation" ? "Translation" : "Romanization"} of line ${lineIndex + 1}`}
                  placeholder="None"
                  spellCheck={false}
                  onBlur={(event) =>
                    event.target.value.trim() !== (line[key] ?? "") &&
                    act().setLines(
                      setLineText(
                        act().linesNow.current,
                        lineIndex,
                        key,
                        event.target.value.trim(),
                      ),
                    )
                  }
                  onKeyDown={(event) =>
                    event.key === "Enter" && event.currentTarget.blur()
                  }
                />
              </label>
            ))}
          </div>
        ) : (
          <div className="ttml-cells">
            {line.units.map((unit, unitIndex) => {
              const at = { line: lineIndex, unit: unitIndex };
              const selected = isCurrent && cursorUnit === unitIndex;
              const parts = romanParts(unit);
              const livePiece = livePieceMap?.get(unitIndex) ?? -1;
              const pieces = (
                <span className={`ttml-pieces${syncRoman ? " large" : ""}`}>
                  {parts.map((part, index) => (
                    <span
                      key={index}
                      className={`ttml-piece${selected && cursorPart === index ? " current" : ""}${livePiece === index ? " live" : ""}`}
                    >
                      {part}
                    </span>
                  ))}
                </span>
              );
              const live =
                liveWordUnit === unitIndex ||
                (liveUnitsKey.includes(`,${unitIndex},`) &&
                  (liveWordUnit < 0 || (unit.end ?? 0) > liveWordStart));
              const reading = lineReadings?.[unitIndex];
              const editsReading = syncRoman && !!(unit.roman || reading);
              const shownText = editsReading
                ? unit.roman || reading!
                : unit.text;
              if (inlineUnit === unitIndex)
                return (
                  <div
                    key={unitIndex}
                    className={`ttml-unit selected editing${unit.joined ? " joined" : ""}${timed(unit) ? " timed" : ""}`}
                  >
                    <TimePill ms={unit.start} reduceMotion={reduceMotion} />
                    <span className="ttml-inline-fit">
                      <span className="ttml-inline-sizer" aria-hidden="true">
                        {shownText}
                      </span>
                      <input
                        className="ttml-inline-word"
                        aria-label={
                          editsReading
                            ? `Edit the reading of ${unit.text}`
                            : `Edit ${unit.text}`
                        }
                        defaultValue={shownText}
                        spellCheck={false}
                        autoFocus
                        onFocus={(event) => act().focusInlineWord(event)}
                        onBlur={(event) => {
                          const raw = event.currentTarget.value;
                          const value = editsReading ? raw.trim() : raw;
                          act().setInline(null);
                          if (value === shownText) return;
                          if (editsReading)
                            act().setLines(
                              setUnitRoman(act().linesNow.current, at, value),
                            );
                          else act().commitWord(at, value);
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === "Escape") {
                            event.preventDefault();
                            event.currentTarget.value = shownText;
                            event.currentTarget.blur();
                          } else if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                      />
                    </span>
                    <TimePill ms={unit.end} end reduceMotion={reduceMotion} />
                  </div>
                );
              const rgb = wordRgbFor(unitIndex);
              const draggingWord =
                dragWordUnit === unitIndex ||
                (dragHasGroup && inGroupUnit(unitIndex));
              return (
                <button
                  key={unitIndex}
                  className={`ttml-unit${unit.joined ? " joined" : ""}${timed(unit) ? " timed" : unit.start !== undefined ? " started" : ""}${selected ? " selected" : ""}${live ? " live" : ""}${inGroupUnit(unitIndex) ? " chosen" : ""}${draggingWord ? " dragging" : ""}${dropClass(`unit:${lineIndex}:${unitIndex}`)}`}
                  aria-label={unit.text}
                  title={`Double-click to edit${replayOnDoubleClick ? ", or to replay while playing" : ""}, right-click for word options, ${IS_MAC ? "Cmd+E" : "F2"} to edit, drag to move`}
                  draggable
                  onDragStart={(event) => act().dragWords(event, at)}
                  onDragOver={(event) =>
                    act().drag?.kind === "word" &&
                    act().over(
                      event,
                      `unit:${lineIndex}:${unitIndex}:${firstHalf(event, false) ? "before" : "after"}`,
                    )
                  }
                  onDrop={(event) => {
                    const a = act();
                    if (a.drag?.kind !== "word") return;
                    a.land(
                      event,
                      a.moveDragged(a.drag, {
                        line: lineIndex,
                        unit: firstHalf(event, false)
                          ? unitIndex
                          : unitIndex + 1,
                      }),
                    );
                  }}
                  onClick={(event) => {
                    const a = act();
                    if (!isCurrent) a.clickedLine.current = true;
                    if (a.clickPick(event, at)) return;
                    a.setGroup((old) => (old.length ? [] : old));
                    a.setSpaces((old) => (old.length ? [] : old));
                    a.setPicked((old) => (old.size ? new Set() : old));
                    a.setCursor(at);
                  }}
                  onDoubleClick={(event) => {
                    const a = act();
                    if (a.mergePicked(event, at)) return;
                    if (!a.isPlaying || !replayOnDoubleClick) {
                      a.setCursor(at);
                      a.setInline({ ...at, caretAtEnd: true });
                      return;
                    }
                    const start =
                      unit.start ?? (lineSync ? spanStart : undefined);
                    if (start === undefined) return;
                    a.holdLine.current = lineIndex;
                    a.seek(start - 1000);
                  }}
                  onContextMenu={(event) => act().openMenu(event, at)}
                >
                  <TimePill ms={unit.start} reduceMotion={reduceMotion} />
                  <span
                    className={`ttml-word${voiceClass(WORD_VOICE_CLASS, rowUnitVoices?.[unitIndex] ?? -1)}${rgb ? " voiced" : ""}`}
                    style={voiceStyle(rgb)}
                    title={syncRoman && reading ? unit.text : undefined}
                  >
                    {syncRoman && parts.length > 1
                      ? pieces
                      : (syncRoman && reading) || unit.text}
                  </span>
                  {!syncRoman &&
                    (parts.length > 1 ||
                      hasSplitReading ||
                      lineReadings?.some(Boolean)) &&
                    (parts.length > 1 ? (
                      pieces
                    ) : reading ? (
                      <span className="ttml-pieces">
                        <span className="ttml-piece plain" dir="auto">
                          {reading}
                        </span>
                      </span>
                    ) : (
                      <span
                        className="ttml-pieces"
                        aria-hidden="true"
                        style={{ visibility: "hidden" }}
                      >
                        <span className="ttml-piece">-</span>
                      </span>
                    ))}
                  <TimePill ms={unit.end} end reduceMotion={reduceMotion} />
                </button>
              );
            })}
            {adder}
          </div>
        )}
        {!writing && (
          <div className="ttml-line-side">
            <TimePill ms={spanStart} reduceMotion={reduceMotion} />
            <TimePill
              ms={
                lineTimingOnly(line) ||
                line.units.some((unit) => unit.end !== undefined)
                  ? spanEnd
                  : undefined
              }
              end
              reduceMotion={reduceMotion}
            />
          </div>
        )}
        <div className="ttml-line-tools">
          <button
            className={line.background ? "active" : ""}
            aria-pressed={line.background}
            title="Background vocal"
            onClick={() => act().flagLine(lineIndex, "background")}
          >
            Background
          </button>
          <button
            className={line.opposite ? "active" : ""}
            aria-pressed={line.opposite}
            title="Second singer"
            onClick={() => act().flagLine(lineIndex, "opposite")}
          >
            Duet
          </button>
          <button
            title="Delete line"
            aria-label="Delete line"
            onClick={() => {
              const a = act();
              const next = removeLine(a.linesNow.current, lineIndex);
              a.setLines(next);
              a.setCursor((at) => clampCursor(next, at));
            }}
          >
            <Trash2 size={14} />
          </button>
          <button
            title="Add line below"
            aria-label="Add line below"
            onClick={() => act().addBlankLine(lineIndex)}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>
    </Fragment>
  );
});

interface ReviewEdit extends DraftReview {
  /** What the editor makes of the submission untouched. */
  baseline?: string;
}
const openedLines = ({ sent, colors }: DraftReview) =>
  colors ? applyVoicePalette(joinHyphenated(sent), new Map(colors)) : sent;
// A decided submission is no longer open, so the song's own Check and Submit return.
reviewEditor.onDecided(forgetReview);

/** Section names offered when naming a section; any other can be typed. */
const SECTION_NAMES = [
  "Intro",
  "Verse",
  "Pre-Chorus",
  "Chorus",
  "Post-Chorus",
  "Hook",
  "Bridge",
  "Breakdown",
  "Interlude",
  "Instrumental",
  "Pre-Drop",
  "Drop",
  "Post-Drop",
  "Non-Lyrical Vocals",
  "Outro",
];

// The Genius card stays open beside the draft, so it leaves the keys alone.
const KEY_BLOCKERS =
  ".ttml-menu, .ttml-dialog:not(.ttml-review), .auto-fetch-prompt";
/** "Differs from Genius" items waved off, where Genius has it wrong. */
const IGNORED_GENIUS = "lyssna.ttml.genius-ignored";
const ignoreKey = (each: { text: string; genius: string }) =>
  `${each.text}\u0000${each.genius}`;

function upperBound(sorted: Float64Array, value: number) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

const CreatorTime = memo(function CreatorTime({
  position,
  read,
  playing,
}: {
  position: number;
  read: () => number;
  playing: boolean;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = 0;
    let shown = "";
    const tick = (now: number) => {
      frame = 0;
      if (document.hidden || windowActivity().minimized) return;
      if (now - last >= 50) {
        last = now;
        const next = formatTime(readRef.current());
        const node = spanRef.current;
        if (next !== shown && node) {
          shown = next;
          if (node.firstChild?.nodeType === Node.TEXT_NODE)
            node.firstChild.nodeValue = next;
          else node.textContent = next;
        }
      }
      frame = window.requestAnimationFrame(tick);
    };
    const sync = () => {
      if (document.hidden || windowActivity().minimized) {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
      } else if (!frame) {
        frame = window.requestAnimationFrame(tick);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    const stopActivity = onWindowActivity(sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stopActivity();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [playing]);
  return (
    <span className="ttml-time" ref={spanRef}>
      {formatTime(playing ? read() : position)}
    </span>
  );
});

export function TtmlCreator({
  state,
  onPlayer,
  onToggle,
  onSpeed,
  onApply,
  onParse,
  notify,
  renderPreview,
  playbar,
  onClose,
  reviewer = false,
  moderator = false,
  publishes = false,
  signedOut = false,
  marksInstrumental = false,
  unmarksInstrumental = false,
  onReview,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  onToggle: () => void;
  onSpeed: (rate: number) => Promise<void>;
  onApply: (filename: string, ttml: string) => Promise<boolean>;
  onParse: (
    filename: string,
    contents: string,
    durationMs: number,
  ) => Promise<Lyrics>;
  notify: (message: string, error?: boolean, lively?: boolean) => void;
  renderPreview?: (lyrics: Lyrics, live?: Partial<AppState>) => ReactNode;
  /** Slots in the app's player bar for the waveform, speed and spectrogram
   *  button. */
  playbar?: Record<"wave" | "speed" | "extras" | "play", HTMLElement | null>;
  onClose?: () => void;
  /** The signed-in Lyssna account may review submissions. */
  reviewer?: boolean;
  /** It may also set artists' capitalisation for the formatting check. */
  moderator?: boolean;
  /** Its uploads go live without a reviewer. */
  publishes?: boolean;
  /** Not signed in to Lyssna, which Genius needs. */
  signedOut?: boolean;
  /** Signed in to Lyssna, so the song can be sent as instrumental. */
  marksInstrumental?: boolean;
  /** Trusted and up may also take an instrumental mark back. */
  unmarksInstrumental?: boolean;
  /** Shows the review queue in the right sidebar. */
  onReview?: () => void;
}) {
  const [guideReady, setGuideReady] = useState(!!syllableGuide().version);
  useEffect(() => {
    // Give the first download a chance before automatically seeding a draft.
    // A slow or unavailable guide must never hold the editor open indefinitely.
    const ready = () => setGuideReady(true);
    const timer = window.setTimeout(ready, 4000);
    void refreshGuide().finally(ready);
    if (syllableGuide().version) ready();
    return () => clearTimeout(timer);
  }, []);
  const playing = state.playback.item;
  const [track, setTrack] = useState<Track | undefined>(playing);
  useEffect(() => {
    if (!track && playing) setTrack(playing);
    // On the website the loaded file is the song, so a new file moves the
    // draft onto it.
    else if (__LYSSNA_WEB__ && playing && playing.uri !== track?.uri)
      setTrack(playing);
  }, [track, playing]);

  const [lines, setLinesState] = useState<CreatorLine[]>([]);
  // History is kept beside the state, not inside updaters, which React may
  // run twice.
  const linesNow = useRef(lines);
  const setLinesRaw = useCallback((value: CreatorLine[]) => {
    linesNow.current = value;
    setLinesState(value);
  }, []);
  // Timing whole lines instead of words. Set by what a draft holds when it
  // opens, so clearing the last time doesn't switch it back.
  const [lineSync, setLineSync] = useState(false);
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState<Cursor>({ line: 0, unit: 0 });
  const cursorNow = useRef(cursor);
  cursorNow.current = cursor;
  // Where timing last left the cursor. A word picked anywhere else is the
  // one a timing key times, even if an earlier line is still being sung.
  const timedTo = useRef<Cursor | null>(null);
  const history = useRef<{ past: HistoryStep[]; future: HistoryStep[] }>({
    past: [],
    future: [],
  });
  const [offset, setOffset] = useState(
    () => Number(readStorage(OFFSET_KEY)) || 0,
  );
  const [offsetText, setOffsetText] = useState(() => String(offset));
  const [touring, setTouring] = useState(false);
  const [unpinned, pinButtons] = usePinnedButtons();
  const [showsAll, setShowsAll] = useState(false);
  const off = useCallback(
    (id: CreatorButton) => unpinned.has(id) && !showsAll && !touring,
    [unpinned, showsAll, touring],
  );
  // The Lyrics page shifts by the listener's timing offset to match what
  // they hear; the creator follows suit so taps and its preview agree.
  const heard = state.settings.lyric_offset_ms ?? 0;
  const heardRef = useRef(heard);
  heardRef.current = heard;
  const soloShiftRef = useRef(0);
  // Only re-render TtmlCreator when playback crosses a timed lyric boundary or
  // track loop threshold; continuous playhead visuals read `readShown` directly.
  const creatorMarks = useMemo(() => {
    const marks = new Set<number>();
    const duration = track?.duration_ms ?? 0;
    if (duration > 5000) {
      marks.add(2000 + offset);
      marks.add(duration - 2500 + offset);
    }
    for (const line of lines) {
      const span = lineSpan(line);
      if (span) {
        marks.add(span.start);
        marks.add(span.end);
      }
      for (const unit of line.units) {
        if (unit.start !== undefined) marks.add(unit.start);
        if (unit.end !== undefined) marks.add(unit.end);
        for (const piece of romanPieces(unit)) {
          if (piece.start !== undefined) marks.add(piece.start);
          if (piece.end !== undefined) marks.add(piece.end);
        }
      }
    }
    return Float64Array.from(marks).sort();
  }, [lines, track?.duration_ms, offset]);
  // While the song plays, words light up where a tap would time them.
  const tapShiftRef = useRef(0);
  const creatorMarksRef = useRef(creatorMarks);
  creatorMarksRef.current = creatorMarks;
  const creatorClockKey = useCallback(
    (rawPos: number) =>
      upperBound(
        creatorMarksRef.current,
        rawPos +
          soloShiftRef.current +
          heardRef.current +
          tapShiftRef.current,
      ),
    [],
  );
  const clock = usePlaybackClock(state, 0, creatorClockKey);
  const native =
    isThisComputer(state, state.playback.device) ||
    state.playback.device.id === "ytm";
  const trackUri = track?.uri;
  const here = !!trackUri && playing?.uri === trackUri;
  const audioTrack = here ? trackUri : undefined;
  const [loadedAudio, setLoadedAudio] = useState<{
    audioId: number;
    durationMs: number;
    name: string;
    uri: string;
  }>();
  const audioFile = loadedAudio?.uri === audioTrack ? loadedAudio : undefined;
  const audioId = audioFile?.audioId;
  const loadedAudioId = loadedAudio?.audioId;
  const audioDuration = audioFile?.durationMs ?? track?.duration_ms ?? 0;
  const audioInput = useRef<HTMLInputElement>(null);
  useEmDash();
  const audioRequest = useRef(0);
  const [loadingAudio, setLoadingAudio] = useState(false);
  useLayoutEffect(() => {
    setLoadingAudio(false);
    return () => {
      audioRequest.current++;
    };
  }, [audioTrack]);
  useEffect(() => {
    if (!audioFile && loadedAudio) setLoadedAudio(undefined);
  }, [audioFile, loadedAudio]);
  useEffect(() => {
    if (loadedAudioId === undefined) return;
    return () => {
      void rpc("creator_release_audio", { audioId: loadedAudioId }).catch(
        () => undefined,
      );
    };
  }, [loadedAudioId]);
  // Over Soloist the creator works from a recording of what Soloist plays,
  // made as the song plays and kept in memory. Only while Soloist really
  // plays it: with Lyssna's own player the song's file is exact, and a
  // recording of an idle Soloist stays empty.
  const soloistSong = useRef<string | undefined>(undefined);
  const shownDevice = state.playback.device.name;
  if (state.settings.soloist && shownDevice === SOLOIST_DEVICE)
    soloistSong.current = audioTrack;
  // Soloist can briefly show no device.
  else if (!state.settings.soloist || shownDevice)
    soloistSong.current = undefined;
  const recordUri =
    !audioFile && audioTrack && soloistSong.current === audioTrack
      ? audioTrack
      : undefined;
  const recordDuration = track?.duration_ms ?? 0;
  const [recording, setRecording] = useState<{
    uri: string;
    audioId?: number;
  }>();
  useEffect(() => {
    if (!recordUri || !recordDuration) return;
    let current = true;
    let id: number | undefined;
    rpc<{ audioId: number }>("creator_record_soloist", {
      uri: recordUri,
      durationMs: recordDuration,
    })
      .then((file) => {
        id = file.audioId;
        if (current) setRecording({ uri: recordUri, audioId: file.audioId });
        else
          void rpc("creator_release_audio", { audioId: id }).catch(
            () => undefined,
          );
      })
      .catch(() => current && setRecording({ uri: recordUri }));
    return () => {
      current = false;
      setRecording(undefined);
      if (id !== undefined)
        void rpc("creator_release_audio", { audioId: id }).catch(
          () => undefined,
        );
    };
  }, [recordUri, recordDuration]);
  const recordingId =
    recording?.uri === recordUri ? recording?.audioId : undefined;
  const awaitingRecording = !!recordUri && recording?.uri !== recordUri;
  const [recorded, setRecorded] = useState<{
    audioId: number;
    revision: number;
    covered: [number, number][];
    shift_ms: number;
  }>();
  useEffect(() => {
    if (recordingId === undefined) return;
    let current = true;
    const poll = () =>
      rpc<{
        revision: number;
        covered: [number, number][];
        shift_ms: number;
      }>("creator_recording", { audioId: recordingId })
        .then((found) => {
          if (!current) return;
          setRecorded((previous) =>
            previous?.audioId === recordingId &&
            previous.revision === found.revision
              ? previous
              : { audioId: recordingId, ...found },
          );
        })
        .catch(() => undefined);
    void poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [recordingId]);
  const coverage = recorded?.audioId === recordingId ? recorded : undefined;
  const coverageRef = useRef(coverage);
  coverageRef.current = coverage;
  // Within a word's length of a recorded stretch's edge still counts.
  const recordedOver = useCallback(
    (from: number, to = from) =>
      !!coverageRef.current?.covered.some(
        ([start, end]) => start <= from + 50 && end >= to - 50,
      ),
    [],
  );
  const recordingOver = recordingId !== undefined;
  const [slowed, setSlowed] = useState(false);
  const lyssnaHasLyrics =
    hasLyrics(state, track) && state.lyrics?.source === "lyssna";
  // Soloist can briefly show no device, so once the creator holds the song
  // it keeps it until another device or song takes over.
  const holding = useRef(false);
  const device = state.playback.device.name;
  // What the volume slider shows: over Soloist that is Soloist's own volume,
  // which the saved app volume doesn't follow.
  const shownVolume =
    state.playback.device.volume_percent ??
    state.settings.volume_percent ??
    100;
  // After a restart a paused song shows on this computer until played, and
  // Play then goes to Soloist.
  const soloist =
    !!state.settings.soloist &&
    (device === SOLOIST_DEVICE ||
      (holding.current && !device) ||
      (device === state.local_device_name && !state.playback.is_playing));
  const keeps =
    !!track && (playing ? playing.uri === track.uri : holding.current);
  const [ownFailed, setOwnFailed] = useState(false);
  const ownFailedRef = useRef(false);
  holding.current =
    soloist &&
    keeps &&
    !ownFailed &&
    !awaitingRecording &&
    (!recordingOver || slowed);
  const own = useCreatorPlayer({
    active: holding.current || !!audioFile,
    uri: trackUri,
    audioId: audioId ?? (recordingOver ? recordingId : undefined),
    durationMs: audioDuration,
    volume: shownVolume,
    keyOf: creatorClockKey,
    onFailed: (error) => {
      if (audioFile) {
        notify(`Couldn't play the audio file: ${error}`, true);
        return;
      }
      ownFailedRef.current = true;
      setOwnFailed(true);
      notify(
        `Lyssna couldn't play this song itself, so Spotify Soloist plays it at 1×: ${error}`,
        true,
      );
    },
  });
  // File playback and playback over Soloist use the creator's own clock.
  const local = own.active;
  const { setVolume: ownSetVolume } = own;
  useEffect(() => {
    if (local) ownSetVolume(shownVolume);
  }, [local, shownVolume, ownSetVolume]);
  useEffect(() => {
    setSlowed(false);
  }, [recordingId]);
  const { rate: ownRate, setRate: ownSetRate, play: ownPlay } = own;
  useEffect(() => {
    if (!local && !slowed && recordingOver && ownRate !== 1) ownSetRate(1);
  }, [local, slowed, recordingOver, ownRate, ownSetRate]);
  // Slowed playback reaches audio Soloist hasn't played yet; Soloist plays
  // it at 1× instead, which records it.
  useEffect(() => {
    if (!local || !slowed || !own.playing) return;
    const timer = window.setInterval(() => {
      if (recordedOver(own.read())) return;
      setSlowed(false);
      notify(
        "Soloist hasn't played this part yet, so it plays at 1× now. Once it has, you can slow it down.",
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, [local, slowed, own.playing, own.read, recordedOver, notify]);
  // Soloist's reports place a seek where it was asked to land, not where
  // its audio does; the recording measures the gap for each stretch.
  const [liveShift, setLiveShift] = useState<number>();
  const soloShift =
    local || !recordingOver
      ? 0
      : (liveShift ?? (coverage ? coverage.shift_ms : 0));
  soloShiftRef.current = soloShift;
  const position = (local ? own.position : clock.position + soloShift) + heard;
  const readClock = local ? own.read : clock.read;
  const read = useCallback(
    (at?: number) => readClock(at) + soloShift + heard,
    [readClock, soloShift, heard],
  );
  const rate = local ? own.rate : (state.playback_rate ?? 1);
  const isPlaying = local ? own.playing : state.playback.is_playing;
  tapShiftRef.current = isPlaying ? offset : 0;
  const litPosition = position + tapShiftRef.current;
  useEffect(() => {
    setLiveShift(undefined);
    if (recordingId === undefined || local || !isPlaying) return;
    let current = true;
    const timer = window.setInterval(() => {
      rpc<{ shift_ms: number }>("creator_recording", { audioId: recordingId })
        .then((found) => current && setLiveShift(found.shift_ms))
        .catch(() => undefined);
    }, 400);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [recordingId, local, isPlaying]);
  const sync = useCreatorSync({
    audioId: audioId === undefined ? recordingId : undefined,
    notify,
  });

  const [savedAt, setSavedAt] = useState<number | undefined>();
  // Apple Music's sync the draft was seeded from: uploading names it, so
  // Lyssna keeps Apple's credit for the timing it did.
  const [appleOriginal, setAppleOriginal] = useState<AppleOriginal>();
  // What the creator did for the person, which uploads report to Lyssna.
  const [assist, setAssist] = useState<DraftAssist>();
  // The content last written for `uri`, so loading or seeding a song is not
  // mistaken for an edit and only real changes get a new save time.
  const [metadata, setMetadata] = useState<MetaEntry[] | undefined>();
  // Seeded lyrics follow a linked video's timing, which only fits that video.
  const [linkOffset, setLinkOffset] = useState<number>();
  const keepLinkOffset = (lyrics: Lyrics) => {
    if (lyrics.source === "lyssna") setLinkOffset(lyrics.offset_ms || undefined);
  };
  const [reviewEdit, setReviewEdit] = useState<ReviewEdit | undefined>(() =>
    playing ? loadDraft(playing.uri)?.review : undefined,
  );
  const draftNow = useRef<DraftState>({ text });
  draftNow.current = {
    text,
    metadata,
    appleOriginal,
    assist,
    review: reviewEdit,
  };
  const putAssist = useCallback((next: DraftAssist | undefined) => {
    draftNow.current = { ...draftNow.current, assist: next };
    setAssist(next);
  }, []);
  /** Call after the edit it goes with, so undoing the edit undoes this too. */
  const record = useCallback(
    (features: readonly AssistFeature[], page?: GeniusPage) =>
      putAssist(withAssist(draftNow.current.assist, features, page)),
    [putAssist],
  );
  const saved = useRef({ uri: "", content: "", loading: false });
  const current = useRef({
    uri: "",
    lines,
    text,
    metadata,
    appleOriginal,
    assist,
  });
  const versions = useRef<{ at?: number; changed: boolean }>({
    changed: false,
  });
  const snapshot = useCallback((leaving: boolean) => {
    const { uri, lines, text, metadata, appleOriginal, assist } =
      current.current;
    const now = Date.now();
    if (
      !uri ||
      !versions.current.changed ||
      !newVersionDue(versions.current.at, now, leaving)
    )
      return;
    versions.current = { at: now, changed: false };
    void addVersion({
      uri,
      savedAt: now,
      lines,
      text,
      metadata,
      appleOriginal,
      assist,
    }).catch(() => {});
  }, []);

  const dropReview = (id: string) => {
    setReviewEdit((edit) => (edit?.id === id ? undefined : edit));
    for (const step of [...history.current.past, ...history.current.future])
      if (step.draft?.review?.id === id)
        step.draft = { ...step.draft, review: undefined };
  };

  const [automations, changeAutomation] = useCreatorAutomations();
  const joinsHyphens = useRef(automations.hyphens);
  joinsHyphens.current = automations.hyphens;
  const tidyHyphens = useCallback(
    (draft: CreatorLine[]) =>
      joinsHyphens.current ? joinHyphenated(draft) : draft,
    [],
  );
  const onScreen = useRef({ lines, text });
  onScreen.current = { lines, text };
  useEffect(() => {
    if (!track) return;
    const draft = loadDraft(track.uri);
    const carry =
      __LYSSNA_WEB__ &&
      !draft &&
      (onScreen.current.lines.length > 0 || !!onScreen.current.text.trim());
    const loaded = carry
      ? onScreen.current.lines
      : tidyHyphens(draft?.lines ?? []);
    setLinesRaw(loaded);
    if (!carry) setLineSync(detectLineSync(loaded));
    setText(carry ? onScreen.current.text : (draft?.text ?? ""));
    setMetadata(draft?.metadata);
    setSavedAt(draft?.savedAt);
    setAppleOriginal(draft?.appleOriginal);
    putAssist(draft?.assist);
    setLinkOffset(draft?.linkOffset);
    setPaused(!!draft?.automationPaused);
    const review = draft?.review;
    setReviewEdit(review);
    draftNow.current = { ...draftNow.current, review };
    reviewingNow.current = !!review;
    if (review)
      void reviewSubmission(review.id).then(
        (latest) => {
          const now = draftNow.current.review;
          if (now?.id !== review.id || now.revision !== review.revision) return;
          if (
            !latest ||
            (["pending", "changes_requested"].includes(latest.status) &&
              (!review.revision || latest.head_revision_id === review.revision))
          )
            return;
          dropReview(review.id);
          notify(
            "That submission changed since you opened it. Your edits are still here as a draft.",
            true,
          );
        },
        () => {},
      );
    saved.current = {
      uri: track.uri,
      content: contentOf(
        draft?.lines ?? [],
        draft?.text ?? "",
        draft?.metadata,
      ),
      loading: true,
    };
    versions.current = { changed: false };
    // Opening at the song's position keeps a line picked elsewhere, such
    // as one clicked in the Lyrics page preview.
    setCursor(cursorAt(loaded, read()));
    history.current = { past: [], future: [] };
    setTextMode(false);
    return () => snapshot(true);
  }, [track, snapshot]);

  useEffect(() => {
    const leave = () => snapshot(true);
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [snapshot]);

  // Discord shows what's being synced, if the listener turned it on.
  const presence = !!state.settings.ttml_discord_presence;
  const presenceSince = useRef<{ uri: string; at: number }>(undefined);
  const { leads, timedLines } = useMemo(() => {
    const leadLines = lines.filter(
      (line) => !line.background && line.units.length,
    );
    let timedCount = 0;
    for (let i = 0; i < leadLines.length; i++) {
      if (leadLines[i].units.some((unit) => unit.start !== undefined))
        timedCount++;
    }
    return { leads: leadLines, timedLines: timedCount };
  }, [lines]);
  useEffect(() => {
    if (!presence || !track) {
      void rpc("ttml_presence", { presence: null }).catch(() => {});
      return;
    }
    if (presenceSince.current?.uri !== track.uri)
      presenceSince.current = { uri: track.uri, at: Date.now() };
    const since = presenceSince.current.at;
    // Discord takes a few updates a minute; timing fast shouldn't flood it.
    const timer = window.setTimeout(() => {
      void rpc("ttml_presence", {
        presence: {
          song: track.name,
          artists: track.artists.map((artist) => artist.name).join(", "),
          cover: track.album.images[0]?.url,
          timed: timedLines,
          total: leads.length,
          startedMs: since,
        },
      }).catch(() => {});
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [presence, track, timedLines, leads.length]);
  useEffect(
    () => () => void rpc("ttml_presence", { presence: null }).catch(() => {}),
    [],
  );

  const editedFor = useRef<string | undefined>(undefined);
  const [automationStart, setAutomationStart] = useState(readAutomationStart);
  const [allowed, setAllowed] = useState(() => automationAllowed(track?.uri));
  // The song the Auto fetch button turned the tasks on for.
  const [manualSong, setManualSong] = useState<string>();
  // Reset to source keeps the lyrics as they came until Auto fetch is run.
  const [paused, setPaused] = useState(false);
  const automate =
    !paused &&
    (allowed === true || (!!manualSong && manualSong === track?.uri));
  const [fetchedSong, setFetchedSong] = useState<string>();
  const [placingSections, setPlacingSections] = useState(false);
  const [findingBeat, setFindingBeat] = useState(false);
  // The lyrics shown behind the Auto fetch prompt, still free to automate.
  const previewSeed = useRef<CreatorLine[]>(undefined);
  const chooseAutomation = (run: boolean, remember: boolean) => {
    if (remember) changeAutomationStart(run ? "always" : "off");
    else {
      rememberAutomation(run, track?.uri);
      setAllowed(run);
    }
    if (!run) {
      if (previewSeed.current) checkedDraft.current = track?.uri;
      previewSeed.current = undefined;
    }
  };
  const changeAutomationStart = (start: AutomationStart) => {
    setAutomationStart(start);
    saveAutomationStart(start);
    if (start === "ask") return;
    rememberAutomation(false);
    setManualSong(undefined);
    setAllowed(start === "always");
  };
  const [suggestDuet, setSuggestDuet] = useState(
    () => readStorage(SUGGEST_DUET_KEY) === "1",
  );
  const [primaryShare, setPrimaryShare] = useState(() => {
    const share = Number(
      readStorage(PRIMARY_SHARE_KEY) ?? DEFAULT_PRIMARY_SHARE,
    );
    return Number.isInteger(share) && share >= 0 && share <= 100
      ? share
      : DEFAULT_PRIMARY_SHARE;
  });
  const creditSingers = (draft: CreatorLine[], song: Track) =>
    duetsFromSingers(draft, song.artists, suggestDuet, primaryShare);
  // Lyssna puts lines on sides by the main artist; without one it leaves them.
  const mainArtistOf = (song?: Track) =>
    suggestDuet ? (song?.artists[0]?.name ?? "") : "";
  // The new draft still waiting for Genius's sections. Timing it meanwhile is
  // fine; any other edit drops them.
  const sectionSeed = useRef<CreatorLine[]>(undefined);
  const sectionQuietly = async (song: Track, automatic = false) => {
    const seed = linesNow.current;
    if (
      !automateNow.current ||
      signedOut ||
      !seed.length ||
      !wantsSections(seed, song.artists.length)
    )
      return;
    // A timed draft keeps its own headings and only gains singers.
    const authored =
      seed.some((line) => line.part) &&
      seed.some((line) => line.units.some((unit) => unit.start !== undefined));
    if (authored ? !automations.singers : !automations.sections) return;
    sectionSeed.current = seed;
    const waiting = () => {
      const now = linesNow.current;
      return (
        automateNow.current &&
        geniusFor.current === song.uri &&
        !reviewingNow.current &&
        !textModeNow.current &&
        !!sectionSeed.current &&
        onlyTimingDiffers(sectionSeed.current, now)
      );
    };
    // A later draft's request owns the seed once it replaces this one.
    const asked = ++sectionAsk.current;
    setPlacingSections(true);
    let genius: string | undefined;
    let page: GeniusPage | undefined;
    let retried = false;
    try {
      for (let pass = 0; pass < 4; pass++) {
        const sent = linesNow.current;
        let found: Awaited<ReturnType<typeof geniusAlign>>;
        try {
          found = await geniusAlign(song, {
            mode: "sections",
            main_artist: mainArtistOf(song),
            lines: sent,
            ...(genius !== undefined && { genius_text: genius }),
          });
        } catch (error) {
          if (asked !== sectionAsk.current || !waiting()) return;
          if (!/busy|could not be reached|cannot reach/i.test(String(error)))
            return;
          if (retried) {
            notify(
              "Genius is unavailable. Try again later with Genius > Sections from Genius.",
              true,
            );
            return;
          }
          retried = true;
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
          if (asked !== sectionAsk.current || !waiting()) return;
          continue;
        }
        if (asked !== sectionAsk.current || !waiting() || !found.changed)
          return;
        genius = found.genius_text;
        page ??= found.genius_song;
        const now = linesNow.current;
        if (authored) {
          if (!onlyTimingDiffers(sent, now)) continue;
          const filled = fillSectionSingers(now, found.lines);
          if (filled === now) return;
          const credited = creditSingers(filled, song);
          // Sides already chosen stay as they are.
          const tagged = now.some((line) => line.opposite)
            ? credited.map((line, index) =>
                line.opposite === now[index].opposite
                  ? line
                  : { ...line, opposite: now[index].opposite },
              )
            : credited;
          if (automatic && now === seed) setLinesRaw(tagged);
          else setLines(tagged);
          setText(toText(tagged));
          record(["genius_voices"], page);
          return;
        }
        const placed =
          now === sent
            ? found.lines
            : onlyTimingDiffers(sent, now)
              ? withLatestTimings(found.lines, now)
              : undefined;
        if (!placed) continue;
        const tagged = automations.singers
          ? creditSingers(placed, song)
          : placed.length === now.length
            ? now.map((line, index) => ({ ...line, part: placed[index].part }))
            : now;
        if (automatic && now === seed) setLinesRaw(tagged);
        else setLines(tagged);
        setText(toText(tagged));
        record(importedFeatures(tagged).slice(1), page);
        return;
      }
    } finally {
      if (asked === sectionAsk.current) {
        sectionSeed.current = undefined;
        setPlacingSections(false);
      }
    }
  };
  const sectionAsk = useRef(0);
  const checkedDraft = useRef<string>(undefined);
  const automateNow = useRef(automate);
  automateNow.current = automate;
  const reviewingNow = useRef(false);
  const textModeNow = useRef(false);
  useEffect(() => () => void sectionAsk.current++, []);
  // Assigned once auto-split settings exist further down.
  const prepareDraft = useRef<(draft: CreatorLine[]) => CreatorLine[]>(
    (draft) => draft,
  );
  const seedLyrics = useSeedLyrics(
    state.lyrics_uri === track?.uri ? state.lyrics : undefined,
    track?.uri,
    track?.duration_ms ?? 0,
    automate && automations.times,
  );
  const seedLines = (lyrics: Lyrics) =>
    tidyHyphens(fromLyrics(lyrics, { estimated: lyrics !== state.lyrics }));
  useEffect(() => {
    const lyrics = seedLyrics;
    if (
      !track ||
      !here ||
      !guideReady ||
      editedFor.current === track.uri ||
      state.lyrics_uri !== track.uri ||
      !lyrics?.lines.length ||
      lyrics.instrumental ||
      !canSeed(lyrics) ||
      (!automations.lyrics && !lines.length)
    )
      return;
    const previewed = !!lines.length && previewSeed.current === lines;
    if (previewed && !automate) return;
    if (
      !previewed &&
      (lines.length || text.trim() || loadDraft(track.uri))
    ) {
      // Opening a song saves its draft, so one nobody has edited since still
      // counts as new. Checked once a song, on the lines just loaded.
      if (
        !automate ||
        reviewingNow.current ||
        !lines.length ||
        checkedDraft.current === track.uri ||
        current.current.uri !== track.uri
      )
        return;
      checkedDraft.current = track.uri;
      const draft = loadDraft(track.uri);
      const sources = [state.lyrics ?? lyrics, lyrics].map(seedLines);
      const now = JSON.stringify(lines);
      if (
        !draft ||
        draft.metadata ||
        JSON.stringify(tidyHyphens(draft.lines)) !== now ||
        !sources
          .flatMap((source) => [source, prepareDraft.current(source)])
          .some((untouched) => JSON.stringify(untouched) === now)
      )
        return;
    }
    if (allowed !== undefined) checkedDraft.current = track.uri;
    const joined = seedLines(lyrics);
    const seeded = prepareDraft.current(joined);
    if (!seeded.length) return;
    previewSeed.current = allowed === undefined ? seeded : undefined;
    setLinesRaw(seeded);
    setLineSync(detectLineSync(seeded));
    putAssist(
      seeded === joined ? undefined : withAssist(undefined, ["auto_split"]),
    );
    setAppleOriginal(lyrics.apple_original);
    keepLinkOffset(lyrics);
    setCursor(cursorAt(seeded, read()));
    setText(toText(seeded));
    saved.current.content = contentOf(seeded, toText(seeded), metadata);
    if (automate) setFetchedSong(track.uri);
    if (lyrics !== state.lyrics) notify(ESTIMATED_NOTE);
    void sectionQuietly(track, true);
  }, [
    track,
    here,
    guideReady,
    seedLyrics,
    state.lyrics,
    state.lyrics_uri,
    lines,
    text,
    metadata,
    automate,
    automations.lyrics,
  ]);

  const lastDraftInputs = useRef<{
    uri: string;
    lines: CreatorLine[];
    text: string;
    metadata: MetaEntry[] | undefined;
    appleOriginal: AppleOriginal | undefined;
    assist: DraftAssist | undefined;
    linkOffset: number | undefined;
    reviewEdit: ReviewEdit | undefined;
    paused: boolean;
  } | null>(null);
  const pendingDraft = useRef<{
    uri: string;
    payload: NonNullable<Parameters<typeof writeDraft>[1]>;
    timer: number;
  } | null>(null);
  const lastSavedStamp = useRef(0);
  const saveFailed = useRef(false);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const saveDraft = useCallback(
    (uri: string, draft: Parameters<typeof writeDraft>[1]) => {
      const failed = !writeDraft(uri, draft);
      if (failed && !saveFailed.current)
        notifyRef.current(
          "Lyssna's storage is full, so this draft isn't being saved. Export it before you leave.",
          true,
        );
      saveFailed.current = failed;
    },
    [],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => packDrafts(track?.uri), 2000);
    return () => window.clearTimeout(timer);
  }, [track?.uri]);
  const flushDraft = useCallback(() => {
    const pending = pendingDraft.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingDraft.current = null;
    saveDraft(pending.uri, pending.payload);
  }, [saveDraft]);
  useEffect(() => {
    window.addEventListener("pagehide", flushDraft);
    return () => {
      window.removeEventListener("pagehide", flushDraft);
      flushDraft();
    };
  }, [flushDraft]);
  useEffect(() => {
    if (!track) return;
    current.current = {
      uri: track.uri,
      lines,
      text,
      metadata,
      appleOriginal,
      assist,
    };
    // The load above ran in this same commit; these are the previous song's.
    if (saved.current.loading) {
      flushDraft();
      saved.current.loading = false;
      lastDraftInputs.current = {
        uri: track.uri,
        lines,
        text,
        metadata,
        appleOriginal,
        assist,
        linkOffset,
        reviewEdit,
        paused,
      };
      return;
    }
    if (saved.current.uri !== track.uri) return;
    const prev = lastDraftInputs.current;
    if (
      prev &&
      prev.uri === track.uri &&
      prev.lines === lines &&
      prev.text === text &&
      prev.metadata === metadata &&
      prev.appleOriginal === appleOriginal &&
      prev.assist === assist &&
      prev.linkOffset === linkOffset &&
      prev.reviewEdit === reviewEdit &&
      prev.paused === paused
    )
      return;
    lastDraftInputs.current = {
      uri: track.uri,
      lines,
      text,
      metadata,
      appleOriginal,
      assist,
      linkOffset,
      reviewEdit,
      paused,
    };
    versions.current.changed = true;
    if (!lines.length && !text.trim()) {
      if (pendingDraft.current) {
        window.clearTimeout(pendingDraft.current.timer);
        pendingDraft.current = null;
      }
      writeDraft(track.uri, null);
      forgetWorking(track.uri);
      lastSavedStamp.current = 0;
      setSavedAt(undefined);
      setAppleOriginal(undefined);
      putAssist(undefined);
      return;
    }
    const now = Date.now();
    const payload = {
      lines,
      text,
      metadata,
      savedAt: now,
      song: track,
      appleOriginal,
      assist,
      linkOffset,
      automationPaused: paused || undefined,
      review:
        reviewEdit?.uri === track.uri
          ? { ...reviewEdit, baseline: undefined }
          : undefined,
    };
    markWorking(track.uri);
    if (
      lastSavedStamp.current === 0 ||
      now - lastSavedStamp.current >= 15_000
    ) {
      lastSavedStamp.current = now;
      setSavedAt(now);
    }
    if (pendingDraft.current) {
      if (pendingDraft.current.uri !== track.uri) flushDraft();
      else window.clearTimeout(pendingDraft.current.timer);
    }
    const uri = track.uri;
    const timer = window.setTimeout(() => {
      pendingDraft.current = null;
      saveDraft(uri, payload);
      snapshot(false);
    }, 400);
    pendingDraft.current = { uri, payload, timer };
  }, [
    track,
    lines,
    text,
    metadata,
    snapshot,
    appleOriginal,
    assist,
    linkOffset,
    reviewEdit,
    flushDraft,
  ]);

  useEffect(() => () => void onSpeed(1), [onSpeed]);

  const ownRef = useRef(own);
  ownRef.current = own;
  const soloistRef = useRef({
    read: clock.read,
    playing: state.playback.is_playing,
    uri: playing?.uri,
  });
  soloistRef.current = {
    read: () => clock.read() + soloShift,
    playing: state.playback.is_playing,
    uri: playing?.uri,
  };
  const onPlayerRef = useRef(onPlayer);
  onPlayerRef.current = onPlayer;
  const handBack = useRef<{
    timer: number;
    uri?: string;
    audioId?: number;
    position: number;
    playing: boolean;
  } | null>(null);
  const tookPlaying = useRef(false);
  useEffect(() => {
    if (!local) return;
    const previous = handBack.current;
    if (previous) {
      clearTimeout(previous.timer);
      handBack.current = null;
    }
    if (
      !previous ||
      previous.uri !== trackUri ||
      previous.audioId !== audioId
    ) {
      const taken = soloistRef.current;
      const sameSong = previous?.uri === trackUri ? previous : null;
      const from = sameSong?.position ?? taken.read();
      const sounding = sameSong?.playing ?? taken.playing;
      tookPlaying.current = sounding;
      if (taken.playing) direct(onPlayerRef.current, { command: "pause" });
      if (sounding) {
        ownRef.current.play(from);
      } else {
        if (audioId !== undefined || sameSong) ownRef.current.pause();
        ownRef.current.seek(from);
      }
    }
    const uri = trackUri;
    creatorTransport.current = {
      handle: (request) => {
        if (creatorTransport.passing) return false;
        const mine = ownRef.current;
        switch (request.command) {
          case "pause":
            mine.pause();
            return true;
          case "play":
            if (
              request.uris ||
              request.context ||
              (request.uri && request.uri !== uri)
            ) {
              mine.pause();
              return false;
            }
            mine.play(request.positionMs ?? (request.uri ? 0 : undefined));
            return true;
          case "next":
            mine.pause();
            return false;
          case "seek":
            mine.seek(request.positionMs ?? 0);
            return true;
          case "previous":
            // As Spotify does: early on it goes to the previous song.
            if (mine.read() < 3000) {
              mine.pause();
              return false;
            }
            mine.seek(0);
            return true;
          case "volume":
            if (request.volume !== undefined) mine.setVolume(request.volume);
            return false;
          default:
            return false;
        }
      },
      toggle: () => ownRef.current.toggle(),
    };
    return () => {
      creatorTransport.current = null;
      // The main player carries on from where the creator left the song, playing
      // if the creator was, or if the creator never managed to start.
      const mine = ownRef.current;
      const sounding =
        mine.playing || (ownFailedRef.current && tookPlaying.current);
      const at = mine.read();
      const timer = window.setTimeout(() => {
        handBack.current = null;
        if (soloistRef.current.uri !== uri) return;
        const finished = at >= (track?.duration_ms ?? 0) - 1000;
        direct(onPlayerRef.current, {
          command: "seek",
          positionMs: finished
            ? 0
            : Math.max(
                0,
                Math.round(
                  at -
                    (recordingOver ? (coverageRef.current?.shift_ms ?? 0) : 0),
                ),
              ),
        });
        if (sounding && !finished)
          direct(onPlayerRef.current, { command: "play" });
      });
      handBack.current = {
        timer,
        uri,
        audioId,
        position: at,
        playing: sounding,
      };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local, trackUri, audioId]);
  // The Preview tab's lyrics follow the creator's own playback.
  const anchors = useRef(0);
  const previewLive = useMemo((): Partial<AppState> | undefined => {
    if (!local) return undefined;
    const { anchor } = own;
    anchors.current += 1;
    return {
      playback: {
        ...state.playback,
        item:
          audioFile && track
            ? { ...track, duration_ms: audioDuration }
            : state.playback.item,
        is_playing: anchor.playing,
        progress_ms: Math.round(anchor.position),
        device: { ...state.playback.device, name: state.local_device_name },
      },
      observed_at: Date.now() - (performance.now() - anchor.at),
      clock_revision: state.clock_revision + anchors.current,
      playback_rate: anchor.rate,
    };
    // Rebuilt only when the creator's clock re-anchors.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local, own.anchor, audioFile]);
  // The main player can resume elsewhere while the creator has the song.
  const soloistPlayed = useRef(state.playback.is_playing);
  useEffect(() => {
    const resumed = state.playback.is_playing && !soloistPlayed.current;
    soloistPlayed.current = state.playback.is_playing;
    if (local && resumed) direct(onPlayerRef.current, { command: "pause" });
  }, [local, state.playback.is_playing]);

  const repeatRef = useRef(state.playback.repeat_state);
  repeatRef.current = state.playback.repeat_state;
  const playerRef = useRef(onPlayer);
  playerRef.current = onPlayer;
  useEffect(() => {
    if (!here) return;
    void rpc("hold_crossfade", { held: true }).catch(() => undefined);
    const release = () =>
      void rpc("hold_crossfade", { held: false }).catch(() => undefined);
    const before =
      repeatRef.current === "track" || repeatRef.current === "context"
        ? repeatRef.current
        : "off";
    if (before === "track") return release;
    playerRef.current({ command: "repeat", repeat: "track" });
    return () => {
      release();
      playerRef.current({ command: "repeat", repeat: before });
    };
  }, [here]);

  // The creator repeats the song so Spotify never moves on, which would
  // start it over at its end; it stops just before instead and stays there
  // until the listener plays it again.
  const endLead = soloist ? SOLOIST_END_LEAD_MS : OWN_END_LEAD_MS;
  const endedAt = useRef<number | undefined>(undefined);
  const stopAtEnd = useCallback(
    (duration: number) => {
      endedAt.current = Math.max(0, duration - endLead);
      onPlayer({ command: "pause" });
    },
    [endLead, onPlayer],
  );
  const lastPosition = useRef(0);
  const restartedAt = useRef(-Infinity);
  useEffect(() => {
    const duration = track?.duration_ms ?? 0;
    const wrapped =
      here &&
      !audioFile &&
      isPlaying &&
      duration > 5000 &&
      lastPosition.current > duration - 2500 &&
      position < 2000 &&
      performance.now() - restartedAt.current > 3000;
    lastPosition.current = position;
    if (!wrapped || !automations.pause) return;
    // A stop that came too late: back to the end, not the start.
    stopAtEnd(duration);
    onPlayer({ command: "seek", positionMs: Math.max(0, duration - endLead) });
  }, [
    position,
    here,
    audioFile,
    isPlaying,
    track,
    onPlayer,
    stopAtEnd,
    endLead,
    automations.pause,
  ]);
  const ends =
    automations.pause && here && !local && !audioFile && isPlaying;
  useEffect(() => {
    const duration = track?.duration_ms ?? 0;
    if (!ends || duration <= 5000) return;
    let timer = 0;
    // Checked again at least every second: a seek back would otherwise leave
    // the stop due where the song was before it.
    const arm = () => {
      // Soloist's audio runs this far from its reports.
      const at = readClock() + (soloShiftRef.current || 0);
      if (!Number.isFinite(at) || at >= duration) return;
      const left = (duration - endLead - at) / Math.max(rate, 0.1);
      if (left <= 20) stopAtEnd(duration);
      else timer = window.setTimeout(arm, Math.min(left, 1000));
    };
    arm();
    return () => window.clearTimeout(timer);
  }, [ends, track, readClock, rate, endLead, stopAtEnd]);
  // Play from the end starts the song again, as the listener asked.
  const wasPlaying = useRef(isPlaying);
  useEffect(() => {
    const started = isPlaying && !wasPlaying.current;
    wasPlaying.current = isPlaying;
    if (!started || local || audioFile) return;
    const ended = endedAt.current;
    endedAt.current = undefined;
    if (ended !== undefined && readClock() >= ended - 1000) {
      restartedAt.current = performance.now();
      onPlayer({ command: "seek", positionMs: 0 });
    }
  }, [isPlaying, local, audioFile, readClock, onPlayer]);

  const setLines = useCallback(
    (
      next: CreatorLine[] | ((previous: CreatorLine[]) => CreatorLine[]),
      colors?: ReadonlyMap<string, string>,
      timedAt?: Cursor,
    ) => {
      const previous = linesNow.current;
      const raw = typeof next === "function" ? next(previous) : next;
      let value =
        timedAt !== undefined || sameHyphenStructure(previous, raw)
          ? raw
          : tidyHyphens(raw);
      // Reattach colours when editing, dragging or Genius replaces a heading.
      if (
        colors ||
        previous.length !== value.length ||
        value.some(
          (line, at) =>
            line !== previous[at] &&
            (line.singer !== previous[at].singer ||
              line.voiceColors !== previous[at].voiceColors),
        )
      )
        value = applyVoicePalette(value, colors ?? voicePalette(previous));
      if (sameLines(value, previous)) return;
      history.current.past = [
        ...history.current.past.slice(-HISTORY_LIMIT),
        { lines: previous, timedAt, assist: draftNow.current.assist },
      ];
      history.current.future = [];
      setLinesRaw(value);
    },
    [setLinesRaw, tidyHyphens],
  );
  const showDraft = useCallback((draft: DraftState) => {
    draftNow.current = draft;
    setText(draft.text);
    setMetadata(draft.metadata);
    setAppleOriginal(draft.appleOriginal);
    setAssist(draft.assist);
    setReviewEdit(draft.review);
  }, []);
  /** Puts other lyrics in the draft's place, keeping their own singer
   *  colours. One undo brings back everything it replaced. */
  const replaceDraft = useCallback(
    (next: CreatorLine[], changes: Partial<DraftState> = {}) => {
      const lines = tidyHyphens(next);
      const draft = {
        ...draftNow.current,
        text: toText(lines),
        ...changes,
      };
      history.current.past = [
        ...history.current.past.slice(-HISTORY_LIMIT),
        { lines: linesNow.current, draft: draftNow.current },
      ];
      history.current.future = [];
      setLinesRaw(lines);
      if (lines.length) setLineSync(detectLineSync(lines));
      showDraft(draft);
    },
    [setLinesRaw, showDraft],
  );
  /** Whether the draft is still what it was when a slow lookup began. */
  const watchDraft = () => {
    const lines = linesNow.current;
    const { text, metadata, appleOriginal } = draftNow.current;
    const uri = track?.uri;
    return () =>
      current.current.uri === uri &&
      linesNow.current === lines &&
      draftNow.current.text === text &&
      draftNow.current.metadata === metadata &&
      draftNow.current.appleOriginal === appleOriginal;
  };
  const stepHistory = useCallback(
    (from: "past" | "future", to: "past" | "future") => {
      const step = history.current[from].pop();
      if (!step) return;
      history.current[to].push({
        lines: linesNow.current,
        timedAt: step.timedAt && cursorNow.current,
        assist: draftNow.current.assist,
        draft: step.draft && draftNow.current,
      });
      setLinesRaw(step.lines);
      if (step.draft) {
        showDraft(step.draft);
        if (step.lines.length) setLineSync(detectLineSync(step.lines));
      } else putAssist(step.assist);
      if (step.timedAt) {
        timedTo.current = null;
        setCursor(clampCursor(step.lines, step.timedAt));
      }
    },
    [setLinesRaw, showDraft, putAssist],
  );
  const undo = useCallback(() => stepHistory("past", "future"), [stepHistory]);
  const redo = useCallback(() => stepHistory("future", "past"), [stepHistory]);
  const focusAdder = useCallback(
    (line: number) =>
      setCursor((at) => (at.line === line ? at : { line, unit: 0 })),
    [],
  );
  const adderKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>, lineIndex: number) => {
      if (event.key === "Escape") event.currentTarget.blur();
      const box = event.currentTarget;
      const key = event.key.toLowerCase();
      const lines = linesNow.current;
      // An empty box hands undo to the creator, so a line
      // just added with Enter can be taken back.
      if (
        !box.value &&
        (IS_MAC ? event.metaKey : event.ctrlKey) &&
        (key === "z" || key === "y")
      ) {
        event.preventDefault();
        box.blur();
        (key === "y" || event.shiftKey ? redo : undo)();
        return;
      }
      if (
        !box.value &&
        event.key === "Backspace" &&
        !lines[lineIndex]?.units.length &&
        lines.length > 1
      ) {
        event.preventDefault();
        const next = removeLine(lines, lineIndex);
        setLines(next);
        setCursor(
          clampCursor(next, {
            line: Math.max(0, lineIndex - 1),
            unit: 0,
          }),
        );
        return;
      }
      if (event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      const next = appendWords(lines, lineIndex, box.value);
      box.value = "";
      if (next !== lines) setLines(next);
    },
    [undo, redo, setLines],
  );

  const [textMode, setTextMode] = useState(false);
  const [fetching, setFetching] = useState(false);
  const geniusFor = useRef(track?.uri);
  geniusFor.current = track?.uri;
  const mainArtist = mainArtistOf(track);
  textModeNow.current = textMode;
  const needsSignIn = () => {
    if (!signedOut) return false;
    if (__LYSSNA_WEB__) askSignIn();
    else notify(GENIUS_SIGN_IN, true);
    return true;
  };
  // The text being edited came from Genius, over a draft with its own singers.
  const geniusText = useRef(false);
  const geniusSource = useRef<{ page?: GeniusPage }>(undefined);
  const fromGenius = () => {
    if (!track || fetching || needsSignIn()) return;
    const asked = track.uri;
    // Starting from nothing, Genius's sections and singers come along.
    const fresh = !lines.length && !text.trim();
    setFetching(true);
    let page: GeniusPage | undefined;
    const found: Promise<string> = fresh
      ? geniusAlign(track, { mode: "draft", main_artist: mainArtist }).then(
          (drafted) => {
            page = drafted.genius_song;
            return drafted.lines.length
              ? drafted.draft_text
              : geniusBackgrounds(unmarkGenius(drafted.genius_text));
          },
        )
      : geniusLyrics(track).then((lyrics) => {
          page = lyrics.song;
          return geniusBackgrounds(unmarkGenius(lyrics.text));
        });
    found
      .then((drafted) => {
        if (geniusFor.current !== asked) return;
        // Lands in the text editor, so nothing is replaced until Done.
        editedFor.current = asked;
        geniusText.current = !fresh;
        geniusSource.current = { page };
        setText(drafted);
        setTextMode(true);
      })
      .catch((error) => notify(geniusFailure("lyrics", error), true))
      .finally(() => setFetching(false));
  };
  const helpFromGenius = (kind: GeniusKind) => {
    if (!track || fetching || needsSignIn()) return;
    const asked = track.uri;
    const before = lines;
    setFetching(true);
    geniusAlign(track, { mode: kind, main_artist: mainArtist, lines: before })
      .then((found) => {
        if (geniusFor.current !== asked) return;
        if (kind === "sections" && !found.changed) {
          notify("Genius has no sections that match these lines.", true);
          return;
        }
        // Missing lines and differences are worth a look even when no
        // line changed.
        const proposed = !found.changed
          ? before
          : kind === "sections"
            ? creditSingers(found.lines, track)
            : found.lines;
        if (found.changed) {
          setLines(proposed);
          record(
            kind === "sections"
              ? ["genius_sections", "genius_voices"]
              : ["genius_lyrics", "genius_background"],
            found.genius_song,
          );
        }
        reviewAsk.current++;
        setReview({
          before,
          genius: found.genius_text,
          changes: found.changes,
          reviewed: proposed,
        });
      })
      .catch((error) =>
        notify(
          geniusFailure(kind === "sections" ? "sections" : "lyrics", error),
          true,
        ),
      )
      .finally(() => setFetching(false));
  };
  // What Sections or Lyrics fixes from Genius changed, open until it's kept, undone or
  // the draft is edited (which keeps it).
  const [ignoredGenius, setIgnoredGenius] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(IGNORED_GENIUS) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const [review, setReview] = useState<{
    before: CreatorLine[];
    genius: string;
    changes: GeniusChanges;
    /** The lines `changes` was worked out on; its line numbers point into them. */
    reviewed: CreatorLine[];
    shown?: CreatorLine[];
    /** Edited by hand since; Undo would throw that away, Ctrl+Z won't. */
    edited?: boolean;
  } | null>(null);
  // Each review refresh asks Lyssna again; only the latest answer lands.
  const reviewAsk = useRef(0);
  const refreshReview = (
    base: NonNullable<typeof review>,
    next: CreatorLine[],
    delay: number,
  ) => {
    if (!track) return;
    const ask = ++reviewAsk.current;
    const song = track;
    window.setTimeout(() => {
      if (ask !== reviewAsk.current) return;
      geniusAlign(song, {
        mode: base.changes.kind,
        genius_text: base.genius,
        main_artist: mainArtistOf(song),
        lines: next,
        before: base.before,
      })
        .then((found) => {
          if (ask !== reviewAsk.current) return;
          setReview((open) =>
            open && open.before === base.before
              ? { ...open, changes: found.changes, reviewed: next }
              : open,
          );
        })
        // The last review stays up; the next edit asks again.
        .catch(() => {});
    }, delay);
  };
  // The panel stays open through edits and follows them, asking Lyssna
  // again once a run of edits settles.
  useEffect(() => {
    if (!review || review.shown === lines) return;
    if (!review.shown) {
      setReview({ ...review, shown: lines });
      return;
    }
    setReview({ ...review, shown: lines, edited: true });
    refreshReview(review, lines, 400);
  }, [lines, review]);
  /** The review's lines are still the ones on screen, so its line numbers hold. */
  const reviewCurrent = () => {
    if (review?.reviewed === lines) return true;
    notify("Still checking the edit against Genius. Try again in a moment.");
    return false;
  };
  const [geniusOpen, setGeniusOpen] = useState(false);
  const [linkingGenius, setLinkingGenius] = useState(false);
  const geniusMenu = (
    <span className="ttml-export ttml-genius" hidden={off("genius")}>
      <button
        onClick={() => {
          if (needsSignIn()) return;
          setLinkingGenius(false);
          setGeniusOpen(!geniusOpen);
        }}
        disabled={!track || fetching}
        aria-expanded={geniusOpen}
        aria-busy={fetching}
        title={
          signedOut
            ? GENIUS_SIGN_IN
            : "Lyrics or sections from Genius, through Lyssna. Sends the title and artist, and for sections or fixes the draft's lines, to Lyssna, which asks Genius."
        }
      >
        <Globe size={15} />
        <span className="ttml-label">
          {fetching
            ? "Asking Genius…"
            : signedOut
              ? "Sign in for Genius"
              : "Genius"}
        </span>
      </button>
      {geniusOpen && linkingGenius && track && (
        <GeniusLinkForm
          key={track.uri}
          track={track}
          reviewer={reviewer}
          notify={notify}
          onDone={() => setLinkingGenius(false)}
        />
      )}
      {geniusOpen && !linkingGenius && (
        <div className="ttml-meta-menu" role="menu">
          <button
            role="menuitem"
            title="Plain lyrics, without timing, into the text editor"
            onClick={() => {
              setGeniusOpen(false);
              fromGenius();
            }}
          >
            Lyrics from Genius
          </button>
          <button
            role="menuitem"
            disabled={!lines.length}
            title="Moves bracketed words to background vocals, matches capitals and finds lines your draft lacks; keeps every timing"
            onClick={() => {
              setGeniusOpen(false);
              helpFromGenius("lyrics");
            }}
          >
            Fix lyrics from Genius
          </button>
          <button
            role="menuitem"
            disabled={!lines.length}
            title="Names sections like Chorus and Bridge, and who sings them, on these lines and keeps every timing"
            onClick={() => {
              setGeniusOpen(false);
              helpFromGenius("sections");
            }}
          >
            Sections from Genius
          </button>
          <button
            role="menuitem"
            disabled={
              textMode ||
              !lines.some(
                (line) =>
                  line.singer || line.units.some((unit) => unit.sungBy),
              )
            }
            title="Puts singers on sides from the sections in this draft"
            onClick={() => {
              setGeniusOpen(false);
              if (track)
                setLines(
                  duetsFromSingers(lines, track.artists, true, primaryShare),
                );
            }}
          >
            Apply suggested Duet
          </button>
          <button
            role="menuitem"
            title="Choose the Genius page this song uses"
            onClick={() => setLinkingGenius(true)}
          >
            Link Genius song…
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setGeniusOpen(false);
              if (track)
                openGenius(track).catch((error) =>
                  notify(
                    error instanceof Error ? error.message : String(error),
                    true,
                  ),
                );
            }}
          >
            Open Genius in browser
          </button>
        </div>
      )}
    </span>
  );
  const [previewOn, setPreviewOn] = useState(showsPreview);
  const reviewing = !!reviewEdit && reviewEdit.uri === track?.uri;
  reviewingNow.current = reviewing;
  const askingAutomation = allowed === undefined && !!track && !reviewing;
  const songVoicesCache = useRef<string[]>([]);
  const songVoices = useMemo(() => {
    const next = headingVoices(lines);
    if (sameStrings(songVoicesCache.current, next))
      return songVoicesCache.current;
    songVoicesCache.current = next;
    return next;
  }, [lines]);
  useVoiceColorFetch(songVoices);
  const { stored, dismissed: dismissedColors } = useStoredVoiceColors(
    track?.uri,
  );
  const storedColors = automations.colors ? stored : NO_COLORS;
  // Suggestions stay out of `lines`, so an answer from Lyssna is never an
  // edit to undo or save.
  const withSuggestions = (draft: CreatorLine[]) =>
    applyVoicePalette(
      draft,
      shownVoicePalette(
        headingVoices(draft),
        voicePalette(draft),
        storedColors,
        dismissedColors,
      ),
    );
  const coloured = useMemo(
    () => withSuggestions(lines),
    [lines, storedColors, dismissedColors],
  );
  const previewToggle = (
    <button
      hidden={off("preview")}
      aria-pressed={previewOn}
      className={previewOn ? "active" : ""}
      title="Show this draft on the Lyrics page, even before anything is saved"
      onClick={() => {
        setShowsPreview(true);
        setPreviewOn(true);
        onClose?.();
      }}
    >
      {previewOn ? <Eye size={15} /> : <EyeOff size={15} />}
      Show preview
    </button>
  );
  const [classic, setClassic] = useState(
    () => readStorage(CLASSIC_KEY) === "1",
  );
  const [predictAfterPause, setPredictAfterPause] = useState(
    () => readStorage(PREDICT_AFTER_PAUSE_KEY) === "1",
  );
  const [replayOnDoubleClick, setReplayOnDoubleClick] = useState(
    () => readStorage(REPLAY_ON_DOUBLE_CLICK_KEY) !== "0",
  );
  const [assistance, setAssistanceState] = useState(() =>
    readTimingAssistance(readStorage(timingAssistanceKey)),
  );
  const setAssistance = useCallback((next: TimingAssistance) => {
    setAssistanceState(next);
    writeStorage(timingAssistanceKey, JSON.stringify(next));
  }, []);
  const beatUri = track?.uri;
  const [ownBeat, setBeatState] = useState(() =>
    beatUri ? savedBeat(beatUri) : undefined,
  );
  const [autoBpm, setAutoBpm] = useState(
    () => readStorage(AUTO_BPM_KEY) !== "0",
  );
  const [foundBeat, setFoundBeat] = useState<{ uri: string; beat: Beat }>();
  // Clearing or changing the grid by hand outlasts what was detected.
  const [beatEdited, setBeatEdited] = useState<string>();
  const beat =
    ownBeat ??
    (automate && autoBpm && beatEdited !== beatUri && foundBeat?.uri === beatUri
      ? foundBeat?.beat
      : undefined);
  useEffect(() => {
    setBeatState(beatUri ? savedBeat(beatUri) : undefined);
  }, [beatUri]);
  const setBeat = useCallback(
    (next?: Beat) => {
      const tidy = tidyBeat(next);
      setBeatState(tidy);
      setBeatEdited(beatUri);
      if (beatUri) saveBeat(beatUri, tidy);
    },
    [beatUri],
  );
  const [divide, setDivideState] = useState(() => {
    const saved = Number(readStorage(DIVIDE_KEY));
    return [1, 2, 3, 4].includes(saved) ? saved : 2;
  });
  const setDivide = useCallback((next: number) => {
    setDivideState(next);
    writeStorage(DIVIDE_KEY, String(next));
  }, []);
  const [tab, setTab] = useState<Tab>("write");
  const showSync = !classic || tab === "sync";
  const showEdit = !classic || tab === "write";
  // The separate Lyrics tab edits words as chips, with no timing in sight.
  const writing = classic && tab === "write";
  const writingRef = useRef(writing);
  writingRef.current = writing;
  const [wordRoman, setWordRoman] = useState(
    () => readStorage(WORD_ROMAN_KEY) === "1",
  );
  const previewing = classic && tab === "preview";
  const preview = useMemo(
    () => (previewing ? toLyrics(coloured) : null),
    [previewing, coloured],
  );
  // Word starts picked with Ctrl or Shift, dragged as one bunch.
  const [group, setGroup] = useState<Cursor[]>([]);
  const groupRef = useRef(group);
  groupRef.current = group;
  // Picked Space blocks, each named by the word after it.
  const [spaces, setSpaces] = useState<Cursor[]>([]);
  const spacesRef = useRef(spaces);
  spacesRef.current = spaces;
  useEffect(() => {
    setGroup((old) => (old.length ? [] : old));
    setSpaces((old) => (old.length ? [] : old));
  }, [lines]);
  // Picks are single syllables, so one syllable of a word can be picked
  // without the rest.
  const inGroup = (at: Cursor) =>
    group.some((each) => each.line === at.line && each.unit === at.unit);
  const isSpace = (at: Cursor) =>
    spaces.some((each) => each.line === at.line && each.unit === at.unit);
  const pickSpace = (event: ReactMouseEvent, at: Cursor) => {
    if (event.shiftKey || event.ctrlKey || event.metaKey)
      return setSpaces(
        isSpace(at)
          ? spaces.filter(
              (each) => each.line !== at.line || each.unit !== at.unit,
            )
          : [...spaces, at],
      );
    setSpaces([at]);
    setGroup([]);
  };
  const pickWord = (at: Cursor, range: boolean) => {
    const start = at;
    const base = group.length ? group : [cursor];
    if (range) {
      const from = cursor;
      const [first, last] =
        from.line < start.line ||
        (from.line === start.line && from.unit <= start.unit)
          ? [from, start]
          : [start, from];
      const picked: Cursor[] = [];
      for (let line = first.line; line <= last.line; line++)
        lines[line]?.units.forEach((unit, index) => {
          if (line === first.line && index < first.unit) return;
          if (line === last.line && index > last.unit) return;
          picked.push({ line, unit: index });
        });
      setGroup(picked);
      setSpaces(
        picked
          .slice(1)
          .filter(
            (at) => at.unit > 0 && !lines[at.line]?.units[at.unit]?.joined,
          ),
      );
      return;
    }
    const has = base.some(
      (each) => each.line === start.line && each.unit === start.unit,
    );
    setGroup(
      has
        ? base.filter(
            (each) => each.line !== start.line || each.unit !== start.unit,
          )
        : [...base, start],
    );
    setCursor(at);
  };
  // The first click of a Shift+double-click reshapes the range, so keep
  // what was picked before it for the merge.
  const shiftClickSelection = useRef<{
    at: Cursor;
    lines: CreatorLine[];
    group: Cursor[];
  }>(undefined);
  const clickPick = (event: ReactMouseEvent, at: Cursor) => {
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey) return false;
    if (event.shiftKey && event.detail === 2) return true;
    shiftClickSelection.current =
      event.shiftKey && inGroup(at) && group.length > 1
        ? { at, lines, group }
        : undefined;
    pickWord(at, event.shiftKey);
    return true;
  };
  const mergePicked = (event: ReactMouseEvent, at: Cursor) => {
    if (!event.shiftKey || event.button !== 0) return false;
    event.preventDefault();
    const before = shiftClickSelection.current;
    shiftClickSelection.current = undefined;
    const selected =
      before?.lines === lines &&
      before.at.line === at.line &&
      before.at.unit === at.unit
        ? before.group
        : inGroup(at)
          ? group
          : [];
    if (selected.length < 2) return true;
    const ordered = [...selected].sort((a, b) => a.unit - b.unit);
    const first = ordered[0];
    if (
      !ordered.every(
        (part, index) =>
          part.line === at.line && part.unit === first.unit + index,
      )
    ) {
      notify("Select words next to each other on one line to merge them.", true);
      return true;
    }
    let next = lines;
    for (let left = ordered.length - 1; left > 0; left--)
      next = mergeNext(next, first);
    restructure(next);
    setGroup([]);
    setSpaces([]);
    setCursor(first);
    return true;
  };
  const moveDragged = (
    dragged: { at: Cursor; group?: Cursor[] },
    to: Cursor,
  ) =>
    dragged.group
      ? moveWords(lines, dragged.group, to)
      : moveWord(lines, dragged.at, to);
  // A new blank line's Type word here box takes focus once it renders.
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const addBlankLine = (after: number) => {
    setLines(insertBlankLine(lines, after));
    setCursor({ line: after + 1, unit: 0 });
    setFocusLine(after + 1);
  };
  useEffect(() => {
    if (focusLine === null) return;
    list.current
      ?.querySelector<HTMLInputElement>(
        `[data-line="${focusLine}"] .ttml-chip-add`,
      )
      ?.focus();
    setFocusLine(null);
  }, [focusLine, lines]);
  // Word and line drags cancel the press, which would leave the box focused.
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const box = document.activeElement;
      if (
        box instanceof HTMLInputElement &&
        box.classList.contains("ttml-chip-add") &&
        !box.contains(event.target as Node)
      )
        box.blur();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, []);
  const applyText = () => {
    const unknown = unknownSections(text);
    if (unknown.length)
      notify(
        `Not a Genius section, so left out: ${[...new Set(unknown)].slice(0, 3).join(", ")}`,
        true,
      );
    const bareSections = text !== toText(lines);
    let parsed = geniusText.current
      ? keepTimings(lines, parseText(text, { bareSections }), true)
      : parseText(text, { bareSections, previous: lines });
    geniusText.current = false;
    const source = geniusSource.current;
    geniusSource.current = undefined;
    const imported = source ? importedFeatures(parsed) : [];
    const fresh = !lines.length;
    if (fresh) {
      const split = prepareDraft.current(parsed);
      if (split !== parsed) imported.push("auto_split");
      parsed = split;
      if (automate && automations.singers && track)
        parsed = creditSingers(parsed, track);
    }
    const { done, lineTimed } = progress(parsed);
    // Apple Music gets no credit for lyrics that kept none of its timing.
    if (appleOriginal && !done && !lineTimed)
      replaceDraft(applyVoicePalette(parsed, voicePalette(lines)), {
        text,
        appleOriginal: undefined,
      });
    else setLines(parsed);
    if (imported.length) record(imported, source?.page);
    if (fresh && track && !reviewing) {
      textModeNow.current = false;
      void sectionQuietly(track);
    }
    // Timing picks up at the first word still waiting for a tap.
    const line = parsed.findIndex((each) =>
      each.units.some((unit) => unit.start === undefined),
    );
    setCursor((at) =>
      line < 0
        ? clampCursor(parsed, at)
        : {
            line,
            unit: parsed[line].units.findIndex(
              (unit) => unit.start === undefined,
            ),
          },
    );
    setTextMode(false);
  };
  const openText = () => {
    geniusText.current = false;
    geniusSource.current = undefined;
    setText(toText(lines));
    setTextMode(true);
  };
  // The word being retyped in its own box after a double-click.
  const [inline, setInline] = useState<
    (Cursor & { caretAtEnd?: boolean }) | null
  >(null);
  const focusInlineWord = (event: ReactFocusEvent<HTMLInputElement>) => {
    const field = event.currentTarget;
    if (inline?.caretAtEnd) {
      const end = field.value.length;
      field.setSelectionRange(end, end);
    } else {
      field.select();
    }
  };
  const commitWord = (at: Cursor, value: string) => {
    const next = editUnit(lines, at, value);
    if (next === lines) return;
    setLines(next);
    setCursor((cursor) => clampCursor(next, cursor));
  };

  const [learned, setLearned] = useState<LearnedSplits>(readLearnedSplits);
  const [autoSplit, setAutoSplit] = useState(
    () => readStorage(AUTO_SPLIT_KEY) !== "0",
  );
  const [showFixSplits, setShowFixSplits] = useState(
    () => readStorage(FIX_SPLITS_KEY) === "1",
  );
  const splitDraft = (draft: CreatorLine[]) =>
    autoSplit ? splitAllWords(draft, learned) : draft;
  prepareDraft.current = (draft) => (automate ? splitDraft(draft) : draft);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    at: Cursor;
    line?: boolean;
  } | null>(null);
  const [sectionMenu, setSectionMenu] = useState<{
    x: number;
    y: number;
    line: number;
  } | null>(null);
  const [sectionEdit, setSectionEdit] = useState<{
    line: number;
    part: string;
    singers: SingerBox[];
    colors: Map<string, string>;
  } | null>(null);
  const editSection = (line: number) =>
    setSectionEdit({
      line,
      part: lines[line]?.part ?? "",
      singers: singerBoxes(lines[sectionStart(lines, line)]?.singer),
      colors: voicePalette(lines),
    });
  const [splitting, setSplitting] = useState<
    (Cursor & { adjust?: boolean }) | null
  >(null);
  const [splittingReading, setSplittingReading] = useState<Cursor | null>(null);
  const [replacing, setReplacing] = useState<Cursor | null>(null);
  const openMenu = (event: ReactMouseEvent, at: Cursor) => {
    event.preventDefault();
    if (at.line !== cursor.line) clickedLine.current = true;
    setCursor(at);
    setMenu({ x: event.clientX, y: event.clientY, at });
  };
  const openLineMenu = (event: ReactMouseEvent, line: number) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (line !== cursor.line) clickedLine.current = true;
    setCursor(clampCursor(lines, { line, unit: 0 }));
    setMenu({
      x: event.clientX,
      y: event.clientY,
      at: { line, unit: 0 },
      line: true,
    });
  };
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const pickedFrom = useRef(0);
  useEffect(
    () => setPicked((old) => (old.size ? new Set() : old)),
    [lines.length, track],
  );
  useEffect(() => setSectionEdit(null), [track?.uri]);
  const selectSection = (index: number) => {
    const end = sectionEnd(lines, index);
    pickedFrom.current = index;
    setPicked(new Set(lines.slice(index, end).map((_, at) => index + at)));
  };
  const pick = (index: number, range: boolean) => {
    const anchor = picked.size ? pickedFrom.current : cursor.line;
    const [from, to] = [anchor, index].sort((a, b) => a - b);
    pickedFrom.current = index;
    setPicked((old) => {
      const next = new Set(old);
      if (range) for (let at = from; at <= to; at++) next.add(at);
      else if (!next.delete(index)) next.add(index);
      return next;
    });
  };
  // Like AMLL: Ctrl-click adds or removes a line, Shift-click adds a range,
  // and a plain click on a line's empty space drops the selection.
  const pickProps = (index: number) => ({
    onMouseDown: (event: ReactMouseEvent) => {
      if (
        (event.shiftKey || event.ctrlKey || event.metaKey) &&
        !(event.target as Element).closest("input, textarea")
      )
        event.preventDefault();
    },
    onClickCapture: (event: ReactMouseEvent) => {
      if (
        (event.shiftKey || event.ctrlKey || event.metaKey) &&
        !(event.target as Element).closest(
          ".ttml-unit, .ttml-chip, .ttml-space, input, textarea",
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
        pick(index, event.shiftKey);
      } else if (
        picked.size &&
        !(event.target as Element).closest("button, input, textarea")
      )
        setPicked(new Set());
    },
  });
  const flagLine = (index: number, key: "background" | "opposite") =>
    setLines(
      picked.has(index)
        ? setLineFlag(lines, picked, key, !lines[index][key])
        : toggleLine(lines, index, key),
    );
  const [shiftText, setShiftText] = useState("0");
  const shiftBy = Number(shiftText) || 0;
  const allPicked = (key: "background" | "opposite") =>
    [...picked].every((index) => lines[index]?.[key]);
  const pickedStart = Math.min(
    ...Array.from(
      picked,
      (index) => (lines[index] && lineSpan(lines[index])?.start) ?? Infinity,
    ),
  );
  const canMoveToPlayhead = here && Number.isFinite(pickedStart);
  const moveToPlayhead = () =>
    setLines(
      shiftLines(
        lines,
        picked,
        Math.max(0, Math.round(read())) - pickedStart,
      ),
    );
  /** Offered on a selected line, for the whole selection. */
  const playheadActions = (index: number): MenuAction[] =>
    picked.has(index)
      ? [
          {
            label: "Move timing to playhead",
            icon: AlignStartVertical,
            disabled: !canMoveToPlayhead,
            run: moveToPlayhead,
          },
        ]
      : [];
  const pickBar = picked.size > 0 && (
    <div className="ttml-pick-bar" role="toolbar" aria-label="Selected lines">
      <strong>
        {picked.size} line{picked.size === 1 ? "" : "s"} selected
      </strong>
      <button
        className={allPicked("background") ? "active" : ""}
        aria-pressed={allPicked("background")}
        onClick={() =>
          setLines(
            setLineFlag(lines, picked, "background", !allPicked("background")),
          )
        }
      >
        Background
      </button>
      <button
        className={allPicked("opposite") ? "active" : ""}
        aria-pressed={allPicked("opposite")}
        onClick={() =>
          setLines(
            setLineFlag(lines, picked, "opposite", !allPicked("opposite")),
          )
        }
      >
        Duet
      </button>
      <label className="ttml-offset">
        Shift
        <input
          type="number"
          step={10}
          value={shiftText}
          aria-label="Shift selected lines by milliseconds"
          onKeyDown={(event) => {
            if (event.key === "Enter") leaveField(event);
          }}
          onBlur={() => setShiftText(String(shiftBy))}
          onChange={(event) => setShiftText(event.target.value)}
        />
        ms
      </label>
      <button
        disabled={!shiftBy}
        onClick={() => setLines(shiftLines(lines, picked, shiftBy))}
      >
        Shift timing
      </button>
      <button
        disabled={!canMoveToPlayhead}
        title="Starts the selected lines at the playhead, keeping the gaps between them"
        onClick={moveToPlayhead}
      >
        Move to playhead
      </button>
      <button onClick={() => setLines(clearLines(lines, picked))}>
        Clear timing
      </button>
      <button
        disabled={![...picked].some((index) => lines[index]?.translation)}
        onClick={() =>
          setLines(
            lines.map((line, index) =>
              picked.has(index) && line.translation
                ? { ...line, translation: undefined }
                : line,
            ),
          )
        }
      >
        Clear translations
      </button>
      <button
        className="danger"
        onClick={() => restructure(removeLines(lines, picked))}
      >
        <Trash2 size={14} />
        Delete
      </button>
      <span className="ttml-pick-end">
        <button
          onClick={() => setPicked(new Set(lines.map((_, index) => index)))}
        >
          Select all
        </button>
        <button onClick={() => setPicked(new Set())}>Deselect</button>
      </span>
    </div>
  );
  const restructure = (next: CreatorLine[]) => {
    if (next === lines) return;
    setLines(next);
    setCursor((cursor) => clampCursor(next, cursor));
  };
  const [romanNote, setRomanNote] = useState("");
  const [romanView, setRomanView] = useState(() =>
    parseRomanView(readStorage(SYNC_ROMAN_KEY)),
  );
  const syncRoman = romanView === "replace";
  const readings = useReadings(lines, romanView !== "off");
  const romanJob = useRef(0);
  const autoRomanize = async () => {
    const job = ++romanJob.current;
    setRomanNote("Romanizing…");
    const request = romanizeRequest(lines);
    // Genius Romanizations, written by people, beats Lyssna's own reading
    // wherever one of its lines matches.
    const [ours, genius] = await Promise.all([
      romanizeLyrics(request).catch(() => null),
      // Genius goes through Lyssna, which needs a sign-in.
      track && !signedOut
        ? rpc<string>("genius_romanized", { track }).catch(() => "")
        : Promise.resolve(""),
    ]);
    if (job !== romanJob.current) return;
    if (!ours) {
      setRomanNote("Romanization failed.");
      return;
    }
    const fromGenius = genius
      ? readingsFrom(request, ours, genius)
      : { lyrics: ours, matched: 0 };
    const result = fromGenius.lyrics;
    // The worker hands back a copy, so compare readings rather than objects.
    const found = result.lines.some((line, lineIndex) =>
      line.words.some(
        (word, index) =>
          word.text.trim() !==
          request.lines[lineIndex]?.words[index]?.text.trim(),
      ),
    );
    setRomanNote(
      found
        ? ""
        : "Nothing to romanize: these lyrics are already in Latin letters.",
    );
    if (!found) return;
    setLines((current) => applyRomanized(current, request, result));
    record(["auto_romanize"]);
    if (fromGenius.matched)
      notify(
        `Romanized ${fromGenius.matched} ${fromGenius.matched === 1 ? "line" : "lines"} from Genius; Lyssna read the rest.`,
      );
  };
  const [translateNote, setTranslateNote] = useState("");
  const translateJob = useRef(0);
  const autoTranslate = async () => {
    const job = ++translateJob.current;
    const wanted = lines.map((line) =>
      line.translation ? "" : textOf(line).trim(),
    );
    if (!wanted.some(Boolean)) {
      setTranslateNote("Every line already has a translation.");
      return;
    }
    setTranslateNote("Translating…");
    const result = await rpc<{
      lines: string[];
      from_genius: number;
      source: string;
    }>("translate_english", {
      track: track ?? null,
      link: track && localLink(track.uri),
      lines: wanted,
    }).catch(
      () => null,
    );
    if (job !== translateJob.current) return;
    if (!result) {
      setTranslateNote("Translation failed.");
      return;
    }
    if (!result.lines.some((line) => line.trim())) {
      setTranslateNote(
        "Nothing to translate: these lyrics are already in English.",
      );
      return;
    }
    setTranslateNote("");
    // Lines edited while waiting keep what the person typed.
    setLines((current) =>
      current.map((line, index) => {
        const english = result.lines[index]?.trim();
        return english &&
          !line.translation &&
          textOf(line).trim() === wanted[index]
          ? { ...line, translation: english }
          : line;
      }),
    );
    if (result.from_genius) {
      record(["genius_translation"]);
      notify(
        `Translated ${result.from_genius} ${result.from_genius === 1 ? "line" : "lines"} from Genius; Google Translate did the rest.`,
      );
    }
  };
  const translateButton = (
    <button
      hidden={off("translate")}
      onClick={() => void autoTranslate()}
      disabled={translateNote === "Translating…"}
      title="Fill empty line translations in English. Uses Genius's English translation when it has one, which sends the title and artist to Genius; Google Translate does the rest, which sends it the lyrics."
    >
      <Captions size={15} />
      Auto translate
    </button>
  );
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drop, setDrop] = useState("");
  const dragScroll = useRef({ speed: 0, frame: 0 });
  const mouse = useRef<number | null>(null);
  const carried = useRef<{ ghost?: HTMLElement; wheeledAt: number } | null>(
    null,
  );
  const stopCarrying = useRef<() => void>(undefined);
  useEffect(() => {
    const scroll = dragScroll.current;
    return () => {
      cancelAnimationFrame(scroll.frame);
      stopCarrying.current?.();
    };
  }, []);
  const endDrag = () => {
    setDrag(null);
    setDrop("");
    dragScroll.current.speed = 0;
  };
  const carry = (event: ReactDragEvent<HTMLDivElement>) => {
    // Touch and selected text keep the browser's own drag.
    if (
      !event.nativeEvent.isTrusted ||
      mouse.current === null ||
      !(event.target instanceof HTMLElement) ||
      !event.target.draggable
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const holding: NonNullable<typeof carried.current> = { wheeledAt: 0 };
    carried.current = holding;
    stopCarrying.current = carryDrag(
      event.currentTarget,
      event.nativeEvent,
      mouse.current,
      {
        onMove: (x, y) => {
          if (holding.ghost)
            holding.ghost.style.transform = `translate(${x + 12}px, ${y + 16}px)`;
        },
        onWheel: () => {
          holding.wheeledAt = Date.now();
          dragScroll.current.speed = 0;
        },
        onEnd: () => {
          holding.ghost?.remove();
          carried.current = null;
          stopCarrying.current = undefined;
          endDrag();
        },
      },
    );
  };
  const scrollWhileDragging = (event: ReactDragEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const edge = Math.min(90, box.height / 4);
    const reach = (distance: number) =>
      Math.min(1, 1 - distance / edge) ** 2 * 22;
    const scroll = dragScroll.current;
    if (carried.current && wheeledLately(carried.current.wheeledAt)) {
      scroll.speed = 0;
      return;
    }
    scroll.speed =
      event.clientY - box.top < edge
        ? -reach(event.clientY - box.top)
        : box.bottom - event.clientY < edge
          ? reach(box.bottom - event.clientY)
          : 0;
    if (!scroll.speed || scroll.frame) return;
    const element = event.currentTarget;
    const step = () => {
      if (!scroll.speed) {
        scroll.frame = 0;
        return;
      }
      element.scrollTop += scroll.speed;
      scroll.frame = requestAnimationFrame(step);
    };
    scroll.frame = requestAnimationFrame(step);
  };
  const dragLabel = (next: Drag) => {
    if (next.kind === "heading") return lines[next.line]?.part ?? "";
    if (next.kind === "space") return "Space";
    if (next.kind === "line")
      return next.selected.size > 1
        ? `${next.selected.size} lines`
        : lineWords(lines[next.line]) || `Line ${next.line + 1}`;
    if (next.group)
      return [...next.group]
        .sort((a, b) => a.line - b.line || a.unit - b.unit)
        .map((at) => lines[at.line]?.units[at.unit]?.text ?? "")
        .join(" ");
    // Shows the whole word being moved, not just the block under the pointer.
    const units = lines[next.at.line]?.units ?? [];
    const { start, end } = wordBounds(units, next.at.unit);
    return units
      .slice(start, end)
      .map((unit) => unit.text)
      .join("");
  };
  const startDrag = (event: ReactDragEvent, next: Drag) => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", "");
    if (carried.current || next.kind === "word") {
      const ghost = document.createElement("div");
      ghost.className = "ttml-drag-ghost";
      ghost.textContent = dragLabel(next);
      document.body.append(ghost);
      if (carried.current) {
        ghost.classList.add("carried");
        carried.current.ghost = ghost;
      } else {
        event.dataTransfer.setDragImage(ghost, 12, 16);
        setTimeout(() => ghost.remove());
      }
    }
    setDrag(next);
  };
  // The picked words, or the selected word when none are picked.
  const pickedWords = () => (group.length ? group : [cursor]);
  const dragWords = (event: ReactDragEvent, at: Cursor) => {
    const words = pickedWords();
    const carry = words.some(
      (each) => each.line === at.line && each.unit === at.unit,
    );
    startDrag(
      event,
      carry && words.length > 1
        ? { kind: "word", at, group: words }
        : { kind: "word", at },
    );
  };
  const over = (event: ReactDragEvent, key: string) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDrop(key);
  };
  const land = (event: ReactDragEvent, next: CreatorLine[]) => {
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    scrolledAt.current = Date.now();
    restructure(next);
  };
  const dragLines = (event: ReactDragEvent, line: number) => {
    const selected = picked.has(line) ? picked : new Set([line]);
    startDrag(event, {
      kind: "line",
      line,
      selected,
      sections: wholeSections(lines, selected),
    });
  };
  const dragHeading = (event: ReactDragEvent, line: number) =>
    startDrag(
      event,
      event.shiftKey
        ? {
            kind: "line",
            line,
            selected: new Set(
              Array.from(
                { length: sectionEnd(lines, line) - line },
                (_, index) => line + index,
              ),
            ),
            sections: new Set([line]),
          }
        : { kind: "heading", line },
    );
  const landHeading = (event: ReactDragEvent, from: number, before: number) => {
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    scrolledAt.current = Date.now();
    const result = moveSectionHeading(lines, from, before);
    if (!result) return;
    const moved = (index: number) => result.positions[index] ?? index;
    // The list stays where the drop was made.
    if (moved(cursor.line) !== cursor.line) clickedLine.current = true;
    setLines(result.lines);
    setCursor((at) =>
      clampCursor(result.lines, { ...at, line: moved(at.line) }),
    );
    setPicked((old) => (old.size ? new Set([...old].map(moved)) : old));
    pickedFrom.current = moved(pickedFrom.current);
  };
  const canJoinSection = (moving: LineDrag, index: number) =>
    !!lines[index]?.part && !moving.sections.size;
  const landLines = (
    event: ReactDragEvent,
    moving: LineDrag,
    before: number,
    joinSection = false,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    const result = moveLines(
      lines,
      moving.selected,
      before,
      joinSection,
      moving.sections,
    );
    if (!result) return;
    setLines(result.lines);
    setPicked(
      new Set(
        Array.from(
          { length: result.count },
          (_, index) => result.start + index,
        ),
      ),
    );
    pickedFrom.current = result.order.indexOf(moving.line);
    if (result.order.indexOf(cursor.line) !== cursor.line)
      clickedLine.current = true;
    setCursor((at) =>
      clampCursor(result.lines, { ...at, line: result.order.indexOf(at.line) }),
    );
  };
  const lineAtPointer = (y: number) => {
    const rows = list.current?.querySelectorAll<HTMLElement>(
      ":scope > [data-line]",
    );
    if (!rows?.length) return null;
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (y > box.bottom) continue;
      return {
        line: Number(row.dataset.line),
        before: y < box.top + box.height / 2,
      };
    }
    return { line: Number(rows[rows.length - 1].dataset.line), before: false };
  };
  const dropClass = (key: string) =>
    drop.startsWith(`${key}:`) ? ` drop-${drop.slice(key.length + 1)}` : "";
  // Each singer's colour, as the lyrics view gives it. Structural cache keeps
  // `voiceColours` and `wordRgb` stable across timing-only taps.
  const voiceCache = useRef<{
    lines: CreatorLine[];
    storedColors: typeof storedColors;
    dismissedColors: typeof dismissedColors;
    result: {
      lineVoices: number[];
      unitVoices: number[][];
      voiceColours: ReturnType<typeof resolveSongVoices>;
    };
  } | null>(null);
  const { lineVoices, unitVoices, voiceColours } = useMemo(() => {
    const prev = voiceCache.current;
    if (
      prev &&
      prev.storedColors === storedColors &&
      prev.dismissedColors === dismissedColors &&
      sameVoiceStructure(prev.lines, lines)
    ) {
      return prev.result;
    }
    const lv: number[] = new Array(lines.length);
    const uv: number[][] = new Array(lines.length);
    let voices: string[] = [];
    let together: string | undefined;
    const sungFor = (at: number) =>
      at === TOGETHER ? "together" : at >= 0 ? voiceStyleFor(at) : undefined;
    const resolvedInput = lines.map((line, index) => {
      if (line.part) {
        const parsed = line.singer ? voicesOf(line.singer) : [];
        voices = parsed.length > 1 ? parsed : [];
        together = voices.length ? togetherOf(voices) : undefined;
      }
      const voice =
        line.sungBy && line.sungBy === together
          ? TOGETHER
          : voices.length
            ? Math.max(0, voices.indexOf(line.sungBy ?? ""))
            : -1;
      lv[index] = voice;
      const rowVoices: number[] = new Array(line.units.length);
      const words = line.units.map((unit, u) => {
        const unitV =
          unit.sungBy && unit.sungBy === together
            ? TOGETHER
            : unit.sungBy
              ? voices.indexOf(unit.sungBy)
              : -1;
        rowVoices[u] = unitV;
        return { sung_by: sungFor(unitV) };
      });
      uv[index] = rowVoices;
      return {
        section: line.part,
        section_singer: line.singer,
        voice_colors: coloured[index].voiceColors,
        sung_by:
          voice === TOGETHER
            ? "together"
            : voice > 0
              ? voiceStyleFor(voice)
              : undefined,
        words,
      } as Line;
    });
    const result = {
      lineVoices: lv,
      unitVoices: uv,
      voiceColours: resolveSongVoices(resolvedInput),
    };
    voiceCache.current = { lines, storedColors, dismissedColors, result };
    return result;
  }, [lines, coloured, storedColors, dismissedColors]);
  const { lineSpans, lineHasSplitReading } = useMemo(() => {
    const spans: ReturnType<typeof lineSpan>[] = new Array(lines.length);
    const hasSplit: boolean[] = new Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      spans[i] = lineSpan(line);
      let splitAny = false;
      for (let u = 0; u < line.units.length; u++) {
        if (romanParts(line.units[u]).length > 1) {
          splitAny = true;
          break;
        }
      }
      hasSplit[i] = splitAny;
    }
    return { lineSpans: spans, lineHasSplitReading: hasSplit };
  }, [lines]);
  const voiceStyle = (rgb?: string) =>
    rgb ? ({ "--voice-rgb": rgb } as CSSProperties) : undefined;
  const wordRgb = useCallback(
    (at: Cursor) => {
      const { lineRgb, voiceRgbs } = voiceColours[at.line] ?? {};
      if (!voiceRgbs) return lineRgb;
      const own = unitVoices[at.line]?.[at.unit] ?? -1;
      return own === TOGETHER
        ? voiceRgbs.at(-1)
        : own >= 0
          ? voiceRgbs[own]
          : lineRgb;
    },
    [voiceColours, unitVoices],
  );
  const knownArtists = () =>
    songArtists(lines, track?.artists.map((artist) => artist.name) ?? []);
  // Only the section's own singers, tucked into a side menu.
  const sungByGroup = (at: Cursor, targets: Cursor[]): MenuAction[][] => {
    const start = sectionStart(lines, at.line);
    const singer = start >= 0 ? lines[start]?.singer : undefined;
    const voices = singer ? voicesOf(singer) : [];
    if (voices.length < 2) return [];
    const own = unitVoice(lines, at);
    const line = lineVoice(lines, at.line);
    const word = own >= 0 ? own : line;
    const targetLines = [...new Set(targets.map((each) => each.line))];
    return [
      [
        {
          label: targets.length > 1 ? "Words sung by" : "Word sung by",
          icon: Users,
          submenu: voices.map((voice, index) => ({
            label: voice,
            checked: index === word,
            run: () => setLines(setUnitVoice(lines, targets, voice)),
          })),
        },
        {
          label: targetLines.length > 1 ? "Lines sung by" : "Line sung by",
          icon: Users,
          submenu: voices.map((voice, index) => ({
            label: voice,
            checked: index === line,
            run: () => setLines(setLineVoice(lines, targetLines, voice)),
          })),
        },
      ],
    ];
  };
  const sectionMenuGroups = (index: number): MenuAction[][] => [
    [
      {
        label: "Select section",
        icon: TextSelect,
        run: () => selectSection(index),
      },
      ...playheadActions(index),
      {
        label: "Edit section",
        icon: Pencil,
        run: () => editSection(index),
      },
      {
        label: "Remove section",
        icon: Eraser,
        run: () => setLines(setSection(lines, index)),
      },
    ],
  ];
  const reviewQuote = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.quoteContext,
  );
  // While a review of this song is open, lines and words quote into its note.
  const commentActions = (index: number, unit?: number): MenuAction[][] => {
    const line = lines[index];
    const text = line && lineWords(line);
    if (!reviewQuote || reviewQuote.uri !== track?.uri || !text?.trim())
      return [];
    const comment = reviewQuote.comment;
    const matches = matchingReviewLines(lines, line, lineWords);
    const actions: MenuAction[] = [
      {
        label: "Comment on line…",
        icon: MessageSquare,
        run: () =>
          comment({
            text,
            startsMs: matches.map((match) => lineSpan(match)?.start),
          }),
      },
    ];
    if (unit !== undefined && line.units[unit]) {
      const wordsOf = (line: CreatorLine): ReviewQuoteWord[] => {
        const words: ReviewQuoteWord[] = [];
        const lineStart = lineSpan(line)?.start;
        for (let at = 0; at < line.units.length;) {
          const { end } = wordBounds(line.units, at);
          const parts = line.units.slice(at, end);
          words.push({
            text: parts.map((part) => part.text).join(""),
            startMs:
              parts.find((part) => part.start !== undefined)?.start ??
              lineStart,
          });
          at = end;
        }
        return words;
      };
      const wordIndex = line.units
        .slice(1, unit + 1)
        .filter((part) => !part.joined).length;
      const quote = matchingWordQuote(
        matches,
        wordsOf(line),
        wordIndex,
        wordsOf,
      );
      if (quote)
        actions.push({
          label: "Comment on word…",
          icon: MessageSquare,
          run: () => comment(quote),
        });
    }
    return [actions];
  };
  // Selected lines can sit in other sections, which may lack this singer.
  const lineVoiceActions = (index: number): MenuAction[] => {
    const start = sectionStart(lines, index);
    const voices = voicesOf((start >= 0 && lines[start]?.singer) || "");
    if (voices.length < 2) return [];
    const targets = picked.has(index) ? [...picked] : [index];
    const singing = (voice: string) =>
      targets.filter((at) => {
        const from = sectionStart(lines, at);
        return voicesOf((from >= 0 && lines[from]?.singer) || "").includes(
          voice,
        );
      });
    const own = lineVoice(lines, index);
    return [
      {
        label: targets.length > 1 ? "Lines sung by" : "Line sung by",
        icon: Users,
        submenu: voices.map((voice, at) => ({
          label: voice,
          checked: at === own,
          run: () => setLines(setLineVoice(lines, singing(voice), voice)),
        })),
      },
    ];
  };
  const lineMenuGroups = (index: number): MenuAction[][] => {
    const line = lines[index];
    if (!line) return [];
    const addAt = (after: number) => {
      setLines(insertBlankLine(lines, after));
      setCursor({ line: after + 1, unit: 0 });
      setFocusLine(after + 1);
    };
    const span = lineSpan(line);
    return [
      ...commentActions(index),
      [
        {
          label: "Insert line above",
          icon: BetweenHorizontalStart,
          run: () => addAt(index - 1),
        },
        {
          label: "Insert line below",
          icon: BetweenHorizontalEnd,
          run: () => addAt(index),
        },
        {
          label: "Duplicate line",
          icon: Copy,
          run: () => setLines(duplicateLine(lines, index)),
        },
      ],
      [
        {
          label: "Background vocal",
          icon: Layers,
          checked: line.background,
          run: () => flagLine(index, "background"),
        },
        ...(sectionStart(lines, index) >= 0 &&
        lines[sectionStart(lines, index)]?.singer
          ? []
          : [
              {
                label: "Duet",
                icon: Users,
                checked: line.opposite,
                run: () => flagLine(index, "opposite"),
              },
            ]),
        ...lineVoiceActions(index),
      ],
      [
        {
          label: line.part ? "Edit section…" : "Start a section here…",
          icon: BookmarkPlus,
          run: () => editSection(index),
        },
        ...(line.part
          ? [
              {
                label: "Remove section",
                icon: Eraser,
                run: () => setLines(setSection(lines, index)),
              },
            ]
          : []),
      ],
      [
        ...playheadActions(index),
        {
          label: "Play from this line",
          icon: Play,
          disabled: !span,
          run: () => span && seek(span.start),
        },
        {
          label: "Clear line timing",
          icon: TimerOff,
          disabled: !span,
          run: () => setLines(clearLines(lines, new Set([index]))),
        },
      ],
      (
        [
          [undefined, "Direction from the script", Languages],
          ["ltr", "Left to right", PilcrowRight],
          ["rtl", "Right to left", PilcrowLeft],
        ] as const
      ).map(([direction, label, icon]) => ({
        label,
        icon,
        checked: line.direction === direction,
        run: () => {
          const { direction: _, ...rest } = line;
          setLines(
            lines.map((each, at) =>
              at === index
                ? direction
                  ? { ...rest, direction }
                  : rest
                : each,
            ),
          );
        },
      })),
      [
        {
          label: "Delete line",
          icon: Trash2,
          run: () => restructure(removeLine(lines, index)),
        },
      ],
    ];
  };
  const menuGroups = (at: Cursor): MenuAction[][] => {
    const line = lines[at.line];
    const unit = line?.units[at.unit];
    if (!line || !unit) return [];
    const suggestion = suggestSplit(unit.text, learned, unit);
    const chosen =
      group.length > 1 &&
      group.some((each) => each.line === at.line && each.unit === at.unit);
    const firstChosen = Math.min(
      ...group.filter((each) => each.line === at.line).map((each) => each.unit),
    );
    // Spaces between chosen words that sit next to each other.
    const gaps = chosen
      ? group.filter(
          (each) =>
            lines[each.line]?.units[each.unit]?.joined === false &&
            group.some(
              (other) =>
                other.line === each.line && other.unit === each.unit - 1,
            ),
        )
      : [];
    return [
      ...commentActions(at.line, at.unit),
      [
        ...playheadActions(at.line),
      ],
      [
        ...(unit.joined || line.units[at.unit + 1]?.joined
          ? [
              {
                label: "Adjust split…",
                icon: Scissors,
                run: () => setSplitting({ ...at, adjust: true }),
              },
            ]
          : []),
        {
          label: "Split word…",
          icon: Scissors,
          // In the romanization view the reading is what's on screen.
          run: () =>
            syncRoman && unit.roman
              ? setSplittingReading(at)
              : setSplitting(at),
        },
        {
          label: "Auto-segment word",
          icon: Wand2,
          disabled: !suggestion.length,
          run: () => {
            restructure(splitUnit(lines, at, cutAt(unit.text, suggestion)));
            record(["auto_split"]);
          },
        },
        {
          label: "Replace word…",
          icon: Replace,
          run: () => setReplacing(at),
        },
        ...(gaps.length
          ? [
              {
                label: "Remove spaces",
                icon: Link2,
                run: () => setLines(removeSpaces(lines, gaps)),
              },
            ]
          : []),
        ...(at.unit > 0
          ? [
              {
                label: unit.joined
                  ? "Space before this syllable"
                  : "Join to the word before",
                icon: unit.joined ? Space : Link2,
                run: () => setLines(toggleJoin(lines, at)),
              },
            ]
          : []),
        ...(line.units[at.unit + 1]
          ? [
              {
                label: line.units[at.unit + 1].joined
                  ? "Merge with next syllable"
                  : "Merge with next word",
                icon: Merge,
                run: () => restructure(mergeNext(lines, at)),
              },
            ]
          : []),
        {
          label: "Delete word",
          icon: Trash2,
          run: () => commitWord(at, ""),
        },
      ],
      ...sungByGroup(at, chosen ? group : [at]),
      [
        {
          label: "Move following words to new line",
          icon: CornerDownLeft,
          disabled: (chosen ? firstChosen : at.unit) === 0,
          run: () => restructure(breakLine(lines, at, false, group)),
        },
        {
          label: chosen
            ? "Move selected words to new line"
            : "Move this word to new line",
          icon: CornerDownLeft,
          disabled: !chosen && line.units.length < 2,
          run: () => restructure(breakLine(lines, at, true, group)),
        },
      ],
      [
        {
          label: "Background line",
          icon: Layers,
          checked: line.background,
          run: () => setLines(toggleLine(lines, at.line, "background")),
        },
        ...(sectionStart(lines, at.line) >= 0 &&
        lines[sectionStart(lines, at.line)]?.singer
          ? []
          : [
              {
                label: "Duet line",
                icon: Users,
                checked: line.opposite,
                run: () => setLines(toggleLine(lines, at.line, "opposite")),
              },
            ]),
      ],
      [
        {
          label: line.part ? "Edit section…" : "Start a section here…",
          icon: BookmarkPlus,
          run: () => editSection(at.line),
        },
      ],
      [
        {
          label: "Insert new line before",
          icon: BetweenHorizontalStart,
          run: () => {
            addBlankLine(at.line - 1);
          },
        },
        {
          label: "Insert new line after",
          icon: BetweenHorizontalEnd,
          run: () => {
            addBlankLine(at.line);
          },
        },
        {
          label: "Duplicate line",
          icon: Copy,
          run: () => restructure(duplicateLine(lines, at.line)),
        },
        {
          label: "Delete line",
          icon: Trash2,
          run: () => restructure(removeLine(lines, at.line)),
        },
      ],
    ];
  };
  const confirmReplace = (at: Cursor, choice: ReplaceChoice) => {
    const unit = lines[at.line]?.units[at.unit];
    setReplacing(null);
    if (!unit) return;
    if (!choice.replaceAll) return commitWord(at, choice.value);
    restructure(
      replaceMatching(lines, unit.text, choice.value, choice.matchCase),
    );
  };
  const confirmSplit = (
    at: Cursor & { adjust?: boolean },
    choice: SplitChoice,
  ) => {
    const unit = lines[at.line]?.units[at.unit];
    setSplitting(null);
    if (!unit) return;
    if (choice.learned) {
      const next = { ...learned, [choice.learned.key]: choice.learned.offsets };
      setLearned(next);
      writeStorage(SPLITS_KEY, JSON.stringify(next));
    }
    if (choice.automatic) record(["auto_split"]);
    if (at.adjust) {
      const first = wordBounds(lines[at.line].units, at.unit).start;
      restructure(adjustSplit(lines, at, choice.offsets));
      setCursor({ line: at.line, unit: first });
      setGroup([]);
      setSpaces([]);
      return;
    }
    restructure(
      choice.applyAll
        ? splitMatching(
            lines,
            unit.text,
            (match) =>
              cutAt(
                match.text,
                choice.automatic
                  ? fitSplitToTiming(match.text, choice.automatic, match)
                  : match.text === unit.text
                    ? choice.offsets
                    : choice.offsets.filter(
                        (at) => at < Array.from(match.text).length,
                      ),
              ),
            choice.ignoreCase,
          )
        : splitUnit(lines, at, cutAt(unit.text, choice.offsets)),
    );
  };
  const seedBlocked =
    state.lyrics && !canSeed(state.lyrics)
      ? "Unison lyrics, and Apple Music lyrics that don't come through Lyssna, can't be used as a starting point"
      : undefined;
  const seedable = here && !!state.lyrics?.lines.length && !seedBlocked;
  // A second click within a few seconds clears, so one stray click can't.
  const [clearArmed, setClearArmed] = useState(false);
  useEffect(() => {
    if (!clearArmed) return;
    const timer = window.setTimeout(() => setClearArmed(false), 3000);
    return () => window.clearTimeout(timer);
  }, [clearArmed]);
  const clearDraft = () => {
    if (!clearArmed) {
      setClearArmed(true);
      return;
    }
    setClearArmed(false);
    setPaused(false);
    // An empty draft is otherwise filled from the song's lyrics again.
    if (track) editedFor.current = track.uri;
    replaceDraft([], {
      text: "",
      metadata: undefined,
      appleOriginal: undefined,
      assist: undefined,
    });
    setCursor({ line: 0, unit: 0 });
    notify("Draft cleared. Earlier saves are still under Saves.");
  };
  const splitBackingVocals = () => {
    const next = bracketsToBackground(lines);
    if (next === lines) {
      notify("No words in brackets to move.");
      return;
    }
    setLines(next);
    notify(
      `Moved ${next.length - lines.length} bracketed ${next.length - lines.length === 1 ? "part" : "parts"} to background lines.`,
    );
  };
  // Splits made before the first download rest on speech rules alone.
  const unsure = () =>
    syllableGuide().version
      ? ""
      : " Lyssna's syllable dictionary hasn't loaded yet, so check them.";
  const splitAll = () => {
    void refreshGuide();
    const next = splitAllWords(lines, learned);
    if (next === lines) {
      notify("No words to split into syllables.");
      return;
    }
    const added =
      next.reduce((sum, line) => sum + line.units.length, 0) -
      lines.reduce((sum, line) => sum + line.units.length, 0);
    restructure(next);
    record(["auto_split"]);
    notify(
      `Split words into ${added} more ${added === 1 ? "syllable" : "syllables"}. ${MODIFIER}+Z undoes it.${unsure()}`,
    );
  };
  const fixDraftSplits = () => {
    void refreshGuide();
    const fixed = fixSplits(lines, learned);
    if (!fixed.count) {
      notify("No splits to fix.");
      return;
    }
    restructure(fixed.lines);
    notify(
      `Fixed splits in ${fixed.count} ${fixed.count === 1 ? "word" : "words"}. ${MODIFIER}+Z undoes it.${unsure()}`,
    );
  };
  const splitAllButton = (
    <>
    <button
      hidden={off("split")}
      onClick={splitAll}
      disabled={!lines.length}
      title="Split every word into syllables using its timing. Words already partly split keep their beats; very fast words and splits you saved stay as they are."
    >
      <Wand2 size={15} />
      Split all syllables
    </button>
    {showFixSplits && (
      <button
        onClick={fixDraftSplits}
        disabled={!lines.length}
        title="Correct existing syllable splits using your saved splits and the dictionary."
      >
        <Scissors size={15} />
        Fix splits
      </button>
    )}
    </>
  );
  const splitSymbols = () => {
    const next = splitJapanese(lines);
    if (next === lines) {
      notify("Every Japanese word is already split per symbol.");
      return;
    }
    restructure(next);
    notify(`Split Japanese words per symbol. ${MODIFIER}+Z undoes it.`);
  };
  const containsJapanese = useMemo(() => hasJapanese(lines), [lines]);
  const hasReadings = useMemo(() => canShowReadings(lines), [lines]);
  const savedAtText = useMemo(
    () => (savedAt ? `Saved ${savedLabel(savedAt)}` : "Not saved yet"),
    [savedAt],
  );
  const splitJapaneseButton = containsJapanese && (
    <button
      hidden={off("japanese")}
      onClick={splitSymbols}
      title="Split every Japanese word into one piece per symbol. Small kana stay with the sound before them; words with a reading stay whole."
    >
      <Languages size={15} />
      Split Japanese per symbol
    </button>
  );
  const bracketsButton = (
    <button
      hidden={off("brackets")}
      onClick={splitBackingVocals}
      disabled={!lines.length}
      title="Move words in brackets to background vocal lines. Brackets that open a line stay."
    >
      <Layers size={15} />
      Brackets to background
    </button>
  );
  const clearButton = (
    <button
      hidden={off("clearDraft")}
      className={clearArmed ? "danger" : ""}
      onClick={clearDraft}
      disabled={!lines.length && !text.trim() && !metadata}
      title="Remove every line, word and timing from this draft"
    >
      <Trash2 size={15} />
      {clearArmed ? "Click again to clear" : "Clear draft"}
    </button>
  );
  const [resettingSource, setResettingSource] = useState(false);
  const resetToSource = async () => {
    if (!track || resettingSource) return;
    if (reviewing) {
      const submitted = openedLines(reviewEdit);
      replaceDraft(submitted, { metadata: reviewEdit.metadata });
      setCursor(cursorAt(submitted, read()));
      notify(
        `Reset to the submitted lyrics. ${MODIFIER}+Z brings your edits back.`,
      );
      return;
    }
    if (!here) return;
    const uri = track.uri;
    const unchanged = watchDraft();
    const estimate = automate && automations.times;
    setResettingSource(true);
    try {
      const lyrics = await rpc<Lyrics>("source_lyrics", { track });
      if (current.current.uri !== uri) return;
      const seeded = lyrics?.lines.length
        ? fromLyrics(
            estimate ? estimateWordTimes(lyrics, track.duration_ms) : lyrics,
            { preserveSpans: true, estimated: estimate },
          )
        : [];
      if (!seeded.length) {
        notify("No source lyrics found for this song.");
        return;
      }
      if (!unchanged()) {
        notify("The draft changed while looking up source lyrics.", true);
        return;
      }
      editedFor.current = uri;
      setPaused(true);
      automateNow.current = false;
      sectionSeed.current = undefined;
      replaceDraft(seeded, {
        metadata: undefined,
        appleOriginal: lyrics.apple_original,
        assist: undefined,
      });
      keepLinkOffset(lyrics);
      setCursor(cursorAt(seeded, read()));
      notify(
        `Reset to ${lyricSourceName(lyrics.source)}. ${automate ? "Auto fetch is paused for this draft. " : ""}${MODIFIER}+Z brings your draft back.`,
      );
    } catch {
      if (current.current.uri === uri)
        notify("Couldn't load source lyrics. Try again.");
    } finally {
      setResettingSource(false);
    }
  };
  const autoFetching = automate && (placingSections || findingBeat);
  const autoFetched =
    automate && !autoFetching && !!track && fetchedSong === track.uri;
  const autoFetch = () => {
    if (!track || !here || reviewing) return;
    const asGiven = (lyrics: Lyrics) =>
      JSON.stringify(seedLines(lyrics)) === JSON.stringify(lines);
    const timed =
      seedable && state.lyrics && automations.times
        ? estimateWordTimes(state.lyrics, track.duration_ms)
        : state.lyrics;
    const lyrics =
      seedable &&
      timed &&
      state.lyrics &&
      ((!lines.length && !text.trim()) ||
        (timed !== state.lyrics && !metadata && asGiven(state.lyrics)))
        ? timed
        : undefined;
    const input = lyrics ? seedLines(lyrics) : lines;
    if (!input.length) {
      notify("Add some lyrics first, then run Auto fetch.");
      return;
    }
    setPaused(false);
    setManualSong(track.uri);
    setFetchedSong(track.uri);
    // The state above only lands after the section lookup below starts.
    automateNow.current = true;
    const next = splitDraft(input);
    if (lyrics || JSON.stringify(next) !== JSON.stringify(lines)) {
      if (lyrics) {
        replaceDraft(next, {
          appleOriginal: lyrics.apple_original,
          assist: undefined,
        });
        keepLinkOffset(lyrics);
      } else {
        setLines(next);
        setText(toText(next));
      }
      if (next !== input) record(["auto_split"]);
      if (lyrics && lyrics !== state.lyrics) notify(ESTIMATED_NOTE);
      setCursor((at) =>
        lyrics ? cursorAt(next, read()) : clampCursor(next, at),
      );
    }
    if (
      signedOut &&
      (automations.sections || automations.singers) &&
      wantsSections(next, track.artists.length)
    )
      needsSignIn();
    else void sectionQuietly(track);
  };
  const startFromLyrics = () => {
    if (!state.lyrics || !seedable) return;
    const given =
      automate && automations.times
        ? (seedLyrics ??
          estimateWordTimes(state.lyrics, track?.duration_ms ?? 0))
        : state.lyrics;
    const source = fromLyrics(given, { estimated: given !== state.lyrics });
    const seeded = prepareDraft.current(source);
    replaceDraft(seeded, {
      appleOriginal: state.lyrics.apple_original,
      assist: undefined,
    });
    if (seeded !== source) record(["auto_split"]);
    if (given !== state.lyrics) notify(ESTIMATED_NOTE);
    keepLinkOffset(state.lyrics);
    setCursor({ line: 0, unit: 0 });
    if (track) void sectionQuietly(track);
  };

  const tap = useCallback(
    (at?: number) => Math.round(read(at) + offset),
    [read, offset],
  );
  const seek = useCallback(
    (ms: number) =>
      onPlayer({
        command: "seek",
        positionMs: Math.max(0, Math.round(ms - soloShiftRef.current)),
      }),
    [onPlayer],
  );
  // Seeking on the timeline moves on from the selected words. Selected lines
  // stay, so they can be moved to the playhead once it's in place.
  const seekTimeline = useCallback(
    (ms: number) => {
      setGroup((old) => (old.length ? [] : old));
      setSpaces((old) => (old.length ? [] : old));
      seek(ms);
    },
    [seek],
  );
  // Right-clicking a word on the spectrogram plays only that word, as in
  // AMLL's tool. Seeking and pausing the player is late by its buffering,
  // so Lyssna's own output plays the word's decoded samples, cut at its
  // exact edges, at the player's volume.
  const clipAsked = useRef(0);
  const [clipping, setClipping] = useState<{
    start: number;
    end: number;
    began: number;
  } | null>(null);
  const clippingRef = useRef(clipping);
  clippingRef.current = clipping;
  const loadAudio = async (selected: File, uri: string) => {
    const request = ++audioRequest.current;
    setLoadingAudio(true);
    try {
      const file = await rpc<{ audioId: number; durationMs: number }>(
        "creator_load_audio",
        await selected.arrayBuffer(),
      );
      if (request !== audioRequest.current) {
        void rpc("creator_release_audio", { audioId: file.audioId }).catch(
          () => undefined,
        );
        return;
      }
      clipAsked.current++;
      setClipping(null);
      setLoadedAudio({ ...file, name: selected.name, uri });
    } catch (error) {
      if (request === audioRequest.current)
        notify(`Couldn't load the audio file: ${error}`, true);
    } finally {
      if (request === audioRequest.current) setLoadingAudio(false);
    }
  };
  useEffect(() => {
    if (!clipping) return;
    // The song waits where the word ends, as the playhead does.
    const done = window.setTimeout(() => {
      seek(clipping.end);
      setClipping(null);
    }, clipping.end - clipping.start);
    return () => {
      clearTimeout(done);
    };
  }, [clipping, seek]);
  const readShown = useCallback(
    (at?: number) => {
      const activeClip = clippingRef.current;
      if (activeClip) {
        const now = at ?? performance.now();
        return Math.min(
          activeClip.end,
          activeClip.start + Math.max(0, now - activeClip.began),
        );
      }
      return read(at);
    },
    [read],
  );
  const shownPosition = clipping ? clipping.start : position;
  const playingLive = isPlaying || !!clipping;
  const pausedPositionRef = useRef(shownPosition);
  if (!playingLive || clipping) pausedPositionRef.current = shownPosition;
  const staticPosition = pausedPositionRef.current;
  const rowActionsRef = useRef<CreatorRowActions>(null!);
  const playUnit = useCallback(
    (at: Cursor) => {
      const unit = lines[at.line]?.units[at.unit];
      const range =
        unit?.start !== undefined && unit.end !== undefined
          ? { start: unit.start, end: unit.end }
          : lines[at.line] && lineSpan(lines[at.line]);
      if (!track || !range || range.end <= range.start) return;
      setCursor(at);
      if (local) {
        ownPlay(range.start, range.end);
        return;
      }
      if (recordingOver && !recordedOver(range.start, range.end)) {
        notify(
          "Soloist hasn't played this part yet. Play it once and you can replay it here.",
        );
        return;
      }
      setClipping(null);
      if (state.playback.is_playing) onPlayer({ command: "pause" });
      seek(range.start);
      const asked = ++clipAsked.current;
      rpc("play_clip", {
        uri: track.uri,
        fromMs: range.start,
        toMs: range.end,
        audioId: recordingOver ? recordingId : undefined,
        volume: soloist ? Math.round(shownVolume) : undefined,
      })
        .then(() => {
          if (asked !== clipAsked.current) return;
          const began = performance.now();
          setClipping({ ...range, began });
        })
        .catch((error) => notify(`Couldn't play the word: ${error}`, true));
    },
    [
      lines,
      seek,
      track,
      state.playback.is_playing,
      onPlayer,
      notify,
      local,
      ownPlay,
      recordingOver,
      recordingId,
      recordedOver,
      soloist,
      shownVolume,
    ],
  );
  const spectrumActions = useRef({
    word: (
      _kind: "click" | "double" | "menu",
      _event: ReactMouseEvent,
      _at: Cursor,
    ) => {},
    playFrom: (_ms: number) => {},
    scrub: (_ms: number) => {},
  });
  spectrumActions.current = {
    word: (kind, event, at) => {
      if (kind === "double") {
        mergePicked(event, at);
      } else if (kind === "menu") {
        if (event.shiftKey || (group.length > 1 && inGroup(at)))
          openMenu(event, at);
        else playUnit(at);
      } else if (!clickPick(event, at)) {
        setGroup((old) => (old.length ? [] : old));
        setSpaces((old) => (old.length ? [] : old));
        setPicked((old) => (old.size ? new Set() : old));
        setCursor(at);
      }
    },
    playFrom: (ms) => {
      clipAsked.current++;
      setClipping(null);
      seekTimeline(ms);
      if (!isPlaying) onToggle();
    },
    // Paused, a seek is silent, so a moment of the song plays under it.
    scrub: (ms) => {
      const to = Math.min(ms + SCRUB_CLIP_MS, audioDuration);
      if (!track || isPlaying || clipping || to - ms < 40) return;
      if (recordingOver && !recordedOver(ms, to)) return;
      rpc("play_clip", {
        uri: track.uri,
        fromMs: ms,
        toMs: to,
        audioId: audioId ?? (recordingOver ? recordingId : undefined),
        volume: soloist || local ? Math.round(shownVolume) : undefined,
      }).catch(() => undefined);
    },
  };
  const onSpectrumWord = useCallback(
    (
      kind: "click" | "double" | "menu",
      event: ReactMouseEvent,
      at: Cursor,
    ) => spectrumActions.current.word(kind, event, at),
    [],
  );
  const onPlayFrom = useCallback(
    (ms: number) => spectrumActions.current.playFrom(ms),
    [],
  );
  const onScrub = useCallback(
    (ms: number) => spectrumActions.current.scrub(ms),
    [],
  );
  useEffect(() => {
    if (!state.playback.is_playing || local) return;
    clipAsked.current++;
    setClipping(null);
    void rpc("stop_clip").catch(() => undefined);
  }, [state.playback.is_playing, local]);
  // The creator's own player stops itself, after React's development remount.
  useEffect(
    () => () => {
      if (!ownRef.current.active) void rpc("stop_clip").catch(() => undefined);
    },
    [],
  );
  const clockRead = clock.read;
  const changeSpeed = useCallback(
    (next: number) => {
      if (recordingOver) {
        if (next === 1) {
          if (local) setSlowed(false);
          else ownSetRate(1);
          return;
        }
        if (!local && !recordedOver(clockRead())) {
          notify(
            "Soloist hasn't played this part yet. Play it at 1× once, then slow it down.",
          );
          return;
        }
        ownSetRate(next);
        setSlowed(true);
      } else if (local) ownSetRate(next);
      else if (native)
        void onSpeed(next).catch((error) => notify(String(error), true));
    },
    [
      onSpeed,
      notify,
      local,
      native,
      ownSetRate,
      recordingOver,
      recordedOver,
      clockRead,
    ],
  );
  const [speedDraft, setSpeedDraft] = useState<number | null>(null);
  const speedTimer = useRef(0);
  const slideSpeed = useCallback(
    (value: number) => {
      setSpeedDraft(value);
      clearTimeout(speedTimer.current);
      speedTimer.current = window.setTimeout(() => {
        changeSpeed(value);
        speedTimer.current = window.setTimeout(() => setSpeedDraft(null), 1000);
      }, 120);
    },
    [changeSpeed],
  );
  const handleCreatorSpeed = useCallback(
    (value: number) => slideSpeed(clampSpeed(value)),
    [slideSpeed],
  );
  useEffect(() => () => clearTimeout(speedTimer.current), []);
  const shownSpeed = speedDraft ?? rate;
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const volumeTimer = useRef(0);
  const changeVolume = (percent: number) => {
    setVolumeDraft(percent);
    clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => {
      onPlayer({ command: "volume", volume: Math.round(percent) });
      volumeTimer.current = window.setTimeout(() => setVolumeDraft(null), 1500);
    }, 80);
  };
  useEffect(() => () => clearTimeout(volumeTimer.current), []);
  const barVolume =
    volumeDraft ??
    state.playback.device.volume_percent ??
    state.settings.volume_percent ??
    70;

  const [keys, setKeys] = useState<KeyMap>(loadKeys);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const [editingKeys, setEditingKeys] = useState(false);
  // The list holds still during the walkthrough so its highlights stay put.
  const touringRef = useRef(touring);
  touringRef.current = touring;
  const changeKeys = useCallback((next: KeyMap) => {
    setKeys(next);
    saveKeys(next);
  }, []);
  // Drafts already save on every edit; Ctrl+S keeps a version now and
  // confirms it.
  const saveNow = useRef(() => {});
  saveNow.current = () => {
    if (!current.current.uri || !savedAt) return;
    snapshot(true);
    setSavedAt(Date.now());
  };
  const stateRef = useRef({ lines, cursor });
  stateRef.current = { lines, cursor };
  const wordField = useRef<HTMLInputElement>(null);
  const editable = !textMode && lines.length > 0 && !previewing;
  const copiedLines = useRef<{ text: string; lines: CreatorLine[] }>(undefined);
  const insertCopiedLines = (
    after: number,
    copies: CreatorLine[],
    unit = 0,
    keepSections = true,
  ) => {
    const next = insertLineCopies(
      stateRef.current.lines,
      after,
      copies,
      keepSections,
    );
    setLines(next);
    setCursor(clampCursor(next, { line: after + 1, unit }));
    setGroup([]);
    setSpaces([]);
  };
  const insertCopiesRef = useRef(insertCopiedLines);
  insertCopiesRef.current = insertCopiedLines;
  // Once typing begins in a field, its own undo owns Ctrl+Z, even if an undo
  // brings back the value it started with.
  const typedIn = useRef<HTMLInputElement>(undefined);
  useEffect(() => {
    const remember = (event: Event) => {
      if (isTextInput(event.target) && event.target.closest(".ttml-creator"))
        typedIn.current = event.target;
    };
    const forget = (event: FocusEvent) => {
      const box = event.target as Element;
      // Clicking Pause leaves the box before the song stops, and the next
      // line must not pull the list away in between.
      if (
        typedIn.current === box ||
        box.matches(".ttml-chip-edit, .ttml-inline-word")
      )
        scrolledAt.current = Date.now();
      if (typedIn.current === box) typedIn.current = undefined;
    };
    document.addEventListener("input", remember, true);
    document.addEventListener("focusout", forget, true);
    return () => {
      document.removeEventListener("input", remember, true);
      document.removeEventListener("focusout", forget, true);
    };
  }, []);
  useEffect(() => {
    if (!editable) return;
    const usable = (target: EventTarget | null) =>
      target instanceof Element &&
      !target.closest(
        "input, textarea, select, [contenteditable=true], .lyrics-settings-backdrop, .review-panel",
      ) &&
      !document.querySelector(KEY_BLOCKERS);
    const destination = () => {
      const last = pickedFrom.current;
      const index = pickedRef.current.has(last)
        ? last
        : stateRef.current.cursor.line;
      return stateRef.current.lines[index] ? index : undefined;
    };
    const onPaste = (event: ClipboardEvent) => {
      if (!usable(event.target)) return;
      const text = event.clipboardData
        ?.getData("text/plain")
        .replace(/\r\n?/g, "\n");
      if (!text) return;
      const copied = copiedLines.current;
      const copies =
        copied?.text === text
          ? copied.lines
          : parseText(text, { bareSections: true });
      const after = destination();
      if (after === undefined || !copies.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      insertCopiesRef.current(after, copies);
    };
    window.addEventListener("paste", onPaste, true);
    return () => window.removeEventListener("paste", onPaste, true);
  }, [editable]);
  useEffect(() => {
    if (!editable || askingAutomation || readStorage(TOUR_KEY)) return;
    // Seen once is enough, even if the walkthrough is never finished.
    writeStorage(TOUR_KEY, "1");
    setTouring(true);
  }, [editable, askingAutomation]);
  const endTour = useCallback(() => {
    setTouring(false);
    writeStorage(TOUR_KEY, "1");
  }, []);
  const selectedLine = lines[cursor.line];
  const selectedUnit = selectedLine?.units[cursor.unit];
  // Enter keeps an edit and Escape drops it; either way the keys go back
  // to timing.
  const leaveField = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape")
      event.currentTarget.value = event.currentTarget.defaultValue;
    event.currentTarget.blur();
  };
  // A draft just cleared has no other shortcuts, but can be brought back.
  const cleared = !textMode && !lines.length && !previewing;
  useEffect(() => {
    if (!cleared) return;
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (
        (key !== "z" && key !== "y") ||
        !(IS_MAC ? event.metaKey : event.ctrlKey) ||
        event.altKey ||
        isTextInput(event.target) ||
        document.querySelector(`${KEY_BLOCKERS}, .lyrics-settings-backdrop`)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      (key === "y" || event.shiftKey ? redo : undo)();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cleared, undo, redo]);
  useEffect(() => {
    if (!editable) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (document.querySelector(KEY_BLOCKERS)) return;
      if (
        (IS_MAC ? event.metaKey : event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        event.stopPropagation();
        saveNow.current();
        return;
      }
      const historyKey = event.key.toLowerCase();
      if (
        (historyKey === "z" || historyKey === "y") &&
        (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) &&
        !event.altKey &&
        target?.closest("input, select") &&
        !target.closest(
          "textarea, [contenteditable=true], .lyrics-settings-backdrop, .review-panel",
        ) &&
        (!isTextInput(target) ||
          (typedIn.current !== target &&
            target.value === target.defaultValue &&
            !!target.closest(".ttml-creator")))
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (isTextInput(target)) target.blur();
        (historyKey === "y" || event.shiftKey ? redo : undo)();
        return;
      }
      // Shortcuts take Cmd on macOS, where Ctrl is no modifier of ours.
      if (
        target?.closest("input, textarea, select, [contenteditable=true]") ||
        event.altKey ||
        (IS_MAC ? event.ctrlKey : event.metaKey)
      )
        return;
      const { lines, cursor } = stateRef.current;
      const ctrl = IS_MAC ? event.metaKey : event.ctrlKey;
      const key = event.key.toLowerCase();
      const erase = event.key === "Delete" || event.key === "Backspace";
      const words = groupRef.current,
        gaps = spacesRef.current;
      const linesPicked = pickedRef.current.size > 0 && !words.length;
      let handled = true;
      if (ctrl && key === "z") (event.shiftKey ? redo : undo)();
      else if (ctrl && key === "y") redo();
      else if (
        (ctrl && erase) ||
        (!ctrl && event.key === "Delete" && !linesPicked)
      ) {
        const next =
          words.length || gaps.length
            ? deletePicked(lines, words, gaps)
            : editUnit(lines, cursor, "");
        setLines(next);
        setCursor(clampCursor(next, cursor));
        setGroup([]);
        setSpaces([]);
      } else if (ctrl && key === "e") {
        if (writingRef.current) setInline(cursor);
        else wordField.current?.focus();
      } else if (ctrl && key === "a") {
        setSpaces([]);
        setGroup([]);
        setPicked(new Set(lines.map((_, index) => index)));
      } else if (ctrl && key === "d") {
        const indexes = selectedLineIndexes(
          lines,
          pickedRef.current,
          cursor.line,
        );
        const after = indexes.at(-1);
        if (after === undefined) handled = false;
        else
          insertCopiedLines(
            after,
            indexes.map((index) => lines[index]),
            indexes[0] === cursor.line ? cursor.unit : 0,
            false,
          );
      } else if (ctrl && key === "c" && !event.shiftKey) {
        const selected = selectedLineIndexes(
          lines,
          pickedRef.current,
          cursor.line,
        ).map((index) => lines[index]);
        const text = selected.map(lineWords).join("\n");
        if (window.getSelection()?.toString() || !text) handled = false;
        else {
          copiedLines.current = { text, lines: selected };
          void navigator.clipboard.writeText(text).then(
            () => notify("Lyrics copied."),
            () => notify("Lyrics copied within the TTML Creator."),
          );
        }
      } else if (ctrl) handled = false;
      else if (erase && linesPicked) {
        const next = removeLines(lines, pickedRef.current);
        setLines(next);
        setCursor(clampCursor(next, cursor));
        setPicked(new Set());
      } else if (writingRef.current && erase) {
        const next =
          words.length || gaps.length
            ? deletePicked(lines, words, gaps)
            : editUnit(lines, cursor, "");
        setLines(next);
        setCursor(clampCursor(next, cursor));
        setGroup([]);
        setSpaces([]);
      } else if (event.key === "F2") {
        if (writingRef.current) setInline(cursor);
        else wordField.current?.focus();
      } else if (event.key === "Enter") {
        // Enter on a focused button presses it.
        if (target?.closest("button, a")) handled = false;
        else if (writingRef.current && lines[cursor.line]?.units[cursor.unit])
          setInline(cursor);
        else {
          setLines(insertBlankLine(lines, cursor.line));
          setCursor({ line: cursor.line + 1, unit: 0 });
          setFocusLine(cursor.line + 1);
        }
      } else if (event.key === "Escape") {
        setGroup((old) => (old.length ? [] : old));
        setSpaces((old) => (old.length ? [] : old));
        setPicked((old) => (old.size ? new Set() : old));
      } else if (event.key === "ArrowLeft" && event.shiftKey)
        seek(read() - 3000);
      else if (event.key === "ArrowRight" && event.shiftKey)
        seek(read() + 3000);
      else if (!showSync && !event.key.startsWith("Arrow")) handled = false;
      else {
        const line = lines[cursor.line];
        const rtl = !!line && creatorDirection(line) === "rtl";
        const arrows: Record<string, KeyAction> = {
          ArrowLeft: rtl ? "following" : "previous",
          ArrowRight: rtl ? "previous" : "following",
          ArrowUp: "lineUp",
          ArrowDown: "lineDown",
          Backspace: "clear",
        };
        const action = arrows[event.key] ?? actionFor(keysRef.current, key);
        const timing = ["start", "next", "end"].includes(action ?? "");
        const byLine = showSync && lineSync;
        const stepped = (step: 1 | -1) =>
          (byLine
            ? adjacentLine(lines, cursor, step)
            : step > 0
              ? nextCursor(lines, cursor)
              : previousCursor(lines, cursor)) ?? cursor;
        if (
          action &&
          [
            "previous",
            "following",
            "lineUp",
            "lineDown",
            "jumpBack",
            "jumpForward",
          ].includes(action)
        )
          timedTo.current = null;
        if (action === "previous")
          setCursor(stepped(-1));
        else if (action === "following")
          setCursor(stepped(1));
        else if (action === "lineUp")
          setCursor(clampCursor(lines, { line: cursor.line - 1, unit: 0 }));
        else if (action === "lineDown")
          setCursor(clampCursor(lines, { line: cursor.line + 1, unit: 0 }));
        else if (action === "normalSpeed") changeSpeed(1);
        else if (action === "slower") changeSpeed(clampSpeed(rate - 0.05));
        else if (action === "faster") changeSpeed(clampSpeed(rate + 0.05));
        else if (!action || !here || !lines.length) handled = false;
        else if (action === "jumpBack" || action === "jumpForward") {
          const to = stepped(action === "jumpBack" ? -1 : 1);
          setCursor(to);
          const start = byLine
            ? lines[to.line] && lineSpan(lines[to.line])?.start
            : lines[to.line]?.units[to.unit]?.start;
          if (start !== undefined) seek(start);
        } else if (event.repeat && timing) handled = true;
        else if (timing) {
          const raw = tap(event.timeStamp);
          const flowing =
            timedTo.current?.line === cursor.line &&
            timedTo.current.unit === cursor.unit;
          const at =
            flowing && !byLine ? timingCursor(lines, cursor, raw) : cursor;
          let snapped =
            assistance.mode === "beat" && beat && !event.shiftKey
              ? snapTime(beat, divide, raw, heard, audioDuration)
              : undefined;
          const started = byLine
            ? lines[at.line]?.lineTiming?.start
            : lines[at.line]?.units[at.unit]?.start;
          // Snapping an end back onto its own start would leave no word.
          if (
            action !== "start" &&
            snapped !== undefined &&
            started !== undefined &&
            snapped <= started
          )
            snapped = undefined;
          const time = snapped ?? raw;
          if (byLine) {
            const line = lines[at.line];
            const result = markLine(
              lines,
              at,
              action as "start" | "next" | "end",
              Math.max(0, Math.min(time, audioDuration || Infinity)),
            );
            if (result.lines !== lines) {
              setLines(result.lines, undefined, at);
              setCursor(result.cursor);
              timedTo.current = result.cursor;
            } else if (line && hasWordTiming(line))
              notify(
                "This line has word times. Switch to Word, or clear its timing first.",
              );
            else if (line?.units.length)
              notify(
                started === undefined
                  ? "Start this line first."
                  : "End the line after its start.",
              );
          } else if (action === "start") {
            setLines(
              markStart(
                lines,
                at,
                time,
                predictAfterPause && snapped === undefined,
              ),
              undefined,
              at,
            );
            if (at !== cursor) setCursor(at);
            timedTo.current = at;
          } else {
            const result = (action === "next" ? markNext : markEnd)(
              lines,
              at,
              time,
            );
            setLines(result.lines, undefined, at);
            setCursor(result.cursor);
            timedTo.current = result.cursor;
          }
        } else if (action === "replay") {
          const line = lines[cursor.line];
          const before = lines[cursor.line - 1];
          const from =
            (line && lineSpan(line)?.start) ??
            (before && lineSpan(before)?.end) ??
            read();
          seek(from - 2000);
        } else if (action === "clear") {
          if (byLine && lines[cursor.line] && hasWordTiming(lines[cursor.line]))
            notify("Switch to Word to clear word times.");
          else
            setLines(
              byLine
                ? clearLines(lines, new Set([cursor.line]))
                : clearTiming(lines, cursor),
              undefined,
              cursor,
            );
        }
        else handled = false;
      }
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    editable,
    showSync,
    lineSync,
    here,
    tap,
    read,
    seek,
    undo,
    redo,
    setLines,
    changeSpeed,
    predictAfterPause,
    rate,
    assistance.mode,
    beat,
    divide,
    heard,
    audioDuration,
  ]);

  const list = useRef<HTMLDivElement | null>(null);
  // Editing as text takes the list away and brings back a new one.
  const [listed, setListed] = useState<HTMLDivElement | null>(null);
  const attachList = useCallback((element: HTMLDivElement | null) => {
    list.current = element;
    setListed(element);
  }, []);
  // The creator redraws every frame while the song plays. A long draft
  // draws only the lines near the view; the rest hold their last height.
  const windowed = lines.length >= WINDOW_FROM;
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set());
  const heights = useRef(new Map<number, number>());
  const watcher = useRef<IntersectionObserver | null>(null);
  useEffect(() => {
    if (!windowed || !listed) return;
    const seen = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          if (!element.isConnected) {
            observer.unobserve(element);
            continue;
          }
          const index = Number(element.dataset.line);
          if (!element.classList.contains("ttml-line-slot"))
            heights.current.set(index, entry.boundingClientRect.height);
          if (entry.isIntersecting === seen.has(index)) continue;
          // Taking the line away would drop what's typed in it.
          if (!entry.isIntersecting && holdsTyping(element)) continue;
          changed = true;
          if (entry.isIntersecting) seen.add(index);
          else seen.delete(index);
        }
        if (changed) setNear(new Set(seen));
      },
      { root: listed, rootMargin: "800px 0px" },
    );
    watcher.current = observer;
    listed
      .querySelectorAll<HTMLElement>("[data-line]")
      .forEach((element) => observer.observe(element));
    return () => {
      observer.disconnect();
      watcher.current = null;
    };
  }, [windowed, listed]);
  const watchLine = useCallback((element: HTMLElement | null) => {
    if (element) watcher.current?.observe(element);
  }, []);
  const glide = useRef(0);
  const reduceMotion = !!state.settings.reduce_motion;
  const centre = useCallback(
    (index: number, instant = false) => {
      const container = list.current;
      const line = container?.querySelector<HTMLElement>(
        `[data-line="${index}"]`,
      );
      if (!container || !line) return;
      cancelAnimationFrame(glide.current);
      const box = container.getBoundingClientRect();
      const row = line.getBoundingClientRect();
      const from = container.scrollTop;
      const to = Math.max(
        0,
        Math.min(
          container.scrollHeight - container.clientHeight,
          from + row.top - box.top - (box.height - row.height) / 2,
        ),
      );
      if (instant || reduceMotion || Math.abs(to - from) < 1) {
        container.scrollTop = to;
        return;
      }
      const start = performance.now();
      const step = (time: number) => {
        const t = Math.min(1, (time - start) / GLIDE_MS);
        const eased = 1 - Math.pow(1 - t, 3);
        container.scrollTop = from + (to - from) * eased;
        if (t < 1) glide.current = requestAnimationFrame(step);
      };
      glide.current = requestAnimationFrame(step);
    },
    [reduceMotion],
  );
  useEffect(() => () => cancelAnimationFrame(glide.current), []);
  // A line picked with the mouse is already in view; scrolling it to the
  // middle would move the word away from the pointer.
  const clickedLine = useRef(false);
  useEffect(() => {
    if (clickedLine.current) {
      clickedLine.current = false;
      return;
    }
    if (touringRef.current) return;
    centre(cursor.line);
  }, [cursor.line, centre]);

  const shownWord = useRef<(Cursor & { start: number; end: number }) | null>(
    null,
  );
  const liveWord = useMemo(() => {
    let next: (Cursor & { start: number; end: number }) | null = null;
    lines.forEach((line, lineIndex) =>
      line.units.forEach((unit, unitIndex) => {
        if (
          unit.start !== undefined &&
          unit.end !== undefined &&
          litPosition >= unit.start &&
          litPosition < unit.end
        )
          next = {
            line: lineIndex,
            unit: unitIndex,
            start: unit.start,
            end: unit.end,
          };
      }),
    );
    const shown = shownWord.current;
    const found = next as (Cursor & { start: number; end: number }) | null;
    // The clock can step back a few ms; only a real seek lights an earlier word.
    // Once the playhead passes the shown word's end, an overlapping line's
    // earlier word must take over or the old word stays lit.
    if (
      shown &&
      found &&
      found.start < shown.start &&
      litPosition > shown.start - 250 &&
      litPosition < shown.end
    )
      return shown;
    shownWord.current = found;
    return found;
  }, [lines, litPosition]);
  // Overlapping lines, like a second singer or background vocals, sing
  // together, so every word under the playhead lights up.
  const liveWords = useMemo(
    () => singingAt(lines, litPosition),
    [lines, litPosition],
  );
  const [peaks, setPeaks] = useState<{
    key?: string;
    source: string;
    values: Uint8Array;
  } | null>(null);
  const shownAudioId = audioId ?? recordingId;
  const waveformKey =
    shownAudioId === undefined ? trackUri : `file:${shownAudioId}`;
  // A growing recording reloads its waveform as more of it is heard.
  const waveformSource =
    audioId === undefined && recordingOver
      ? `${waveformKey}@${coverage?.revision ?? 0}`
      : waveformKey;
  const [spectrogram, setSpectrogram] = useState(
    () => readStorage(SPECTROGRAM_KEY) === "1",
  );
  const showSpectrogram = (on: boolean) => {
    setSpectrogram(on);
    writeStorage(SPECTROGRAM_KEY, on ? "1" : null);
  };
  useEffect(() => {
    if (
      !playbar?.wave ||
      !trackUri ||
      !waveformSource ||
      awaitingRecording ||
      peaks?.source === waveformSource
    )
      return;
    let current = true;
    let retry: number | undefined;
    const load = (attempt: number) =>
      rpc<number[]>("track_waveform", {
        uri: trackUri,
        audioId: shownAudioId,
        buckets: 2400,
      })
        .then(
          (values) =>
            current &&
            Array.isArray(values) &&
            setPeaks({
              key: waveformKey,
              source: waveformSource,
              values: Uint8Array.from(values),
            }),
        )
        .catch(() => {
          // A dropped download at the start of a track fails the decode once.
          if (current && attempt < 4)
            retry = window.setTimeout(
              () => load(attempt + 1),
              1500 * 2 ** attempt,
            );
        });
    load(0);
    return () => {
      current = false;
      window.clearTimeout(retry);
    };
  }, [
    playbar?.wave,
    trackUri,
    shownAudioId,
    waveformKey,
    waveformSource,
    awaitingRecording,
    peaks?.source,
  ]);
  const spectral = spectrogram && !!track && !awaitingRecording;
  const wantsBeat =
    automate &&
    autoBpm &&
    here &&
    !awaitingRecording &&
    !ownBeat &&
    beatEdited !== beatUri &&
    foundBeat?.uri !== beatUri;
  useEffect(() => {
    if (!wantsBeat || !beatUri) return;
    let stale = false;
    setFindingBeat(true);
    void findTempos(beatUri, shownAudioId)
      .then(({ candidates }) => {
        const found = tidyBeat(candidates[0]);
        if (!stale && found) setFoundBeat({ uri: beatUri, beat: found });
      })
      .catch(() => {})
      .finally(() => {
        if (!stale) setFindingBeat(false);
      });
    return () => {
      stale = true;
      setFindingBeat(false);
    };
  }, [wantsBeat, beatUri, shownAudioId]);
  const barSpans = useMemo(
    () =>
      lines.flatMap((line, index) => {
        if (index !== cursor.line && !picked.has(index)) return [];
        const span = lineSpan(line);
        return span ? [{ ...span, current: true }] : [];
      }),
    [lines, cursor.line, picked],
  );
  const { playingLine, followLine } = useMemo(() => {
    let found = -1;
    let lead = -1;
    let leadStart = -Infinity;
    lines.forEach((line, index) => {
      const span = lineSpan(line);
      if (!span || span.start > litPosition) return;
      found = index;
      if (!line.background && span.start >= leadStart) {
        lead = index;
        leadStart = span.start;
      }
    });
    // Follow the newest lead line through gaps and overlaps, even while an
    // older or background line is still being sung.
    return { playingLine: found, followLine: lead >= 0 ? lead : found };
  }, [lines, litPosition]);
  // Clicking a line in the preview seeks there, so coming back from it
  // picks up at the line and word the song is on.
  const selectPlaying = () => {
    if (playingLine >= 0) setCursor(cursorAt(lines, read()));
  };
  const scrolledAt = useRef(0);
  const typingInCreator = () => {
    const box = document.activeElement;
    return (
      (box instanceof HTMLTextAreaElement ||
        (box instanceof HTMLInputElement &&
          /^(text|search|number|)$/.test(box.type))) &&
      !!box.closest(".ttml-creator")
    );
  };
  // Playback doesn't pull the list away from words being worked on.
  const working =
    inline !== null ||
    menu !== null ||
    splitting !== null ||
    replacing !== null ||
    picked.size > 0 ||
    group.length > 0 ||
    spaces.length > 0 ||
    drag !== null;
  const workingRef = useRef(working);
  workingRef.current = working;
  // A double-click replays from just before a word, which can start in the
  // line above; the view stays put until playback reaches the word's line.
  const holdLine = useRef<number | null>(null);
  // The Genius review panel holds the view still while it's open, so the
  // lines it points at stay put; following picks up 3s after it closes.
  const geniusPanel = !!review;
  const geniusPanelRef = useRef(geniusPanel);
  geniusPanelRef.current = geniusPanel;
  const following = useRef({ followLine, isPlaying });
  following.current = { followLine, isPlaying };
  const geniusPanelWas = useRef(false);
  useEffect(() => {
    if (geniusPanel) {
      geniusPanelWas.current = true;
      return;
    }
    if (!geniusPanelWas.current) return;
    geniusPanelWas.current = false;
    const timer = window.setTimeout(() => {
      const { followLine, isPlaying } = following.current;
      if (
        isPlaying &&
        followLine >= 0 &&
        !geniusPanelRef.current &&
        !workingRef.current &&
        !typingInCreator()
      )
        centre(followLine);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [geniusPanel, centre]);
  useEffect(() => {
    if (
      followLine < 0 ||
      touringRef.current ||
      !isPlaying ||
      workingRef.current ||
      geniusPanelRef.current ||
      typingInCreator() ||
      Date.now() - scrolledAt.current < 3000
    )
      return;
    if (holdLine.current !== null) {
      if (followLine < holdLine.current) return;
      holdLine.current = null;
    }
    centre(followLine);
  }, [followLine, isPlaying, centre]);
  const toured = useRef(false);
  useEffect(() => {
    if (touring) {
      toured.current = true;
      return;
    }
    if (!toured.current) return;
    toured.current = false;
    centre(isPlaying && followLine >= 0 ? followLine : cursor.line);
    // Only the walkthrough closing moves the list here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touring]);

  const issues = useMemo(() => problems(lines, lineSync), [lines, lineSync]);
  const { done, total, lineTimed, linesDone, linesTotal } = useMemo(
    () => progress(lines),
    [lines],
  );
  const toggleBeatSnap = useCallback(
    (on: boolean) =>
      setAssistance({ ...assistance, mode: on ? "beat" : "off" }),
    [assistance, setAssistance],
  );
  const [release, setRelease] = useState<{
    uri: string;
    entries: MetaEntry[];
  }>();
  useEffect(() => {
    if (!trackUri?.startsWith("spotify:track:")) return;
    let active = true;
    rpc<MetaEntry[] | null>("release_fields", { uri: trackUri })
      .then((entries) => {
        if (active && entries?.length) setRelease({ uri: trackUri, entries });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [trackUri]);
  const reviewingDraft = !!reviewEdit;
  const entries = useMemo(() => {
    if (!track) return metadata ?? [];
    const own = metadata
      ? withSongwriters(metadata, meta(track))
      : defaultMetadata(meta(track), loadAuthor());
    // A submission keeps only the details its sender gave it.
    return release?.uri === track.uri && !reviewingDraft
      ? withRelease(own, release.entries)
      : own;
  }, [metadata, track, release, reviewingDraft]);
  useEffect(() => {
    if (track) showLive(track.uri, coloured, songwriterNames(entries));
  }, [track, coloured, entries]);
  const ttml = (draft = lines) =>
    track ? toTtml(withSuggestions(draft), meta(track), entries) : "";
  const uploadBlock = youtubeMusicUploadBlock(
    playing?.uri === track?.uri && playing?.ytm_video_type ? playing : track,
  );

  const openedTrack = useRef(track?.uri);
  openedTrack.current = track?.uri;
  const pendingReview = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.request,
  );
  useEffect(() => reviewEditor.onDecided(dropReview), []);
  useEffect(() => {
    if (!pendingReview) return;
    if (playing?.uri !== pendingReview.uri)
      onPlayer({ command: "play", uri: pendingReview.uri });
    const timeout = window.setTimeout(
      () => {
        if (reviewEditor.request() !== pendingReview) return;
        reviewEditor.cancel(pendingReview);
        notify("Couldn't open the submission. Try playing it again.", true);
      },
      (__LYSSNA_WEB__ ? 600 : 12) * 1000,
    );
    return () => window.clearTimeout(timeout);
  }, [pendingReview]);
  // A submission opens once its song plays, so the editor holds that song;
  // after the song's own draft loads, its lines give way to the submission's.
  useEffect(() => {
    const open: ReviewOpen | undefined = pendingReview;
    if (!open || playing?.uri !== open.uri) return;
    if (track?.uri !== open.uri) {
      setTrack(playing);
      return;
    }
    reviewEditor.cancel(open);
    const ready = (message: string) => {
      if (open.positionMs !== undefined)
        seek(open.positionMs + (open.offsetMs ?? 0));
      notify(message);
    };
    const edit = draftNow.current.review;
    if (
      edit?.id === open.submission.id &&
      edit.uri === open.uri &&
      edit.revision !== undefined &&
      edit.revision === open.submission.head_revision_id &&
      (edit.offsetMs ?? 0) === (open.offsetMs ?? 0)
    ) {
      ready(`Back to your edits of ${open.submission.song_title}.`);
      return;
    }
    void onParse("review.ttml", open.ttml, track.duration_ms)
      .then(async (lyrics) => {
        const canonical = fromLyrics(lyrics, { preserveSpans: true });
        const loaded = open.offsetMs
          ? shiftLines(
              canonical,
              new Set(canonical.keys()),
              open.offsetMs,
              false,
            )
          : canonical;
        const colors = await submissionPalette(
          open.uri,
          headingVoices(loaded),
          voicePalette(loaded),
        );
        if (openedTrack.current !== open.uri) return;
        const metadata = defaultMetadata(meta(track));
        if (
          lyrics.songwriters?.length &&
          !metadata.some((entry) => entry.key === "songwriters")
        )
          metadata.push({ key: "songwriters", values: lyrics.songwriters });
        const review: ReviewEdit = {
          id: open.submission.id,
          revision: open.submission.head_revision_id,
          own: open.own,
          uri: open.uri,
          isrc: open.isrc,
          spotifyUri: open.spotifyUri,
          offsetMs: open.offsetMs,
          sent: joinHyphenated(loaded),
          colors: [...colors],
          metadata,
        };
        replaceDraft(openedLines(review), {
          metadata,
          appleOriginal: undefined,
          assist: undefined,
          review,
        });
        setCursor({ line: 0, unit: 0 });
        ready(
          open.own
            ? `Opened your ${open.submission.song_title} submission. ${MODIFIER}+Z goes back to your draft.`
            : `Opened ${open.submission.song_title} for review. ${MODIFIER}+Z goes back to your draft.`,
        );
      })
      .catch((error) =>
        notify(`Couldn't open the submission: ${String(error)}`, true),
      );
  }, [pendingReview, playing, track]);
  const renderReviewTtml = (draft: CreatorLine[], details = entries) => {
    if (!reviewEdit || !track || track.uri !== reviewEdit.uri) return undefined;
    const canonical = reviewEdit.offsetMs
      ? shiftLines(draft, new Set(draft.keys()), -reviewEdit.offsetMs)
      : draft;
    return toTtml(canonical, { ...meta(track), spotifyId: undefined }, details);
  };
  const reviewTtml = useMemo(
    () => renderReviewTtml(coloured),
    [reviewEdit, track, coloured, entries],
  );
  // What the editor makes of the submission untouched, to tell real fixes apart.
  useEffect(() => {
    if (
      reviewEdit &&
      reviewEdit.baseline === undefined &&
      reviewTtml !== undefined
    )
      setReviewEdit({
        ...reviewEdit,
        baseline: renderReviewTtml(
          reviewEdit.sent,
          reviewEdit.metadata && track
            ? withSongwriters(reviewEdit.metadata, meta(track))
            : entries,
        ),
      });
  }, [reviewEdit, reviewTtml]);
  const openedReviewLines = useMemo(
    () => (reviewEdit ? openedLines(reviewEdit) : undefined),
    [reviewEdit],
  );
  const reviewEdited = useMemo(
    () =>
      !!reviewEdit &&
      (!sameLines(lines, openedReviewLines!) ||
        JSON.stringify(metadata) !== JSON.stringify(reviewEdit.metadata)),
    [reviewEdit, openedReviewLines, lines, metadata],
  );
  /** The lyrics on screen are now what the submission holds. */
  const keepReview = (id: string, revision?: string) => {
    const update = (edit?: ReviewEdit) =>
      edit && edit.id === reviewEdit?.id
        ? {
            ...edit,
            id,
            revision,
            sent: lines,
            colors: undefined,
            metadata,
            baseline: reviewTtml,
          }
        : edit;
    setReviewEdit(update);
    for (const step of [...history.current.past, ...history.current.future])
      if (step.draft)
        step.draft = { ...step.draft, review: update(step.draft.review) };
  };
  const saveReview = useRef(async () => "");
  saveReview.current = async () => {
    if (!track || !reviewEdit || reviewTtml === undefined)
      throw new Error("Play the submission's song to save your corrections.");
    if (uploadBlock) throw new Error(uploadBlock);
    const draft = automations.sections
      ? await sectionsForUpload(lines, track, automations.singers)
      : lines;
    const upload = renderReviewTtml(withSuggestions(draft)) ?? reviewTtml;
    const result = await saveReviewTtml(
      reviewEdit.id,
      upload,
      reviewEdit.revision,
      assistReport(draftNow.current.assist, draft, upload),
    );
    if (result.status !== "pending" || !result.head_revision_id)
      throw new Error("Lyssna didn't confirm your corrections.");
    keepReview(reviewEdit.id, result.head_revision_id);
    return result.head_revision_id;
  };
  useEffect(() => {
    reviewEditor.publish(
      reviewEdit?.baseline !== undefined && reviewTtml !== undefined
        ? {
            id: reviewEdit.id,
            changed: reviewTtml !== reviewEdit.baseline,
            edited: reviewEdited && reviewTtml !== reviewEdit.baseline,
            uploadBlock,
            checkUpload: async () => {
              if (uploadBlock) throw new Error(uploadBlock);
              if (reviewEdit.uri.startsWith("ytm:track:"))
                await rpc("lyssna_check_submission_track", {
                  uri: reviewEdit.uri,
                });
            },
            save: () => saveReview.current(),
          }
        : undefined,
    );
  }, [reviewEdit, reviewTtml, reviewEdited, uploadBlock]);
  useEffect(() => () => reviewEditor.publish(), []);
  const reviewButton = reviewer && onReview && (
    <button onClick={onReview} title="Review submissions">
      <ClipboardCheck size={15} />
      <span className="ttml-label">Review</span>
    </button>
  );
  const [editingMeta, setEditingMeta] = useState(false);
  const changeMetadata = (next: MetaEntry[]) => {
    setMetadata(next);
    const author = next.filter(
      (entry) =>
        AUTHOR_KEYS.includes(entry.key) &&
        entry.values.some((value) => value.trim()),
    );
    // Clearing one song's fields keeps the author for the next song.
    if (author.length) writeStorage(AUTHOR_KEY, JSON.stringify(author));
  };

  const [exporting, setExporting] = useState(false);
  const download = (format: ExportFormat | "ttml" = "ttml") => {
    if (!track) return;
    setExporting(false);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([format === "ttml" ? ttml() : exportLyrics(format, lines)], {
        type: format === "ttml" ? "application/ttml+xml" : "text/plain",
      }),
    );
    link.download = fileName(meta(track)).replace(/\.ttml$/, `.${format}`);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  const importFile = async (file: File) => {
    if (file.size > 2_000_000) return notify("Lyric file exceeds 2 MB", true);
    const format = formatOf(file.name);
    const unchanged = watchDraft();
    try {
      const source = await file.text();
      let parsed = (WORD_FORMATS as readonly string[]).includes(format)
        ? parseWordFormat(format as WordFormat, source)
        : fromLyrics(
            await onParse(file.name, source, track?.duration_ms ?? 0),
            { preserveSpans: /\.(ttml|xml)$/i.test(file.name) },
          );
      if (!parsed.length)
        return notify(`No lyrics found in ${file.name}.`, true);
      if (!unchanged())
        return notify(
          "The draft changed while the file was loading. Import it again.",
          true,
        );
      const unsplit = parsed;
      if (!lines.length) parsed = prepareDraft.current(parsed);
      replaceDraft(parsed, { appleOriginal: undefined, assist: undefined });
      if (parsed !== unsplit) record(["auto_split"]);
      setCursor({ line: 0, unit: 0 });
      notify(
        `Imported ${parsed.length} line${parsed.length === 1 ? "" : "s"} from ${file.name}. ${MODIFIER}+Z undoes it.`,
      );
    } catch (error) {
      notify(`Couldn't read ${file.name}: ${String(error)}`, true);
    }
  };
  // A lyric file dropped anywhere while the creator is open belongs in the
  // creator, not in the song's saved lyrics, where the app sends drops.
  const importRef = useRef(importFile);
  importRef.current = importFile;
  useEffect(() => {
    const carriesFile = (event: DragEvent) =>
      !!event.dataTransfer?.types.includes("Files");
    const over = (event: DragEvent) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const drop = (event: DragEvent) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const file = event.dataTransfer?.files[0];
      if (file) void importRef.current(file);
    };
    window.addEventListener("dragover", over, true);
    window.addEventListener("drop", drop, true);
    return () => {
      window.removeEventListener("dragover", over, true);
      window.removeEventListener("drop", drop, true);
    };
  }, []);
  const importPicker = useRef<HTMLInputElement>(null);
  const pickImport = () => importPicker.current?.click();
  const importInput = (
    <input
      ref={importPicker}
      type="file"
      hidden
      accept=".ttml,.xml,.lrc,.qrc,.yrc,.lys,.eslrc"
      aria-label="Lyric file to import"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void importFile(file);
      }}
    />
  );
  const copy = () =>
    void navigator.clipboard.writeText(ttml()).then(
      () => notify("TTML copied."),
      () => notify("Couldn't copy the TTML.", true),
    );
  const apply = () => {
    if (!track || !here) return;
    void onApply(fileName(meta(track)), ttml());
  };
  const [submitting, setSubmitting] = useState(false);
  // A local file goes to Lyssna under its recording's ISRC, from its tag, a
  // search by title, artist and length, or a match made here by hand.
  const [localIsrc, setLocalIsrc] = useState<string | null>(null);
  const [isrcInput, setIsrcInput] = useState("");
  const [matching, setMatching] = useState(false);
  useEffect(() => {
    setLocalIsrc(null);
    if (!track?.is_local) return;
    let active = true;
    void rpc<string | null>("local_track_isrc", { track }).then(
      (isrc) => {
        if (active) setLocalIsrc(isrc ?? null);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [track]);
  const matchIsrc = async () => {
    if (!track || matching || !isrcInput.trim()) return;
    setMatching(true);
    try {
      const isrc = await rpc<string>("local_match_isrc", {
        track,
        value: isrcInput,
      });
      setLocalIsrc(isrc);
      setIsrcInput("");
      notify(`Matched this file to ${isrc}.`);
    } catch (error) {
      notify(String(error), true);
    } finally {
      setMatching(false);
    }
  };
  const reviewingOther = reviewTtml !== undefined && !reviewEdit?.own;
  const submittable =
    !!track &&
    !uploadBlock &&
    (track.is_local
      ? !!localIsrc
      : track.uri.startsWith("spotify:track:") ||
        track.uri.startsWith("ytm:track:"));
  const draftRevRef = useRef(0);
  const draftRevision = useMemo(() => {
    void coloured;
    void track;
    void entries;
    return ++draftRevRef.current;
  }, [coloured, track, entries]);
  const getDraftTtml = useCallback(
    () => (track ? toTtml(coloured, meta(track), entries) : ""),
    [coloured, track, entries],
  );
  const formatCheck = useFormatCheck({
    track,
    ttml: getDraftTtml,
    revision: draftRevision,
    active:
      !!track && done > 0 && !reviewingOther && !askingAutomation,
    picksExplicit: automations.explicit,
  });
  const checked = formatCheck.check;
  const songCase = useSongCase(
    track,
    checked,
    lines.length > 0 && !reviewingOther && !askingAutomation,
    () =>
      toTtml(
        [
          {
            units: [{ text: "la", start: 0, end: 500, joined: false }],
            background: false,
            opposite: false,
          },
        ],
        meta(track!),
      ),
  );
  const caseSaid = useRef<string>(undefined);
  // A lowercase song stays lowercase however its words arrive: typed,
  // pasted, fetched or undone to. Only the first change can be undone, to
  // get capitals back after the song's style is corrected.
  useEffect(() => {
    if (!songCase || songCase === "normal" || !track) return;
    if (reviewingOther || askingAutomation || linesNow.current !== lines)
      return;
    const disputed = Object.values(formatCheck.disputes).map(
      (entry) => entry.text,
    );
    const next = inSongCase(
      lines,
      songCase,
      (line, index) =>
        inline?.line === index || disputed.includes(textOf(line)),
    );
    if (next === lines) return;
    const seeded =
      !!sectionSeed.current && onlyTimingDiffers(sectionSeed.current, lines);
    const said = `${track.uri} ${songCase}`;
    const first = caseSaid.current !== said;
    if (first) setLines(next);
    else setLinesRaw(next);
    if (seeded) sectionSeed.current = linesNow.current;
    if (!first) return;
    caseSaid.current = said;
    notify(`This song's lyrics are written in ${songCase}, so yours are too.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songCase, lines, !!inline, reviewingOther, askingAutomation]);
  const canFix = (issue: FormatIssue) =>
    !!checked &&
    (issue.suggestion != null || !!issue.split) &&
    !!applyIssueFix(lines, checked, issue, issue.suggestion ?? "");
  const fixIssue = (issue: FormatIssue, replacement: string) => {
    const next = checked && applyIssueFix(lines, checked, issue, replacement);
    if (next) {
      setLines(next);
      record(["auto_format"]);
    } else notify("That line changed since the check. Fix it in the editor.", true);
  };
  const fixAllLines = () => {
    if (!checked) return { lines, fixed: 0 };
    return autoFix(
      lines,
      checked,
      (issue) => !!formatCheck.disputes[disputeKey(issue)],
      clearFix,
    );
  };
  const fixAll = () => {
    const { lines: next, fixed } = fixAllLines();
    if (!fixed) return;
    setLines(next);
    record(["auto_format"]);
    notify(
      `Fixed ${fixed} formatting ${fixed === 1 ? "problem" : "problems"}. ${MODIFIER}+Z undoes it.`,
    );
  };
  // Text the house style decides (capitals, regional spelling, dashes,
  // quotes) is fixed as soon as a check for the current draft says so.
  // A line still being typed waits: "Ooh-" ends the line only until the
  // next word goes in.
  const autoFixed = useRef<FormatCheck | undefined>(undefined);
  // Lines as they were before a fix: undo puts these back, and they stay.
  const fixUndone = useRef(new WeakSet<CreatorLine>());
  const fixPasses = useRef<{ lines?: CreatorLine[]; count: number }>({
    count: 0,
  });
  const [typingLeft, setTypingLeft] = useState(0);
  useEffect(() => {
    if (
      !automations.format ||
      !checked ||
      formatCheck.checking ||
      autoFixed.current === checked
    )
      return;
    const focused = document.activeElement?.getAttribute("aria-label");
    const adding = /^Add words to line (\d+)$/.exec(focused ?? "");
    const typing = new Set<number>();
    if (adding) typing.add(Number(adding[1]) - 1);
    if (inline) typing.add(inline.line);
    let waiting = false;
    const { lines: next, fixed } = autoFix(lines, checked, (issue) => {
      const at = issueCursor(lines, checked, issue);
      if (!at) return false;
      if (typing.has(at.line)) return (waiting = true);
      return fixUndone.current.has(lines[at.line]);
    });
    if (!waiting) autoFixed.current = checked;
    if (!fixed) return;
    // Two rules that disagree would otherwise take turns forever.
    const passes =
      fixPasses.current.lines === lines ? fixPasses.current.count + 1 : 1;
    if (passes > 3) return;
    lines.forEach((line, index) => {
      if (line !== next[index]) fixUndone.current.add(line);
    });
    const seeded =
      !!sectionSeed.current && onlyTimingDiffers(sectionSeed.current, lines);
    setLines(next);
    record(["auto_format"]);
    fixPasses.current = { lines: linesNow.current, count: passes };
    // Genius's sections still fit a draft only the check has corrected.
    if (seeded) sectionSeed.current = linesNow.current;
    notify(
      fixed === 1
        ? `Fixed 1 formatting problem for you. ${MODIFIER}+Z undoes it.`
        : `Fixed ${fixed} formatting problems for you. ${MODIFIER}+Z undoes it.`,
    );
    // Runs once per check; the lines it reads are the ones checked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    automations.format,
    checked,
    formatCheck.checking,
    typingLeft,
    !!inline,
  ]);
  useEffect(() => {
    const left = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.matches(".ttml-chip-add")
      )
        setTypingLeft((count) => count + 1);
    };
    document.addEventListener("focusout", left);
    return () => document.removeEventListener("focusout", left);
  }, []);
  const jumpToIssue = (issue: FormatIssue) => {
    const at = checked && issueCursor(lines, checked, issue);
    if (!at) return;
    setTextMode(false);
    setCursor(at);
    // Playback following would pull the list straight back to the song.
    scrolledAt.current = Date.now() + JUMP_HOLD_MS;
    clickedLine.current = false;
    requestAnimationFrame(() => centre(at.line));
  };
  const prepareUpload = async (track: Track) => {
    const submitted = current.current;
    const draft = automations.sections
      ? await sectionsForUpload(lines, track, automations.singers)
      : lines;
    const upload =
      renderReviewTtml(withSuggestions(draft)) ??
      ttml(
        linkOffset
          ? shiftLines(draft, new Set(draft.keys()), -linkOffset)
          : draft,
      );
    return {
      submitted,
      reviewing: reviewing ? reviewEdit : undefined,
      resend:
        reviewing && reviewEdit.own && reviewEdit.revision
          ? { id: reviewEdit.id, revision: reviewEdit.revision }
          : undefined,
      upload: {
        ttml: upload,
        assist: assistReport(
          draft === lines
            ? submitted.assist
            : withAssist(submitted.assist, [
                "genius_sections",
                ...(importedFeatures(draft).includes("genius_voices") &&
                !importedFeatures(lines).includes("genius_voices")
                  ? ["genius_voices" as const]
                  : []),
              ]),
          draft,
          upload,
        ),
        track,
        reviewIsrc: reviewTtml === undefined ? undefined : reviewEdit?.isrc,
        spotifyUri:
          reviewTtml === undefined ? undefined : reviewEdit?.spotifyUri,
        authoredAt: savedAt ? new Date(savedAt).toISOString() : undefined,
        appleOriginal,
        format: formatCheck.choice,
      },
    };
  };
  const [checkingUpload, setCheckingUpload] =
    useState<Awaited<ReturnType<typeof prepareUpload>>>();
  const submit = async () => {
    if (!track || !submittable || submitting || formatCheck.blocked) return;
    if (__LYSSNA_WEB__ && signedOut) return askSignIn();
    setSubmitting(true);
    try {
      const prepared = await prepareUpload(track);
      if (current.current.uri === track.uri) setCheckingUpload(prepared);
    } catch (error) {
      notify(String(error), true);
    } finally {
      setSubmitting(false);
    }
  };
  const submitBaseline = async ({
    upload: { track, appleOriginal },
    resend,
  }: NonNullable<typeof checkingUpload>): Promise<
    SubmitBaseline | undefined
  > => {
    if (resend) {
      const kind = "previous submission";
      try {
        const sent = await revisionTtml(resend.revision);
        const lyrics = await onParse("review.ttml", sent, track.duration_ms);
        return { kind, lyrics };
      } catch {
        return { kind };
      }
    }
    const shown = hasLyrics(state, track) ? state.lyrics : undefined;
    const isApples = (lyrics?: Lyrics) =>
      lyrics?.apple_original?.apple_id === appleOriginal?.apple_id &&
      lyrics?.apple_original?.sha256 === appleOriginal?.sha256;
    const found = async (wanted: (lyrics?: Lyrics) => boolean) => {
      if (wanted(shown ?? undefined)) return shown ?? undefined;
      const fetched = await rpc<Lyrics>("source_lyrics", { track }).catch(
        () => undefined,
      );
      return wanted(fetched) ? fetched : undefined;
    };
    if (appleOriginal) {
      const lyrics = await found(isApples);
      return lyrics && !wordTimed(lyrics)
        ? undefined
        : { kind: "Apple Music", lyrics };
    }
    const lyrics = await found((each) => each?.source === "lyssna");
    return lyrics && !lyrics.uncurated && wordTimed(lyrics)
      ? { kind: "community sync", lyrics }
      : undefined;
  };
  const send = async ({
    submitted,
    reviewing,
    resend,
    upload,
  }: NonNullable<typeof checkingUpload>) => {
    const { track } = upload;
    setCheckingUpload(undefined);
    setSubmitting(true);
    try {
      const result = await rpc<LyssnaSubmission>("lyssna_submit", {
        ...upload,
        resend,
      });
      if (reviewing) {
        if (result.status === "approved" || !result.head_revision_id)
          dropReview(reviewing.id);
        else keepReview(result.id, result.head_revision_id);
      }
      feedbackChanged();
      notify(
        result.status === "approved"
          ? `${result.song_title} is live on Lyssna.`
          : `${result.kind === "edit" ? "Your edit to " : ""}${result.song_title} is waiting for review on Lyssna.`,
        false,
        result.status === "approved",
      );
      // Published lyrics replace the draft, so the lyrics view shows them.
      // A draft edited during the upload, or another song, stays open.
      const latest = current.current;
      if (
        result.status === "approved" &&
        latest.uri === track.uri &&
        latest.lines === submitted.lines &&
        latest.text === submitted.text &&
        latest.metadata === submitted.metadata
      ) {
        dismissDraft(track.uri);
        // The website has no player view to go back to.
        if (!__LYSSNA_WEB__) onClose?.();
      }
    } catch (error) {
      notify(String(error), true, true);
    } finally {
      setSubmitting(false);
    }
  };

  const [saves, setSaves] = useState<{
    songs: SavedSong[];
    versions: DraftVersion[];
  } | null>(null);
  const [olderSaves, setOlderSaves] = useState(false);
  const openSaves = () => {
    setOlderSaves(false);
    setSaves({ songs: listDrafts(), versions: [] });
    if (track)
      void listVersions(track.uri).then(
        (versions) => setSaves((open) => open && { ...open, versions }),
        () => {},
      );
  };
  const restore = (version: DraftVersion) => {
    replaceDraft(version.lines, {
      text: version.text,
      metadata: version.metadata,
      ...("appleOriginal" in version && {
        appleOriginal: version.appleOriginal,
      }),
    });
    setCursor({ line: 0, unit: 0 });
    setSaves(null);
    notify(`Restored the save from ${savedLabel(version.savedAt)}.`);
  };
  const forget = (song: SavedSong) => {
    void deleteSaves(song.uri).finally(() =>
      setSaves(
        (open) =>
          open && {
            songs: open.songs.filter((saved) => saved.uri !== song.uri),
            versions: song.uri === track?.uri ? [] : open.versions,
          },
      ),
    );
    if (song.uri === track?.uri) setSavedAt(undefined);
  };
  const savesDialog = saves && (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(() => setSaves(null))}>
      <div
        className="ttml-dialog ttml-saves"
        role="dialog"
        aria-label="TTML saves"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h3>Saves</h3>
          <button onClick={() => setSaves(null)} aria-label="Close saves">
            <X size={16} />
          </button>
        </header>
        <p className="ttml-hint">
          Drafts save on every change. A dated version is kept every 10 minutes,
          whenever you leave a song and when you press {IS_MAC ? "Cmd" : "Ctrl"}
          +S, up to 10 per song.
        </p>
        {track && (
          <section>
            <h4>Versions of {track.name}</h4>
            {saves.versions.length ? (
              <ul>
                {saves.versions
                  .slice(0, olderSaves ? undefined : 2)
                  .map((version) => (
                    <li key={version.id ?? version.savedAt}>
                      <span>
                        <strong>{savedLabel(version.savedAt)}</strong>
                        <small>
                          {version.lines.length} line
                          {version.lines.length === 1 ? "" : "s"}
                        </small>
                      </span>
                      <button onClick={() => restore(version)}>Restore</button>
                    </li>
                  ))}
                {saves.versions.length > 2 && (
                  <li className="ttml-saves-more">
                    <button
                      aria-expanded={olderSaves}
                      onClick={() => setOlderSaves(!olderSaves)}
                    >
                      {olderSaves
                        ? "Hide older versions"
                        : `${saves.versions.length - 2} older version${saves.versions.length === 3 ? "" : "s"}`}
                      <ChevronDown
                        size={15}
                        className={olderSaves ? "open" : ""}
                      />
                    </button>
                  </li>
                )}
              </ul>
            ) : (
              <p className="ttml-hint">No earlier versions yet.</p>
            )}
          </section>
        )}
        <section>
          <h4>Saved songs</h4>
          {saves.songs.length ? (
            <ul>
              {saves.songs.map((saved) => (
                <li
                  key={saved.uri}
                  className={saved.uri === track?.uri ? "current" : ""}
                >
                  <span>
                    <strong>{saved.song?.name ?? saved.uri}</strong>
                    <small>
                      {saved.song &&
                        `${saved.song.artists.map((artist) => artist.name).join(", ")} · `}
                      {saved.savedAt
                        ? `Saved ${savedLabel(saved.savedAt)}`
                        : "Saved before save times were kept"}
                    </small>
                  </span>
                  {saved.uri !== track?.uri && (
                    <button
                      disabled={!saved.song}
                      title={
                        saved.song
                          ? undefined
                          : "Play this song to open its draft"
                      }
                      onClick={() => {
                        if (saved.song) setTrack(saved.song);
                        setSaves(null);
                      }}
                    >
                      Open
                    </button>
                  )}
                  <button
                    className="danger"
                    onClick={() => forget(saved)}
                    aria-label={`Delete saves for ${saved.song?.name ?? saved.uri}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ttml-hint">Nothing saved yet.</p>
          )}
        </section>
      </div>
    </div>
  );

  if (!track)
    return (
      <section className="ttml-creator empty" aria-label="TTML Creator">
        <Wand2 size={32} />
        <h2>TTML Creator</h2>
        <p>Play a song, then come back here to time its lyrics.</p>
        <button onClick={openSaves}>
          <History size={15} />
          Saves
        </button>
        {reviewer && onReview && (
          <button onClick={onReview}>
            <ClipboardCheck size={15} />
            Review submissions
          </button>
        )}
        {savesDialog}
      </section>
    );

  return (
    <section
      className={`ttml-creator${state.settings.ttml_legacy_word_animations && !reduceMotion ? " legacy-word-animations" : ""}`}
      aria-label="TTML Creator"
      onPointerDownCapture={() => (timedTo.current = null)}
    >
      <header className="ttml-head">
        <div className="ttml-song">
          <small>TTML Creator</small>
          <strong onMouseEnter={clippedTitle}>{track.name}</strong>
          <span>{track.artists.map((artist) => artist.name).join(", ")}</span>
        </div>
        {classic && (
          <div className="ttml-tabs" role="tablist">
            {(
              [
                ["write", "Lyrics"],
                ["sync", "Sync"],
                ["preview", "Preview"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                role="tab"
                aria-selected={tab === value}
                className={tab === value ? "active" : ""}
                disabled={value !== "write" && !lines.length}
                onClick={() => {
                  setTextMode(false);
                  if (tab === "preview" && value !== "preview") selectPlaying();
                  setTab(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="ttml-actions">
          <span className="ttml-saved">{savedAtText}</span>
          <button hidden={off("saves")} onClick={openSaves} title="Saves and earlier versions">
            <History size={15} />
            <span className="ttml-label">Saves</span>
          </button>
          {reviewButton}
          <button onClick={() => setEditingKeys(true)} title="Settings">
            <Settings size={15} />
            <span className="ttml-label">Settings</span>
          </button>
          {unpinned.size > 0 && (
            <button
              aria-pressed={showsAll}
              title={
                showsAll
                  ? "Show only the buttons you pinned"
                  : "Show every button for now"
              }
              onClick={() => setShowsAll(!showsAll)}
            >
              <Ellipsis size={15} />
              <span className="ttml-label">
                {showsAll ? "Pinned only" : "Show all"}
              </span>
            </button>
          )}
          <button hidden={off("metadata")} onClick={() => setEditingMeta(true)} title="Metadata">
            <Tags size={15} />
            <span className="ttml-label">Metadata</span>
          </button>
          <button hidden={off("copy")} onClick={copy} disabled={!done} title="Copy TTML">
            <Copy size={15} />
            <span className="ttml-label">Copy</span>
          </button>
          {geniusMenu}
          <button
            hidden={off("import")}
            onClick={pickImport}
            title="Import lyrics file (TTML, LRC, QRC, YRC, Lyricify Syllable or ESLyric)"
          >
            <Upload size={15} />
            <span className="ttml-label">Import</span>
          </button>
          {importInput}
          <span className="ttml-export" hidden={off("export")}>
            <button
              onClick={() => setExporting(!exporting)}
              disabled={!done}
              title="Save lyrics file"
              aria-expanded={exporting}
            >
              <Download size={15} />
              <span className="ttml-label">Export</span>
            </button>
            {exporting && (
              <div className="ttml-meta-menu" role="menu">
                {(["ttml", ...EXPORT_FORMATS] as const).map((format) => (
                  <button
                    key={format}
                    role="menuitem"
                    disabled={
                      lineTimed > 0 && format !== "ttml" && format !== "lrc"
                    }
                    title={
                      lineTimed > 0 && format !== "ttml" && format !== "lrc"
                        ? "This format needs word timestamps"
                        : undefined
                    }
                    onClick={() => download(format)}
                  >
                    {FORMAT_NAMES[format]}
                    <code>.{format}</code>
                  </button>
                ))}
              </div>
            )}
          </span>
          {marksInstrumental &&
            here &&
            (unmarksInstrumental || !lyssnaHasLyrics) && (
              <span className="ttml-pin" hidden={off("instrumental")}>
              <MarkInstrumental
                track={track}
                marked={markedInstrumental(state, track)}
                canUnmark={unmarksInstrumental}
                direct={lyssnaHasLyrics}
                confirm={hasLyrics(state, track)}
                notify={notify}
              />
              </span>
            )}
          {!reviewingOther && (
            <>
              <span className="ttml-pin" hidden={off("check")}>
              <FormatCheckButton
                state={formatCheck}
                disabled={!done}
                locked={!!checkingUpload}
                canFix={canFix}
                fixable={() => fixAllLines().fixed}
                onFixAll={fixAll}
                styles={{
                  artist: track?.artists[0]?.name,
                  songId:
                    state.lyrics_uri === track?.uri
                      ? state.lyrics?.song_id
                      : undefined,
                  album: spotifyAlbum(track),
                  moderator,
                  notify,
                }}
                lineOf={(issue) =>
                  checked ? (issueCursor(lines, checked, issue)?.line ?? null) : null
                }
                onFix={fixIssue}
                onJump={jumpToIssue}
              />
              </span>
              <button
                onClick={() =>
                  checkingUpload ? setCheckingUpload(undefined) : void submit()
                }
                disabled={
                  !checkingUpload &&
                  (!done || !submittable || submitting || formatCheck.blocked)
                }
                aria-busy={submitting || !!checkingUpload}
                title={
                  checkingUpload
                    ? "Cancel submitting"
                    : uploadBlock ??
                  (!submittable
                    ? track?.is_local
                      ? "Match this local file to an ISRC first"
                      : "Choose a Spotify or YouTube Music song"
                    : formatCheck.checking
                      ? "Checking the formatting…"
                      : formatCheck.error
                        ? "Couldn't check the formatting. Open Check to try again"
                        : formatCheck.blocked
                          ? "Fix the problems in Check, or mark them as right, before submitting"
                          : formatCheck.advisory
                            ? `${formatCheck.blocking} formatting ${formatCheck.blocking === 1 ? "problem goes" : "problems go"} to the reviewer as ${formatCheck.blocking === 1 ? "it is" : "they are"}`
                            : "Send these lyrics to Lyssna so everyone gets them")
                }
              >
                {checkingUpload ? (
                  <LoaderCircle size={15} className="format-spin" />
                ) : (
                  <Send size={15} />
                )}
                <span className="ttml-label">
                  {checkingUpload
                    ? "Cancel submitting"
                    : formatCheck.advisory
                      ? "Submit anyway"
                      : "Submit to Lyssna"}
                </span>
              </button>
            </>
          )}
          <button
            className="primary"
            onClick={apply}
            disabled={!done || !here}
            title={
              here
                ? "Save these lyrics for this song in Lyssna"
                : "Play this song to use the lyrics for it"
            }
          >
            <Save size={15} />
            Use for this song
          </button>
        </div>
      </header>

      {track?.is_local && !localIsrc && (
        <form
          className="ttml-banner ttml-isrc-match"
          onSubmit={(event) => {
            event.preventDefault();
            void matchIsrc();
          }}
        >
          <span>
            {__LYSSNA_WEB__
              ? "To submit lyrics, match this file to its song: paste the song's ISRC or Spotify link."
              : "Lyssna knows songs by their ISRC, and this file's couldn't be found. Paste its ISRC or the song's Spotify link to match it."}
          </span>
          <input
            type="text"
            aria-label="ISRC or Spotify link"
            placeholder="ISRC or Spotify link"
            spellCheck={false}
            autoComplete="off"
            value={isrcInput}
            onChange={(event) => setIsrcInput(event.target.value)}
          />
          <button type="submit" disabled={matching || !isrcInput.trim()}>
            {matching ? "Checking…" : "Match"}
          </button>
        </form>
      )}
      {!here && (
        <div className="ttml-banner" role="status">
          <span>
            This draft is for <strong>{track.name}</strong>
            {playing ? (
              <>
                , but <strong>{playing.name}</strong> is playing.
              </>
            ) : (
              "."
            )}{" "}
            Timing needs the draft's song playing.
          </span>
          <button onClick={() => onPlayer({ command: "play", uri: track.uri })}>
            Play {track.name}
          </button>
          {playing && (
            <button onClick={() => setTrack(playing)}>
              Work on {playing.name}
            </button>
          )}
        </div>
      )}

      {(textMode || !lines.length) && (
        <div className="ttml-write">
          {!lines.length && !text.trim() && (
            <div className="ttml-sources" role="group" aria-label="Start from">
              <button onClick={startFromLyrics} disabled={!seedable}>
                <Wand2 size={20} />
                <strong>Current lyrics</strong>
                <small>
                  {seedBlocked ?? "The lyrics Lyssna found for this song"}
                </small>
              </button>
              <button onClick={fromGenius} disabled={!track || fetching}>
                <Globe size={20} />
                <strong>
                  {fetching ? "Getting lyrics…" : "Lyrics from Genius"}
                </strong>
                <small>
                  {signedOut
                    ? __LYSSNA_WEB__
                      ? "Sign in to Lyssna first"
                      : "Sign in to Lyssna in Settings first"
                    : "Plain lyrics without timing, by title and artist"}
                </small>
              </button>
            </div>
          )}
          <p className="ttml-hint">
            One lyric line per line. Split a word into syllables with{" "}
            <kbd>|</kbd>, like <code>beau|ti|ful</code>. Wrap a background vocal
            in parentheses. Start a line with <code>v2:</code> for the second
            singer. Optionally, name a section on its own line with a Genius
            section name, like <code>[Chorus]</code> or <code>[Bridge]</code>;
            it is never sung as a lyric.
          </p>
          <textarea
            aria-label="Lyrics text"
            value={text}
            spellCheck={false}
            placeholder={
              "First line of the song\n(background vocal)\nv2: a line the other singer takes"
            }
            onChange={(event) => {
              editedFor.current = track?.uri;
              setText(event.target.value);
            }}
          />
          <div className="ttml-write-actions">
            {previewToggle}
            {(lines.length > 0 || !!text.trim()) && (
              <>
                <button
                  hidden={off("seed")}
                  onClick={startFromLyrics}
                  disabled={!seedable}
                  title={
                    seedBlocked ??
                    "Use the lyrics Lyssna found for this song as a start"
                  }
                >
                  <Wand2 size={15} />
                  Start from current lyrics
                </button>
              </>
            )}
            <button
              onClick={pickImport}
              title="TTML, LRC, QRC, YRC, Lyricify Syllable or ESLyric"
            >
              <Upload size={15} />
              Import file
            </button>
            <div className="ttml-row">
              {lines.length > 0 && (
                <button onClick={() => setTextMode(false)}>Cancel</button>
              )}
              <button
                className="primary"
                onClick={() => {
                  try {
                    applyText();
                  } catch (error) {
                    console.error("Could not apply the lyrics text:", error);
                    notify(
                      `Couldn't apply the lyrics: ${error instanceof Error ? error.message : String(error)}`,
                      true,
                    );
                  }
                }}
                disabled={!text.trim()}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {previewing && !textMode && (
        <div className="ttml-preview">
          {preview?.lines.length && renderPreview ? (
            renderPreview(preview, previewLive)
          ) : (
            <p className="ttml-hint">Time some words to see them here.</p>
          )}
        </div>
      )}
      {editable && (
        <>
          {showSync && (
            <div className="ttml-transport">
              <button
                className="ttml-play"
                onClick={onToggle}
                aria-label={isPlaying ? "Pause" : "Play"}
              >
                {isPlaying ? (
                  <Pause size={16} fill="currentColor" />
                ) : (
                  <Play size={16} fill="currentColor" />
                )}
              </button>
              <CreatorTime
                position={staticPosition}
                read={readShown}
                playing={playingLive}
              />
              <div
                hidden={off("syncMode")}
                className="ttml-tabs ttml-sync-mode"
                role="group"
                aria-label="Sync mode"
              >
                <button
                  className={lineSync ? "" : "active"}
                  aria-pressed={!lineSync}
                  title="Time each word or syllable"
                  onClick={() => setLineSync(false)}
                >
                  <span>Word</span>
                </button>
                <button
                  className={lineSync ? "active" : ""}
                  aria-pressed={lineSync}
                  title="Time whole lines. Word times you already have stay."
                  onClick={() => setLineSync(true)}
                >
                  <span>Line</span>
                </button>
              </div>
              {lineSync && (
                <span className="ttml-line-keys">
                  <kbd>{keyLabel(keys.start)}</kbd> <span>Start</span>
                  <kbd>{keyLabel(keys.next)}</kbd> <span>Next</span>
                  <kbd>{keyLabel(keys.end)}</kbd> <span>End</span>
                </span>
              )}
              <label
                className="ttml-offset"
                title="Shift every tap by this much. Negative taps earlier."
              >
                Offset
                <input
                  type="number"
                  step={10}
                  value={offsetText}
                  aria-label="Tap offset in milliseconds"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") leaveField(event);
                  }}
                  onBlur={() => setOffsetText(String(offset))}
                  onChange={(event) => {
                    setOffsetText(event.target.value);
                    const value = Math.max(
                      -2000,
                      Math.min(2000, Number(event.target.value) || 0),
                    );
                    setOffset(value);
                    writeStorage(OFFSET_KEY, String(value));
                  }}
                />
                ms
              </label>
              <label
                hidden={off("romanization")}
                className="ttml-roman-view"
                title={
                  hasReadings
                    ? "Show readings under the words or in their place"
                    : "These lyrics are already in Latin letters"
                }
              >
                <Languages size={15} aria-hidden="true" />
                <span>Romanization</span>
                <select
                  aria-label="Romanization"
                  value={romanView}
                  disabled={!hasReadings}
                  onChange={(event) => {
                    const view = parseRomanView(event.target.value);
                    setRomanView(view);
                    writeStorage(SYNC_ROMAN_KEY, view === "off" ? null : view);
                    setInline(null);
                  }}
                >
                  {ROMAN_VIEWS.map(([view, label]) => (
                    <option key={view} value={view}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <span className="ttml-progress">
                {lineSync
                  ? `${linesDone}/${linesTotal} lines timed`
                  : `${done}/${total} ${lineTimed > 0 && lineTimed === total ? "lines timed" : "timed"}`}
              </span>
              <button
                hidden={off("undo")}
                onClick={undo}
                title={`Undo (${MODIFIER}+Z)`}
                aria-label="Undo"
              >
                <Undo2 size={15} />
                <span className="ttml-label">Undo</span>
              </button>
              <button
                hidden={off("redo")}
                onClick={redo}
                title={IS_MAC ? "Redo (Cmd+Shift+Z)" : "Redo (Ctrl+Y)"}
                aria-label="Redo"
              >
                <Redo2 size={15} />
                <span className="ttml-label">Redo</span>
              </button>
              <button
                hidden={off("clearTiming")}
                onClick={() => setLines(clearAll(lines))}
                disabled={!done && !lines.some((line) => line.lineTiming)}
                title="Clear every timing"
                aria-label="Clear every timing"
              >
                <RotateCcw size={15} />
                <span className="ttml-label">Clear timings</span>
              </button>
              {!reviewing && (
                <button
                  hidden={off("autoFetch")}
                  onClick={autoFetch}
                  disabled={!here || resettingSource || fetching || autoFetching}
                  aria-busy={autoFetching}
                  aria-label="Auto fetch"
                  title={
                    autoFetching
                      ? "Running automated tasks…"
                      : autoFetched
                        ? "Automated tasks finished. Click to run them again."
                        : "Split syllables, detect tempo and add sections and singers from Genius"
                  }
                >
                  {autoFetching ? (
                    <LoaderCircle size={15} className="format-spin" />
                  ) : autoFetched ? (
                    <Check size={15} className="format-ok" />
                  ) : (
                    <WandSparkles size={15} />
                  )}
                  <span className="ttml-label">Auto fetch</span>
                </button>
              )}
              <button
                hidden={off("source")}
                onClick={() => void resetToSource()}
                disabled={(!here && !reviewing) || resettingSource}
                aria-busy={resettingSource}
                title={
                  reviewing
                    ? "Drop your edits and go back to the lyrics as submitted"
                    : "Replace this draft with the best lyrics from your sources"
                }
              >
                <FileInput size={15} />
                <span className="ttml-label">
                  {resettingSource
                    ? "Finding source…"
                    : reviewing
                      ? "Reset to submitted lyrics"
                      : "Reset to source"}
                </span>
              </button>
            </div>
          )}
          {writing && (
            <div className="ttml-write-actions">
              <div className="ttml-row">
                <button
                  hidden={off("seed")}
                  onClick={startFromLyrics}
                  disabled={!seedable}
                  title={
                    seedBlocked ??
                    "Use the lyrics Lyssna found for this song as a start"
                  }
                >
                  <Wand2 size={15} />
                  Start from current lyrics
                </button>
                {clearButton}
                <button hidden={off("text")} onClick={openText}>
                  <Type size={15} />
                  Edit as text
                </button>
                {bracketsButton}
                {splitAllButton}
                {splitJapaneseButton}
                <button
                  className={wordRoman ? "active" : ""}
                  aria-pressed={wordRoman}
                  onClick={() => {
                    setWordRoman(!wordRoman);
                    writeStorage(WORD_ROMAN_KEY, wordRoman ? null : "1");
                  }}
                  title="Show a reading under each word"
                >
                  Word romanization
                </button>
                <button
                  hidden={off("romanize")}
                  onClick={() => void autoRomanize()}
                  disabled={romanNote === "Romanizing…"}
                  title="Fill empty word readings for lyrics in any non-Latin script. Uses Genius's romanized lyrics when it has them and you are signed in to Lyssna, which sends the title and artist to Lyssna and Genius."
                >
                  <Languages size={15} />
                  Auto romanize
                </button>
                {translateButton}
              </div>
              <button className="primary" onClick={() => setTab("sync")}>
                Continue to Sync
              </button>
            </div>
          )}
          {showEdit && !writing && (
            <div
              className="ttml-edit-bar"
              role="toolbar"
              aria-label="Edit lyrics"
            >
              <label className="ttml-field ttml-field-word">
                <span>
                  Word <kbd>{IS_MAC ? "⌘E" : "F2"}</kbd>
                  {!IS_MAC && <kbd>Ctrl+E</kbd>}
                </span>
                <input
                  ref={wordField}
                  key={`word:${cursor.line}:${cursor.unit}:${selectedUnit?.text ?? ""}`}
                  aria-label="Selected word"
                  defaultValue={selectedUnit?.text ?? ""}
                  placeholder="No word selected"
                  disabled={!selectedUnit}
                  spellCheck={false}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={(event) =>
                    selectedUnit &&
                    event.target.value !== selectedUnit.text &&
                    commitWord(cursor, event.target.value)
                  }
                  onKeyDown={leaveField}
                />
              </label>
              <label className="ttml-field">
                <span>Reading</span>
                <input
                  key={`reading:${cursor.line}:${cursor.unit}:${selectedUnit?.roman ?? ""}`}
                  aria-label="Reading of the selected word"
                  defaultValue={selectedUnit?.roman ?? ""}
                  placeholder={
                    selectedUnit &&
                    /[^\p{Script=Latin}\P{L}]/u.test(selectedUnit.text)
                      ? "e.g. i|no|chi"
                      : "–"
                  }
                  title="Split a reading with | to time each piece, like i|no|chi"
                  disabled={!selectedUnit}
                  spellCheck={false}
                  onBlur={(event) =>
                    selectedUnit &&
                    event.target.value !== (selectedUnit.roman ?? "") &&
                    setLines(setUnitRoman(lines, cursor, event.target.value))
                  }
                  onKeyDown={leaveField}
                />
              </label>
              {(["translation", "romanization"] as const).map((key) => (
                <label key={key} className="ttml-field">
                  <span>
                    {key === "translation"
                      ? "Translation"
                      : "Line romanization"}
                  </span>
                  <input
                    key={`${key}:${cursor.line}:${selectedLine?.[key] ?? ""}`}
                    aria-label={`${key === "translation" ? "Translation" : "Romanization"} of line ${cursor.line + 1}`}
                    defaultValue={selectedLine?.[key] ?? ""}
                    placeholder="None"
                    disabled={!selectedLine}
                    spellCheck={false}
                    onBlur={(event) =>
                      selectedLine &&
                      event.target.value.trim() !== (selectedLine[key] ?? "") &&
                      setLines(
                        setLineText(
                          lines,
                          cursor.line,
                          key,
                          event.target.value.trim(),
                        ),
                      )
                    }
                    onKeyDown={leaveField}
                  />
                </label>
              ))}
              <span className="ttml-edit-tools">
                {previewToggle}
                <button
                  hidden={off("seed")}
                  onClick={startFromLyrics}
                  disabled={!seedable}
                  title={
                    seedBlocked ??
                    "Use the lyrics Lyssna found for this song as a start"
                  }
                >
                  <Wand2 size={15} />
                  Start from current lyrics
                </button>
                {clearButton}
                <button hidden={off("text")} onClick={openText}>
                  <Type size={15} />
                  Edit as text
                </button>
                {bracketsButton}
                {splitAllButton}
                {splitJapaneseButton}
                <button
                  hidden={off("romanize")}
                  onClick={() => void autoRomanize()}
                  disabled={romanNote === "Romanizing…"}
                  title="Fill empty word readings for lyrics in any non-Latin script. Uses Genius's romanized lyrics when it has them and you are signed in to Lyssna, which sends the title and artist to Lyssna and Genius."
                >
                  <Languages size={15} />
                  Auto romanize
                </button>
                {translateButton}
              </span>
            </div>
          )}
          {(romanNote || translateNote) && (
            <p className="ttml-hint" role="status">
              {romanNote || translateNote}
            </p>
          )}
          {pickBar}
          <div
            className="ttml-lines"
            ref={attachList}
            onClick={(event) => {
              if (
                (event.target as Element).closest(
                  ".ttml-unit, .ttml-chip, .ttml-space",
                )
              )
                return;
              setGroup((old) => (old.length ? [] : old));
              setSpaces((old) => (old.length ? [] : old));
            }}
            onPointerDownCapture={(event) => {
              mouse.current =
                event.pointerType === "mouse" ? event.pointerId : null;
            }}
            onDragStartCapture={carry}
            onDragEnd={endDrag}
            onDragOverCapture={(event) => drag && scrollWhileDragging(event)}
            // Gaps between cards and rows not drawn yet still take a line.
            onDragOver={(event) => {
              const at =
                (drag?.kind === "line" || drag?.kind === "heading") &&
                lineAtPointer(event.clientY);
              if (at)
                over(
                  event,
                  `line:${at.line}:${at.before ? "before" : "after"}`,
                );
            }}
            onDrop={(event) => {
              const at =
                (drag?.kind === "line" || drag?.kind === "heading") &&
                lineAtPointer(event.clientY);
              if (!at) return;
              const before = at.before ? at.line : at.line + 1;
              if (drag?.kind === "line") landLines(event, drag, before);
              else if (drag?.kind === "heading")
                landHeading(event, drag.line, before);
            }}
            onWheel={() => {
              scrolledAt.current = Date.now();
              cancelAnimationFrame(glide.current);
            }}
            onTouchMove={() => {
              scrolledAt.current = Date.now();
              cancelAnimationFrame(glide.current);
            }}
          >
            {(() => {
              const groupByLine = new Map<number, string>();
              for (const each of group)
                groupByLine.set(
                  each.line,
                  (groupByLine.get(each.line) ?? ",") + `${each.unit},`,
                );
              const spacesByLine = new Map<number, string>();
              for (const each of spaces)
                spacesByLine.set(
                  each.line,
                  (spacesByLine.get(each.line) ?? ",") + `${each.unit},`,
                );
              const liveByLine = new Map<number, string>();
              for (const entry of liveWords.live) {
                const sep = entry.indexOf(":");
                const l = Number(entry.slice(0, sep));
                const u = entry.slice(sep + 1);
                liveByLine.set(l, (liveByLine.get(l) ?? ",") + `${u},`);
              }
              let dropLine = -1;
              if (drop) {
                const parts = drop.split(":");
                const parsed = Number(parts[1]);
                if (Number.isInteger(parsed)) dropLine = parsed;
              }
              rowActionsRef.current = {
                linesNow,
                clickedLine,
                pickedFrom,
                holdLine,
                isPlaying,
                drag,
                pickProps,
                dragLines,
                dragHeading,
                selectSection,
                editSection,
                over,
                canJoinSection,
                landHeading,
                landLines,
                setSectionMenu,
                openLineMenu,
                setCursor,
                setPicked,
                setGroup,
                setSpaces,
                land,
                moveDragged,
                pickSpace,
                pickedWords,
                startDrag,
                focusInlineWord,
                setInline,
                commitWord,
                dragWords,
                clickPick,
                mergePicked,
                openMenu,
                setLines,
                seek,
                flagLine,
                addBlankLine,
              };
              return lines.map((line, lineIndex) => {
                if (
                  windowed &&
                  !near.has(lineIndex) &&
                  cursor.line !== lineIndex &&
                  focusLine !== lineIndex &&
                  sectionEdit?.line !== lineIndex &&
                  !picked.has(lineIndex) &&
                  !(drag?.kind === "line" && drag.selected.has(lineIndex))
                )
                  return (
                    <Fragment key={lineIndex}>
                      {line.part && (
                        <p className="ttml-part">
                          {line.singer
                            ? `${line.part} - ${line.singer}`
                            : line.part}
                        </p>
                      )}
                      <div
                        ref={watchLine}
                        data-line={lineIndex}
                        className={`ttml-line-slot${dropLine === lineIndex ? dropClass(`line:${lineIndex}`) : ""}`}
                        style={{
                          height:
                            heights.current.get(lineIndex) ?? LINE_GUESS_PX,
                        }}
                      />
                    </Fragment>
                  );
                const span = lineSpans[lineIndex];
                let livePiecesKey = "";
                if (
                  lineHasSplitReading[lineIndex] &&
                  span &&
                  litPosition >= span.start - 500 &&
                  litPosition <= span.end + 500
                ) {
                  for (let u = 0; u < line.units.length; u++) {
                    const unit = line.units[u];
                    if (romanParts(unit).length <= 1) continue;
                    const idx = romanPieces(unit).findIndex(
                      (piece) =>
                        litPosition >= piece.start && litPosition < piece.end,
                    );
                    if (idx >= 0) livePiecesKey += `${u}:${idx},`;
                  }
                }
                const isCurrent = cursor.line === lineIndex;
                return (
                  <CreatorLineRow
                    key={lineIndex}
                    line={line}
                    lineIndex={lineIndex}
                    spanStart={span?.start}
                    spanEnd={span?.end}
                    lineVoiceIdx={lineVoices[lineIndex] ?? -1}
                    rowUnitVoices={unitVoices[lineIndex]}
                    voiceColour={voiceColours[lineIndex]}
                    lineReadings={readings?.[lineIndex]}
                    hasSplitReading={lineHasSplitReading[lineIndex]}
                    isCurrent={isCurrent}
                    cursorUnit={isCurrent ? cursor.unit : -1}
                    cursorPart={isCurrent ? (cursor.part ?? 0) : -1}
                    isPlayingLine={playingLine === lineIndex}
                    isSingingLine={liveWords.singing.has(lineIndex)}
                    liveWordUnit={
                      liveWord?.line === lineIndex ? liveWord.unit : -1
                    }
                    liveWordStart={
                      liveWord?.line === lineIndex ? liveWord.start : -1
                    }
                    liveUnitsKey={liveByLine.get(lineIndex) ?? ""}
                    livePiecesKey={livePiecesKey}
                    isPicked={picked.has(lineIndex)}
                    hasSpaces={spaces.length > 0}
                    groupKey={groupByLine.get(lineIndex) ?? ""}
                    spacesKey={spacesByLine.get(lineIndex) ?? ""}
                    inlineUnit={inline?.line === lineIndex ? inline.unit : -1}
                    isLineDragging={
                      drag?.kind === "line" && drag.selected.has(lineIndex)
                    }
                    dragWordUnit={
                      drag?.kind === "word" && drag.at.line === lineIndex
                        ? drag.at.unit
                        : -1
                    }
                    dragHasGroup={drag?.kind === "word" && !!drag.group}
                    dropForLine={dropLine === lineIndex ? drop : ""}
                    showSync={showSync}
                    lineSync={lineSync}
                    writing={writing}
                    syncRoman={syncRoman}
                    wordRoman={wordRoman}
                    reduceMotion={reduceMotion}
                    replayOnDoubleClick={replayOnDoubleClick}
                    windowed={windowed}
                    watchLine={watchLine}
                    focusAdder={focusAdder}
                    adderKeyDown={adderKeyDown}
                    actionsRef={rowActionsRef}
                  />
                );
              });
            })()}
          </div>
          {issues.length > 0 && (
            <p className="ttml-issues">{issues.join(" ")}</p>
          )}
        </>
      )}
      {spectral && (
        <TtmlSpectrogram
          off={off}
          key={shownAudioId}
          uri={track.uri}
          audioId={shownAudioId}
          covered={
            audioId === undefined && recordingOver
              ? (coverage?.covered ?? EMPTY_COVERED)
              : undefined
          }
          duration={audioDuration}
          position={staticPosition}
          playing={playingLive}
          lines={lines}
          cursor={cursor}
          picked={picked}
          group={group}
          romanView={romanView}
          readings={readings}
          wordRgb={wordRgb}
          onSeek={seekTimeline}
          onLines={setLines}
          onCursor={setCursor}
          onWord={onSpectrumWord}
          onPlayFrom={onPlayFrom}
          onScrub={onScrub}
          imageName={fileName(meta(track)).replace(
            /\.ttml$/,
            " spectrogram.png",
          )}
          notify={notify}
          beat={beat}
          onBeat={setBeat}
          divide={divide}
          onDivide={setDivide}
          assistance={assistance}
          onSnap={assistance.mode === "spectrum" ? undefined : toggleBeatSnap}
          heard={heard}
          read={readShown}
          rate={rate}
          volume={barVolume / 100}
        />
      )}
      {sectionMenu && lines[sectionMenu.line] && (
        <WordMenu
          x={sectionMenu.x}
          y={sectionMenu.y}
          groups={sectionMenuGroups(sectionMenu.line)}
          label="Section actions"
          onClose={() => setSectionMenu(null)}
        />
      )}
      {menu && (
        <WordMenu
          x={menu.x}
          y={menu.y}
          groups={
            menu.line ? lineMenuGroups(menu.at.line) : menuGroups(menu.at)
          }
          label={menu.line ? "Line actions" : "Word actions"}
          onClose={() => setMenu(null)}
        />
      )}
      {sectionEdit && lines[sectionEdit.line] && (
        <div
          className="ttml-dialog-backdrop"
          {...dismissOnBackdrop(() => setSectionEdit(null))}
        >
          <form
            className="ttml-dialog ttml-section-edit"
            aria-label="Edit song section"
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") setSectionEdit(null);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const pending = new FormData(event.currentTarget).get(
                "newSinger",
              );
              const singers = [
                ...sectionEdit.singers,
                ...voicesOf(String(pending ?? "")).map((name) => ({ name })),
              ];
              const colors = new Map(sectionEdit.colors);
              const turnedDown = new Map<string, boolean>();
              for (const box of sectionEdit.singers) {
                const key = voiceKey(box.name);
                const color = boxColor(box, sectionEdit.colors);
                if (color) colors.set(key, color);
                else if (color === null) colors.delete(key);
                if (box.automatic !== undefined)
                  turnedDown.set(key, box.automatic);
              }
              setLines(
                setSectionSingers(
                  setSection(lines, sectionEdit.line, sectionEdit.part),
                  sectionEdit.line,
                  singers,
                ),
                colors,
              );
              if (track) dismissSuggestions(track.uri, turnedDown);
              setSectionEdit(null);
            }}
          >
            <h3>
              {lines[sectionEdit.line].part
                ? "Edit section"
                : "Start a section here"}
            </h3>
            <label className="ttml-field">
              Section name
              <SuggestionInput
                label="Section name"
                autoFocus
                required
                value={sectionEdit.part}
                options={SECTION_NAMES}
                onChange={(part) => setSectionEdit({ ...sectionEdit, part })}
              />
            </label>
            <SectionSingers
              boxes={sectionEdit.singers}
              lines={lines}
              sectionIndex={sectionEdit.line}
              artists={knownArtists()}
              colors={sectionEdit.colors}
              uri={track?.uri}
              reviewer={reviewer}
              notify={notify}
              onChange={(singers) =>
                setSectionEdit({ ...sectionEdit, singers })
              }
            />
            <div className="ttml-dialog-row end">
              <button type="button" onClick={() => setSectionEdit(null)}>
                Cancel
              </button>
              <button type="submit" className="primary">
                Save section
              </button>
            </div>
          </form>
        </div>
      )}
      {splitting && lines[splitting.line]?.units[splitting.unit] && (
        <SplitDialog
          adjust={splitting.adjust}
          units={lines[splitting.line].units}
          index={splitting.unit}
          learned={learned}
          moderator={moderator}
          onClose={() => setSplitting(null)}
          onConfirm={(choice) => confirmSplit(splitting, choice)}
          onForget={(key) => {
            const { [key]: _forgotten, ...next } = learned;
            setLearned(next);
            writeStorage(SPLITS_KEY, JSON.stringify(next));
          }}
        />
      )}
      {review && (
        <GeniusReview
          changes={{
            ...review.changes,
            differs: review.changes.differs.filter(
              (each) => !ignoredGenius.includes(ignoreKey(each)),
            ),
          }}
          onIgnore={(each) => {
            const next = [...ignoredGenius, ignoreKey(each)].slice(-500);
            setIgnoredGenius(next);
            try {
              localStorage.setItem(IGNORED_GENIUS, JSON.stringify(next));
            } catch {
              // Still ignored for now when storage is off.
            }
          }}
          onGo={(line) => {
            setCursor({ line, unit: 0 });
            centre(line);
          }}
          onKeep={() => {
            reviewAsk.current++;
            setReview(null);
          }}
          canUndo={!review.edited}
          onMakeLeads={(chosen, background) => {
            if (!reviewCurrent()) return;
            const next = lines.map((line, index) =>
              chosen.includes(index) ? { ...line, background } : line,
            );
            setLines(next);
            setReview({ ...review, shown: undefined });
            refreshReview(review, next, 0);
          }}
          onFix={(each: GeniusDiffer) => {
            if (!each.fixed || !reviewCurrent()) return;
            const next = lines.map((line, index) =>
              index === each.line ? each.fixed! : line,
            );
            setLines(next);
            record(["genius_lyrics"]);
            setReview({ ...review, shown: undefined });
            refreshReview(review, next, 0);
          }}
          onAddMissing={() => {
            if (!reviewCurrent()) return;
            const next = addMissing(lines, review.changes.missing);
            setLines(next);
            record(["genius_lyrics"]);
            setReview({ ...review, shown: undefined });
            refreshReview(review, next, 0);
          }}
          onUndo={() => {
            reviewAsk.current++;
            setLines(review.before);
            setReview(null);
            notify("Undid the changes from Genius.");
          }}
        />
      )}
      {splittingReading &&
        lines[splittingReading.line]?.units[splittingReading.unit]?.roman && (
          <ReadingSplitDialog
            word={
              lines[splittingReading.line].units[splittingReading.unit].text
            }
            reading={
              lines[splittingReading.line].units[splittingReading.unit].roman!
            }
            matches={sameReadings(lines, splittingReading)}
            onClose={() => setSplittingReading(null)}
            onConfirm={(reading, everywhere) => {
              setLines(
                everywhere
                  ? splitReadings(
                      setUnitRoman(lines, splittingReading, reading),
                      reading,
                    )
                  : setUnitRoman(lines, splittingReading, reading),
              );
              setSplittingReading(null);
            }}
          />
        )}
      {replacing && lines[replacing.line]?.units[replacing.unit] && (
        <ReplaceDialog
          word={lines[replacing.line].units[replacing.unit].text}
          onClose={() => setReplacing(null)}
          onConfirm={(choice) => confirmReplace(replacing, choice)}
        />
      )}
      {savesDialog}
      {checkingUpload && (
        <SubmitCheck
          title={`Submit ${checkingUpload.upload.track.name}`}
          artist={checkingUpload.upload.track.artists
            .map((artist) => artist.name)
            .join(", ")}
          label={formatCheck.advisory ? "Submit anyway" : "Submit"}
          publishes={
            publishes &&
            !checkingUpload.resend &&
            !checkingUpload.upload.format.disputes.length
          }
          xml={checkingUpload.upload.ttml}
          baseline={() => submitBaseline(checkingUpload)}
          parse={(xml) =>
            onParse("review.ttml", xml, checkingUpload.upload.track.duration_ms)
          }
          estimate={() =>
            rpc<CreditEstimate | null>(
              "lyssna_credit_preview",
              checkingUpload.upload,
            )
          }
          onCancel={() => setCheckingUpload(undefined)}
          onSubmit={() => void send(checkingUpload)}
        />
      )}
      {askingAutomation && (
        <AutoFetchPrompt
          splits={autoSplit}
          tempo={autoBpm}
          sections={automations.sections}
          singers={automations.singers}
          signedOut={signedOut}
          onChoose={chooseAutomation}
        />
      )}
      {touring && editable && (
        <TtmlTour
          keys={keys}
          spectrogram={spectrogram}
          onSpectrogram={setSpectrogram}
          onClose={endTour}
        />
      )}
      {editingKeys && (
        <CreatorSettingsDialog
          onTour={() => {
            setEditingKeys(false);
            setTextMode(false);
            setTab("write");
            setTouring(true);
          }}
          classic={classic}
          onClassic={(on) => {
            setClassic(on);
            setTab("write");
            writeStorage(CLASSIC_KEY, on ? "1" : null);
          }}
          predictAfterPause={predictAfterPause}
          onPredictAfterPause={(on) => {
            setPredictAfterPause(on);
            writeStorage(PREDICT_AFTER_PAUSE_KEY, on ? "1" : null);
          }}
          automationStart={automationStart}
          onAutomationStart={changeAutomationStart}
          automations={automations}
          onAutomation={changeAutomation}
          autoBpm={autoBpm}
          onAutoBpm={(on) => {
            setAutoBpm(on);
            writeStorage(AUTO_BPM_KEY, on ? null : "0");
          }}
          suggestDuet={suggestDuet}
          onSuggestDuet={(on) => {
            setSuggestDuet(on);
            writeStorage(SUGGEST_DUET_KEY, on ? "1" : null);
          }}
          primaryShare={primaryShare}
          onPrimaryShare={(share) => {
            setPrimaryShare(share);
            writeStorage(
              PRIMARY_SHARE_KEY,
              share === DEFAULT_PRIMARY_SHARE ? null : String(share),
            );
          }}
          autoSplit={autoSplit}
          onAutoSplit={(on) => {
            setAutoSplit(on);
            writeStorage(AUTO_SPLIT_KEY, on ? null : "0");
          }}
          learnedCount={Object.keys(learned).length}
          onForgetSplits={() => {
            setLearned({});
            writeStorage(SPLITS_KEY, null);
            notify("Forgot all remembered splits.");
          }}
          showFixSplits={showFixSplits}
          onShowFixSplits={(on) => {
            setShowFixSplits(on);
            writeStorage(FIX_SPLITS_KEY, on ? "1" : null);
          }}
          replayOnDoubleClick={replayOnDoubleClick}
          onReplayOnDoubleClick={(on) => {
            setReplayOnDoubleClick(on);
            writeStorage(REPLAY_ON_DOUBLE_CLICK_KEY, on ? null : "0");
          }}
          assistance={assistance}
          onAssistance={setAssistance}
          unpinned={unpinned}
          onPin={pinButtons}
          keys={keys}
          onChange={changeKeys}
          onClose={() => setEditingKeys(false)}
        />
      )}
      {editingMeta && (
        <MetadataDialog
          entries={entries}
          onChange={changeMetadata}
          onReset={() => setMetadata(undefined)}
          onClose={() => setEditingMeta(false)}
        />
      )}
      <input
        ref={audioInput}
        type="file"
        accept=".mp3,.wav,.flac,.ogg,.oga,.m4a,.aac"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file && audioTrack) void loadAudio(file, audioTrack);
        }}
      />
      {playbar?.wave &&
        createPortal(
          <TtmlWave
            position={staticPosition}
            read={readShown}
            playing={playingLive}
            duration={audioDuration}
            peaks={peaks && peaks.key === waveformKey ? peaks.values : null}
            spans={barSpans}
            onSeek={seekTimeline}
          />,
          playbar.wave,
        )}
      {playbar?.speed &&
        createPortal(
          <CreatorSpeed
            speed={shownSpeed}
            min={MIN_SPEED}
            max={MAX_SPEED}
            enabled={native || local || recordingOver}
            onSpeed={handleCreatorSpeed}
          />,
          playbar.speed,
        )}
      {playbar?.play &&
        createPortal(
          <button
            className="play-toggle"
            aria-label={isPlaying ? "Pause" : "Play"}
            title="Play / pause · Space"
            onClick={onToggle}
          >
            {isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
          </button>,
          playbar.play,
        )}
      {playbar?.extras &&
        createPortal(
          <>
            <button
              type="button"
              className="icon-button creator-audio-picker"
              aria-label="Load audio"
              aria-busy={loadingAudio}
              title={
                loadingAudio ? "Loading audio…" : "Load audio for this track"
              }
              disabled={!audioTrack || loadingAudio}
              onClick={() => audioInput.current?.click()}
            >
              <Headphones size={19} aria-hidden="true" />
              <span>{loadingAudio ? "Loading…" : "Load audio"}</span>
            </button>
            {audioFile && (
              <button
                type="button"
                className="icon-button active"
                aria-label={`Unload ${audioFile.name}`}
                title={`Unload ${audioFile.name}`}
                disabled={loadingAudio}
                onClick={() => setLoadedAudio(undefined)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
            {audioId === undefined && recordingOver && !local && (
              <SyncButton syncing={sync.syncing} onSync={sync.start} />
            )}
            <button
              className={`icon-button${spectral ? " active" : ""}`}
              aria-label="Spectrogram"
              aria-pressed={spectral}
              title={spectral ? "Hide the spectrogram" : "Show the spectrogram"}
              onClick={() => showSpectrogram(!spectral)}
            >
              <AudioWaveform size={19} />
            </button>
          </>,
          playbar.extras,
        )}
      {sync.syncing && (
        <CreatorSyncLock progress={sync.progress} onCancel={sync.cancel} />
      )}
    </section>
  );
}
