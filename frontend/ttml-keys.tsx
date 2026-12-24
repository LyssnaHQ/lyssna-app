import {
  CREATOR_AUTOMATIONS,
  FETCHED_AUTOMATIONS,
  type CreatorAutomation,
  type CreatorAutomations,
} from "./creator-automations";
import { ButtonPins } from "./button-pins";
import { CREATOR_BUTTONS, type CreatorButton } from "./creator-buttons";
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import { dismissOnBackdrop } from "./backdrop";
import { createPortal } from "react-dom";
import {
  Gauge,
  GraduationCap,
  Keyboard,
  LayoutTemplate,
  Pin,
  FlaskConical,
  Move,
  RotateCcw,
  Search,
  Settings2,
  Timer,
  UserRound,
  WandSparkles,
  X,
} from "lucide-react";
import type { AutomationStart } from "./auto-fetch";
import { CreatorAccount, CreatorAccountButton } from "./creator-account";
import { IS_MAC, MODIFIER } from "./platform";
import {
  SettingRow,
  SettingsQuery,
  SettingsRange,
  Toggle,
} from "./setting-row";
import { DEFAULT_PRIMARY_SHARE } from "./ttml-creator-model";
import {
  SettingsSections,
  SettingsTabs,
  type SettingsSection,
} from "./settings-frame";
import {
  type TimingAssistance,
  timingAssistanceModes,
} from "./timing-assistance";

export const KEY_ACTIONS = [
  ["start", "Start word"],
  ["next", "End word and start next"],
  ["end", "End word"],
  ["previous", "Previous word"],
  ["following", "Next word"],
  ["lineUp", "Previous line"],
  ["lineDown", "Next line"],
  ["jumpBack", "Jump to previous word"],
  ["jumpForward", "Jump to next word"],
  ["replay", "Replay line"],
  ["slower", "Slower"],
  ["faster", "Faster"],
  ["normalSpeed", "Normal speed"],
  ["clear", "Clear word"],
] as const;
export type KeyAction = (typeof KEY_ACTIONS)[number][0];
export type KeyMap = Record<KeyAction, string>;

// AMLL TTML Tool's defaults, except replay, which AMLL has no key for.
export const DEFAULT_KEYS: KeyMap = {
  start: "f",
  next: "g",
  end: "h",
  previous: "a",
  following: "d",
  lineUp: "w",
  lineDown: "s",
  jumpBack: "r",
  jumpForward: "y",
  replay: "t",
  slower: "[",
  faster: "]",
  normalSpeed: "'",
  clear: "c",
};
// Arrows, Space, Backspace, Delete and Ctrl shortcuts stay fixed.
const RESERVED = new Set([
  "delete",
  " ",
  "arrowleft",
  "arrowright",
  "arrowup",
  "arrowdown",
  "backspace",
  "escape",
  "tab",
  "enter",
  "shift",
  "control",
  "alt",
  "meta",
]);

const KEYS_STORAGE = "lyssna.ttml-keys";

export function loadKeys(): KeyMap {
  try {
    const saved = JSON.parse(localStorage.getItem(KEYS_STORAGE) ?? "{}");
    const keys = { ...DEFAULT_KEYS };
    for (const [action] of KEY_ACTIONS)
      if (
        typeof saved?.[action] === "string" &&
        saved[action] &&
        !RESERVED.has(saved[action])
      )
        keys[action] = saved[action];
    return keys;
  } catch {
    return { ...DEFAULT_KEYS };
  }
}
export function saveKeys(keys: KeyMap) {
  try {
    localStorage.setItem(KEYS_STORAGE, JSON.stringify(keys));
  } catch {
    // The bindings still apply until the creator closes.
  }
}

export const actionFor = (keys: KeyMap, key: string) =>
  KEY_ACTIONS.find(([action]) => keys[action] === key)?.[0];

/** Gives `action` the key, swapping with any action that had it. */
export function rebind(keys: KeyMap, action: KeyAction, key: string): KeyMap {
  const holder = actionFor(keys, key);
  const next = { ...keys, [action]: key };
  if (holder && holder !== action) next[holder] = keys[action];
  return next;
}

export const keyLabel = (key: string) =>
  key === "delete" ? "Del" : key.length === 1 ? key.toUpperCase() : key;

const GROUPS: Record<string, KeyAction[]> = {
  Timing: ["start", "next", "end", "clear"],
  Moving: [
    "previous",
    "following",
    "lineUp",
    "lineDown",
    "jumpBack",
    "jumpForward",
    "replay",
  ],
  Speed: ["slower", "faster", "normalSpeed"],
};
const LABELS = Object.fromEntries(KEY_ACTIONS) as Record<KeyAction, string>;

const caps = (...names: string[]) =>
  names.map((name, index) => <kbd key={index}>{name}</kbd>);
const plus = <i key="+">+</i>;

const or = <i key="or">or</i>;
const modClick = (what: string) => [
  ...caps(MODIFIER),
  <i key="/">/</i>,
  ...caps("Shift"),
  <em key="c">+ click {what}</em>,
];

const FIXED_KEYS: [string, ReactNode][] = [
  ["Play or pause", caps("Space")],
  ["Move around", caps("←", "→", "↑", "↓")],
  ["Seek 3 seconds", [...caps("Shift"), plus, ...caps("←", "→")]],
  ["Clear the word's timing", caps("Backspace")],
  ["Save a version now", [...caps(MODIFIER), plus, ...caps("S")]],
  ["Undo", [...caps(MODIFIER), plus, ...caps("Z")]],
  [
    "Redo",
    IS_MAC
      ? [...caps("Cmd"), plus, ...caps("Shift"), plus, ...caps("Z")]
      : [...caps("Ctrl"), plus, ...caps("Y")],
  ],
];

// Typing only goes into the edit bar's fields, so letter keys stay free for
// timing everywhere else.
const editTips = (replayOnDoubleClick: boolean): [string, ReactNode][] => [
  ["Select a word", <em>Click</em>],
  [
    replayOnDoubleClick
      ? "Replay from a word while playing"
      : "Edit a word while playing",
    <em>Double-click</em>,
  ],
  ["Split, replace, join or move a word", <em>Right-click</em>],
  ["Play only that word", <em>Right-click spectrogram</em>],
  [
    "Word options on the spectrogram",
    [...caps("Shift"), plus, <em key="r">right-click</em>],
  ],
  ["Play from there", <em>Right-click empty spectrogram</em>],
  [
    "Edit the selected word",
    [...caps("F2"), or, ...caps(MODIFIER), plus, ...caps("E")],
  ],
  [
    "Type an em dash (—)",
    [...caps(IS_MAC ? "Option" : "Alt"), plus, ...caps("-")],
  ],
  ["Keep or undo the edit", [...caps("Enter"), or, ...caps("Esc")]],
  ["Add a line below", caps("Enter")],
  [
    "Delete the selected word",
    IS_MAC ? [...caps("Cmd"), plus, ...caps("Backspace")] : caps("Del"),
  ],
  ["Split a word into syllables", [<em key="t">type</em>, ...caps("|")]],
  ["Pick several words", modClick("words")],
  [
    "Merge picked words",
    [...caps("Shift"), plus, <em key="d">double-click</em>],
  ],
  ["Pick several lines", modClick("a line")],
  ["Select every line", [...caps(MODIFIER), plus, ...caps("A")]],
  ["Copy selected lines", [...caps(MODIFIER), plus, ...caps("C")]],
  ["Paste lines below the selection", [...caps(MODIFIER), plus, ...caps("V")]],
  ["Duplicate selected lines", [...caps(MODIFIER), plus, ...caps("D")]],
  ["Move words, lines or a section heading", <em>Drag</em>],
  [
    "Move a whole section",
    [...caps("Shift"), plus, <em key="d">drag its heading</em>],
  ],
];

const comboRows = (rows: [string, ReactNode][]) =>
  rows.map(([label, combo]) => (
    <SettingRow key={label} label={label}>
      <span className="ttml-settings-combo">
        {Array.isArray(combo)
          ? combo.map((part, index) => <Fragment key={index}>{part}</Fragment>)
          : combo}
      </span>
    </SettingRow>
  ));

type Tab = "Settings" | "Shortcuts" | "Profile" | "Controls";
// Only the website's creator signs in here; the app signs in from its Settings.
const TABS: readonly (readonly [Tab, typeof Settings2])[] = __LYSSNA_WEB__
  ? [
      ["Settings", Settings2],
      ["Shortcuts", Pin],
      ["Profile", UserRound],
      ["Controls", Keyboard],
    ]
  : [
      ["Settings", Settings2],
      ["Shortcuts", Pin],
      ["Controls", Keyboard],
    ];
const ICONS = {
  Account: UserRound,
  Automation: WandSparkles,
  Timing: Timer,
  Experimental: FlaskConical,
  Layout: LayoutTemplate,
  "Pinned buttons": Pin,
  Help: GraduationCap,
  Always: Keyboard,
  Moving: Move,
  Speed: Gauge,
  Editing: Keyboard,
};

const pinnedCount = (
  buttons: readonly (readonly [CreatorButton, string])[],
  unpinned: ReadonlySet<CreatorButton>,
) => {
  const shown = buttons.filter(([id]) => !unpinned.has(id)).length;
  return shown === buttons.length
    ? "All shown"
    : `${shown} of ${buttons.length} shown`;
};

export function CreatorSettingsDialog({
  onTour,
  classic,
  onClassic,
  predictAfterPause,
  onPredictAfterPause,
  replayOnDoubleClick,
  onReplayOnDoubleClick,
  automationStart,
  onAutomationStart,
  automations,
  onAutomation,
  autoBpm,
  onAutoBpm,
  suggestDuet,
  onSuggestDuet,
  primaryShare,
  onPrimaryShare,
  autoSplit,
  onAutoSplit,
  learnedCount,
  onForgetSplits,
  showFixSplits,
  onShowFixSplits,
  unpinned,
  onPin,
  assistance,
  onAssistance,
  keys,
  onChange,
  onClose,
}: {
  onTour: () => void;
  classic: boolean;
  onClassic: (on: boolean) => void;
  predictAfterPause: boolean;
  onPredictAfterPause: (on: boolean) => void;
  replayOnDoubleClick: boolean;
  onReplayOnDoubleClick: (on: boolean) => void;
  automationStart: AutomationStart;
  onAutomationStart: (start: AutomationStart) => void;
  automations: CreatorAutomations;
  onAutomation: (name: CreatorAutomation, on: boolean) => void;
  autoBpm: boolean;
  onAutoBpm: (on: boolean) => void;
  suggestDuet: boolean;
  onSuggestDuet: (on: boolean) => void;
  primaryShare: number;
  onPrimaryShare: (share: number) => void;
  autoSplit: boolean;
  onAutoSplit: (on: boolean) => void;
  learnedCount: number;
  onForgetSplits: () => void;
  showFixSplits: boolean;
  onShowFixSplits: (on: boolean) => void;
  unpinned: ReadonlySet<CreatorButton>;
  onPin: (ids: readonly CreatorButton[], on: boolean) => void;
  assistance: TimingAssistance;
  onAssistance: (next: TimingAssistance) => void;
  keys: KeyMap;
  onChange: (keys: KeyMap) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("Settings");
  const [query, setQuery] = useState("");
  const [listening, setListening] = useState<KeyAction | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const searching = !!query.trim();
  useEffect(() => {
    if (!listening) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const key = event.key.toLowerCase();
      if (key === "escape") return setListening(null);
      if (RESERVED.has(key) || event.ctrlKey || event.altKey || event.metaKey)
        return;
      onChange(rebind(keys, listening, key));
      setListening(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [listening, keys, onChange]);
  useEffect(() => {
    if (listening) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [listening, onClose]);
  const changed = KEY_ACTIONS.some(
    ([action]) => keys[action] !== DEFAULT_KEYS[action],
  );
  const keyRows = (group: keyof typeof GROUPS) =>
    GROUPS[group].map((action) => (
      <SettingRow
        key={action}
        label={LABELS[action]}
        keywords={keyLabel(keys[action])}
      >
        <button
          type="button"
          className={`ttml-keycap${listening === action ? " listening" : ""}${keys[action] !== DEFAULT_KEYS[action] ? " custom" : ""}`}
          aria-label={`${LABELS[action]} key`}
          title="Click, then press a new key. Keys already in use swap actions."
          onClick={() => setListening(listening === action ? null : action)}
          onBlur={() => setListening(null)}
        >
          {listening === action ? "Press a key" : keyLabel(keys[action])}
        </button>
      </SettingRow>
    ));
  const sections: SettingsSection<Tab>[] = [
    [
      "Settings",
      "Automation",
      [
        <SettingRow
          key="automate"
          label="When Creator opens"
          keywords="auto fetch prompt automate new drafts automation automatic genius sections singers splits syllables bpm tempo disable"
          help="Auto fetch starts new drafts with sections and singers from Genius, split syllables and the song's BPM. Edited drafts are never changed."
        >
          <select
            className="settings-select"
            aria-label="When Creator opens"
            value={automationStart}
            onChange={(event) =>
              onAutomationStart(event.target.value as AutomationStart)
            }
          >
            <option value="ask">Ask to run Auto fetch</option>
            <option value="always">Always run Auto fetch</option>
            <option value="off">Never run Auto fetch</option>
          </select>
        </SettingRow>,
        <SettingRow
          key="auto-bpm"
          label="Detect BPM automatically"
          keywords="tempo beat grid"
          help="Finds the song's tempo from its audio when the creator opens. A tempo you set yourself is kept."
        >
          <Toggle
            label="Detect BPM automatically"
            checked={automationStart !== "off" && autoBpm}
            disabled={automationStart === "off"}
            onChange={onAutoBpm}
          />
        </SettingRow>,
        <SettingRow
          key="auto-split"
          label="Auto-split new drafts"
          keywords="syllables automatic segment words"
          help="Split words into syllables when starting a new draft. Very fast words stay whole. Saved drafts and existing splits are kept."
        >
          <Toggle
            label="Auto-split new drafts"
            checked={automationStart !== "off" && autoSplit}
            disabled={automationStart === "off"}
            onChange={onAutoSplit}
          />
        </SettingRow>,
        ...CREATOR_AUTOMATIONS.map(([name, label, help, keywords]) => {
          const idle =
            automationStart === "off" && FETCHED_AUTOMATIONS.has(name);
          return (
            <SettingRow
              key={`creator-auto-${name}`}
              label={label}
              help={help}
              keywords={`automatic automation ${keywords}`}
            >
              <Toggle
                label={label}
                checked={!idle && automations[name]}
                disabled={idle}
                onChange={(on) => onAutomation(name, on)}
              />
            </SettingRow>
          );
        }),
      ],
    ],
    [
      "Settings",
      "Timing",
      [
        <SettingRow
          key="predictive"
          label="Predictive word after pause"
          help="After a pause, Start word begins up to 50 ms before your tap, but never before the singer's previous word ends."
        >
          <Toggle
            label="Predictive word after pause"
            checked={predictAfterPause}
            onChange={onPredictAfterPause}
          />
        </SettingRow>,
        <SettingRow
          key="replay-on-double-click"
          label="Double-click to play section"
          help="While audio is playing, double-click a timed word to replay from one second before it. Turn this off to edit the word while audio keeps playing."
        >
          <Toggle
            label="Double-click to play section"
            checked={replayOnDoubleClick}
            onChange={onReplayOnDoubleClick}
          />
        </SettingRow>,
        <SettingRow
          key="forget-splits"
          label="Remembered splits"
          keywords="forget all splits clear reset saved syllables dictionary"
          help={
            confirmForget
              ? `Forget saved splits for all ${learnedCount} words on this device? This can't be undone. Existing drafts stay as they are.`
              : `${learnedCount} saved ${learnedCount === 1 ? "word" : "words"} on this device. Forgetting them brings back the default suggestions.`
          }
        >
          {confirmForget ? (
            <>
              <button
                type="button"
                className="pill outline"
                onClick={() => setConfirmForget(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="pill outline"
                onClick={() => {
                  setConfirmForget(false);
                  onForgetSplits();
                }}
              >
                Confirm
              </button>
            </>
          ) : (
            <button
              type="button"
              className="pill outline"
              disabled={!learnedCount}
              onClick={() => setConfirmForget(true)}
            >
              Forget all splits
            </button>
          )}
        </SettingRow>,
      ],
    ],
    [
      "Settings",
      "Vocals",
      [
        <SettingRow
          key="suggest-duet"
          label="Use suggested Duet"
          keywords="singers Genius artists sides"
          help="Switches sides when the lead singer changes in sections from Genius. Background vocals follow the lead."
        >
          <Toggle
            label="Use suggested Duet"
            checked={suggestDuet}
            onChange={onSuggestDuet}
          />
        </SettingRow>,
        <SettingRow
          key="primary-share"
          label="Minimum lead share for main artist"
          keywords="singers Genius duet threshold"
          help="If the song's first artist sings less than this share of the lead lines, whoever sings most takes the main side. At 0% the first artist always does."
        >
          <SettingsRange
            label="Minimum lead share for main artist"
            min={0}
            max={100}
            value={primaryShare}
            fallback={DEFAULT_PRIMARY_SHARE}
            unit="%"
            onChange={onPrimaryShare}
          />
        </SettingRow>,
      ],
    ],
    [
      "Settings",
      "Experimental",
      [
        <SettingRow
          key="timing-assistance"
          label="Timing assistance"
          help="Nudges timing toward the audio. The spectrogram assistant moves dragged word edges to where the voice comes in or stops; beatline snapping moves taps and drags onto the beat grid. Hold Shift to skip it."
          keywords="snap beat grid bpm spectrogram assistant"
        >
          <select
            className="settings-select"
            aria-label="Timing assistance"
            value={assistance.mode}
            onChange={(event) =>
              onAssistance({
                ...assistance,
                mode: event.target.value as TimingAssistance["mode"],
              })
            }
          >
            {Object.entries(timingAssistanceModes).map(([mode, label]) => (
              <option key={mode} value={mode}>
                {label}
              </option>
            ))}
          </select>
        </SettingRow>,
        ...(assistance.mode === "spectrum"
          ? (
              [
                [
                  "softness",
                  "Softness",
                  "How much of the way a time moves toward the change it finds. 100% leaves it where you put it.",
                ],
                [
                  "accuracy",
                  "Accuracy",
                  "Higher only moves times to clear changes in the voice.",
                ],
              ] as const
            ).map(([key, label, help]) => (
              <SettingRow key={key} label={label} help={help}>
                <span className="settings-range">
                  <input
                    type="range"
                    aria-label={label}
                    min={0}
                    max={100}
                    value={assistance[key]}
                    style={{ "--fill": `${assistance[key]}%` } as CSSProperties}
                    onChange={(event) =>
                      onAssistance({
                        ...assistance,
                        [key]: Number(event.target.value),
                      })
                    }
                  />
                  <output>{assistance[key]}%</output>
                </span>
              </SettingRow>
            ))
          : []),
        <SettingRow
          key="fix-splits"
          label="Fix splits"
          help={
            'Show the button that corrects existing syllable splits using your saved splits and the dictionary. For unknown words ending in "ing", it can move the last split up to 50 ms earlier.'
          }
        >
          <Toggle
            label="Fix splits"
            checked={showFixSplits}
            onChange={onShowFixSplits}
          />
        </SettingRow>,
      ],
    ],
    [
      "Settings",
      "Layout",
      [
        <SettingRow
          key="classic"
          label="Separate Lyrics, Sync and Preview tabs"
        >
          <Toggle
            label="Separate Lyrics, Sync and Preview tabs"
            checked={classic}
            onChange={onClassic}
          />
        </SettingRow>,
      ],
    ],
    [
      "Shortcuts",
      "Pinned buttons",
      CREATOR_BUTTONS.map(([group, title, buttons]) => (
        <SettingRow
          key={`creator-buttons-${group}`}
          stacked
          label={title}
          help={pinnedCount(buttons, unpinned)}
          keywords={`pin unpin hide toolbar ${buttons.map(([, label]) => label).join(" ")}`}
        >
          <ButtonPins
            label={title}
            buttons={buttons}
            unpinned={unpinned}
            onPin={onPin}
          />
        </SettingRow>
      )),
    ],
    [
      "Settings",
      "Help",
      [
        <SettingRow
          key="walkthrough"
          label="Walkthrough"
          help="Learn how to time words and use the editor."
        >
          <button type="button" className="pill outline" onClick={onTour}>
            Start walkthrough
          </button>
        </SettingRow>,
      ],
    ],
    ...(__LYSSNA_WEB__
      ? ([
          ["Profile", "Account", [<CreatorAccount key="account" />]],
        ] satisfies SettingsSection<Tab>[])
      : []),
    ["Controls", "Timing", keyRows("Timing")],
    ["Controls", "Always", comboRows(FIXED_KEYS)],
    ["Controls", "Moving", keyRows("Moving")],
    ["Controls", "Speed", keyRows("Speed")],
    ["Controls", "Editing", comboRows(editTips(replayOnDoubleClick))],
  ];
  const root = document.querySelector(".application") ?? document.body;
  return createPortal(
    <div className="modal-backdrop lyrics-settings-backdrop" {...dismissOnBackdrop(onClose)}>
      <section
        className="lyrics-settings ttml-creator-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ttml-settings-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="lyrics-settings-head">
          <h2 id="ttml-settings-title">
            <Settings2 size={20} />
            TTML Creator settings
          </h2>
          {tab === "Shortcuts" && !searching && (
            <button
              type="button"
              className="pill outline ttml-reset-keys"
              disabled={!unpinned.size}
              onClick={() => onPin([...unpinned], true)}
              title="Pin every button again"
              aria-label="Pin all"
            >
              <Pin size={14} aria-hidden="true" />
              <span>Pin all</span>
            </button>
          )}
          {tab === "Controls" && !searching && (
            <button
              type="button"
              className="pill outline ttml-reset-keys"
              disabled={!changed}
              onClick={() => onChange({ ...DEFAULT_KEYS })}
              title="Reset keys"
              aria-label="Reset keys"
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>Reset keys</span>
            </button>
          )}
          <div className="lyrics-settings-head-actions">
            {__LYSSNA_WEB__ && (
              <CreatorAccountButton
                onOpen={() => {
                  setTab("Profile");
                  setQuery("");
                }}
              />
            )}
            <label className="lyrics-settings-search">
              <Search size={15} />
              <input
                aria-label="Search settings"
                placeholder="Search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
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
          active={searching ? null : tab}
          onSelect={(next) => {
            setTab(next);
            setQuery("");
          }}
        />
        <div className="lyrics-settings-scroll">
          <SettingsQuery.Provider value={query}>
            <SettingsSections
              sections={sections.filter(([key]) => searching || key === tab)}
              searching={searching}
              icons={ICONS}
              className={
                tab === "Controls" && !searching ? "ttml-controls-grid" : ""
              }
            />
          </SettingsQuery.Provider>
        </div>
      </section>
    </div>,
    root,
  );
}
