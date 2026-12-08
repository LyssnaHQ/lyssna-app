import { useEffect, useRef } from "react";
import { gridStep, type Beat } from "./beat-tempo";

/**
 * Clicks on every beat of the grid while the song plays, louder on each
 * fourth. Clicks are scheduled a little ahead on the Web Audio clock and
 * follow the song's position, so seeks and speed changes stay in step.
 */
export function useBeatMetronome({
  enabled,
  beat,
  read,
  playing,
  rate,
  offset,
  volume,
}: {
  enabled: boolean;
  beat: Beat | undefined;
  /** The song's position in lyric time, which `offset` shifts the grid into. */
  read: () => number;
  playing: boolean;
  rate: number;
  offset: number;
  volume: number;
}) {
  const level = useRef(volume);
  level.current = volume;
  const reading = useRef(read);
  reading.current = read;
  const context = useRef<AudioContext>(undefined);
  useEffect(
    () => () => {
      void context.current?.close().catch(() => {});
    },
    [],
  );
  useEffect(() => {
    if (!enabled || !beat || !playing || !(rate > 0)) return;
    let audio: AudioContext;
    try {
      audio = context.current ??= new AudioContext();
    } catch {
      return;
    }
    void audio.resume().catch(() => {});
    const scheduled = new Set<OscillatorNode>();
    const period = gridStep(beat, 1);
    const offsetMs = beat.offsetMs + offset;
    let nextBeat: number | undefined;
    let anchor: { time: number; position: number } | undefined;
    let motion: { time: number; position: number } | undefined;
    const output = audio.createGain();
    output.connect(audio.destination);
    const clear = () => {
      for (const tick of scheduled) tick.stop();
      scheduled.clear();
      nextBeat = undefined;
      anchor = undefined;
    };
    const pass = () => {
      if (audio.state !== "running") return;
      const clock = audio.currentTime;
      const position = reading.current();
      output.gain.value = Math.max(0, Math.min(1, level.current));
      if (!motion || position < motion.position) {
        clear();
        motion = { time: clock, position };
        return;
      }
      if (position > motion.position) motion = { time: clock, position };
      else if (!anchor || clock - motion.time > 0.13) {
        clear();
        return;
      }
      const predicted =
        anchor && anchor.position + (clock - anchor.time) * 1000 * rate;
      // A position read now and then jitters; a jump is a seek.
      if (
        predicted === undefined ||
        !anchor ||
        Math.abs(predicted - position) > 85
      ) {
        clear();
        anchor = { time: clock, position };
      } else anchor.position += (position - predicted) * 0.13;
      const latency = audio.outputLatency || audio.baseLatency || 0;
      const now =
        anchor.position + (clock + latency - anchor.time) * 1000 * rate;
      const first = Math.ceil((now - offsetMs) / period);
      nextBeat = Math.max(first, nextBeat ?? first);
      for (;;) {
        const ms = offsetMs + nextBeat * period;
        const at =
          anchor.time + (ms - anchor.position) / (1000 * rate) - latency;
        if (at > clock + 0.075) break;
        const downbeat = nextBeat % 4 === 0;
        nextBeat++;
        if (ms < 0 || at < clock) continue;
        const tick = audio.createOscillator();
        const shape = audio.createGain();
        tick.frequency.value = downbeat ? 1250 : 900;
        shape.gain.setValueAtTime(0, at);
        shape.gain.linearRampToValueAtTime(downbeat ? 0.12 : 0.08, at + 0.002);
        shape.gain.exponentialRampToValueAtTime(0.001, at + 0.032);
        tick.connect(shape).connect(output);
        tick.onended = () => {
          scheduled.delete(tick);
          tick.disconnect();
          shape.disconnect();
        };
        scheduled.add(tick);
        tick.start(at);
        tick.stop(at + 0.035);
      }
    };
    const timer = window.setInterval(pass, 25);
    pass();
    return () => {
      window.clearInterval(timer);
      clear();
      output.disconnect();
    };
  }, [beat, enabled, playing, rate, offset]);
}
