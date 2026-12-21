import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Check, Pipette, RotateCcw, X } from "lucide-react";
import {
  validVoiceColor,
  type StoredVoiceColor,
  type VoiceSuggestion,
} from "./voice-palette";
import { clearVoiceColor, saveVoiceColor } from "./voice-suggestions";

const presets = [
  "#ff808b",
  "#ffa567",
  "#ffda68",
  "#87e39a",
  "#54ded6",
  "#68baff",
  "#b59bff",
  "#ff95d3",
];
const clamp = (value: number) => Math.max(0, Math.min(1, value));

function fromHex(hex: string, fallbackHue = 0) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((channel) => parseInt(channel, 16) / 255);
  const v = Math.max(r, g, b);
  const delta = v - Math.min(r, g, b);
  if (!delta) return { h: fallbackHue, s: 0, v };
  const sector =
    v === r
      ? (g - b) / delta
      : v === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return { h: (sector * 60 + 360) % 360, s: delta / v, v };
}

function toHex({ h, s, v }: ReturnType<typeof fromHex>) {
  return (
    "#" +
    [5, 3, 1]
      .map((offset) => {
        const k = (offset + h / 60) % 6;
        return Math.round(255 * v * (1 - s * clamp(Math.min(k, 4 - k))))
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

/** Picks a custom colour for one singer, or restores the automatic one. */
export function SingerColor({
  name,
  color,
  automatic,
  suggestion,
  suggested,
  artist,
  onChange,
  onReset,
  onClose,
  notify,
}: {
  name: string;
  color?: string | null;
  automatic: string;
  suggestion?: VoiceSuggestion;
  /** The suggestion is the colour shown. */
  suggested: boolean;
  /** The artist whose default a reviewer may change. */
  artist?: { name: string; stored?: StoredVoiceColor };
  onChange(color: string): void;
  onReset(): void;
  onClose(): void;
  notify(message: string, error?: boolean): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const system = useRef<HTMLInputElement>(null);
  const hex = color || (suggested && suggestion?.color) || automatic;
  const [saving, setSaving] = useState(false);
  const [hsv, setHsv] = useState(() => fromHex(hex));
  const [draft, setDraft] = useState<string>();
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    let startedInside = false;
    const press = (event: PointerEvent) => {
      startedInside =
        !!panel.current && event.composedPath().includes(panel.current);
    };
    // Wait until click so collapsing the panel doesn't move the pressed control.
    const outside = (event: MouseEvent) => {
      if (startedInside && event.detail > 0) return;
      if (
        event
          .composedPath()
          .some(
            (node) =>
              node === panel.current ||
              (node instanceof Element && node.matches(".ttml-singer-swatch")),
          )
      )
        return;
      close.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      event.preventDefault();
      close.current();
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("click", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("click", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, []);
  // Suggestions and resets change the colour from outside; a drag keeps the
  // hue and saturation that black or grey would lose.
  useEffect(() => {
    setHsv((now) => (toHex(now) === hex ? now : fromHex(hex, now.h)));
  }, [hex]);
  const choose = (value: string) => {
    setDraft(undefined);
    onChange(value);
  };
  const changeDefault = (change: Promise<void>, done: string) => {
    setSaving(true);
    change
      .then(() => notify(done))
      .catch((error) => notify(String(error), true))
      .finally(() => setSaving(false));
  };
  const resetLabel =
    color && suggestion ? "Restore suggested color" : "Restore automatic color";
  const adjust = (next: typeof hsv) => {
    setHsv(next);
    setDraft(undefined);
    onChange(toHex(next));
  };
  const sample = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    adjust({
      ...hsv,
      s: clamp((event.clientX - rect.left) / rect.width),
      v: clamp(1 - (event.clientY - rect.top) / rect.height),
    });
  };
  return (
    <div
      className="ttml-singer-color"
      role="group"
      aria-label={`Color for ${name}`}
      ref={panel}
    >
      <div
        className="ttml-color-field"
        style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          sample(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            sample(event);
        }}
      >
        <i
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            backgroundColor: hex,
          }}
        />
      </div>
      <div className="ttml-color-controls">
        <div className="ttml-color-row">
          <strong title={name}>{name}</strong>
          <button
            type="button"
            title={resetLabel}
            aria-label={resetLabel}
            disabled={!color && !suggested}
            onClick={() => {
              setDraft(undefined);
              onReset();
            }}
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            aria-label="Close color picker"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
        <div className="ttml-color-row ttml-color-presets">
          {presets.map((value) => (
            <button
              type="button"
              key={value}
              title={value}
              aria-label={`Use ${value}`}
              aria-pressed={hex === value}
              style={{ backgroundColor: value }}
              onClick={() => choose(value)}
            >
              {hex === value && <Check size={13} />}
            </button>
          ))}
        </div>
        <input
          type="range"
          className="ttml-color-hue"
          aria-label="Hue"
          min={0}
          max={360}
          value={hsv.h}
          onChange={(event) =>
            adjust({ ...hsv, h: event.currentTarget.valueAsNumber })
          }
        />
        <div className="ttml-color-row">
          <i className="ttml-color-preview" style={{ backgroundColor: hex }} />
          <input
            aria-label="Hex color"
            className="ttml-color-hex"
            spellCheck={false}
            value={draft ?? hex}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => setDraft(undefined)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            onChange={(event) => {
              const value = event.currentTarget.value.trim();
              setDraft(value);
              const next = value.startsWith("#") ? value : "#" + value;
              if (validVoiceColor(next)) choose(next.toLowerCase());
            }}
          />
          <button
            type="button"
            title="Open system color picker"
            aria-label="Open system color picker"
            onClick={() => system.current?.click()}
          >
            <Pipette size={16} />
          </button>
          <input
            ref={system}
            type="color"
            hidden
            value={hex}
            onChange={(event) => choose(event.currentTarget.value)}
          />
        </div>
      </div>
      {!color && suggestion && (
        <div className="ttml-color-suggestion">
          <i
            className="ttml-color-preview"
            style={{ backgroundColor: suggestion.color }}
          />
          <span>
            {suggestion.from.length > 1
              ? `Blended from ${suggestion.from.join(" & ")}`
              : `Suggested for ${suggestion.from[0]}`}
          </span>
          <button
            type="button"
            title={
              suggested
                ? "Keep this color for this song, even if the suggestion changes"
                : "Use the suggested color for this song"
            }
            onClick={() => choose(suggestion.color)}
          >
            {suggested ? "Keep" : "Use"}
          </button>
          {suggested && (
            <button
              type="button"
              title="Use the automatic color instead"
              onClick={onReset}
            >
              Reset
            </button>
          )}
        </div>
      )}
      {artist && (artist.stored || color) && (
        <div className="ttml-color-suggestion">
          {color && color !== artist.stored?.color && (
            <button
              type="button"
              disabled={saving}
              title={`Suggest this color for ${artist.name} in every song`}
              onClick={() =>
                changeDefault(
                  saveVoiceColor(artist.name, color),
                  `Saved ${artist.name}'s default color.`,
                )
              }
            >
              Save as {artist.name}'s default
            </button>
          )}
          {artist.stored && (
            <button
              type="button"
              disabled={saving}
              title={`Stop suggesting a color for ${artist.name} until another song sets one`}
              onClick={() =>
                changeDefault(
                  clearVoiceColor(artist.name),
                  `Cleared ${artist.name}'s default color.`,
                )
              }
            >
              Clear {artist.name}'s default
            </button>
          )}
        </div>
      )}
    </div>
  );
}
