import "@fontsource/metropolis/latin-600.css";
import "@fontsource/metropolis/latin-700.css";
import "./site-sheet.css";

// The first thing a lyssna.org sheet shows: the page's skeleton until the
// site answers, or a message when it couldn't be reached.
const query = new URLSearchParams(location.search);
const page = new URL(query.get("page")!);
const song = page.pathname.startsWith("/song/");
const times = (count: number, markup: string) => markup.repeat(count);

const songSkeleton = `
  <main class="song" aria-busy="true">
    <header class="song-head">
      <div class="song-head-inner">
        <div class="song-cover"></div>
        <div class="song-identity">
          <p class="song-kicker">Lyrics</p>
          <h1 class="song-title"></h1>
          <p class="song-artists"></p>
          <p class="song-facts"></p>
        </div>
      </div>
    </header>
    <div class="song-skeleton">
      <div class="skeleton-lines">${times(12, "<span></span>")}</div>
      <div class="skeleton-side">${times(3, "<span></span>")}</div>
    </div>
  </main>`;

const profileSkeleton = `
  <main class="profile" aria-busy="true">
    <div class="profile-banner"></div>
    <div class="profile-layout profile-skeleton">
      <div class="profile-head">
        <span class="profile-avatar skeleton"></span>
        <div class="profile-identity">
          <span class="skeleton skeleton-name"></span>
          <span class="skeleton skeleton-meta"></span>
        </div>
      </div>
      <div class="profile-about">${times(3, '<span class="panel skeleton skeleton-panel"></span>')}</div>
      <div class="profile-main">
        <div class="skeleton-tabs">${times(3, '<span class="skeleton"></span>')}</div>
        <span class="skeleton skeleton-toolbar"></span>
        <span class="skeleton skeleton-heading"></span>
        <div class="tracks">
          <div class="skeleton-tracks-head"></div>
          ${times(6, '<div class="skeleton-row"><span class="skeleton"></span></div>')}
        </div>
      </div>
    </div>
  </main>`;

if (query.has("still")) document.documentElement.dataset.reduceMotion = "";
if (query.has("failed")) {
  document.body.innerHTML = `
    <main class="sheet-failed" role="alert">
      <h1>This ${song ? "song page" : "profile"} couldn’t load here</h1>
      <p>Check your connection, or open it in your browser.</p>
    </main>`;
} else {
  document.body.innerHTML = song ? songSkeleton : profileSkeleton;
  // Replaced, so going back never lands on the skeleton. The wait lets it
  // paint first.
  if (page.origin === "https://lyssna.org")
    requestAnimationFrame(() =>
      requestAnimationFrame(() => location.replace(page)),
    );
}
