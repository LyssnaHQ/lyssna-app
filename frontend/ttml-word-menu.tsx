import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { dismissOnBackdrop } from "./backdrop";
import {
  BookOpen,
  Check,
  ChevronRight,
  Info,
  type LucideIcon,
} from "lucide-react";
import { rpc } from "./bridge";
import { syllableGuide } from "./syllable-guide";
import {
  type LearnedSplits,
  cutAt,
  learnedKey,
  sharedWord,
  fitSplitToTiming,
  learnFrom,
  suggestSplit,
} from "./ttml-syllables";
import {
  type CreatorUnit,
  type GeniusChanges,
  romajiSyllables,
  splitDetails,
} from "./ttml-creator-model";

export interface MenuAction {
  label: string;
  run?: () => void;
  disabled?: boolean;
  checked?: boolean;
  icon?: LucideIcon;
  /** Opens beside the item on hover instead of running. */
  submenu?: MenuAction[];
}

function MenuItems({
  actions,
  onClose,
  onEnter,
  open,
}: {
  actions: MenuAction[];
  onClose: () => void;
  onEnter?: (action: MenuAction, item: HTMLElement) => void;
  open?: string;
}) {
  return actions.map((action) => (
    <button
      key={action.label}
      data-label={action.label}
      role="menuitem"
      aria-haspopup={action.submenu ? "menu" : undefined}
      aria-expanded={action.submenu ? open === action.label : undefined}
      disabled={action.disabled}
      onMouseEnter={(event) => onEnter?.(action, event.currentTarget)}
      onClick={(event) => {
        if (action.submenu) {
          onEnter?.(action, event.currentTarget);
          return;
        }
        onClose();
        action.run?.();
      }}
    >
      {action.icon && <action.icon size={15} className="ttml-menu-icon" />}
      <span className="ttml-menu-label">{action.label}</span>
      {action.submenu ? (
        <ChevronRight size={14} className="menu-chevron" />
      ) : (
        action.checked && <Check size={14} className="menu-chevron" />
      )}
    </button>
  ));
}

const menuItems = (menu: Element | null | undefined) =>
  Array.from(
    menu?.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    ) ?? [],
  );

// The item's height, the whole menu's sides, so the side menu sits flush.
const besideMenu = (item: HTMLElement) => {
  const row = item.getBoundingClientRect();
  const menu = item.closest(".ttml-menu")?.getBoundingClientRect() ?? row;
  return new DOMRect(menu.left, row.top, menu.width, row.height);
};

function SubMenu({
  action,
  from,
  focused,
  onClose,
}: {
  action: MenuAction;
  from: DOMRect;
  /** Opened from the keyboard, so its first item takes focus. */
  focused?: boolean;
  onClose: () => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: from.right, top: from.top - 6 });
  useLayoutEffect(() => {
    const box = element.current?.getBoundingClientRect();
    if (!box) return;
    // Like a file explorer: to the right, else flipped to the left.
    const left =
      from.right + box.width + 8 <= innerWidth
        ? from.right
        : Math.max(8, from.left - box.width);
    setPlace({
      left,
      top: Math.max(8, Math.min(from.top - 6, innerHeight - box.height - 8)),
    });
  }, [from]);
  useEffect(() => {
    if (focused) menuItems(element.current)[0]?.focus();
  }, [focused, action]);
  return (
    <div
      ref={element}
      className="song-menu popover ttml-menu ttml-submenu"
      role="menu"
      aria-label={action.label}
      style={place}
    >
      <div className="ttml-menu-group">
        <MenuItems actions={action.submenu ?? []} onClose={onClose} />
      </div>
    </div>
  );
}

export function WordMenu({
  x,
  y,
  groups,
  label = "Word actions",
  onClose,
}: {
  x: number;
  y: number;
  groups: MenuAction[][];
  label?: string;
  onClose: () => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: x, top: y });
  const [open, setOpen] = useState<{
    action: MenuAction;
    from: DOMRect;
    item: HTMLElement;
    focused?: boolean;
  }>();
  const openRef = useRef(open);
  openRef.current = open;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  useLayoutEffect(() => {
    const box = element.current?.getBoundingClientRect();
    if (!box) return;
    setPlace({
      left: Math.max(8, Math.min(x, innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(y, innerHeight - box.height - 8)),
    });
  }, [x, y]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key] ?? 0;
      const sideways = event.key === "ArrowRight" || event.key === "ArrowLeft";
      if (!step && !sideways) return;
      event.preventDefault();
      event.stopPropagation();
      const focus = document.activeElement;
      const inside = focus?.closest(".ttml-submenu");
      if (step) {
        const items = menuItems(inside ?? element.current);
        const at = items.indexOf(focus as HTMLButtonElement);
        items[
          at < 0
            ? step > 0
              ? 0
              : items.length - 1
            : (at + step + items.length) % items.length
        ]?.focus();
        if (!inside) setOpen(undefined);
      } else if (event.key === "ArrowLeft") {
        const opener = openRef.current?.item;
        setOpen(undefined);
        if (inside) opener?.focus();
      } else if (!inside && focus instanceof HTMLElement) {
        const action = groupsRef.current
          .flat()
          .find((each) => each.label === focus.dataset.label);
        if (action?.submenu)
          setOpen({
            action,
            from: besideMenu(focus),
            item: focus,
            focused: true,
          });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <>
      <div
        className="popover-dismiss"
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <div
        ref={element}
        className="song-menu popover ttml-menu"
        role="menu"
        aria-label={label}
        style={place}
      >
        {groups.filter((group) => group.length).map((group, index) => (
          <div key={index} className="ttml-menu-group">
            <MenuItems
              actions={group}
              onClose={onClose}
              open={open?.action.label}
              onEnter={(action, item) =>
                setOpen(
                  action.submenu
                    ? { action, from: besideMenu(item), item }
                    : undefined,
                )
              }
            />
          </div>
        ))}
      </div>
      {open && (
        <SubMenu
          action={open.action}
          from={open.from}
          focused={open.focused}
          onClose={onClose}
        />
      )}
    </>
  );
}

const SPLIT_KEY = "lyssna.ttml-split-options";
const REPLACE_KEY = "lyssna.ttml-replace-options";

function loadChoices<K extends string>(
  key: string,
  defaults: Record<K, boolean>,
): Record<K, boolean> {
  const next = { ...defaults };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (saved && typeof saved === "object")
      for (const name of Object.keys(defaults) as K[]) {
        const value = (saved as Record<string, unknown>)[name];
        if (typeof value === "boolean") next[name] = value;
      }
  } catch {
    // Unreadable choices fall back to the defaults.
  }
  return next;
}

function saveChoices(key: string, choices: Record<string, boolean>) {
  try {
    localStorage.setItem(key, JSON.stringify(choices));
  } catch {
    // The choice still applies this time.
  }
}

export interface SplitChoice {
  offsets: number[];
  automatic?: number[];
  applyAll: boolean;
  ignoreCase: boolean;
  learned?: { key: string; offsets: number[] };
}

export interface ReplaceChoice {
  value: string;
  replaceAll: boolean;
  matchCase: boolean;
}

export interface AddArtistChoice {
  artist: string;
  together: boolean;
}

export function AddArtistDialog({
  title,
  currentSinger,
  choices = [],
  onConfirm,
  onClose,
}: {
  title: string;
  currentSinger?: string;
  choices?: string[];
  onConfirm: (choice: AddArtistChoice) => void;
  onClose: () => void;
}) {
  const [artist, setArtist] = useState("");
  const [together, setTogether] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const submit = (name = artist) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onConfirm({ artist: trimmed, together });
  };

  return (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(onClose)}>
      <form
        className="ttml-dialog"
        role="dialog"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <h3>{title}</h3>
        <label className="ttml-field">
          Artist name:
          <input
            ref={input}
            value={artist}
            spellCheck={false}
            onChange={(event) => setArtist(event.target.value)}
          />
        </label>
        {choices.length > 0 && (
          <div className="ttml-singer-choices" role="group" aria-label="Artists">
            {choices.map((choice) => (
              <button
                key={choice}
                type="button"
                onClick={() => submit(choice)}
              >
                {choice}
              </button>
            ))}
          </div>
        )}
        {currentSinger && (
          <label className="ttml-check">
            <input
              type="checkbox"
              checked={together}
              onChange={(event) => setTogether(event.target.checked)}
            />
            Sing together with {currentSinger}
          </label>
        )}
        <div className="ttml-dialog-row end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!artist.trim()}>
            Add
          </button>
        </div>
      </form>
    </div>
  );
}

export function ReplaceDialog({
  word,
  onConfirm,
  onClose,
}: {
  word: string;
  onConfirm: (choice: ReplaceChoice) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(word);
  const [saved] = useState(() =>
    loadChoices(REPLACE_KEY, { replaceAll: false, matchCase: false }),
  );
  const [replaceAll, setReplaceAll] = useState(saved.replaceAll);
  const [matchCase, setMatchCase] = useState(saved.matchCase);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.select(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const confirm = () => {
    saveChoices(REPLACE_KEY, { replaceAll, matchCase });
    onConfirm({ value, replaceAll, matchCase });
  };

  return (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(onClose)}>
      <form
        className="ttml-dialog"
        role="dialog"
        aria-label="Replace word"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
      >
        <h3>Replace word</h3>
        <label className="ttml-field">
          New word:
          <input
            ref={input}
            value={value}
            spellCheck={false}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <label className="ttml-check">
          <input
            type="checkbox"
            checked={replaceAll}
            onChange={(event) => setReplaceAll(event.target.checked)}
          />
          Replace all identical words
        </label>
        <label className={`ttml-check${replaceAll ? "" : " off"}`}>
          <input
            type="checkbox"
            checked={matchCase}
            disabled={!replaceAll}
            onChange={(event) => setMatchCase(event.target.checked)}
          />
          Match case
        </label>
        <div className="ttml-dialog-row end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Confirm
          </button>
        </div>
      </form>
    </div>
  );
}

function SplitPoints({
  word,
  cuts,
  onChange,
  disabled,
}: {
  word: string;
  cuts: Set<number>;
  onChange: (cuts: Set<number>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="ttml-splitter" aria-label="Split points">
      {Array.from(word, (char, index) => (
        <span key={index} className="ttml-split-char">
          {index > 0 && (
            <button
              className={`ttml-split-gap${cuts.has(index) ? " on" : ""}`}
              disabled={disabled}
              aria-label={`Split before letter ${index + 1}`}
              aria-pressed={cuts.has(index)}
              onClick={() => {
                const next = new Set(cuts);
                if (!next.delete(index)) next.add(index);
                onChange(next);
              }}
            />
          )}
          {char}
        </span>
      ))}
    </div>
  );
}

function SharedSplit({
  word,
  initial,
  onBack,
  onSaved,
}: {
  word: string;
  initial: number[];
  onBack: () => void;
  onSaved: () => void;
}) {
  const [cuts, setCuts] = useState(() => new Set(initial));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const parts = cutAt(
    word,
    [...cuts].sort((a, b) => a - b),
  );
  const entry = syllableGuide().dictionary.get(word);
  let at = 0;
  const current =
    entry === undefined
      ? undefined
      : cutAt(
          word,
          (Array.isArray(entry) ? entry : [entry])
            .filter((n) => n > 0)
            .map((n) => (at += n)),
        );
  const save = async () => {
    if (saving || saved) return;
    setSaving(true);
    setError("");
    try {
      await rpc("lyssna_review", {
        method: "put",
        path: `/v1/admin/syllables/words/${word}`,
        body: { parts, note: note.trim() || undefined },
      });
      // Use the acknowledged edit while the next guide version propagates.
      const lengths = parts.slice(0, -1).map((part) => part.length);
      syllableGuide().dictionary.set(
        word,
        lengths.length > 1 ? lengths : (lengths[0] ?? 0),
      );
      setSaved(true);
      onSaved();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : "Couldn't save the shared split.",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <h3>Shared syllable dictionary</h3>
      <p className="ttml-dialog-note">
        <Info size={16} />
        Changes apply to everyone using Lyssna. This does not edit your draft or
        personal splits.
      </p>
      <SplitPoints
        word={word}
        cuts={cuts}
        onChange={setCuts}
        disabled={saving || saved}
      />
      {saved ? (
        <p role="status">
          Saved <strong>{parts.join("/")}</strong> for everyone.
        </p>
      ) : (
        <>
          <div className="ttml-dialog-row ttml-shared-current">
            <span>
              {current
                ? `Current split: ${current.join("/")}`
                : syllableGuide().version
                  ? "No shared entry"
                  : "Couldn't load the shared dictionary"}
            </span>
            <button
              type="button"
              disabled={saving || !cuts.size}
              onClick={() => setCuts(new Set())}
            >
              Keep whole
            </button>
          </div>
          <label className="ttml-field">
            Reason (optional)
            <input
              value={note}
              maxLength={300}
              disabled={saving}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
        </>
      )}
      <div className="ttml-dialog-row end">
        <button type="button" disabled={saving} onClick={onBack}>
          Back to split
        </button>
        {!saved && (
          <button
            className="primary"
            type="button"
            disabled={saving || current?.join("/") === parts.join("/")}
            onClick={save}
          >
            {saving
              ? "Saving..."
              : `${current ? "Update" : "Add"} ${parts.join("/")} for everyone`}
          </button>
        )}
      </div>
    </>
  );
}

export function SplitDialog({
  adjust = false,
  units,
  index,
  learned,
  moderator = false,
  onConfirm,
  onClose,
  onForget,
}: {
  /** Moves the cuts of the whole, already split word. */
  adjust?: boolean;
  units: CreatorUnit[];
  index: number;
  learned: LearnedSplits;
  /** Moderators can edit the shared syllable dictionary from here. */
  moderator?: boolean;
  onConfirm: (choice: SplitChoice) => void;
  onClose: () => void;
  /** Drops the remembered split for this word. */
  onForget?: (key: string) => void;
}) {
  const details = splitDetails(units, index);
  const { start, end } = details;
  const whole = details.word.text;
  const unit = adjust ? details.word : units[index];
  const word = unit.text;
  const sharedKey = sharedWord(learnedKey(whole));
  const canShare =
    moderator &&
    sharedKey.length <= 40 &&
    /^[a-z]+(?:'[a-z]+)*$/.test(sharedKey);
  const [shared, setShared] = useState<number[]>();
  const [remembered, setRemembered] = useState(
    () => !!onForget && learnedKey(word) in learned,
  );
  const [full, setFull] = useState(() => suggestSplit(word, learned));
  const suggestion = fitSplitToTiming(word, full, unit);
  const [offsets, setOffsets] = useState<Set<number>>(
    () => new Set(adjust ? details.cuts : suggestion),
  );
  const [options, setOptions] = useState(() =>
    loadChoices(SPLIT_KEY, {
      applyAll: false,
      remember: true,
      ignoreCase: true,
    }),
  );
  const suggested =
    offsets.size === suggestion.length &&
    suggestion.every((at) => offsets.has(at));
  const unchanged =
    offsets.size === details.cuts.length &&
    details.cuts.every((at) => offsets.has(at));
  const title = adjust ? "Adjust split" : "Split word";
  const update = (patch: Partial<typeof options>) =>
    setOptions((current) => ({ ...current, ...patch }));
  const confirm = () => {
    const list = [...offsets].sort((a, b) => a - b);
    saveChoices(SPLIT_KEY, options);
    onConfirm({
      offsets: list,
      automatic: suggested ? full : undefined,
      applyAll: !adjust && options.applyAll,
      ignoreCase: options.ignoreCase,
      learned: options.remember
        ? learnFrom(word, suggested ? full : list)
        : undefined,
    });
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(onClose)}>
      <div
        className="ttml-dialog ttml-word-split"
        role="dialog"
        aria-label={
          canShare && shared ? "Shared syllable dictionary" : title
        }
        onClick={(event) => event.stopPropagation()}
      >
        {canShare && shared ? (
          <SharedSplit
            word={sharedKey}
            initial={shared}
            onBack={() => setShared(undefined)}
            onSaved={() => {
              if (adjust || end - start !== 1 || remembered) return;
              const next = suggestSplit(word, {});
              setFull(next);
              setOffsets(new Set(fitSplitToTiming(word, next, unit)));
            }}
          />
        ) : (
          <>
            <h3>{title}</h3>
            <p className="ttml-dialog-note">
              <Info size={16} />
              {adjust
                ? "Moving a split keeps the timing. Adding or removing one shares out the time around it."
                : suggestion.length < full.length
                  ? suggestion.length
                    ? "Fewer splits are suggested to fit this word's timing. You can adjust the split points."
                    : "This word is too quick for an automatic split. You can still split it manually."
                  : "After splitting, the new syllables evenly divide the original word's start and end time."}
            </p>
            <SplitPoints word={word} cuts={offsets} onChange={setOffsets} />
            <div className="ttml-dialog-row end">
              {canShare && (
                <button
                  type="button"
                  onClick={() => {
                    let at = 0;
                    const cuts =
                      adjust || end - start === 1
                        ? suggested
                          ? full
                          : [...offsets].sort((a, b) => a - b)
                        : units
                            .slice(start, end - 1)
                            .map(
                              (part) => (at += Array.from(part.text).length),
                            );
                    setShared(learnFrom(whole, cuts).offsets);
                  }}
                >
                  <BookOpen size={15} /> Shared dictionary
                </button>
              )}
              <button
                disabled={!suggestion.length || suggested}
                onClick={() => setOffsets(new Set(suggestion))}
                title={
                  suggestion.length
                    ? "Fill in the suggested syllable splits"
                    : full.length
                      ? "Too fast for an automatic split"
                      : "No syllable split found for this word"
                }
              >
                Syllable split
              </button>
              {remembered && (
                <button
                  title="Stop suggesting the split you saved for this word"
                  onClick={() => {
                    onForget?.(learnedKey(word));
                    setRemembered(false);
                    const fresh = suggestSplit(word, {});
                    setFull(fresh);
                    setOffsets(new Set(fitSplitToTiming(word, fresh, unit)));
                  }}
                >
                  Forget split
                </button>
              )}
            </div>
            {!adjust && (
              <label className="ttml-check">
                <input
                  type="checkbox"
                  checked={options.applyAll}
                  onChange={(event) =>
                    update({ applyAll: event.target.checked })
                  }
                />
                {suggested
                  ? "Split all identical words using each word's timing"
                  : "Apply this split to all identical words"}
              </label>
            )}
            <label className="ttml-check">
              <input
                type="checkbox"
                checked={options.remember}
                onChange={(event) => update({ remember: event.target.checked })}
              />
              {suggested && suggestion.length < full.length
                ? "Remember the full split for slower words"
                : "Remember this split"}
            </label>
            {!adjust && (
              <label className={`ttml-check${options.applyAll ? "" : " off"}`}>
                <input
                  type="checkbox"
                  checked={options.ignoreCase}
                  disabled={!options.applyAll}
                  onChange={(event) =>
                    update({ ignoreCase: event.target.checked })
                  }
                />
                Ignore case
              </label>
            )}
            <div className="ttml-dialog-row end">
              <button onClick={onClose}>Cancel</button>
              <button
                className="primary"
                disabled={adjust ? unchanged : !offsets.size}
                onClick={confirm}
              >
                Confirm
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Splits a word's reading into pieces that are timed one by one. */
export function ReadingSplitDialog({
  word,
  reading,
  matches = 0,
  onConfirm,
  onClose,
}: {
  word: string;
  reading: string;
  /** Other words with the same reading. */
  matches?: number;
  onConfirm: (reading: string, everywhere: boolean) => void;
  onClose: () => void;
}) {
  const [everywhere, setEverywhere] = useState(true);
  const chars = Array.from(reading.replace(/\|/g, ""));
  const [offsets, setOffsets] = useState<Set<number>>(() => {
    const given = new Set<number>();
    let at = 0;
    for (const char of reading) {
      if (char === "|") given.add(at);
      else at++;
    }
    return given;
  });
  const suggestion = romajiSyllables(chars.join(""));
  const toggle = (at: number) =>
    setOffsets((current) => {
      const next = new Set(current);
      if (!next.delete(at)) next.add(at);
      return next;
    });
  const confirm = () =>
    onConfirm(
      chars.map((char, index) => (offsets.has(index) ? `|${char}` : char)).join(""),
      matches > 0 && everywhere,
    );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(onClose)}>
      <div
        className="ttml-dialog"
        role="dialog"
        aria-label="Split reading"
        onClick={(event) => event.stopPropagation()}
      >
        <h3>Split reading of {word}</h3>
        <p className="ttml-dialog-note">
          <Info size={16} />
          Each piece is timed on its own while syncing; the word keeps one
          start and end. Untimed pieces share the word's time evenly.
        </p>
        <div className="ttml-splitter" aria-label="Split points">
          {chars.map((char, index) => (
            <span key={index} className="ttml-split-char">
              {index > 0 && (
                <button
                  className={`ttml-split-gap${offsets.has(index) ? " on" : ""}`}
                  aria-label={`Split before letter ${index + 1}`}
                  aria-pressed={offsets.has(index)}
                  onClick={() => toggle(index)}
                />
              )}
              {char}
            </span>
          ))}
        </div>
        <div className="ttml-dialog-row end">
          <button
            disabled={!suggestion.length}
            onClick={() => setOffsets(new Set(suggestion))}
            title="Split where each syllable starts"
          >
            Syllable split
          </button>
          <button
            disabled={!offsets.size}
            onClick={() => setOffsets(new Set())}
          >
            Join all
          </button>
        </div>
        {matches > 0 && (
          <label className="ttml-check">
            <input
              type="checkbox"
              checked={everywhere}
              onChange={(event) => setEverywhere(event.target.checked)}
            />
            Split the {matches} other {matches === 1 ? "word" : "words"} read "
            {chars.join("")}" the same way
          </label>
        )}
        <div className="ttml-dialog-row end">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={confirm}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * What Sections or Lyrics fixes from Genius changed, beside the draft so
 * each change can be looked at before keeping it.
 */
export function GeniusReview({
  changes,
  onGo,
  onKeep,
  onUndo,
  canUndo = true,
  onMakeLeads,
  onAddMissing,
  onFix,
  onIgnore,
}: {
  changes: GeniusChanges;
  onGo: (line: number) => void;
  onKeep: () => void;
  onUndo: () => void;
  /** Off once the draft was edited by hand, which Undo would discard. */
  canUndo?: boolean;
  /** Makes these lines background vocals, or lead lines. */
  onMakeLeads: (lines: number[], background: boolean) => void;
  onAddMissing: () => void;
  /** Brings a line in line with Genius, as the review worked it out. */
  onFix: (each: GeniusChanges["differs"][number]) => void;
  /** Stops listing a difference, where Genius has it wrong. */
  onIgnore: (each: GeniusChanges["differs"][number]) => void;
}) {
  const go = (line: number, label: string, key: string | number) => (
    <button
      key={key}
      className="ttml-review-chip"
      title={`Go to line ${line + 1}`}
      onClick={() => onGo(line)}
    >
      {label}
    </button>
  );
  const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;
  const [showEarlier, setShowEarlier] = useState(false);
  const title =
    changes.kind === "sections" ? "Sections from Genius" : "Lyrics from Genius";
  return (
    <div
      className="ttml-dialog ttml-review"
      role="dialog"
      aria-label={title}
    >
      <h3>{title}</h3>
      {changes.kind === "sections" && (
        <section>
          <h4>
            {changes.sections.length
              ? plural(changes.sections.length, "section", "sections")
              : "No new sections"}
          </h4>
          <div className="ttml-review-chips">
            {changes.sections.map((each, index) =>
              go(each.line, `${each.line + 1} · ${each.part}`, index),
            )}
          </div>
        </section>
      )}
      {changes.kind === "lyrics" &&
        !changes.backgrounds.length &&
        !changes.commas.length &&
        !changes.leads.length &&
        !changes.echoes.length &&
        !changes.missing.length &&
        !changes.differs.length && (
          <section>
            <h4>Your lyrics already match Genius</h4>
          </section>
        )}
      {changes.backgrounds.length > 0 && (
        <section>
          <h4>
            Moved to background vocals ({changes.backgrounds.length})
          </h4>
          <div className="ttml-review-chips">
            {changes.backgrounds.map((each, index) =>
              go(each.line, `${each.line + 1} · ${each.text}`, index),
            )}
          </div>
        </section>
      )}
      {changes.singers.map((group) => (
        <section key={group.voice}>
          <h4>
            Sung by {group.voice} ({plural(group.lines.length, "line", "lines")})
          </h4>
          <div className="ttml-review-chips">
            {group.lines.map((line) => go(line, `${line + 1}`, line))}
          </div>
        </section>
      ))}
      {changes.leads.length > 0 && (
        <section>
          <h4>Background lines Genius sings as main lines</h4>
          <div className="ttml-review-chips">
            {changes.leads.map((each) =>
              go(each.line, `${each.line + 1} · ${each.text}`, each.line),
            )}
          </div>
          <button
            className="ttml-review-action"
            onClick={() =>
              onMakeLeads(
                changes.leads.map((each) => each.line),
                false,
              )
            }
          >
            Make {changes.leads.length === 1 ? "it a main line" : "them main lines"}
          </button>
        </section>
      )}
      {changes.echoes.length > 0 && (
        <section>
          <h4>Main lines Genius has in brackets</h4>
          <div className="ttml-review-chips">
            {changes.echoes.map((each) =>
              go(each.line, `${each.line + 1} · ${each.text}`, each.line),
            )}
          </div>
          <button
            className="ttml-review-action"
            onClick={() =>
              onMakeLeads(
                changes.echoes.map((each) => each.line),
                true,
              )
            }
          >
            Make {changes.echoes.length === 1 ? "it a background vocal" : "them background vocals"}
          </button>
        </section>
      )}
      {changes.missing.length > 0 && (
        <section>
          <h4>On Genius but missing from your draft</h4>
          <div className="ttml-review-chips">
            {changes.missing.map((each, index) =>
              go(
                Math.max(each.after, 0),
                `${each.after + 1} · ${each.background ? `(${each.text})` : each.text}`,
                index,
              ),
            )}
          </div>
          <button className="ttml-review-action" onClick={onAddMissing}>
            Add {changes.missing.length === 1 ? "it" : "them"}, untimed
          </button>
        </section>
      )}
      {changes.differs.length > 0 && (
        <section>
          <h4>Differs from Genius</h4>
          <div className="ttml-review-chips">
            {changes.differs.map((each) => (
              <span key={each.line} className="ttml-review-pair">
                {go(each.line, `${each.line + 1} · Genius: ${each.genius}`, "go")}
                {each.fixable && (
                  <button
                    className="ttml-review-chip primary"
                    title="Put in what this line lacks; timings stay"
                    onClick={() => onFix(each)}
                  >
                    Fix
                  </button>
                )}
                <button
                  className="ttml-review-chip"
                  title="Genius has it wrong; stop pointing this out"
                  onClick={() => onIgnore(each)}
                >
                  Ignore
                </button>
              </span>
            ))}
          </div>
        </section>
      )}
      {changes.commas.length > 0 && (
        <section>
          <h4>Removed a comma left at the end of the line</h4>
          <div className="ttml-review-chips">
            {changes.commas.map((line) => go(line, `${line + 1}`, line))}
          </div>
        </section>
      )}
      {changes.mixed.length > 0 && (
        <section>
          <h4>Words sung by another voice</h4>
          <div className="ttml-review-chips">
            {changes.mixed.map((line) => go(line, `${line + 1}`, line))}
          </div>
        </section>
      )}
      {changes.earlier.length > 0 && (
        <section>
          <button
            className="ttml-review-action"
            aria-expanded={showEarlier}
            onClick={() => setShowEarlier(!showEarlier)}
          >
            {showEarlier ? "Hide" : "Show"} what was already there (
            {changes.earlier.length})
          </button>
          {showEarlier && (
            <div className="ttml-review-chips">
              {changes.earlier.map((each, index) =>
                go(each.line, `${each.line + 1} · ${each.label}`, index),
              )}
            </div>
          )}
        </section>
      )}
      <div className="ttml-dialog-row end">
        {canUndo && (
          <button onClick={onUndo} title="Put the draft back as it was">
            Undo
          </button>
        )}
        <button className="primary" onClick={onKeep}>
          Keep
        </button>
      </div>
    </div>
  );
}
