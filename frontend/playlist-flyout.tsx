import { useState } from "react";
import { Check, Plus, Search, Users } from "lucide-react";
import { clippedTitle } from "./clipped-title";
import { Cover } from "./components";
import { menuArrows } from "./menu-keys";
import type { Playlist } from "./types";

const WIDTH = 300;

/** Spotify-style "Add to playlist" flyout: filter, New playlist, then names. */
export function PlaylistFlyout({
  playlists,
  every = playlists,
  x,
  y,
  holding,
  onPick,
  onCreate,
  onClose,
}: {
  playlists: Playlist[];
  /** What a search looks through, when only some folders' are listed. */
  every?: Playlist[];
  /** Playlists that already hold the songs, once known; they come first. */
  holding?: Set<string>;
  x: number;
  y: number;
  onPick: (playlist: Playlist) => void;
  onCreate: () => void;
  /** Left or Escape goes back to the menu it opened from. */
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matching = needle
    ? every.filter((playlist) => playlist.name.toLowerCase().includes(needle))
    : playlists;
  const shown = holding
    ? [
        ...matching.filter((playlist) => holding.has(playlist.id)),
        ...matching.filter((playlist) => !holding.has(playlist.id)),
      ]
    : matching;
  return (
    <div
      className="playlist-flyout popover"
      role="menu"
      aria-label="Add to playlist"
      style={{
        left: Math.max(8, Math.min(x, window.innerWidth - WIDTH - 8)),
        top: Math.max(8, Math.min(y, window.innerHeight - 460)),
        width: WIDTH,
      }}
      onKeyDown={(event) => {
        const typing = event.target instanceof HTMLInputElement && !!query;
        if (event.key === "Escape" || (event.key === "ArrowLeft" && !typing)) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else menuArrows(event);
      }}
    >
      <label className="playlist-flyout-search">
        <Search size={18} />
        <input
          autoFocus
          placeholder="Find a playlist"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <button
        role="menuitem"
        className="playlist-flyout-new"
        onClick={onCreate}
      >
        <Plus size={20} />
        New playlist
      </button>
      <div className="playlist-flyout-list">
        {shown.map((playlist) => (
          <button
            role="menuitem"
            key={playlist.id}
            onClick={() => onPick(playlist)}
          >
            <Cover images={playlist.images} />
            <span onMouseEnter={clippedTitle}>{playlist.name}</span>
            {playlist.collaborative && (
              <Users size={17} aria-label="Collaborative playlist" />
            )}
            {holding?.has(playlist.id) && (
              <Check
                className="playlist-flyout-added"
                size={18}
                aria-label="Already added"
              />
            )}
          </button>
        ))}
        {!shown.length && <p>No playlists found</p>}
      </div>
    </div>
  );
}
