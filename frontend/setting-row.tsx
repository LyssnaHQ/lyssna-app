import {
  createContext,
  useContext,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Clock, Eye, EyeOff } from "lucide-react";
import {
  markSettingsRead,
  settingBadgeExpiry,
  settingBadgeLabel,
} from "./settings-badges";

/** Current settings search text; rows that do not match it are hidden. */
export const SettingsQuery = createContext("");

/** Settings whose New or Updated tag has not been read. */
export const UnreadSettings = createContext<ReadonlySet<string>>(new Set());

function SettingBadge({ id, name }: { id: string; name: string }) {
  if (!useContext(UnreadSettings).has(id)) return null;
  const badge = settingBadgeLabel(id);
  const expiry = settingBadgeExpiry(id);
  const title = `Mark ${name} as read${expiry ? `. Clears by itself ${new Date(expiry).toLocaleString()}` : ""}`;
  return (
    <>
      {/* An en space vanishes when the tag wraps, where a margin would indent it. */}
      {"\u2002"}
      <button
        type="button"
        className="setting-badge"
        title={title}
        aria-label={`${badge}. ${title}`}
        onClick={() => markSettingsRead([id])}
      >
        <span>{badge}</span>
        {expiry && <Clock size={10} aria-hidden="true" />}
      </button>
    </>
  );
}

/** Hide settings, as in Spicy Lyrics: while hiding is allowed, chosen rows
 *  leave the settings window, and each row can offer a button to hide it. */
export const HiddenSettings = createContext<{
  allow: boolean;
  buttons: boolean;
  hidden: ReadonlySet<string>;
  hide: (id: string) => void;
}>({ allow: false, buttons: false, hidden: new Set(), hide: () => {} });

/** The tab and section a row sits in, so search finds rows by them too. */
export const SettingLocation = createContext("");

export function matchesSetting(
  query: string,
  ...texts: (string | undefined)[]
) {
  const all = texts.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word));
}

/** A typed slider value inside its range, or nothing when it is no number. */
export function typedAmount(
  text: string,
  min: number,
  max: number,
  precision = 0,
) {
  const plain = text.trim().replace(/^\u2212/, "-").replace(",", ".");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(plain)) return undefined;
  return Math.min(max, Math.max(min, Number(Number(plain).toFixed(precision))));
}

export function SettingRow({
  label,
  help,
  keywords,
  stacked = false,
  settingId,
  hideId,
  onShow,
  unavailable,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  keywords?: string;
  stacked?: boolean;
  /** Shows the New or Updated tag; set by the settings window. */
  settingId?: string;
  /** Lets the row be hidden; set by the settings window. */
  hideId?: string;
  /** Brings a hidden row back; set in the hidden list. */
  onShow?: () => void;
  /** Greys the row out and says why it does nothing right now. */
  unavailable?: string;
  children?: ReactNode;
}) {
  const query = useContext(SettingsQuery);
  const location = useContext(SettingLocation);
  const hiding = useContext(HiddenSettings);
  const text = [label, help].filter(
    (part): part is string => typeof part === "string",
  );
  if (!matchesSetting(query, ...text, keywords, location)) return null;
  if (hideId && hiding.allow && hiding.hidden.has(hideId)) return null;
  return (
    <div
      className={`setting-row ${stacked ? "stacked" : ""} ${unavailable ? "unavailable" : ""}`}
    >
      <div className="setting-text">
        <span className="setting-label">
          {label}
          {settingId && (
            <SettingBadge
              id={settingId}
              name={typeof label === "string" ? label : "this setting"}
            />
          )}
          {hideId && hiding.allow && hiding.buttons && (
            <button
              className="setting-hide"
              title={`Hide ${typeof label === "string" ? label : "this setting"}`}
              onClick={() => hiding.hide(hideId)}
            >
              <EyeOff size={13} />
            </button>
          )}
          {onShow && (
            <button
              className="setting-hide setting-show"
              title={`Show ${typeof label === "string" ? label : "this setting"} in its own place again`}
              onClick={onShow}
            >
              <Eye size={13} aria-hidden="true" />
              <span>Show</span>
            </button>
          )}
        </span>
        {help && <p className="setting-help">{help}</p>}
        {unavailable && <p className="setting-unavailable">{unavailable}</p>}
      </div>
      {children !== undefined && (
        <div className="setting-control" inert={!!unavailable}>
          {children}
        </div>
      )}
    </div>
  );
}

export function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <input
      className="toggle"
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

export function SettingsRange({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  fallback,
  onChange,
  onReset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  fallback?: number;
  onChange: (value: number) => void;
  /** Replaces going back to `fallback`; missing while there is nothing to
   *  reset. */
  onReset?: () => void;
}) {
  const [typed, setTyped] = useState<string>();
  const precision = String(step).split(".")[1]?.length ?? 0;
  const display = precision ? value.toFixed(precision) : `${Math.round(value)}`;
  const fill = Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  const commit = () => {
    if (typed === undefined) return;
    setTyped(undefined);
    const next = typedAmount(typed, min, max, precision);
    if (next !== undefined && next !== value) onChange(next);
  };
  return (
    <span className="settings-range">
      <button
        type="button"
        className="settings-range-reset"
        aria-label={`Reset ${label}`}
        disabled={!onReset && (fallback === undefined || value === fallback)}
        onClick={onReset ?? (() => onChange(fallback!))}
      >
        Reset
      </button>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={`${display}${unit}`}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ "--fill": `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <label className="settings-range-value">
        <input
          type="text"
          inputMode="decimal"
          aria-label={`${label} value`}
          value={typed ?? display}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            else if (event.key === "Escape" && typed !== undefined) {
              event.stopPropagation();
              setTyped(undefined);
            }
          }}
        />
        {unit && <span aria-hidden="true">{unit.trim()}</span>}
      </label>
    </span>
  );
}
