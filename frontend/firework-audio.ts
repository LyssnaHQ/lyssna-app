import { decodeClip, EFFECT_RATE, effectOutput } from "./effect-output";

// CC0 Freesound recordings, trimmed and mixed to mono in one bundled clip.
// See THIRD_PARTY_NOTICES.md.
const clips = {
  whistle: [0, 0.8],
  burst: [1, 1.96],
  pop: [3, 0.83],
  crackle: [4, 1.42],
} as const;

/** Seconds a burst, its crackle and their echo take to die away. */
const TAIL = 3.6;

let decoded: Promise<AudioBuffer> | undefined;
let air: AudioBuffer | undefined;

/** Open air: a few echoes off buildings, then a dark, thinning tail. */
function outdoors(audio: BaseAudioContext) {
  if (!air) {
    const impulse = audio.createBuffer(2, EFFECT_RATE * 2, EFFECT_RATE);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      let dark = 0;
      for (let i = 0; i < data.length; i++) {
        const t = i / EFFECT_RATE;
        dark += 0.16 * (Math.random() * 2 - 1 - dark);
        data[i] = dark * Math.min(1, t / 0.05) * Math.exp(-t / 0.4);
      }
      for (const [delay, level] of [
        [0.11, 0.5],
        [0.23, 0.35],
        [0.42, 0.22],
      ])
        data[Math.round((delay + channel * 0.013) * EFFECT_RATE)] += level;
    }
    air = impulse;
  }
  const reverb = audio.createConvolver();
  reverb.buffer = air;
  return reverb;
}

/** One rocket that bursts `hit` seconds in. */
function render(buffer: AudioBuffer, hit: number, pan: number) {
  const audio = new OfflineAudioContext(
    2,
    Math.ceil((hit + TAIL) * EFFECT_RATE),
    EFFECT_RATE,
  );
  // Distance takes the edge off each burst and leaves its echo.
  const distance = audio.createBiquadFilter();
  distance.type = "lowpass";
  distance.frequency.value = 3800;
  const echo = audio.createGain();
  echo.gain.value = 0.7;
  const stereo = audio.createStereoPanner();
  stereo.pan.value = pan;
  stereo.connect(distance).connect(audio.destination);
  distance.connect(outdoors(audio)).connect(echo).connect(audio.destination);

  function play(
    clip: keyof typeof clips,
    at: number,
    pitch: number,
    level: number,
  ) {
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    gain.gain.value = level;
    source.buffer = buffer;
    source.playbackRate.value = pitch;
    source.connect(gain).connect(stereo);
    source.start(at, ...clips[clip]);
  }
  if (hit > 0 && Math.random() < 0.45)
    play("whistle", 0, 1 + Math.random() * 0.16, 0.45);
  const large = Math.random() < 0.68;
  play(large ? "burst" : "pop", hit, 0.86 + Math.random() * 0.26, 1);
  if (Math.random() < (large ? 0.65 : 0.3))
    play(
      "crackle",
      hit + 0.13 + Math.random() * 0.16,
      0.85 + Math.random() * 0.3,
      0.48,
    );
  return audio.startRendering();
}

/** Firework sounds, scaled by the player's own volume so muting the song
 *  mutes them too. */
export function fireworkAudio(playerVolume: () => number) {
  let volume = 0;
  const level = () =>
    Math.min(0.6, Math.min(1, Math.max(0, playerVolume() || 0)) * volume);
  const output = effectOutput(level);
  return {
    setVolume(percent: number) {
      volume = Math.min(100, Math.max(0, percent || 0)) / 100;
      output.update();
    },
    rocket(delayMs: number, x: number) {
      if (!level()) return;
      const at = Date.now();
      decoded ??= import("./fireworks.ogg?inline").then(({ default: url }) =>
        decodeClip(url),
      );
      decoded
        .then((buffer) =>
          render(buffer, Math.max(0, delayMs) / 1000, (x - 0.5) * 1.3),
        )
        .then((sound) => {
          // Too late to match its burst.
          if (Date.now() - at <= delayMs + 80) output.play(sound, at);
        })
        .catch(() => {
          decoded = undefined;
        });
    },
    close: output.close,
  };
}
