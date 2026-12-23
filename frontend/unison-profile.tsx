import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Award, ExternalLink, Music2, Play, UserRound, X } from "lucide-react";
import { dismissOnBackdrop } from "./backdrop";
import { rpc } from "./bridge";
import type { UnisonSubmitter } from "./types";
import "./unison-profile.css";

type Profile = {
  name?: string;
  handle?: string;
  avatar?: string;
  banner?: string;
  rank?: number;
  tier?: string;
  level?: { level: number; progress?: number; remaining?: number };
  songs?: number;
  upvotes?: number;
  badge_count?: number;
  badges: { name: string; image: string }[];
};
type Submission = {
  id: number;
  video: string;
  title: string;
  artist: string;
  duration_ms: number;
  sync?: string;
};

const SITE = "https://unison.betterlyrics.org";
const openLink = (url: string) =>
  void rpc("open_link", { url }).catch(() => {});

/** A picture over the icon it falls back to. */
function Picture({ src }: { src?: string }) {
  const [failed, setFailed] = useState<string>();
  return src && src !== failed ? (
    <img
      src={src}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
    />
  ) : null;
}

/** "Synced by (avatar) name on Unison", opening their profile here. */
export function UnisonCredit({ submitter }: { submitter: UnisonSubmitter }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      Synced by{" "}
      <button
        className="community-profile unison-credit"
        title={`${submitter.name} on Unison`}
        onClick={() => setOpen(true)}
      >
        <span className="unison-credit-avatar" aria-hidden="true">
          <UserRound />
          <Picture src={submitter.avatar} />
        </span>
        <span>{submitter.name}</span>
      </button>{" "}
      on Unison
      {open && (
        <UnisonProfile submitter={submitter} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function UnisonProfile({
  submitter,
  onClose,
}: {
  submitter: UnisonSubmitter;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Null once a read has failed.
  const [profile, setProfile] = useState<Profile | null>();
  const [songs, setSongs] = useState<Submission[] | null>();
  const [finding, setFinding] = useState<number>();
  const [problem, setProblem] = useState<{ video: string; message: string }>();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    let live = true;
    const { key } = submitter;
    void rpc<Profile>("unison_profile", { key }).then(
      (found) => live && setProfile(found),
      () => live && setProfile(null),
    );
    void rpc<Submission[]>("unison_submissions", { key }).then(
      (found) => live && setSongs(found),
      () => live && setSongs(null),
    );
    return () => {
      live = false;
    };
  }, [submitter.key]);
  const play = (song: Submission) => {
    setFinding(song.id);
    setProblem(undefined);
    void rpc("unison_play", { song }).then(onClose, (why) => {
      setFinding(undefined);
      setProblem({ video: song.video, message: String(why) });
    });
  };
  const name = profile?.name ?? submitter.name;
  const avatar = profile?.avatar ?? submitter.avatar;
  const backdrop = profile?.banner ?? avatar;
  const { level } = profile ?? {};
  const stats = [
    ["Songs synced", profile?.songs],
    ["Upvotes", profile?.upvotes],
    ["Badges", profile?.badge_count],
  ].filter((stat): stat is [string, number] => typeof stat[1] === "number");
  const page = profile?.handle
    ? `${SITE}/u/${profile.handle}`
    : `${SITE}/curator/${submitter.key}`;
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return createPortal(
    // React passes a portal's events on to the lyrics that opened it.
    <div onClick={stop} onPointerDown={stop} onWheel={stop} onKeyDown={stop}>
      <dialog
        ref={dialog}
        className="unison-profile"
        aria-labelledby="unison-profile-name"
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
        onKeyDown={(event) => event.nativeEvent.stopPropagation()}
        {...dismissOnBackdrop(onClose)}
      >
        <div className="unison-profile-sheet">
          <div className="unison-profile-banner" aria-hidden="true">
            <Picture src={backdrop} />
          </div>
          <div className="unison-profile-actions">
            <button onClick={() => openLink(page)}>
              <ExternalLink size={15} aria-hidden="true" />
              <span>Open in browser</span>
            </button>
            <button aria-label="Close" onClick={onClose} autoFocus>
              <X size={18} />
            </button>
          </div>
          <div className="unison-profile-scroll">
            <header>
              <div className="unison-profile-identity">
                <div
                  className="unison-profile-ring"
                  style={
                    typeof level?.progress === "number"
                      ? {
                          background: `conic-gradient(#ffcf77 ${level.progress * 100}%, #ffffff26 0)`,
                        }
                      : undefined
                  }
                >
                  <div className="unison-profile-avatar">
                    <UserRound size={28} aria-hidden="true" />
                    <Picture src={avatar} />
                  </div>
                </div>
                <div>
                  <h2 id="unison-profile-name">{name}</h2>
                  {profile?.handle && <p>@{profile.handle}</p>}
                </div>
                <div className="unison-profile-labels">
                  <span>Unison</span>
                  {profile?.tier && (
                    <span className="unison-profile-tier">{profile.tier}</span>
                  )}
                </div>
              </div>
              {(level || typeof profile?.rank === "number") && (
                <p className="unison-profile-standing">
                  {typeof profile?.rank === "number" && (
                    <span>
                      Ranked <strong>#{profile.rank.toLocaleString()}</strong>
                    </span>
                  )}
                  {level && (
                    <span>
                      Level <strong>{level.level}</strong>
                    </span>
                  )}
                  {typeof level?.remaining === "number" && (
                    <small>
                      {level.remaining.toLocaleString()} XP to level{" "}
                      {level.level + 1}
                    </small>
                  )}
                </p>
              )}
              {stats.length > 0 && (
                <dl>
                  {stats.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value.toLocaleString()}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {!!profile?.badges.length && (
                <ul
                  className="unison-profile-badges"
                  aria-label="Featured badges"
                >
                  {profile.badges.map((badge) => (
                    <li
                      key={badge.image}
                      title={badge.name}
                      aria-label={badge.name}
                    >
                      <Award size={17} aria-hidden="true" />
                      <Picture src={badge.image} />
                    </li>
                  ))}
                </ul>
              )}
            </header>
            {!!songs?.length && (
              <section>
                <h3>Recent submissions</h3>
                <ul className="unison-profile-songs">
                  {songs.map((song) => (
                    <li key={song.id}>
                      <button
                        title={`Play ${song.title}`}
                        disabled={finding !== undefined}
                        onClick={() => play(song)}
                      >
                        <span className="unison-profile-art" aria-hidden="true">
                          <Music2 size={18} />
                          <Picture
                            src={`${SITE}/artwork/image?v=${song.video}`}
                          />
                        </span>
                        <span className="unison-profile-song">
                          <strong>{song.title}</strong>
                          <small>
                            {finding === song.id
                              ? "Finding song…"
                              : song.artist}
                          </small>
                        </span>
                        {song.sync && (
                          <small className="unison-profile-sync">
                            {song.sync}
                          </small>
                        )}
                        <Play
                          size={16}
                          fill="currentColor"
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {problem && (
              <p className="unison-profile-note" role="alert">
                {problem.message}.{" "}
                <button
                  className="text-link"
                  onClick={() => openLink(`${SITE}/song/${problem.video}`)}
                >
                  Open on Unison
                </button>
              </p>
            )}
            {profile === undefined || songs === undefined ? (
              <p className="unison-profile-note" role="status">
                Loading profile…
              </p>
            ) : (
              (profile === null || songs === null) && (
                <p className="unison-profile-note" role="status">
                  Unison didn’t send all of this profile.
                </p>
              )
            )}
            {submitter.video && (
              <button
                className="text-link unison-profile-lyrics"
                onClick={() => openLink(`${SITE}/song/${submitter.video}`)}
              >
                This song’s lyrics on Unison
              </button>
            )}
          </div>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}
