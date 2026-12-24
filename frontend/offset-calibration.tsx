import { useEffect, useRef, useState } from "react";
import { dismissOnBackdrop } from "./backdrop";
import { keyLabel } from "./ttml-keys";
import { EFFECT_RATE, effectOutput } from "./effect-output";
import {
  addTap,
  BEAT_MS,
  BEATS,
  clickSamples,
  MINIMUM_TAPS,
  tapOffset,
  TEST_MS,
} from "./tap-calibration";

/** Opening an output takes a moment that would delay the first sound. */
const OPEN_MS = 800;
const LEAD_MS = 600;

const clickBuffer = () => {
  const samples = clickSamples(EFFECT_RATE);
  const buffer = new AudioBuffer({
    length: samples.length,
    numberOfChannels: 2,
    sampleRate: EFFECT_RATE,
  });
  buffer.copyToChannel(samples, 0);
  buffer.copyToChannel(samples, 1);
  return buffer;
};

/** Starts the clicks and answers when the first is heard, on the clock key
 *  presses are stamped with. */
async function playClicks(stopped: () => boolean) {
  if (__LYSSNA_WEB__) {
    const context = new AudioContext();
    await context.resume();
    const source = context.createBufferSource();
    source.buffer = clickBuffer();
    source.connect(context.destination);
    const latency = context.outputLatency || context.baseLatency || 0;
    source.start(context.currentTime + LEAD_MS / 1000);
    return {
      startsAt: performance.now() + LEAD_MS + latency * 1000,
      stop: () => void context.close().catch(() => {}),
    };
  }
  // Lyssna's own output, so the clicks take the same way out as the music.
  const output = effectOutput(() => 1);
  output.play(
    new AudioBuffer({
      length: 1,
      numberOfChannels: 2,
      sampleRate: EFFECT_RATE,
    }),
    Date.now(),
  );
  await new Promise((resolve) => window.setTimeout(resolve, OPEN_MS));
  if (!stopped()) output.play(clickBuffer(), Date.now() + LEAD_MS);
  return { startsAt: performance.now() + LEAD_MS, stop: output.close };
}

interface Run {
  startsAt?: number;
  taps: Map<number, number>;
  stop?: () => void;
  timer?: number;
}
type Phase = "ready" | "starting" | "running" | { offset: number };

export function OffsetCalibration({
  tapKey,
  onStart,
  onApply,
  onClose,
}: {
  tapKey: string;
  onStart: () => void;
  onApply: (offset: number) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("ready");
  const [left, setLeft] = useState(TEST_MS / 1000);
  const [problem, setProblem] = useState("");
  const run = useRef<Run>(undefined);
  const apply = useRef(onApply);
  apply.current = onApply;
  const stop = () => {
    window.clearInterval(run.current?.timer);
    run.current?.stop?.();
    run.current = undefined;
  };
  useEffect(() => stop, []);
  const start = async () => {
    if (run.current) return;
    const mine: Run = { taps: new Map() };
    run.current = mine;
    setProblem("");
    setLeft(TEST_MS / 1000);
    setPhase("starting");
    onStart();
    try {
      const clicks = await playClicks(() => run.current !== mine);
      if (run.current !== mine) return clicks.stop();
      Object.assign(mine, clicks);
    } catch {
      if (run.current !== mine) return;
      stop();
      setProblem("Couldn't play the clicks. Try again.");
      setPhase("ready");
      return;
    }
    setPhase("running");
    mine.timer = window.setInterval(() => {
      const elapsed = performance.now() - mine.startsAt!;
      setLeft(Math.ceil((TEST_MS - Math.max(0, elapsed)) / 1000));
      if (elapsed < BEATS * BEAT_MS) return;
      stop();
      const found = tapOffset(mine.taps);
      if ("offset" in found) {
        apply.current(found.offset);
        setPhase(found);
        return;
      }
      setProblem(
        found.problem === "few"
          ? `Tap along to at least ${MINIMUM_TAPS} clicks after the first two.`
          : "Those taps were too uneven to measure. Follow the beat and try again.",
      );
      setPhase("ready");
    }, 50);
  };
  const tap = (at: number) => {
    const { startsAt, taps } = run.current ?? {};
    if (startsAt !== undefined) addTap(taps!, at - startsAt);
  };
  const done = typeof phase === "object";
  const running = phase === "running";
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (phase !== "starting") button.current?.focus();
  }, [phase]);
  return (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(onClose)}>
      <div
        className="ttml-dialog ttml-calibration"
        role="dialog"
        aria-modal="true"
        aria-label="Calibrate offset"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "Escape") {
            event.stopPropagation();
            return onClose();
          }
          const key = event.key.toLowerCase();
          const press = key === " " || key === "enter";
          if (!running || (key !== tapKey && !press)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) tap(event.timeStamp);
        }}
        onKeyUp={(event) => {
          // Space would also click the button as it comes up.
          if (running && event.key === " ") event.preventDefault();
        }}
      >
        <h3>{done ? "Tap offset saved" : "Calibrate offset"}</h3>
        {done ? (
          <>
            <strong className="ttml-calibration-result">
              {phase.offset > 0 ? "+" : ""}
              {phase.offset} ms
            </strong>
            <p className="ttml-hint">
              {phase.offset
                ? `Your next taps are timed ${phase.offset < 0 ? "earlier" : "later"} by this much.`
                : "Your taps already land on the beat."}
            </p>
          </>
        ) : (
          <p className="ttml-hint" role={running ? "timer" : undefined}>
            {running
              ? `Tap on every click. ${left}s left.`
              : "Tap along to ten seconds of clicks, using the headphones or speakers you sync with."}
          </p>
        )}
        {problem && (
          <p className="ttml-calibration-problem" role="status">
            {problem}
          </p>
        )}
        <div className="ttml-dialog-row end">
          {!done && (
            <button type="button" onClick={onClose}>
              <span>Cancel</span>
            </button>
          )}
          <button
            ref={button}
            type="button"
            className="primary"
            disabled={phase === "starting"}
            onPointerDown={(event) => {
              if (running && event.button === 0) tap(event.timeStamp);
            }}
            onClick={() => {
              if (done) onClose();
              else if (phase === "ready") void start();
            }}
          >
            {done ? (
              <span>Done</span>
            ) : running ? (
              <span>
                Tap <kbd>{keyLabel(tapKey)}</kbd>
              </span>
            ) : (
              <span>{phase === "starting" ? "Starting…" : "Start"}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
