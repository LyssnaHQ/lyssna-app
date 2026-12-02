import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { ProviderId } from "./types";

export function providerLabel(provider?: ProviderId, uri?: string): string {
  if (provider === "youtube_music" || uri?.startsWith("ytm:")) {
    return "YouTube Music";
  }
  return "Spotify";
}

export interface AlternateOption<T> {
  item: T;
  provider?: ProviderId;
  uri?: string;
}

/**
 * Compact dropdown shown on an aggregated entry when another connected music
 * service also has a matching version. Hidden when no alternates exist.
 */
export function AlternatePicker<T>({
  primary,
  alternates,
  onSelect,
  label,
}: {
  primary: AlternateOption<T>;
  alternates: AlternateOption<T>[];
  onSelect: (item: T) => void;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!alternates.length) return null;

  const primaryName = providerLabel(primary.provider, primary.uri);

  return (
    <div
      className="alternate-picker"
      ref={root}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="alternate-picker-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Choose service version for ${label} (default: ${primaryName})`}
        title={`Default: ${primaryName}. Click to choose another service version.`}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{primaryName}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="alternate-picker-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className="alternate-picker-item active"
            onClick={() => {
              setOpen(false);
              onSelect(primary.item);
            }}
          >
            <span>{primaryName}</span>
            <small>Default</small>
          </button>
          {alternates.map((alt, index) => {
            const altName = providerLabel(alt.provider, alt.uri);
            return (
              <button
                type="button"
                role="menuitem"
                key={alt.uri || `${altName}-${index}`}
                className="alternate-picker-item"
                onClick={() => {
                  setOpen(false);
                  onSelect(alt.item);
                }}
              >
                <span>{altName}</span>
                <small>Alternate</small>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
