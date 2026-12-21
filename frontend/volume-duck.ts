import { windowActivity, onWindowActivity } from "./window-activity";

const STORE_KEY = "lyssna.volume-duck";
const DROP_DB = 10;
const DOWN_MS = 2500;
const UP_MS = 3500;

/** How loud the player is at a volume from 0 to 1, on its own curve:
 *  linear for the bottom tenth, then 50 dB, as in Spotify. */
export const loudness = (volume: number) =>
  Math.min(1, Math.max(0, volume) / 0.1) *
  10 ** (2.5 * (Math.min(1, Math.max(0.1, volume)) - 1));

/** The slider position, 0 to 100, that sounds DROP_DB quieter. */
function lowered(volume: number) {
  const target = loudness(volume / 100) * 10 ** (-DROP_DB / 20);
  const knee = loudness(0.1);
  return Math.round(
    target < knee ? (10 * target) / knee : 100 + 40 * Math.log10(target),
  );
}

type Player = {
  /** The player's volume, 0 to 100. */
  read: () => number;
  send: (volume: number) => void;
};

/** Eases the player's own volume down for a moment and back. Any volume the
 *  listener sets meanwhile wins, and the duck lets go. */
class VolumeDuck {
  private player?: Player;
  private base?: number;
  private low = 0;
  private level = 0;
  private timer?: ReturnType<typeof setInterval>;
  private sending = false;

  /** The volume the listener chose, while it is turned down. */
  get chosen() {
    return this.base;
  }

  lower(player: Player, stepMs = 50) {
    this.player = player;
    if (this.base === undefined) {
      const volume = Math.round(player.read());
      if (volume < 5) return;
      this.base = this.level = volume;
      this.low = lowered(volume);
      this.remember();
    }
    this.ramp(this.low, DOWN_MS, stepMs);
  }

  restore(stepMs = 50) {
    if (this.base === undefined) return;
    this.ramp(this.base, UP_MS, stepMs, () => this.release());
  }

  /** Called for every volume request; ones not from here are the listener's. */
  noticed() {
    if (!this.sending) this.release();
  }

  /** Lyssna closed while the volume was down: put it back. */
  recover(player: Player) {
    if (this.base !== undefined) return;
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
      localStorage.removeItem(STORE_KEY);
      const volume = Math.round(player.read());
      if (saved && volume >= saved.low && volume < saved.base)
        player.send(saved.base);
    } catch {
      // Without storage there is nothing to put back.
    }
  }

  private ramp(
    to: number,
    duration: number,
    stepMs: number,
    done?: () => void,
  ) {
    clearInterval(this.timer);
    const from = this.level;
    const start = Date.now();
    const step = () => {
      const heard = this.player?.read() ?? this.level;
      // Changed from another device or a media key.
      if (heard < this.low - 1 || heard > (this.base ?? 100) + 1)
        return this.release();
      const t = Math.min(1, (Date.now() - start) / duration);
      const level = Math.round(from + (to - from) * t * t * (3 - 2 * t));
      if (level !== this.level) {
        this.level = level;
        this.sending = true;
        this.player?.send(level);
        this.sending = false;
      }
      if (t < 1) return;
      clearInterval(this.timer);
      done?.();
    };
    this.timer = setInterval(step, stepMs);
  }

  private release() {
    clearInterval(this.timer);
    if (this.base === undefined) return;
    this.base = undefined;
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      // Nothing was stored.
    }
  }

  private remember() {
    try {
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify({ base: this.base, low: this.low }),
      );
    } catch {
      // Only needed if Lyssna closes in the next few seconds.
    }
  }
}

export const volumeDuck = new VolumeDuck();

/** Whether the window can be seen; seasonal sounds stay quiet otherwise. */
export const windowShown = () =>
  !document.hidden && !windowActivity().minimized;

export function onWindowShown(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  const stop = onWindowActivity(listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    stop();
  };
}
