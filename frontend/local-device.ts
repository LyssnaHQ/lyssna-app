import type { AppState } from "./state";
import type { Device } from "./types";

/** Whether a Connect device is this computer. Names repeat between computers,
 *  so they decide only when either ID is unknown. */
export function isThisComputer(
  state: Partial<Pick<AppState, "local_device_id" | "local_device_name">>,
  device: Partial<Pick<Device, "id" | "name">>,
) {
  if (device.name !== state.local_device_name) return false;
  return (
    !device.id ||
    !state.local_device_id ||
    device.id === state.local_device_id ||
    device.id === "offline"
  );
}

/** Whether the music comes out of some other Connect device. */
export function playingElsewhere(
  state: Pick<AppState, "playback"> &
    Partial<Pick<AppState, "local_device_id" | "local_device_name">>,
) {
  const { device } = state.playback;
  return (
    device.is_active === true &&
    device.id !== "ytm" &&
    !!device.name &&
    !isThisComputer(state, device)
  );
}
