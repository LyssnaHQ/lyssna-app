import { decodeClip, effectOutput } from "./effect-output";

/** Seconds of counting before midnight in the recording. */
const LEAD = 10;

let decoded: Promise<AudioBuffer> | undefined;

/** A distant crowd counts down to `end`, a wall-clock time, then cheers under
 *  the city's fireworks. Call the result to fade it out early. */
export function countdownAudio(end: number, level: () => number) {
  const output = effectOutput(level);
  // CC0 Freesound recordings of real crowds; see THIRD_PARTY_NOTICES.md.
  decoded ??= import("./countdown.ogg?inline").then((clip) =>
    decodeClip(clip.default),
  );
  decoded
    .then((buffer) => output.play(buffer, end - LEAD * 1000))
    .catch(() => {
      decoded = undefined;
    });
  return output.close;
}
