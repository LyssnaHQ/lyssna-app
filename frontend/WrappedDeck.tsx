import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { Disc3, Play, RotateCw, UserRound } from "lucide-react";
import {
  albumSongs,
  type WrappedArtistCard,
  type WrappedDeck as Deck,
  type WrappedDeckCard,
  type WrappedPack,
  type WrappedSong,
} from "./wrapped";

const OPEN_MS = 520;
const SWIPE_MS = 280;
const DRAG = 8;

const picture = (url?: string) =>
  url ? `url(${JSON.stringify(url)})` : undefined;

/** Cards piled up, the top one swiped or clicked away to show the next. */
export function WrappedDeck({
  deck,
  songs,
  still,
  style,
  onPlay,
  onDone,
}: {
  deck: Deck;
  songs: WrappedSong[];
  still: boolean;
  style: CSSProperties;
  onPlay: (song: WrappedSong) => void;
  onDone: () => void;
}) {
  const { cards, art } = deck;
  const pack = !!cards[0].artist;
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [stage, setStage] = useState<"sealed" | "opening" | "open">(
    pack ? "sealed" : "open",
  );
  const [found, setFound] = useState<(WrappedSong | undefined)[]>([]);
  const pile = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; id: number }>(undefined);
  const timer = useRef(0);
  const songOf = (at: number) => cards[at]?.song ?? found[at];

  useEffect(() => {
    if (pack) return;
    let live = true;
    void albumSongs(cards, songs).then((result) => live && setFound(result));
    return () => {
      live = false;
    };
    // One story shows one deck.
  }, [pack]);
  useEffect(() => {
    for (const { image, artist } of cards)
      for (const url of [
        image,
        artist?.sticker?.url,
        artist?.text_foil?.url,
        artist?.top_song?.art?.url,
      ])
        if (url) new Image().src = url;
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (pack && stage === "open") pile.current?.focus({ preventScroll: true });
  }, [pack, stage]);

  const open = () => {
    if (stage !== "sealed") return;
    setStage("opening");
    timer.current = window.setTimeout(
      () => {
        timer.current = 0;
        setStage("open");
        const song = songOf(0);
        if (song) onPlay(song);
      },
      still ? 0 : OPEN_MS,
    );
  };

  const place = (x: number, y: number) => {
    const style = pile.current?.style;
    style?.setProperty("--card-x", `${x}px`);
    style?.setProperty("--card-y", `${y}px`);
    style?.setProperty(
      "--card-tilt",
      `${Math.max(-14, Math.min(14, x / 18))}deg`,
    );
  };

  /** Sends the top card off the way it was going, then deals the next. */
  const dismiss = useCallback(
    (x: number, y: number) => {
      const element = pile.current;
      if (!element || timer.current) return;
      const view = element.closest(".wrapped-view") ?? element;
      const far = Math.hypot(view.clientWidth, view.clientHeight);
      const scale = far / Math.max(1, Math.hypot(x, y));
      if (!still) {
        element.dataset.leaving = "";
        place(x * scale, y * scale);
      }
      timer.current = window.setTimeout(
        () => {
          timer.current = 0;
          delete element.dataset.leaving;
          place(0, 0);
          if (index + 1 >= cards.length) return onDone();
          setFlipped(false);
          setIndex(index + 1);
          const song = songOf(index + 1);
          if (song) onPlay(song);
        },
        still ? 0 : SWIPE_MS,
      );
    },
    [index, still, onDone, onPlay, found],
  );

  const swipe = useRef(dismiss);
  swipe.current = dismiss;
  useLayoutEffect(() => {
    const element = pile.current;
    if (!element) return;
    let last = 0;
    let x = 0;
    let y = 0;
    let used = false;
    // A trackpad's glide goes on after the swipe; one gesture deals one card.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      if (event.timeStamp - last > 180) {
        x = y = 0;
        used = false;
      }
      last = event.timeStamp;
      x -= event.deltaX;
      y -= event.deltaY;
      if (used || drag.current || Math.hypot(x, y) < 6) return;
      used = true;
      swipe.current(x, y);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [stage]);

  const drop = (event: PointerEvent<HTMLDivElement>, let_go: boolean) => {
    const from = drag.current;
    if (from?.id !== event.pointerId) return;
    drag.current = undefined;
    delete event.currentTarget.dataset.dragging;
    const x = event.clientX - from.x;
    const y = event.clientY - from.y;
    if (let_go)
      dismiss(
        ...((Math.hypot(x, y) >= DRAG ? [x, y] : [0, -70]) as [number, number]),
      );
    else place(0, 0);
  };

  if (stage !== "open")
    return (
      <button
        className={`wrapped-pack ${stage}`}
        aria-label="Open your artist cards"
        style={
          {
            ...style,
            "--pack-time": `${OPEN_MS}ms`,
            "--pack-wrapper": picture(art?.wrapper_image?.url),
          } as CSSProperties
        }
        data-art={art?.wrapper_image ? "" : undefined}
        onClick={open}
      >
        {art?.logo ? (
          <img className="logo" src={art.logo.url} alt="" draggable={false} />
        ) : (
          <i />
        )}
        {art?.title_image ? (
          <img
            className="title"
            src={art.title_image.url}
            alt=""
            draggable={false}
          />
        ) : (
          <strong>
            Top {cards.length}
            <br />
            artists
          </strong>
        )}
        {art?.opening_light && (
          <img
            className="light"
            src={art.opening_light.url}
            alt=""
            draggable={false}
          />
        )}
        <span className="open">
          <span>Open pack</span>
        </span>
      </button>
    );

  const card = cards[index];
  const song = songOf(index);
  const last = index === cards.length - 1;
  return (
    <section
      className={`wrapped-deck ${pack ? "artists" : "albums"}`}
      style={style}
      aria-label={pack ? "Your artist cards" : "Your top albums"}
    >
      <div
        ref={pile}
        className="wrapped-pile"
        role="group"
        tabIndex={0}
        aria-label={`#${card.rank} ${card.title}. ${last ? "Go on to the next story" : "Show the next card"}`}
        style={{ "--swipe-time": `${SWIPE_MS}ms` } as CSSProperties}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            event.repeat ||
            (event.key !== "Enter" && event.key !== " ")
          )
            return;
          event.preventDefault();
          dismiss(0, -70);
        }}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            timer.current ||
            (event.target as Element).closest("button")
          )
            return;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            id: event.pointerId,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const from = drag.current;
          if (from?.id !== event.pointerId) return;
          event.currentTarget.dataset.dragging = "";
          place(event.clientX - from.x, event.clientY - from.y);
        }}
        onPointerUp={(event) => drop(event, true)}
        onPointerCancel={(event) => drop(event, false)}
      >
        {cards
          .slice(index, index + 4)
          .map((item, depth) => (
            <div
              key={index + depth}
              className="wrapped-piled"
              data-depth={depth}
              aria-hidden={depth > 0}
            >
              {item.artist ? (
                <ArtistCard
                  card={item}
                  artist={item.artist}
                  art={art}
                  flipped={depth === 0 && flipped}
                  onFlip={
                    depth === 0
                      ? () => setFlipped((value) => !value)
                      : undefined
                  }
                />
              ) : item.image ? (
                <img src={item.image} alt="" draggable={false} />
              ) : (
                <Disc3 aria-hidden />
              )}
            </div>
          ))
          .reverse()}
      </div>
      {!pack && (
        <div className="wrapped-deck-words" key={index} aria-live="polite">
          <b>#{card.rank}</b>
          <strong>{card.title}</strong>
          {card.sub && <span>{card.sub}</span>}
          {card.note && <p>{card.note}</p>}
        </div>
      )}
      {!pack && song && (
        <button className="wrapped-deck-play" onClick={() => onPlay(song)}>
          <Play size={15} fill="currentColor" aria-hidden />
          <span>Play {song.title}</span>
        </button>
      )}
    </section>
  );
}

function ArtistCard({
  card,
  artist,
  art,
  flipped,
  onFlip,
}: {
  card: WrappedDeckCard;
  artist: WrappedArtistCard;
  art?: WrappedPack;
  flipped: boolean;
  onFlip?: () => void;
}) {
  const stats = (side: string) =>
    (artist.stats ?? []).filter((stat) => stat.slot.startsWith(side));
  const back = stats("back_");
  const top = artist.top_song;
  const face = (behind: boolean) => (
    <>
      <header>
        <span>#{card.rank}</span>
        {onFlip && (back.length > 0 || top) && (
          <button
            aria-label={`${behind ? "Show" : "Turn over"} ${card.title}`}
            title={behind ? "Show portrait" : "Show stats"}
            tabIndex={flipped === behind ? 0 : -1}
            onClick={onFlip}
          >
            <RotateCw size={16} aria-hidden />
          </button>
        )}
      </header>
      {!behind && (
        <div className="wrapped-portrait">
          {card.image ? (
            <img src={card.image} alt="" draggable={false} />
          ) : (
            <UserRound aria-hidden />
          )}
          {art?.artist_border && (
            <img
              className="border"
              src={art.artist_border.url}
              alt=""
              draggable={false}
            />
          )}
          {artist.sticker && (
            <img
              className="sticker"
              src={artist.sticker.url}
              alt=""
              draggable={false}
            />
          )}
        </div>
      )}
      <h2>{card.title}</h2>
      <CardStats stats={behind ? back : stats("front_")} />
      {behind && top && (
        <div className="wrapped-card-song">
          {top.art && <img src={top.art.url} alt="" draggable={false} />}
          <span>
            <small>{top.label || "Top song"}</small>
            <strong>{top.name}</strong>
          </span>
        </div>
      )}
    </>
  );
  return (
    <div
      className={`wrapped-artist-card ${flipped ? "flipped" : ""}`}
      style={
        {
          "--card-ink": cssColour(artist.text_colour),
          "--card-front": blend(artist.colours),
          "--card-back": blend(artist.back_colours),
          "--card-foil": picture(artist.text_foil?.url),
        } as CSSProperties
      }
    >
      <div className="face front" inert={flipped}>
        {face(false)}
      </div>
      <div className="face back" inert={!flipped}>
        {face(true)}
      </div>
    </div>
  );
}

function CardStats({
  stats,
}: {
  stats: NonNullable<WrappedArtistCard["stats"]>;
}) {
  if (!stats.length) return null;
  return (
    <dl>
      {stats.map((stat) => (
        <div key={stat.slot}>
          <dt>{stat.label}</dt>
          <dd>
            {stat.value}
            {stat.secondary}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Spotify writes a colour's alpha before it. */
function cssColour(colour?: string) {
  if (!colour || !/^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(colour)) return;
  return colour.length === 9
    ? `#${colour.slice(3)}${colour.slice(1, 3)}`
    : colour;
}

function blend(colours: string[] = []) {
  const used = colours.flatMap((colour) => cssColour(colour) ?? []);
  return used.length > 1
    ? `linear-gradient(148deg, ${used.join(", ")})`
    : used[0] && `linear-gradient(${used[0]}, ${used[0]})`;
}
