import { useEffect, useReducer, useRef } from "react";
import { isThisComputer } from "./local-device";
import { rpc, subscribe } from "./bridge";
import { setBackgroundFrameCap, setFrameCap } from "./frame-cap";
import { clearLivePosition, publishLivePosition } from "./live-position";
import { emptyState, reducer, type Action, type AppState } from "./state";
import type { PlayerRequest, Snapshot } from "./types";
import { setWindowActivity, setWindowPosition } from "./window-activity";

/** App state for a secondary window (the lyrics popout or Cinema): the
 *  desktop's snapshot, then the same events the main window follows. */
export function useDesktopState() {
  const [state, dispatch] = useReducer(reducer, emptyState);
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const syncActivity = () =>
      setWindowActivity({
        minimized: document.hidden,
        focused: document.hasFocus(),
      });
    syncActivity();
    window.addEventListener("focus", syncActivity);
    window.addEventListener("blur", syncActivity);
    document.addEventListener("visibilitychange", syncActivity);
    let disposed = false,
      unlisten: (() => void) | undefined;
    const pending: Parameters<typeof dispatch>[0][] = [];
    let bootstrapped = false;
    void (async () => {
      unlisten = await subscribe((event) => {
        if (disposed) return;
        if (event.type === "window_moved") {
          setWindowPosition(event.x, event.y);
          return;
        }
        if (event.type === "window_activity") {
          syncActivity();
          return;
        }
        if (bootstrapped) {
          if (event.type === "native_position") {
            const cur = stateRef.current;
            if (
              event.playing === undefined &&
              !event.seeked &&
              !cur.pending &&
              cur.playback.is_playing &&
              event.uri === cur.playback.item?.uri
            ) {
              publishLivePosition({
                uri: event.uri,
                position_ms: event.position_ms,
                observed_at:
                  typeof event.observed_at === "number" &&
                  Number.isFinite(event.observed_at)
                    ? event.observed_at
                    : Date.now(),
              });
              return;
            }
            clearLivePosition();
          } else if (event.type === "playback") {
            clearLivePosition();
          }
          dispatch(event);
        } else pending.push(event);
      });
      const snapshot = await rpc<Snapshot>("bootstrap");
      if (disposed) return;
      clearLivePosition();
      dispatch({ type: "bootstrap", snapshot });
      bootstrapped = true;
      pending.splice(0).forEach(dispatch);
    })();
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("focus", syncActivity);
      window.removeEventListener("blur", syncActivity);
      document.removeEventListener("visibilitychange", syncActivity);
    };
  }, []);
  useEffect(() => {
    setFrameCap(
      state.settings.animation_fps_cap_enabled
        ? (state.settings.animation_fps_cap ?? 60)
        : 0,
    );
  }, [
    state.settings.animation_fps_cap_enabled,
    state.settings.animation_fps_cap,
  ]);
  useEffect(() => {
    setBackgroundFrameCap(state.settings.background_fps_cap === true);
  }, [state.settings.background_fps_cap]);
  return [state, dispatch] as const;
}

/** Where the main window sends controls: this computer, or the device
 *  Spotify reports active. */
export function playerTarget(state: AppState) {
  const active = state.devices.find((device) => device.is_active);
  return !active || isThisComputer(state, active) || !active.id
    ? "native"
    : active.id;
}

/** Sends a player command to the device the main window would, and says so
 *  when it fails. */
export const sendPlayer = (
  state: AppState,
  request: PlayerRequest,
  dispatch: (action: Action) => void,
) =>
  void rpc("player", { request, target: playerTarget(state) }).catch((reason) =>
    dispatch({
      type: "notice",
      message: `Couldn't control playback: ${reason instanceof Error ? reason.message : String(reason)}`,
      error: true,
    }),
  );
