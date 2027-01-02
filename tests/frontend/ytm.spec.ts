import { test, expect, type Page } from "@playwright/test";
import { emptyState } from "../../frontend/state";
import type { Snapshot, Track } from "../../frontend/types";

const spotifyTrack: Track = {
  id: "0VjIjW4GlUZAMYd2vXMi3b",
  uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b",
  name: "Blinding Lights",
  artists: [{ id: "1Xyo4u8uXC1ZmMpatF05PJ", name: "The Weeknd" }],
  album: {
    id: "4yP0hdKOZPNshxUOjY0cZj",
    name: "After Hours",
    images: [{ url: "https://artwork.example.test/after-hours.svg" }],
  },
  duration_ms: 200_040,
  is_local: false,
  provider: "spotify",
};

const ytmAlternate: Track = {
  id: "4NRXx6U8ABQ",
  uri: "ytm:track:4NRXx6U8ABQ",
  name: "Blinding Lights",
  artists: [{ id: "ytm:UC0WP5P-ufpRfjbNrmOWwLBQ", name: "The Weeknd" }],
  album: {
    id: "ytm:MPREb_afterhours",
    name: "After Hours",
    images: [{ url: "https://artwork.example.test/after-hours.svg" }],
  },
  duration_ms: 200_000,
  is_local: false,
  provider: "youtube_music",
};

async function startWithSnapshot(page: Page, snapshot: Snapshot) {
  await page.route("https://artwork.example.test/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#5e3a8c"/></svg>',
    }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("lyssna.ttml-tour-done", "1");
  });
  await page.addInitScript(
    ({ initialSnapshot, aggregatedTrack }) => {
      const host = window as any;
      const callbacks = new Map<number, Function>();
      const handlers = new Map<number, { event: string; handler: number }>();
      const commands: { command: string; args: any }[] = [];
      let serial = 0;
      const emit = (payload: any) =>
        handlers.forEach(
          (h) =>
            h.event === "lyssna" &&
            callbacks.get(h.handler)?.({ event: "lyssna", payload }),
        );
      host.__ytmTest = { commands, emit };
      host.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: (_: string, id: number) => handlers.delete(id),
      };
      host.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main" },
        },
        transformCallback: (callback: Function) => {
          callbacks.set(++serial, callback);
          return serial;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (command: string, args: any = {}) => {
          commands.push({ command, args });
          if (command === "plugin:event|listen") {
            handlers.set(++serial, {
              event: args.event,
              handler: args.handler,
            });
            return serial;
          }
          if (command === "plugin:event|unlisten") {
            handlers.delete(args.eventId);
            return;
          }
          if (command === "bootstrap") return structuredClone(initialSnapshot);
          if (command === "library_items")
            return { albums: [], artists: [], recency: {} };
          if (command === "liked_songs_count") return 0;
          if (command === "offline_songs") return [];
          if (command === "saved_lyrics") return [];
          if (command === "audio_outputs") return [];
          if (command === "browse" && args.key?.startsWith("search:")) {
            setTimeout(
              () =>
                emit({
                  type: "search_results",
                  account: initialSnapshot.profile?.id ?? "test-user",
                  key: args.key,
                  generation: args.generation,
                  message: "",
                  results: {
                    tracks: [aggregatedTrack],
                    artists: [],
                    albums: [],
                    playlists: [],
                    top_results: [aggregatedTrack.uri],
                  },
                }),
              10,
            );
            return;
          }
          // The app reloads its page at startup, which clears the page's info.
          const info = initialSnapshot.browse_info;
          if (command === "browse" && info && args.key === info.key)
            setTimeout(() =>
              emit({ type: "browse_info", generation: args.generation, info }),
            );
        },
      };
    },
    {
      initialSnapshot: snapshot,
      aggregatedTrack: { ...spotifyTrack, alternates: [ytmAlternate] },
    },
  );
  await page.goto("/");
}

test("Setup screen offers YouTube Music sign-in", async ({ page }) => {
  await startWithSnapshot(page, {
    ...emptyState,
    profile: undefined,
    login_pending: false,
  });
  const ytmButton = page.getByRole("button", {
    name: /Sign in with YouTube Music/i,
  });
  await expect(ytmButton).toBeVisible();
  await ytmButton.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__ytmTest.commands.find(
          (entry: any) => entry.command === "connect_provider",
        ),
      ),
    )
    .toMatchObject({
      command: "connect_provider",
      args: { provider: "youtube_music" },
    });
});

test("a YouTube Music sign-in that never finishes can be cancelled", async ({
  page,
}) => {
  await startWithSnapshot(page, {
    ...emptyState,
    profile: { id: "test-user", display_name: "Gio" },
    native_ready: true,
    connected_providers: [
      { id: "spotify", state: "connected" },
      { id: "youtube_music", state: "connecting" },
    ],
  });
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__ytmTest.commands.find(
          (entry: any) => entry.command === "disconnect_provider",
        ),
      ),
    )
    .toMatchObject({ args: { provider: "youtube_music" } });
});

test("Dual-provider prompt switches default music service and unified search exposes alternate dropdown", async ({
  page,
}) => {
  await startWithSnapshot(page, {
    ...emptyState,
    route: "search:blinding lights",
    profile: { id: "test-user", display_name: "Gio" },
    native_ready: true,
    connected_providers: [
      {
        id: "spotify",
        state: "connected",
        profile: { id: "test-user", display_name: "Gio" },
      },
      {
        id: "youtube_music",
        state: "connected",
        profile: { id: "ytm:gio", display_name: "Gio" },
      },
    ],
    preferred_provider: "spotify",
    prompt_default_provider: "youtube_music",
    tracks: [{ ...spotifyTrack, alternates: [ytmAlternate] }],
  });

  // 1. One-time default-service switch prompt banner appears and calls set_preferred_provider.
  const promptDialog = page.getByRole("dialog", {
    name: /Choose default music service/i,
  });
  await expect(promptDialog).toBeVisible();
  await promptDialog.getByRole("button", { name: /^Set default$/i }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__ytmTest.commands.find(
          (entry: any) => entry.command === "set_preferred_provider",
        ),
      ),
    )
    .toMatchObject({
      command: "set_preferred_provider",
      args: { provider: "youtube_music" },
    });

  // 2. Aggregated search result shows a single entry with AlternatePicker dropdown.
  const picker = page
    .getByRole("button", {
      name: /Choose service version for Blinding Lights/i,
    })
    .first();
  await expect(picker).toBeVisible();
  await picker.click();

  const ytmOption = page.getByRole("menuitem", { name: /YouTube Music/i });
  await expect(ytmOption).toBeVisible();
  await ytmOption.click();

  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__ytmTest.commands.find(
          (entry: any) =>
            entry.command === "player" &&
            entry.args?.request?.uri === "ytm:track:4NRXx6U8ABQ",
        ),
      ),
    )
    .toBeTruthy();
});

test("YTM-only sign-in unlocks cleanly with session, providers, library, playback, and playing_details events", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await startWithSnapshot(page, {
    ...emptyState,
    profile: undefined,
    login_pending: false,
  });

  await expect(
    page.getByRole("button", { name: /Sign in with YouTube Music/i }),
  ).toBeVisible();

  // Simulate the exact event stream watch_ytm emits upon detecting a signed-in YTM session.
  await page.evaluate((track) => {
    const emit = (window as any).__ytmTest.emit;
    const profile = {
      id: "ytm:gio",
      display_name: "Gio",
      images: [],
      provider: "youtube_music",
    };
    emit({ type: "session", profile, can_follow: false });
    emit({
      type: "providers",
      connected_providers: [
        { id: "spotify", state: "disconnected" },
        { id: "youtube_music", state: "connected", profile },
      ],
      preferred_provider: "youtube_music",
      prompt_default_provider: null,
    });
    emit({
      type: "library",
      playlists: [
        {
          id: "ytm:PLroadtrip99",
          name: "Road Trip",
          images: [],
          owner: { id: "ytm:gio", display_name: "Gio" },
          collaborative: false,
          provider: "youtube_music",
        },
      ],
    });
    emit({
      type: "playback",
      playback: {
        item: track,
        is_playing: false,
        progress_ms: 0,
        shuffle_state: false,
        repeat_state: "off",
        device: {
          id: "ytm",
          name: "YouTube Music",
          is_active: true,
          volume_percent: 100,
        },
      },
      observed_at: Date.now(),
      changed: true,
    });
    emit({
      type: "playing_details",
      uri: track.uri,
      details: { artists: track.artists, queue: [track], queued: 0 },
    });
  }, ytmAlternate);

  await expect(page.getByText("Road Trip").first()).toBeVisible();
  await expect(page.getByText("Blinding Lights").first()).toBeVisible();
  expect(errors).toEqual([]);
});

async function playOnYouTubeMusicOnly(page: Page) {
  const profile = { id: "ytm:gio", display_name: "Gio" };
  await page.route("https://www.youtube-nocookie.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<body></body>" }),
  );
  await startWithSnapshot(page, {
    ...emptyState,
    profile,
    native_ready: false,
    connected_providers: [
      { id: "spotify", state: "disconnected" },
      { id: "youtube_music", state: "connected", profile },
    ],
    preferred_provider: "youtube_music",
    playback: {
      ...emptyState.playback,
      item: { ...ytmAlternate, id: "ytm:4NRXx6U8ABQ" },
      is_playing: true,
      progress_ms: 0,
    },
    canvas_url: "https://www.youtube-nocookie.com/embed/4NRXx6U8ABQ",
  });
}

test("a YouTube Music song starts a radio and offers no Jam without Spotify", async ({
  page,
}) => {
  await playOnYouTubeMusicOnly(page);
  await page.locator(".now-track").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Song actions" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Start a Jam" })).toHaveCount(
    0,
  );
  await menu.getByRole("menuitem", { name: "Start radio" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__ytmTest.commands.find(
            (entry: any) =>
              entry.command === "player" &&
              entry.args.request.command === "play_context",
          )?.args.request,
      ),
    )
    .toEqual({
      command: "play_context",
      context: "ytm:playlist:RDAMVM4NRXx6U8ABQ",
      uri: "ytm:track:4NRXx6U8ABQ",
    });

  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Queue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Join a Jam" })).toHaveCount(0);
});

test("YouTube Music videos turn off in Now playing and on the lyrics page", async ({
  page,
}) => {
  await playOnYouTubeMusicOnly(page);
  const video = page.locator(".youtube-embed");
  await expect(video).toHaveCount(1);

  await page.getByRole("button", { name: "Open lyrics" }).click();
  await expect(page.locator(".lyrics-page.has-video")).toBeVisible();
  // The toolbar shows while the pointer is over it.
  await page.locator(".lyrics-toolbar").hover({ force: true });
  const toggle = page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByRole("button", { name: "Music videos" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(video).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__ytmTest.commands.some((entry: any) =>
          JSON.stringify(entry.args).includes('"ytm_music_videos":false'),
        ),
      ),
    )
    .toBe(true);

  await expect(page.locator(".lyrics-page")).toBeVisible();
  await expect(page.locator(".lyrics-page.has-video")).toHaveCount(0);
  await expect(page.locator(".now-playing .now-artwork")).toBeVisible();

  await toggle.click();
  await expect(page.locator(".lyrics-page.has-video")).toBeVisible();
});

/** The commands the window sent, as `name` with the arguments it had. */
const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      (window as any).__ytmTest.commands
        .filter((entry: any) => entry.command === name)
        .map((entry: any) => entry.args),
    name,
  );

test("YouTube Music's queue offers Play next, removal and Clear queue", async ({
  page,
}) => {
  await playOnYouTubeMusicOnly(page);
  const upcoming = ["queued one", "queued two", "radio one", "suggested"].map(
    (name, index) => ({
      ...ytmAlternate,
      id: `ytm:upcoming00${index}`,
      uri: `ytm:track:upcoming00${index}`,
      name,
    }),
  );
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await page.evaluate(
    ({ uri, queue }) =>
      (window as any).__ytmTest.emit({
        type: "playing_details",
        uri,
        details: { artists: [], queue, queued: 2, removable: 3 },
      }),
    { uri: ytmAlternate.uri, queue: upcoming },
  );
  const menu = page.getByRole("menu", { name: "Song actions" });
  const open = async (name: string) => {
    await page
      .locator(".queue-row", { hasText: name })
      .click({ button: "right" });
    await expect(menu).toBeVisible();
  };
  await expect(
    page.getByRole("heading", { name: "Next in queue" }),
  ).toBeVisible();
  await open("suggested");
  await expect(
    menu.getByRole("menuitem", { name: "Remove from queue" }),
  ).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Play next" }).click();
  await open("radio one");
  await menu.getByRole("menuitem", { name: "Remove from queue" }).click();
  await page.getByRole("button", { name: "Clear queue" }).click();
  await expect
    .poll(async () =>
      (await sent(page, "player")).map((args: any) => args.request),
    )
    .toEqual([
      { command: "play_next", uri: "ytm:track:upcoming003" },
      { command: "remove_from_queue", uri: "ytm:track:upcoming002" },
      { command: "clear_queue" },
    ]);
});

test("a YouTube Music album is saved from its page", async ({ page }) => {
  const profile = { id: "ytm:gio", display_name: "Gio" };
  const album = {
    ...ytmAlternate.album,
    uri: "ytm:album:MPREb_afterhours",
    artists: ytmAlternate.artists,
  };
  await startWithSnapshot(page, {
    ...emptyState,
    profile,
    route: "album:ytm:MPREb_afterhours",
    connected_providers: [
      { id: "spotify", state: "disconnected" },
      { id: "youtube_music", state: "connected", profile },
    ],
    preferred_provider: "youtube_music",
    tracks: [ytmAlternate],
    browse_info: {
      key: "album:ytm:MPREb_afterhours",
      title: "After Hours",
      subtitle: "",
      images: album.images,
      album,
      albums: [],
    } as any,
  });
  const actions = page.locator(".browse-actions");
  await actions.getByRole("button", { name: "Add to Your Library" }).click();
  expect(await sent(page, "save_item")).toEqual([
    { uri: album.uri, saved: true },
  ]);
  await page.evaluate(
    (uri) =>
      (window as any).__ytmTest.emit({ type: "saved", uri, saved: true }),
    album.uri,
  );
  await expect(
    actions.getByRole("button", { name: "Remove from Your Library" }),
  ).toBeVisible();
});

test("a YouTube Music artist starts a radio from the page's menu", async ({
  page,
}) => {
  const profile = { id: "ytm:gio", display_name: "Gio" };
  const artist = {
    id: "ytm:UC0WP5P-ufpRfjbNrmOWwLBQ",
    uri: "ytm:artist:UC0WP5P-ufpRfjbNrmOWwLBQ",
    name: "The Weeknd",
  };
  await startWithSnapshot(page, {
    ...emptyState,
    profile,
    route: `artist:${artist.id}`,
    connected_providers: [
      { id: "spotify", state: "disconnected" },
      { id: "youtube_music", state: "connected", profile },
    ],
    preferred_provider: "youtube_music",
    browse_info: {
      key: `artist:${artist.id}`,
      title: artist.name,
      subtitle: "",
      images: [],
      artist,
      albums: [],
    } as any,
  });
  await page
    .getByRole("button", { name: "More options for The Weeknd" })
    .click();
  await page.getByRole("menuitem", { name: "Start radio" }).click();
  await expect
    .poll(async () =>
      (await sent(page, "player")).map((args: any) => args.request),
    )
    .toEqual([{ command: "radio", context: artist.uri }]);
});

test("a YouTube Music song is disliked, which takes back its like", async ({
  page,
}) => {
  await playOnYouTubeMusicOnly(page);
  const uri = ytmAlternate.uri;
  const bar = page.locator(".player-song");
  await expect(
    bar.getByRole("button", { name: "Like", exact: true }),
  ).toBeVisible();
  await page.evaluate(
    (uri) =>
      (window as any).__ytmTest.emit({ type: "saved", uri, saved: true }),
    uri,
  );
  await expect(bar.locator(".is-saved")).toHaveCount(1);
  await expect(
    bar.getByRole("button", { name: "Remove like", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await bar.getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(
    bar.getByRole("button", { name: "Remove dislike" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(bar.locator(".is-saved")).toHaveCount(0);
  expect(await sent(page, "dislike_song")).toEqual([{ uri, disliked: true }]);

  // Liking it again takes back the dislike, in Now playing too.
  const card = page.locator(".now-track");
  await card.getByRole("button", { name: "Like", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "Dislike", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await expect(
    bar.getByRole("button", { name: "Remove like", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: "test-results/dislike.png" });
});
