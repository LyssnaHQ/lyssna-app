/** Seconds of counting before midnight in the recording. */
const LEAD = 10;

let decoded: Promise<AudioBuffer> | undefined;
async function recording(audio: AudioContext) {
  // CC0 Freesound recordings of real crowds; see THIRD_PARTY_NOTICES.md.
  const { default: url } = await import("./countdown.ogg?inline");
  const raw = atob(url.slice(url.indexOf(",") + 1));
  return audio.decodeAudioData(
    Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer,
  );
}

/** A distant crowd counts down to `end`, a wall-clock time, then cheers under
 *  the city's fireworks. Call the result to fade it out early. */
export function countdownAudio(end: number, level: () => number) {
  let audio: AudioContext;
  try {
    audio = new AudioContext();
  } catch {
    return;
  }
  const master = audio.createGain();
  master.gain.value = level();
  master.connect(audio.destination);
  const timer = setInterval(
    () => master.gain.setTargetAtTime(level(), audio.currentTime, 0.03),
    100,
  );
  let closed = false;
  decoded ??= recording(audio);
  void Promise.all([decoded, audio.resume()])
    .then(([buffer]) => {
      if (closed) return;
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(master);
      const wait = (end - Date.now()) / 1000 - LEAD;
      source.start(audio.currentTime + Math.max(0, wait), Math.max(0, -wait));
    })
    .catch(() => {
      decoded = undefined;
    });
  return () => {
    closed = true;
    clearInterval(timer);
    master.gain.setTargetAtTime(0, audio.currentTime, 0.06);
    setTimeout(() => void audio.close().catch(() => {}), 350);
  };
}
