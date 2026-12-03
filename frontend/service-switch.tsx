import type { ComponentType, CSSProperties } from "react";
import type { ProviderId } from "./types";

function SpotifyMark() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      <path
        d="M6.6 9.3c3.6-1.1 7.9-.8 11 1.1M7.2 12.4c3-.9 6.4-.6 9 1M7.8 15.3c2.4-.7 5-.5 7.1.8"
        fill="none"
        stroke="var(--service-switch-ink)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function YouTubeMusicMark() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      <circle
        cx="12"
        cy="12"
        r="6.2"
        fill="none"
        stroke="var(--service-switch-ink)"
        strokeWidth="1.4"
      />
      <path d="M10.4 9.2v5.6l4.6-2.8z" fill="var(--service-switch-ink)" />
    </svg>
  );
}

const SERVICES: { id: ProviderId; name: string; mark: ComponentType }[] = [
  { id: "spotify", name: "Spotify", mark: SpotifyMark },
  { id: "youtube_music", name: "YouTube Music", mark: YouTubeMusicMark },
];

/** Picks whose Home and Your Library show when both services are connected. */
export function ServiceSwitch({
  value,
  onChange,
}: {
  value: ProviderId;
  onChange: (service: ProviderId) => void;
}) {
  const index = SERVICES.findIndex((service) => service.id === value);
  return (
    <div
      className="service-switch"
      role="radiogroup"
      aria-label="Show library from"
      data-service={value}
      style={{ "--service-index": Math.max(0, index) } as CSSProperties}
    >
      <span className="service-switch-thumb" aria-hidden="true" />
      {SERVICES.map(({ id, name, mark: Mark }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={id === value}
          className={`service-switch-option ${id === value ? "active" : ""}`}
          title={`Show ${name}`}
          onClick={() => id !== value && onChange(id)}
        >
          <Mark />
        </button>
      ))}
    </div>
  );
}
