import type { Lyrics } from "./types";
import * as engine from "./lyric-engine";
import { goalsOf, vocalEnd, type SyllableGoal } from "./lyric-motion";
import { frameDue } from "./frame-cap";
import { onWindowActivity, windowActivity } from "./window-activity";

/** Simple lyrics mode: no scale or glow, a wider soft edge
 *  starting further back, and a small steady rise across each word. */
export const simpleGoal = (
  start: number,
  end: number,
  time: number,
): SyllableGoal => goalsOf(engine.simpleGoal(start, end, time))[0];

interface Piece {
  element: HTMLElement;
  /** Last value written per style property, to skip redundant writes. */
  written: Map<string, string>;
  glowed?: boolean;
}
interface Syllable {
  /** Steps this syllable's springs in Rust; the word comes first in
   * `pieces`, then the held word's letters. */
  motion: engine.Syllable;
  pieces: Piece[];
  start: number;
  end: number;
  primed?: boolean;
  /** The whole word's time, when its letters ripple in Apple Music Style. */
  ripple?: { start: number; end: number };
}
const LAYERED_LINES = 3;
const ENTRY_LEAD_MS = 90;
/** Values per piece from the engine: fill, scale, lift, glow radius and
 * glow opacity. */
const VALUES = 5;
const MOTION_STYLES = ["scale", "translate", "--gradient-ratio"];
function write(target: Piece, property: string, value: string) {
  if (target.written.get(property) === value) return;
  target.written.set(property, value);
  target.element.style.setProperty(property, value);
}
function clear(target: Piece, keepGlow = false) {
  for (const property of MOTION_STYLES)
    target.element.style.removeProperty(property);
  if (!keepGlow) target.element.style.removeProperty("--glow");
  target.written.clear();
}
function show(target: Piece, values: Float64Array, at: number) {
  const fill = values[at],
    scale = values[at + 1],
    lift = values[at + 2],
    radius = values[at + 3],
    opacity = values[at + 4];
  if (!Number.isNaN(fill)) {
    write(target, "--gradient-ratio", `${fill / 100}`);
  }
  if (!Number.isNaN(scale)) write(target, "scale", scale === 1 ? "none" : scale.toFixed(4));
  if (!Number.isNaN(lift)) write(target, "translate", lift === 0 ? "none" : `0 ${lift.toFixed(4)}em`);
  if (!Number.isNaN(radius)) {
    if (opacity >= 0.05) target.glowed = true;
    // Skip invisible 0% drop-shadow GPU blur passes on unsung syllables;
    // keep the property once lit so settling text doesn't subpixel-snap.
    if (target.glowed) {
      write(
        target,
        "--glow",
        `0 0 ${Math.max(4, radius).toFixed(2)}px rgb(var(--voice-rgb, var(--lyric-glow-rgb, 255 255 255)) / ${opacity.toFixed(1)}%)`,
      );
    }
  }
}

const smoothRamp = (value: number) => {
  const progress = Math.max(0, Math.min(1, value));
  return progress * progress * (3 - 2 * progress);
};

function paintAppleHighlight(target: Piece, progress: number, glow: number) {
  const sweep =
    progress <= 0 ? -0.36 : progress >= 1 ? 1 : 1.36 * progress - 0.36;
  write(target, "--gradient-ratio", sweep.toFixed(4));
  const halo =
    progress > 0 && progress < 1
      ? glow * smoothRamp(progress * 3) * smoothRamp((1 - progress) * 3)
      : 0;
  write(
    target,
    "--glow",
    `0 0 0.14em rgb(var(--voice-rgb, var(--lyric-glow-rgb, 255 255 255)) / ${(halo * 100).toFixed(1)}%)`,
  );
}

/** Apple Music Style: a soft highlight crosses each word, and the letters of
 *  a held one lift in turn. */
function animateAppleStyle(
  syllable: Syllable,
  time: number,
  reduceMotion: boolean,
) {
  const [word, ...letters] = syllable.pieces;
  const elapsed = time - syllable.start;
  const duration = Math.max(1, syllable.end - syllable.start);
  const { ripple } = syllable;
  if (!ripple || !letters.length) {
    paintAppleHighlight(word, elapsed / duration, reduceMotion ? 0 : 0.18);
    return;
  }
  const letterMs = duration / letters.length;
  const envelope =
    smoothRamp((time - ripple.start) / 120) *
    smoothRamp((ripple.end - time) / 120);
  letters.forEach((letter, index) => {
    const progress = (elapsed - index * letterMs) / letterMs;
    paintAppleHighlight(letter, progress, reduceMotion ? 0 : 0.24);
    if (reduceMotion) return;
    const distance = Math.abs(elapsed - (index + 0.5) * letterMs);
    const wave = 1 - smoothRamp(distance / Math.max(110, letterMs * 0.8));
    write(
      letter,
      "translate",
      `0 ${(-wave * envelope * 0.016).toFixed(4)}em`,
    );
  });
}

const playbackClocks = new WeakMap<Element, LyricAnimator>();
const wordRevealMs = 250;

/** Drives syllable springs on rendered lyric lines. Lines being sung, and
 * lines whose springs are still settling, are stepped every frame by the Rust
 * lyric engine and written straight to the DOM. Other lines rest on static
 * styles. */
export class LyricAnimator {
  static forRoot(root: Element) {
    return playbackClocks.get(root);
  }
  private launched = new WeakSet<HTMLElement>();
  private missing = new Map<HTMLElement, { start: number; end: number }>();
  /** Hides a word that flies off as a New Year firework. It comes back
   *  shortly before it is sung again. */
  launchWord(word: HTMLElement, start: number, end: number, flightMs: number) {
    if (this.launched.has(word)) return false;
    // Leave enough time for the word to fly away before it is needed.
    if (start > this.time && start - this.time < flightMs + wordRevealMs)
      return false;
    this.launched.add(word);
    this.missing.set(word, { start, end });
    word.setAttribute("data-lyric-launched", "");
    return true;
  }
  private setTime(time: number) {
    if (this.missing.size) this.revealWords(time);
    this.time = time;
  }
  /** Brings launched words back as they are due, or the whole of a line the
   *  listener clicked, sung or not. */
  revealWords(time: number, clicked?: HTMLElement) {
    const rewind = time < this.time - 80;
    const due: { word: HTMLElement; start: number }[] = [];
    for (const [word, { start, end }] of this.missing) {
      if (!word.isConnected) {
        word.removeAttribute("data-lyric-launched");
        this.missing.delete(word);
        continue;
      }
      if (clicked) {
        if (!clicked.contains(word)) continue;
      } else {
        if (start - time > wordRevealMs) continue;
        if (start <= this.time && !(rewind && time <= end)) continue;
      }
      due.push({ word, start });
      this.missing.delete(word);
    }
    if (!due.length) return;
    const animate =
      !this.reduceMotion &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Launch order is random. Use lyric order for shared timestamps and
    // compress the stagger when a seek crosses many cues in one frame.
    due.sort(
      (a, b) =>
        a.start - b.start ||
        (a.word.compareDocumentPosition(b.word) &
        Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1),
    );
    const step = Math.min(55, 180 / Math.max(1, due.length - 1));
    due.forEach(({ word, start }, index) => {
      word.removeAttribute("data-lyric-launched");
      if (!animate) return;
      const delay = index * step;
      const duration = Math.max(
        130,
        Math.min(wordRevealMs, start - time - delay),
      );
      const rtl = word.matches(":dir(rtl)");
      word.animate(
        [
          {
            opacity: 0,
            clipPath: rtl
              ? "inset(-50% 0 -50% 100%)"
              : "inset(-50% 100% -50% 0)",
          },
          { opacity: 1, clipPath: "inset(-50% -25%)" },
        ],
        { delay, duration, fill: "backwards", easing: "ease-out" },
      );
    });
  }
  /** Lets New Year fireworks find this animator from the lyrics root. */
  attachClock(root: Element | null) {
    if (root) playbackClocks.set(root, this);
    return () => {
      if (root && playbackClocks.get(root) === this)
        playbackClocks.delete(root);
      this.dispose();
    };
  }
  private live = new Map<number, Syllable[]>();
  /** Finished lines whose words still hold their layers. */
  private layered = new Set<number>();
  private wiping = new Map<number, string>();
  private ends: number[];
  private time = 0;
  private last = performance.now();
  private frame = 0;
  /** Song time while playing, read each frame so lyrics need not render
   *  again for words to move. */
  private clock?: () => number;
  private stopActivity?: () => void;
  constructor(
    private lyrics: Lyrics,
    private line: (index: number) => HTMLElement | null,
    private reduceMotion: boolean,
    private simple = false,
    private appleStyle = false,
    /** The Highlighter estimates words for lines that carry no timing. */
    private estimatedWords = false,
  ) {
    this.ends = lyrics.lines.map(vocalEnd);
    const wake = () => {
      if (
        !document.hidden &&
        !windowActivity().minimized &&
        (this.clock || this.live.size > 0) &&
        !this.frame
      ) {
        this.last = performance.now();
        this.frame = requestAnimationFrame(this.run);
      }
    };
    const offActivity = onWindowActivity(wake);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", wake);
    }
    this.stopActivity = () => {
      offActivity();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", wake);
      }
    };
  }
  /** Sets song time and steps. Keeps stepping on its own while springs
   * settle, such as after a pause or a seek. */
  update(time: number) {
    this.setTime(time);
    this.run();
  }
  /** Reads song time on every frame from `clock`, or stops when undefined. */
  follow(clock?: () => number) {
    if (clock === this.clock) return;
    this.clock = clock;
    if (clock) this.run();
  }
  /** Drops all motion so text snaps to its resting state, as after a jump
   * in song time. */
  reset() {
    for (const [index, syllables] of this.live) this.release(index, syllables);
    for (const index of this.layered) this.unlayer(index);
    for (const index of [...this.wiping.keys()]) this.wipe(index, Number.NaN);
  }
  /** A line without word timing fills top to bottom while it is sung. It
   *  turns active slightly early, so it rests unfilled until it starts. */
  private wipe(index: number, position: number) {
    const element = this.line(index);
    if (Number.isNaN(position)) {
      element?.style.removeProperty("--line-wipe");
      element?.style.removeProperty("--line-wipe-ratio");
      this.wiping.delete(index);
      return;
    }
    const value = `${position.toFixed(2)}%`;
    if (this.wiping.get(index) === value) return;
    element?.style.setProperty("--line-wipe", value);
    element?.style.setProperty(
      "--line-wipe-ratio",
      (position / 100).toFixed(4),
    );
    this.wiping.set(index, value);
  }

  dispose() {
    for (const word of this.missing.keys())
      word.removeAttribute("data-lyric-launched");
    this.missing.clear();
    this.clock = undefined;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.stopActivity?.();
    this.stopActivity = undefined;
    this.reset();
  }
  private run = () => {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (
      (typeof document !== "undefined" && document.hidden) ||
      windowActivity().minimized
    )
      return;
    const now = performance.now();
    // Under a frame rate cap, wait for the next allowed frame.
    if (!frameDue(this.last, now)) {
      this.frame = requestAnimationFrame(this.run);
      return;
    }
    const seconds = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (this.clock) this.setTime(this.clock());
    this.frame =
      this.step(seconds) || this.clock ? requestAnimationFrame(this.run) : 0;
  };
  /** Rests a line's words. A finished line keeps their layers: dropping
   * them redraws the text a fraction of a pixel off, so its words visibly
   * snap. They go once the line is a few lines back. */
  private release(index: number, syllables: Syllable[], finished = false) {
    if (finished) this.layered.add(index);
    else this.unlayer(index);
    for (const syllable of syllables) {
      for (const piece of syllable.pieces) clear(piece, finished);
      syllable.motion.free();
    }
    this.live.delete(index);
  }
  private unlayer(index: number) {
    const element = this.line(index);
    element?.removeAttribute("data-settling");
    element
      ?.querySelectorAll<HTMLElement>(
        ".lyric-syllable, .lyric-letter, .lyric-word[data-joined-script]",
      )
      .forEach((node) => node.style.removeProperty("--glow"));
    this.layered.delete(index);
  }
  private dropOldLayers(reached: number) {
    if (!this.layered.size) return;
    for (const index of this.layered)
      if (index < reached - LAYERED_LINES || index > reached)
        this.unlayer(index);
  }
  private build(index: number): Syllable[] | undefined {
    const element = this.line(index),
      words = this.lyrics.lines[index].words;
    const nodes = element?.querySelectorAll<HTMLElement>(".lyric-syllable");
    if (!nodes?.length) return undefined;
    // Syllables may carry their own timing (Space Gravity splits words
    // across floating pieces); otherwise they match the line's words.
    const timed = nodes[0].dataset.start !== undefined;
    if (!timed && nodes.length !== words.length) return undefined;
    const times = Array.from(nodes, (node, part) =>
      timed
        ? [Number(node.dataset.start), Number(node.dataset.end)]
        : [words[part].start_ms, words[part].end_ms],
    );
    const joinedWords = new Map<HTMLElement, [number, number]>();
    nodes.forEach((node, part) => {
      const word = node.parentElement;
      if (!word?.hasAttribute("data-joined-script")) return;
      const [start, end] = times[part];
      const span = joinedWords.get(word);
      joinedWords.set(
        word,
        span
          ? [Math.min(span[0], start), Math.max(span[1], end)]
          : [start, end],
      );
    });
    // Joined syllables are inline, so their word's box carries the motion.
    const wordMotion = Array.from(joinedWords, ([element, [start, end]]) => ({
      start,
      end,
      pieces: [{ element, written: new Map<string, string>() }],
      motion: new engine.Syllable(
        start,
        end,
        false,
        0,
        0,
        0,
        1,
        this.simple,
      ),
    }));
    const syllables = Array.from(nodes, (node, part) => {
      const emphasis = node.classList.contains("emphasis");
      const [start, end] = times[part];
      const letters = emphasis
        ? Array.from(node.querySelectorAll<HTMLElement>(".lyric-letter"))
        : [];
      const pieces = [node, ...letters].map((element) => ({
        element,
        written: new Map<string, string>(),
      }));
      const word = node.parentElement?.dataset;
      return {
        pieces,
        start,
        end,
        ripple:
          word?.wordStart === undefined
            ? undefined
            : { start: Number(word.wordStart), end: Number(word.wordEnd) },
        motion: new engine.Syllable(
          start,
          end,
          emphasis,
          letters.length,
          Number(node.dataset.letterOffset ?? 0),
          Number(node.dataset.letterCount ?? letters.length),
          1,
          this.simple,
        ),
      };
    });
    return this.appleStyle ? syllables : [...wordMotion, ...syllables];
  }
  private step(seconds: number): boolean {
    const time = this.time,
      simple = this.simple,
      entry =
        time +
        (this.clock && !simple && !this.appleStyle && !this.reduceMotion
          ? ENTRY_LEAD_MS
          : 0);
    let moving = false;
    let reached = -1;
    const lines = this.lyrics.lines;
    const memory = engine.wasmMemory();
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (line.start_ms <= time) reached = index;
      const hasWords = line.words.length > 0 || this.estimatedWords;
      if (!hasWords) {
        if (
          // Early scroll lights the line up to a second before it starts.
          (line.start_ms - 1000 <= time && time < this.ends[index]) ||
          this.wiping.has(index)
        ) {
          const position = engine.lineWipe(
            line.start_ms,
            this.ends[index],
            time,
            simple,
          );
          if (!Number.isNaN(position) || this.wiping.has(index))
            this.wipe(index, position);
        }
        continue;
      }
      const active = line.start_ms <= entry && time < this.ends[index];
      let syllables = this.live.get(index);
      if (!active && !syllables) continue;
      if (syllables && entry < line.start_ms) {
        this.release(index, syllables);
        continue;
      }
      if (!syllables) {
        syllables = this.build(index);
        if (!syllables) continue;
        this.live.set(index, syllables);
        if (!simple) {
          this.layered.delete(index);
          this.line(index)?.setAttribute("data-settling", "");
        }
      }
      if (this.appleStyle) {
        if (!active) this.release(index, syllables);
        else
          for (const syllable of syllables)
            animateAppleStyle(syllable, time, this.reduceMotion);
        continue;
      }
      let awake = false;
      for (const syllable of syllables) {
        const stepped = syllable.motion.step(time, seconds, this.reduceMotion);
        awake = stepped || awake;
        if (
          !stepped &&
          syllable.primed &&
          !this.reduceMotion &&
          time + 250 < syllable.start
        ) {
          continue;
        }
        syllable.primed = true;
        const ptr = syllable.motion.valuesPtr();
        const len = syllable.motion.valuesLen();
        const values = new Float64Array(memory.buffer, ptr, len);
        for (let part = 0; part < syllable.pieces.length; part++) {
          show(syllable.pieces[part], values, part * VALUES);
        }
      }
      moving ||= awake;
      if (!awake && !active) this.release(index, syllables, !simple);
    }
    if (!simple) this.dropOldLayers(reached);
    return moving;
  }
}
