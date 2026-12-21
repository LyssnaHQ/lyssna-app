import recordings from "./fireworks.ogg?inline";

// CC0 Freesound recordings, trimmed and mixed to mono in one bundled clip.
// See THIRD_PARTY_NOTICES.md.
const clips = {
  whistle: [0, 0.8],
  burst: [1, 1.96],
  pop: [3, 0.83],
  crackle: [4, 1.42],
} as const;

let decoded: Promise<AudioBuffer> | undefined;
function samples(audio: AudioContext) {
  const raw = atob(recordings.slice(recordings.indexOf(",") + 1));
  return audio.decodeAudioData(
    Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer,
  );
}

/** Open air: a few echoes off buildings, then a dark, thinning tail. */
function outdoors(audio: AudioContext) {
  const rate = audio.sampleRate;
  const impulse = audio.createBuffer(2, rate * 2, rate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    let dark = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / rate;
      dark += 0.16 * (Math.random() * 2 - 1 - dark);
      data[i] = dark * Math.min(1, t / 0.05) * Math.exp(-t / 0.4);
    }
    for (const [delay, level] of [
      [0.11, 0.5],
      [0.23, 0.35],
      [0.42, 0.22],
    ])
      data[Math.round((delay + channel * 0.013) * rate)] += level;
  }
  const reverb = audio.createConvolver();
  reverb.buffer = impulse;
  return reverb;
}

/** Firework sounds, scaled by the player's own volume so muting the song
 *  mutes them too. */
export function fireworkAudio(playerVolume: () => number) {
  let audio: AudioContext;
  try {
    audio = new AudioContext();
  } catch {
    return;
  }
  let closed = false;
  const master = audio.createGain();
  master.gain.value = 0;
  // Distance takes the edge off each burst and leaves its echo.
  const air = audio.createBiquadFilter();
  air.type = "lowpass";
  air.frequency.value = 3800;
  const echo = audio.createGain();
  echo.gain.value = 0.7;
  master.connect(air).connect(audio.destination);
  air.connect(outdoors(audio)).connect(echo).connect(audio.destination);
  let volume = 0;
  const update = () => {
    const level = Math.min(1, Math.max(0, playerVolume() || 0));
    master.gain.value = Math.min(0.6, level * volume);
  };
  const resume = () => {
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  };
  resume();
  window.addEventListener("pointerdown", resume);
  window.addEventListener("keydown", resume);

  function play(
    buffer: AudioBuffer,
    clip: keyof typeof clips,
    at: number,
    pan: number,
    pitch: number,
    level = 1,
  ) {
    const source = audio.createBufferSource();
    const stereo = audio.createStereoPanner();
    const gain = audio.createGain();
    gain.gain.value = level;
    source.buffer = buffer;
    source.playbackRate.value = pitch;
    stereo.pan.value = pan;
    source.connect(gain).connect(stereo).connect(master);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      stereo.disconnect();
    };
    source.start(at, ...clips[clip]);
  }
  return {
    setVolume(percent: number) {
      volume = Math.min(100, Math.max(0, percent || 0)) / 100;
      update();
    },
    rocket(delayMs: number, x: number) {
      update();
      if (!master.gain.value) return;
      const started = performance.now();
      const pan = (x - 0.5) * 1.3;
      function schedule(buffer: AudioBuffer) {
        if (closed || audio.state !== "running" || !master.gain.value) return;
        // Context startup can take a frame. Never replay old bursts after autoplay unlocks.
        const elapsed = performance.now() - started;
        if (elapsed > delayMs + 80) return;
        const at = audio.currentTime;
        if (delayMs > 0 && elapsed < 60 && Math.random() < 0.45)
          play(buffer, "whistle", at, pan, 1 + Math.random() * 0.16, 0.45);
        const hit = at + Math.max(0, delayMs - elapsed) / 1000;
        const large = Math.random() < 0.68;
        play(
          buffer,
          large ? "burst" : "pop",
          hit,
          pan,
          0.86 + Math.random() * 0.26,
        );
        if (Math.random() < (large ? 0.65 : 0.3))
          play(
            buffer,
            "crackle",
            hit + 0.13 + Math.random() * 0.16,
            pan,
            0.85 + Math.random() * 0.3,
            0.48,
          );
      }
      const ready = (decoded ??= samples(audio));
      void Promise.all([ready, audio.state === "suspended" && audio.resume()])
        .then(([buffer]) => schedule(buffer))
        .catch(() => {});
    },
    close() {
      closed = true;
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
      master.disconnect();
      void audio.close().catch(() => {});
    },
  };
}
