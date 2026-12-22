import { invoke } from "@tauri-apps/api/core";
import { rpc } from "./bridge";

export const EFFECT_RATE = 44_100;

/** Plays rendered sounds through Lyssna's own output, as its music does, so
 *  they follow the chosen device and recorders pick them up. */
export function effectOutput(level: () => number) {
  const id = crypto.getRandomValues(new Uint32Array(1))[0];
  let sent = -1;
  let closed = false;
  const update = () => {
    const next = Math.min(1, Math.max(0, level() || 0));
    if (closed || next === sent) return;
    sent = next;
    void rpc("effect_level", { id, level: next }).catch(() => {});
  };
  update();
  const timer = setInterval(update, 100);
  return {
    update,
    /** Starts a stereo buffer at a wall-clock time. */
    play(buffer: AudioBuffer, at: number) {
      if (closed) return;
      const left = buffer.getChannelData(0);
      const right = buffer.getChannelData(1);
      const samples = new Float32Array(left.length * 2);
      for (let i = 0; i < left.length; i++) {
        samples[i * 2] = left[i];
        samples[i * 2 + 1] = right[i];
      }
      void invoke("play_effect", new Uint8Array(samples.buffer), {
        headers: { "effect-id": String(id), "effect-at": String(at) },
      }).catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      void rpc("stop_effect", { id }).catch(() => {});
    },
  };
}

/** Decodes a bundled clip at the output's rate. */
export function decodeClip(url: string) {
  const raw = atob(url.slice(url.indexOf(",") + 1));
  return new OfflineAudioContext(2, 1, EFFECT_RATE).decodeAudioData(
    Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer,
  );
}
