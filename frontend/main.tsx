import "./storage-migration";
import React from "react";
// Default lyrics typeface: Inter (SIL OFL), with optical sizes for display text.
import "@fontsource-variable/inter/opsz.css";
// Interface typeface: Metropolis (public domain), Latin weights in use.
import "@fontsource/metropolis/latin-400.css";
import "@fontsource/metropolis/latin-500.css";
import "@fontsource/metropolis/latin-600.css";
import "@fontsource/metropolis/latin-700.css";
import "@fontsource/metropolis/latin-800.css";
import "@fontsource/metropolis/latin-900.css";
import "./vazirmatn.css";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./fullscreen-lyrics.css";
import { CreatorProfiles } from "./creator-profile";
import { installOverlayScrollbars } from "./overlay-scrollbar";
import { LyricsPopout, POPOUT_VIEW } from "./lyrics-popout";
import { CINEMA_VIEW, CinemaLyrics } from "./cinema";
import { SETUP_VIEW, Setup } from "./setup";
import { startDataReset } from "./settings-reset";
installOverlayScrollbars();
// The lyrics popout and Cinema windows load the same page with their own
// view.
const view = new URLSearchParams(location.search).get("view");
const dataReset = view ? undefined : await startDataReset();
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {view === SETUP_VIEW ? (
      <Setup />
    ) : view === POPOUT_VIEW ? (
      <LyricsPopout />
    ) : view === CINEMA_VIEW ? (
      <CinemaLyrics />
    ) : (
      <CreatorProfiles>
        <App dataReset={dataReset?.finished} />
      </CreatorProfiles>
    )}
  </React.StrictMode>,
);
