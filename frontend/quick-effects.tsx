import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Check, Pin } from "lucide-react";
import {
  ANIMATOR_PRESETS,
  ANIMATOR_PRESET_LABELS,
  choosePreset,
  presetOf,
} from "./animator-tuning";
import { popPin } from "./pin-pop";
import {
  activeFont,
  storedFonts,
  suggestedFonts,
  type StoredFont,
} from "./custom-fonts";
import {
  AnimatorIcon,
  FontIcon,
  LanguageIcon,
  PINNABLE_EFFECTS,
  StylingIcon,
} from "./toolbar-icons";
import {
  translationMode,
  translationModes,
  translationPatch,
} from "./translations";
import type { Settings } from "./types";
import { WORD_FILTERS } from "./word-filter";

/** Settings that open a list from the lyrics toolbar, rather than toggle. */
export const PINNABLE_PICKERS = {
  animator: { label: "Animator Presets", Icon: AnimatorIcon },
  "word-filter": { label: "Lyric styling", Icon: StylingIcon },
  lyric_font: { label: "Lyrics font", Icon: FontIcon },
  lyrics_translations: { label: "Translations", Icon: LanguageIcon },
} as const;
export type PickerId = keyof typeof PINNABLE_PICKERS;

type PinId = keyof typeof PINNABLE_EFFECTS | PickerId;

export function PinButton({
  id,
  settings,
  onSettings,
}: {
  id: PinId;
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
}) {
  const { label } = { ...PINNABLE_EFFECTS, ...PINNABLE_PICKERS }[id];
  const pins = settings.pinned_lyric_effects ?? [];
  const pinned = pins.includes(id);
  return (
    <PinToggle
      label={label}
      pinned={pinned}
      onChange={(on) =>
        onSettings({
          pinned_lyric_effects: on
            ? [...pins, id]
            : pins.filter((pin) => pin !== id),
        })
      }
    />
  );
}

export function PinToggle({
  label,
  pinned,
  onChange,
}: {
  label: string;
  pinned: boolean;
  onChange: (pinned: boolean) => void;
}) {
  return (
    <button
      className={`icon-button setting-pin ${pinned ? "active" : ""}`}
      type="button"
      title={`${pinned ? "Unpin" : "Pin"} ${label} ${pinned ? "from" : "to"} the lyrics toolbar`}
      aria-label={`Pin ${label} to the lyrics toolbar`}
      aria-pressed={pinned}
      onClick={(event) => {
        popPin(event.currentTarget);
        onChange(!pinned);
      }}
    >
      <Pin size={14} />
    </button>
  );
}

/** Whether a picker is set to anything but its default. */
export function pickerActive(id: PickerId, settings: Settings) {
  switch (id) {
    case "animator":
      return presetOf(settings.lyrics_animator) !== ANIMATOR_PRESETS[0];
    case "word-filter":
      return (settings.lyrics_word_filter ?? "off") !== "off";
    case "lyric_font":
      return !!activeFont(settings, "lyric_font");
    case "lyrics_translations":
      return !!settings.lyrics_translations;
  }
}

type Choice = {
  value: string;
  label: string;
  selected: boolean;
  patch: Partial<Settings>;
};

function choicesFor(
  id: PickerId,
  settings: Settings,
  fonts: StoredFont[],
): Choice[] {
  switch (id) {
    case "animator":
      return ANIMATOR_PRESETS.map((value) => ({
        value,
        label: ANIMATOR_PRESET_LABELS[value],
        selected: value === presetOf(settings.lyrics_animator),
        patch: {
          lyrics_animator: choosePreset(settings.lyrics_animator ?? {}, value),
        },
      }));
    case "word-filter":
      return WORD_FILTERS.map(([value, label]) => ({
        value,
        label,
        selected: value === (settings.lyrics_word_filter ?? "off"),
        patch: { lyrics_word_filter: value },
      }));
    case "lyrics_translations":
      return translationModes.map(([value, label]) => ({
        value,
        label,
        selected: value === translationMode(settings),
        patch: translationPatch(value),
      }));
    case "lyric_font": {
      const chosen = activeFont(settings, "lyric_font") ?? "";
      const listed = [
        { value: "", label: "Default" },
        ...suggestedFonts(settings).map((name) => ({ value: name, label: name })),
        ...fonts.map((font) => ({ value: font.family, label: font.name })),
      ];
      if (!listed.some((font) => font.value === chosen))
        listed.push({
          value: chosen,
          label: chosen.startsWith("LyssnaFont_")
            ? "Saved custom font"
            : chosen,
        });
      return listed.map((font) => ({
        ...font,
        selected: font.value === chosen,
        patch: { lyric_font: font.value, lyrics_font_enabled: true },
      }));
    }
  }
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  if (!step && event.key !== "Home" && event.key !== "End") return;
  event.preventDefault();
  const at = buttons.indexOf(event.target as HTMLButtonElement);
  const next = step
    ? (at + step + buttons.length) % buttons.length
    : event.key === "Home"
      ? 0
      : buttons.length - 1;
  buttons[next]?.focus();
}

export function QuickEffectMenu({
  id,
  anchor,
  settings,
  onSettings,
  onClose,
}: {
  id: PickerId;
  anchor: HTMLElement;
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [fonts, setFonts] = useState<StoredFont[]>([]);
  useEffect(() => {
    if (id !== "lyric_font") return;
    let current = true;
    void storedFonts().then(
      (fonts) => current && setFonts(fonts),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [id]);
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const button = anchor.getBoundingClientRect(),
      width = element.offsetWidth,
      height = element.offsetHeight,
      below = button.bottom + 8;
    element.style.left = `${Math.max(8, Math.min(button.left, innerWidth - width - 8))}px`;
    element.style.top = `${
      below + height + 8 <= innerHeight
        ? below
        : Math.max(8, button.top - height - 8)
    }px`;
  }, [anchor, id, fonts]);
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    return () => anchor.focus({ preventScroll: true });
  }, [anchor, id]);
  return (
    <>
      <div className="popover-dismiss" onClick={onClose} />
      <div
        ref={menu}
        className="song-menu popover source-menu"
        role="menu"
        aria-label={PINNABLE_PICKERS[id].label}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          } else moveFocus(event);
        }}
      >
        {choicesFor(id, settings, fonts).map(
          ({ value, label, selected, patch }) => (
            <button
              key={value}
              role="menuitemradio"
              aria-checked={selected}
              className={selected ? "active" : ""}
              onClick={() => {
                onSettings(patch);
                onClose();
              }}
            >
              {label}
              {selected && <Check className="menu-chevron" size={16} />}
            </button>
          ),
        )}
      </div>
    </>
  );
}
