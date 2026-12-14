import "@fontsource/metropolis/latin-500.css";
import "@fontsource/metropolis/latin-700.css";
import "@fontsource/metropolis/latin-800.css";
import { openCreator, prepare } from "./backend";
import "./creator-web.css";
import "./sign-in";

const ACCEPT = ".mp3,.ogg,.oga,.opus,.flac,.wav,.m4a,.aac,.webm,audio/*";

// The site's mark: the app's MicVocal on a green disc.
const LOGO = `<svg viewBox="0 0 1 1" aria-hidden="true"><circle cx="0.5" cy="0.5" r="0.5" fill="#1ed760"/><g transform="translate(0.5 0.5) scale(${0.56 / 23}) translate(-13.41 -11.52)" fill="none" stroke="#000" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="m11 7.601-5.994 8.19a1 1 0 0 0 .1 1.298l.817.818a1 1 0 0 0 1.314.087L15.09 12"/><path d="M16.5 21.174C15.5 20.5 14.372 20 13 20c-2.058 0-3.928 2.356-6 2-2.072-.356-2.775-3.369-1.5-4.5"/><circle cx="16" cy="7" r="5"/></g></svg>`;

const start = document.createElement("main");
start.className = "creator-start";
start.innerHTML = `
  <a class="creator-start-home" href="/" aria-label="Lyssna home">${LOGO}<span>Lyssna</span></a>
  <h1>TTML Creator</h1>
  <p>Time lyrics word by word against your own copy of a song, then save the .ttml file. The song stays on this computer; nothing is uploaded.</p>
  <label class="creator-start-drop">
    <input type="file" accept="${ACCEPT}" />
    <span class="creator-start-button"><span>Choose a song file</span></span>
    <span class="creator-start-hint">or drop it here · MP3, OGG, Opus, FLAC, WAV, M4A</span>
  </label>
  <p class="creator-start-small">Timing is done with the keyboard, so the creator needs a computer screen.</p>
  <p class="creator-start-status" role="status"></p>
`;
document.body.append(start);
const input = start.querySelector("input")!;
const status = start.querySelector<HTMLElement>(".creator-start-status")!;
const drop = start.querySelector<HTMLElement>(".creator-start-drop")!;

const waitFor = <T>(find: () => T | null | undefined, ms = 15_000) =>
  new Promise<T>((done, fail) => {
    const until = performance.now() + ms;
    const step = () => {
      const found = find();
      if (found) return done(found);
      if (performance.now() > until) return fail(new Error("timed out"));
      setTimeout(step, 50);
    };
    step();
  });

// Parts of the creator that need the Lyssna app, an account, or a server
// the browser can't reach.
const APP_ONLY = new Set([
  "Use for this song",
  "Reset to source",
  "Start from current lyrics",
  "Current lyrics",
  "Auto romanize",
]);
const TITLE = document.title;
function hideAppOnly() {
  if (document.title !== TITLE) document.title = TITLE;
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    ".ttml-creator button:not([data-web-hidden])",
  ))
    if (
      [...APP_ONLY].some((label) =>
        (button.textContent?.trim() ?? "").startsWith(label),
      )
    ) {
      button.dataset.webHidden = "";
      button.hidden = true;
    }
}

// A click before the app has settled is undone by its start-up route, and
// the button toggles, so give each click time to show before another.
async function showCreator(open: boolean) {
  let clicked = -Infinity;
  await waitFor(() => {
    if (!!document.querySelector(".ttml-creator") === open) return true;
    if (performance.now() < clicked + 400) return false;
    const toggle = document.querySelector<HTMLButtonElement>(
      ".player-extras button.ttml-button",
    );
    if (toggle) {
      clicked = performance.now();
      toggle.click();
    }
    return false;
  });
}

const audioField = (field: EventTarget | null) =>
  field instanceof HTMLInputElement &&
  field.type === "file" &&
  field.accept.includes(".mp3") &&
  !start.contains(field);

let feeding = false;
async function feed(file: File) {
  const audio = await waitFor(() =>
    [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')].find(
      audioField,
    ),
  );
  await waitFor(() =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Load audio"]:not(:disabled)',
    ),
  );
  const files = new DataTransfer();
  files.items.add(file);
  audio.files = files.files;
  feeding = true;
  try {
    audio.dispatchEvent(new Event("change", { bubbles: true }));
  } finally {
    feeding = false;
  }
}

// On the website the file is the song, so Load audio with another file
// opens the creator on that song instead of timing this one against it.
let switching = false;
document.addEventListener(
  "change",
  (event) => {
    if (feeding || !audioField(event.target)) return;
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    event.stopImmediatePropagation();
    (event.target as HTMLInputElement).value = "";
    if (switching) return;
    switching = true;
    void (async () => {
      try {
        await prepare(file);
        await showCreator(false);
        await showCreator(true);
        await feed(file);
      } catch (error) {
        window.alert(
          `${error instanceof Error ? error.message : error}. Try another file.`,
        );
      } finally {
        switching = false;
      }
    })();
  },
  true,
);

let busy = false;
async function begin(file: File) {
  if (busy) return;
  busy = true;
  status.textContent = `Reading ${file.name}…`;
  try {
    await prepare(file);
  } catch (error) {
    busy = false;
    status.textContent = `${error instanceof Error ? error.message : error}. Try another file.`;
    return;
  }
  await import("../main");
  await showCreator(true);
  await feed(file);
  hideAppOnly();
  const watch = new MutationObserver(hideAppOnly);
  watch.observe(document.body, { childList: true, subtree: true });
  watch.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  start.remove();
}

input.addEventListener("change", () => {
  const file = input.files?.[0];
  if (file) void begin(file);
});
for (const type of ["dragenter", "dragover"])
  drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.add("over");
  });
for (const type of ["dragleave", "drop"])
  drop.addEventListener(type, () => drop.classList.remove("over"));
drop.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = (event as DragEvent).dataTransfer?.files[0];
  if (file) void begin(file);
});
