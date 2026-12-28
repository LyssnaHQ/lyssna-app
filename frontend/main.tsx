import "./storage-migration";
import React from "react";
// Default lyrics typeface: Inter (SIL OFL), with optical sizes for display text.
import "@fontsource-variable/inter/opsz.css";
// Interface typeface: Metropolis (public domain), woff2-only Latin weights.
import "./metropolis.css";
import "./vazirmatn.css";
import { createRoot } from "react-dom/client";
import "./fullscreen-lyrics.css";
import { installOverlayScrollbars } from "./overlay-scrollbar";
import { startDataReset } from "./settings-reset";

installOverlayScrollbars();

// Load only the requested window's view chunk so popout, Cinema and Setup
// avoid parsing the full App bundle.
const view = new URLSearchParams(location.search).get("view");
const dataReset = view ? undefined : await startDataReset();

async function renderView() {
  if (view === "setup") {
    const { Setup } = await import("./setup");
    return <Setup />;
  }
  if (view === "lyrics-popout") {
    const { LyricsPopout } = await import("./lyrics-popout");
    return <LyricsPopout />;
  }
  if (view === "cinema") {
    const { CinemaLyrics } = await import("./cinema");
    return <CinemaLyrics />;
  }
  const { default: App } = await import("./App");
  return <App dataReset={dataReset?.finished} />;
}

const rootElement = await renderView();
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{rootElement}</React.StrictMode>,
);
