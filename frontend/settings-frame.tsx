import {
  isValidElement,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { LucideIcon } from "lucide-react";
import { SettingLocation, SettingRow, Toggle } from "./setting-row";

export type SettingsSection<T extends string = string> = [
  tab: T,
  title: string,
  rows: ReactNode[],
  columns?: boolean,
];

export function SettingsTabs<T extends string>({
  tabs,
  active,
  onSelect,
  unread,
  onMenu,
}: {
  tabs: readonly (readonly [T, LucideIcon])[];
  /** Null while searching or on a page outside the tabs. */
  active: T | null;
  onSelect: (tab: T) => void;
  /** Tabs holding settings with an unread tag. */
  unread?: ReadonlySet<string>;
  onMenu?: (event: MouseEvent, tab: T) => void;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [marker, setMarker] = useState<{ left: number; width: number }>();
  useLayoutEffect(() => {
    const button = buttons.current[tabs.findIndex(([label]) => label === active)];
    const list = button?.parentElement;
    if (!button || !list) return;
    const measure = () =>
      setMarker({ left: button.offsetLeft, width: button.offsetWidth });
    measure();
    if (button.offsetLeft < list.scrollLeft) list.scrollLeft = button.offsetLeft;
    else if (
      button.offsetLeft + button.offsetWidth >
      list.scrollLeft + list.clientWidth
    )
      list.scrollLeft = button.offsetLeft + button.offsetWidth - list.clientWidth;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active, tabs]);
  return (
    <div
      className="lyrics-settings-tabs"
      role="tablist"
      aria-label="Settings categories"
    >
      <span
        className="lyrics-settings-marker"
        aria-hidden="true"
        style={
          marker && active
            ? {
                opacity: 1,
                transform: `translateX(${marker.left}px)`,
                width: marker.width,
              }
            : { opacity: 0 }
        }
      />
      {tabs.map(([label, Icon], index) => (
        <button
          key={label}
          ref={(element) => {
            buttons.current[index] = element;
          }}
          role="tab"
          aria-selected={active === label}
          className={active === label ? "active" : ""}
          aria-label={unread?.has(label) ? `${label}, unread settings` : undefined}
          data-unread={unread?.has(label) || undefined}
          onContextMenu={onMenu && ((event) => onMenu(event, label))}
          onClick={() => onSelect(label)}
          onKeyDown={(event) => {
            const step =
              event.key === "ArrowRight"
                ? 1
                : event.key === "ArrowLeft"
                  ? -1
                  : 0;
            if (!step) return;
            event.preventDefault();
            const next = (index + step + tabs.length) % tabs.length;
            onSelect(tabs[next][0]);
            buttons.current[next]?.focus();
          }}
        >
          <Icon size={16} />
          {label}
        </button>
      ))}
    </div>
  );
}

/** Rows that are all plain switches sit in a two-column grid. */
function toggleGrid(rows: ReactNode[]) {
  const shown = rows.filter(Boolean);
  return (
    shown.length > 1 &&
    shown.every((row) => {
      if (!isValidElement(row) || row.type !== SettingRow) return false;
      const props = row.props as { stacked?: boolean; children?: unknown };
      return (
        !props.stacked &&
        isValidElement(props.children) &&
        props.children.type === Toggle
      );
    })
  );
}

export function SettingsSections({
  sections,
  searching,
  icons,
  className = "",
  onMenu,
}: {
  sections: SettingsSection[];
  searching: boolean;
  icons: Record<string, LucideIcon>;
  className?: string;
  /** Right-click on a section's heading. */
  onMenu?: (event: MouseEvent, tab: string, title: string) => void;
}) {
  return (
    <div role="tabpanel" className={className || undefined}>
      {sections.map(([key, title, rows, columns]) => {
        const Icon = icons[title];
        return (
          <section key={`${key}-${title}`} className="lyrics-settings-section">
            <h3 onContextMenu={onMenu && ((event) => onMenu(event, key, title))}>
              {Icon && <Icon size={14} aria-hidden="true" />}
              {searching && key !== title ? `${key} › ${title}` : title}
            </h3>
            <div
              className={`lyrics-settings-group${columns || toggleGrid(rows) ? " settings-toggle-grid" : ""}`}
            >
              <SettingLocation.Provider value={`${key} ${title}`}>
                {rows}
              </SettingLocation.Provider>
            </div>
          </section>
        );
      })}
      <p className="lyrics-settings-empty">No settings match.</p>
    </div>
  );
}
