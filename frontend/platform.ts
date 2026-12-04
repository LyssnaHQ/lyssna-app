/** Build platform supplied by the Tauri CLI, with a local Vite fallback. */
export const IS_MAC = ["macos", "darwin"].includes(__APP_PLATFORM__);
export const IS_LINUX = __APP_PLATFORM__ === "linux";
export const MODIFIER = IS_MAC ? "Cmd" : "Ctrl";
export const PLATFORM_LABEL = IS_MAC
  ? "macOS"
  : IS_LINUX
    ? "Linux"
    : "Windows (64 bit)";
