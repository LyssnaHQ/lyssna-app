import type { ReactNode } from "react";
import { ArrowLeft, ExternalLink, RefreshCw, X } from "lucide-react";
import { rpc } from "./bridge";
import { Cover } from "./components";
import type { Track } from "./types";
import "./lyssna-sidebar.css";

export const openSubmissionSite = (id: string) =>
  void rpc("open_link", {
    url: `https://lyssna.org/submission?id=${encodeURIComponent(id)}`,
  }).catch(() => {});

/** The top of an open submission: the way back and its song in one row. */
export function SubmissionHead({
  id,
  title,
  track,
  back,
  disabled,
  siteLink = true,
  onBack,
  onClose,
  onRefresh,
  onOpen,
  onMenu,
  actions,
  children,
}: {
  id: string;
  title: string;
  track?: Track | null;
  back: string;
  disabled?: boolean;
  siteLink?: boolean;
  onBack: () => void;
  onClose: () => void;
  onRefresh?: () => void;
  onOpen: (route: string) => void;
  onMenu?: (track: Track, x: number, y: number) => void;
  actions?: ReactNode;
  /** What's known about the submission, under the song. */
  children?: ReactNode;
}) {
  const album = track?.album.id;
  return (
    <>
      <header className="review-head submission-bar">
        <button
          type="button"
          className="review-icon"
          disabled={disabled}
          onClick={onBack}
          title={back}
          aria-label={back}
        >
          <ArrowLeft size={17} />
        </button>
        <div
          className="submission-song"
          onContextMenu={(event) => {
            if (!track || !onMenu) return;
            event.preventDefault();
            onMenu(track, event.clientX, event.clientY);
          }}
        >
          <button
            type="button"
            className="submission-cover"
            aria-label={`Open ${track?.album.name ?? title}`}
            disabled={!album}
            onClick={() => onOpen(`album:${album}`)}
          >
            <Cover images={track?.album.images ?? []} />
          </button>
          <div>
            <h3 title={title}>{title}</h3>
            {track && (
              <p>
                {track.artists.map((artist, index) => (
                  <span key={artist.id ?? index}>
                    {index > 0 && ", "}
                    {artist.id ? (
                      <button
                        type="button"
                        className="submission-artist"
                        onClick={() => onOpen(`artist:${artist.id}`)}
                      >
                        {artist.name}
                      </button>
                    ) : (
                      artist.name
                    )}
                  </span>
                ))}
              </p>
            )}
          </div>
        </div>
        {actions}
        {siteLink && (
          <button
            type="button"
            className="review-icon"
            title="Open on site"
            aria-label="Open on site"
            onClick={() => openSubmissionSite(id)}
          >
            <ExternalLink size={16} />
          </button>
        )}
        {onRefresh && (
          <button
            type="button"
            className="review-icon"
            title="Refresh"
            aria-label="Refresh submission"
            onClick={onRefresh}
          >
            <RefreshCw size={15} />
          </button>
        )}
        <button
          type="button"
          className="review-icon"
          onClick={onClose}
          title="Close"
          aria-label="Close Lyssna"
        >
          <X size={17} />
        </button>
      </header>
      {children && <div className="submission-about">{children}</div>}
    </>
  );
}
