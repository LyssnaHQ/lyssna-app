/** The countdown's sounds: a drum and a rising bell on each of the last ten
 *  seconds, a swell into midnight, then a chord. Synthesised, so there is
 *  nothing to download or license. */

const RISE = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];
const ROOT = 261.63;
const pitch = (semitones: number) => ROOT * 2 ** (semitones / 12);

function noise(audio: BaseAudioContext, seconds: number) {
  const buffer = audio.createBuffer(
    1,
    Math.ceil(audio.sampleRate * seconds),
    audio.sampleRate,
  );
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  return source;
}

function envelope(
  audio: BaseAudioContext,
  out: AudioNode,
  at: number,
  level: number,
  length: number,
) {
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(level, at + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  gain.connect(out);
  return gain;
}

function drum(
  audio: BaseAudioContext,
  out: AudioNode,
  at: number,
  level: number,
) {
  const body = audio.createOscillator();
  body.frequency.setValueAtTime(130, at);
  body.frequency.exponentialRampToValueAtTime(46, at + 0.16);
  body.connect(envelope(audio, out, at, level, 0.42));
  body.start(at);
  body.stop(at + 0.45);
  const skin = noise(audio, 0.05);
  const filter = audio.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 1900;
  skin.connect(filter).connect(envelope(audio, out, at, level * 0.35, 0.05));
  skin.start(at);
}

function bell(
  audio: BaseAudioContext,
  out: AudioNode,
  at: number,
  frequency: number,
  level: number,
  length: number,
) {
  // Partials of a struck bar; the high ones die away first.
  for (const [ratio, share, ring] of [
    [1, 1, 1],
    [2.76, 0.32, 0.5],
    [5.4, 0.12, 0.22],
  ]) {
    const partial = audio.createOscillator();
    partial.frequency.value = frequency * ratio;
    partial.connect(envelope(audio, out, at, level * share, length * ring));
    partial.start(at);
    partial.stop(at + length * ring + 0.05);
  }
}

/** Books every sound still to come; midnight is in the context's own time. */
export function scheduleCountdown(
  audio: BaseAudioContext,
  out: AudioNode,
  midnight: number,
) {
  const now = audio.currentTime;
  for (let left = 10; left >= 1; left--) {
    const at = midnight - left;
    if (at < now) continue;
    const closing = left <= 3;
    drum(audio, out, at, closing ? 0.62 : 0.42);
    if (closing) drum(audio, out, at + 0.5, 0.3);
    const note = pitch(12 + RISE[10 - left]);
    bell(audio, out, at, note, closing ? 0.26 : 0.18, 1.1);
    if (closing) bell(audio, out, at, note / 2, 0.14, 1.1);
  }
  if (midnight > now) {
    const from = Math.max(now, midnight - 3);
    const swell = noise(audio, midnight - from);
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(300, from);
    filter.frequency.exponentialRampToValueAtTime(5200, midnight);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, from);
    gain.gain.exponentialRampToValueAtTime(0.22, midnight - 0.03);
    gain.gain.linearRampToValueAtTime(0, midnight);
    swell.connect(filter).connect(gain).connect(out);
    swell.start(from);
    drum(audio, out, midnight, 0.85);
    [0, 7, 12, 16, 19, 24].forEach((step, index) =>
      bell(audio, out, midnight + index * 0.045, pitch(step), 0.15, 4.5),
    );
  }
}

/** Plays the countdown to `end`, a wall-clock time, until closed. */
export function countdownAudio(end: number, level: () => number) {
  let audio: AudioContext;
  try {
    audio = new AudioContext();
  } catch {
    return;
  }
  const master = audio.createGain();
  const limiter = audio.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.ratio.value = 12;
  master.connect(limiter).connect(audio.destination);
  const update = () =>
    master.gain.setTargetAtTime(level(), audio.currentTime, 0.03);
  master.gain.value = level();
  const timer = setInterval(update, 100);
  let closed = false;
  void audio
    .resume()
    .then(() => {
      if (!closed)
        scheduleCountdown(
          audio,
          master,
          audio.currentTime + (end - Date.now()) / 1000,
        );
    })
    .catch(() => {});
  return () => {
    closed = true;
    clearInterval(timer);
    void audio.close().catch(() => {});
  };
}
