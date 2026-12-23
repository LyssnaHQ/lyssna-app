import { test, expect, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { emptyState } from "../../frontend/state";
import type { BrowseInfo, Track } from "../../frontend/types";

const appVersion: string = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

const track: Track = {
  id: "0123456789abcdefghijkl",
  uri: "spotify:track:0123456789abcdefghijkl",
  name: "Timing test",
  artists: [{ id: "0123456789abcdefghijkl", name: "Test artist" }],
  album: {
    id: "0123456789abcdefghijkl",
    name: "Test album",
    images: [{ url: "https://artwork.example.test/cover.svg" }],
  },
  duration_ms: 180_000,
  is_local: false,
};
test("Download behaves like Spotify's: progress, stop, green, remove", async ({
  page,
}) => {
  await startClient(page);
  const download = page.getByRole("button", { name: /^Download: / });
  await expect(download).toBeVisible();
  const order = await page
    .locator(".browse-actions > button")
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("title")),
    );
  expect(order.indexOf("Download")).toBe(
    order.findIndex((title) => /shuffle/i.test(title ?? "")) + 1,
  );
  await download.click();
  const sent = await page.evaluate(
    () =>
      (window as any).__clientTest.commands.find(
        (entry: any) => entry.command === "offline_download",
      )?.args,
  );
  expect(sent.uri).toMatch(/^spotify:user:.+:collection$/);
  expect(sent.tracks.length).toBeGreaterThan(0);
  await page.evaluate((uri) => {
    (window as any).__clientTest.downloaded = [uri];
  }, sent.tracks[0]);
  const emit = (done: number, downloading: boolean) =>
    page.evaluate(
      ({ uri, done, downloading }) =>
        (window as any).__clientTest.emit({
          type: "downloads",
          status: {
            collections: [{ uri, done, total: 2, downloading }],
            locked: false,
            songs: done,
            bytes: done,
          },
        }),
      { uri: sent.uri, done, downloading },
    );
  await emit(1, true);
  await expect(
    page.getByRole("button", { name: /^Stop download: / }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Downloading1 of 2");
  await expect(page.getByLabel("Downloaded").first()).toBeVisible();
  await emit(1, false);
  await expect(
    page.getByRole("button", { name: /^Stop download: / }),
  ).toBeVisible();
  await emit(2, false);
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.find(
            (entry: any) => entry.command === "offline_refresh",
          )?.args.uri,
      ),
    )
    .toBe(sent.uri);
  const remove = page.getByRole("button", { name: /^Remove from Downloads: / });
  await expect(remove).toHaveClass(/done/);
  const removals = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "offline_remove",
        ).length,
    );
  await remove.click();
  const confirm = page.getByRole("alertdialog", {
    name: "Remove from Downloads?",
  });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  expect(await removals()).toBe(0);
  await remove.click();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.find(
            (entry: any) => entry.command === "offline_remove",
          )?.args.uri,
      ),
    )
    .toBe(sent.uri);
});

test("Storage settings show the offline location and move downloads", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Playback");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await expect(dialog).toContainText("Offline storage location");
  await expect(dialog).toContainText("AppData\Local\Lyssna");
  await dialog.getByRole("button", { name: "Change location" }).click();
  await expect(dialog).toContainText("E:\Music\Lyssna Downloads");
});

test("playing on another device does not silently redirect local Play", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          device: {
            id: "remote-device",
            name: "Other device",
            is_active: true,
          },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  await page.waitForTimeout(100);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const commands = (window as any).__clientTest.commands;
        return commands
          .filter((entry: any) => entry.command === "player")
          .at(-1)?.args.target;
      }),
    )
    .toBe("native");
});

test("Spotify's keyboard shortcuts work and list themselves", async ({
  page,
}) => {
  await startClient(page);
  const players = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request),
    );
  await page.keyboard.press("Control+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await players()).map((request: any) => request.command))
    .toEqual(["next", "seek", "seek", "shuffle"]);
  await page.keyboard.press("Alt+Shift+s");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Liked Songs",
  );
  // Typing in search keeps the keys for the text.
  await page.getByPlaceholder("What do you want to play?").click();
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  expect((await players()).length).toBe(4);
  await page.keyboard.press("Control+/");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Skip to next");
  await expect(dialog).toContainText("Liked Songs");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("controls stay on this computer after a phone hands playback over", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ track, base }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "devices",
        devices: [{ id: "phone", name: "Phone", is_active: true }],
      });
      host.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          device: { id: "here", name: "Lyssna (test)", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  await page.waitForTimeout(100);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.target,
      ),
    )
    .toBe("native");
});

test("artist links show the artist immediately while metadata is pending", async ({
  page,
}) => {
  await startClient(page);
  await page.locator(".player-bar .artist-link").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Test artist",
  );
  await expect(page.locator(".skeleton-rows")).toHaveCount(0);
});

test("artist portraits replace missing banners and metadata stays below either header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.route("https://artwork.example.test/artist/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#805982"/></svg>',
    }),
  );
  await page.locator(".player-bar .artist-link").first().click();
  const avatar = "https://artwork.example.test/artist/avatar.svg";
  const banner = "https://artwork.example.test/artist/banner.svg";
  const emitInfo = (info: BrowseInfo) =>
    page.evaluate((info) => {
      const host = (window as any).__clientTest;
      const generation = host.commands
        .filter(
          (entry: any) =>
            entry.command === "browse" && entry.args.key === info.key,
        )
        .at(-1).args.generation;
      host.emit({ type: "browse_info", generation, info });
    }, info);
  const info: BrowseInfo = {
    key: `artist:${track.artists[0].id}`,
    title: "Test artist",
    subtitle: "Artist",
    images: [{ url: avatar }],
    artist: {
      ...track.artists[0],
      images: [{ url: avatar }],
      verified: true,
      monthly_listeners: 1_400_000,
    },
    albums: [],
  };
  await emitInfo(info);
  const hero = page.locator(".artist-hero");
  await expect(hero).toHaveClass(/artist-fallback/);
  await expect(hero.locator(".hero-cover img")).toHaveAttribute("src", avatar);
  await expect(hero.locator(".artist-verified")).toHaveText(
    "Verified by Spotify",
  );
  await expect(hero.locator(".artist-monthly")).toHaveText(
    "1.4M monthly listeners",
  );
  const titleBox = (await hero.locator("h1").boundingBox())!;
  const verifiedBox = (await hero.locator(".artist-verified").boundingBox())!;
  expect(verifiedBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  // The tick sits centred on its text, as in Spotify.
  const badge = (await hero.locator(".verified-badge").boundingBox())!;
  const label = (await hero.locator(".artist-verified span").boundingBox())!;
  expect(
    Math.abs(badge.y + badge.height / 2 - (label.y + label.height / 2)),
  ).toBeLessThan(1.5);
  // The badge itself is drawn, filled in Spotify's mint.
  expect(
    await hero
      .locator(".verified-badge > path")
      .evaluate((node) => getComputedStyle(node).fill),
  ).toBe("rgb(197, 240, 201)");
  // Artist pages reload when opened, so there is no Refresh.
  await expect(page.getByTitle("Refresh page")).toHaveCount(0);
  expect(
    await hero
      .locator(".hero-cover")
      .evaluate((node) => getComputedStyle(node).borderRadius),
  ).toBe("50%");
  await expect
    .poll(() =>
      hero.evaluate((node) =>
        getComputedStyle(node.parentElement!).getPropertyValue("--hero").trim(),
      ),
    )
    .not.toBe("rgb(83 83 83)");
  await hero.screenshot({ path: "target/diagnostics/artist-fallback.png" });

  const overview = {
    header_image: banner,
    verified: true,
    monthly_listeners: 72_800_000,
    biography: "",
    popular: [],
    source_url: "",
    fetched_at: 0,
  };
  await emitInfo({ ...info, overview });
  await expect(hero).not.toHaveClass(/artist-fallback/);
  await expect(hero.locator(".hero-cover")).toHaveCount(0);
  await expect(hero).toHaveCSS("background-image", /banner\.svg/);
  await expect(hero).toHaveCSS("background-size", "cover, cover");
  // Liquid Glass clears header backgrounds; the banner must still cover.
  await page.evaluate(() =>
    document.querySelector(".application")!.classList.add("liquid-glass"),
  );
  await expect(hero).toHaveCSS("background-size", "cover, cover");
  await page.evaluate(() =>
    document.querySelector(".application")!.classList.remove("liquid-glass"),
  );
  await expect(hero.locator(".artist-verified")).toHaveText(
    "Verified by Spotify",
  );
  await expect(hero.locator(".artist-monthly")).toHaveText(
    "72.8M monthly listeners",
  );
  const bannerTitleBox = (await hero.locator("h1").boundingBox())!;
  const bannerVerifiedBox = (await hero
    .locator(".artist-verified")
    .boundingBox())!;
  expect(bannerVerifiedBox.y).toBeGreaterThanOrEqual(
    bannerTitleBox.y + bannerTitleBox.height,
  );
  await hero.screenshot({ path: "target/diagnostics/artist-banner.png" });

  await emitInfo({
    ...info,
    overview: {
      ...overview,
      header_image: undefined,
      verified: false,
      monthly_listeners: 0,
    },
  });
  await expect(hero).toHaveClass(/artist-fallback/);
  await expect(hero.locator(".hero-cover")).toBeVisible();
  await expect(hero.locator(".artist-verified")).toHaveCount(0);
  await expect(hero.locator(".artist-monthly")).toHaveText(
    "0 monthly listeners",
  );
  await page.setViewportSize({ width: 1024, height: 900 });
  expect(
    await hero.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
});

test("Connect retains registered speakers and transfers back to this computer", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "devices",
      devices: [
        { id: "registered-speaker", name: "Test Echo", is_active: false },
      ],
    }),
  );
  await page.getByTitle("Devices", { exact: true }).click();
  await page.getByRole("button", { name: /Test Echo/ }).click();
  await page.getByTitle("Devices", { exact: true }).click();
  await page.getByRole("button", { name: /^This computer/ }).click();
  const transfers = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter(
        (entry: any) =>
          entry.command === "player" &&
          entry.args.request.command === "transfer",
      )
      .map((entry: any) => entry.args),
  );
  expect(transfers).toEqual([
    {
      request: { command: "transfer", uri: "registered-speaker" },
      target: "registered-speaker",
    },
    { request: { command: "transfer", uri: "native" }, target: "native" },
  ]);
});

test("device menu shows each device with an icon for its kind", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "devices",
      devices: [
        { id: "phone", name: "Pixel", is_active: false, kind: "Smartphone" },
        { id: "tv", name: "Lounge", is_active: false, kind: "tv" },
        { id: "echo", name: "Everywhere", is_active: false, kind: "alexa" },
        { id: "box", name: "Gameroom", is_active: false, is_offline: true },
        {
          id: "pc",
          name: "Study PC",
          is_active: false,
          kind: "computer",
          platform: "windows",
        },
      ],
    }),
  );
  await page.getByTitle("Devices", { exact: true }).click();
  const menu = page.locator(".device-menu");
  await expect(menu.locator(".device-row.current")).toContainText(
    "This computer",
  );
  await expect(
    menu.locator(".device-row.current rect[height='13']"),
  ).toHaveCount(0);
  await expect(menu.getByRole("button", { name: /Pixel/ })).toContainText(
    "Phone",
  );
  await expect(menu.getByRole("button", { name: /Lounge/ })).toContainText(
    "TV",
  );
  await expect(
    menu.getByRole("button", { name: /Everywhere/ }).locator(".device-ring"),
  ).toHaveCount(1);
  await expect(menu.getByRole("button", { name: /Gameroom/ })).toContainText(
    "Standby",
  );
  await expect(
    menu
      .getByRole("button", { name: /Study PC/ })
      .locator('path[d^="M0 0h11.4"]'),
  ).toHaveCount(1);
  await menu.getByRole("button", { name: /Pixel/ }).click();
  await page.getByTitle("Devices", { exact: true }).click();
  await expect(menu.locator(".device-row.current")).toContainText("Pixel");
});

test("a computer without a battery shows a monitor", async ({ page }) => {
  await page.addInitScript(() => {
    const clone = window.structuredClone;
    window.structuredClone = ((value: any, options?: any) => {
      const copy = clone(value, options);
      if (copy && typeof copy === "object" && "local_device_name" in copy)
        copy.local_desktop = true;
      return copy;
    }) as typeof structuredClone;
  });
  await startClient(page);
  await page.getByTitle("Devices", { exact: true }).click();
  await expect(
    page.locator(".device-menu .device-row.current rect[height='13']"),
  ).toHaveCount(1);
});

test("the lyrics visualiser is off by default and draws tinted bars when on", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = {
      ...test.answers,
      audio_spectrum: Array.from({ length: 48 }, (_, index) => 120 + index * 2),
    };
  });
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...base, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  await showLyrics(page);
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await expect(page.locator(".lyrics-visualiser")).toHaveCount(0);
  await openSettings(page, "Effects");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  // Opacity shows only while the visualiser is on.
  await expect(
    dialog.getByRole("slider", { name: "Visualiser opacity" }),
  ).toHaveCount(0);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          lyrics_visualiser: true,
          lyrics_visualiser_opacity: 55,
        },
      }),
    emptyState.settings,
  );
  await expect(
    dialog.getByRole("slider", { name: "Visualiser opacity" }),
  ).toBeVisible();
  // Spotify Soloist plays outside Lyssna, so there is nothing to draw.
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          soloist: true,
          lyrics_visualiser: true,
          lyrics_visualiser_opacity: 55,
        },
      }),
    emptyState.settings,
  );
  await expect(
    dialog.locator(".setting-row.unavailable", { hasText: "Visualiser" }),
  ).toHaveCount(1);
  await expect(
    dialog.getByRole("slider", { name: "Visualiser opacity" }),
  ).toHaveCount(0);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          lyrics_visualiser: true,
          lyrics_visualiser_opacity: 55,
        },
      }),
    emptyState.settings,
  );
  await showLyrics(page);
  const bars = page.locator(".lyrics-page > .lyrics-visualiser");
  await expect(bars).toHaveCount(1);
  expect(
    await bars.evaluate((canvas) => getComputedStyle(canvas).opacity),
  ).toBe("0.55");
  await expect
    .poll(() =>
      bars.evaluate((canvas) => {
        const element = canvas as HTMLCanvasElement;
        const data = element
          .getContext("2d")!
          .getImageData(0, 0, element.width, element.height).data;
        let painted = 0;
        for (let at = 3; at < data.length; at += 4) if (data[at]) painted++;
        return painted;
      }),
    )
    .toBeGreaterThan(1000);
  // Under the lyrics and artwork: behind every element in the page's flow,
  // over the ambience drawn before it.
  const layer = await bars.evaluate((canvas) => {
    const page = canvas.parentElement!;
    const ambience = page.querySelector(":scope > .ambience");
    return {
      z: getComputedStyle(canvas).zIndex,
      afterAmbience:
        !ambience ||
        !!(
          ambience.compareDocumentPosition(canvas) &
          Node.DOCUMENT_POSITION_FOLLOWING
        ),
    };
  });
  expect(layer).toEqual({ z: "-1", afterAmbience: true });
  // The loading placeholders stay translucent glass over the bars.
  const placeholder = page.locator(".lyrics-skeleton-lines span").first();
  await expect(placeholder).toBeVisible();
  expect(
    await placeholder.evaluate(
      (span) => getComputedStyle(span).backgroundColor,
    ),
  ).toMatch(/rgba|\//);
});

test("playing bars follow this computer's audio levels", async ({ page }) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = { ...test.answers, audio_levels: [255, 0, 96] };
  });
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          device: {
            id: "local-device",
            name: "Lyssna (test)",
            is_active: true,
          },
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  await page.getByTitle("Devices", { exact: true }).click();
  const bars = page.locator(".device-bars.live i");
  await expect(bars).toHaveCount(3);
  await expect
    .poll(() =>
      bars.evaluateAll((items) =>
        items.map((item) => (item as HTMLElement).getAttribute("data-level")),
      ),
    )
    .toEqual(["0.900", "0.000", "0.419"]);
});

test("standby speakers are labelled and a failed transfer keeps controls on the active device", async ({
  page,
}) => {
  await startClient(page);
  const devices = [
    { id: "phone", name: "Test Phone", is_active: true },
    {
      id: "standby-echo",
      name: "Test Echo",
      is_active: false,
      is_offline: true,
    },
  ];
  await page.evaluate(
    (devices) =>
      (window as any).__clientTest.emit({ type: "devices", devices }),
    devices,
  );
  await page.getByTitle("Devices", { exact: true }).click();
  const echo = page.getByRole("button", { name: /Test Echo/ });
  await expect(echo).toContainText("Standby");
  await expect(page.locator(".device-row.current")).toContainText("Test Phone");
  await echo.click();
  // The backend re-sends the device list after Spotify rejects the transfer.
  await page.evaluate(
    (devices) =>
      (window as any).__clientTest.emit({ type: "devices", devices }),
    devices,
  );
  await page
    .locator("footer")
    .getByRole("button", { name: "Play", exact: true })
    .click();
  const sent = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "player")
      .map((entry: any) => entry.args.target),
  );
  expect(sent).toEqual(["standby-echo", "phone"]);
});

test("audio output selection saves headphones and can return to system default", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Playback");
  const output = page.getByRole("combobox", {
    name: "Audio output",
    exact: true,
  });
  await expect(output.locator("option")).toHaveCount(3);
  await output.selectOption("Test headphones");
  await expect(output).toHaveValue("Test headphones");
  const savedOutput = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings.audio_output,
    );
  await expect.poll(savedOutput).toBe("Test headphones");
  await output.selectOption("");
  await expect.poll(savedOutput).toBe(null);
  const outputRequests = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "audio_outputs",
        ).length,
    );
  const previousRequests = await outputRequests();
  await page
    .getByRole("button", { name: "Refresh outputs", exact: true })
    .click();
  await expect.poll(outputRequests).toBe(previousRequests + 1);
  await page.getByRole("button", { name: "Test output", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (entry: any) => entry.command === "test_audio_output",
          ).length,
      ),
    )
    .toBe(1);
});

test("bundled lyrics stay ready after sign-out and another sign-in", async ({
  page,
}) => {
  await startClient(page, "liked", true);
  await openSettings(page, "Sources");
  await expect(
    page.getByRole("button", { name: "Save lyrics key", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "signed_out" }),
  );
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText(
    "Spotify Premium, or Spotify Free with Spotify Soloist",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".setup-backdrop")).toBeVisible();
  await page.evaluate(() => {
    (window as any).__clientTest.emit({
      type: "session",
      profile: { id: "another-listener", display_name: "Listener", images: [] },
      can_follow: true,
    });
  });
  await expect(page.locator(".application")).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toHaveCount(0);
  await openSettings(page, "Sources");
  await expect(
    page.getByRole("button", { name: "Save lyrics key", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Lyrics API key", { exact: true })).toHaveCount(
    0,
  );
});

test("first-run Spotify sign-in needs no developer Client ID", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "signed_out" }),
  );
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "Spotify Premium, or Spotify Free with Spotify Soloist",
  );
  await expect(dialog.locator("#client-id")).toHaveCount(0);
  // Signed out, the top bar keeps only the app menu and window controls.
  await expect(page.getByPlaceholder("What do you want to play?")).toBeHidden();
  await expect(page.getByTitle("Go back", { exact: true })).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Account menu", exact: true }),
  ).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Minimize window", exact: true }),
  ).toBeVisible();
  // The ambience is drawn by the dithered WebGL shader, not CSS gradients.
  await expect(page.locator(".setup-ambience canvas")).toHaveAttribute(
    "data-ready",
    "true",
  );
  const signIn = dialog.getByRole("button", {
    name: "Sign in with Spotify",
    exact: true,
  });
  await expect(signIn).toBeEnabled();
  // Hovering must not grow the button past the column or scroll it.
  const before = await signIn.boundingBox();
  await signIn.hover();
  await page.waitForTimeout(300);
  expect(await signIn.boundingBox()).toEqual(before);
  expect(
    await dialog.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight <= node.clientHeight,
    ),
  ).toBe(true);
  await signIn.click();
  const request = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "sign_in")
      .at(-1),
  );
  expect(request.args.clientId).toBe("");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /close|skip/i })).toHaveCount(
    0,
  );
});

test("developer connection remains optional and validates its Client ID", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "signed_out" }),
  );
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", {
      name: "Developer connection (optional)",
      exact: true,
    })
    .click();
  const signIn = dialog.getByRole("button", {
    name: "Sign in with Spotify",
    exact: true,
  });
  await dialog.locator("#client-id").fill("invalid");
  await expect(signIn).toBeDisabled();
  await dialog.locator("#client-id").fill("a".repeat(32));
  await signIn.click();
  const request = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "sign_in")
      .at(-1),
  );
  expect(request.args.clientId).toBe("a".repeat(32));
});

test("failed saved sign-in stays locked, supports retry and cancellable fresh sign-in", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ settings }) => {
      const emit = (window as any).__clientTest.emit;
      emit({ type: "signed_out" });
      emit({
        type: "settings",
        settings: { ...settings, client_id: "0".repeat(32) },
      });
      emit({
        type: "login_failed",
        issue: {
          message: "Cannot reach Spotify sign-in service",
          retry_saved: true,
        },
      });
    },
    { settings: emptyState.settings },
  );
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Cannot reach Spotify");
  await expect(dialog).toContainText(
    "Spotify Premium, or Spotify Free with Spotify Soloist",
  );
  await page.keyboard.press("Escape");
  await page.locator(".setup-backdrop").click({ position: { x: 2, y: 2 } });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /close|skip/i })).toHaveCount(
    0,
  );
  await dialog
    .getByRole("button", { name: "Retry saved sign-in", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Restoring session" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "login_failed",
      issue: {
        message: "Spotify rejected the saved sign-in. Sign in again.",
        retry_saved: false,
      },
    }),
  );
  await expect(
    dialog.getByRole("button", { name: "Retry saved sign-in", exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Sign in again", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Connecting…", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole("button", { name: "Cancel sign-in", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Sign in with Spotify", exact: true }),
  ).toBeEnabled();
  await expect(dialog).toBeVisible();
  const calls = await page.evaluate(() =>
    (window as any).__clientTest.commands.map((entry: any) => entry.command),
  );
  expect(calls).toContain("retry_sign_in");
  expect(calls).toContain("sign_in");
});

test("metadata menus stay off blank rows, backgrounds and player controls", async ({
  page,
}) => {
  await startClient(page);
  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  const row = await page.locator(".track-row").first().boundingBox();
  if (!row) throw Error("Track row missing");
  await page.mouse.click(row.x + 12, row.y + row.height / 2, {
    button: "right",
  });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page
    .locator(".page-hero")
    .click({ button: "right", position: { x: 5, y: 5 } });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page
    .locator('.player-song button[title="Save to Liked Songs"]')
    .click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.locator(".album-link").first().click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Go to album", exact: true }),
  ).toBeVisible();
});

async function showLyrics(page: Page) {
  const settings = page.getByRole("dialog", { name: "Lyssna settings" });
  if (await settings.count())
    await settings.getByRole("button", { name: "Close settings" }).click();
  if (!(await page.locator(".lyrics-page").count()))
    await page.getByTitle("Lyrics", { exact: true }).click();
}
/** Opens the Lyssna settings window, unless it is open, on a tab. */
async function openSettings(page: Page, tab = "General") {
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  if (!(await dialog.count())) {
    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  }
  await page.getByRole("tab", { name: tab, exact: true }).click();
}
async function startClient(
  page: Page,
  initialRoute = "liked",
  bundledLyrics = false,
) {
  await page.route("https://artwork.example.test/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#9670a7"/></svg>',
    }),
  );
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("tour-test"))
      localStorage.setItem("lyssna.ttml-tour-done", "1");
    if (!sessionStorage.getItem("auto-split-test"))
      localStorage.setItem("lyssna.ttml-auto-split-new-drafts", "0");
    if (!sessionStorage.getItem("auto-fetch-test"))
      localStorage.setItem("lyssna.ttml-automate-new-drafts", "1");
  });
  await page.addInitScript(
    ({ snapshot, track }) => {
      const host = window as any;
      const callbacks = new Map<number, Function>();
      const handlers = new Map<number, { event: string; handler: number }>();
      const commands: { command: string; args: any }[] = [];
      let serial = 0;
      const emitNamed = (event: string, payload: any) =>
        handlers.forEach(
          (handler) =>
            handler.event === event &&
            callbacks.get(handler.handler)?.({ event, payload }),
        );
      const emit = (payload: any) => emitNamed("lyssna", payload);
      // Lyssna's Genius alignment, faked just enough for the creator's
      // wiring: headers by exact line text, and lines Genius has that the
      // draft lacks or has only the start of.
      const geniusSong = {
        id: 1,
        url: "https://genius.com/test-lyrics",
        title: "Test",
        artist: "Test",
      };
      const geniusText = (): string =>
        host.__geniusText ?? "From Genius one\nFrom Genius two";
      const fakeGeniusAlign = (request: any) => {
        const text: string = request.genius_text ?? geniusText();
        const rows = text
          .split("\n")
          .map((row) => row.trim())
          .filter(Boolean);
        const header = (row: string) => {
          const match = /^\[([^\]:]*?)(?:\s+\d+)?(?::\s*(.+))?\]$/.exec(row);
          return match && { part: match[1].trim(), singer: match[2]?.trim() };
        };
        const said = (line: any) =>
          line.units
            .map(
              (unit: any, at: number) =>
                (at && !unit.joined ? " " : "") + unit.text,
            )
            .join("")
            .toLowerCase();
        const lines: any[] = request.lines ?? [];
        const changes: any = {
          kind: request.mode === "lyrics" ? "lyrics" : "sections",
          sections: [],
          backgrounds: [],
          singers: [],
          mixed: [],
          leads: [],
          echoes: [],
          missing: [],
          commas: [],
          differs: [],
          earlier: [],
        };
        const answer = (over: any) => ({
          song: request.genius_text === undefined ? geniusSong : null,
          genius_text: text,
          unknown_sections: [],
          mode: request.mode,
          changed: false,
          lines,
          sources: lines.map((_: any, at: number) => at),
          draft_text: "",
          changes,
          ...over,
        });
        if (request.mode === "draft") {
          const drafted = rows.flatMap((row) => {
            const named = header(row);
            if (!named) return [row];
            if (!named.part) return [];
            return [
              `[${named.part}${named.singer ? ` - ${named.singer}` : ""}]`,
            ];
          });
          return answer({
            changed: true,
            lines: drafted.map((row) => ({
              units: [{ text: row, joined: false }],
              background: false,
              opposite: false,
            })),
            sources: drafted.map(() => -1),
            draft_text: drafted.join("\n"),
          });
        }
        if (request.mode === "sections") {
          if (request.before) {
            changes.sections = lines.flatMap((line: any, at: number) =>
              line.part && line.part !== request.before[at]?.part
                ? [{ line: at, part: line.part }]
                : [],
            );
            return answer({});
          }
          const placed = lines.map((line: any) => {
            const { part: _part, singer: _singer, ...rest } = line;
            return rest;
          });
          let pending: any;
          let from = 0;
          for (const row of rows) {
            const named = header(row);
            if (named) {
              pending = named.part ? named : pending;
              continue;
            }
            const at = placed.findIndex(
              (line: any, index: number) =>
                index >= from && said(line) === row.toLowerCase(),
            );
            if (at < 0) continue;
            from = at + 1;
            if (pending) {
              placed[at] = {
                ...placed[at],
                part: pending.part,
                ...(pending.singer && { singer: pending.singer }),
              };
              changes.sections.push({
                line: at,
                part: pending.part,
                singer: pending.singer,
              });
              pending = undefined;
            }
          }
          return answer({
            changed: changes.sections.length > 0,
            lines: placed,
          });
        }
        let after = -1;
        for (const row of rows) {
          if (header(row)) continue;
          const plain = row.toLowerCase();
          const same = lines.findIndex((line: any) => said(line) === plain);
          if (same >= 0) {
            after = same;
            continue;
          }
          const start = lines.findIndex((line: any) =>
            plain.startsWith(said(line)),
          );
          if (start >= 0) {
            after = start;
            changes.differs.push({
              line: start,
              text: said(lines[start]),
              genius: row,
              fixable: false,
            });
            continue;
          }
          const background = row.startsWith("(");
          changes.missing.push({
            after,
            text: row,
            background,
            line: {
              units: row
                .replace(/[()]/g, "")
                .split(" ")
                .map((word) => ({ text: word, joined: false })),
              background,
              opposite: false,
            },
          });
        }
        return answer({});
      };
      host.__clientTest = {
        commands,
        emit,
        emitVoice: (payload: any) => emitNamed("lyssna-dj-voice", payload),
        emitNamed,
        pendingVoice: null,
        resolveVoice: null,
        answers: host.__presetAnswers,
      };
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
          const answers = host.__clientTest?.answers;
          if (answers && command in answers) return answers[command];
          if (command === "playback_speed") return args.percent;
          if (command === "romanize_lyrics") {
            // What the app's Rust romanizer gives for these lines; its own
            // tests in crates/lyric-romanize check the same readings.
            const long = args.options?.romaji_as_written === false;
            const readings: Record<string, string[]> = {
              안녕하세요: ["Annyeonghaseyo"],
              "안녕|하세요": ["Annyeong", "haseyo"],
              Привет: ["Privet"],
              مرحبا: ["mrHb"],
              你好: ["Nǐ hǎo"],
              東京へ行く: [long ? "Tōkyō e iku" : "Toukyou e iku"],
              "사랑해요 보고싶어요 안녕하세요": [
                "Saranghaeyo bogosipeoyo annyeonghaseyo",
              ],
            };
            return args.lines.map((line: any) => {
              const supplied = line.romanization.trim();
              const timed = (read: string[]) =>
                line.words.map((word: any, from: number) => ({
                  text: read[from],
                  start_ms: word.start_ms,
                  end_ms: word.end_ms,
                  from,
                  estimated: false,
                }));
              if (supplied)
                return {
                  text: supplied,
                  words: line.words.length === 1 ? timed([supplied]) : [],
                };
              const pieces = line.words.length
                ? line.words.map((word: any) => word.text)
                : [line.text];
              const read = readings[pieces.join("|")];
              return read ? { text: read.join(""), words: timed(read) } : null;
            });
          }
          if (command === "offline_location")
            return "C:\Users\listener\AppData\Local\Lyssna\data\offline";
          if (command === "offline_move") return "E:\Music\Lyssna Downloads";
          if (command === "offline_songs")
            return host.__clientTest.downloaded ?? [];
          if (command === "track_spectrogram")
            return Array.from(
              { length: args.columns * args.rows },
              (_, index) => ((index * 11) % 256) / 65535,
            );
          if (command === "track_onsets")
            return {
              onsets: Array.from({ length: 60 }, (_, index) => [
                250 + index * 500,
                1,
              ]).flat(),
              audioMs: 30_000,
            };
          if (command === "track_waveform")
            return Array.from(
              { length: args.buckets },
              (_, index) => (index * 37) % 256,
            );
          if (command === "audio_outputs")
            return ["Test speakers", "Test headphones"];
          if (command === "lyssna_format_check")
            return (
              (window as any).__formatCheck?.(args) ?? {
                passed: true,
                enforced: false,
                lines: [],
                issues: [],
                skipped: [],
                needs_version: false,
                content_version: {
                  used: "explicit",
                  detected: "explicit",
                  source: "spotify",
                  override: false,
                },
              }
            );
          if (command === "lyssna_submit")
            return {
              id: "s1",
              song_title: args.track.name,
              kind: "new",
              status: (window as any).__lyssnaSubmitStatus ?? "pending",
            };
          if (command === "lyssna_account")
            return (window as any).__lyssnaAccount ?? null;
          if (command === "lyssna_pulled_syncs")
            return (window as any).__pulledSyncs ?? null;
          if (command === "lyssna_review")
            return (window as any).__lyssnaReview?.(args);
          if (command === "resolve_track")
            return {
              id: args.uri.slice(14),
              uri: args.uri,
              name: "Come & Go (with Marshmello)",
              duration_ms: 205000,
              artists: [{ name: "Juice WRLD" }, { name: "Marshmello" }],
              album: { name: "Come & Go", images: [] },
            };
          if (command === "lyssna_voice_colors")
            return { colors: (window as any).__voiceColors ?? {} };
          if (command === "genius_lyrics")
            return {
              song: geniusSong,
              text: geniusText(),
              unknown_sections: [],
            };
          if (command === "genius_align")
            return (host.__geniusAlign ?? fakeGeniusAlign)(args.request);
          if (command === "search_suggestions") {
            if (args.query.startsWith("slow"))
              await new Promise((resolve) => setTimeout(resolve, 500));
            return {
              terms: [
                args.query.toLowerCase(),
                `${args.query.toLowerCase()} demo version`,
              ],
              results: {
                tracks: [
                  {
                    id: "0123456789abcdefghij01",
                    uri: "spotify:track:0123456789abcdefghij01",
                    name: "Suggested song",
                    explicit: true,
                    duration_ms: 180000,
                    artists: [
                      {
                        id: "0123456789abcdefghij02",
                        uri: "spotify:artist:0123456789abcdefghij02",
                        name: "Suggested artist",
                      },
                    ],
                    album: {
                      id: "0123456789abcdefghij03",
                      uri: "spotify:album:0123456789abcdefghij03",
                      name: "Suggested album",
                      images: [],
                    },
                  },
                ],
                artists: [
                  {
                    id: "0123456789abcdefghij02",
                    uri: "spotify:artist:0123456789abcdefghij02",
                    name: "Suggested artist",
                    images: [],
                  },
                ],
                albums: [],
                playlists: [],
                users: [],
                top_results: [
                  "spotify:artist:0123456789abcdefghij02",
                  "spotify:track:0123456789abcdefghij01",
                ],
              },
            };
          }
          if (command === "browse_categories")
            return [
              {
                id: "music0000",
                title: "Music",
                color: "#dc148c",
                images: [
                  { url: "https://artwork.example.test/music", width: 300 },
                ],
              },
              {
                id: "pop0000",
                title: "Pop",
                color: "#148a08",
                images: [
                  { url: "https://artwork.example.test/pop", width: 300 },
                ],
              },
              {
                id: "dance0000",
                title: "Dance/Electronic",
                color: "#477d95",
                images: [
                  { url: "https://artwork.example.test/dance", width: 300 },
                ],
              },
            ];
          if (command === "browse_page")
            return args.offset === 0
              ? {
                  title: args.id === "pop0000" ? "Pop" : "Music",
                  color: "#dc148c",
                  sections: [
                    {
                      uri: "spotify:section:editors",
                      title: "Playlists from our Editors",
                      subtitle: "",
                      items: [
                        {
                          uri: "spotify:playlist:0123456789abcdefghijkl",
                          route: "playlist:0123456789abcdefghijkl",
                          name: "Fresh picks",
                          subtitle: "New songs",
                          images: [],
                          kind: "playlist",
                          playable: true,
                          format: "",
                        },
                      ],
                    },
                  ],
                  categories: [
                    {
                      id: "pop0000",
                      title: "Pop",
                      color: "#148a08",
                      images: [],
                    },
                  ],
                  next: 10,
                }
              : {
                  title: "Music",
                  color: "#dc148c",
                  sections: [
                    {
                      uri: "spotify:section:charts",
                      title: "Featured Charts",
                      subtitle: "",
                      items: [
                        {
                          uri: "spotify:playlist:1123456789abcdefghijkl",
                          route: "playlist:1123456789abcdefghijkl",
                          name: "Top 50",
                          subtitle: "Charts",
                          images: [],
                          kind: "playlist",
                          playable: true,
                          format: "",
                        },
                      ],
                    },
                  ],
                  categories: [],
                  next: null,
                };
          if (command === "artist_liked_count")
            return host.__clientTest.artistLiked ?? 0;
          if (command === "track_credits")
            return {
              name: "Timing test",
              groups: [
                {
                  name: "Artist",
                  credits: [
                    {
                      name: "Test artist",
                      roles: ["Main Artist"],
                      uri: "spotify:artist:0123456789abcdefghijkl",
                    },
                  ],
                },
                {
                  name: "Composition & Lyrics",
                  credits: [
                    { name: "Writer One", roles: ["Lyricist"], uri: null },
                  ],
                },
                {
                  name: "Production & Engineering",
                  credits: [
                    { name: "Maker Two", roles: ["Producer"], uri: null },
                  ],
                },
              ],
              sources: ["Test Label"],
            };
          if (command === "jam") {
            const test = host.__clientTest;
            if (args.action === "start") test.jam = test.jamToStart;
            if (args.action === "join")
              test.jam = {
                ...test.jamToStart,
                is_owner: false,
                owner_id: "friend",
                members: [
                  {
                    id: "friend",
                    username: "friend",
                    display_name: "Friend",
                    image_url: null,
                  },
                ],
              };
            if (args.action === "end" || args.action === "leave")
              test.jam = null;
            if (args.action === "control" && test.jam)
              test.jam = { ...test.jam, queue_only: !args.allowed };
            return test.jam ?? null;
          }
          if (command === "artist_discography")
            return (window as any).__discography?.pending
              ? new Promise(() => {})
              : ((window as any).__discography?.list ?? []);
          if (command === "release_tracks")
            return (window as any).__discography?.tracks?.[args.id] ?? [[], {}];
          if (command === "liked_songs_count")
            return host.__clientTest.likedTotal ?? 0;
          if (command === "read_clipboard") {
            if (!host.__clientTest.clipboard)
              throw new Error("Clipboard has no preset code.");
            return host.__clientTest.clipboard;
          }
          if (command === "list_duration") {
            if (!host.__clientTest.listDuration)
              throw new Error("Length unavailable");
            return host.__clientTest.listDuration;
          }
          if (command === "saved_lyrics" && host.__clientTest.savedLyricsError)
            throw host.__clientTest.savedLyricsError;
          if (command === "saved_lyrics")
            return host.__clientTest.savedLyrics ?? [];
          if (command === "saved_lyrics_file")
            return ["Saved song - Artist.ttml", "<tt/>"];
          if (command === "audio_cache_size")
            return host.__clientTest.cacheBytes ?? 0;
          if (command === "clear_audio_cache") {
            const freed = host.__clientTest.cacheBytes ?? 0;
            host.__clientTest.cacheBytes = 0;
            return freed;
          }
          if (command === "test_audio_output") return true;
          if (command === "nightly_status")
            return {
              commit: (window as any).__nightlyCommit ?? null,
              report: null,
            };
          if (command === "nightly_check")
            return host.__clientTest.nightlyCheck ?? "current";
          if (command === "nightly_build") return true;
          if (command === "nightly_clear_cache") return 3 * 1_048_576 * 1024;
          if (command === "take_link") {
            const link = host.__clientTest.link ?? null;
            host.__clientTest.link = null;
            return link;
          }
          if (command === "cancel_sign_in") {
            emit({ type: "login_finished" });
            return;
          }
          if (command === "dj_voice") {
            host.__clientTest.emitVoice({
              id: args.id,
              account: args.account,
              level: 0,
              speech: false,
              stage: "listening",
            });
            return new Promise<string>((resolve) => {
              host.__clientTest.resolveVoice = resolve;
            });
          }
          if (command === "dj_request" && host.__clientTest.holdDJRequest)
            return new Promise<void>((resolve) => {
              host.__clientTest.resolveDJRequest = resolve;
            });
          if (command === "follow_user") return args.follow;
          if (command === "playlist_privacy")
            return (host.__clientTest.privacy ??= {
              private: false,
              on_profile: true,
            });
          if (command === "set_playlist_private")
            return (host.__clientTest.privacy = {
              private: args.private,
              on_profile: args.private
                ? false
                : !!host.__clientTest.privacy?.on_profile,
            });
          if (command === "set_playlist_on_profile")
            return (host.__clientTest.privacy = {
              private: false,
              on_profile: args.shown,
            });
          if (command === "whats_new") return host.__clientTest.whatsNew ?? [];
          if (command === "library_items")
            return (
              host.__clientTest.libraryItems ?? { albums: [], artists: [] }
            );
          if (command === "search_page")
            return {
              more: false,
              results: {
                tracks:
                  args.kind === "tracks"
                    ? Array.from({ length: 5 }, (_, index) => {
                        const id = String(index + 21).padStart(22, "0");
                        return {
                          ...track,
                          id,
                          uri: `spotify:track:${id}`,
                          name: `Song ${index + 21}`,
                        };
                      })
                    : [],
                artists: [],
                albums: [],
                playlists: [],
                users: [],
                top_results: [],
              },
            };
          if (command === "user_profile") {
            const profile = host.__clientTest.userProfiles?.[args.user];
            return profile
              ? structuredClone(profile)
              : Promise.reject("Profile unavailable");
          }
          if (command === "resolve_album")
            return {
              ...track.album,
              id: "abcdefghijklmnopqrstuv",
              uri: "spotify:album:abcdefghijklmnopqrstuv",
            };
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
          if (command === "bootstrap") return structuredClone(snapshot);
          if (command === "home") {
            emit({ type: "home_loading", account: "test-user" });
            setTimeout(
              () =>
                emit({
                  type: "home",
                  page: {
                    account: "test-user",
                    greeting: "Hello",
                    sections: [
                      {
                        uri: "daily-mixes",
                        title: "Daily Mixes",
                        subtitle: "",
                        items: [
                          {
                            uri: "spotify:playlist:1123456789abcdefghijkl",
                            route: "playlist:1123456789abcdefghijkl",
                            name: "Daily Mix 1",
                            subtitle: "Your favorite artists",
                            images: track.album.images,
                            kind: "playlist",
                            playable: true,
                            format: "daily-mix",
                          },
                        ],
                      },
                      {
                        uri: "personal-releases",
                        title: "New releases for you",
                        subtitle: "New music from artists you love",
                        items: [
                          {
                            uri: "spotify:album:2123456789abcdefghijkl",
                            route: "album:2123456789abcdefghijkl",
                            name: "Your new album",
                            subtitle: "Your artist",
                            images: track.album.images,
                            kind: "album",
                            playable: true,
                            format: "",
                          },
                        ],
                      },
                      {
                        uri: "personal-stations",
                        title: "Recommended Stations",
                        subtitle: "",
                        items: [
                          {
                            uri: "spotify:playlist:3123456789abcdefghijkl",
                            route: "playlist:3123456789abcdefghijkl",
                            name: "Your station",
                            subtitle: "Based on your music",
                            images: track.album.images,
                            kind: "playlist",
                            playable: true,
                            format: "radio",
                          },
                        ],
                      },
                    ],
                  },
                }),
              20,
            );
            return;
          }
          if (command === "browse") {
            // Recents tests supply their own dated play history.
            if (args.key === "home" || args.key === "recent") return;
            if (args.key.startsWith("search:")) {
              setTimeout(
                () =>
                  emit({
                    type: "search_results",
                    account: "test-user",
                    key: args.key,
                    generation: args.generation,
                    message: "",
                    results: {
                      tracks: Array.from({ length: 20 }, (_, index) => {
                        const id = String(index + 1).padStart(22, "0");
                        return {
                          ...track,
                          id,
                          uri: `spotify:track:${id}`,
                          name: `Song ${index + 1}`,
                        };
                      }),
                      artists: [
                        {
                          ...track.artists[0],
                          uri: `spotify:artist:${track.artists[0].id}`,
                          images: track.album.images,
                        },
                      ],
                      albums: [
                        {
                          ...track.album,
                          uri: `spotify:album:${track.album.id}`,
                        },
                      ],
                      playlists: [],
                      users: [
                        {
                          id: "friend",
                          display_name: "Friend Person",
                          images: track.album.images,
                        },
                      ],
                      top_results: [
                        "spotify:track:0000000000000000000001",
                        `spotify:artist:${track.artists[0].id}`,
                      ],
                    },
                  }),
                20,
              );
              return;
            }
            const offset = args.offset ?? 0;
            setTimeout(
              () =>
                emit({
                  type: "tracks",
                  key: args.key,
                  generation: args.generation,
                  offset,
                  more: offset < 100,
                  tracks: Array.from({ length: 50 }, (_, index) => ({
                    ...track,
                    uri: `spotify:track:item${offset + index}`,
                    name: `Song ${offset + index + 1}`,
                  })),
                }),
              offset ? 300 : 20,
            );
          }
          if (command === "import_lyrics") {
            emit({
              type: "lyrics",
              uri: track.uri,
              lyrics: {
                source: "Imported TTML",
                synced: true,
                instrumental: false,
                songwriters: ["Test Writer"],
                lines: Array.from({ length: 80 }, (_, index) => ({
                  text: `Test lyric line ${index + 1}`,
                  start_ms: index * 2000,
                  end_ms: (index + 1) * 2000,
                  translation: "",
                  romanization: "",
                  words: [
                    {
                      text: `Test lyric line ${index + 1}`,
                      start_ms: index * 2000,
                      end_ms: (index + 1) * 2000,
                    },
                  ],
                  background: false,
                  opposite: false,
                })),
              },
            });
          }
        },
      };
    },
    {
      snapshot: {
        ...emptyState,
        provider_builtin: bundledLyrics,
        provider_configured: bundledLyrics,
        provider_kind: bundledLyrics ? "spicy" : undefined,
        route: initialRoute,
        profile: { id: "test-user" },
        local_device_name: "Lyssna (test)",
        native_ready: true,
        playback: {
          ...emptyState.playback,
          item: track,
          progress_ms: 40_000,
          device: {
            name: "Lyssna (test)",
            id: "local-device",
            is_active: true,
          },
        },
        details: { artists: track.artists, queue: [] },
      },
      track,
    },
  );
  await page.goto("/");
  await page
    .locator(".application")
    .waitFor({ state: "visible", timeout: 20_000 });
  await expect(page.locator(".setup-backdrop")).toHaveCount(0);
  if (initialRoute === "home")
    await expect(
      page.getByRole("heading", { name: "Daily Mixes", exact: true }),
    ).toBeVisible();
  else if (!initialRoute.startsWith("discography:"))
    await expect(page.locator(".track-row")).toHaveCount(50);
}

/** The player's DJ button only shows while a DJ session is playing. */
async function inDJSession(page: Page) {
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "dj_context", active: true }),
  );
}

async function askDJ(page: Page) {
  await inDJSession(page);
  await page.getByRole("button", { name: "Refresh DJ", exact: true }).focus();
  await page.keyboard.press("Shift+Enter");
  await expect(page.getByRole("dialog", { name: "Ask DJ" })).toBeVisible();
}

test("DJ sends arbitrary typed requests without opening the microphone", async ({
  page,
}) => {
  await startClient(page);
  await askDJ(page);
  await page
    .getByRole("textbox", { name: "DJ request", exact: true })
    .fill("Energetic 2000s rock, then calm ambient music");
  await page.getByRole("button", { name: "Send to DJ", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Ask DJ" })).toHaveCount(0);
  const commands = await page.evaluate(
    () => (window as any).__clientTest.commands,
  );
  expect(commands.filter((c: any) => c.command === "dj_voice")).toHaveLength(0);
  expect(
    commands.find((c: any) => c.command === "dj_request").args,
  ).toMatchObject({
    account: "test-user",
    input: "text",
    text: "Energetic 2000s rock, then calm ambient music",
  });
  expect(commands.filter((c: any) => c.command === "dj_cancel")).toHaveLength(
    0,
  );
});

test("DJ voice submits after speech ends without filling text and rejects cancelled results", async ({
  page,
}) => {
  await startClient(page);
  await askDJ(page);
  await page.getByRole("button", { name: "Use microphone" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(() =>
    (window as any).__clientTest.resolveVoice("Do not apply this old result"),
  );
  await expect(
    page.getByRole("textbox", { name: "DJ request", exact: true }),
  ).toHaveValue("");
  await page
    .getByRole("textbox", { name: "DJ request", exact: true })
    .fill("Keep my typed draft");
  await page.evaluate(
    () => ((window as any).__clientTest.holdDJRequest = true),
  );
  await page.getByRole("button", { name: "Use microphone" }).click();
  await page.evaluate(() =>
    (window as any).__clientTest.resolveVoice("Play acoustic folk"),
  );
  await expect(
    page.getByRole("textbox", { name: "DJ request", exact: true }),
  ).toHaveValue("Keep my typed draft");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.find(
            (c: any) => c.command === "dj_request",
          )?.args,
      ),
    )
    .toMatchObject({ text: "Play acoustic folk", input: "voice" });
  await expect(
    page.getByText("Heard: “Play acoustic folk”", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (c: any) => c.command === "dj_request",
        ).length,
    ),
  ).toBe(1);
  await page.evaluate(() => (window as any).__clientTest.resolveDJRequest());
  await expect(page.getByRole("dialog", { name: "Ask DJ" })).toHaveCount(0);
  await expect(
    page.getByText("DJ heard: “Play acoustic folk”", { exact: true }),
  ).toBeVisible();
});

test("DJ microphone bars follow real level events and ignore other captures", async ({
  page,
}) => {
  await startClient(page);
  await askDJ(page);
  await page.getByRole("button", { name: "Use microphone" }).click();
  const meter = page.getByRole("meter", { name: "Microphone input" });
  await expect(meter).toHaveAttribute("aria-valuenow", "0");
  await expect(meter.locator("i")).toHaveCount(11);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const id = host.commands.find((c: any) => c.command === "dj_voice").args.id;
    host.voiceId = id;
    host.emitVoice({ id, account: "test-user", level: 75, speech: false });
  });
  await expect(meter).toHaveAttribute("aria-valuenow", "75");
  await expect(page.getByText("Sound detected", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      meter
        .locator("i")
        .first()
        .evaluate((e) => e.getBoundingClientRect().height),
    )
    .toBeGreaterThan(3);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emitVoice({
      id: "old-capture",
      account: "test-user",
      level: 99,
      speech: true,
    });
    host.emitVoice({
      id: host.voiceId,
      account: "other-user",
      level: 99,
      speech: true,
    });
  });
  await expect(meter).toHaveAttribute("aria-valuenow", "75");
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emitVoice({
      id: host.voiceId,
      account: "test-user",
      level: 0,
      speech: true,
    });
  });
  await expect(meter).toHaveAttribute("aria-valuenow", "0");
  await expect(page.getByText("Hearing speech", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(meter).toHaveCount(0);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emitVoice({
      id: host.voiceId,
      account: "test-user",
      level: 100,
      speech: true,
    });
    host.resolveVoice("Old request");
  });
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (c: any) => c.command === "dj_request",
      ),
    ),
  ).toBe(false);
  await expect(meter).toHaveCount(0);
});

test("Ask DJ prewarms requests without starting capture and releases its model on close", async ({
  page,
}) => {
  await startClient(page);
  await askDJ(page);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (c: any) =>
          c.command === "dj_prepare" && c.args.account === "test-user",
      ),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (c: any) => c.command === "dj_voice",
      ),
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "Use microphone" }).click();
  const dialog = await page.evaluate(
    () =>
      (window as any).__clientTest.commands.find(
        (c: any) => c.command === "dj_voice",
      ).args.dialog,
  );
  await page.getByRole("button", { name: "Close DJ request" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((c: any) => c.command === "dj_release_voice")
          .map((c: any) => c.args.dialog),
      ),
    )
    .toContain(dialog);
  await page.evaluate(() =>
    (window as any).__clientTest.resolveVoice("Do not submit after close"),
  );
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (c: any) => c.command === "dj_request",
      ),
    ),
  ).toBe(false);
});

test("DJ waits for local speech setup before inviting the user to speak", async ({
  page,
}) => {
  await startClient(page);
  await askDJ(page);
  await page.getByRole("button", { name: "Use microphone" }).click();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const id = host.commands.find((c: any) => c.command === "dj_voice").args.id;
    host.voiceId = id;
    host.emitVoice({
      id,
      account: "test-user",
      level: 0,
      speech: false,
      stage: "preparing",
      percent: 37,
    });
  });
  await expect(page.getByRole("status")).toHaveText(
    "Preparing local speech recognition… 37%",
  );
  await expect(
    page.getByRole("meter", { name: "Microphone input" }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emitVoice({
      id: host.voiceId,
      account: "test-user",
      level: 30,
      speech: true,
      stage: "listening",
    });
  });
  await expect(
    page.getByRole("meter", { name: "Microphone input" }),
  ).toBeVisible();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emitVoice({
      id: host.voiceId,
      account: "test-user",
      level: 0,
      speech: false,
      stage: "transcribing",
    });
  });
  await expect(page.getByRole("status")).toHaveText(
    "Recognizing your request…",
  );
  await expect(
    page.getByRole("meter", { name: "Microphone input" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(() =>
    (window as any).__clientTest.resolveVoice("Old voice request"),
  );
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (c: any) => c.command === "dj_request",
      ),
    ),
  ).toBe(false);
});

test("DJ dialog traps focus and closes on sign-out", async ({ page }) => {
  await startClient(page);
  await askDJ(page);
  await page.getByRole("button", { name: "Close DJ request" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(
    page.getByRole("button", { name: "Use microphone" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Close DJ request" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Use microphone" }).click();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "signed_out" }),
  );
  await expect(page.getByRole("dialog", { name: "Ask DJ" })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (c: any) => c.command === "dj_cancel",
      ),
    ),
  ).toBe(true);
});

// Plays a short recorded purple video as the current track's Canvas.
async function emitCanvas(page: Page) {
  await page.evaluate(async (uri) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#7547c2";
    context.fillRect(0, 0, 64, 64);
    const recorder = new MediaRecorder(canvas.captureStream(2));
    const parts: BlobPart[] = [];
    const url = await new Promise<string>((resolve) => {
      recorder.ondataavailable = (event) => parts.push(event.data);
      recorder.onstop = () =>
        resolve(
          URL.createObjectURL(new Blob(parts, { type: recorder.mimeType })),
        );
      recorder.start();
      setTimeout(() => recorder.stop(), 300);
    });
    (window as any).__clientTest.emit({ type: "canvas", uri, url });
    (window as any).__clientTest.emit({
      type: "provider_configured",
      kind: "spicy",
    });
  }, track.uri);
}

test("over a Canvas the shorter of the title and artists line sits on top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await showLyrics(page);
  const details = page.locator(".lyrics-page .lyrics-details");
  await expect(details).not.toHaveAttribute("data-shortest-first");
  await emitCanvas(page);
  await expect(page.locator(".lyrics-page")).toHaveClass(/canvas-lyrics/);
  // "Timing test" is wider than "Test artist", so the artists go on top.
  await expect(details).toHaveAttribute("data-shortest-first", "");
  const title = (await details.locator(".lyrics-title").boundingBox())!;
  const artists = (await details.locator(".lyrics-artists").boundingBox())!;
  expect(artists.y + artists.height).toBeLessThanOrEqual(title.y + 1);
});

test("offline mode shows a banner and greys out songs that are not downloaded", async ({
  page,
}) => {
  await startClient(page);
  const rows = page.locator(".track-row");
  await expect(rows.first()).toBeVisible();
  const uris = await rows.evaluateAll((items) =>
    items.map((item) => item.getAttribute("data-uri")),
  );
  await page.evaluate((uri) => {
    const test = (window as any).__clientTest;
    test.downloaded = [uri];
    test.emit({
      type: "downloads",
      status: { collections: [], locked: false, songs: 1, bytes: 1 },
    });
    test.emit({
      type: "native",
      ready: true,
      status: "Offline · playing downloads",
    });
  }, uris[0]);
  await expect(
    page.getByRole("status").filter({ hasText: "You're offline" }),
  ).toBeVisible();
  await expect(rows.first()).not.toHaveClass(/unavailable/);
  if (uris.length > 1) await expect(rows.nth(1)).toHaveClass(/unavailable/);
});

test("Downloaded chip lists only downloaded playlists, as in Spotify", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.emit({
      type: "library",
      playlists: Array.from({ length: 3 }, (_, index) => ({
        id: String(index).padStart(22, "0"),
        name: `Playlist ${index}`,
        images: [],
        owner: { id: "test-user" },
        collaborative: false,
      })),
    });
  });
  const chip = page.getByRole("button", { name: "Downloaded", exact: true });
  await expect(chip).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "downloads",
      status: {
        collections: [
          {
            uri: `spotify:playlist:${"1".padStart(22, "0")}`,
            done: 3,
            total: 3,
            downloading: false,
          },
        ],
        locked: false,
        songs: 3,
        bytes: 3,
      },
    }),
  );
  await chip.click();
  await expect(page.locator(".library-row strong")).toHaveText(["Playlist 1"]);
  await expect(page.locator(".library-liked")).toBeHidden();
});

test("sidebar preserves pins and changes recents only after manual playback", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    (window as any).__clientTest.emit({
      type: "library",
      playlists: Array.from({ length: 5 }, (_, index) => ({
        id: String(index).padStart(22, "0"),
        name: `Playlist ${index}`,
        images: [],
        owner: { id: "test-user" },
        collaborative: false,
      })),
    });
  });
  const names = () => page.locator(".library-row strong").allTextContents();
  await expect(page.locator(".library-row strong").first()).toHaveText("DJ");
  await page
    .locator(".library-row")
    .filter({ has: page.getByText("Playlist 2", { exact: true }) })
    .locator(".library-item")
    .click();
  expect((await names())[0]).toBe("DJ");
  await page
    .getByRole("main")
    .getByTitle("Play Playlist 2", { exact: true })
    .click();
  await expect(page.locator(".library-row strong").first()).toHaveText(
    "Playlist 2",
  );
  for (const name of ["Playlist 0", "Playlist 1", "Playlist 3"]) {
    await page
      .locator(".library-row")
      .filter({ has: page.getByText(name, { exact: true }) })
      .click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Pin playlist", exact: true })
      .click();
  }
  expect((await names()).slice(0, 3)).toEqual([
    "Playlist 0",
    "Playlist 1",
    "Playlist 3",
  ]);
  await page
    .locator(".library-row")
    .filter({ has: page.getByText("Playlist 4", { exact: true }) })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Pin playlist", exact: true })
    .click();
  await expect(
    page.getByText("Four pins maximum, including Liked Songs.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.locator(".library-list > .library-liked > .library-item"),
  ).toContainText("Liked Songs");
  await expect(
    page.locator(".library-list > .library-liked .pinned-mark"),
  ).toHaveCount(0);
});
test("Back from a page opened in the lyrics view returns to the lyrics", async ({
  page,
}) => {
  await startClient(page);
  const lyrics = page.locator(".lyrics-page");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Liked Songs");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(lyrics).toBeVisible();
  await page.locator(".player-song .artist-link").first().click();
  await expect(lyrics).toHaveCount(0);
  const artist = await heading.textContent();
  expect(artist).not.toBe("Liked Songs");
  await page.getByTitle("Go back", { exact: true }).click();
  await expect(lyrics).toBeVisible();
  await page.getByTitle("Go forward", { exact: true }).click();
  await expect(lyrics).toHaveCount(0);
  await expect(heading).toHaveText(artist!);
  await page.getByTitle("Go back", { exact: true }).click();
  await expect(lyrics).toBeVisible();
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(heading).toHaveText("Liked Songs");
});

test("artist and song right clicks offer relevant actions", async ({
  page,
}) => {
  await startClient(page);
  await page
    .locator(".player-song .artist-link")
    .first()
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Go to artist", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Follow artist", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Pin playlist", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Add to queue", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Save to Liked Songs", exact: true }),
  ).toBeVisible();
});
test("DJ speech replaces song metadata across player, Now playing and lyrics", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "narration", active: true }),
  );
  await expect(page.locator(".player-song")).toContainText("DJ");
  await expect(page.locator(".now-playing")).toContainText("DJ");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyrics-page")).toContainText("DJ");
  await expect(page.locator(".lyrics-page")).not.toContainText("Timing test");
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "narration", active: false }),
  );
  await expect(page.locator(".player-song")).toContainText("Timing test");
  await expect(page.locator(".lyrics-page")).toContainText("Timing test");
});

test("full screen keeps playback controls while the DJ talks", async ({
  page,
}) => {
  await startClient(page);
  await page
    .getByRole("button", { name: "Full screen lyrics" })
    .first()
    .click();
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "narration", active: true }),
  );
  const next = page.locator(".dj-view").getByTitle("Next song");
  await expect(async () => {
    await page.mouse.move(400, 300);
    await page.mouse.move(420, 320);
    await next.click({ timeout: 1000 });
  }).toPass();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request.command,
      ),
    )
    .toBe("next");
});

test("holding hint appears at DJ startup and stays quiet during later segments", async ({
  page,
}) => {
  await startClient(page);
  await expect(
    page.getByText("Hold the DJ button to ask for music.", { exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "narration", active: true }),
  );
  await expect(
    page.getByText("Hold the DJ button to ask for music.", { exact: true }),
  ).toBeVisible();
  const first = await page.evaluate(() =>
    localStorage.getItem("lyssna.dj-hint.test-user"),
  );
  expect(Number(first)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({ type: "notice", message: "Other notice", error: false });
    host.emit({ type: "narration", active: false });
  });
  await expect(page.getByText("Other notice", { exact: true })).toBeVisible();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "narration", active: true }),
  );
  await expect(page.getByText("Other notice", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.dj-hint.test-user")),
  ).toBe(first);
});
test("saved preferences from before the rename carry over to Lyssna", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("spotiflex.dj-hint.test-user", "1234");
    localStorage.setItem("spotiflex.settings-place", "old");
    localStorage.setItem("lyssna.settings-place", "new");
  });
  await startClient(page);
  expect(
    await page.evaluate(() => ({
      hint: localStorage.getItem("lyssna.dj-hint.test-user"),
      place: localStorage.getItem("lyssna.settings-place"),
      old: Object.keys(localStorage).filter((key) =>
        key.startsWith("spotiflex."),
      ),
    })),
  ).toEqual({ hint: "1234", place: "new", old: [] });
});
test("player DJ button requests a fresh DJ selection on every click", async ({
  page,
}) => {
  await startClient(page);
  const button = page.getByRole("button", { name: "Refresh DJ", exact: true });
  await expect(button).toHaveCount(0);
  await inDJSession(page);
  await button.click();
  await button.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (entry: any) =>
              entry.command === "player" && entry.args.request.command === "dj",
          ).length,
      ),
    )
    .toBe(2);
});

test("holding DJ opens requests without refreshing", async ({ page }) => {
  await startClient(page);
  await page.clock.install();
  await inDJSession(page);
  const button = page.getByRole("button", { name: "Refresh DJ", exact: true });
  await button.hover();
  await page.mouse.down();
  await page.clock.runFor(600);
  await expect(page.getByRole("dialog", { name: "Ask DJ" })).toBeVisible({
    timeout: 1000,
  });
  await page.mouse.up();
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) =>
            entry.command === "player" && entry.args.request.command === "dj",
        ).length,
    ),
  ).toBe(0);
  await page.getByRole("button", { name: "Close DJ request" }).click();
  await button.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (entry: any) =>
              entry.command === "player" && entry.args.request.command === "dj",
          ).length,
      ),
    )
    .toBe(1);
});

test("cancelled DJ holds stay silent and preserve keyboard refresh", async ({
  page,
}) => {
  await startClient(page);
  await page.clock.install();
  await inDJSession(page);
  const button = page.getByRole("button", { name: "Refresh DJ", exact: true });
  await button.hover();
  await page.mouse.down();
  await page.clock.runFor(200);
  await page.mouse.move(0, 0);
  await page.clock.runFor(600);
  await page.mouse.up();
  await expect(
    page.getByText(
      "DJ text and voice requests aren't available yet. Click DJ for a new selection.",
      { exact: true },
    ),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) =>
            entry.command === "player" && entry.args.request.command === "dj",
        ).length,
    ),
  ).toBe(0);
  await button.focus();
  await button.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (entry: any) =>
              entry.command === "player" && entry.args.request.command === "dj",
          ).length,
      ),
    )
    .toBe(1);
});

test("Wrapped opens from Home in place of the lyrics view", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__presetAnswers = {
      wrapped_clip_start: 96000,
      wrapped: {
        stories: [
          {
            id: "minutes-listened-2",
            label: "Your Minutes Listened story",
            background: "#1F1F1F",
            accent: "#CDED74",
            number: 85910,
            audio: {
              uri: "spotify:track:5PXHWb7plr43VDkPdX4djf",
              title: "Paparazzi (Dubstep)",
              artists: "Alximo",
              preview: "https://p.scdn.co/mp3-preview/abc123",
            },
            lines: [{ text: "minutes listened", size: 3, boxed: "#232323" }],
            tiers: [
              { text: "Nice", size: 0, colour: "#AFF4F6" },
              { text: "Wow wow wow wow", size: 0, colour: "#FEC76A" },
            ],
            facts: [],
            songs: [],
            pictures: [],
          },
          {
            id: "listening-age-2",
            label: "Your listening age",
            lines: [{ text: "Your listening age last year was", size: 5 }],
            facts: [],
            songs: [],
            pictures: [],
            quiz: {
              choices: [
                { text: "Younger" },
                { text: "The same" },
                { text: "Older" },
              ],
              answer: 0,
              right: [{ text: "You got it", size: 4 }],
              wrong: [{ text: "Not quite", size: 4 }],
              reveal: [{ text: "You took decades off", size: 5 }],
              before: 51,
              after: 35,
            },
          },
          {
            id: "top-songs-1",
            label: "Your top songs",
            lines: [{ text: "Your top songs", size: 5 }],
            facts: [],
            songs: [
              {
                uri: "spotify:track:0j2T0R9dR9qdJYsB7ciXhf",
                title: "Stronger",
                artists: "Kanye West",
              },
              {
                uri: "spotify:track:4CQoS82spiysJzfyQ8kNOO",
                title: "Gucci Belt",
                artists: "Soup, Faceless",
              },
            ],
            pictures: [],
          },
        ],
      },
    };
  });
  await startClient(page, "home");
  await expect(
    page.getByRole("button", { name: "Open your Wrapped" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Wrapped", exact: true }).click();
  const view = page.getByRole("region", { name: "Your Wrapped" });
  await expect(view.locator(".wrapped-hero strong")).toHaveText("85,910");
  await expect(view).toContainText("minutes listened");
  const lastPlay = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "player")
          .at(-1)?.args.request,
    );
  await expect.poll(lastPlay).toMatchObject({
    command: "play",
    uri: "spotify:track:5PXHWb7plr43VDkPdX4djf",
    positionMs: 96000,
  });
  // The box shows what is actually playing, once playback reports it.
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "playback",
      changed: true,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 96000,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: {
          id: "5PXHWb7plr43VDkPdX4djf",
          uri: "spotify:track:5PXHWb7plr43VDkPdX4djf",
          name: "Paparazzi (Dubstep)",
          artists: [{ id: "a", name: "Test artist" }],
          album: { id: "5PXHWb7plr43VDkPdX4djf", name: "Album", images: [] },
          duration_ms: 240000,
        },
      },
    }),
  );
  await expect(view.locator(".wrapped-now")).toContainText(
    "Paparazzi (Dubstep)",
  );
  await expect(view.locator(".wrapped-tier")).toHaveText("Wow wow wow wow");
  await view.click({ position: { x: 40, y: 300 } });
  await expect(view.locator(".wrapped-hero strong")).toHaveText("51");
  await expect(view).not.toContainText("You took decades off");
  await view.getByRole("button", { name: "Older", exact: true }).click();
  await expect(view).toContainText("Not quite");
  await expect(view).not.toContainText("You got it");
  await expect(view).toContainText("You took decades off");
  await expect(view.locator(".wrapped-hero strong")).toHaveText("35");
  await expect(view.locator(".wrapped-choice.correct")).toHaveText("Younger");
  await view.click({ button: "right", position: { x: 40, y: 300 } });
  await expect(view).toContainText("minutes listened");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(view).toContainText("Your top songs");
  await view
    .getByRole("button", { name: "Play Gucci Belt by Soup, Faceless" })
    .click();
  await expect
    .poll(lastPlay)
    .toMatchObject({ command: "play_uris", offset: 1 });
  await page.getByRole("button", { name: "Close Wrapped" }).click();
  await expect(view).toHaveCount(0);
});

test("DJ hides while Spotify Soloist plays", async ({ page }) => {
  await startClient(page, "home");
  const tile = page.getByRole("button", { name: "Start DJ", exact: true });
  const libraryDJ = page.locator(
    ".library-list [data-playlist-id='37i9dQZF1EYkqdzj48dyYq']",
  );
  await expect(tile).toBeVisible();
  await expect(libraryDJ).toHaveCount(1);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, soloist: true },
      }),
    emptyState.settings,
  );
  await expect(tile).toHaveCount(0);
  await expect(libraryDJ).toHaveCount(0);
});

test("personalized Home shelves launch native mixes and DJ", async ({
  page,
}) => {
  await startClient(page, "home");
  await expect(
    page.getByRole("heading", { name: "New releases for you", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Recommended Stations", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Nothing here yet", { exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("button", { name: "Play Daily Mix 1", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((command: any) => command.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({
      command: "play_home",
      context: "spotify:playlist:1123456789abcdefghijkl",
    });
  await page.getByRole("button", { name: "Start DJ", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((command: any) => command.command === "player")
            .at(-1)?.args.request.command,
      ),
    )
    .toBe("dj");
  await page.screenshot({ path: "target/diagnostics/home-preview.png" });
});

test("cached Home shows at once and refreshes when native audio connects", async ({
  page,
}) => {
  await startClient(page, "home");
  const homeCalls = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (command: any) => command.command === "home",
        ).length,
    );
  const before = await homeCalls();
  await page.evaluate(() => {
    const { emit } = (window as any).__clientTest;
    emit({ type: "native", ready: false, status: "Connecting native audio…" });
    emit({
      type: "library",
      playlists: [
        {
          id: "4123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    });
    emit({
      type: "home",
      page: {
        account: "test-user",
        greeting: "",
        cached: true,
        sections: [
          {
            uri: "cached",
            title: "Cached shelf",
            subtitle: "",
            items: [
              {
                uri: "spotify:album:5123456789abcdefghijkl",
                route: "album:5123456789abcdefghijkl",
                name: "Cached album",
                subtitle: "Artist",
                images: [],
                kind: "album",
                playable: true,
                format: "",
              },
            ],
          },
        ],
      },
    });
  });
  await expect(
    page.getByRole("heading", { name: "Cached shelf", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".home-quick-links").getByText("Road trip", { exact: true }),
  ).toBeVisible();
  expect(await homeCalls()).toBe(before);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "native",
      ready: true,
      status: "Ready · this computer",
    }),
  );
  await expect.poll(homeCalls).toBe(before + 1);
  await expect(
    page.getByRole("heading", { name: "Daily Mixes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Cached shelf", exact: true }),
  ).toHaveCount(0);
});

test("Home refreshes fresh-looking cached shelves on return, not on song changes", async ({
  page,
}) => {
  await startClient(page, "home");
  await expect(
    page.getByRole("heading", { name: "New releases for you", exact: true }),
  ).toBeVisible();
  const homeCalls = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "home",
        ).length,
    );
  const before = await homeCalls();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const invoke = (window as any).__TAURI_INTERNALS__.invoke;
    const album = {
      uri: "spotify:album:2123456789abcdefghijkl",
      route: "album:2123456789abcdefghijkl",
      name: "Latest release",
      subtitle: "Your artist",
      images: [],
      kind: "album",
      playable: true,
      format: "",
    };
    const mix = {
      ...album,
      uri: "spotify:playlist:1123456789abcdefghijkl",
      route: "playlist:1123456789abcdefghijkl",
      name: "Personal mix",
      kind: "playlist",
    };
    const artist = {
      ...album,
      uri: "spotify:artist:3123456789abcdefghijkl",
      route: "artist:3123456789abcdefghijkl",
      name: "Your artist",
      kind: "artist",
    };
    (window as any).__TAURI_INTERNALS__.invoke = async (
      command: string,
      args: any,
    ) => {
      if (command !== "home") return invoke(command, args);
      host.commands.push({ command, args });
      host.emit({
        type: "home",
        page: {
          account: "test-user",
          greeting: "Hello",
          cached: false,
          sections: [
            {
              uri: "spotlight",
              title: "New release from Your artist",
              subtitle: "",
              items: [album],
            },
            {
              uri: "jump-back",
              title: "Jump back in",
              subtitle: "",
              items: [artist, mix],
            },
            {
              uri: "recent",
              title: "Recents",
              subtitle: "",
              items: [mix, album],
            },
            {
              uri: "made-for",
              title: "Made For Listener",
              subtitle: "",
              items: [mix, album],
            },
          ],
        },
      });
    };
  });
  await page
    .locator(".home-quick-links")
    .getByRole("button", { name: "Liked Songs", exact: true })
    .click();
  await page.getByTitle("Home", { exact: true }).click();
  await expect.poll(homeCalls).toBe(before + 1);
  await expect(page.locator(".home-pair")).toContainText("New release from");
  await expect(page.locator(".home-pair")).toContainText("Jump back in");
  await expect(
    page.getByRole("heading", { name: "Recents", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Listener", exact: true }),
  ).toBeVisible();
  await page.evaluate(
    ({ playback, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: {
            ...track,
            uri: "spotify:track:2123456789abcdefghijkl",
            id: "2123456789abcdefghijkl",
          },
          is_playing: true,
        },
        observed_at: Date.now(),
        changed: true,
      }),
    { playback: emptyState.playback, track },
  );
  // Skipping while Home is open leaves its shelves alone, as in Spotify.
  await expect(page.locator(".player-bar")).toContainText(track.name);
  await page.waitForTimeout(300);
  expect(await homeCalls()).toBe(before + 1);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await page.evaluate(
    ({ playback, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: {
            ...track,
            name: "Later song",
            uri: "spotify:track:3123456789abcdefghijkl",
            id: "3123456789abcdefghijkl",
          },
          is_playing: true,
        },
        observed_at: Date.now(),
        changed: true,
      }),
    { playback: emptyState.playback, track },
  );
  await expect(page.locator(".lyrics-page")).toContainText("Later song");
  expect(await homeCalls()).toBe(before + 1);
  await page.getByTitle("Home", { exact: true }).click();
  await expect.poll(homeCalls).toBe(before + 2);
});

test("big lists show their exact total length", async ({ page }) => {
  await startClient(page, "home");
  await page.evaluate(() => {
    (window as any).__clientTest.listDuration = [5000, 1_000_000_000];
  });
  await page
    .getByRole("button", { name: "Open Daily Mix 1", exact: true })
    .click();
  await expect(page.locator(".track-row")).toHaveCount(50);
  await page.evaluate(() => {
    const request = (window as any).__clientTest.commands
      .filter((request: any) => request.command === "browse")
      .at(-1);
    (window as any).__clientTest.emit({
      type: "browse_info",
      generation: request.args.generation,
      info: {
        key: request.args.key,
        title: "Daily Mix 1",
        subtitle: "",
        images: [],
        albums: [],
        playlist: { owner: "spotify", format: "", total_tracks: 5000 },
      },
    });
  });
  await expect(page.locator(".playlist-meta")).toContainText(
    "5000 songs, 277 hr 46 min",
  );
});

test("Daily Mix navigation retains title, artwork and description", async ({
  page,
}) => {
  await startClient(page, "home");
  await page
    .getByRole("button", { name: "Open Daily Mix 1", exact: true })
    .click();
  await expect(page.locator(".hero-copy h1")).toHaveText("Daily Mix 1");
  await expect(page.locator(".page-hero")).toContainText(
    "Your favorite artists",
  );
  await expect(page.locator(".page-hero img")).toHaveAttribute(
    "src",
    "https://artwork.example.test/cover.svg",
  );
  await expect(page.locator(".track-row")).toHaveCount(50);
  await page.evaluate(() => {
    const request = (window as any).__clientTest.commands
      .filter((request: any) => request.command === "browse")
      .at(-1);
    (window as any).__clientTest.emit({
      type: "browse_info",
      generation: request.args.generation,
      info: {
        key: request.args.key,
        title: "Daily Mix 1",
        subtitle: "Your favorite artists",
        images: [],
        albums: [],
        playlist: { owner: "spotify", format: "daily-mix", total_tracks: 50 },
      },
    });
  });
  await expect(page.locator(".playlist-meta")).toContainText(
    "Made for test-user",
  );
  await expect(page.locator(".playlist-meta")).toContainText("50 songs");
  await page.getByTitle("Go back", { exact: true }).click();
  await page
    .getByRole("button", { name: "Open Daily Mix 1", exact: true })
    .click();
  await expect(page.locator(".hero-copy h1")).toHaveText("Daily Mix 1");
});

test("Home shelves keep header, player and DJ inside the window", async ({
  page,
}) => {
  await startClient(page, "home");
  await page.evaluate(() => {
    const items = Array.from({ length: 25 }, (_, index) => ({
      uri: `spotify:playlist:${String(index).padStart(22, "0")}`,
      route: `playlist:${String(index).padStart(22, "0")}`,
      name: `Personal mix ${index + 1}`,
      subtitle: "Favorite artists and new discoveries",
      images: [],
      kind: "playlist",
      playable: true,
      format: "daily-mix",
    }));
    (window as any).__clientTest.emit({
      type: "home",
      page: {
        account: "test-user",
        greeting: "Hello",
        sections: [{ uri: "mixes", title: "Daily Mixes", subtitle: "", items }],
      },
    });
  });
  await expect(page.locator(".home-card")).toHaveCount(25);
  for (const viewport of [
    { width: 2560, height: 1323 },
    { width: 1600, height: 1000 },
    { width: 900, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    for (const selector of [
      ".application",
      ".topbar",
      ".window-controls",
      ".player-bar",
      ".player-extras",
      ".home-quick-links",
      '[aria-label="Start DJ"]',
    ]) {
      const box = await page.locator(selector).boundingBox();
      expect(box, selector).not.toBeNull();
      expect(
        box!.x,
        `${selector} extends past left edge`,
      ).toBeGreaterThanOrEqual(-1);
      expect(
        box!.x + box!.width,
        `${selector} extends past right edge at ${viewport.width}px`,
      ).toBeLessThanOrEqual(viewport.width + 1);
    }
    const player = await page.locator(".player-bar").boundingBox();
    expect(player!.y + player!.height).toBeLessThanOrEqual(viewport.height + 1);
  }
  // One row clipped at the edge with a fade, like Spotify; Show all wraps it.
  const shelf = page.locator(".home-shelf-items");
  await expect(shelf).toHaveClass(/clipped/);
  // A trackpad swipe scrolls the row sideways, and the fade goes at its end.
  await shelf.hover();
  await page.mouse.wheel(4000, 0);
  await expect
    .poll(() => shelf.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await expect(shelf).not.toHaveClass(/clipped/);
  await shelf.evaluate((element) => (element.scrollLeft = 0));
  await expect(shelf).toHaveClass(/clipped/);
  // Hovering the row shows an arrow at the side that still has cards.
  const next = page.getByRole("button", { name: "Scroll right" });
  const previous = page.getByRole("button", { name: "Scroll left" });
  await expect(previous).toHaveCount(0);
  const arrow = page.locator(".scroll-row-step.next");
  await page.mouse.move(5, 5);
  await expect(arrow).toHaveCSS("opacity", "0");
  await shelf.hover();
  await expect(next).toHaveCSS("opacity", "1");
  for (const glass of [false, true]) {
    await page
      .locator(".application")
      .evaluate(
        (element, on) => element.classList.toggle("liquid-glass", on),
        glass,
      );
    const offset = await next.evaluate((button) => {
      const middle = (element: Element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const box = middle(button);
      const icon = middle(button.querySelector("svg path")!);
      const art = middle(document.querySelector(".home-card-art")!);
      return [icon.x - box.x, icon.y - box.y, art.y - box.y];
    });
    for (const distance of offset)
      expect(Math.abs(distance)).toBeLessThanOrEqual(0.5);
  }
  await page
    .locator(".application")
    .evaluate((element) => element.classList.remove("liquid-glass"));
  await next.click();
  await expect(previous).toBeVisible();
  await expect
    .poll(() => shelf.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(100);
  await previous.click();
  await expect(previous).toHaveCount(0);
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  await expect(shelf).toHaveClass(/expanded/);
  await expect(shelf).not.toHaveClass(/clipped/);
  const width = await shelf.evaluate((element) => ({
    scroll: element.scrollWidth,
    client: element.clientWidth,
  }));
  expect(width.scroll).toBeLessThanOrEqual(width.client + 1);
  const footer = await page.locator(".player-bar").boundingBox();
  expect(footer!.y + footer!.height).toBeLessThanOrEqual(601);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.getByRole("button", { name: "Show less", exact: true }).click();
  await page.screenshot({ path: "target/diagnostics/home-layout-fixed.png" });
});

test("imported lyrics keep artwork and ambience in place, without a duplicate preview", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from(
      '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0s" end="2s">Test</p></div></body></tt>',
    ),
  });
  await expect(page.locator(".lyrics-page .lyric-line")).toHaveCount(80);
  await expect(page.locator(".now-playing .lyric-preview")).toHaveCount(0);
  for (const position of [40_500, 88_500, 150_500]) {
    await page.evaluate(
      ({ uri, position }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms: position,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position },
    );
    const line = page.locator(".lyrics-page .lyric-line.active");
    await expect(line).toHaveText(
      `Test lyric line ${Math.floor(position / 2000) + 1}`,
    );
    await expect
      .poll(() =>
        page.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(".lyrics-page")!;
          const ambience = panel.querySelector<HTMLElement>(".ambience")!;
          const body = panel.querySelector<HTMLElement>(".lyrics-body")!;
          const active =
            panel.querySelector<HTMLElement>(".lyric-line.active")!;
          const bounds = panel.getBoundingClientRect(),
            line = active.getBoundingClientRect();
          return (
            panel.scrollTop === 0 &&
            body.clientHeight <= panel.clientHeight &&
            Math.abs(ambience.getBoundingClientRect().top - bounds.top) < 1 &&
            line.top >= bounds.top &&
            line.bottom <= bounds.bottom
          );
        }),
      )
      .toBe(true);
  }
  await page.locator("footer").getByTitle("Lyrics", { exact: true }).click();
  const cards = page.locator(".now-playing .now-card");
  await expect(cards.first()).toHaveClass(/lyric-preview/);
  await expect(cards.nth(1)).toHaveClass(/artist-card/);
  // Card lyrics scale with the card and stay readable.
  const size = await cards
    .first()
    .locator(".lyric-line")
    .first()
    .evaluate((line) => parseFloat(getComputedStyle(line).fontSize));
  expect(size).toBeGreaterThanOrEqual(26);
  expect(size).toBeLessThanOrEqual(34);
});

test("Your Top Songs shows how often you played each song", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library",
      playlists: [
        {
          id: "37i9dQZEVXgvuLLK4005a0",
          name: "Your Top Songs 2026",
          images: [],
          owner: { id: "spotify" },
          collaborative: false,
        },
      ],
    }),
  );
  await page.getByText("Your Top Songs 2026").first().click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1)?.args.key,
      ),
    )
    .toBe("playlist:37i9dQZEVXgvuLLK4005a0");
  // Let the stand-in host finish its own pages before sending the real list.
  await expect(page.locator(".track-row")).toHaveCount(150);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const request = host.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1).args;
    const base = {
      artists: [{ id: "artistartistartistarti", name: "Artist" }],
      album: { name: "Record", images: [] },
      duration_ms: 1000,
      is_local: false,
    };
    host.emit({
      type: "tracks",
      ...request,
      offset: 0,
      more: false,
      tracks: [
        {
          ...base,
          uri: "spotify:track:one",
          name: "One",
          listener_plays: 1270,
          listener_note: "You came back to this on 68 different days in 2026.",
          listener_colour: "#f7948b",
        },
        { ...base, uri: "spotify:track:two", name: "Two", listener_plays: 253 },
      ],
    });
  });
  // Shown beside the artists like Spotify, in place of everyone's plays.
  await expect(page.locator(".track-table-head")).not.toContainText("Plays");
  // Spotify's generated lists have no added dates.
  await expect(page.locator(".track-table-head")).not.toContainText(
    "Date added",
  );
  await expect(page.locator(".track-streams")).toHaveCount(0);
  const plays = page.locator(".listener-plays");
  await expect(plays).toHaveText(["1,270 listens", "253 listens"]);
  // Each Wrapped list has its own colour.
  await expect(plays.first()).toHaveCSS("color", "rgb(247, 148, 139)");
  await expect(plays.first()).toHaveAttribute(
    "title",
    "You came back to this on 68 different days in 2026.",
  );
});

test("album pages retain play counts, release date and licensing", async ({
  page,
}) => {
  await startClient(page);
  await page.locator(".album-link").first().click();
  await page.evaluate((track) => {
    const host = (window as any).__clientTest;
    const command = host.commands
      .filter((call: any) => call.command === "browse")
      .at(-1);
    host.emit({
      type: "browse_info",
      generation: command.args.generation,
      info: {
        key: command.args.key,
        title: "Test album",
        subtitle: "Test artist",
        images: track.album.images,
        album: {
          ...track.album,
          artists: track.artists,
          album_type: "SINGLE",
          total_tracks: 50,
          release_date: "2026-10-15",
          copyrights: [{ text: "© 2026 Test Label", type: "C" }],
        },
        albums: [],
        album_details: {
          streams: { "spotify:track:item0": 2470 },
          duration_ms: 180000,
          complete_duration: true,
          copyrights: [],
          more: [],
        },
      },
    });
  }, track);
  // Spotify sends "SINGLE"; the header reads "Single", like Spotify's.
  await expect(page.locator(".hero-copy .eyebrow")).toHaveText("Single");
  await expect(page.locator(".track-table-head")).toContainText("Plays");
  await expect(page.locator(".track-streams").first()).toHaveText("2,470");
  await expect(page.locator(".album-release-details")).toContainText(
    "2026 Test Label",
  );
  await expect(page.locator(".album-release-details")).toContainText("2026");
});

test("album cover opens large over a grey app and closes", async ({ page }) => {
  await startClient(page);
  await page.locator(".album-link").first().click();
  await page.evaluate((track) => {
    const host = (window as any).__clientTest;
    const command = host.commands
      .filter((call: any) => call.command === "browse")
      .at(-1);
    host.emit({
      type: "browse_info",
      generation: command.args.generation,
      info: {
        key: command.args.key,
        title: "Test album",
        subtitle: "Test artist",
        images: track.album.images,
        album: { ...track.album, artists: track.artists },
        albums: [],
      },
    });
  }, track);
  const cover = page.getByRole("button", { name: "View cover" });
  await expect(cover).not.toHaveAttribute("title", /./);
  await page.setViewportSize({ width: 1100, height: 700 });
  await cover.click();
  const viewer = page.getByRole("dialog", { name: "Test album cover" });
  await expect(viewer.locator("img")).toBeVisible();
  await expect(viewer.getByRole("button")).toHaveCount(0);
  await expect(viewer).toHaveCSS("backdrop-filter", /grayscale\(1\)/);
  const small = await viewer.locator("img").boundingBox();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect
    .poll(async () => (await viewer.locator("img").boundingBox())!.width)
    .toBeGreaterThan(small!.width);
  await page.mouse.click(10, 10);
  await expect(viewer).toHaveClass(/closing/);
  await expect(viewer).toHaveCount(0);
  await cover.click();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});

test("an instrumental song plays its Canvas centred on the lyrics page, labelled Instrumental", async ({
  page,
}) => {
  await startClient(page);
  await emitCanvas(page);
  await showLyrics(page);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: { source: "lyssna", synced: true, instrumental: true, lines: [] },
    });
  }, track.uri);
  const lyricsPage = page.locator(".lyrics-page");
  await expect(lyricsPage).toHaveClass(/\binstrumental\b/);
  // No lyrics beside it, so the Canvas sits in the middle, blended into
  // its backdrop on both sides, with the song's name over it.
  const video = lyricsPage.locator(".lyrics-canvas-cover video");
  await expect(video).toBeVisible();
  await expect(lyricsPage.locator(".lyrics-body")).toBeHidden();
  const area = (await lyricsPage.boundingBox())!;
  // The Canvas glides from beside the lyrics to the middle.
  await expect
    .poll(async () => {
      const box = (await video.boundingBox())!;
      return Math.abs(box.x + box.width / 2 - (area.x + area.width / 2));
    })
    .toBeLessThan(4);
  const box = (await video.boundingBox())!;
  const title = (await lyricsPage.locator(".lyrics-title").boundingBox())!;
  expect(title.x).toBeGreaterThanOrEqual(box.x);
  expect(title.x + title.width).toBeLessThanOrEqual(box.x + box.width);
  expect(title.y + title.height).toBeLessThanOrEqual(box.y + box.height);
  await expect(lyricsPage.locator(".lyrics-instrumental-note")).toHaveText(
    "Instrumental",
  );
  // Now playing goes back to the artwork rather than playing it twice.
  await expect(
    page.locator(".now-playing video[data-canvas-video]"),
  ).toHaveCount(0);
});

test("full screen instrumental Canvas puts play on the centre line, volume beside the transport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2000, height: 1125 });
  await startClient(page);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, fullscreen_volume: "right" },
      }),
    emptyState.settings,
  );
  await emitCanvas(page);
  await showLyrics(page);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: { source: "lyssna", synced: true, instrumental: true, lines: [] },
    });
  }, track.uri);
  const section = page.locator(".lyrics-page");
  await expect(section).toHaveClass(/\binstrumental\b/);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await page.mouse.move(980, 500);
  await page.mouse.move(1000, 520);
  const play = section.locator(".lyrics-fullscreen-play");
  const volume = section.locator(".lyrics-fullscreen-volume");
  await expect(volume).toBeVisible();
  const area = (await section.boundingBox())!;
  await expect
    .poll(async () => {
      const box = (await play.boundingBox())!;
      return Math.abs(box.x + box.width / 2 - (area.x + area.width / 2));
    })
    .toBeLessThan(0.5);
  const playBox = (await play.boundingBox())!,
    volumeBox = (await volume.boundingBox())!,
    repeat = (await section
      .locator(".lyrics-fullscreen-repeat")
      .boundingBox())!;
  // Same row, right of the transport.
  expect(volumeBox.x).toBeGreaterThan(repeat.x + repeat.width);
  expect(
    Math.abs(
      volumeBox.y + volumeBox.height / 2 - (playBox.y + playBox.height / 2),
    ),
  ).toBeLessThan(3);
  // Shuffle and repeat on: each dot sits centred a little below its glyph.
  await page.evaluate((track) => {
    (window as any).__clientTest.emit({
      type: "playback",
      playback: {
        item: track,
        is_playing: true,
        progress_ms: 1000,
        shuffle_state: true,
        repeat_state: "context",
        device: { name: "Lyssna", is_active: true },
      },
      observed_at: Date.now(),
      changed: true,
    });
  }, track);
  for (const name of ["shuffle", "repeat"]) {
    const button = section.locator(`.lyrics-fullscreen-${name}`);
    await expect(button).toHaveClass(/\bactive\b/);
    const dot = await button.evaluate((element) => {
      const box = element.getBoundingClientRect(),
        glyph = element.querySelector("svg")!.getBoundingClientRect(),
        after = getComputedStyle(element, "::after"),
        width = parseFloat(after.width),
        left = box.left + parseFloat(after.left) - width / 2,
        top = box.top + parseFloat(after.top);
      return {
        offset: left + width / 2 - (glyph.left + glyph.width / 2),
        gap: top - glyph.bottom,
      };
    });
    expect(Math.abs(dot.offset)).toBeLessThan(0.5);
    expect(dot.gap).toBeGreaterThan(2);
  }
});

test("Now playing ambience follows its own Canvas, not the lyrics page's", async ({
  page,
}) => {
  await startClient(page);
  await emitCanvas(page);
  const ambience = page.locator(".now-playing > .ambience canvas");
  // Now playing shows the Canvas itself, so its ambience warps the video.
  await expect(
    page.locator(".now-playing video[data-canvas-video]"),
  ).toHaveCount(1);
  await expect(ambience).toHaveAttribute("data-source", "canvas");
  // With the Canvas on the lyrics page, the panel goes back to the artwork.
  await showLyrics(page);
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await expect(page.locator(".lyrics-canvas-cover video")).toHaveCount(1);
  await expect(
    page.locator(".now-playing video[data-canvas-video]"),
  ).toHaveCount(0);
  await expect(ambience).not.toHaveAttribute("data-source", "canvas");
});

test("right-clicking the Canvas in lyrics opens no song menu", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await emitCanvas(page);
  const video = page.locator(".lyrics-canvas-cover video");
  await expect(video).toBeVisible();
  const box = (await video.boundingBox())!;
  const x = box.x + Math.max(40, box.width * 0.3),
    y = box.y + Math.max(40, box.height * 0.3);
  expect(
    await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest(".lyrics-album"),
      [x, y],
    ),
  ).toBe(true);
  await page.mouse.click(x, y, { button: "right" });
  await page.waitForTimeout(200);
  await expect(page.locator(".song-menu")).toHaveCount(0);
  // The title over it keeps its menu.
  await page
    .locator(".lyrics-page .lyrics-title")
    .click({ button: "right", force: true });
  await expect(page.locator(".song-menu")).toBeVisible();
});

test("Canvas defaults on, Space Gravity is optional, with sharp video left and metadata bottom-left", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await emitCanvas(page);
  await openSettings(page, "Appearance");
  await expect(page.getByLabel("Lyrics API key")).toHaveCount(0);
  await expect(page.getByLabel("Canvas in lyrics")).toBeChecked();
  await page.getByLabel("Canvas in lyrics").check();
  await openSettings(page, "Effects");
  await expect(
    page.getByRole("switch", { name: "Space Gravity", exact: true }),
  ).not.toBeChecked();
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await showLyrics(page);
  await expect(page.locator(".canvas-lyrics video")).toBeVisible();
  await expect(page.locator(".gravity-stage")).toBeVisible();
  expect(
    await page
      .locator(".lyrics-canvas-cover video")
      .evaluate((element) => getComputedStyle(element).filter),
  ).toBe("none");
  expect(
    await page
      .locator(".lyrics-canvas-backdrop")
      .evaluate((element) => (element as HTMLCanvasElement).width),
  ).toBe(80);
  const layout = await page.evaluate(() => {
    const video = document
        .querySelector(".lyrics-canvas-cover")!
        .getBoundingClientRect(),
      body = document.querySelector(".lyrics-body")!.getBoundingClientRect(),
      title = document.querySelector(".lyrics-title")!.getBoundingClientRect(),
      section = document.querySelector(".lyrics-page")!.getBoundingClientRect();
    return {
      videoLeft:
        video.left <= section.left + 1 && video.width < section.width * 0.65,
      titleLeft: title.left < section.left + section.width / 2,
      titleBottom: title.top > section.top + section.height * 0.75,
    };
  });
  expect(layout).toEqual({
    videoLeft: true,
    titleLeft: true,
    titleBottom: true,
  });
  await openSettings(page, "Appearance");
  await page.getByLabel("Reduce motion").check();
  await showLyrics(page);
  // As in the fork, reduced motion keeps Space Gravity as still, centred
  // rows instead of drifting words.
  await expect(page.locator(".lyrics-canvas-cover")).toHaveCount(0);
  const still = page.locator(".gravity-word[data-spawned]").first();
  await expect(still).toBeVisible();
  await expect
    .poll(() => still.evaluate((node) => (node as HTMLElement).style.transform))
    .toContain("rotate(0deg)");
});

test("Canvas and its toolbar move together without restarting the video", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const toolbarBox = () =>
    page.evaluate(() => {
      const box = document
        .querySelector(".lyrics-toolbar")!
        .getBoundingClientRect();
      return { x: Math.round(box.left), y: Math.round(box.top) };
    });
  await expect(page.locator(".lyrics-album")).toBeVisible();
  const overCover = await toolbarBox();
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, lyrics_visualiser: true },
      }),
    emptyState.settings,
  );
  await emitCanvas(page);
  await expect(page.locator(".lyrics-canvas-cover video")).toBeVisible();
  // Canvas replacing the cover leaves the toolbar exactly where it was.
  await expect.poll(toolbarBox).toEqual(overCover);
  await page.evaluate(() => {
    (window as any).__canvasBeforeMove = document.querySelector(
      ".lyrics-canvas-cover video",
    );
  });
  const layout = () =>
    page.evaluate(() => {
      const section = document
        .querySelector(".lyrics-page")!
        .getBoundingClientRect();
      const cover = document
        .querySelector(".lyrics-canvas-cover")!
        .getBoundingClientRect();
      const toolbar = document
        .querySelector(".lyrics-toolbar")!
        .getBoundingClientRect();
      const title = document
        .querySelector(".lyrics-title")!
        .getBoundingClientRect();
      const spectrum = document.querySelector(".lyrics-visualiser")!;
      const bars = spectrum.getBoundingClientRect();
      const mask = getComputedStyle(spectrum).maskImage;
      const blur = getComputedStyle(
        document.querySelector(".lyrics-album")!,
        "::before",
      );
      const right = cover.left >= section.left + section.width / 2;
      const overhang = section.width * 0.03;
      return {
        fullWidth:
          Math.abs(bars.left - section.left) < 1 &&
          Math.abs(bars.right - section.right) < 1,
        masked:
          mask.includes(right ? "to left" : "to right") &&
          mask.includes("rgba(0, 0, 0, 0) 39%") &&
          mask.includes("45%") &&
          mask.includes("52%"),
        blurBehind:
          blur.backdropFilter.includes("blur(") &&
          Math.abs(parseFloat(blur.width) - cover.width - overhang) < 1 &&
          Math.abs(parseFloat(right ? blur.right : blur.left)) < 1,
        right,
        anchorX: Math.abs(
          cover.left >= section.left + section.width / 2
            ? toolbar.right - (section.right - 16)
            : toolbar.left - (Math.max(section.left, cover.left) + 16),
        ),
        anchorY: Math.abs(
          toolbar.top - (Math.max(section.top, cover.top) + 14),
        ),
        contained:
          toolbar.right <= Math.min(section.right, cover.right) &&
          toolbar.bottom < Math.min(section.bottom, cover.bottom),
        titleRight: title.left > section.left + section.width / 2,
      };
    });
  await expect.poll(layout).toMatchObject({
    right: false,
    contained: true,
    fullWidth: true,
    masked: true,
    blurBehind: true,
  });
  await expect.poll(async () => (await layout()).anchorX).toBeLessThan(2);
  await expect.poll(async () => (await layout()).anchorY).toBeLessThan(2);
  const cover = page.locator(".lyrics-canvas-cover");
  await expect(cover).toHaveCSS("opacity", "0.75");
  await expect(cover).toHaveCSS("mask-image", /to right/);
  await page.locator(".lyrics-page").hover();
  const flip = page.locator(
    '.lyrics-toolbar [data-icon="lyrics_artwork_right"]',
  );
  await flip.click();
  await expect.poll(layout).toMatchObject({
    right: true,
    contained: true,
    fullWidth: true,
    masked: true,
    blurBehind: true,
    titleRight: true,
  });
  await expect.poll(async () => (await layout()).anchorX).toBeLessThan(2);
  await expect.poll(async () => (await layout()).anchorY).toBeLessThan(2);
  expect(
    await page.evaluate(
      () =>
        (window as any).__canvasBeforeMove ===
        document.querySelector(".lyrics-canvas-cover video"),
    ),
  ).toBe(true);
  await expect(cover).toHaveCSS("mask-image", /to left/);
  await page.locator(".lyrics-page").hover();
  await flip.click();
  await expect.poll(layout).toMatchObject({
    right: false,
    contained: true,
    fullWidth: true,
    masked: true,
    blurBehind: true,
    titleRight: false,
  });
});

test("timed syllables lift independently and font choices apply separately", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Hello",
            start_ms: 1000,
            end_ms: 3300,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "Hel", start_ms: 1000, end_ms: 1300 },
              { text: "lo", start_ms: 1300, end_ms: 3300 },
            ],
          },
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 1070,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  await expect(page.locator(".lyrics-page .lyric-syllable")).toHaveCount(2);
  const motion = (target: Locator) =>
    target.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        lift:
          style.translate === "none"
            ? 0
            : parseFloat(style.translate.split(" ")[1] ?? "0"),
        scale: style.scale === "none" ? 1 : parseFloat(style.scale),
        glow: style.filter,
      };
    });
  const syllable = page.locator(".lyrics-page .lyric-syllable").first(),
    letter = page.locator(".lyrics-page .lyric-letter").first();
  // "Hel" is rising; the held "lo" rests as a whole word does, its letters
  // level and full size inside it, so it matches the word beside it.
  await expect.poll(async () => (await motion(syllable)).lift).toBeLessThan(0);
  await expect
    .poll(async () => Math.abs((await motion(letter)).lift))
    .toBeLessThan(0.001);
  await expect
    .poll(async () => Math.abs((await motion(letter)).scale - 1))
    .toBeLessThan(0.005);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 2000,
        playing: false,
        observed_at: Date.now(),
      }),
    track.uri,
  );
  await expect.poll(async () => (await motion(letter)).lift).toBeLessThan(-1);
  await expect
    .poll(async () => (await motion(letter)).scale)
    .toBeGreaterThan(1.02);
  expect((await motion(letter)).glow).toMatch(/rgba\(255, 255, 255, 0\.[1-9]/);
  // With no lyrics font chosen, song details keep the app font.
  expect(
    await page
      .locator(".lyrics-page .lyrics-title")
      .evaluate((element) => getComputedStyle(element).fontFamily),
  ).toContain("Metropolis");
  await openSettings(page, "Appearance");
  await page.getByLabel("App font", { exact: true }).fill("Georgia");
  await openSettings(page, "Appearance");
  await page.getByLabel("Lyrics font", { exact: true }).fill("Consolas");
  await page.keyboard.press("Escape");
  await showLyrics(page);
  expect(
    await page
      .locator(".application")
      .evaluate((element) => getComputedStyle(element).fontFamily),
  ).toContain("Georgia");
  expect(
    await page
      .locator(".lyrics-page .lyric-line")
      .evaluate((element) => getComputedStyle(element).fontFamily),
  ).toContain("Consolas");
  expect(
    await page
      .locator(".lyrics-page .lyrics-title")
      .evaluate((element) => getComputedStyle(element).fontFamily),
  ).toContain("Consolas");
});

test("typed Windows font names apply immediately", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  const appFont = page.getByLabel("App font", { exact: true });
  const lyricFont = page.getByLabel("Lyrics font", { exact: true });
  await appFont.clear();
  await appFont.pressSequentially("Times New Roman", { delay: 10 });
  await expect(appFont).toHaveValue("Times New Roman");
  await expect(appFont).toBeFocused();
  expect(
    await page
      .locator(".application")
      .evaluate((node) => getComputedStyle(node).fontFamily),
  ).toContain("Times New Roman");
  await openSettings(page, "Appearance");
  await lyricFont.fill("Bahnschrift");
  await expect(lyricFont).toBeFocused();
  await expect(page.locator(".lyrics-settings")).toBeVisible();
  expect(
    await page
      .locator(".application")
      .evaluate((node) =>
        getComputedStyle(node).getPropertyValue("--lyric-font"),
      ),
  ).toContain("Bahnschrift");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings.lyric_font,
      ),
    )
    .toBe("Bahnschrift");
  await lyricFont.clear();
  expect(
    await page
      .locator(".application")
      .evaluate((node) =>
        getComputedStyle(node).getPropertyValue("--lyric-font"),
      ),
  ).toContain("Inter");
  await openSettings(page, "Appearance");
  await appFont.clear();
  expect(
    await page
      .locator(".application")
      .evaluate((node) => getComputedStyle(node).fontFamily),
  ).not.toContain("Times New Roman");
});

test("playlist search spans unloaded pages and play counts drive sorting", async ({
  page,
}) => {
  await startClient(page);
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  await page.getByTitle("Search in playlist", { exact: true }).click();
  await page.getByLabel("Search songs in this playlist").fill("Song 125");
  await expect(page.locator(".track-row")).toHaveCount(1);
  await expect(page.locator(".track-row")).toContainText("Song 125");
  await page.evaluate(() => {
    (window as any).__clientTest.emit({
      type: "track_facts",
      facts: {
        "spotify:track:item124": {
          plays: 123456,
          genres: ["rock"],
          release_date: "2020-01-01",
        },
      },
    });
  });
  await expect(page.locator(".track-streams")).toHaveCount(0);
  await page.getByLabel("Search songs in this playlist").clear();
  await page.getByTitle("Sort and filter", { exact: true }).click();
  await page.getByRole("button", { name: "Most played", exact: true }).click();
  await expect(page.locator(".track-row").first()).toContainText("Song 125");
  await expect(page.getByLabel("Genre", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Length", { exact: true })).toBeVisible();
  await expect(page.locator(".track-table.compact")).toHaveCount(0);
  await page.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(page.locator(".track-table.compact")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Compact", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".track-row .cover").first()).toBeHidden();
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings.songs_view,
    ),
  ).toBe("compact");
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.locator(".track-table.compact")).toHaveCount(0);
});

test("switching to the compact view keeps the same song at the top", async ({
  page,
}) => {
  await startClient(page);
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  await expect(page.locator(".track-row").first()).toBeVisible();
  await page.getByTitle("Sort and filter", { exact: true }).click();
  // Dispatched clicks, so Playwright doesn't scroll the menu into view.
  const view = (name: string) =>
    page.getByRole("button", { name, exact: true }).dispatchEvent("click");
  // The first song below the scroller's top and the page's sticky bar.
  const topSong = () =>
    page.evaluate(() => {
      const scroll = document.querySelector(".browse-scroll")!;
      const top = Math.max(
        scroll.getBoundingClientRect().top,
        document.querySelector(".artist-sticky.shown")?.getBoundingClientRect()
          .bottom ?? 0,
      );
      return [...document.querySelectorAll(".track-row")]
        .find((row) => row.getBoundingClientRect().top >= top - 4)
        ?.querySelector(".track-name")?.textContent;
    });
  await page.evaluate(() => {
    const scroll = document.querySelector(".browse-scroll")!;
    const row = document.querySelectorAll<HTMLElement>(".track-row")[12];
    scroll.scrollTop +=
      row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  });
  await page.waitForTimeout(300);
  const before = await topSong();
  expect(before).toBeTruthy();
  await view("Compact");
  await expect(page.locator(".track-table.compact")).toHaveCount(1);
  await expect.poll(topSong).toBe(before);
  await view("List");
  await expect(page.locator(".track-table.compact")).toHaveCount(0);
  await expect.poll(topSong).toBe(before);
});

test("Now playing and each page's sort are saved for the next launch", async ({
  page,
}) => {
  await startClient(page);
  const saved = (key: string) =>
    page.evaluate(
      (key) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings[key],
      key,
    );
  await page
    .locator("footer")
    .getByTitle("Now playing", { exact: true })
    .click();
  await expect.poll(() => saved("now_playing_open")).toBe(false);
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  await page.getByTitle("Sort and filter", { exact: true }).click();
  await page.getByRole("button", { name: "Most played", exact: true }).click();
  await expect.poll(() => saved("song_sorts")).toEqual({ liked: "popular" });
});

test("Random sort shuffles the playlist and reshuffles when picked again", async ({
  page,
}) => {
  await startClient(page);
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  const rows = page.locator(".track-row");
  await expect(rows.first()).toBeVisible();
  const names = () => rows.allInnerTexts();
  const original = await names();
  const sortButton = page.getByTitle("Sort and filter", { exact: true });
  const random = page
    .getByRole("dialog", { name: "Sort and filter" })
    .getByRole("button", { name: "Random", exact: true });
  await sortButton.click();
  await random.click();
  await expect(sortButton).toHaveText("Random");
  await expect.poll(names).not.toEqual(original);
  const shuffled = await names();
  await random.click();
  await expect.poll(names).not.toEqual(shuffled);
  // Leaving and coming back with Back keeps the order; opening it shuffles.
  await page.keyboard.press("Escape");
  const titles = () => rows.locator(".track-name").allInnerTexts();
  // Every song is loaded first, since more songs change the shuffle.
  let count = -1;
  await expect
    .poll(async () => {
      const previous = count;
      count = await rows.count();
      return count === previous;
    })
    .toBe(true);
  const kept = await titles();
  await page.locator(".home-button").click();
  await page.getByTitle("Go back", { exact: true }).click();
  await expect(rows.first()).toBeVisible();
  await expect.poll(titles).toEqual(kept);
  await page.locator(".home-button").click();
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  await expect(rows.first()).toBeVisible();
  await expect.poll(titles).not.toEqual(kept);
});

test("near-bottom scrolling automatically loads one page per offset", async ({
  page,
}) => {
  await startClient(page);
  await page.locator(".browse-scroll").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    for (let i = 0; i < 20; i++) element.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator(".track-row")).toHaveCount(100);
  await page.locator(".browse-scroll").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.locator(".track-row")).toHaveCount(150);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter(
          (entry: any) => entry.command === "browse" && entry.args.offset > 0,
        )
        .map((entry: any) => entry.args.offset),
    ),
  ).toEqual([50, 100]);
  await expect(
    page.getByRole("button", { name: "Load more songs" }),
  ).toHaveCount(0);
});

test("playlist toolbar stays above the track table", async ({ page }) => {
  await startClient(page);
  await page
    .getByRole("button", { name: "Liked Songs Playlist · Pinned" })
    .click();
  await expect(page.locator(".primary-play")).toBeVisible();
  await expect(page.locator(".browse-actions .track-table")).toHaveCount(0);
  const toolbar = await page.locator(".browse-actions").boundingBox();
  const rows = await page.locator(".track-row").first().boundingBox();
  expect(toolbar!.y + toolbar!.height).toBeLessThanOrEqual(rows!.y);
});

test("instrumental songs show only the artwork, labelled Instrumental, with no credit", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "lyssna",
        synced: true,
        instrumental: true,
        lines: [],
        source_credit: {
          text: "Lyrics provided by Lyssna",
          url: "https://lyssna.org",
        },
      },
    });
  }, track.uri);
  const lyricsPage = page.locator(".lyrics-page");
  await expect(lyricsPage).toHaveClass(/\binstrumental\b/);
  await expect(lyricsPage.locator(".lyrics-album .cover")).toBeVisible();
  await expect(lyricsPage.locator(".lyrics-instrumental-note")).toHaveText(
    "Instrumental",
  );
  await expect(lyricsPage.locator(".lyric-source")).toHaveCount(0);
  // Now playing has no empty Lyrics card for it either.
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".now-playing .lyric-preview")).toHaveCount(0);
});

test("Lyssna lyrics list their contributors with stacked avatars", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "lyssna",
        synced: true,
        instrumental: false,
        song_id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
        credits: [
          {
            user_id: "u1",
            username: "Arashii",
            avatar_url: "https://api.lyssna.org/v1/images/a.png",
            share: 75,
            text_share: 100,
            timing_share: 80,
            original: true,
          },
          { share: 25, text_share: 0, timing_share: 20, original: false },
        ],
        reviewers: [
          { user_id: "u1", username: "Arashii", approvals: 1, reviews: 1 },
          {
            user_id: "u9",
            username: "SpiralDev",
            avatar_url: "https://api.lyssna.org/v1/images/r.png",
            approvals: 1,
            reviews: 3,
          },
        ],
        lines: [
          {
            text: "Only line",
            start_ms: 1000,
            end_ms: 3000,
            background: false,
            opposite: false,
            words: [],
            translation: "",
            romanization: "",
          },
        ],
      },
    });
    (window as any).__clientTest.emit({
      type: "native_position",
      uri,
      position_ms: 2000,
      observed_at: Date.now(),
      playing: false,
    });
  }, track.uri);
  const credits = page.locator(".lyrics-page .lyric-source.expanded");
  await expect(credits).toContainText("Lyrics provided by: Lyssna");
  await page.getByTitle("Lyrics", { exact: true }).click();
  const preview = page.locator(".now-playing .lyric-preview");
  const previewFooter = preview.getByRole("region", {
    name: "Pinned lyrics footer",
  });
  await expect(previewFooter).toContainText("Lyrics provided by: Lyssna");
  await expect(previewFooter).toContainText("Contributors:");
  await expect(
    previewFooter.getByRole("button", { name: "Arashii" }).first(),
  ).toBeVisible();
  await expect(preview.locator(".lyric-scroll .lyric-source")).toHaveCount(0);
  // The footer fits inside the card rather than growing it past the panel.
  const fit = await preview.evaluate((card) => {
    const box = card.getBoundingClientRect();
    const footer = card
      .querySelector(".lyric-pinned-footer")!
      .getBoundingClientRect();
    const left = (selector: string) =>
      card.querySelector(selector)!.getBoundingClientRect().left;
    return {
      height: box.height,
      overflow: footer.bottom - box.bottom,
      inset: left(".lyric-pinned-footer .lyric-source") - left(".lyric-line"),
    };
  });
  expect(fit.height).toBe(328);
  expect(fit.overflow).toBeLessThanOrEqual(0.5);
  expect(Math.abs(fit.inset)).toBeLessThanOrEqual(0.5);
  await preview.screenshot({
    path: "target/diagnostics/npv-lyrics-footer.png",
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  const contributors = credits.locator(".lyssna-contributors");
  await expect(contributors).toContainText("Contributors:");
  // Both avatars show, largest share first, with the reviewer who isn't
  // also a contributor second; only the top contributor is named, as the
  // second has under 30%.
  await expect(contributors.locator(".contributor-avatar")).toHaveCount(3);
  const reviewer = contributors.locator(".contributor-avatar").nth(1);
  await expect(reviewer).toHaveAttribute(
    "title",
    "Reviewed by SpiralDev (3 review actions)",
  );
  await reviewer.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "open_link")
            .at(-1)?.args.url,
      ),
    )
    .toBe("https://lyssna.org/SpiralDev");
  await expect(contributors.locator(".contributor-names")).toHaveText(
    "Arashii",
  );
  await expect(
    contributors.getByRole("button", { name: "Arashii" }).first(),
  ).toHaveAttribute(
    "title",
    "Arashii: 75% of these lyrics (100% of the words, 80% of the timing)",
  );
  await expect(
    contributors.getByRole("img", { name: "Deleted user" }),
  ).toBeVisible();
  await contributors.locator(".contributor-name").click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "open_song_page")
          .map((entry: any) => entry.args.songId),
      ),
    )
    .toContain("0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44");
  const lead = (await credits.locator(".community-lead").boundingBox())!;
  const row = (await contributors.boundingBox())!;
  expect(row.y).toBeGreaterThanOrEqual(lead.y + lead.height - 1);
  // Up to five avatars and two names, named only above 30%.
  const people = (shares: number[]) =>
    page.evaluate(
      ({ uri, shares }) =>
        (window as any).__clientTest.emit({
          type: "lyrics",
          uri,
          lyrics: {
            source: "lyssna",
            synced: true,
            instrumental: false,
            credits: shares.map((share, index) => ({
              user_id: `u${index}`,
              username: `person${index}`,
              share,
              text_share: share,
              timing_share: share,
              original: index === 0,
            })),
            lines: [
              {
                text: "Only line",
                start_ms: 1000,
                end_ms: 3000,
                background: false,
                opposite: false,
                words: [],
                translation: "",
                romanization: "",
              },
            ],
          },
        }),
      { uri: track.uri, shares },
    );
  await people([10, 40, 35, 5, 5, 5]);
  await expect(contributors.locator(".contributor-avatar")).toHaveCount(5);
  await expect(contributors.locator(".contributor-names")).toHaveText(
    "person1,person2",
  );
  await people([25, 25, 25, 25]);
  await expect(contributors.locator(".contributor-avatar")).toHaveCount(4);
  await expect(contributors.locator(".contributor-names")).toHaveCount(0);
  // Writing most of the words names someone even when the timing was
  // mostly another person's.
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "lyssna",
        synced: true,
        instrumental: false,
        credits: [
          {
            user_id: "u1",
            username: "Timer",
            share: 64,
            text_share: 41,
            timing_share: 74,
            original: true,
          },
          {
            user_id: "u2",
            username: "Writer",
            share: 29,
            text_share: 59,
            timing_share: 18,
            original: false,
          },
        ],
        lines: [
          {
            text: "Only line",
            start_ms: 1000,
            end_ms: 3000,
            background: false,
            opposite: false,
            words: [],
            translation: "",
            romanization: "",
          },
        ],
      },
    });
  }, track.uri);
  await expect(contributors.locator(".contributor-names")).toHaveText(
    "Timer,Writer",
  );
  // 30% of the timing is enough to be named, and Apple Music's original sync
  // shows with its own picture and opens the song's page.
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "lyssna",
        synced: true,
        instrumental: false,
        song_id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
        credits: [
          {
            user_id: "u1",
            username: "Timer",
            share: 13,
            text_share: 0,
            timing_share: 30,
            original: false,
          },
          {
            username: "Apple Music",
            share: 87,
            text_share: 100,
            timing_share: 70,
            original: true,
            source: "apple_music",
          },
        ],
        lines: [
          {
            text: "Only line",
            start_ms: 1000,
            end_ms: 3000,
            background: false,
            opposite: false,
            words: [],
            translation: "",
            romanization: "",
          },
        ],
      },
    });
  }, track.uri);
  await expect(contributors.locator(".contributor-names")).toHaveText(
    "Apple Music,Timer",
  );
  await expect(credits.locator(".community-lead")).toHaveText(
    "Lyrics provided by: Apple Music",
  );
  const apple = contributors.locator(".contributor-avatar").first();
  await expect(apple).toHaveAttribute("aria-label", "Apple Music");
  await expect(apple.locator("img")).toHaveAttribute("src", /apple-music/);
  await apple.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (entry: any) => entry.command === "open_song_page",
          ).length,
      ),
    )
    .toBeGreaterThanOrEqual(2);
});

test("community credits show the Discord username looked up by ID", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = { ...test.answers, discord_username: "real_uploader" };
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  const show = (uploader: string) =>
    page.evaluate(
      ({ uri, uploader }) => {
        (window as any).__clientTest.emit({
          type: "lyrics",
          uri,
          lyrics: {
            source: "spicy_lyrics",
            synced: true,
            instrumental: false,
            attribution: {
              uploader: { id: uploader, username: "Display Name" },
              maker: { id: "2", username: "" },
            },
            lines: [
              {
                text: "Only line",
                start_ms: 1000,
                end_ms: 3000,
                background: false,
                opposite: false,
                words: [],
                translation: "",
                romanization: "",
              },
            ],
          },
        });
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms: 2000,
          observed_at: Date.now(),
          playing: false,
        });
      },
      { uri: track.uri, uploader },
    );
  await show("155149108183695360");
  const credits = page.locator(".lyrics-page .lyric-source.expanded");
  await expect(credits).toContainText("Uploaded by @real_uploader");
  // The people sit on their own line under the provider.
  const spicyLead = (await credits.locator(".community-lead").boundingBox())!;
  const spicyPeople = (await credits
    .locator(".community-people")
    .boundingBox())!;
  expect(spicyPeople.y).toBeGreaterThanOrEqual(
    spicyLead.y + spicyLead.height - 1,
  );
  // No name and no lookable ID falls back to the ID itself.
  await expect(credits).toContainText("Made by @2");
  const asked = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "discord_username")
      .map((entry: any) => entry.args.id),
  );
  expect(asked.length).toBeGreaterThan(0);
  expect(new Set(asked)).toEqual(new Set(["155149108183695360"]));
  // A failed lookup keeps the name the lyrics gave.
  await page.evaluate(() => {
    (window as any).__clientTest.answers.discord_username = null;
  });
  await show("155149108183695361");
  await expect(credits).toContainText("Uploaded by @Display Name");
  // Turning the option off shows the lyrics' own name.
  await page.evaluate(() => {
    (window as any).__clientTest.answers.discord_username = "real_uploader";
  });
  await show("155149108183695360");
  await expect(credits).toContainText("Uploaded by @real_uploader");
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, lyrics_discord_usernames: false },
      }),
    emptyState.settings,
  );
  await expect(credits).toContainText("Uploaded by @Display Name");
});

test("background-only vocals keep the main line anchored; long breaks show dots", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (
      text: string,
      start_ms: number,
      end_ms: number,
      background = false,
    ) => ({
      text,
      start_ms,
      end_ms,
      background,
      opposite: false,
      words: [],
      translation: "",
      romanization: "",
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "spicy_lyrics",
        synced: true,
        instrumental: false,
        attribution: {
          uploader: {
            id: "123456789012345678",
            username: "Uploader",
            url: "https://spicylyrics.org/uid/1",
          },
          maker: {
            id: "2",
            username: "! </Maker>",
            url: "https://spicylyrics.org/uid/2",
          },
        },
        lines: [
          line("Main line", 1000, 3000),
          line("Background echo", 1800, 6000, true),
          line("Next main line", 10000, 12000),
        ],
      },
    });
    (window as any).__clientTest.emit({
      type: "native_position",
      uri,
      position_ms: 2500,
      observed_at: Date.now(),
      playing: false,
    });
  }, track.uri);
  await expect(page.locator(".lyrics-page .lyric-line.active")).toHaveCount(2);
  // Wide lyrics start at 28% of their own viewport, independent of artwork.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const line = document
            .querySelector(".lyrics-page .lyric-line")!
            .getBoundingClientRect(),
          view = document
            .querySelector(".lyrics-page .lyric-scroll")!
            .getBoundingClientRect();
        return (line.top - view.top) / view.height;
      }),
    )
    .toBeCloseTo(0.28, 2);
  const leadTop = await page
    .locator(".lyrics-page .lyric-line")
    .first()
    .evaluate((element) => element.getBoundingClientRect().top);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 4000,
        observed_at: Date.now(),
        playing: false,
      }),
    track.uri,
  );
  await expect(page.locator(".lyrics-page .lyric-line.active")).toHaveText(
    "Background echo",
  );
  await expect(
    page.getByRole("status", { name: "Instrumental break" }),
  ).toHaveCount(0);
  expect(
    await page
      .locator(".lyrics-page .lyric-line")
      .first()
      .evaluate((element) => element.getBoundingClientRect().top),
  ).toBeCloseTo(leadTop, 0);
  expect(
    await page
      .locator(".lyrics-page .lyric-wait")
      .first()
      .evaluate((element) => element.getBoundingClientRect().height),
  ).toBe(0);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 6500,
        observed_at: Date.now(),
        playing: false,
      }),
    track.uri,
  );
  await expect(
    page.getByRole("status", { name: "Instrumental break" }),
  ).toBeVisible();
  const dots = page.locator(".lyrics-page .lyric-wait[aria-hidden='false'] i");
  await expect(dots).toHaveCount(3);
  for (const dot of await dots.all()) await expect(dot).toBeVisible();
  await expect(
    page.locator(".lyrics-page .lyric-source.expanded"),
  ).toContainText("Lyrics provided by: Spicy Lyrics");
  await expect(
    page.locator(".lyrics-page .lyric-source.expanded"),
  ).toContainText("Uploaded by @Uploader");
  await expect(
    page.locator(".lyrics-page .lyric-source.expanded"),
  ).toContainText("Made by @! </Maker>");
  const uploader = page
    .locator(".lyrics-page")
    .getByRole("button", { name: "@Uploader", exact: true });
  await expect(uploader).toBeVisible();
  await expect(uploader).toHaveCSS("cursor", "pointer");
  await expect(page.locator(".lyrics-album-name")).toHaveCount(0);
  expect(
    await page
      .locator(".lyrics-title")
      .evaluate((element) => getComputedStyle(element).textAlign),
  ).toBe("center");
});

test("lyrics wrap at narrow widths; countdown and unsung syllables follow song time", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (
      text: string,
      start_ms: number,
      end_ms: number,
      words: any[] = [],
    ) => ({
      text,
      start_ms,
      end_ms,
      words,
      background: false,
      opposite: false,
      translation: "",
      romanization: "",
    });
    const words = [
      { text: "Long", start_ms: 10000, end_ms: 11000 },
      {
        text: " multi-part-word-with-many-parts-and-a-long-ending",
        start_ms: 11000,
        end_ms: 12000,
      },
      {
        text: " and a whole phrase with spaces that must wrap when the panel is small",
        start_ms: 12000,
        end_ms: 14000,
      },
    ];
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Local TTML",
        synced: true,
        instrumental: false,
        lines: [
          line("Before", 0, 3000),
          line(words.map((word) => word.text).join(""), 10000, 14000, words),
        ],
      },
    });
    (window as any).__clientTest.emit({
      type: "native_position",
      uri,
      position_ms: 3500,
      observed_at: Date.now(),
      playing: false,
    });
  }, track.uri);
  const dots = page.locator(".lyric-wait i");
  await expect(dots).toHaveCount(3);
  const initial = await dots
    .first()
    .evaluate((element) => Number(getComputedStyle(element).opacity));
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 7500,
        observed_at: Date.now(),
        playing: false,
      }),
    track.uri,
  );
  await expect
    .poll(() =>
      dots
        .first()
        .evaluate((element) => Number(getComputedStyle(element).opacity)),
    )
    .toBeGreaterThan(initial);
  for (const width of [1000, 1440, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        page
          .locator(".lyric-line")
          .last()
          .evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(2);
  }
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 10001,
        observed_at: Date.now(),
        playing: false,
      }),
    track.uri,
  );
  // Unsung syllables carry no sung fill.
  expect(["", "-20%"]).toContain(
    await page
      .locator(".lyric-syllable")
      .last()
      .evaluate((element) =>
        element.style.getPropertyValue("--gradient-position"),
      ),
  );
  expect(
    await page
      .locator(".lyric-line.active")
      .evaluate((element) => getComputedStyle(element).transform),
  ).toBe("none");
});

test("simple lyrics mode fills words softly without scale or glow", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Simple lyrics mode" }).check();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "One two",
            start_ms: 1000,
            end_ms: 3000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "One", start_ms: 1000, end_ms: 1300 },
              { text: " two", start_ms: 1300, end_ms: 3000 },
            ],
          },
          {
            text: "Later",
            start_ms: 8000,
            end_ms: 9000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [{ text: "Later", start_ms: 8000, end_ms: 9000 }],
          },
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 1150,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  await expect(page.locator(".lyrics-display")).toHaveClass(/simple-lyrics/);
  const first = page.locator(".lyric-line.active .lyric-syllable").first();
  const style = (name: string) =>
    first.evaluate(
      (element, name) => (element as HTMLElement).style.getPropertyValue(name),
      name,
    );
  await expect.poll(() => style("--gradient-position")).toBe("10%");
  expect(await style("scale")).toBe("");
  expect(await style("--glow")).toBe("");
  await expect.poll(() => style("translate")).toMatch(/^0(px)? -0\.0\d+em$/);
  expect(
    await page
      .locator(".lyric-line")
      .last()
      .evaluate((element) => getComputedStyle(element).opacity),
  ).toBe("0.45");
});

test("a line-synced line fills top to bottom as it is sung", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const line = (text: string, start_ms: number, end_ms: number) => ({
    text,
    start_ms,
    end_ms,
    translation: "",
    romanization: "",
    background: false,
    opposite: false,
    words: [],
  });
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  await page.evaluate(
    ({ uri, lines }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri,
        lyrics: { source: "LRCLIB", synced: true, instrumental: false, lines },
      }),
    {
      uri: track.uri,
      lines: [line("First line", 1000, 3000), line("Second line", 3000, 5000)],
    },
  );
  await at(2000);
  const active = page.locator(".lyric-line.active");
  await expect(active).toHaveText("First line");
  await expect
    .poll(() =>
      active.evaluate((element) =>
        (element as HTMLElement).style.getPropertyValue("--line-wipe"),
      ),
    )
    .toBe("40.00%");
  expect(
    await active
      .locator(".lyric-plain")
      .evaluate((element) => getComputedStyle(element).backgroundImage),
  ).toContain("linear-gradient(rgba(255, 255, 255");
  await at(2900);
  const next = page.locator(".lyric-line", { hasText: "Second line" });
  await expect
    .poll(() =>
      next.evaluate((element) =>
        (element as HTMLElement).style.getPropertyValue("--line-wipe"),
      ),
    )
    .toBe("-20.00%");
});

test("a click on the playing song's seek bar seeks only to where it was clicked", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, true);
  // The player reports the song moving on, so the bar leaves the clicked
  // point as soon as the click lets go.
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const started = Date.now();
    setInterval(
      () =>
        host.emit({
          type: "native_position",
          uri: "spotify:track:0123456789abcdefghijkl",
          position_ms: 3000 + Date.now() - started,
          playing: true,
          observed_at: Date.now(),
          seeked: false,
        }),
      100,
    );
  });
  const bar = page.getByLabel("Seek position");
  const box = (await bar.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const seeks = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter(
        (call: any) =>
          call.command === "player" && call.args.request.command === "seek",
      )
      .map((call: any) => call.args.request.positionMs),
  );
  expect(seeks).toHaveLength(1);
  expect(seeks[0]).toBeGreaterThan(60_000);
});

test("seek drag released outside slider resumes the audio clock", async ({
  page,
}) => {
  await startClient(page);
  const slider = page.getByLabel("Seek position"),
    box = await slider.boundingBox();
  if (!box) throw Error("Missing seek slider");
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, box.y - 100);
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (call: any) =>
              call.command === "player" && call.args.request.command === "seek",
          ).length,
      ),
    )
    .toBeGreaterThan(0);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 62000,
        playing: false,
        observed_at: Date.now(),
        seeked: true,
      }),
    track.uri,
  );
  await expect(slider).toHaveValue("62000");
});
test("section headings name each section and its singers above its first line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "Test",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "First verse line",
              start_ms: 0,
              end_ms: 2000,
              words: [],
              background: false,
              opposite: false,
              section: "Verse 1",
              section_singer: "Kai West",
            },
            {
              text: "Second verse line",
              start_ms: 2000,
              end_ms: 4000,
              words: [],
              background: false,
              opposite: false,
            },
            {
              text: "Chorus line",
              start_ms: 4000,
              end_ms: 6000,
              words: [],
              background: false,
              opposite: true,
              section: "Chorus",
              section_singer: "Kai West, Kai West & Dante, Dante",
            },
            {
              text: "Bridge line",
              start_ms: 6000,
              end_ms: 8000,
              words: [],
              background: false,
              opposite: false,
              section: "Bridge",
            },
          ],
        },
      }),
    track.uri,
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  const headings = page.locator(".lyrics-page .lyric-section");
  await expect(headings).toHaveText([
    "Verse 1·Kai West",
    "Chorus·Kai West, Kai West & Dante, Dante",
    "Bridge",
  ]);
  await expect(headings.nth(1)).toHaveCSS("text-align", "right");
  const chorusVoices = headings.nth(1).locator(".lyric-section-voice");
  await expect(chorusVoices).toHaveText([
    "Kai West",
    "Kai West & Dante",
    "Dante",
  ]);
  await expect(chorusVoices.nth(0)).not.toHaveCSS("text-shadow", "none");
  await expect(chorusVoices.nth(1)).not.toHaveCSS("text-shadow", "none");
  await expect(chorusVoices.nth(2)).not.toHaveCSS("text-shadow", "none");
  const [heading, line] = await Promise.all([
    headings.first().boundingBox(),
    page.locator(".lyrics-page .lyric-line").first().boundingBox(),
  ]);
  expect(heading!.y + heading!.height).toBeLessThanOrEqual(line!.y + 1);
});

test("sung words and section singer names glow in each singer's colour", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate((uri) => {
    const api = (window as any).__clientTest;
    api.emit({
      type: "native_position",
      uri,
      position_ms: 4500,
      playing: false,
      observed_at: Date.now(),
      seeked: true,
    });
    api.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Test",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "We were running out of daylight",
            start_ms: 0,
            end_ms: 3000,
            words: [
              {
                start_ms: 0,
                end_ms: 3000,
                text: "We were running out of daylight",
              },
            ],
            background: false,
            opposite: false,
            section: "Chorus",
            section_singer: "Kai West, Kai West & Dante, Dante",
          },
          {
            text: "So we lit the whole sky up",
            start_ms: 3000,
            end_ms: 6000,
            words: [
              { start_ms: 3000, end_ms: 4400, text: "So we lit the whole" },
              {
                start_ms: 4600,
                end_ms: 6000,
                text: " sky up",
                sung_by: "third",
              },
            ],
            background: false,
            opposite: false,
            sung_by: "second",
          },
          {
            text: "Bridge line",
            start_ms: 6000,
            end_ms: 9000,
            words: [{ start_ms: 6000, end_ms: 9000, text: "Bridge line" }],
            background: false,
            opposite: false,
            section: "Bridge",
          },
        ],
      },
    });
  }, track.uri);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const lines = page.locator(".lyrics-page .lyric-line");
  await expect(lines.nth(1)).toHaveClass(/active/);
  await expect(lines.nth(1)).toHaveClass(/has-voice/);
  await expect(lines.nth(2)).not.toHaveClass(/has-voice/);

  const activeWords = lines.nth(1).locator(".lyric-syllable");
  await expect(activeWords.nth(0)).toHaveCSS(
    "transition-property",
    "text-shadow",
  );
  await expect(activeWords.nth(0)).toHaveCSS("transition-duration", "0.15s");
  await expect
    .poll(() =>
      activeWords.nth(0).evaluate((el) => getComputedStyle(el).filter),
    )
    .toMatch(/rgba\(199, 155, 255, 0\.[456]/);
  const unsungFilter = await activeWords
    .nth(1)
    .evaluate((el) => getComputedStyle(el).filter);
  expect(unsungFilter).toContain("rgba(255, 138, 92, 0)");
  expect(unsungFilter).not.toMatch(/rgba\(255, 138, 92, 0\.[1-9]/);
  expect(
    await activeWords
      .nth(1)
      .evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--voice-rgb").trim(),
      ),
  ).toBe("255 138 92");

  const pastFilter = await lines
    .nth(0)
    .locator(".lyric-syllable")
    .first()
    .evaluate((el) => getComputedStyle(el).filter);
  expect(pastFilter).not.toMatch(/rgba\(106, 184, 255, 0\.[1-9]/);

  // When the active line finishes, its voice glow fades linearly over 500ms
  // of song time, so a pause mid-fade holds it.
  const seekTo = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
          seeked: true,
        }),
      { uri: track.uri, position_ms },
    );
  const presence = () =>
    lines
      .nth(1)
      .locator(".lyric-main")
      .evaluate((el) =>
        Number.parseFloat(
          getComputedStyle(el).getPropertyValue("--voice-presence"),
        ),
      );
  await seekTo(6250);
  await expect(lines.nth(1)).not.toHaveClass(/active/);
  await expect(lines.nth(1)).toHaveClass(/voice-tail/);
  await expect.poll(presence).toBeCloseTo(0.5, 2);
  await page.waitForTimeout(300);
  expect(await presence()).toBeCloseTo(0.5, 2);
  await seekTo(6600);
  await expect.poll(presence).toBe(0);

  const headingVoices = page.locator(".lyrics-page .lyric-section-voice");
  await expect(headingVoices).toHaveCount(3);
  const shadows = await headingVoices.evaluateAll((nodes) =>
    nodes.map((node) => getComputedStyle(node).textShadow),
  );
  expect(shadows[0]).toContain("106, 184, 255");
  expect(shadows[1]).toContain("199, 155, 255");
  expect(shadows[2]).toContain("255, 138, 92");

  // Turning off Sections and singers in settings hides headings and singer glows.
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, lyrics_sections: false },
      }),
    emptyState.settings,
  );
  await expect(page.locator(".lyrics-page .lyric-section")).toHaveCount(0);
  await expect(lines.nth(0)).not.toHaveClass(/has-voice/);
  await expect(lines.nth(1)).not.toHaveClass(/has-voice/);
});

test("fullscreen moves lyrics right and Escape restores normal layout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "Test",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "Main vocal",
              start_ms: 0,
              end_ms: 2000,
              words: [],
              background: false,
              opposite: false,
            },
            {
              text: "Duet vocal",
              start_ms: 2000,
              end_ms: 4000,
              words: [],
              background: false,
              opposite: true,
            },
          ],
        },
      }),
    track.uri,
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyrics-page .lyric-line.opposite")).toHaveCSS(
    "text-align",
    "right",
  );
  const flow = page.locator(".lyrics-page .lyric-scroll"),
    before = (await flow.boundingBox())!.x;
  await page
    .getByTitle(/screen/i)
    .first()
    .click();
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  // The backend switches full screen, so a maximized window is not first
  // restored to its smaller size by the page.
  const windowCalls = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .map((c: any) => c.command)
      .filter((c: string) => /window/.test(c)),
  );
  expect(windowCalls).toContain("window_fullscreen");
  expect(windowCalls.join(" ")).not.toMatch(/unmaximize|set_fullscreen/);
  // Full screen shows only the lyrics page, with its own controls.
  await expect(page.locator(".topbar")).toBeHidden();
  await expect(page.locator("footer.player-bar")).toBeHidden();
  const controls = page.locator(".lyrics-fullscreen-controls");
  await expect(controls).toBeVisible();
  await controls.getByTitle("Next song", { exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request.command,
      ),
    )
    .toBe("next");
  await expect
    .poll(() =>
      flow.evaluate((element) => {
        const root = element.closest(".lyrics-page")!.getBoundingClientRect();
        const text = element.querySelector(".lyric-line")!;
        return (text.getBoundingClientRect().left - root.left) / root.width;
      }),
    )
    .toBeGreaterThan(0.5);
  await page.keyboard.press("Escape");
  await expect(page.locator(".application")).not.toHaveClass(/immersive/);
  await expect(page.locator(".topbar")).toBeVisible();
  await expect(controls).toBeHidden();
  await expect
    .poll(async () => Math.abs((await flow.boundingBox())!.x - before))
    .toBeLessThan(2);
});

test("song title resolves native album metadata before navigating", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate((track) => {
    const item = {
      ...track,
      album: { ...track.album, id: undefined, uri: undefined },
    };
    (window as any).__clientTest.emit({
      type: "playback",
      playback: {
        item,
        is_playing: false,
        progress_ms: 0,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna", is_active: true },
      },
      observed_at: Date.now(),
      changed: true,
    });
  }, track);
  await page
    .locator("footer")
    .getByRole("button", { name: track.name, exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.find(
            (call: any) => call.command === "resolve_album",
          )?.args.uri,
      ),
    )
    .toBe(track.uri);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "browse" &&
            call.args.key === "album:abcdefghijklmnopqrstuv",
        ),
      ),
    )
    .toBe(true);
});

// Explicit track with 30 synced lines; the first line starts at 10 s.
async function playLyricTrack(page: Page, playing = true) {
  await page.evaluate((playing) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "library",
      playlists: Array.from({ length: 12 }, (_, index) => ({
        id: `${index}123456789abcdefghijk`.slice(0, 22),
        name: [
          "Certified Jammers",
          "Songs to be synced",
          "MY FAV GD SONGS",
          "The Scientist",
          "PARANOID",
          "CHING CHONG",
        ][index % 6],
        images: [{ url: "https://artwork.example.test/cover.svg" }],
        owner: { id: "x", display_name: "Stormanzani" },
        collaborative: false,
      })),
    });
    host.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: playing,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "off",
        device: {
          name: "Lyssna (test)",
          id: "local-device",
          is_active: true,
        },
        item: {
          id: "0123456789abcdefghijkl",
          uri: "spotify:track:0123456789abcdefghijkl",
          name: "Come & Go (with Marshmello)",
          explicit: true,
          artists: [
            { id: "a", name: "Juice WRLD" },
            { id: "b", name: "Marshmello" },
          ],
          album: {
            id: "0123456789abcdefghijkl",
            name: "Album",
            images: [{ url: "https://artwork.example.test/cover.svg" }],
          },
          duration_ms: 180000,
          is_local: false,
        },
      },
    });
    host.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: Array.from({ length: 30 }, (_, index) => ({
          text: `I am just a lyric line number ${index + 1}`,
          start_ms: 10000 + index * 3000,
          end_ms: 13000 + index * 3000,
          translation: "",
          romanization: "",
          background: false,
          opposite: false,
          words: [],
        })),
      },
    });
  }, playing);
}
test("a small scroll resumes following while the current lyric stays on screen", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  const position = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) => {
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        });
      },
      { uri: track.uri, position_ms },
    );
  await position(40_500);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const display = page.locator(".lyrics-page .lyrics-display"),
    flow = display.locator(".lyric-scroll");
  await expect
    .poll(() => flow.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(100);
  await flow.hover();
  await page.mouse.wheel(0, 60);
  await expect(display).toHaveAttribute("data-following", "false");
  // Like Spicy Lyrics, following waits out the scroll cooldown first.
  await position(40_600);
  await expect(display).toHaveAttribute("data-following", "false");
  await page.waitForTimeout(800);
  await position(40_700);
  await expect(display).toHaveAttribute("data-following", "true");
});

test("lyric browsing stays put until the directional return button is clicked", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  const position = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) => {
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        });
      },
      { uri: track.uri, position_ms },
    );
  await position(40_500);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const display = page.locator(".lyrics-page .lyrics-display"),
    flow = display.locator(".lyric-scroll"),
    back = display.getByRole("button", { name: "Return to current lyric" });
  await expect
    .poll(() => flow.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(100);
  await expect
    .poll(() =>
      flow.evaluate((node) => {
        const view = node.getBoundingClientRect(),
          line = node
            .querySelector(".lyric-line.active")!
            .getBoundingClientRect();
        return Math.abs(
          line.top + line.height / 2 - view.top - view.height / 2,
        );
      }),
    )
    .toBeLessThan(3);
  await flow.hover();
  await page.mouse.wheel(0, 900);
  await expect(display).toHaveAttribute("data-following", "false");
  await page.waitForTimeout(500);
  const browsed = await flow.evaluate((node) => node.scrollTop);
  await page.waitForTimeout(3200);
  expect(
    Math.abs((await flow.evaluate((node) => node.scrollTop)) - browsed),
  ).toBeLessThan(2);
  await expect(back).toBeVisible();
  await expect(back.locator(".lucide-chevron-up")).toBeVisible();
  await back.screenshot({
    path: "target/diagnostics/lyrics-return-arrow.png",
    animations: "disabled",
  });
  await position(95_500);
  await expect(display).toHaveAttribute("data-following", "false");
  await expect(back.locator(".lucide-chevron-down")).toBeVisible();
  await back.click();
  await expect(display).toHaveAttribute("data-following", "true");
  await expect(back).toHaveCount(0);
  await expect
    .poll(() => flow.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(browsed + 100);
});

test("wide lyrics start above centre, centre playback and end above padded credits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await playLyricTrack(page, false);
  const position = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) => {
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        });
      },
      { uri: track.uri, position_ms },
    );
  await position(10_500);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const flow = page.locator(".lyrics-page .lyric-scroll");
  const anchor = (centre = false) =>
    flow.evaluate((node, centre) => {
      const view = node.getBoundingClientRect(),
        line = node
          .querySelector(".lyric-line.active")!
          .getBoundingClientRect();
      return (
        (line.top + (centre ? line.height / 2 : 0) - view.top) / view.height
      );
    }, centre);
  await expect.poll(() => anchor()).toBeCloseTo(0.28, 1);
  await position(40_500);
  await expect.poll(() => anchor(true)).toBeCloseTo(0.5, 2);
  await position(98_500);
  await expect
    .poll(() =>
      flow.evaluate((node) =>
        Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop),
      ),
    )
    .toBeLessThan(2);
  const ending = await flow.evaluate((node) => {
    const view = node.getBoundingClientRect(),
      source = node
        .querySelector(".lyric-end-credits .lyric-source")!
        .getBoundingClientRect(),
      last = node.querySelector(".lyric-line.active")!.getBoundingClientRect();
    return {
      gap: view.bottom - source.bottom,
      last: (last.top - view.top) / view.height,
    };
  });
  expect(ending.gap).toBeGreaterThanOrEqual(40);
  expect(ending.gap).toBeLessThanOrEqual(80);
  expect(ending.last).toBeGreaterThan(0.6);
  await page.screenshot({
    path: "target/diagnostics/lyrics-ending-spacing.png",
  });
});

test("backing vocals keep their smaller size and selected lyric font", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ uri, settings }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "settings",
        settings: { ...settings, lyric_font: "Arial" },
      });
      host.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "test",
          synced: true,
          instrumental: false,
          lines: [false, true].map((background) => ({
            text: background ? "Backing vocal" : "Lead vocal",
            start_ms: 0,
            end_ms: 60_000,
            background,
            opposite: false,
            words: [],
          })),
        },
      });
    },
    { uri: track.uri, settings: emptyState.settings },
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  for (const width of [1920, 1440, 1100]) {
    await page.setViewportSize({ width, height: 1080 });
    const styles = await page
      .locator(".lyrics-page .lyric-line")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return { size: parseFloat(style.fontSize), font: style.fontFamily };
        }),
      );
    expect(styles[1].size / styles[0].size).toBeGreaterThan(0.5);
    expect(styles[1].size / styles[0].size).toBeLessThan(0.7);
    expect(styles[1].font).toBe(styles[0].font);
    expect(styles[1].font).toContain("Arial");
  }
});

for (const route of [
  "liked",
  `playlist:${track.id}`,
  `album:${track.album.id}`,
]) {
  test(`song table headings line up with numbers and duration text in ${route.split(":")[0]}`, async ({
    page,
  }) => {
    await startClient(page, route);
    await page.evaluate(
      ({ route, track }) => {
        const host = (window as any).__clientTest;
        const generation = host.commands
          .filter(
            (entry: any) =>
              entry.command === "browse" && entry.args.key === route,
          )
          .at(-1).args.generation;
        host.emit({
          type: "browse_info",
          generation,
          info: {
            key: route,
            title: "Alignment test",
            subtitle: "",
            images: [],
            albums: [],
            album: route.startsWith("album:") ? track.album : undefined,
          },
        });
      },
      { route, track },
    );
    for (const width of [1920, 1200]) {
      await page.setViewportSize({ width, height: 1000 });
      const offsets = await page.locator(".track-table").evaluate((table) => {
        const center = (selector: string) => {
          const element = table.querySelector(selector)!;
          const range = document.createRange();
          range.selectNodeContents(element);
          const box = element.matches("svg")
            ? element.getBoundingClientRect()
            : range.getBoundingClientRect();
          return (box.left + box.right) / 2;
        };
        return {
          number: Math.abs(
            center(".track-table-head > span:first-child") -
              center(".track-number"),
          ),
          duration: Math.abs(
            center(".track-table-head svg") - center(".row-end > span"),
          ),
        };
      });
      expect(offsets.number).toBeLessThan(1);
      expect(offsets.duration).toBeLessThan(1);
    }
  });
}

test("Appearance pins the lyrics footer with Off, No Writers and Full modes", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "spicy_lyrics",
        synced: true,
        instrumental: false,
        songwriters: ["Writer One", "Writer Two"],
        attribution: { maker: { username: "TestMaker" } },
        lines: Array.from({ length: 30 }, (_, index) => ({
          text: `Footer lyric ${index + 1}`,
          start_ms: 10000 + index * 3000,
          end_ms: 13000 + index * 3000,
          words: [],
          background: false,
          opposite: false,
        })),
      },
    });
  }, track.uri);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const mode = async (value: string) => {
    await page.getByTitle("Lyssna settings", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
    // Settings reopen where they were left; pick Lyrics each time.
    await dialog.getByRole("tab", { name: "Lyrics", exact: true }).click();
    const select = dialog.getByLabel("Pinned Lyrics Footer", { exact: true });
    await expect(select.locator("option")).toHaveText([
      "Off",
      "No Writers",
      "Full",
    ]);
    await select.selectOption(value);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as any).__clientTest.commands
              .filter((entry: any) => entry.command === "save_settings")
              .at(-1)?.args.settings.lyrics_pinned_footer,
        ),
      )
      .toBe(value);
    await page.keyboard.press("Escape");
  };
  const display = page.locator(".lyrics-page .lyrics-display"),
    flow = display.locator(".lyric-scroll"),
    pinned = display.getByRole("region", { name: "Pinned lyrics footer" });
  await expect(pinned).toHaveCount(0);
  await mode("no_writers");
  await expect(pinned).toContainText("Lyrics provided by: Spicy Lyrics");
  await expect(pinned).toContainText("@TestMaker");
  await expect(pinned).not.toContainText("Written by");
  // Readable and clear of the bottom edge, like Spicy Lyrics' footer.
  const footer = await pinned.evaluate((node) => {
    const source = node.querySelector(".lyric-source")!;
    const text = source.getBoundingClientRect();
    const box = node.closest(".lyrics-display")!.getBoundingClientRect();
    return {
      size: parseFloat(getComputedStyle(source).fontSize),
      gap: box.bottom - text.bottom,
    };
  });
  expect(footer.size).toBeGreaterThanOrEqual(13);
  expect(footer.gap).toBeGreaterThanOrEqual(30);
  await expect(flow.locator(".lyric-end-credits")).toContainText(
    "Written by Writer One, Writer Two",
  );
  await expect(flow.locator(".lyric-source")).toHaveCount(0);
  const before = (await pinned.boundingBox())!;
  await flow.hover();
  await page.mouse.wheel(0, 1400);
  await expect(display).toHaveAttribute("data-following", "false");
  await flow.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  expect(Math.abs((await pinned.boundingBox())!.y - before.y)).toBeLessThan(1);
  const button = (await display
    .getByRole("button", { name: "Return to current lyric" })
    .boundingBox())!;
  expect(button.y + button.height).toBeLessThan(before.y);
  await mode("full");
  await expect(pinned).toContainText("Written by Writer One, Writer Two");
  await expect(pinned).toContainText("@TestMaker");
  await expect(flow.locator(".lyric-end-credits")).toHaveCount(0);
  // The lyrics font sets the writers line as well as the provider line.
  const fonts = await pinned.evaluate((node) => {
    (node as HTMLElement).style.setProperty(
      "--lyric-detail-font",
      '"Courier New"',
    );
    const family = (selector: string) =>
      getComputedStyle(node.querySelector(selector)!).fontFamily;
    return [family(".writer-credits"), family(".lyric-source")];
  });
  expect(fonts).toEqual(['"Courier New"', '"Courier New"']);
  await page.screenshot({ path: "target/diagnostics/pinned-lyrics-full.png" });
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 40_500,
        playing: false,
        observed_at: Date.now(),
      }),
    track.uri,
  );
  await display
    .getByRole("button", { name: "Return to current lyric" })
    .click();
  await expect
    .poll(() =>
      flow.evaluate((node) => {
        const box = node.getBoundingClientRect(),
          line = node
            .querySelector(".lyric-line.active")!
            .getBoundingClientRect();
        return Math.abs(line.top + line.height / 2 - box.top - box.height / 2);
      }),
    )
    .toBeLessThan(4);
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(pinned).toBeVisible();
  expect((await flow.boundingBox())!.height).toBeGreaterThan(100);
  await mode("off");
  await expect(pinned).toHaveCount(0);
  await expect(flow.locator(".lyric-end-credits")).toContainText("Writer One");
  await expect(flow.locator(".lyric-end-credits")).toContainText("@TestMaker");
});

test("stacked lyrics centre the active line in the lyric view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 760 });
  await startClient(page);
  await playLyricTrack(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "native_position",
      uri: "spotify:track:0123456789abcdefghijkl",
      position_ms: 31_500,
      playing: true,
      observed_at: Date.now(),
    }),
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  const offset = () =>
    page.evaluate(() => {
      const view = document
        .querySelector(".lyrics-page .lyric-scroll")!
        .getBoundingClientRect();
      const line = document
        .querySelector(".lyrics-page .lyric-line.active")!
        .getBoundingClientRect();
      return Math.abs(
        line.top + line.height / 2 - (view.top + view.height / 2),
      );
    });
  await expect.poll(offset, { timeout: 5_000 }).toBeLessThan(4);
});

test("explicit badges centre on the capitals beside them", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page);
  const offsets = await page.evaluate(() =>
    [...document.querySelectorAll(".explicit-badge")].map((badge) => {
      const link = badge.parentElement!.querySelector(".artist-link")!;
      const marker = document.createElement("span");
      marker.style.cssText =
        "display:inline-block;width:0;height:0;vertical-align:baseline";
      link.after(marker);
      const baseline = marker.getBoundingClientRect().top;
      marker.remove();
      const context = document.createElement("canvas").getContext("2d")!;
      context.font = getComputedStyle(link).font;
      const cap = context.measureText("H").actualBoundingBoxAscent;
      const box = badge.getBoundingClientRect();
      return Math.abs((box.top + box.bottom) / 2 - baseline + cap / 2);
    }),
  );
  expect(offsets.length).toBeGreaterThan(0);
  for (const offset of offsets) expect(offset).toBeLessThan(1);
  // Spotify's Now playing view leaves the badge out.
  await expect(page.locator(".now-artists")).toBeVisible();
  await expect(page.locator(".now-artists .explicit-badge")).toHaveCount(0);
});

test("DJ lyrics show the animated DJ rings and explain missing lyrics", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "narration", active: true }),
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  const lyrics = page.locator(".lyrics-page.dj-view");
  await expect(lyrics.locator(".dj-art")).toHaveCount(0);
  await expect(lyrics.locator(".dj-voice-ring")).toBeVisible();
  await expect(lyrics.locator(".ambience")).toHaveCount(1);
  await expect(lyrics).toContainText("Lyrics return when the next song starts");
  await expect(page.locator(".now-playing.dj-view .dj-art img")).toBeVisible();
});

test("DJ lyrics ring bends at its upper right with the DJ's voice", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = { ...test.answers, audio_levels: [0, 0, 0] };
    test.emit({ type: "narration", active: true });
    test.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 1000,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: null,
      },
    });
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  const lyrics = page.locator(".lyrics-page.dj-view");
  await expect(lyrics.getByRole("heading")).toHaveText("DJ is speaking…");
  const ring = lyrics.locator(".dj-voice-ring .ring");
  const box = () =>
    ring.evaluate((path) => {
      const { x, y, width, height } = (path as SVGPathElement).getBBox();
      return { left: x, bottom: y + height, right: x + width, top: y };
    });
  await expect.poll(async () => (await box()).right).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const quiet = await box();
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = { ...test.answers, audio_levels: [160, 255, 200] };
  });
  await expect
    .poll(async () => (await box()).right - quiet.right)
    .toBeGreaterThan(1);
  // Only the upper right moves; the left and bottom stay a still circle.
  const loud = await box();
  expect(Math.abs(loud.left - quiet.left)).toBeLessThan(0.1);
  expect(Math.abs(loud.bottom - quiet.bottom)).toBeLessThan(0.1);
  await expect(lyrics.locator(".dj-voice-ring .echo")).toHaveCount(2);
});

test("Now playing's header names the playlist the song plays from", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  const header = page.locator(".now-playing .section-heading h2");
  await expect(header).toHaveText("Now playing");
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 1000,
        shuffle_state: false,
        repeat_state: "off",
        context: "spotify:playlist:0123456789abcdefghijk",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: {
          id: "0123456789abcdefghijkl",
          uri: "spotify:track:0123456789abcdefghijkl",
          name: "Come & Go (with Marshmello)",
          artists: [{ id: "a", name: "Juice WRLD" }],
          album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
          duration_ms: 180000,
        },
      },
    });
  });
  await expect(header).toHaveText("Certified Jammers");
});

test("Now playing lyric dots stay inside the lyrics card", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page);
  const card = await page.locator(".lyric-preview").boundingBox();
  const dots = page.locator(
    ".lyric-preview .lyric-wait:not([aria-hidden=true]) i",
  );
  await expect(dots).toHaveCount(3);
  for (const dot of await dots.all()) {
    const box = (await dot.boundingBox())!;
    expect(box.x).toBeGreaterThan(card!.x + 8);
    expect(box.y).toBeGreaterThan(card!.y + 40);
  }
  expect(
    await page
      .locator(".lyric-preview .lyric-wait:not([aria-hidden=true])")
      .evaluate((row) => getComputedStyle(row).overflow),
  ).toBe("visible");
});

test("the Now playing card fades its top only once lyrics scroll", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  const scroller = page.locator(".lyric-preview .lyric-scroll");
  const fade = () =>
    scroller.evaluate((node) => ({
      top: node.scrollTop,
      mask: getComputedStyle(node).maskImage,
    }));
  const atTop = await fade();
  expect(atTop.top).toBe(0);
  expect(atTop.mask).toContain("min(0px");
  await scroller.evaluate((node) => {
    node.scrollTop = 120;
    node.dispatchEvent(new Event("scroll"));
  });
  await expect
    .poll(async () => (await fade()).mask)
    .toMatch(/min\((1[0-9]{2}|[1-9][0-9])px/);
});

test("the Now playing card keeps its top fade at the end of the lyrics", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  const scroller = page.locator(".lyric-preview .lyric-scroll");
  await scroller.evaluate((node) => {
    node.scrollTop = 120;
    node.dispatchEvent(new Event("scroll"));
    node.setAttribute("data-at-end", "true");
  });
  const mask = () =>
    scroller.evaluate((node) => getComputedStyle(node).maskImage);
  await expect
    .poll(mask)
    .toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\) 28px, .*rgb\(0, 0, 0\)\)$/);
  await expect(scroller).toHaveCSS("--lyric-end-alpha", "1");
});

test("ambience warps the animated cover while it plays", async ({ page }) => {
  const clip = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#c24775";
    context.fillRect(0, 0, 64, 64);
    const recorder = new MediaRecorder(canvas.captureStream(2));
    const parts: Blob[] = [];
    const blob = await new Promise<Blob>((resolve) => {
      recorder.ondataavailable = (event) => parts.push(event.data);
      recorder.onstop = () =>
        resolve(new Blob(parts, { type: recorder.mimeType }));
      recorder.start();
      setTimeout(() => recorder.stop(), 300);
    });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  await page.route("https://mvod.itunes.apple.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "video/webm",
      headers: { "access-control-allow-origin": "*" },
      body: Buffer.from(clip),
    }),
  );
  await page.addInitScript(() => {
    (window as any).__presetAnswers = {
      motion_cover: {
        avc: "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
        hevc: null,
      },
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  const ambience = page.locator(".now-playing > .ambience canvas");
  await expect(ambience).toHaveAttribute("data-source", "motion");

  await openSettings(page, "Appearance");
  await page.getByLabel("Animated covers").uncheck();
  await page.keyboard.press("Escape");
  await expect(ambience).not.toHaveAttribute("data-source", "motion");
});

test("animated covers play over the artwork by default and turn off", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__presetAnswers = {
      motion_cover: {
        avc: "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
        hevc: null,
      },
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  const lookups = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "motion_cover",
        ).length,
    );
  const video = page.locator(".now-playing .cover-motion");
  await expect(video).toHaveAttribute(
    "src",
    "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
  );

  await openSettings(page, "Appearance");
  const toggle = page.getByLabel("Animated covers");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await page.keyboard.press("Escape");
  await expect(video).toHaveCount(0);
  await expect(page.locator(".now-playing .now-artwork")).toBeVisible();

  await openSettings(page, "Appearance");
  await page.getByLabel("Animated covers").check();
  await page.keyboard.press("Escape");
  await expect(video).toHaveAttribute(
    "src",
    "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
  );
  const asked = await page.evaluate(
    () =>
      (window as any).__clientTest.commands.findLast(
        (entry: any) => entry.command === "motion_cover",
      ).args,
  );
  expect(asked.uri).toMatch(/^spotify:track:/);
  expect(asked).toHaveProperty("albumName");

  await page.locator(".album-link").first().click();
  await page.evaluate((track) => {
    const host = (window as any).__clientTest;
    const command = host.commands
      .filter((call: any) => call.command === "browse")
      .at(-1);
    host.emit({
      type: "browse_info",
      generation: command.args.generation,
      info: {
        key: command.args.key,
        title: "Test album",
        subtitle: "Test artist",
        images: track.album.images,
        albums: [],
      },
    });
  }, track);
  await expect(page.locator(".hero-cover .cover-motion")).toHaveAttribute(
    "src",
    "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
  );
  await page.getByRole("button", { name: "View cover" }).click();
  await expect(page.locator(".cover-viewer-art .cover-motion")).toHaveAttribute(
    "src",
    "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".cover-viewer")).toHaveCount(0);

  // Without a Canvas, the lyrics page plays the animated cover in its place.
  await showLyrics(page);
  await expect(page.locator(".lyrics-page")).toHaveClass(/canvas-lyrics/);
  await expect(page.locator(".lyrics-canvas-cover video")).toHaveAttribute(
    "src",
    "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
  );
  expect(await lookups()).toBe(1);
});

test("an instrumental song without a Canvas plays its animated cover centred on the lyrics page", async ({
  page,
}) => {
  const clip = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#c24775";
    context.fillRect(0, 0, 64, 64);
    const recorder = new MediaRecorder(canvas.captureStream(2));
    const parts: Blob[] = [];
    const blob = await new Promise<Blob>((resolve) => {
      recorder.ondataavailable = (event) => parts.push(event.data);
      recorder.onstop = () =>
        resolve(new Blob(parts, { type: recorder.mimeType }));
      recorder.start();
      setTimeout(() => recorder.stop(), 300);
    });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  await page.route("https://mvod.itunes.apple.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "video/webm",
      headers: { "access-control-allow-origin": "*" },
      body: Buffer.from(clip),
    }),
  );
  await page.addInitScript(() => {
    (window as any).__presetAnswers = {
      motion_cover: {
        avc: "https://mvod.itunes.apple.com/itunes-assets/a/avc.mp4",
        hevc: null,
      },
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  await showLyrics(page);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: { source: "lyssna", synced: true, instrumental: true, lines: [] },
    });
  }, "spotify:track:0123456789abcdefghijkl");
  const lyricsPage = page.locator(".lyrics-page");
  await expect(lyricsPage).toHaveClass(/\binstrumental\b/);
  await expect(lyricsPage).toHaveClass(/canvas-lyrics/);
  const video = lyricsPage.locator(".lyrics-canvas-cover video");
  await expect(video).toBeVisible();
  await expect(lyricsPage.locator(".lyrics-body")).toBeHidden();
  const area = (await lyricsPage.boundingBox())!;
  // The Canvas glides from beside the lyrics to the middle.
  await expect
    .poll(async () => {
      const box = (await video.boundingBox())!;
      return Math.abs(box.x + box.width / 2 - (area.x + area.width / 2));
    })
    .toBeLessThan(4);
  const box = (await video.boundingBox())!;
  await expect(lyricsPage.locator(".lyrics-instrumental-note")).toHaveText(
    "Instrumental",
  );
});

test("an animated cover asked for while Spotify connects arrives on retry", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let asked = 0;
    (window as any).__presetAnswers = {
      get motion_cover() {
        asked += 1;
        return asked === 1
          ? Promise.reject("Spotify is still connecting")
          : { avc: "https://mvod.itunes.apple.com/itunes-assets/b/avc.mp4" };
      },
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  await expect(page.locator(".now-playing .cover-motion")).toHaveAttribute(
    "src",
    "https://mvod.itunes.apple.com/itunes-assets/b/avc.mp4",
    { timeout: 10_000 },
  );
});

test("the lyrics ambience rebuilds after the GPU loses its canvas", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await startClient(page);
  await playLyricTrack(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await page.keyboard.press("Escape");
  await showLyrics(page);
  const layer = page.locator(".lyrics-page > .ambience .ambient-layer");
  await expect(layer).toHaveCount(1);
  await layer.evaluate((canvas: HTMLCanvasElement) => {
    (canvas as any).__old = true;
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    gl!.getExtension("WEBGL_lose_context")!.loseContext();
  });
  // A fresh canvas takes over, with a working context.
  await expect
    .poll(() =>
      layer.evaluate(
        (canvas: HTMLCanvasElement) =>
          !(canvas as any).__old &&
          !(
            canvas.getContext("webgl2") ?? canvas.getContext("webgl")
          )?.isContextLost(),
      ),
    )
    .toBe(true);
  expect(errors).toEqual([]);
});

test("Now playing retains the lyrics ambience with Liquid Glass enabled", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await page.keyboard.press("Escape");
  await openSettings(page, "Appearance");
  await page.getByRole("switch", { name: "Liquid Glass" }).check();
  await showLyrics(page);
  await expect(
    page.locator(".lyrics-page > .ambience .ambient-layer"),
  ).toHaveCount(1);
  await expect(
    page.locator(".now-playing > .ambience .ambient-layer"),
  ).toHaveCount(1);
  await expect(
    page.locator(".now-playing > .ambience .ambient-layer"),
  ).toBeVisible();
  await openSettings(page, "Appearance");
  await page.getByRole("switch", { name: "Liquid Glass" }).uncheck();
  await showLyrics(page);
  await expect(
    page.locator(".now-playing > .ambience .ambient-layer"),
  ).toHaveCount(1);
});

test("a 1440px laptop with Now playing open keeps side-by-side lyrics", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await expect(page.locator(".lyrics-page")).not.toHaveClass(/narrow/);
});

test("narrow Canvas lyrics stack the title above the lyrics", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1300, height: 820 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await emitCanvas(page);
  await expect(page.locator(".lyrics-page.narrow.canvas-lyrics")).toBeVisible();
  await expect(page.locator(".lyrics-canvas-cover video")).toBeVisible();
  const cover = (await page.locator(".lyrics-canvas-cover").boundingBox())!;
  expect(cover.width).toBeCloseTo(56, 0);
  const artists = (await page
    .locator(".lyrics-page .lyrics-artists")
    .boundingBox())!;
  const lyrics = (await page
    .locator(".lyrics-page .lyric-scroll")
    .boundingBox())!;
  expect(artists.y + artists.height).toBeLessThanOrEqual(lyrics.y + 1);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const view = document
            .querySelector(".lyrics-page .lyric-scroll")!
            .getBoundingClientRect();
          const line = document
            .querySelector(".lyrics-page .lyric-line.active")!
            .getBoundingClientRect();
          return Math.abs(
            line.top + line.height / 2 - (view.top + view.height / 2),
          );
        }),
      { timeout: 5_000 },
    )
    .toBeLessThan(4);
  await page.screenshot({ path: "target/diagnostics/canvas-narrow.png" });
});

test("compact lyrics centre the title and artists against cover and Canvas thumbnails", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Compact lyrics", { exact: true })
    .click();
  const alignment = () =>
    page.evaluate(() => {
      const root = document.querySelector(".lyrics-page")!;
      const cover = root
        .querySelector(".lyrics-album .cover")!
        .getBoundingClientRect();
      const title = root
        .querySelector(".lyrics-title")!
        .getBoundingClientRect();
      const artists = root
        .querySelector(".lyrics-artists")!
        .getBoundingClientRect();
      return Math.abs(
        (title.top + artists.bottom) / 2 - (cover.top + cover.bottom) / 2,
      );
    });
  await expect.poll(alignment).toBeLessThan(1);
  await emitCanvas(page);
  await expect(page.locator(".lyrics-canvas-cover video")).toBeVisible();
  await expect.poll(alignment).toBeLessThan(1);
});

test("long hyphenated words wrap at their hyphens", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const oh = Array.from({ length: 24 }, (_, index) => ({
      text: index === 23 ? "oh" : "oh-",
      start_ms: 3000 + index * 100,
      end_ms: 3100 + index * 100,
    }));
    const words = [
      { text: "Bringing ", start_ms: 1000, end_ms: 1500 },
      { text: "me ", start_ms: 1500, end_ms: 1800 },
      { text: "and ", start_ms: 1800, end_ms: 2500 },
      { text: "no-", start_ms: 2500, end_ms: 3000 },
      ...oh,
    ];
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: words.map((word) => word.text).join(""),
            start_ms: 1000,
            end_ms: 5500,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words,
          },
        ],
      },
    });
  }, track.uri);
  const line = page.locator(".lyrics-page .lyric-line").first();
  const syllables = line.locator(".lyric-syllable");
  await expect(syllables).toHaveCount(28);
  const tops = await syllables.evaluateAll((elements) =>
    elements.map((element) => Math.round(element.getBoundingClientRect().top)),
  );
  expect(Math.abs(tops[3] - tops[2])).toBeLessThan(4);
  expect(tops.at(-1)!).toBeGreaterThan(tops[3] + 10);
  await expect(line.locator(".lyric-syllable.joined-start")).toHaveText("no-");
  await expect(line.locator(".lyric-syllable.joined-end")).toHaveText("oh");
});

test("unsung split words keep their syllables together", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (start: number, words: [string, number, number][]) => ({
      text: words.map(([text]) => text).join(""),
      start_ms: start,
      end_ms: words.at(-1)![2],
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: words.map(([text, start_ms, end_ms]) => ({
        text,
        start_ms,
        end_ms,
      })),
    });
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          line(1000, [["Ladies", 1000, 1600]]),
          line(5000, [
            ["gen", 5000, 5300],
            ["tle", 5300, 5600],
            ["men", 5600, 6600],
          ]),
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 1200,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const pieces = page.locator(".lyrics-page .lyric-line").nth(1);
  await expect(pieces.locator(".lyric-syllable")).toHaveCount(3);
  const boxes = await pieces
    .locator(".lyric-syllable")
    .evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().toJSON()),
    );
  // Each piece rests small about its own joint, so joints open a pixel at
  // most, and every piece rests at the same size and baseline.
  for (let index = 1; index < boxes.length; index++)
    expect(Math.abs(boxes[index].left - boxes[index - 1].right)).toBeLessThan(
      1.5,
    );
  const glyphs = await pieces
    .locator(".lyric-syllable")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return [box.height, box.bottom];
      }),
    );
  for (const [height, bottom] of glyphs) {
    expect(Math.abs(height - glyphs[0][0])).toBeLessThan(0.05);
    expect(Math.abs(bottom - glyphs[0][1])).toBeLessThan(0.05);
  }
  // Lines not yet reached rest at the size the animator holds unsung words
  // at. A split first word turns on its joint, as it does once the line
  // plays, so it sits a few pixels in from the margin both before and after.
  const lefts = await page
    .locator(".lyrics-page .lyric-line .lyric-main")
    .evaluateAll((elements) =>
      elements.map(
        (element) =>
          element.querySelector(".lyric-syllable")!.getBoundingClientRect()
            .left,
      ),
    );
  expect(Math.abs(lefts[0] - lefts[1])).toBeLessThan(4);
  // While the word is sung, one piece pops as the next rests small; no seam
  // opens between them.
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 5150,
        playing: false,
        observed_at: Date.now(),
      }),
    track.uri,
  );
  await expect(pieces).toHaveClass(/active/);
  await page.waitForTimeout(400);
  const sung = await pieces
    .locator(".lyric-syllable")
    .evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().toJSON()),
    );
  for (let index = 1; index < sung.length; index++)
    expect(Math.abs(sung[index].left - sung[index - 1].right)).toBeLessThan(
      1.5,
    );
});

test("restarting a song slides lyrics back to the start instead of crawling", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from(
      '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0s" end="2s">Test</p></div></body></tt>',
    ),
  });
  await expect(page.locator(".lyrics-page .lyric-line")).toHaveCount(80);
  const seek = (position: number) =>
    page.evaluate(
      ({ uri, position }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms: position,
          playing: false,
          seeked: true,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position },
    );
  const scrollTop = () =>
    page
      .locator(".lyrics-page .lyric-scroll")
      .evaluate((element) => element.scrollTop);
  await seek(150_500);
  await expect.poll(scrollTop).toBeGreaterThan(1000);
  await page.waitForTimeout(1500);
  await seek(500);
  await expect(page.locator(".lyrics-page .lyric-line.active")).toHaveText(
    "Test lyric line 1",
  );
  // It slides rather than snapping, and arrives within the short glide.
  const before = await scrollTop();
  await page.waitForTimeout(250);
  const midway = await scrollTop();
  expect(midway).toBeGreaterThan(50);
  expect(midway).toBeLessThan(before);
  await expect.poll(scrollTop, { timeout: 900 }).toBeLessThan(50);
});

test("clicking a lyric seeks once and leaves Space for play and pause", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from(
      '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0s" end="2s">Test</p></div></body></tt>',
    ),
  });
  const requests = () =>
    page.evaluate((): string[] =>
      (window as any).__clientTest.commands
        .filter((call: any) => call.command === "player")
        .map((call: any) => call.args.request.command),
    );
  await page.locator(".lyrics-page .lyric-line").nth(3).click();
  await expect.poll(requests).toContain("seek");
  const seeks = (await requests()).filter((name) => name === "seek").length;
  expect(
    await page.evaluate(() =>
      document.activeElement?.classList.contains("lyric-line"),
    ),
  ).toBe(false);
  await page.keyboard.press("Space");
  await expect
    .poll(async () => (await requests()).at(-1))
    .toMatch(/^(play|pause)$/);
  expect((await requests()).filter((name) => name === "seek")).toHaveLength(
    seeks,
  );
});

test("taskbar and media keys drive playback and see what is playing", async ({
  page,
}) => {
  await startClient(page);
  const commands = () =>
    page.evaluate((): { command: string; args: any }[] =>
      (window as any).__clientTest.commands.map((call: any) => ({
        command: call.command,
        args: call.args,
      })),
    );
  await expect
    .poll(async () =>
      (await commands())
        .filter((call) => call.command === "media_state")
        .map((call) => call.args.state.title),
    )
    .toContain("Timing test");
  const press = (action: string, position_ms?: number) =>
    page.evaluate(
      ({ action, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "media_control",
          action,
          position_ms,
        }),
      { action, position_ms },
    );
  const requests = async () =>
    (await commands())
      .filter((call) => call.command === "player")
      .map((call) => call.args.request);
  await press("next");
  await expect
    .poll(async () => (await requests()).at(-1)?.command)
    .toBe("next");
  await press("toggle");
  await expect
    .poll(async () => (await requests()).at(-1)?.command)
    .toMatch(/^(play|pause)$/);
  await press("seek", 42_000);
  await expect
    .poll(async () => (await requests()).at(-1))
    .toMatchObject({
      command: "seek",
      positionMs: 42_000,
    });
});

test("home quick tiles keep small square covers with a centred heart", async ({
  page,
}) => {
  await startClient(page, "home");
  const layout = await page.locator(".home-quick-links").evaluate((root) => {
    const box = (selector: string) =>
      root.querySelector(selector)!.getBoundingClientRect();
    const tiles = [...root.querySelectorAll(".quick-tile")].map(
      (tile) => tile.getBoundingClientRect().height,
    );
    const cover = box(".liked-cover"),
      heart = box(".liked-cover svg"),
      dj = box(".dj-cover");
    return {
      tiles,
      dj: [dj.width, dj.height],
      offset: [
        heart.left + heart.width / 2 - (cover.left + cover.width / 2),
        heart.top + heart.height / 2 - (cover.top + cover.height / 2),
      ],
    };
  });
  for (const height of layout.tiles) expect(height).toBeCloseTo(72, 0);
  expect(layout.dj).toEqual([72, 72]);
  for (const offset of layout.offset) expect(Math.abs(offset)).toBeLessThan(1);
});

test("the queue opens in the right panel in place of Now playing", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate((track) => {
    (window as any).__clientTest.emit({
      type: "playing_details",
      uri: track.uri,
      details: {
        artists: track.artists,
        queue: [
          { ...track, uri: "spotify:track:upnext", name: "Up next song" },
        ],
      },
    });
  }, track);
  // Let the page finish loading its rows (the mock serves three pages) so
  // the count below cannot race the last page.
  await expect(page.locator(".track-row")).toHaveCount(150);
  const rows = await page.locator(".track-row").count();
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  const panel = page.locator(".queue-panel");
  await expect(panel).toBeVisible();
  await expect(page.locator(".now-playing:not(.queue-panel)")).toHaveCount(0);
  await expect(panel).toContainText("Up next song");
  await expect(panel).toContainText("Timing test");
  // The main area keeps its page.
  await expect(page.locator(".track-row")).toHaveCount(rows);
  await panel.getByText("Up next song").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((call: any) => call.command === "player")
            .at(-1)?.args.request.uri,
      ),
    )
    .toBe("spotify:track:upnext");
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".now-playing")).toBeVisible();
});

test("the app dims while a creator profile sheet is open", async ({ page }) => {
  await startClient(page);
  const emit = (open: boolean) =>
    page.evaluate(
      (open) =>
        (window as any).__clientTest.emit({ type: "creator_profile", open }),
      open,
    );
  await emit(true);
  await expect(page.locator(".creator-profile-dim")).toBeVisible();
  await emit(false);
  await expect(page.locator(".creator-profile-dim")).toHaveCount(0);
});

test("a left click anywhere outside the song menu closes it", async ({
  page,
}) => {
  await startClient(page);
  for (const outside of [".player-bar", ".track-row >> nth=5"]) {
    await page
      .locator(".track-row .track-name")
      .first()
      .click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    const box = (await page.locator(outside).boundingBox())!;
    await page.mouse.click(box.x + 8, box.y + box.height / 2);
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
});

test("profiles follow Spotify's layout and open people, artists and playlists", async ({
  page,
}) => {
  await startClient(page);
  const item = (kind: string, id: string, name: string, subtitle: string) => ({
    uri: `spotify:${kind}:${id}`,
    route: `${kind}:${id}`,
    name,
    subtitle,
    images: [{ url: "https://artwork.example.test/cover.svg" }],
    kind,
    playable: kind !== "user",
    format: "",
  });
  const make = item;
  const profiles = {
    "test-user": {
      id: "test-user",
      name: "Test Listener",
      images: [{ url: "https://artwork.example.test/cover.svg" }],
      public_playlists: 1,
      followers: 1,
      following: 2,
      is_current_user: true,
      sections: [
        {
          uri: "spotify:user:test-user:top-artists",
          title: "Top artists this month",
          subtitle: "Only visible to you",
          items: [
            make("artist", "0123456789abcdefghijkl", "Top Artist", "Artist"),
          ],
        },
        {
          uri: "spotify:user:test-user:playlists",
          title: "Public Playlists",
          subtitle: "",
          items: [
            make(
              "playlist",
              "1123456789abcdefghijkl",
              "Road Trip",
              "By Test Listener",
            ),
          ],
        },
        {
          uri: "spotify:user:test-user:followers",
          title: "Followers",
          subtitle: "",
          items: [make("user", "friend", "Friend", "Profile")],
        },
      ],
    },
    friend: {
      id: "friend",
      name: "Friend",
      images: [],
      public_playlists: 0,
      followers: 3,
      following: 0,
      is_current_user: false,
      is_following: false,
      allow_follows: true,
      sections: [],
    },
  };
  await page.evaluate((profiles) => {
    (window as any).__clientTest.userProfiles = profiles;
  }, profiles);
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Profile" }).click();
  const hero = page.locator(".profile-hero");
  await expect(hero.locator("h1")).toHaveText("Test Listener");
  await expect(hero.locator(".profile-counts > *")).toHaveText([
    "1 Public Playlist",
    "1 Follower",
    "2 Following",
  ]);
  const top = page.locator('section[aria-label="Top artists this month"]');
  await expect(top.locator(".home-shelf-note")).toHaveText(
    "Only visible to you",
  );
  await expect(top.locator(".home-card.artist-card")).toHaveCount(1);
  await expect(
    page.locator('section[aria-label="Public Playlists"] .home-card'),
  ).toContainText("By Test Listener");
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.screenshot({ path: "target/diagnostics/profile-page.png" });
  await page
    .locator('section[aria-label="Followers"]')
    .getByRole("button", { name: "Show all", exact: true })
    .click();
  await expect(page.locator(".profile-section-page h1")).toHaveText(
    "Followers",
  );
  await expect(page.locator(".profile-hero")).toHaveCount(0);
  await expect(page.locator(".profile-section-page .home-card")).toHaveCount(1);
  await page.getByTitle("Go back", { exact: true }).click();
  await expect(hero.locator("h1")).toHaveText("Test Listener");
  const friend = page.locator('section[aria-label="Followers"] .home-card');
  await expect(friend).toHaveClass(/artist-card/);
  await expect(friend.locator(".home-card-play")).toBeDisabled();
  await friend.getByRole("button", { name: "Friend", exact: true }).click();
  await expect(hero.locator("h1")).toHaveText("Friend");
  await expect(page.locator(".profile-empty")).toHaveText(
    "This profile has nothing public yet.",
  );
  const actions = page.locator(".profile-actions");
  await actions.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(
    actions.getByRole("button", { name: "Following", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(hero.locator(".profile-counts > *").nth(1)).toHaveText(
    "4 Followers",
  );
  const followCall = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "follow_user")
      .at(-1),
  );
  expect(followCall.args).toEqual({ user: "friend", follow: true });
  await page.getByTitle("Go back", { exact: true }).click();
  await expect(hero.locator("h1")).toHaveText("Test Listener");
  await page
    .locator('section[aria-label="Top artists this month"]')
    .getByRole("button", { name: "Top Artist", exact: true })
    .click();
  const browse = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1),
  );
  expect(browse.args.key).toBe("artist:0123456789abcdefghijkl");
  await expect(page.locator(".profile-hero")).toHaveCount(0);
});

test("Add to playlist lists playlists holding the song first and asks before adding it again", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = {
      ...test.answers,
      playlists_holding: ["4123456789abcdefghijkm"],
    };
    test.emit({
      type: "library",
      playlists: [
        {
          id: "4123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
        {
          id: "4123456789abcdefghijkm",
          name: "Gym",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    });
  });
  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to playlist" }).hover();
  const flyout = page.getByRole("menu", { name: "Add to playlist" });
  const items = flyout.locator(".playlist-flyout-list > button");
  await expect(items.first()).toContainText("Gym");
  await expect(items.first().getByLabel("Already added")).toBeVisible();
  await expect(items.nth(1).getByLabel("Already added")).toHaveCount(0);

  await items.first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("is already in Gym");
  await dialog.getByRole("button", { name: "Add anyway" }).click();
  await expect(dialog).toHaveCount(0);
  const added = await page.evaluate(() =>
    (window as any).__clientTest.commands.filter(
      ({ command }: { command: string }) => command === "add_tracks",
    ),
  );
  expect(added).toHaveLength(1);
  expect(added[0].args.again).toBe(true);
  expect(added[0].args.playlist.name).toBe("Gym");

  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to playlist" }).hover();
  await flyout
    .locator(".playlist-flyout-list > button", { hasText: "Road trip" })
    .click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("a playlist page's more options button opens its menu", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library",
      playlists: [
        {
          id: "4123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    }),
  );
  await page.locator(".library-item", { hasText: "Road trip" }).first().click();
  await expect(page.locator(".track-row").first()).toBeVisible();
  const more = page.locator(".browse-actions").getByTitle("More options", {
    exact: true,
  });
  await more.click();
  const menu = page.getByRole("menu", { name: "playlist actions" });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Edit details" }),
  ).toBeVisible();
  // Privacy was read as the page opened, so it shows with the menu.
  await expect(
    menu.getByRole("menuitem", { name: "Make private" }),
  ).toBeVisible({ timeout: 100 });
  const button = (await more.boundingBox())!;
  const box = (await menu.boundingBox())!;
  expect(box.y).toBeGreaterThan(button.y + button.height);
  expect(Math.abs(box.x - button.x)).toBeLessThan(4);
});

test("your playlist's menu makes it private and takes it off your profile", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library",
      playlists: [
        {
          id: "4123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    }),
  );
  const item = page.locator(".library-item", { hasText: "Road trip" }).first();
  const menu = page.getByRole("menu", { name: "playlist actions" });
  await item.click({ button: "right" });
  await expect(
    menu.getByRole("menuitem", { name: "Remove from profile" }),
  ).toBeVisible();
  await menu.getByRole("menuitem", { name: "Make private" }).click();
  await expect(page.getByText("The playlist is private.")).toBeVisible();
  await item.click({ button: "right" });
  await expect(
    menu.getByRole("menuitem", { name: "Make public" }),
  ).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /profile/ })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Make public" }).click();
  await item.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Add to profile" }).click();
  const last = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "set_playlist_on_profile")
      .at(-1),
  );
  expect(last.args).toEqual({ id: "4123456789abcdefghijkl", shown: true });
});

test("Spotify+ copy actions, folder choice and contributor credits", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("https://github.com/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"/>',
    }),
  );
  await startClient(page);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  // Song menu: copy name and ID.
  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy song & artist name" }).click();
  await expect.poll(clipboard).toBe("Song 1 - Test artist");
  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy embed code" }).click();
  await expect.poll(clipboard).toContain("open.spotify.com/embed/track/");
  // The hide-menu toggles are gone; folder choice lives under Your Library.
  await openSettings(page, "Library");
  await expect(page.getByText("Hide Profile in the profile menu")).toHaveCount(
    0,
  );
  await expect(
    page
      .locator(".lyrics-settings-section", { hasText: "Your Library" })
      .getByText("Add to playlist folders"),
  ).toBeVisible();
  // Advanced has a Credits row that opens them, as in Lyssna Lyrics.
  await page.getByRole("tab", { name: "Advanced", exact: true }).click();
  await page
    .locator(".lyrics-settings-section", { hasText: "Credits" })
    .getByRole("button", { name: "View" })
    .click();
  await expect(page.locator(".lyrics-settings .credit-person")).toHaveCount(6);
  await page.getByRole("tab", { name: "General", exact: true }).click();
  // Credits list the creator first, with GitHub avatars.
  await page.locator(".settings-build-trigger").click();
  await page.getByRole("button", { name: /About and credits/ }).click();
  const people = page.locator(".lyrics-settings .credit-person");
  await expect(people).toHaveCount(6);
  await expect(people.first()).toContainText("Arashii");
  await expect(people.first().locator("img")).toHaveAttribute(
    "src",
    "https://github.com/Stormanzanii.png?size=96",
  );
  await people.first().click();
  const link = await page.evaluate(
    () =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "open_link")
        .at(-1)?.args.url,
  );
  expect(link).toBe("https://github.com/Stormanzanii");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Profile" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Settings" })).toBeVisible();
});

test("song and playlist menus fit when opened, moved and resized", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 720 });
  await startClient(page);
  const fits = async (menu: Locator) => {
    await expect(menu).toBeVisible();
    await expect
      .poll(() =>
        menu.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return Math.min(
            box.top,
            box.left,
            window.innerWidth - box.right,
            window.innerHeight - box.bottom,
          );
        }),
      )
      .toBeGreaterThanOrEqual(7.5);
    await expect(menu.getByRole("menuitem").last()).toBeInViewport();
  };
  const openAt = (target: Locator, x: number, y: number) =>
    target.evaluate(
      (element, position) =>
        element.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: position.x,
            clientY: position.y,
          }),
        ),
      { x, y },
    );
  const title = page.locator(".player-song .song-title");
  const songs = page.getByRole("menu", { name: "Song actions" });
  await title.click({ button: "right" });
  await fits(songs);
  // Reposition an already-open menu without remounting it.
  await openAt(title, 1390, 710);
  await fits(songs);
  await page.setViewportSize({ width: 900, height: 600 });
  await fits(songs);
  await page.keyboard.press("Escape");

  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "library",
      playlists: [
        {
          id: "5123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    });
    host.emit({
      type: "library_folders",
      folders: [{ id: "gym", name: "Gym", parents: [] }],
    });
  });
  const playlist = page.locator(".library-row", { hasText: "Road trip" });
  await openAt(playlist, 890, 590);
  const playlists = page.getByRole("menu", { name: "playlist actions" });
  await fits(playlists);
  await openAt(playlist, 40, 40);
  await fits(playlists);
  await expect
    .poll(() =>
      playlists.evaluate((element) => element.getBoundingClientRect().top),
    )
    .toBe(40);
  await page.keyboard.press("Escape");
  await expect(playlists).toHaveCount(0);
});

test("the avatar menu opens settings, profile and grouped recents", async ({
  page,
}) => {
  await startClient(page);
  const menu = () =>
    page.getByRole("button", { name: "Account menu", exact: true });
  await menu().click();
  await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Account" })).toHaveCount(0);

  await menu().click();
  await page.getByRole("menuitem", { name: "Profile" }).click();
  await expect(page.locator(".profile-hero .eyebrow")).toHaveText("Profile");

  await menu().click();
  await page.getByRole("menuitem", { name: "Recents" }).click();
  const request = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1),
  );
  expect(request.args.key).toBe("recent");
  await page.evaluate((generation) => {
    const now = Date.now();
    const base = {
      artists: [{ id: "artistartistartistarti", name: "Artist" }],
      album: { name: "Record", images: [] },
      duration_ms: 1000,
      is_local: false,
    };
    (window as any).__clientTest.emit({
      type: "tracks",
      key: "recent",
      generation,
      offset: 0,
      more: false,
      tracks: [
        {
          ...base,
          uri: "spotify:track:one",
          name: "One",
          added_at: new Date(now - 60_000).toISOString(),
          played_context: "spotify:album:abcdefghijklmnopqrstuv",
        },
        {
          ...base,
          uri: "spotify:track:two",
          name: "Two",
          added_at: new Date(now - 120_000).toISOString(),
          played_context: "spotify:album:abcdefghijklmnopqrstuv",
        },
      ],
    });
  }, request.args.generation);
  await expect(page.locator(".recents-day h2").first()).toHaveText("Today");
  await expect(page.locator(".recents-group")).toHaveCount(1);
  await expect(page.locator(".recents-group")).toContainText("2 songs played");
  await page.getByTitle("Show songs").click();
  await expect(page.locator(".recents-tracks li")).toHaveCount(2);
});

test("Liquid Glass refracts the lyrics toolbar, profile menu and right-click menus", async ({
  page,
}) => {
  await startClient(page);
  await expect(page.locator("#glass-refraction")).toHaveCount(0);
  await openSettings(page, "Appearance");
  await expect(page.getByRole("switch", { name: "Refraction" })).toHaveCount(0);
  await page.getByRole("switch", { name: "Liquid Glass" }).check();
  await expect(page.locator("#glass-refraction")).toHaveCount(1);
  const backdrop = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => getComputedStyle(node).backdropFilter);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  expect(await backdrop(".profile-menu")).toContain("glass-refraction");
  await page.keyboard.press("Escape");
  // Right-click menus refract too.
  await page
    .locator(".track-row .track-name")
    .first()
    .click({ button: "right" });
  expect(await backdrop(".song-menu")).toContain("glass-refraction");
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  expect(await backdrop(".lyrics-toolbar")).toContain("glass-refraction");
  expect(await backdrop(".library-panel")).not.toContain("glass-refraction");
  expect(
    await page
      .locator(".search-box")
      .evaluate((node) => getComputedStyle(node, "::before").backdropFilter),
  ).not.toContain("glass-refraction");
});

test("Liquid Glass is off by default and toggles from Settings", async ({
  page,
}) => {
  await startClient(page);
  await expect(page.locator(".application")).not.toHaveClass(/liquid-glass/);
  await openSettings(page, "Appearance");
  await page.getByRole("switch", { name: "Liquid Glass" }).check();
  await expect(page.locator(".application")).toHaveClass(/liquid-glass/);
  await expect(page.locator(".glass-backdrop")).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings.liquid_glass,
      ),
    )
    .toBe(true);
  await page.getByLabel("Search settings").fill("liquid glass");
  await expect(page.locator(".setting-row")).toHaveCount(1);
  await page.getByLabel("Search settings").fill("zzzz");
  await expect(page.locator(".lyrics-settings-empty")).toBeVisible();
});

test("Space Gravity waiting dots share the normal countdown and drift with words", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (text: string, start_ms: number, end_ms: number) => ({
      text,
      start_ms,
      end_ms,
      words: [{ text, start_ms, end_ms }],
      background: false,
      opposite: false,
      translation: "",
      romanization: "",
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [line("Before", 0, 1000), line("After", 10000, 12000)],
      },
    });
  }, track.uri);
  const position = async (position_ms: number, playing = false) =>
    page.evaluate(
      async ({ uri, position_ms, playing }) => {
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing,
          observed_at: Date.now(),
        });
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      },
      { uri: track.uri, position_ms, playing },
    );
  const dots = () =>
    page
      .locator(".lyrics-page .lyric-wait:not([aria-hidden=true]) i")
      .evaluateAll((nodes) =>
        nodes.map((node) => ({
          opacity: getComputedStyle(node).opacity,
          transform: getComputedStyle(node).transform,
        })),
      );
  const normal = new Map<number, Awaited<ReturnType<typeof dots>>>();
  for (const time of [2000, 6500, 9500]) {
    await position(time);
    normal.set(time, await dots());
  }
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await showLyrics(page);
  const waiting = page.locator(".gravity-wait");
  await expect(waiting.locator("i")).toHaveCount(3);
  for (const [time, expected] of normal) {
    await position(time);
    await expect.poll(dots).toEqual(expected);
  }
  await position(6500, true);
  const sample = () =>
    waiting.evaluate((node) => (node as HTMLElement).style.transform);
  await expect.poll(sample).toContain("translate3d");
  const samples = [await sample()];
  for (let index = 0; index < 3; index += 1) {
    await page.waitForTimeout(250);
    samples.push(await sample());
  }
  expect(new Set(samples).size).toBeGreaterThan(2);
  await position(10000);
  await expect(waiting).toHaveCount(0);
  await position(6500);
  await expect(waiting.locator("i")).toHaveCount(3);
  await expect.poll(dots).toEqual(normal.get(6500));
  await expect.poll(sample).toContain("translate3d");
});

test("Space Gravity shares normal syllable joins and held-letter timing", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Hello na-na-na",
            start_ms: 1000,
            end_ms: 5700,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "Hel", start_ms: 1000, end_ms: 1300 },
              { text: "lo", start_ms: 1300, end_ms: 3300 },
              { text: " na-na-na", start_ms: 3300, end_ms: 5700 },
            ],
          },
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 3500,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const letters = page.locator(".lyrics-page .lyric-letter");
  await expect(letters).toHaveCount(10);
  const fills = () =>
    letters.evaluateAll((nodes) =>
      nodes.map((node) =>
        (node as HTMLElement).style.getPropertyValue("--gradient-position"),
      ),
    );
  await expect.poll(async () => (await fills()).every(Boolean)).toBe(true);
  const position = async (position_ms: number) =>
    page.evaluate(
      async ({ uri, position_ms }) => {
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        });
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      },
      { uri: track.uri, position_ms },
    );
  const normalFills = new Map<number, string[]>();
  for (const time of [1200, 3500, 4900]) {
    await position(time);
    normalFills.set(time, await fills());
  }
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await showLyrics(page);
  await expect(page.locator(".gravity-word")).toHaveCount(4);
  await expect(letters).toHaveCount(10);
  for (const [time, expected] of normalFills) {
    await position(time);
    await expect.poll(fills).toEqual(expected);
  }
  // The sung line shows at full strength, as in the fork; its fill marks
  // the sung words.
  await expect
    .poll(() =>
      page
        .locator(".gravity-word.current")
        .first()
        .evaluate((node) => Number(getComputedStyle(node).opacity)),
    )
    .toBeCloseTo(1, 2);
  await expect(page.locator(".gravity-word .joined-start")).toHaveText("Hel");
  await expect(page.locator(".gravity-word .joined-end")).toHaveText("lo");
  await expect
    .poll(() =>
      letters
        .nth(2)
        .evaluate((node) =>
          (node as HTMLElement).style.getPropertyValue("--glow"),
        ),
    )
    .not.toBe("");
});

test("Highlighter inks each floating word in Space Gravity", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Mmmmmmmmmm next",
            start_ms: 0,
            end_ms: 6000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "Mmmmmmmmmm", start_ms: 0, end_ms: 4000 },
              { text: " next", start_ms: 4000, end_ms: 6000 },
            ],
          },
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 2000,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const word = page.locator(".gravity-word").first();
  await expect(word.locator(".highlighter-piece")).toHaveText("Mmmmmmmmmm");
  // Half the word is sung, so half its ink is down, however it has turned.
  const share = () =>
    word.evaluate((node) => {
      const band = node.querySelector<HTMLElement>(".highlighter-stroke");
      const piece = node.querySelector<HTMLElement>(".highlighter-piece")!;
      if (!band) return -1;
      // A moving word's band is clipped to a path, so read the ink share.
      return Number(piece.style.getPropertyValue("--ink"));
    });
  await expect.poll(share).toBeGreaterThan(0.44);
  expect(await share()).toBeLessThan(0.56);
  // The next word has no ink yet.
  await expect(
    page.locator(".gravity-word").nth(1).locator(".highlighter-stroke"),
  ).toHaveCount(0);
  // Lead words drop the pen tip; the connecting lines carry the pen on.
  await expect(word.locator(".highlighter-tip")).toBeHidden();
});

test("Space Gravity sets its word density and keeps the visualiser low", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  const density = dialog.getByRole("slider", { name: "Word density" });
  await expect(density).toHaveCount(0);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await expect(density).toHaveValue("100");
  await page.keyboard.press("Escape");
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, space_gravity: true, lyrics_visualiser: true },
      }),
    emptyState.settings,
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Float away",
            start_ms: 0,
            end_ms: 2000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "Float", start_ms: 0, end_ms: 1000 },
              { text: " away", start_ms: 1000, end_ms: 2000 },
            ],
          },
        ],
      },
    });
  }, track.uri);
  await expect(page.locator(".gravity-word").first()).toBeVisible();
  const share = () =>
    page.evaluate(() => {
      const bars = document.querySelector<HTMLElement>(".lyrics-visualiser")!;
      return bars.offsetHeight / bars.parentElement!.clientHeight;
    });
  // Words bounce off the bars, so they sit lower than the usual 42%.
  await expect.poll(share).toBeCloseTo(0.325, 2);
});

test("Highlighter joins sung words with marker lines in Space Gravity", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "One two three",
            start_ms: 0,
            end_ms: 6000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "One", start_ms: 0, end_ms: 1000 },
              { text: " two", start_ms: 2000, end_ms: 3000 },
              { text: " three", start_ms: 4000, end_ms: 6000 },
            ],
          },
          {
            text: "Four five",
            start_ms: 7000,
            end_ms: 8500,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "Four", start_ms: 7000, end_ms: 7500 },
              { text: " five", start_ms: 8000, end_ms: 8500 },
            ],
          },
          {
            text: "Six seven",
            start_ms: 9000,
            end_ms: 10000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [
              { text: "Six", start_ms: 9000, end_ms: 9300 },
              { text: " seven", start_ms: 9500, end_ms: 10000 },
            ],
          },
          {
            text: "Eight",
            start_ms: 13000,
            end_ms: 14000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [{ text: "Eight", start_ms: 13000, end_ms: 14000 }],
          },
        ],
      },
    });
  }, track.uri);
  await at(500);
  const links = page.locator(".gravity-links path");
  await expect(page.locator(".gravity-word").first()).toBeVisible();
  // Nothing is joined until the next word is close.
  await expect(links).toHaveCount(0);
  // The trail sets off from "One" ahead of "two" and joins it once sung.
  await at(1950);
  await expect(links).toHaveCount(1);
  await at(2500);
  await expect(
    page.locator(".gravity-word[data-marker-connected]", { hasText: "two" }),
  ).toHaveCount(1);
  // Trails darken where they cross rather than stacking flat.
  await expect(links.first()).toHaveCSS("mix-blend-mode", "multiply");
  // Later, the trail pulls back from its oldest end instead of fading.
  await at(3500);
  await expect
    .poll(() =>
      links
        .first()
        .evaluate((path) =>
          Number((path as SVGPathElement).style.strokeDashoffset),
        ),
    )
    .toBeLessThan(0);
  // Once retracted, it is gone, and "One" no longer carries it.
  await at(7700);
  await expect(
    page.locator(".gravity-word[data-marker-connected]", { hasText: "One" }),
  ).toHaveCount(0);
  await expect.poll(() => links.count()).toBeGreaterThan(0);
  // No trail ever runs to the corner, where a word not yet placed sits.
  const corners = await page.evaluate(
    () =>
      [...document.querySelectorAll(".gravity-links path")].filter((path) => {
        const numbers = (path.getAttribute("d") ?? "")
          .match(/-?[\d.]+/g)!
          .map(Number);
        const ends = [numbers.slice(0, 2), numbers.slice(-2)];
        return ends.some(([x, y]) => Math.hypot(x, y) < 5);
      }).length,
  );
  expect(corners).toBe(0);
});

test("Space Gravity marker links leave each word once it is inked, at the Highlighter's width", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Quick quick words",
            start_ms: 0,
            end_ms: 3000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            // Sung back to back, faster than a link takes to draw.
            words: [
              { text: "Quick", start_ms: 0, end_ms: 100 },
              { text: " quick", start_ms: 100, end_ms: 200 },
              { text: " words", start_ms: 200, end_ms: 3000 },
            ],
          },
        ],
      },
    });
  }, track.uri);
  await at(50);
  await expect(page.locator(".gravity-word")).toHaveCount(3);
  const links = page.locator(".gravity-links path");
  const offsets = () =>
    links.evaluateAll((paths) =>
      paths.map((path) =>
        Number((path as SVGPathElement).style.strokeDashoffset),
      ),
    );
  // Back to back, the trail still runs through every word.
  await at(450);
  await expect.poll(() => links.count()).toBeGreaterThan(0);
  await expect.poll(offsets).toEqual(Array(await links.count()).fill(0));
  // As broad as the Highlighter's band on the words.
  const width = await links
    .first()
    .evaluate((path) => parseFloat((path as SVGPathElement).style.strokeWidth));
  const band = await page
    .locator(".gravity-word .highlighter-piece")
    .first()
    .evaluate((piece) => piece.getBoundingClientRect().height);
  expect(width).toBeGreaterThan(band * 0.5);
  // Effects can thin the lines, or turn them off.
  await openSettings(page, "Effects");
  await page
    .getByRole("slider", { name: "Connecting line thickness" })
    .fill("50");
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      links
        .first()
        .evaluate((path) =>
          parseFloat((path as SVGPathElement).style.strokeWidth),
        ),
    )
    .toBeCloseTo(width / 2, 0);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Connecting lines" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".gravity-links path")).toHaveCount(0);
  // Without the lines, words keep their pen tip.
  await expect(page.locator(".gravity-lyrics")).not.toHaveClass(/linked/);
  // The options only show with both Space Gravity and the Highlighter on.
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await expect(
    page.getByRole("switch", { name: "Connecting lines" }),
  ).toHaveCount(0);
});

test("Space Gravity words keep drifting while the song plays", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          progress_ms: 40_000,
          device: { name: "Lyssna", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  // The sung word stays on screen while sampled; older words may leave.
  const word = page.locator(".gravity-word.current:not(.exiting)").first();
  await expect(word).toBeVisible();
  const key = await word.textContent();
  const sample = () =>
    page
      .locator(".gravity-word:not(.exiting)", { hasText: key! })
      .first()
      .evaluate((element) => (element as HTMLElement).style.transform);
  await page.waitForTimeout(300);
  const samples = [await sample()];
  for (let index = 0; index < 3; index += 1) {
    await page.waitForTimeout(250);
    samples.push(await sample());
  }
  // Re-rendering every frame must not respawn words at their start point.
  expect(new Set(samples).size).toBeGreaterThan(2);
  // The sung line's fill sweeps smoothly like the normal lyrics view.
  const fill = () =>
    page
      .locator(".gravity-word.current .lyric-syllable")
      .evaluateAll((elements) =>
        elements.reduce(
          (sum, element) =>
            sum +
            (parseFloat(
              (element as HTMLElement).style.getPropertyValue(
                "--gradient-position",
              ),
            ) || 0),
          0,
        ),
      );
  const first = await fill();
  await page.waitForTimeout(250);
  expect(await fill()).toBeGreaterThan(first);
  await page.screenshot({ path: "target/diagnostics/space-gravity.png" });
});

test("Space plays and pauses after clicking any button, but not while searching", async ({
  page,
}) => {
  await startClient(page);
  const requests = () =>
    page.evaluate((): string[] =>
      (window as any).__clientTest.commands
        .filter((call: any) => call.command === "player")
        .map((call: any) => call.args.request.command),
    );
  for (const title of ["Lyrics", "Queue", "Lyrics"]) {
    await page.locator("footer").getByTitle(title, { exact: true }).click();
    const before = (await requests()).length;
    await page.keyboard.press("Space");
    await expect.poll(async () => (await requests()).length).toBe(before + 1);
    expect((await requests()).at(-1)).toMatch(/^(play|pause)$/);
  }
  // Space on a focused button must not also press that button.
  const lyricsOpen = await page.locator(".lyrics-page").count();
  await page.locator("footer").getByTitle("Lyrics", { exact: true }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(100);
  expect(await page.locator(".lyrics-page").count()).toBe(lyricsOpen);
  const before = (await requests()).length;
  await page.getByPlaceholder("What do you want to play?").click();
  await page.keyboard.press("Space");
  await page.waitForTimeout(100);
  expect((await requests()).length).toBe(before);
});

test("clicking outside the device popup closes it", async ({ page }) => {
  await startClient(page);
  const devices = page.locator("footer").getByTitle("Devices", { exact: true });
  await devices.click();
  await expect(page.locator(".device-menu")).toBeVisible();
  await page.locator(".device-menu h3").click();
  await expect(page.locator(".device-menu")).toBeVisible();
  await page.locator(".center-panel").click({ position: { x: 40, y: 200 } });
  await expect(page.locator(".device-menu")).toHaveCount(0);
  await devices.click();
  await devices.click();
  await expect(page.locator(".device-menu")).toHaveCount(0);
});

test("romanization replaces non-Latin lyrics in normal, floating and preview views", async ({
  page,
}) => {
  await startClient(page);
  // Romanization in place of the line, rather than under it.
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, romanization_below: false },
      }),
    emptyState.settings,
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  const romanization = page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Romanization", { exact: true });
  await romanization.click();
  const samples = [
    ["안녕하세요", "", "Annyeonghaseyo"],
    ["Привет", "", "Privet"],
    ["مرحبا", "", "mrHb"],
    ["你好", "", "Nǐ hǎo"],
    // Kana makes the song Japanese, so its kanji read as Japanese too,
    // spelled as written.
    ["東京へ行く", "", "Toukyou e iku"],
    ["東京", "Tokyo", "Tokyo"],
  ];
  const emit = async (text: string, reading: string) => {
    await page.evaluate(
      ({ uri, text, reading }) => {
        (window as any).__clientTest.emit({
          type: "lyrics",
          uri,
          lyrics: {
            source: "Test",
            synced: true,
            instrumental: false,
            lines: [
              {
                text,
                romanization: reading,
                translation: "",
                start_ms: 1000,
                end_ms: 3000,
                words: [{ text, start_ms: 1000, end_ms: 3000 }],
                background: false,
                opposite: false,
              },
            ],
          },
        });
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms: 1500,
          playing: false,
          observed_at: Date.now(),
        });
      },
      { uri: track.uri, text, reading },
    );
  };
  for (const [text, reading, expected] of samples) {
    await emit(text, reading);
    await expect(page.locator(".lyrics-page .lyric-main")).toHaveText(expected);
  }
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          romanized: true,
          romaji_as_written: false,
          romanization_below: false,
        },
      }),
    emptyState.settings,
  );
  await emit("東京へ行く", "");
  await expect(page.locator(".lyrics-page .lyric-main")).toHaveText(
    "Tōkyō e iku",
  );
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          romanized: true,
          romaji_as_written: true,
          romanization_below: false,
        },
      }),
    emptyState.settings,
  );
  await emit("東京", "Tokyo");
  await romanization.click();
  await expect(page.locator(".lyrics-page .lyric-main")).toHaveText("東京");
  await romanization.click();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await showLyrics(page);
  for (const [text, reading, expected] of samples) {
    await emit(text, reading);
    // Space Gravity floats each word (and hyphenated part) on its own.
    await expect
      .poll(async () =>
        (await page.locator(".gravity-word:not(.exiting)").allTextContents())
          .join("")
          .replace(/\s/g, ""),
      )
      .toBe(expected.replace(/\s/g, ""));
  }
  await page.locator("footer").getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyric-preview .lyric-main")).toHaveText("Tokyo");
});

test("romanization shows under each line by default and in place in the preview", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Romanization", { exact: true })
    .click();
  await page.evaluate((uri) => {
    const line = (text: string, start_ms: number) => ({
      text,
      romanization: "",
      translation: "",
      start_ms,
      end_ms: start_ms + 1900,
      words: [],
      background: false,
      opposite: false,
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Test",
        synced: true,
        instrumental: false,
        lines: [
          {
            ...line("안녕하세요", 1000),
            words: [
              { text: "안녕", start_ms: 1000, end_ms: 1600 },
              { text: "하세요", start_ms: 1600, end_ms: 2900 },
            ],
          },
          line("Hello", 3000),
        ],
      },
    });
    (window as any).__clientTest.emit({
      type: "native_position",
      uri,
      position_ms: 1500,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const first = page.locator(".lyrics-page .lyric-line").first();
  await expect(first.locator(".lyric-romanization")).toHaveText(
    "Annyeonghaseyo",
  );
  await expect(first.locator(".lyric-main")).toHaveText("안녕하세요");
  // The reading is sung with the line: each romanized syllable keeps its
  // timing and fills like the words above it.
  const sung = first.locator(".lyric-romanization .lyric-syllable");
  await expect(sung).toHaveCount(2);
  await expect(sung.first()).toHaveAttribute("data-start", "1000");
  await expect(sung.nth(1)).toHaveAttribute("data-start", "1600");
  await expect
    .poll(() =>
      sung
        .first()
        .evaluate((node) => node.style.getPropertyValue("--gradient-position")),
    )
    .not.toBe("");
  // A line already in Latin letters gets no second row.
  await expect(
    page
      .locator(".lyrics-page .lyric-line")
      .nth(1)
      .locator(".lyric-romanization"),
  ).toHaveCount(0);
  const main = (await first.locator(".lyric-main").boundingBox())!;
  const reading = (await first.locator(".lyric-romanization").boundingBox())!;
  expect(reading.y).toBeGreaterThanOrEqual(main.y + main.height - 1);
  expect(reading.height).toBeLessThan(main.height);
  await first.screenshot({ path: "target/diagnostics/romanization-below.png" });
  await page.screenshot({
    path: "target/diagnostics/romanization-below-page.png",
  });
  await page.locator("footer").getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyric-preview .lyric-main").first()).toHaveText(
    "Annyeonghaseyo",
  );
});

test("turning romanization on keeps the lyrics in place", async ({ page }) => {
  await startClient(page);
  // Romanization in place of the line, rather than under it.
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, romanization_below: false },
      }),
    emptyState.settings,
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Test",
        synced: true,
        instrumental: false,
        lines: Array.from({ length: 30 }, (_, index) => ({
          // Romanized Hangul runs about three times as wide, so lines rewrap.
          text: "사랑해요 보고싶어요 안녕하세요",
          romanization: "",
          translation: "",
          start_ms: index * 2000,
          end_ms: index * 2000 + 1900,
          words: [],
          background: false,
          opposite: false,
        })),
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 40500,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const scroller = page.locator(".lyrics-page .lyric-scroll").first();
  const top = () => scroller.evaluate((node) => node.scrollTop);
  let settled = -1;
  await expect
    .poll(async () => {
      const now = await top();
      const same = now === settled;
      settled = now;
      return same && now > 0;
    })
    .toBe(true);
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Romanization", { exact: true })
    .click();
  await expect(page.locator(".lyrics-page .lyric-main").first()).toContainText(
    "Saranghaeyo",
  );
  // Settled by the next frame: no slide to the rewrapped line.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const first = await top();
  await page.waitForTimeout(500);
  expect(Math.abs((await top()) - first)).toBeLessThan(2);
});

test("lyrics toolbar toggles romanization, word sync and layout", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const toolbar = page.getByRole("toolbar", { name: "Lyrics" });
  // The toolbar fades out until the pointer moves over the lyrics.
  const tap = (target: Locator) =>
    expect(async () => {
      await page.locator(".lyrics-page").dispatchEvent("mousemove");
      await target.click({ timeout: 600 });
    }).toPass();
  await expect(toolbar.getByTitle("Close lyrics")).toHaveCount(0);
  const saved = (key: string) =>
    page.evaluate(
      (key) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings[key],
      key,
    );
  for (const [title, key] of [
    ["Romanization", "romanized"],
    ["Experimental word sync", "experimental_word_sync"],
  ]) {
    const button = toolbar.getByTitle(title, { exact: true });
    await tap(button);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => saved(key)).toBe(true);
  }
  await tap(toolbar.getByTitle("Hide artwork", { exact: true }));
  await expect(page.locator(".lyrics-page")).toHaveClass(/no-artwork/);
  await expect(page.locator(".lyrics-album")).toBeHidden();
  await tap(toolbar.getByTitle("Hide artwork", { exact: true }));
  await tap(toolbar.getByTitle("Artwork on the right", { exact: true }));
  // Side-by-side layouts put the artwork after the lyrics.
  await expect(page.locator(".lyrics-page")).toHaveClass(/artwork-right/);
  await tap(toolbar.getByTitle("Compact lyrics", { exact: true }));
  await expect(page.locator(".lyrics-page")).toHaveClass(/narrow/);
  await tap(toolbar.getByTitle("Lyssna settings", { exact: true }));
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  await expect(
    dialog.getByLabel("Lyric text size", { exact: true }),
  ).toHaveValue("36");
  const settingsBox = (await dialog.boundingBox())!;
  expect(settingsBox.width).toBeGreaterThan(760);
  expect(settingsBox.height).toBeGreaterThan(660);
  await page.screenshot({
    path: "target/diagnostics/lyrics-settings-size.png",
    animations: "disabled",
  });
  await expect(
    dialog.getByRole("tab", { name: "Appearance", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(dialog).toContainText(`v${appVersion}`);
  await expect(
    dialog.getByRole("button", { name: /Website|Discord|Ko-fi/ }),
  ).toHaveCount(0);
  // Search reaches settings on other tabs.
  await dialog.getByLabel("Search settings").fill("gravity");
  await expect(
    dialog.getByRole("switch", { name: "Space Gravity", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .click();
  await expect.poll(() => saved("space_gravity")).toBe(true);
  await dialog.getByLabel("Search settings").fill("nothing like this");
  await expect(dialog).toContainText("No settings match.");
  await dialog.getByLabel("Search settings").fill("");
  await dialog.getByRole("tab", { name: "Sources" }).click();
  await dialog.getByRole("button", { name: "Browse", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "TTML Database" }),
  ).toBeVisible();
  await page
    .getByRole("dialog", { name: "TTML Database" })
    .getByRole("button", { name: /close/i })
    .first()
    .click();
  await tap(toolbar.getByTitle("Lyssna settings", { exact: true }));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await tap(toolbar.getByTitle("Lyssna settings", { exact: true }));
  // About opens from the footer's build menu and lists the credits.
  await expect(dialog.getByRole("tab", { name: "About" })).toHaveCount(0);
  await dialog.locator(".settings-build-trigger").click();
  await page
    .getByRole("dialog", { name: "Builds" })
    .getByRole("button", { name: /About and credits/ })
    .click();
  await expect(page.locator(".settings-build-menu")).toHaveCount(0);
  await expect(dialog.locator(".credit-person")).toHaveCount(6);
  // Same order as README.md's Credits.
  await expect(dialog.locator(".credit-row").first()).toContainText(
    "librespot",
  );
  await expect(
    dialog.locator(".credit-row", { hasText: "Spotify+" }),
  ).toHaveCount(0);
  await dialog.locator(".credit-row").first().click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "open_link")
            .at(-1)?.args.url,
      ),
    )
    .toBe("https://github.com/librespot-org/librespot");
  await dialog.locator(".lyrics-settings-back").click();
  await expect(dialog.locator(".credit-person")).toHaveCount(0);
  // Credits remain searchable after moving About out of the tab bar.
  await dialog.getByLabel("Search settings").fill("iPixelGalaxy");
  await expect(dialog.locator(".credit-person")).toHaveCount(6);
  await dialog.getByLabel("Search settings").fill("");
  await expect(dialog.locator(".credit-person")).toHaveCount(0);
  await dialog.getByRole("tab", { name: "Playback" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Audio output" }),
  ).toBeVisible();
  await expect(page.locator(".settings-page")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close settings" }).click();
  await expect(page.locator(".lyrics-page")).toBeVisible();
});

test("flat paragraph lyrics gain estimated word timing and revert when disabled", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const text = "Hello there. Come back tonight! Stay with me.";
  await page.evaluate(
    ({ uri, text }) => {
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "test",
          synced: false,
          instrumental: false,
          lines: [
            {
              text,
              start_ms: 0,
              end_ms: 180000,
              words: [],
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
            },
          ],
        },
      });
    },
    { uri: track.uri, text },
  );
  await expect(page.locator(".lyrics-page .lyrics-display")).toHaveClass(
    /static-lyrics/,
  );
  const button = page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Experimental word sync", { exact: true });
  await button.click();
  await expect(page.locator(".lyrics-page .lyrics-display")).not.toHaveClass(
    /static-lyrics/,
  );
  await expect(page.locator(".lyrics-page .lyric-main")).toHaveCount(3);
  await expect(page.locator(".lyrics-page .lyric-source")).toContainText(
    "estimated line and word timing",
  );
  await expect(page.locator(".lyrics-page .lyric-word").first()).toBeVisible();
  await button.click();
  await expect(page.locator(".lyrics-page .lyrics-display")).toHaveClass(
    /static-lyrics/,
  );
  await expect(page.locator(".lyrics-page .lyric-main")).toHaveText(text);
});

test("word sync splits merged Apple Music words and says so", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "apple_music",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "Hey I want you",
              start_ms: 0,
              end_ms: 4000,
              words: [
                { text: "Hey", start_ms: 0, end_ms: 1000 },
                { text: " I want you", start_ms: 1000, end_ms: 4000 },
              ],
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
            },
          ],
        },
      }),
    track.uri,
  );
  const source = page.locator(".lyrics-page .lyric-source");
  await expect(source).toContainText("Apple Music");
  await expect(source).not.toContainText("extra splits");
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Experimental word sync", { exact: true })
    .click();
  await expect(source).toContainText("Apple Music (+ extra splits)");
});

test("pending search debounce cannot reopen search after navigating Home", async ({
  page,
}) => {
  await startClient(page);
  const now = new Date();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  await search.fill("workout");
  await search.press("Enter");
  await page.clock.runFor(50);
  await page.getByTitle("Home", { exact: true }).click();
  await page.clock.runFor(350);
  await expect(page.locator(".personal-home")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1)?.args.key,
      ),
    )
    .toBe("home");
});

test("Spotify search shows public and curated playlist cards with open and play actions", async ({
  page,
}) => {
  await startClient(page);
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  await search.fill("workout");
  await search.press("Enter");
  await page.waitForFunction(() =>
    (window as any).__clientTest.commands.some(
      (entry: any) =>
        entry.command === "browse" && entry.args.key === "search:workout",
    ),
  );
  // The mock's own search results (with no playlists) land 20 ms after the
  // request; send the playlists after them so they are not replaced.
  await expect(page.getByText("Song 1", { exact: true }).first()).toBeVisible();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const request = host.commands
      .filter(
        (entry: any) =>
          entry.command === "browse" && entry.args.key === "search:workout",
      )
      .at(-1).args;
    host.emit({
      type: "search_playlists",
      account: "test-user",
      key: request.key,
      generation: request.generation,
      message: "",
      playlists: [
        {
          id: "0123456789abcdefghijkl",
          name: "Public Workout",
          images: [],
          owner: { id: "listener", display_name: "Playlist creator" },
          collaborative: false,
        },
        {
          id: "1123456789abcdefghijkl",
          name: "Curated Workout",
          images: [],
          owner: { id: "spotify", display_name: "Spotify" },
          collaborative: false,
        },
      ],
    });
  });
  const shelf = page.getByRole("region", { name: "Playlists", exact: true });
  await expect(
    shelf.getByRole("button", { name: "Open Public Workout", exact: true }),
  ).toBeVisible();
  await expect(shelf).toContainText("By Spotify");
  await expect(
    page.getByRole("heading", { name: "Songs", exact: true }),
  ).toBeVisible();
  await shelf
    .getByRole("button", { name: "Play Curated Workout", exact: true })
    .click();
  const playback = await page.evaluate(
    () =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .at(-1).args.request,
  );
  expect(playback).toMatchObject({
    command: "play_home",
    context: "spotify:playlist:1123456789abcdefghijkl",
  });
  await shelf
    .getByRole("button", { name: "Open Public Workout", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1).args.key,
      ),
    )
    .toBe("playlist:0123456789abcdefghijkl");
  await expect(page.locator(".search-playlists")).toHaveCount(0);
});

test("playlist-only search results stay visible when songs are empty or playlists need retry", async ({
  page,
}) => {
  await startClient(page);
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  await search.fill("chill");
  await search.press("Enter");
  await expect(
    page.getByRole("tablist", { name: "Search categories" }),
  ).toBeVisible();
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const request = host.commands
      .filter(
        (entry: any) =>
          entry.command === "browse" && entry.args.key === "search:chill",
      )
      .at(-1).args;
    host.emit({
      type: "tracks",
      ...request,
      offset: 0,
      tracks: [],
      more: false,
    });
    host.emit({
      type: "search_playlists",
      account: "test-user",
      key: request.key,
      generation: request.generation,
      message: "Some Spotify-curated playlists may be unavailable.",
      playlists: [
        {
          id: "0123456789abcdefghijkl",
          name: "Chill playlist",
          images: [],
          owner: { id: "listener" },
          collaborative: false,
        },
      ],
    });
  });
  await expect(
    page.getByRole("button", { name: "Open Chill playlist", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No songs found" }),
  ).toHaveCount(0);
  await expect(page.locator(".search-page")).toContainText(
    "Some Spotify-curated playlists may be unavailable.",
  );
});

test("search finds profiles and loads further pages of a category", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    (window as any).__clientTest.userProfiles = {
      friend: {
        id: "friend",
        name: "Friend Person",
        images: [],
        public_playlists: 0,
        followers: 2,
        following: 1,
        is_current_user: false,
        is_following: false,
        allow_follows: true,
        sections: [],
      },
    };
  });
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  await search.fill("friend");
  await search.press("Enter");
  const results = page.getByRole("region", {
    name: "Search results for friend",
    exact: true,
  });
  await results.getByRole("tab", { name: "Songs", exact: true }).click();
  await expect(results.getByText("Song 20", { exact: true })).toBeVisible();
  await results
    .getByRole("button", { name: "Load more songs", exact: true })
    .click();
  await expect(results.getByText("Song 25", { exact: true })).toBeVisible();
  await expect(
    results.getByRole("button", { name: "Load more songs", exact: true }),
  ).toHaveCount(0);
  const request = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "search_page")
      .at(-1),
  );
  expect(request.args).toEqual({ query: "friend", kind: "tracks", offset: 20 });
  await results.getByRole("tab", { name: "Profiles", exact: true }).click();
  const card = results.locator(".home-card.artist-card");
  await expect(card).toContainText("Friend Person");
  await card
    .getByRole("button", { name: "Friend Person", exact: true })
    .click();
  await expect(page.locator(".profile-hero h1")).toHaveText("Friend Person");
});

test("search matches compact Spotify layout and music category filters stay functional", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  await search.fill("arianna");
  await search.press("Enter");
  const results = page.getByRole("region", {
    name: "Search results for arianna",
    exact: true,
  });
  await expect(results.locator(".search-top-result")).toBeVisible();
  await expect(results.getByRole("tab")).toHaveText([
    "All",
    "Songs",
    "Artists",
    "Playlists",
    "Albums",
    "Profiles",
  ]);
  await expect(page.locator(".page-hero")).toHaveCount(0);
  expect(
    await results
      .locator(".search-top-result")
      .evaluate((element) => element.getBoundingClientRect().height),
  ).toBeLessThan(110);
  await page.screenshot({ path: "test-results/search-wide.png" });
  await results.getByRole("tab", { name: "Songs", exact: true }).click();
  await expect(results.locator(".search-result-row")).toHaveCount(20);
  await expect(results.locator(".home-shelf")).toHaveCount(0);
  await results
    .getByRole("button", { name: "Save Song 1 to Liked Songs", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_item")
            .at(-1)?.args,
      ),
    )
    .toMatchObject({
      uri: "spotify:track:0000000000000000000001",
      saved: true,
    });
  await results
    .locator(".search-result-row")
    .first()
    .click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Song actions" })).toBeVisible();
  await page.keyboard.press("Escape");
  await results.getByRole("tab", { name: "Artists", exact: true }).click();
  await expect(
    results.getByRole("region", { name: "Artists", exact: true }),
  ).toBeVisible();
  await expect(results.locator(".home-shelf-items")).toHaveClass(/expanded/);
  await results.getByRole("tab", { name: "Playlists", exact: true }).click();
  await expect(
    results.getByRole("heading", { name: "No playlists found", exact: true }),
  ).toBeVisible();
  await results.getByRole("tab", { name: "Albums", exact: true }).click();
  await expect(
    results.getByRole("region", { name: "Albums", exact: true }),
  ).toBeVisible();
  await results
    .getByRole("button", { name: "Open Test album", exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Test album",
  );
});

test("compact search fits narrow panels, supports keyboard filters and resets for another query", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await startClient(page);
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  await search.fill("first");
  await search.press("Enter");
  await expect(page.locator(".search-top-result")).toBeVisible();
  const all = page.getByRole("tab", { name: "All", exact: true });
  await all.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "Songs", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const fits = await page.locator(".search-page").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return Array.from(element.querySelectorAll(".search-result-row")).every(
      (row) => row.getBoundingClientRect().right <= box.right + 1,
    );
  });
  expect(fits).toBe(true);
  await page.screenshot({ path: "test-results/search-narrow.png" });
  await search.fill("second");
  await search.press("Enter");
  await expect(
    page.getByRole("tab", { name: "All", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("region", {
      name: "Search results for second",
      exact: true,
    }),
  ).toBeVisible();
});

test("custom lyric fonts keep italic glyph overhang inside gradient paint bounds", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate(
    ({ uri, settings }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "settings",
        settings: {
          ...settings,
          lyric_font: "Arial",
          lyric_size: 72,
          reduce_motion: true,
        },
      });
      host.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "test",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "f",
              start_ms: 1000,
              end_ms: 3000,
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [{ text: "f", start_ms: 1000, end_ms: 3000 }],
            },
            {
              text: "jiffy",
              start_ms: 4000,
              end_ms: 4500,
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [{ text: "jiffy", start_ms: 4000, end_ms: 4500 }],
            },
          ],
        },
      });
      host.emit({
        type: "native_position",
        uri,
        position_ms: 1500,
        playing: false,
        observed_at: Date.now(),
      });
    },
    { uri: track.uri, settings: emptyState.settings },
  );
  await page.addStyleTag({ content: ".lyric-line { font-style: italic; }" });
  await expect(page.locator(".lyrics-page .lyric-letter")).toHaveCount(1);
  const ink = await page
    .locator(
      ".lyrics-page .lyric-letter, .lyrics-page .lyric-syllable:not(.emphasis)",
    )
    .evaluateAll((elements) => {
      const context = document.createElement("canvas").getContext("2d")!;
      return elements.map((element) => {
        const style = getComputedStyle(
          element.querySelector(".lyric-paint") ?? element,
        );
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const metrics = context.measureText(element.textContent ?? "");
        return {
          left: Math.max(0, metrics.actualBoundingBoxLeft),
          right: Math.max(0, metrics.actualBoundingBoxRight - metrics.width),
          paintLeft: parseFloat(style.paddingLeft),
          paintRight: parseFloat(style.paddingRight),
          background: style.backgroundImage,
          width: element.getBoundingClientRect().width,
          advance: metrics.width,
        };
      });
    });
  await page.screenshot({ path: "test-results/lyric-font-overhang.png" });
  expect(ink.some((item) => item.left > 0.5 || item.right > 0.5)).toBe(true);
  for (const item of ink) {
    expect(item.paintLeft + 0.5).toBeGreaterThanOrEqual(item.left);
    expect(item.paintRight + 0.5).toBeGreaterThanOrEqual(item.right);
    expect(item.background).toContain("linear-gradient");
    expect(Math.abs(item.width - item.advance)).toBeLessThan(1);
  }
});

test("curated playlist descriptions display link labels and open Spotify playlists", async ({
  page,
}) => {
  await startClient(page, "home");
  await page
    .getByRole("button", { name: "Open Daily Mix 1", exact: true })
    .click();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const request = host.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1);
    host.emit({
      type: "browse_info",
      generation: request.args.generation,
      info: {
        key: request.args.key,
        title: "Curated test",
        albums: [],
        images: [],
        subtitle:
          'Here\'s some <a href="spotify:playlist:1123456789abcdefghijkl">happy</a>, <a href="https://open.spotify.com/playlist/2123456789abcdefghijkl?si=test">dystopian</a> &amp; gentle music.',
        playlist: { owner: "spotify", format: "", total_tracks: 50 },
      },
    });
  });
  const description = page.locator(".hero-description");
  await expect(description).toHaveText(
    "Here's some happy, dystopian & gentle music.",
  );
  await description.getByRole("link", { name: "happy", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1)?.args.key,
      ),
    )
    .toBe("playlist:1123456789abcdefghijkl");
});

test("playlist descriptions preserve formatting without executing or loading provider markup", async ({
  page,
}) => {
  const resourceRequests: string[] = [];
  await page.route("https://markup.example.test/**", async (route) => {
    resourceRequests.push(route.request().url());
    await route.fulfill({ status: 200, body: "" });
  });
  await startClient(page, "home");
  await page
    .getByRole("button", { name: "Open Daily Mix 1", exact: true })
    .click();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const request = host.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1);
    host.emit({
      type: "browse_info",
      generation: request.args.generation,
      info: {
        key: request.args.key,
        title: "Curated test",
        albums: [],
        images: [],
        subtitle:
          '<strong>Safe</strong><br>Music &#x266b; <a href="javascript:window.__descriptionExecuted=1">blocked</a> <a href="https://open.spotify.com.evil.test/playlist/1123456789abcdefghijkl">spoof</a><script>window.__descriptionExecuted=1</script><img src="https://markup.example.test/image" onerror="window.__descriptionExecuted=1"><iframe src="https://markup.example.test/frame"></iframe><style>body { display:none; }</style>',
        playlist: { owner: "spotify", format: "", total_tracks: 50 },
      },
    });
  });
  const description = page.locator(".hero-description");
  await expect(description.locator("strong")).toHaveText("Safe");
  await expect(description.locator("br")).toHaveCount(1);
  await expect(description).toContainText("Music ♫ blocked spoof");
  await expect(description.locator("script,img,iframe,style")).toHaveCount(0);
  await expect(description.getByRole("link")).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as any).__descriptionExecuted),
  ).toBeUndefined();
  expect(resourceRequests).toEqual([]);
});

test("Space after clicking a player button only plays or pauses", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...base, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  const player = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request.command),
    );
  await page.getByTitle("Shuffle", { exact: true }).click();
  await page.getByTitle("Next song", { exact: true }).click();
  await expect.poll(player).toEqual(["shuffle", "next"]);
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await expect.poll(player).toEqual(["shuffle", "next", "pause"]);
});

test("owners edit playlist name and description", async ({ page }) => {
  await startClient(page);
  const id = "4123456789abcdefghijkl";
  await page.evaluate(
    (id) =>
      (window as any).__clientTest.emit({
        type: "library",
        playlists: [
          {
            id,
            name: "Road trip",
            images: [],
            owner: { id: "test-user" },
            collaborative: false,
          },
        ],
      }),
    id,
  );
  await page.locator(".library-item", { hasText: "Road trip" }).first().click();
  const rows = page.locator(".track-row");
  await expect(rows).toHaveCount(150);
  const last = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .at(-1)?.args,
      command,
    );

  await page.locator(".editable-title").click();
  const dialog = page.locator("form.edit-playlist");
  await expect(dialog.getByLabel("Name")).toHaveValue("Road trip");
  await dialog.getByLabel("Name").fill("Night drive");
  await dialog.getByLabel("Description").fill("Late roads");
  // A picked image is cropped to a square JPEG and previewed before saving.
  await dialog.getByLabel("Choose playlist cover").setInputFiles({
    name: "cover.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(dialog.locator(".edit-playlist-cover img")).toHaveAttribute(
    "src",
    /^data:image\/jpeg;base64,/,
  );
  await expect(dialog).toContainText("you have the right to use this image");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await last("edit_playlist");
  expect(saved).toMatchObject({
    name: "Night drive",
    description: "Late roads",
    playlist: { id },
  });
  // JPEG data starts with FF D8 FF, "/9j/" in base64.
  expect(saved.cover).toMatch(/^\/9j\//);
  // The saved cover shows at once, and the cover itself reopens the editor.
  const heroCover = page.getByRole("button", {
    name: "Choose photo",
    exact: true,
  });
  await expect(heroCover.locator("img")).toHaveAttribute(
    "src",
    /^data:image\/jpeg;base64,/,
  );
  await heroCover.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("songs drag into place in an editable playlist", async ({ page }) => {
  await startClient(page);
  const id = "4123456789abcdefghijkl";
  await page.evaluate(
    (id) =>
      (window as any).__clientTest.emit({
        type: "library",
        playlists: [
          {
            id,
            name: "Road trip",
            images: [],
            owner: { id: "test-user" },
            collaborative: false,
          },
        ],
      }),
    id,
  );
  await page.locator(".library-item", { hasText: "Road trip" }).first().click();
  const rows = page.locator(".track-row");
  await expect(rows).toHaveCount(150);
  const last = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .at(-1)?.args,
      command,
    );

  // Drop on the lower half of the third row: the first song lands third.
  const third = await rows.nth(2).boundingBox();
  await rows.nth(0).dragTo(rows.nth(2), {
    targetPosition: { x: 40, y: third!.height - 4 },
  });
  await expect
    .poll(() => last("move_playlist_song"))
    .toMatchObject({
      from: 0,
      to: 2,
      uri: "spotify:track:item0",
    });
  await expect(rows.nth(0)).toContainText("Song 2");
  await expect(rows.nth(2)).toContainText("Song 1");
});

test("Spotify folders group the sidebar and open in place", async ({
  page,
}) => {
  await startClient(page);
  const road = { id: "road", name: "Road & Rain" };
  const night = { id: "night", name: "Night" };
  const playlist = (index: number, folders: object[] = []) => ({
    id: `${index}123456789abcdefghijkl`.slice(0, 22),
    name: `List ${index}`,
    images: [],
    owner: { id: "test-user" },
    collaborative: false,
    folders,
  });
  await page.evaluate(
    (playlists) =>
      (window as any).__clientTest.emit({ type: "library", playlists }),
    [playlist(1, [road]), playlist(2, [road, night]), playlist(3)],
  );
  const sidebar = page.locator(".library-list");
  const folder = sidebar.locator(".spotify-folder").first();
  await expect(folder).toContainText("Road & Rain");
  await expect(folder).toContainText("Folder · 2 playlists");
  await expect(sidebar.getByText("List 1")).toBeHidden();
  // Like Spotify, a folder opens as its own list with a back button.
  await folder.click();
  const header = sidebar.locator(".library-folder-header");
  await expect(header).toContainText("Road & Rain");
  await expect(sidebar.getByText("List 1")).toBeVisible();
  await expect(sidebar.getByText("List 3")).toBeHidden();
  await expect(sidebar.getByText("Liked Songs")).toBeHidden();
  const inner = sidebar.locator(".spotify-folder");
  await expect(inner).toContainText("Night");
  await inner.click();
  await expect(header).toContainText("Night");
  await expect(sidebar.getByText("List 2")).toBeVisible();
  await expect(sidebar.getByText("List 1")).toBeHidden();
  await sidebar.getByText("List 2").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("List 2");
  await header.getByRole("button", { name: "Back" }).click();
  await expect(header).toContainText("Road & Rain");
  await header.getByRole("button", { name: "Back" }).click();
  await expect(header).toHaveCount(0);
  await expect(sidebar.getByText("List 3")).toBeVisible();
  // Searching the library lists matching playlists without folders.
  await page.getByLabel("Search library").fill("List 2");
  await expect(sidebar.locator(".spotify-folder")).toHaveCount(0);
  await expect(sidebar.getByText("List 2")).toBeVisible();
});

test("Create folder adds a Spotify folder that shows while empty", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Create folder", { exact: true }).click();
  await page.getByPlaceholder("Folder name").fill("Workouts");
  await page
    .locator(".dialog")
    .getByRole("button", { name: "Create folder", exact: true })
    .click();
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "create_folder")
          .at(-1)?.args,
    ),
  ).toEqual({ name: "Workouts" });
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library_folders",
      folders: [{ id: "workouts", name: "Workouts", parents: [] }],
    }),
  );
  const folder = page.locator(".library-list .spotify-folder");
  await expect(folder).toContainText("Folder · 0 playlists");
});

test("folders rename from their right-click menu", async ({ page }) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library_folders",
      folders: [{ id: "workouts", name: "Workouts", parents: [] }],
    }),
  );
  await page
    .locator(".library-list .spotify-folder")
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const dialog = page.locator("form.edit-playlist");
  await expect(dialog.getByLabel("Name")).toHaveValue("Workouts");
  await dialog.getByLabel("Name").fill("Gym");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "rename_folder")
          .at(-1)?.args,
    ),
  ).toEqual({ id: "workouts", name: "Gym" });
});

test("playlists move into and out of folders from their menu", async ({
  page,
}) => {
  await startClient(page);
  const id = "5123456789abcdefghijkl";
  await page.evaluate((id) => {
    const test = (window as any).__clientTest;
    test.emit({
      type: "library",
      playlists: [
        {
          id,
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    });
    test.emit({
      type: "library_folders",
      folders: [
        { id: "gym", name: "Gym", parents: [] },
        { id: "legs", name: "Legs", parents: ["gym"] },
      ],
    });
  }, id);
  const last = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "move_to_folder")
          .at(-1)?.args,
    );
  await page
    .locator(".library-row", { hasText: "Road trip" })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to folder" }).click();
  const picker = page.getByRole("menu", { name: "Move to folder" });
  await expect(picker.getByRole("menuitem")).toHaveText(["Gym", "Legs"]);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  expect(await last()).toBeUndefined();
  await page
    .locator(".library-row", { hasText: "Road trip" })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to folder" }).click();
  await picker.getByRole("menuitem", { name: "Legs" }).click();
  expect(await last()).toEqual({ playlist: id, folder: "legs" });

  // Once inside a folder, the picker also offers to take it out.
  await page.evaluate(
    (id) =>
      (window as any).__clientTest.emit({
        type: "library",
        playlists: [
          {
            id,
            name: "Road trip",
            images: [],
            owner: { id: "test-user" },
            collaborative: false,
            folders: [
              { id: "gym", name: "Gym" },
              { id: "legs", name: "Legs" },
            ],
          },
        ],
      }),
    id,
  );
  await page.locator(".spotify-folder").first().click();
  await page.locator(".spotify-folder").first().click();
  await page
    .locator(".library-row", { hasText: "Road trip" })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to folder" }).click();
  await expect(picker.getByRole("menuitem", { name: "Legs" })).toBeDisabled();
  await picker.getByRole("menuitem", { name: "Remove from folder" }).click();
  expect(await last()).toEqual({ playlist: id, folder: null });
});

test("folder picker follows library updates and closes on sign-out", async ({
  page,
}) => {
  await startClient(page);
  const playlist = {
    id: "5123456789abcdefghijkl",
    name: "Shared road trip",
    images: [],
    owner: { id: "friend" },
    collaborative: false,
  };
  await page.evaluate((playlist) => {
    const emit = (window as any).__clientTest.emit;
    emit({ type: "library", playlists: [playlist] });
    emit({
      type: "library_folders",
      folders: [{ id: "gym", name: "Gym", parents: [] }],
    });
  }, playlist);
  await page
    .locator(".library-row", { hasText: playlist.name })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to folder" }).click();
  const picker = page.getByRole("menu", { name: "Move to folder" });
  await expect(picker.getByRole("menuitem", { name: "Gym" })).toBeEnabled();
  await expect(
    picker.getByRole("menuitem", { name: "Remove from folder" }),
  ).toHaveCount(0);
  await page.evaluate((playlist) => {
    (window as any).__clientTest.emit({
      type: "library",
      playlists: [{ ...playlist, folders: [{ id: "gym", name: "Gym" }] }],
    });
  }, playlist);
  await expect(picker.getByRole("menuitem", { name: "Gym" })).toBeDisabled();
  await expect(
    picker.getByRole("menuitem", { name: "Remove from folder" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "signed_out" }),
  );
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText(
    "Spotify Premium, or Spotify Free with Spotify Soloist",
  );
  await page.evaluate((playlist) => {
    const emit = (window as any).__clientTest.emit;
    emit({ type: "session", profile: { id: "another-user" } });
    emit({ type: "library", playlists: [playlist] });
    emit({
      type: "library_folders",
      folders: [{ id: "gym", name: "Gym", parents: [] }],
    });
  }, playlist);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(picker).toHaveCount(0);
  await expect(
    page.locator(".library-row", { hasText: playlist.name }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.filter(
        (entry: any) => entry.command === "move_to_folder",
      ),
    ),
  ).toEqual([]);
});

async function startFolderDeletionClient(page: Page) {
  await startClient(page);
  const folders = [
    { id: "road", name: "Road", parents: [] as string[] },
    { id: "night", name: "Night", parents: ["road"] },
  ];
  const playlists = [
    {
      id: "5123456789abcdefghijkl",
      name: "Road trip",
      images: [],
      owner: { id: "test-user" },
      collaborative: false,
      folders: [{ id: "road", name: "Road" }],
    },
    {
      id: "6123456789abcdefghijkl",
      name: "Shared nights",
      images: [],
      owner: { id: "friend" },
      collaborative: true,
      folders: [
        { id: "road", name: "Road" },
        { id: "night", name: "Night" },
      ],
    },
  ];
  await page.evaluate(
    ({ playlists, folders }) => {
      const emit = (window as any).__clientTest.emit;
      emit({ type: "library", playlists });
      emit({ type: "library_folders", folders });
    },
    { playlists, folders },
  );
  return { playlists, folders };
}

test("Liquid Glass combines shading without changing backdrop pixels", async ({
  page,
}) => {
  await startClient(page, "home");
  await page.evaluate(
    ({ settings, playback, track }) => {
      const emit = (window as any).__clientTest.emit;
      emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: false },
        observed_at: Date.now(),
        changed: false,
      });
      emit({ type: "settings", settings: { ...settings, liquid_glass: true } });
    },
    { settings: emptyState.settings, playback: emptyState.playback, track },
  );
  const backdrop = page.locator(".glass-backdrop");
  await expect(backdrop.locator(".ambient-layer")).toBeVisible();
  await expect(backdrop.locator(".ambient-shade")).toHaveCount(0);
  await expect(page.locator(".now-playing .ambient-shade")).toHaveCount(1);
  // Finish the existing 500 ms artwork transition before comparing paint.
  await page.waitForTimeout(700);
  const mask = [page.locator(".marquee")];
  const optimized = await backdrop.screenshot({ animations: "disabled", mask });
  await backdrop.locator(".ambience").evaluate((element) => {
    const shade = document.createElement("div");
    shade.className = "ambient-shade";
    element.append(shade);
  });
  await page.addStyleTag({
    content:
      ".glass-backdrop-shade { background: radial-gradient(ellipse at 50% 0%, transparent, #00000059 70%), linear-gradient(#0000002e, #00000066); }",
  });
  const original = await backdrop.screenshot({ animations: "disabled", mask });
  const difference = await page.evaluate(
    async ({ original, optimized }) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const pixels = async (base64: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        canvas.width = image.width;
        canvas.height = image.height;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const before = await pixels(original),
        after = await pixels(optimized);
      let changed = 0;
      for (let index = 0; index < before.length; index += 4) {
        if (
          [0, 1, 2].some(
            (channel) =>
              Math.abs(before[index + channel] - after[index + channel]) > 2,
          )
        )
          changed++;
      }
      return changed / (before.length / 4);
    },
    {
      original: original.toString("base64"),
      optimized: optimized.toString("base64"),
    },
  );
  expect(difference).toBeLessThan(0.001);
});

test("playlist artwork loads near the viewport and still loads after scrolling", async ({
  page,
}) => {
  await startClient(page);
  await expect(page.locator(".track-row")).toHaveCount(150);
  const requests = new Set<number>();
  await page.route("https://artwork.example.test/memory/**", (route) => {
    const index = Number(
      new URL(route.request().url()).pathname.split("/").at(-1)?.split(".")[0],
    );
    requests.add(index);
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#9670a7"/></svg>',
    });
  });
  const count = 300;
  await page.evaluate(
    ({ track, count }) => {
      const host = (window as any).__clientTest;
      const browse = host.commands
        .filter((entry: any) => entry.command === "browse")
        .at(-1).args;
      host.emit({
        type: "tracks",
        key: browse.key,
        generation: browse.generation,
        offset: 0,
        more: false,
        tracks: Array.from({ length: count }, (_, index) => ({
          ...track,
          id: `memory${index}`,
          uri: `spotify:track:memory${index}`,
          name: `Memory song ${index + 1}`,
          album: {
            ...track.album,
            images: [
              { url: `https://artwork.example.test/memory/${index}.svg` },
            ],
          },
        })),
      });
    },
    { track, count },
  );
  const rows = page.locator(".track-row");
  // Long lists render a window of rows around the viewport.
  await expect(rows.first()).toContainText("Memory song 1");
  await expect
    .poll(() =>
      rows
        .first()
        .locator("img")
        .evaluate(
          (image) =>
            image instanceof HTMLImageElement &&
            image.complete &&
            image.naturalWidth > 0,
        ),
    )
    .toBe(true);
  expect(requests.has(count - 1)).toBe(false);
  expect(requests.size).toBeLessThan(count / 3);
  await page.locator(".browse-scroll").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const last = page.locator(".track-row", {
    hasText: `Memory song ${count}`,
  });
  await expect(last).toBeVisible();
  await expect
    .poll(() =>
      last
        .locator("img")
        .evaluate(
          (image) =>
            image instanceof HTMLImageElement &&
            image.complete &&
            image.naturalWidth > 0,
        ),
    )
    .toBe(true);
  expect(requests.has(count - 1)).toBe(true);
  await expect(last.locator(".track-number > span")).toHaveText(String(count));
});

test("a lyric clicked while paused waits unsung until playback resumes", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const emitPlayback = (progress: number, playing: boolean) =>
    page.evaluate(
      ({ track, playback, progress, playing }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: track,
            is_playing: playing,
            progress_ms: progress,
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { track, playback: emptyState.playback, progress, playing },
    );
  await emitPlayback(1000, false);
  await page.evaluate(
    ({ track }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: Array.from({ length: 6 }, (_, index) => ({
            start_ms: index * 20_000 + (index ? 1000 : 0),
            end_ms: (index + 1) * 20_000,
            text: `Line ${index + 1}`,
            words: [
              {
                start_ms: index * 20_000 + (index ? 1000 : 0),
                end_ms: (index + 1) * 20_000,
                text: `Line ${index + 1}`,
              },
            ],
          })),
        },
      }),
    { track },
  );
  const lines = page.locator(".lyrics-page .lyric-line");
  await expect(lines).toHaveCount(6);
  await lines.nth(2).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({ command: "seek", positionMs: 41_000 });
  await emitPlayback(41_000, false);
  await page.waitForTimeout(200);
  await expect(lines.nth(2)).not.toHaveClass(/\bactive\b/);
  await expect(lines.nth(2)).not.toHaveClass(/\bpast\b/);
  await emitPlayback(41_200, true);
  await expect(lines.nth(2)).toHaveClass(/\bactive\b/);
});
test("lyric clock frames reuse click handlers and keep seeking functional", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate(
    ({ track, playback }) => {
      const { emit } = (window as any).__clientTest;
      emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          progress_ms: 1000,
        },
        observed_at: Date.now(),
        changed: false,
      });
      emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: Array.from({ length: 20 }, (_, index) => ({
            start_ms: index * 20_000,
            end_ms: (index + 1) * 20_000,
            text: `Line ${index + 1}`,
            words: [
              {
                start_ms: index * 20_000,
                end_ms: (index + 1) * 20_000,
                text: `Line ${index + 1}`,
              },
            ],
          })),
        },
      });
    },
    { track, playback: emptyState.playback },
  );
  const lines = page.locator(".lyrics-page .lyric-line");
  await expect(lines).toHaveCount(20);
  const assignments = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const descriptor = Object.getOwnPropertyDescriptor(
          HTMLElement.prototype,
          "onclick",
        )!;
        let count = 0,
          frames = 0;
        Object.defineProperty(HTMLElement.prototype, "onclick", {
          ...descriptor,
          set(value) {
            if (this.closest(".lyrics-page")) count++;
            descriptor.set!.call(this, value);
          },
        });
        const tick = () => {
          if (++frames < 15) requestAnimationFrame(tick);
          else {
            Object.defineProperty(HTMLElement.prototype, "onclick", descriptor);
            resolve(count);
          }
        };
        requestAnimationFrame(tick);
      }),
  );
  expect(assignments).toBeLessThan(40);
  await lines.nth(1).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({ command: "seek", positionMs: 20_000 });
});

async function openFolderDeletion(page: Page) {
  await page
    .locator(".library-list .spotify-folder")
    .filter({ hasText: "Road" })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Delete folder", exact: true })
    .click();
  return page.getByRole("alertdialog", { name: "Delete folder?" });
}

test("folder deletion confirms, cancels and preserves playlists through refresh", async ({
  page,
}) => {
  const { playlists } = await startFolderDeletionClient(page);
  const dialog = await openFolderDeletion(page);
  await expect(dialog).toContainText(
    'Delete "Road" from your Spotify library?',
  );
  await expect(dialog).toContainText(
    "Playlists and subfolders inside will move up one level",
  );
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    dialog.getByRole("button", { name: "Delete folder" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await openFolderDeletion(page);
  await page.locator(".modal-backdrop").click({ position: { x: 2, y: 2 } });
  await expect(dialog).toHaveCount(0);
  await openFolderDeletion(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  const commands = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands.filter(
        (entry: any) => entry.command === "delete_folder",
      ),
    );
  expect(await commands()).toEqual([]);

  await openFolderDeletion(page);
  await dialog.getByRole("button", { name: "Delete folder" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await commands()).toEqual([
    { command: "delete_folder", args: { id: "road" } },
  ]);
  // Keep the current tree until the backend has confirmed and refreshed it.
  const summaries = page.locator(".library-list .spotify-folder");
  await expect(summaries.filter({ hasText: "Road" })).toContainText(
    "2 playlists",
  );
  await page.evaluate((playlists) => {
    const emit = (window as any).__clientTest.emit;
    emit({
      type: "library",
      playlists: playlists.map((playlist) => ({
        ...playlist,
        folders: playlist.folders.slice(1),
      })),
    });
    emit({
      type: "library_folders",
      folders: [{ id: "night", name: "Night", parents: [] }],
    });
  }, playlists);
  await expect(summaries.filter({ hasText: "Road" })).toHaveCount(0);
  await expect(
    page.locator(".library-row", { hasText: "Road trip" }),
  ).toBeVisible();
  await summaries.filter({ hasText: "Night" }).click();
  await expect(
    page.locator(".library-row", { hasText: "Shared nights" }),
  ).toBeVisible();
});

test("failed folder deletion reports the backend error and keeps the library", async ({
  page,
}) => {
  await startFolderDeletionClient(page);
  const dialog = await openFolderDeletion(page);
  await dialog.getByRole("button", { name: "Delete folder" }).click();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "notice",
      error: true,
      message: "Spotify did not confirm the folder removal",
    }),
  );
  await expect(page.locator(".toast.error")).toContainText(
    "Spotify did not confirm the folder removal",
  );
  await expect(
    page.locator(".library-list .spotify-folder").filter({ hasText: "Road" }),
  ).toContainText("2 playlists");
  // The folder still holds its playlists.
  await page
    .locator(".library-list .spotify-folder")
    .filter({ hasText: "Road" })
    .click();
  await expect(
    page.locator(".library-row", { hasText: "Road trip" }),
  ).toHaveCount(1);
  await page
    .locator(".library-list .spotify-folder")
    .filter({ hasText: "Night" })
    .click();
  await expect(
    page.locator(".library-row", { hasText: "Shared nights" }),
  ).toHaveCount(1);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.filter((entry: any) =>
        ["remove_playlist", "remove_from_playlist"].includes(entry.command),
      ),
    ),
  ).toEqual([]);
});

test("folder deletion closes on sign-out and cannot carry into another account", async ({
  page,
}) => {
  const library = await startFolderDeletionClient(page);
  const dialog = await openFolderDeletion(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "signed_out" }),
  );
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText(
    "Spotify Premium, or Spotify Free with Spotify Soloist",
  );
  await page.evaluate(({ playlists, folders }) => {
    const emit = (window as any).__clientTest.emit;
    emit({ type: "session", profile: { id: "another-user" } });
    emit({ type: "library", playlists });
    emit({ type: "library_folders", folders });
  }, library);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.filter(
        (entry: any) => entry.command === "delete_folder",
      ),
    ),
  ).toEqual([]);
});

test("artist You Liked counts liked songs and opens Liked Songs by the artist", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  const pick = {
    uri: "spotify:album:0123456789abcdefghij09",
    route: "album:0123456789abcdefghij09",
    name: "Picked album",
    subtitle: "Album • New Release",
    images: track.album.images,
    kind: "album",
    playable: true,
    format: "",
  };
  const showArtist = async (withPick: boolean, extra = {}) =>
    page.evaluate(
      ({ key, track, pick, extra }) => {
        const host = (window as any).__clientTest;
        const generation = host.commands
          .filter(
            (entry: any) =>
              entry.command === "browse" && entry.args.key === key,
          )
          .at(-1).args.generation;
        host.emit({
          type: "browse_info",
          generation,
          info: {
            key,
            title: "Test artist",
            subtitle: "Artist",
            images: track.album.images,
            artist: { ...track.artists[0], images: track.album.images },
            albums: [],
            overview: {
              popular: [{ track, streams: 1 }],
              pick,
              ...extra,
              source_url: "",
              fetched_at: 0,
              details_loaded: true,
            },
          },
        });
      },
      {
        key: `artist:${track.artists[0].id}`,
        track,
        pick: withPick ? pick : undefined,
        extra,
      },
    );
  // No liked songs and no pick: nothing beside Popular.
  await page.locator(".player-bar .artist-link").first().click();
  await showArtist(false);
  await expect(page.locator(".artist-top section")).toBeVisible();
  await expect(page.locator(".artist-liked")).toHaveCount(0);
  // A pick alone shows without You Liked.
  await showArtist(true);
  await expect(page.locator(".artist-liked h2")).toHaveText(["Artist pick"]);
  await expect(page.locator(".artist-pick")).toContainText(
    "Posted By Test artist",
  );
  await expect(page.locator(".artist-pick")).toContainText("Picked album");
  await expect(page.locator(".artist-pick")).not.toHaveClass(/has-background/);
  await showArtist(true, {
    pick_comment: "Out now",
    pick_background: "https://i.scdn.co/image/background",
  });
  await expect(page.locator(".artist-pick-comment")).toHaveText("Out now");
  await expect(page.locator(".artist-pick")).not.toContainText("Posted By");
  await expect(page.locator(".artist-pick")).toHaveClass(/has-background/);
  expect(
    await page
      .locator(".artist-pick")
      .evaluate((node) => getComputedStyle(node).backgroundImage),
  ).toContain("https://i.scdn.co/image/background");
  // Liked songs put You Liked first, the pick below.
  await page.evaluate(() => ((window as any).__clientTest.artistLiked = 3));
  await page.locator(".home-button").click();
  await page.locator(".player-bar .artist-link").first().click();
  await showArtist(true);
  await expect(page.locator(".artist-liked h2")).toHaveText([
    "You Liked",
    "Artist pick",
  ]);
  await expect(page.locator(".artist-liked-row small")).toHaveText(
    "By Test artist",
  );
  const likedBox = await page.locator(".artist-liked-row").boundingBox();
  const pickBox = await page.locator(".artist-pick").boundingBox();
  expect(pickBox!.y).toBeGreaterThan(likedBox!.y + likedBox!.height - 1);
  await page.getByRole("button", { name: "3 songs" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1)?.args.key,
      ),
    )
    .toBe(`liked-artist:${track.artists[0].id}`);
  await expect(page.locator(".hero-copy h1")).toHaveText(
    "Liked Songs by Test artist",
  );
});
test("an artist's Discography row fades at the edge and has scroll arrows", async ({
  page,
}) => {
  await startClient(page);
  await page.locator(".player-bar .artist-link").first().click();
  await page.evaluate(
    ({ key, track }) => {
      const host = (window as any).__clientTest;
      const generation = host.commands
        .filter(
          (entry: any) => entry.command === "browse" && entry.args.key === key,
        )
        .at(-1).args.generation;
      host.emit({
        type: "browse_info",
        generation,
        info: {
          key,
          title: "Test artist",
          subtitle: "Artist",
          images: track.album.images,
          artist: { ...track.artists[0], images: track.album.images },
          albums: Array.from({ length: 10 }, (_, index) => ({
            ...track.album,
            id: `album-${index}`,
            uri: `spotify:album:${index}`,
            name: `Release ${index + 1}`,
            album_type: "album",
            release_date: "2026-01-01",
          })),
        },
      });
    },
    { key: `artist:${track.artists[0].id}`, track },
  );
  const row = page.locator(".album-grid");
  await expect(row.locator(".album-tile")).toHaveCount(10);
  await expect(row).toHaveClass(/clipped/);
  expect(
    await row.evaluate((element) => getComputedStyle(element).maskImage),
  ).toContain("gradient");
  await row.hover();
  const next = page.locator(".scroll-row:has(.album-grid) .next");
  const previous = page.locator(".scroll-row:has(.album-grid) .previous");
  await expect(next).toHaveCSS("opacity", "1");
  await expect(previous).toBeHidden();
  const offset = await next.evaluate((button) => {
    const middle = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.y + box.height / 2;
    };
    return (
      middle(document.querySelector(".album-tile .cover")!) - middle(button)
    );
  });
  expect(Math.abs(offset)).toBeLessThanOrEqual(0.5);
  await page.screenshot({ path: "target/diagnostics/discography-row.png" });
  await next.click();
  await expect(previous).toBeVisible();
  // The row steps by whole cards, so one always starts at the page's gutter.
  await expect(async () => {
    const rest = await row.evaluate((element) => {
      const [first, second] = element.children;
      const pitch =
        second.getBoundingClientRect().left -
        first.getBoundingClientRect().left;
      const steps = element.scrollLeft / pitch;
      const end =
        element.scrollLeft + element.clientWidth + 1 >= element.scrollWidth;
      return end || Math.abs(steps - Math.round(steps)) < 0.02;
    });
    expect(rest).toBe(true);
  }).toPass();
  for (let click = 0; click < 5 && (await next.isVisible()); click++) {
    await next.click({ timeout: 1000 }).catch(() => {});
    await page.waitForTimeout(500);
  }
  await expect(next).toBeHidden();
  await expect(row).not.toHaveClass(/clipped/);
});

test("artist pages show Spotify's shelves, About card and sticky bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.locator(".player-bar .artist-link").first().click();
  const key = `artist:${track.artists[0].id}`;
  const shelfItem = (index: number, kind: string) => ({
    uri: `spotify:${kind}:${String(index).padStart(22, "0")}`,
    route: `${kind}:${String(index).padStart(22, "0")}`,
    name: `${kind} ${index}`,
    subtitle: kind === "artist" ? "Artist" : "2010 • Album",
    images: track.album.images,
    kind,
    playable: kind !== "artist",
    format: "",
  });
  const section = (title: string, kind: string) => ({
    uri: `artist-section:${title}`,
    title,
    subtitle: "",
    items: [1, 2, 3].map((index) => shelfItem(index, kind)),
  });
  await page.evaluate(
    ({ key, track, sections }) => {
      const host = (window as any).__clientTest;
      const generation = host.commands
        .filter(
          (entry: any) => entry.command === "browse" && entry.args.key === key,
        )
        .at(-1).args.generation;
      host.emit({
        type: "browse_info",
        generation,
        info: {
          key,
          title: "Test artist",
          subtitle: "Artist",
          images: track.album.images,
          artist: { ...track.artists[0], images: track.album.images },
          albums: [],
          overview: {
            header_image: track.album.images[0].url,
            verified: true,
            monthly_listeners: 72_847_177,
            followers: 112_804_519,
            world_rank: 21,
            gallery_image: track.album.images[0].url,
            biography: "A long biography. ".repeat(80),
            biography_html:
              'Thanks to <a href="spotify:artist:0123456789abcdefghij07">Mentor</a>, a long story.',
            gallery: [
              "https://artwork.example.test/artist/one.svg",
              "https://artwork.example.test/artist/two.svg",
            ],
            top_cities: [
              { city: "London", country: "GB", listeners: 1_076_135 },
            ],
            popular: [{ track, streams: 3_271_340_476 }],
            sections,
            source_url: "",
            fetched_at: 0,
            details_loaded: true,
          },
        },
      });
    },
    {
      key,
      track,
      sections: [
        section("Featuring Test artist", "playlist"),
        section("Fans also like", "artist"),
        section("Appears On", "album"),
      ],
    },
  );
  const sticky = page.locator(".artist-sticky");
  await expect(sticky).not.toHaveClass(/shown/);
  // Spotify's order: Featuring, then About, then the other shelves.
  const headings = page.locator(
    ".artist-shelf .home-shelf-heading h2, .artist-about > h2",
  );
  await expect(headings).toHaveText([
    "Featuring Test artist",
    "About",
    "Fans also like",
    "Appears On",
  ]);
  // Shelves keep the page's left gutter, aligned with About.
  const aboutLeft = (await page.locator(".artist-about > h2").boundingBox())!.x;
  for (const heading of await page
    .locator(".artist-shelf .home-shelf-heading h2")
    .all())
    expect(Math.abs((await heading.boundingBox())!.x - aboutLeft)).toBeLessThan(
      1,
    );
  // Popular rows name their artists under the title, like Spotify.
  await expect(
    page.locator(".artist-top .track-row .track-artists .artist-link").first(),
  ).toHaveText("Test artist");
  const card = page.locator(".artist-about-card");
  await expect(card.locator(".artist-rank")).toHaveText("#21in the world");
  await expect(card).toContainText("72,847,177 monthly listeners");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "About Test artist" });
  // Spotify's About window is a compact sheet, not most of the screen.
  const sheet = (await dialog.boundingBox())!;
  expect(sheet.width).toBeLessThanOrEqual(900);
  // Its scroller uses the same slim overlay thumb as the panels.
  await expect(dialog).toHaveClass(/overlay-scrolled/);
  await page.screenshot({ path: "target/diagnostics/artist-about.png" });
  await expect(dialog.locator(".artist-fact")).toHaveText([
    "112,804,519Followers",
    "72,847,177Monthly Listeners",
  ]);
  await expect(dialog.locator(".artist-rank")).toHaveText("#21in the world");
  await expect(dialog.locator(".artist-city")).toHaveText(
    "London, GB1,076,135 listeners",
  );
  const photo = dialog.locator(".artist-about-gallery img");
  await expect(photo).toHaveAttribute("src", /one\.svg/);
  await expect(
    dialog.getByRole("button", { name: "Previous photo" }),
  ).toHaveCount(0);
  // Stats and biography sit side by side under the photo, like Spotify.
  const facts = (await dialog.locator(".artist-about-facts").boundingBox())!;
  const text = (await dialog.locator(".artist-about-text").boundingBox())!;
  expect(text.x).toBeGreaterThan(facts.x + facts.width);
  await page.screenshot({ path: "target/diagnostics/artist-about.png" });
  await dialog.getByRole("button", { name: "Next photo" }).click();
  await expect(photo).toHaveAttribute("src", /two\.svg/);
  await expect(
    dialog.getByRole("button", { name: "Previous photo" }),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // A shelf's Show all opens it as a page of its own, like Spotify.
  await page
    .getByRole("region", { name: "Fans also like" })
    .getByRole("button", { name: "Show all" })
    .click();
  await expect(page.locator(".artist-shelf-page h1")).toHaveText(
    "Fans also like",
  );
  await expect(page.locator(".artist-shelf-page .home-card")).not.toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(page.locator(".artist-about > h2")).toBeVisible();

  // The sticky bar appears once the header scrolls away, in both themes.
  await page
    .locator(".browse-scroll")
    .evaluate((node) => node.scrollTo(0, 900));
  await expect(sticky).toHaveClass(/shown/);
  await expect(sticky).toContainText("Test artist");
  await page.evaluate(() =>
    document.querySelector(".application")!.classList.add("liquid-glass"),
  );
  await expect(sticky).toHaveCSS("opacity", "1");
  await page.screenshot({ path: "target/diagnostics/artist-sticky-glass.png" });
  await page.locator(".browse-scroll").evaluate((node) => node.scrollTo(0, 0));
  await expect(sticky).not.toHaveClass(/shown/);

  // Linked artists in the biography open their page.
  await page.locator(".artist-about-card").click();
  await page.getByRole("link", { name: "Mentor" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "browse")
          .at(-1)?.args.key,
    ),
  ).toBe("artist:0123456789abcdefghij07");
});

test("songs Spotify cannot play are dimmed and never start", async ({
  page,
}) => {
  await startClient(page);
  const browse = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1),
  );
  await page.evaluate(
    ({ generation, key, track }) =>
      (window as any).__clientTest.emit({
        type: "tracks",
        key,
        generation,
        offset: 0,
        more: false,
        tracks: [
          {
            ...track,
            uri: "spotify:track:gone",
            name: "Prompting",
            unavailable: true,
          },
          { ...track, uri: "spotify:track:here", name: "Still here" },
        ],
      }),
    { generation: browse.args.generation, key: browse.args.key, track },
  );
  const gone = page.locator(".track-row", { hasText: "Prompting" });
  await expect(gone).toHaveClass(/unavailable/);
  await expect(gone.locator(".track-cell")).toHaveCSS("opacity", "0.45");
  const players = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "player",
        ).length,
    );
  const before = await players();
  await gone.locator(".track-name").dblclick();
  await gone.hover();
  await expect(gone.locator(".row-play")).toBeHidden();
  expect(await players()).toBe(before);
  // Playing a neighbour leaves the unavailable song out of the list.
  await page
    .locator(".track-row", { hasText: "Still here" })
    .locator(".track-name")
    .dblclick();
  await expect.poll(players).toBeGreaterThan(before);
  const request = await page.evaluate(
    () =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .at(-1).args.request,
  );
  expect(JSON.stringify(request)).not.toContain("spotify:track:gone");
});

test("a click highlights a song without a selection bar; a double click plays it", async ({
  page,
}) => {
  await startClient(page);
  const row = page.locator(".track-row").nth(1);
  const top = (await row.boundingBox())!.y;
  await row.locator(".track-name").click();
  await expect(page.locator(".track-row.selected")).toHaveCount(1);
  await expect(row).toHaveClass(/selected/);
  // Nothing appears above the list to push it down.
  await expect(page.locator(".selection-bar")).toHaveCount(0);
  expect((await row.boundingBox())!.y).toBe(top);
  const plays = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "player",
        ).length,
    );
  const before = await plays();
  await row.locator(".track-name").dblclick();
  await page.waitForTimeout(300);
  // A double-click loads the song once, not once per click.
  expect(await plays()).toBe(before + 1);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request.command,
      ),
    )
    .toBeTruthy();
});

test("Liked Songs names its context and its row turns green when playing", async ({
  page,
}) => {
  await startClient(page);
  const row = page.locator(".track-row").nth(1);
  const uri = await row.getAttribute("data-uri");
  await row.locator(".track-name").dblclick();
  const request = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "player")
          .at(-1)?.args.request,
    );
  // Named as Liked Songs, so the backend can play Spotify's collection.
  await expect.poll(request).toMatchObject({
    command: "play_uris",
    context: "liked",
  });
  const sent = await request();
  if (uri) expect(sent.uris[sent.offset]).toBe(uri);
  const context = "spotify:user:test-user:collection";
  await page.evaluate(
    ({ base, track, context }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...base, item: track, is_playing: true, context },
        observed_at: Date.now(),
        changed: true,
        loading: true,
      }),
    { base: emptyState.playback, track, context },
  );
  const liked = page.locator(".library-liked");
  await expect(liked).toHaveClass(/playing/);
  await expect(liked.locator(".library-item strong")).toHaveCSS(
    "color",
    "rgb(30, 215, 96)",
  );
  await expect(liked.getByLabel("Playing")).toBeVisible();
});

test("clicking an artist in a song row opens it without selecting the song", async ({
  page,
}) => {
  await startClient(page);
  await page.locator(".track-row .track-artists .artist-link").first().click();
  await expect(page.locator(".selection-bar")).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "browse")
          .at(-1)?.args.key,
    ),
  ).toMatch(/^artist:/);
});

test("songs select like Spotify: Ctrl, Shift, Ctrl+A, right-click and Escape", async ({
  page,
}) => {
  await startClient(page);
  const rows = page.locator(".track-row");
  const chosen = page.locator(".track-row.selected");
  // A click on the row's blank space selects it alone.
  await rows.nth(0).click({ position: { x: 400, y: 4 } });
  await expect(chosen).toHaveCount(1);
  await rows.nth(2).click({ modifiers: ["Shift"], position: { x: 400, y: 4 } });
  await expect(chosen).toHaveCount(3);
  await rows
    .nth(1)
    .click({ modifiers: ["Control"], position: { x: 400, y: 4 } });
  await expect(chosen).toHaveCount(2);
  await expect(rows.nth(1)).not.toHaveClass(/selected/);
  // Ctrl+A takes every listed song once one is selected.
  await page.keyboard.press("Control+a");
  await expect(chosen).toHaveCount(await rows.count());
  const background = await rows
    .nth(0)
    .evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(background).toBe("rgba(255, 255, 255, 0.3)");
  // Right-clicking a selected song acts on the whole selection.
  await rows.nth(1).click({ button: "right", position: { x: 400, y: 4 } });
  const menu = page.getByRole("menu", { name: "Song actions" });
  await expect(
    menu.getByRole("menuitem", { name: "Copy song IDs" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(chosen).toHaveCount(0);
  // Right-clicking an unselected song highlights it alone.
  await rows.nth(3).click({ button: "right", position: { x: 400, y: 4 } });
  await expect(chosen).toHaveCount(1);
  await expect(rows.nth(3)).toHaveClass(/selected/);
  await expect(
    menu.getByRole("menuitem", { name: "Copy song ID" }),
  ).toBeVisible();
});

test("song rows link only the album name and underline artist and album, not the title", async ({
  page,
}) => {
  await startClient(page);
  const row = page.locator(".track-row").nth(1);
  const album = row.locator(".album-link");
  const width = await album.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return {
      link: node.getBoundingClientRect().width,
      text: range.getBoundingClientRect().width,
    };
  });
  expect(width.link).toBeLessThanOrEqual(width.text + 1);
  const underline = async (locator: Locator) => {
    await locator.hover();
    return locator.evaluate(
      (node) => getComputedStyle(node).textDecorationLine,
    );
  };
  expect(await underline(row.locator(".track-name"))).toBe("none");
  expect(await underline(row.locator(".artist-link").first())).toBe(
    "underline",
  );
  expect(await underline(album)).toBe("underline");
});

test("Bulk Load saves named songs and matches the rest by search", async ({
  page,
}) => {
  await startClient(page);
  const found = {
    ...track,
    name: "Sugar",
    uri: "spotify:track:5ogX0dWpsMy0zYuCuAo6qc",
  };
  const live = {
    ...track,
    name: "Sugar (Live)",
    uri: "spotify:track:1111111111111111111111",
  };
  await page.evaluate(
    ({ track, found, live }) => {
      const test = (window as any).__clientTest;
      test.answers = {
        ...test.answers,
        bulk_lyrics: [
          { filename: "named.ttml", song: track, query: "", error: null },
          {
            filename: "Sugar - System Of A Down.ttml",
            song: null,
            query: "Sugar System Of A Down",
            error: null,
          },
          {
            filename: "broken.ttml",
            song: null,
            query: "broken",
            error: "Invalid TTML XML",
            unreadable: true,
          },
        ],
        search_page: { results: { tracks: [found, live] }, more: false },
        attach_lyrics: null,
      };
    },
    { track, found, live },
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  // The lyrics toolbar fades out until the pointer moves over the lyrics.
  await expect(async () => {
    await page.locator(".lyrics-page").dispatchEvent("mousemove");
    await page.getByTitle("Load TTML", { exact: true }).click({ timeout: 600 });
  }).toPass();
  const dialog = page.getByRole("dialog", { name: "Load TTML" });
  await expect(dialog.getByRole("button", { name: "Bulk Load" })).toBeVisible();
  const ttml = '<tt xmlns="http://www.w3.org/ns/ttml"><body/></tt>';
  await dialog.getByLabel("Lyric files").setInputFiles([
    {
      name: "named.ttml",
      mimeType: "application/ttml+xml",
      buffer: Buffer.from(ttml),
    },
    {
      name: "Sugar - System Of A Down.ttml",
      mimeType: "application/ttml+xml",
      buffer: Buffer.from(ttml),
    },
    {
      name: "broken.ttml",
      mimeType: "application/ttml+xml",
      buffer: Buffer.from("<tt"),
    },
  ]);
  const bulk = page.getByRole("dialog", { name: "Bulk Load" });
  await expect(bulk).toContainText("Song 1 of 1 to match · 1 saved");
  const sent = await page.evaluate(
    () =>
      (window as any).__clientTest.commands.find(
        (entry: any) => entry.command === "bulk_lyrics",
      )?.args,
  );
  expect(sent.files.map((file: any) => file.filename)).toEqual([
    "named.ttml",
    "Sugar - System Of A Down.ttml",
    "broken.ttml",
  ]);
  expect(sent.files[0].contents).toBe(ttml);
  // One file at a time, searched straight away with the words it gave.
  await expect(
    bulk.getByLabel("Song for Sugar - System Of A Down.ttml"),
  ).toHaveValue("Sugar System Of A Down");
  const searched = await page.evaluate(
    () =>
      (window as any).__clientTest.commands.find(
        (entry: any) => entry.command === "search_page",
      )?.args,
  );
  expect(searched.query).toBe("Sugar System Of A Down");
  // Several releases of one song can share the file.
  const sugar = bulk.getByRole("checkbox", { name: /^Use Sugar by/ });
  const sugarLive = bulk.getByRole("checkbox", { name: /^Use Sugar \(Live\)/ });
  await sugar.click();
  await sugarLive.click();
  await sugarLive.click();
  await expect(sugarLive).toHaveAttribute("aria-checked", "false");
  await expect(
    bulk.getByRole("button", { name: "Save for 1 song" }),
  ).toBeVisible();
  await sugarLive.click();
  await bulk.getByRole("button", { name: "Save for 2 songs" }).click();
  // A file that can't be read is listed, never matched to a song.
  await expect(bulk).toContainText("2 of 3 saved");
  await expect(bulk).toContainText("Invalid TTML XML");
  await expect(bulk).toContainText("Saved for Timing test");
  await expect(bulk).toContainText("Saved for Sugar · Test artist and 1 more");
  await bulk.getByRole("button", { name: "Done" }).click();
  await expect(bulk).toBeHidden();
  const uris = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "attach_lyrics")
      .map((entry: any) => entry.args.track.uri),
  );
  expect(uris).toEqual([found.uri, live.uri]);
  const attached = await page.evaluate(
    () =>
      (window as any).__clientTest.commands.find(
        (entry: any) => entry.command === "attach_lyrics",
      )?.args,
  );
  expect(attached.filename).toBe("Sugar - System Of A Down.ttml");
  expect(attached.track.uri).toBe(found.uri);
});

test("saved lyrics that can't be read say so and can be retried", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    (window as any).__clientTest.savedLyricsError = "Disk unavailable";
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  // The lyrics toolbar fades out until the pointer moves over the lyrics.
  await expect(async () => {
    await page.locator(".lyrics-page").dispatchEvent("mousemove");
    await page.getByTitle("Load TTML", { exact: true }).click({ timeout: 600 });
  }).toPass();
  await page.getByRole("button", { name: "TTML Database" }).click();
  const dialog = page.getByRole("dialog", { name: "TTML Database" });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(dialog.getByRole("alert")).toContainText("Disk unavailable");
  await page.evaluate(() => {
    (window as any).__clientTest.savedLyricsError = undefined;
  });
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog).toContainText("No saved lyrics yet");
});

test("Load TTML offers Spicy Lyrics' load modes, reset and saved lyrics", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.getByTitle("Load TTML", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Load TTML" });
  await expect(dialog).toContainText("For: Timing test");
  // The title sits level with the close button.
  const heading = (await dialog.locator(".load-ttml-head h2").boundingBox())!;
  const close = (await dialog
    .getByRole("button", { name: "Close" })
    .boundingBox())!;
  expect(
    Math.abs(heading.y + heading.height / 2 - (close.y + close.height / 2)),
  ).toBeLessThan(2);
  await expect(dialog.locator(".load-ttml-mode strong")).toHaveText([
    "Persistent Load",
    "Temporary Load",
    "Session Load",
    "Submit to Lyssna",
  ]);
  const reviewer = dialog.getByRole("button", { name: "TTML Reviewer" });
  await expect(reviewer).toHaveText("Off");
  await reviewer.click();
  await page.getByRole("option", { name: "Temporary loads" }).click();
  await expect(reviewer).toHaveText("Temporary loads");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await reviewer.press("ArrowDown");
  await expect(reviewer).toHaveText("All loaded TTML");
  await reviewer.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await reviewer.press("ArrowUp");
  await reviewer.press("ArrowUp");
  await expect(reviewer).toHaveText("Off");
  const changes = dialog.getByRole("button", { name: "What does it change?" });
  await changes.click();
  await expect(changes).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.locator("#ttml-reviewer-changes")).toContainText(
    "Space Gravity",
  );
  // Shown to everyone, but only Uploaders and above can use it.
  const submit = dialog.getByRole("button", { name: /Submit to Lyssna/ });
  await expect(submit).toBeDisabled();
  await expect(submit).toContainText("Sign in to Lyssna in Settings");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.evaluate(
    () => ((window as any).__lyssnaAccount = { role: "user" }),
  );
  await page.getByTitle("Load TTML", { exact: true }).click();
  await expect(submit).toBeDisabled();
  await expect(submit).toContainText("Only Uploaders and above");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.evaluate(
    () => ((window as any).__lyssnaAccount = { role: "uploader" }),
  );
  // Showing Apple Music lyrics from Lyssna, the upload names them as its base.
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Apple Music (via Lyssna)",
        synced: true,
        instrumental: false,
        lines: [],
        apple_original: { apple_id: "1440857781", sha256: "abc" },
      },
    });
  }, track.uri);
  await page.getByTitle("Load TTML", { exact: true }).click();
  await expect(submit).toBeEnabled();
  const submitChooser = page.waitForEvent("filechooser");
  await submit.click();
  await (
    await submitChooser
  ).setFiles({
    name: "song.ttml",
    mimeType: "application/ttml+xml",
    buffer: Buffer.from(
      '<tt><body><div><p begin="1s" end="2s">Hi</p></div></body></tt>',
    ),
  });
  await expect(
    page.getByText("Timing test is waiting for review on Lyssna."),
  ).toBeVisible();
  await page.getByTitle("Load TTML", { exact: true }).click();
  const last = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .at(-1)?.args,
      command,
    );
  expect((await last("lyssna_submit")).appleOriginal).toEqual({
    apple_id: "1440857781",
    sha256: "abc",
  });
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: /Session Load/ }).click();
  await (
    await chooser
  ).setFiles({
    name: "song.ttml",
    mimeType: "application/ttml+xml",
    buffer: Buffer.from(
      '<tt><body><div><p begin="1s" end="2s">Hi</p></div></body></tt>',
    ),
  });
  await expect
    .poll(() => last("import_lyrics"))
    .toMatchObject({
      filename: "song.ttml",
      mode: "session",
    });
  await expect(dialog).toHaveCount(0);

  await page.getByTitle("Load TTML", { exact: true }).click();
  await dialog.getByRole("button", { name: "TTML Database" }).click();
  const database = page.getByRole("dialog", { name: "TTML Database" });
  await expect(database).toContainText("No saved lyrics yet");
  // The title lines up with the close button, and Back, search and Reset
  // share one row, as in Spicy Lyrics.
  const middle = async (locator: any) => {
    const box = (await locator.boundingBox())!;
    return box.y + box.height / 2;
  };
  const title = await middle(database.locator(".load-ttml-head h2"));
  expect(
    Math.abs(
      title - (await middle(database.getByRole("button", { name: "Close" }))),
    ),
  ).toBeLessThan(2);
  const back = await middle(
    database.getByRole("button", { name: "Back to Load TTML" }),
  );
  for (const control of [
    database.getByLabel("Search saved lyrics"),
    database.getByRole("button", { name: "Reset TTML" }),
  ])
    expect(Math.abs((await middle(control)) - back)).toBeLessThan(2);
  await database.getByRole("button", { name: "Back to Load TTML" }).click();
  await dialog.getByRole("button", { name: "Reset TTML" }).click();
  await expect.poll(() => last("reset_lyrics")).not.toBeUndefined();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() =>
    document.querySelector(".application")!.classList.add("liquid-glass"),
  );
  await page.getByTitle("Load TTML", { exact: true }).click();
  // Glass: a translucent sheet over a backdrop that dims without blurring,
  // so the ambience shows through.
  await expect(page.locator(".load-ttml-backdrop")).toHaveCSS(
    "backdrop-filter",
    "none",
  );
  const fill = await dialog.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  expect(Number(fill.match(/[\d.]+(?=\)$)/)?.[0] ?? 1)).toBeLessThan(0.6);
  await page.screenshot({ path: "target/diagnostics/load-ttml-glass.png" });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("playlists show Date added and sort by oldest added", async ({ page }) => {
  await startClient(page);
  await expect(page.locator(".dated-table .track-table-head")).toContainText(
    "Date added",
  );
  await page.evaluate(
    ({ track, generation }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "tracks",
        key: "liked",
        generation,
        offset: 0,
        more: false,
        tracks: [
          {
            ...track,
            uri: "spotify:track:new",
            name: "Newer",
            added_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          },
          {
            ...track,
            uri: "spotify:track:old",
            name: "Older",
            added_at: "2024-03-13T00:54:46Z",
          },
        ],
      });
    },
    {
      track,
      generation: await page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1).args.generation,
      ),
    },
  );
  const rows = page.locator(".track-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator(".track-added")).toHaveText("3 days ago");
  await expect(rows.nth(1).locator(".track-added")).toContainText("2024");
  await page.getByTitle("Sort and filter").click();
  await page.getByRole("button", { name: "Oldest added" }).click();
  await expect(rows.nth(0)).toContainText("Older");
});

test("song row covers load a small Spotify size without sizes=auto", async ({
  page,
}) => {
  // Cover files are not fetched in this test; only the chosen URL matters.
  await page.route("https://i.scdn.co/**", (route) => route.abort());
  await startClient(page);
  const id = "b11c3ab5cb818192b7a61fdd";
  await page.evaluate(
    ({ track, id, generation }) => {
      (window as any).__clientTest.emit({
        type: "tracks",
        key: "liked",
        generation,
        offset: 0,
        more: false,
        tracks: [
          {
            ...track,
            album: {
              ...track.album,
              images: [
                { url: `https://i.scdn.co/image/ab67616d0000b273${id}` },
              ],
            },
          },
        ],
      });
    },
    {
      track,
      id,
      generation: await page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1).args.generation,
      ),
    },
  );
  const cover = page.locator(".track-row .cover img").first();
  // A 40-pixel row cover takes Spotify's 64-pixel file, not the 640 one.
  await expect(cover).toHaveAttribute(
    "src",
    `https://i.scdn.co/image/ab67616d00004851${id}`,
  );
  // sizes="auto" keeps removed images alive in Chromium; never use it.
  await expect(page.locator("img[sizes]")).toHaveCount(0);
});

for (const route of ["liked", "playlist:0123456789abcdefghijkl"]) {
  test(`long collection ${route.split(":")[0]} stays visible after leaving lyrics`, async ({
    page,
  }) => {
    await startClient(page, route);
    await expect(page.locator(".track-row")).toHaveCount(150);
    await page.evaluate(
      ({ track }) => {
        const host = (window as any).__clientTest;
        const browse = host.commands
          .filter((entry: any) => entry.command === "browse")
          .at(-1).args;
        host.emit({
          type: "tracks",
          key: browse.key,
          generation: browse.generation,
          offset: 0,
          more: false,
          tracks: Array.from({ length: 804 }, (_, index) => ({
            ...track,
            uri: `spotify:track:long${index}`,
            name: `Long song ${index + 1}`,
          })),
        });
      },
      { track },
    );
    const scroller = page.locator(".browse-scroll");
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(
      page.getByText("Long song 804", { exact: true }),
    ).toBeVisible();
    await page.getByTitle("Lyrics", { exact: true }).click();
    await expect(page.locator(".lyrics-page")).toBeVisible();
    await page.getByTitle("Lyrics", { exact: true }).click();
    await expect(
      page.getByText("Long song 804", { exact: true }),
    ).toBeInViewport();
    expect(await page.locator(".track-row").count()).toBeLessThan(120);
    await scroller.evaluate((element) => {
      element.scrollTop = 20_000;
    });
    await expect(page.getByText("Long song 330", { exact: true })).toBeAttached();
    await page.getByTitle("Lyrics", { exact: true }).click();
    await expect(page.locator(".lyrics-page")).toBeVisible();
    await page.getByTitle("Lyrics", { exact: true }).click();
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(20_000);
    // Opening another page from lyrics still starts at its top.
    await page.getByTitle("Lyrics", { exact: true }).click();
    await page.locator(".home-button").click();
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(0);
  });
}

test("public playlist outside the library shows its creator name and avatar", async ({
  page,
}) => {
  await startClient(page, "playlist:0123456789abcdefghijkl");
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const browse = host.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1).args;
    host.emit({
      type: "browse_info",
      generation: browse.generation,
      info: {
        key: browse.key,
        title: "Public playlist",
        subtitle: "A public collection",
        images: [],
        albums: [],
        playlist: {
          owner: "public-owner-id",
          total_tracks: 150,
          format: "",
          owner_profile: {
            id: "public-owner-id",
            display_name: "Maya Chen",
            images: [
              { url: "https://artwork.example.test/public-owner-avatar" },
            ],
          },
        },
      },
    });
  });
  await expect(page.locator(".hero-meta")).toContainText("Maya Chen");
  await expect(page.locator(".hero-meta")).not.toContainText("public-owner-id");
  await expect(page.locator(".hero-owner")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".hero-owner")
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
});

test("playlist creator profile cannot replace a different owner", async ({
  page,
}) => {
  await startClient(page, "playlist:0123456789abcdefghijkl");
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const browse = host.commands
      .filter((entry: any) => entry.command === "browse")
      .at(-1).args;
    host.emit({
      type: "browse_info",
      generation: browse.generation,
      info: {
        key: browse.key,
        title: "Public playlist",
        subtitle: "",
        images: [],
        albums: [],
        playlist: {
          owner: "public-owner-id",
          total_tracks: 150,
          format: "",
          owner_profile: {
            id: "different-owner",
            display_name: "Unrelated person",
            images: [{ url: "https://artwork.example.test/unrelated-avatar" }],
          },
        },
      },
    });
  });
  await expect(page.locator(".hero-meta")).toContainText("public-owner-id");
  await expect(page.locator(".hero-meta")).not.toContainText(
    "Unrelated person",
  );
  await expect(page.locator(".hero-owner")).toHaveCount(0);
});

test("long playlists render only the rows near the viewport", async ({
  page,
}) => {
  await startClient(page);
  const count = 800;
  await page.evaluate(
    ({ track, count }) => {
      const host = (window as any).__clientTest;
      const browse = host.commands
        .filter((entry: any) => entry.command === "browse")
        .at(-1).args;
      host.emit({
        type: "tracks",
        key: browse.key,
        generation: browse.generation,
        offset: 0,
        more: false,
        tracks: Array.from({ length: count }, (_, index) => ({
          ...track,
          id: `long${index}`,
          uri: `spotify:track:long${index}`,
          name: `Long song ${index + 1}`,
        })),
      });
    },
    { track, count },
  );
  const rows = page.locator(".track-row");
  await expect(rows.first()).toContainText("Long song 1");
  // Every song is loaded, but only a window of rows is in the page.
  expect(await rows.count()).toBeLessThan(120);
  const scroller = page.locator(".browse-scroll");
  // The list keeps its full height so the scrollbar matches 800 songs.
  expect(
    await scroller.evaluate((element) => element.scrollHeight),
  ).toBeGreaterThan(count * 50);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.getByText("Long song 800", { exact: true })).toBeVisible();
  expect(await rows.count()).toBeLessThan(120);
  // Rows keep their place in the list for playback and selection.
  await expect(
    page
      .locator(".track-row", { hasText: "Long song 800" })
      .locator(".track-number"),
  ).toContainText("800");
});

test("Settings shows the song cache size and clears it", async ({ page }) => {
  await startClient(page);
  await page.evaluate(
    () => ((window as any).__clientTest.cacheBytes = 734_003_200),
  );
  await openSettings(page, "Playback");
  await expect(page.getByText("Cache: 700 MB")).toBeVisible();
  await page.getByRole("button", { name: "Clear cache" }).click();
  await expect(page.getByText("Cache: 0 MB")).toBeVisible();
  await expect(page.getByText("Cleared 700 MB of cached songs.")).toBeVisible();
});

test("updates can be downloaded manually before installing and restarting", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page);
  await page
    .getByRole("switch", {
      name: "Download updates automatically",
      exact: true,
    })
    .uncheck();
  const action = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "app_update")
          .at(-1)?.args.action,
    );
  await page
    .getByRole("button", { name: "Check for updates", exact: true })
    .click();
  await expect.poll(action).toBe("check");
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "update",
      status: "Update available",
      version: "0.2.0",
    }),
  );
  await page
    .getByRole("complementary", { name: "Lyssna update" })
    .getByRole("button", { name: "Details" })
    .click();
  await page
    .getByRole("dialog", { name: "Lyssna 0.2.0 is available" })
    .getByRole("button", { name: "Download update", exact: true })
    .click();
  await expect.poll(action).toBe("download");
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "update",
      status: "Ready to install",
      version: "0.2.0",
    }),
  );
  await page
    .getByRole("dialog", { name: "Lyssna 0.2.0 is ready to install" })
    .getByRole("button", { name: "Install and restart", exact: true })
    .click();
  await expect.poll(action).toBe("install");
});

test("update prompt lists each change and shows download progress", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page);
  await page
    .getByRole("switch", {
      name: "Download updates automatically",
      exact: true,
    })
    .uncheck();
  await page.keyboard.press("Escape");
  const emit = (status: string) =>
    page.evaluate(
      (status) =>
        (window as any).__clientTest.emit({
          type: "update",
          status,
          version: "0.5.0",
          notes: [
            "- First change.",
            "Second change.",
            "",
            "• Third change.",
          ].join(String.fromCharCode(10)),
        }),
      status,
    );
  await emit("Update available");
  await page
    .getByRole("complementary", { name: "Lyssna update" })
    .getByRole("button", { name: "Details" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Lyssna 0.5.0 is available",
  });
  await expect(dialog.getByRole("listitem")).toHaveText([
    "First change.",
    "Second change.",
    "Third change.",
  ]);
  // The title already says it is available, and nothing is ringed on open.
  await expect(dialog.getByRole("status")).toBeHidden();
  expect(
    await dialog.evaluate((element) => document.activeElement === element),
  ).toBe(true);
  await emit("Downloading update · 42%");
  const bar = dialog.getByRole("progressbar", { name: "Downloading update" });
  await expect(bar).toHaveAttribute("aria-valuenow", "42");
  await expect(dialog.getByRole("status")).toBeHidden();
  await emit("Ready to install");
  await expect(
    page.getByRole("dialog", { name: "Lyssna 0.5.0 is ready to install" }),
  ).toContainText("Download verified. Ready to install.");
  await expect(bar).toHaveCount(0);
});

test("startup updates show a toast, keep notes inert and respect Not now", async ({
  page,
}) => {
  await startClient(page);
  const notes =
    'New features. <img src="https://example.test/tracker" onerror="alert(1)">';
  const offer = (version: string) =>
    page.evaluate(
      ({ version, notes }) =>
        (window as any).__clientTest.emit({
          type: "update",
          status: "Ready to install",
          version,
          notes,
        }),
      { version, notes },
    );
  await offer("0.2.0");
  const toast = page.getByRole("complementary", { name: "Lyssna update" });
  await expect(toast).toContainText("Lyssna 0.2.0 is ready");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeHidden();
  await toast.getByRole("button", { name: "Details" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`You're using version ${appVersion}`);
  await expect(
    dialog.getByRole("region", { name: "Release notes" }),
  ).toContainText(notes);
  await expect(dialog.locator("img")).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "app_update",
        ).length,
    ),
  ).toBe(0);
  for (let count = 0; count < 4; count++) {
    await page.keyboard.press("Tab");
    expect(
      await dialog.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    ).toBe(true);
  }
  // Space activates modal controls rather than the global playback shortcut.
  await dialog.getByRole("button", { name: "Not now" }).focus();
  await page.keyboard.press("Space");
  await expect(dialog).toBeHidden();
  await offer("0.2.0");
  await expect(dialog).toBeHidden();
  await expect(toast).toBeHidden();
  await offer("0.3.0");
  await toast.getByRole("button", { name: "Details" }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("dismissing the update toast nudges once and keeps the update for after restart", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "update",
      status: "Ready to install",
      version: "9.9.9",
      notes: "Faster start.",
    }),
  );
  const toast = page.getByRole("complementary", { name: "Lyssna update" });
  await toast.getByRole("button", { name: "Dismiss update" }).click();
  await expect(toast).toContainText(`Staying on ${appVersion}`);
  await toast.getByRole("button", { name: "Dismiss update" }).click();
  await expect(toast).toBeHidden();
  const pending = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("lyssna.pending-update") ?? "null"),
  );
  expect(pending).toEqual({
    from: appVersion,
    to: "9.9.9",
    notes: "Faster start.",
  });
});

test("after restarting on a new release, Lyssna says what changed once", async ({
  page,
}) => {
  await page.addInitScript(
    (version) =>
      localStorage.setItem(
        "lyssna.pending-update",
        JSON.stringify({ from: "0.0.1", to: version, notes: "Faster start." }),
      ),
    appVersion,
  );
  await startClient(page);
  const updated = page.getByRole("dialog", {
    name: `Updated to ${appVersion}`,
  });
  await expect(updated).toContainText("You were on 0.0.1.");
  await expect(
    updated.getByRole("region", { name: "Release notes" }),
  ).toContainText("Faster start.");
  await updated.getByRole("button", { name: "Got it" }).click();
  await expect(updated).toBeHidden();
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.pending-update")),
  ).toBeNull();
});

test("Your Library covers show a play button for playlists and Liked Songs", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library",
      playlists: [
        {
          id: "4123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    }),
  );
  const lastPlayer = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "player")
          .at(-1)?.args.request,
    );
  const route = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "browse")
          .at(-1)?.args.key,
    );
  const before = await route();
  const row = page.locator(
    '.library-row[data-playlist-id="4123456789abcdefghijkl"]',
  );
  const playRoadTrip = row.getByRole("button", { name: "Play Road trip" });
  await expect(playRoadTrip).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(playRoadTrip).toHaveCSS("opacity", "1");
  await playRoadTrip.click();
  // Starts the playlist without leaving the current page.
  await expect.poll(lastPlayer).toMatchObject({
    command: "play_home",
    context: "spotify:playlist:4123456789abcdefghijkl",
  });
  expect(await route()).toBe(before);
  // DJ starts from its own row; it has no cover play button.
  await expect(page.getByRole("button", { name: "Play DJ" })).toHaveCount(0);
  // From another page, Liked Songs opens and starts its first song.
  await page.locator(".home-button").click();
  await expect.poll(route).toBe("home");
  await page.locator(".library-liked").hover();
  await page
    .locator(".library-cover-play[aria-label='Play Liked Songs']")
    .click();
  await expect.poll(route).toBe("liked");
  await expect.poll(lastPlayer).toMatchObject({
    command: "play_uris",
    context: "liked",
  });
});

test("lyrics toolbar sits over the cover art and follows it when flipped", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyrics-album")).toBeVisible();
  const layout = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const page = box(".lyrics-page");
      const album = box(".lyrics-album");
      const toolbar = box(".lyrics-toolbar");
      return {
        albumRight: album.left > page.left + page.width / 2,
        // One row of buttons, never wrapped.
        oneRow: toolbar.height < 60,
        // Starts at the artwork's outer edge and runs inward, as in Lyssna Lyrics.
        toolbarRight: Math.abs(page.right - 16 - toolbar.right) < 3,
        toolbarLeft: Math.abs(toolbar.left - page.left - 16) < 3,
      };
    });
  await expect.poll(layout).toEqual({
    albumRight: false,
    oneRow: true,
    toolbarRight: false,
    toolbarLeft: true,
  });
  // The flip animates: the browser's transition starts and is not skipped.
  await page.evaluate(() => {
    const original = (document as any).startViewTransition.bind(document);
    (window as any).__transitions = [];
    (document as any).startViewTransition = (callback: () => void) => {
      const transition = original(callback);
      (window as any).__transitions.push(
        transition.ready.then(
          () => "ran",
          (error: Error) => error.name,
        ),
      );
      return transition;
    };
  });
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Artwork on the right", { exact: true })
    .click();
  expect(
    await page.evaluate(() => Promise.all((window as any).__transitions)),
  ).toEqual(["ran"]);
  await expect.poll(layout).toEqual({
    albumRight: true,
    oneRow: true,
    toolbarRight: true,
    toolbarLeft: false,
  });
});

test("Home artist cards open with their name and photo at once and prefetch on hover", async ({
  page,
}) => {
  await startClient(page, "home");
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "home",
      page: {
        account: "test-user",
        greeting: "Hello",
        cached: false,
        sections: [
          {
            uri: "artists",
            title: "Your favourite artists",
            subtitle: "",
            items: [
              {
                uri: "spotify:artist:3123456789abcdefghijkl",
                route: "artist:3123456789abcdefghijkl",
                name: "Card artist",
                subtitle: "Artist",
                images: [
                  { url: "https://artwork.example.test/card-artist.svg" },
                ],
                kind: "artist",
                playable: true,
                format: "",
              },
            ],
          },
        ],
      },
    }),
  );
  // A one-card section shows large, as Spotify's featured shelf.
  const card = page.getByRole("region", { name: "Your favourite artists" });
  await card.hover();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) =>
            entry.command === "prefetch_page" &&
            entry.args.key === "artist:3123456789abcdefghijkl",
        ),
      ),
    )
    .toBe(true);
  await card.getByRole("button", { name: "Card artist", exact: true }).click();
  // Spotify has not answered yet: the card's own name and photo show.
  await expect(page.locator(".hero-copy h1")).toHaveText("Card artist");
  await expect(page.locator(".hero-cover img")).toHaveAttribute(
    "src",
    /card-artist\.svg/,
  );
});

test("TTML Database lists covers and plays, downloads and filters saved lyrics", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    (window as any).__clientTest.savedLyrics = [
      {
        key: "a".repeat(64),
        uri: "spotify:track:0123456789abcdefghijk1",
        name: "Saved song",
        artists: "Artist",
        kind: "ttml",
        saved_at: 2,
        image: "https://artwork.example.test/saved.svg",
      },
      {
        key: "b".repeat(64),
        uri: "spotify:track:0123456789abcdefghijk2",
        name: "Other tune",
        artists: "Someone",
        kind: "lrc",
        saved_at: 1,
      },
    ];
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.getByTitle("Load TTML", { exact: true }).click();
  await page
    .getByRole("dialog", { name: "Load TTML" })
    .getByRole("button", { name: "TTML Database" })
    .click();
  const database = page.getByRole("dialog", { name: "TTML Database" });
  const rows = database.locator(".load-ttml-saved li");
  await expect(rows).toHaveCount(2);
  // The list fades out at the bottom instead of cutting rows off.
  expect(
    await database
      .locator(".load-ttml-saved")
      .evaluate((list) => getComputedStyle(list).maskImage),
  ).toContain("linear-gradient");
  await expect(rows.first().locator("img")).toHaveAttribute(
    "src",
    /saved\.svg/,
  );
  // A song without known art keeps a placeholder of the same size.
  await expect(rows.nth(1).locator(".load-ttml-art")).toBeVisible();
  await database.getByRole("button", { name: "Play Saved song" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({
      command: "play",
      uri: "spotify:track:0123456789abcdefghijk1",
    });
  const download = page.waitForEvent("download");
  await database
    .getByRole("button", { name: "Download lyrics for Saved song" })
    .click();
  expect((await download).suggestedFilename()).toBe("Saved song - Artist.ttml");
  await page.evaluate(() =>
    document.querySelector(".application")!.classList.add("liquid-glass"),
  );
  await page.screenshot({ path: "target/diagnostics/ttml-database.png" });
  await database.getByLabel("Search saved lyrics").fill("other");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Other tune");
});

test("compact lyrics run the toolbar down the right edge", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Compact lyrics", { exact: true })
    .click();
  const layout = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const toolbar = box(".lyrics-toolbar");
      const album = box(".lyrics-album");
      const page = box(".lyrics-page");
      const lines = document
        .querySelector(".lyrics-body")!
        .getBoundingClientRect();
      return {
        // A column at the right edge, top to bottom.
        vertical: toolbar.height > toolbar.width * 3,
        atRight: page.right - toolbar.right < 20,
        // Clear of the song header and the lyrics.
        clearOfHeader: toolbar.left >= album.right - 1,
        clearOfLyrics: toolbar.left >= lines.right - 1,
        // The header still gets most of the width.
        wideHeader: album.width > page.width * 0.7,
      };
    });
  await expect.poll(layout).toEqual({
    vertical: true,
    atRight: true,
    clearOfHeader: true,
    clearOfLyrics: true,
    wideHeader: true,
  });
  await page.waitForTimeout(500);
  await page.mouse.move(800, 500);
  await page.mouse.move(820, 520);
  await page.screenshot({ path: "target/diagnostics/compact-lyrics.png" });
});

test("lyrics toolbar fades in on pointer movement and out a second later", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const toolbar = page.getByRole("toolbar", { name: "Lyrics" });
  const lyrics = page.locator(".lyrics-page");
  const opacity = () =>
    toolbar.evaluate((element) => Number(getComputedStyle(element).opacity));
  const box = (await lyrics.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2);
  await expect.poll(opacity).toBe(1);
  // Still pointer: it fades after a second.
  await expect.poll(opacity, { timeout: 4000 }).toBe(0);
  // Resting on the toolbar keeps it, darkened but still see-through.
  await toolbar.hover();
  await expect.poll(opacity).toBe(1);
  await page.waitForTimeout(1300);
  expect(await opacity()).toBe(1);
  const background = await toolbar.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  const alpha = Number(background.match(/[\d.]+(?=\)$)/)?.[0] ?? 1);
  expect(alpha).toBeGreaterThan(0.2);
  expect(alpha).toBeLessThan(0.6);
  // Leaving the lyrics hides it at once.
  await page.mouse.move(5, 5);
  await expect.poll(opacity).toBe(0);
});

test("closing and opening Now playing resizes the page as it slides", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  const toggle = page
    .locator(".player-bar")
    .getByTitle("Now playing", { exact: true });
  const panel = page.locator("aside.now-playing");
  const width = () =>
    page.evaluate(
      () =>
        document.querySelector(".center-panel")!.getBoundingClientRect().width,
    );
  await expect(panel).toHaveCount(1);
  const narrow = await width();
  const sample = async () => {
    const widths: number[] = [];
    for (let frame = 0; frame < 12; frame++) {
      widths.push(await width());
      await page.waitForTimeout(25);
    }
    return widths;
  };
  await toggle.click();
  const closing = await sample();
  await expect(panel).toHaveCount(0);
  const wide = await width();
  expect(wide).toBeGreaterThan(narrow + 200);
  // The page grows frame by frame instead of jumping to its new width.
  expect(closing.some((value) => value > narrow + 5 && value < wide - 5)).toBe(
    true,
  );
  await toggle.click();
  await expect(panel).toHaveCount(1);
  const opening = await sample();
  expect(opening.some((value) => value > narrow + 5 && value < wide - 5)).toBe(
    true,
  );
  await expect.poll(width).toBeCloseTo(narrow, 0);
  // Toggling mid-slide turns it around instead of stacking slides.
  await toggle.click();
  await page.waitForTimeout(120);
  await toggle.click();
  await page.waitForTimeout(600);
  await expect(panel).toHaveCount(1);
  await expect.poll(width).toBeCloseTo(narrow, 0);
  await toggle.click();
  await page.waitForTimeout(120);
  await toggle.click();
  await page.waitForTimeout(120);
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect.poll(width).toBeCloseTo(wide, 0);
  await toggle.click();
  await expect.poll(width).toBeCloseTo(narrow, 0);
  await expect(page.locator(".workspace[data-sliding]")).toHaveCount(0);
  // Swapping what the open panel shows applies at once.
  const bell = page.locator(".whats-new-button");
  await bell.click();
  await expect(page.locator(".review-sidebar .whats-new-panel")).toBeVisible();
  expect(await width()).toBeCloseTo(narrow, 0);
  await bell.click();
  await expect(page.locator(".review-sidebar")).toHaveCount(0);
  await expect(panel).toHaveCount(1);
});

test("lyrics toolbar icons animate their parts on hover", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const toolbar = page.getByRole("toolbar", { name: "Lyrics" });
  const scaleOf = (selector: string) =>
    page.evaluate((selector) => {
      const value = getComputedStyle(document.querySelector(selector)!).scale;
      return value === "none" ? 1 : Number(value.split(" ")[0]);
    }, selector);
  const front = async () =>
    (await scaleOf("[data-icon='romanized'] .part-symbol")) >
    (await scaleOf("[data-icon='romanized'] .part-latin"))
      ? "symbol"
      : "latin";
  // The A is in front until hovered; romanizing keeps the symbol in front.
  await page.mouse.move(5, 5);
  await expect.poll(front).toBe("latin");
  const translate = toolbar.getByTitle("Romanization", { exact: true });
  await translate.hover();
  await expect.poll(front).toBe("symbol");
  await translate.click();
  await page.mouse.move(5, 5);
  await expect.poll(front).toBe("symbol");
  await translate.hover();
  await translate.click();
  await page.mouse.move(5, 5);
  await expect.poll(front).toBe("latin");
  // The other icons ease into a pose of their own and hold it while hovered.
  for (const [icon, part] of [
    ["upload", ".part-arrow"],
    ["retry", ".part-spinner"],
    ["fullscreen", ".part-corner-out"],
    ["lyrics_artwork_right", ".part-left"],
    ["experimental_word_sync", ".part-bar"],
  ]) {
    const pose = () =>
      page.evaluate(
        ({ icon, part }) => {
          const style = getComputedStyle(
            document.querySelector(`[data-icon="${icon}"] ${part}`)!,
          );
          return [style.translate, style.rotate, style.scale].join(" ");
        },
        { icon, part },
      );
    const rest = await pose();
    await toolbar.locator(`[data-icon="${icon}"]`).hover();
    await page.waitForTimeout(400);
    expect(await pose()).not.toBe(rest);
    expect(await pose()).toBe(await pose());
  }
});

test("the top-left menu opens File, Edit, View, Playback and Help", async ({
  page,
}) => {
  await startClient(page);
  await expect(page.locator(".topbar .logo")).toHaveCount(0);
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await menu.click();
  const groups = page.getByRole("menu", { name: "Menu", exact: true });
  await expect(groups.getByRole("menuitem")).toHaveText([
    "File",
    "Edit",
    "View",
    "Playback",
    "Help",
  ]);
  const commands = (name: string) =>
    page.evaluate(
      (name) =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === name,
        ),
      name,
    );
  await groups.getByRole("menuitem", { name: "View" }).hover();
  await page
    .getByRole("menu", { name: "View" })
    .getByRole("menuitem", { name: "Zoom in" })
    .click();
  await expect(groups).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await commands("save_settings")).at(-1)?.args.settings.ui_zoom_percent,
    )
    .toBe(120);
  await menu.click();
  await page.getByRole("menuitem", { name: "Playback" }).click();
  await page
    .getByRole("menu", { name: "Playback" })
    .getByRole("menuitem", { name: "Next" })
    .click();
  await expect
    .poll(async () => (await commands("player")).at(-1)?.args.request.command)
    .toBe("next");
  await menu.click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page
    .getByRole("menu", { name: "Edit" })
    .getByRole("menuitem", { name: "Settings" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  // Clicking elsewhere closes it.
  await menu.click();
  await page.locator(".center-panel").click({ position: { x: 300, y: 300 } });
  await expect(page.getByRole("menu", { name: "Menu" })).toHaveCount(0);
});

test("Help > About Lyssna opens the About dialog", async ({ page }) => {
  await startClient(page);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Help" }).click();
  await page
    .getByRole("menu", { name: "Help" })
    .getByRole("menuitem", { name: "About Lyssna" })
    .click();
  const about = page.getByRole("dialog", { name: "About Lyssna" });
  await expect(about).toBeVisible();
  await expect(about).toContainText("Lyssna for Windows (64 bit)");
  await expect(about.locator(".about-legal")).toContainText("Copyright");
  await about.getByRole("button", { name: "Close", exact: true }).click();
  await expect(about).toHaveCount(0);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Help" }).click();
  await page.getByRole("menuitem", { name: "About Lyssna" }).click();
  await expect(about).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(about).toHaveCount(0);
});

test("Lyssna settings combines app and lyrics options with ordered sources", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page);
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".settings-page")).toHaveCount(0);
  await dialog.getByRole("tab", { name: "Playback" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Audio output" }),
  ).toBeVisible();
  await expect(page.locator(".track-row").first()).toBeVisible();
  await expect(page.getByLabel("Lyrics font", { exact: true })).toHaveCount(0);
  const saved = (key: string) =>
    page.evaluate(
      (key) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings[key],
      key,
    );
  const picked = dialog.getByRole("switch", {
    name: "Crossfade when you pick or skip",
  });
  await expect(picked).toHaveCount(0);
  await dialog.getByRole("switch", { name: "Crossfade songs" }).check();
  await expect(picked).not.toBeChecked();
  await picked.check();
  await expect.poll(() => saved("crossfade_picked")).toBe(true);
  await expect(dialog.getByLabel("Streaming quality")).toHaveValue("very_high");
  await dialog.getByLabel("Streaming quality").selectOption("high");
  await expect.poll(() => saved("audio_quality")).toBe("high");
  await openSettings(page, "Sources");
  const sources = page.locator(".lyric-sources li");
  await expect(sources).toHaveText([
    /Lyssna/,
    /Apple Music/,
    /lrc\.red/,
    /Spotify/,
    /YouTube Music/,
    /Unison/,
    /LRCLIB/,
  ]);
  await expect(page.locator(".lyric-source-rank")).toHaveText([
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
  ]);
  await expect(
    page.getByRole("switch", { name: "Unison", exact: true }),
  ).toBeChecked();
  const unisonSpotify = page.getByRole("switch", {
    name: "Unison for Spotify songs",
  });
  await expect(unisonSpotify).not.toBeChecked();
  await unisonSpotify.check();
  await expect.poll(() => saved("unison_spotify")).toBe(true);
  const aiSyncs = page.getByRole("switch", { name: "Allow AI Syncs" });
  await expect(aiSyncs).not.toBeChecked();
  await aiSyncs.check();
  await expect.poll(() => saved("lrcred_allow_ai_syncs")).toBe(true);
  await page.locator(".lyric-sources").screenshot({
    path: "target/diagnostics/lyssna-lyric-sources.png",
    animations: "disabled",
  });
  await expect(
    page.getByRole("switch", { name: "Spotify", exact: true }),
  ).toBeChecked();
  await page.getByRole("switch", { name: "LRCLIB", exact: true }).check();
  await expect.poll(() => saved("lyrics_sources_disabled")).toEqual([]);
  await page.getByTitle("Move Spotify up", { exact: true }).click();
  await expect
    .poll(() => saved("lyrics_source_order"))
    .toEqual([
      "lyssna",
      "apple",
      "spotify",
      "lrcred",
      "ytmusic",
      "unison",
      "lrclib",
    ]);
  await page.getByRole("tab", { name: "Lyrics", exact: true }).click();
  await page.getByRole("switch", { name: "Right align lyrics" }).check();
  await page.getByRole("tab", { name: "Effects", exact: true }).click();
  await page.getByRole("switch", { name: "Simple lyrics mode" }).check();
  await expect.poll(() => saved("lyrics_simple")).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await expect(page.locator(".lyrics-display")).toHaveClass(/lyrics-right/);
  await openSettings(page, "Appearance");
  await dialog.getByRole("switch", { name: "Liquid Glass" }).check();
  await dialog.getByRole("tab", { name: "Lyrics", exact: true }).click();
  await dialog.screenshot({
    path: "target/diagnostics/lyssna-settings-glass.png",
    animations: "disabled",
  });
  // Every category fits the smallest supported window.
  await page.setViewportSize({ width: 900, height: 600 });
  for (const tab of [
    "General",
    "Appearance",
    "Library",
    "Lyrics",
    "Effects",
    "Views",
    "Sources",
    "Advanced",
  ]) {
    await dialog.getByRole("tab", { name: tab, exact: true }).click();
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect(
      await dialog
        .locator(".lyrics-settings-scroll")
        .evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  }
  await dialog.screenshot({
    path: "target/diagnostics/lyssna-settings-small.png",
    animations: "disabled",
  });
  await page.mouse.click(5, 300);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".lyrics-page")).toBeVisible();
});

for (const route of ["liked", "playlist:0123456789abcdefghijkl"]) {
  for (const [column, clicks, order] of [
    ["Album", 2, [1, 2, 0]],
    ["Date added", 1, [2, 1, 0]],
  ] as const) {
    test(`${route} queues visible ${column} order after sorting`, async ({
      page,
    }) => {
      await startClient(page, route);
      await expect(page.locator(".track-row")).toHaveCount(150);
      const tracks = ["Alpha", "Charlie", "Bravo"].map((album, index) => ({
        ...track,
        uri: `spotify:track:${String(index).padStart(22, "0")}`,
        name: index === 0 ? "Other song" : `Queue song ${index + 1}`,
        album: { ...track.album, name: album },
        added_at: `202${6 - index}-01-01T00:00:00Z`,
      }));
      await page.evaluate(
        ({ tracks, route }) => {
          const host = (window as any).__clientTest;
          const generation = host.commands
            .filter(
              (entry: any) =>
                entry.command === "browse" && entry.args.key === route,
            )
            .at(-1).args.generation;
          host.emit({
            type: "tracks",
            key: route,
            generation,
            offset: 0,
            more: false,
            tracks,
          });
        },
        { tracks, route },
      );
      await expect(page.locator(".track-row")).toHaveCount(3);
      const header = page.getByRole("button", {
        name: new RegExp(`Sort by ${column}`),
      });
      for (let click = 0; click < clicks; click++) await header.click();
      await expect(page.locator(".track-row .track-name")).toHaveText(
        order.map((index) => tracks[index].name),
      );
      await page.locator(".track-row .track-name").first().click();
      const request = () =>
        page.evaluate(
          () =>
            (window as any).__clientTest.commands
              .filter((entry: any) => entry.command === "player")
              .at(-1).args.request,
        );
      const expected = {
        command: "play_uris",
        context: route === "liked" ? "liked" : `spotify:${route}`,
        uris: order.map((index) => tracks[index].uri),
        offset: 0,
      };
      expect(await request()).toMatchObject(expected);
      // Starting from the middle retains the full list and its exact offset.
      await page.locator(".track-row .track-name").nth(1).click();
      expect(await request()).toMatchObject({ ...expected, offset: 1 });
      // The page's Play button starts the first displayed song too.
      await page.locator(".browse-actions .primary-play").click();
      expect(await request()).toMatchObject(expected);
      await page.getByTitle("Search in playlist", { exact: true }).click();
      await page.getByLabel("Search songs in this playlist").fill("Queue song");
      await expect(page.locator(".track-row")).toHaveCount(2);
      await page.locator(".browse-actions .primary-play").click();
      const filtered = {
        ...expected,
        uris: order
          .filter((index) => index !== 0)
          .map((index) => tracks[index].uri),
      };
      expect(await request()).toMatchObject(filtered);
      await page
        .locator(".track-row")
        .first()
        .getByTitle("Song options")
        .click();
      await page
        .getByRole("menu", { name: "Song actions" })
        .getByRole("menuitem", { name: "Play", exact: true })
        .click();
      expect(await request()).toMatchObject(filtered);
    });
  }
}

test("Title, Album, Date added and duration headers sort like Spotify", async ({
  page,
}) => {
  await startClient(page);
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  await expect(page.locator(".track-row").first()).toBeVisible();
  const saved = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings.song_sorts?.liked ?? "order",
    );
  const first = () =>
    page.locator(".track-row .track-name").first().innerText();
  const head = page.locator(".track-table-head");
  const title = head.getByRole("button", { name: /Sort by Title/ });
  await title.click();
  await expect.poll(saved).toBe("title_asc");
  await expect(title).toHaveClass(/active/);
  const ascending = await first();
  await title.click();
  await expect.poll(saved).toBe("title_desc");
  await expect.poll(first).not.toBe(ascending);
  await title.click();
  await expect.poll(saved).toBe("order");
  await expect(title).not.toHaveClass(/active/);
  await head.getByRole("button", { name: /Sort by Album/ }).click();
  await expect.poll(saved).toBe("album_asc");
  const added = head.getByRole("button", { name: /Sort by Date added/ });
  await added.click();
  await expect.poll(saved).toBe("added_oldest");
  await added.click();
  await expect.poll(saved).toBe("recent");
  const duration = head.getByRole("button", { name: /Sort by Duration/ });
  await duration.click();
  await expect.poll(saved).toBe("shortest");
  await duration.click();
  await expect.poll(saved).toBe("longest");
});

test("custom header fonts retain italic overhang and artist descenders", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate(
    ({ base, track, settings }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "settings",
        settings: { ...settings, lyric_font: "hemi head" },
      });
      host.emit({
        type: "playback",
        playback: {
          ...base,
          item: {
            ...track,
            name: "ALL THE TIME",
            artists: [
              {
                id: "0123456789abcdefghijkl",
                name: "John Summit, The Chainsmokers, Ilsey",
              },
            ],
            album: { ...track.album, release_date: "2026-01-01" },
          },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { base: emptyState.playback, track, settings: emptyState.settings },
  );
  await showLyrics(page);
  await emitCanvas(page);
  await page.evaluate(() => document.fonts.ready);
  const overflow = () =>
    page
      .locator(
        ".lyrics-page .lyrics-title .song-title, .lyrics-page .lyrics-artists .artist-link",
      )
      .evaluateAll((elements) => {
        const canvas = document.createElement("canvas").getContext("2d")!;
        return Math.max(
          ...elements.flatMap((element) => {
            const style = getComputedStyle(element);
            canvas.font =
              style.fontStyle +
              " " +
              style.fontWeight +
              " " +
              style.fontSize +
              " " +
              style.fontFamily;
            canvas.letterSpacing =
              style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
            const metrics = canvas.measureText(element.textContent ?? "");
            const marker = document.createElement("span");
            marker.style.cssText =
              "display:inline-block;width:0;height:0;vertical-align:baseline";
            element.prepend(marker);
            const origin = marker.getBoundingClientRect();
            marker.remove();
            const marquee = element.closest(".marquee")!;
            const clip = marquee.getBoundingClientRect();
            return [
              clip.top - (origin.top - metrics.actualBoundingBoxAscent),
              origin.top + metrics.actualBoundingBoxDescent - clip.bottom,
              ...(marquee.classList.contains("scrolling")
                ? []
                : [
                    clip.left - (origin.left - metrics.actualBoundingBoxLeft),
                    origin.left + metrics.actualBoundingBoxRight - clip.right,
                  ]),
            ];
          }),
        );
      });
  await expect.poll(overflow).toBeLessThanOrEqual(1);
  await page.locator(".lyrics-album").screenshot({
    path: "target/diagnostics/lyrics-header-font.png",
    animations: "disabled",
  });
});

test("names that fit show no tooltip repeating them; cut-off names do", async ({
  page,
}) => {
  await startClient(page);
  const emit = (name: string) =>
    page.evaluate(
      ({ base, track, name }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: { ...base, item: { ...track, name } },
          observed_at: Date.now(),
          changed: true,
        }),
      { base: emptyState.playback, track, name },
    );
  await emit("Fairy");
  const title = page.locator(".now-playing .marquee").first();
  await expect(title).toContainText("Fairy");
  await expect(title).not.toHaveAttribute("title");
  const long =
    "High Forever - Marlon Hoffstadt Remix (Extended Edition) - Original Mix";
  await emit(long);
  await expect(
    page.locator(".now-playing .marquee.scrolling").first(),
  ).toHaveAttribute("title", long);
});

test("long song titles fade at both edges while they scroll", async ({
  page,
}) => {
  await startClient(page);
  const name =
    "High Forever - Marlon Hoffstadt Remix (Extended Edition) - Original Mix";
  await page.evaluate(
    ({ base, track, name }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...base, item: { ...track, name } },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track, name },
  );
  const title = page.locator(".now-playing .marquee.scrolling").first();
  await expect(title).toBeVisible();
  const look = await title.evaluate((element) => {
    const style = getComputedStyle(element);
    const content = element.querySelector(".marquee-content")!;
    const text = content.firstElementChild ?? content;
    const parent = element.parentElement!.getBoundingClientRect();
    return {
      mask: style.maskImage || style.webkitMaskImage,
      after: getComputedStyle(element, "::after").content,
      // Text at rest still starts where the panel's content starts.
      start: text.getBoundingClientRect().left - parent.left,
      // Scrolling text never spills past the column into the padding.
      spill: parent.left - element.getBoundingClientRect().left,
    };
  });
  expect(look.mask).toContain("linear-gradient");
  expect(look.after).toBe("none");
  expect(Math.abs(look.start)).toBeLessThanOrEqual(1);
  expect(look.spill).toBeLessThanOrEqual(0);
});

test("the Now playing lyrics card opens, expands and folds like Spicy Lyrics", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  const card = page.locator(".now-playing .lyric-preview");
  await expect(card).toBeVisible();
  const controls = card.locator(".lyric-card-control");
  await expect(controls).toHaveCount(3);
  await card.screenshot({ path: "target/diagnostics/npv-lyrics-card.png" });
  // The current line sits near the top, not below a band of empty space.
  const lead = await card
    .locator(".lyric-scroll")
    .evaluate((element) =>
      parseFloat(getComputedStyle(element).getPropertyValue("--lead-top")),
    );
  expect(lead).toBeLessThanOrEqual(8);
  // Expand: the card fills the panel and everything else steps aside.
  await card.getByTitle("Expand lyrics").click();
  await expect(page.locator(".now-playing")).toHaveClass(/lyrics-expanded/);
  await expect(page.locator(".now-playing .artist-card")).toBeHidden();
  const panel = (await page.locator(".now-playing").boundingBox())!;
  const expanded = (await card.boundingBox())!;
  expect(expanded.height).toBeGreaterThan(panel.height - 4);
  // Expanded, the song starts a third down, like the lyrics page.
  await expect
    .poll(() =>
      card
        .locator(".lyric-scroll")
        .evaluate(
          (element) =>
            parseFloat(
              getComputedStyle(element).getPropertyValue("--lead-top"),
            ) / element.clientHeight,
        ),
    )
    .toBeGreaterThan(0.25);
  await card.hover();
  await card.getByTitle("Exit expanded lyrics").click();
  await expect(page.locator(".now-playing")).not.toHaveClass(/lyrics-expanded/);
  // Fold: header only.
  await card.getByTitle("Hide lyrics").click();
  await expect(card.locator(".lyrics-display")).toHaveCount(0);
  expect((await card.boundingBox())!.height).toBeLessThan(80);
  await card.getByTitle("Show lyrics").click();
  await expect(card.locator(".lyrics-display")).toBeVisible();
  await card.getByTitle("Open lyrics").click();
  await expect(page.locator(".lyrics-page")).toBeVisible();
});

test("panels use a hover-only overlay scrollbar that takes no space", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 640 });
  await startClient(page);
  const scroller = page.locator(".now-playing-scroll").first();
  const bar = page.locator(".now-playing > .overlay-scrollbar");
  await expect(bar).toBeAttached();
  // No gutter: the native bar is gone.
  expect(
    await scroller.evaluate(
      (element) => (element as HTMLElement).offsetWidth - element.clientWidth,
    ),
  ).toBe(0);
  await page.mouse.move(5, 5);
  await expect(bar).toHaveCSS("opacity", "0");
  await page.locator(".now-playing").hover({ position: { x: 40, y: 200 } });
  await expect(bar).toHaveCSS("opacity", "1");
  const thumb = bar.locator(".overlay-scrollbar-thumb");
  const box = (await thumb.boundingBox())!;
  expect(box.width).toBe(8);
  await page.mouse.move(box.x + 4, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 4, box.y + 110, { steps: 5 });
  await page.mouse.up();
  expect(
    await scroller.evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(50);
});

test("clicking empty top bar space never starts a window drag; moving does", async ({
  page,
}) => {
  await startClient(page);
  // Find a point where the top bar itself, not a control, is hit.
  const point = await page.evaluate(() => {
    const bar = document.querySelector(".topbar")!.getBoundingClientRect();
    for (let x = bar.left + 4; x < bar.right; x += 6) {
      const y = bar.top + bar.height / 2;
      if (document.elementFromPoint(x, y)?.classList.contains("topbar"))
        return { x, y };
    }
    return null;
  });
  expect(point).not.toBeNull();
  const drags = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter((entry: any) =>
          String(entry.command).includes("start_dragging"),
        ).length,
    );
  await page.mouse.move(point!.x, point!.y);
  await page.mouse.down();
  await page.mouse.up();
  expect(await drags()).toBe(0);
  await page.mouse.down();
  await page.mouse.move(point!.x + 20, point!.y + 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(drags).toBe(1);
});

test("library sort menu orders playlists and switches views", async ({
  page,
}) => {
  await startClient(page);
  const playlist = (
    id: string,
    name: string,
    owner: string,
    added_at: number,
  ) => ({
    id,
    name,
    images: [],
    owner: { id: owner, display_name: owner },
    collaborative: false,
    added_at,
  });
  await page.evaluate(
    (playlists) =>
      (window as any).__clientTest.emit({ type: "library", playlists }),
    [
      playlist("pl-b", "Banana", "zed", 300),
      playlist("pl-c", "cherry", "amy", 100),
      playlist("pl-a", "Apple", "mia", 200),
    ],
  );
  const names = () =>
    page
      .locator(".library-list [data-playlist-id^='pl-'] strong")
      .allTextContents();
  const pick = async (name: string) => {
    await page.getByTitle("Sort and view").click();
    await page
      .getByRole("dialog", { name: "Sort and view" })
      .getByRole("button", { name, exact: true })
      .click();
  };
  await pick("Alphabetical");
  await expect.poll(names).toEqual(["Apple", "Banana", "cherry"]);
  await pick("Creator");
  await expect.poll(names).toEqual(["cherry", "Apple", "Banana"]);
  await pick("Recently added");
  await expect.poll(names).toEqual(["Banana", "Apple", "cherry"]);
  // Spotify's own order is the library's order.
  await pick("Custom order");
  await expect.poll(names).toEqual(["Banana", "cherry", "Apple"]);
  await expect(page.getByTitle("Sort and view")).toContainText("Custom order");
  const list = page.locator(".library-list");
  const cover = page.locator("[data-playlist-id='pl-a'] .cover");
  await pick("Compact");
  await expect(list).toHaveClass(/library-view-compact/);
  await expect(cover).toBeHidden();
  await pick("Default grid");
  await expect(list).toHaveClass(/library-view-large_grid/);
  await expect(cover).toBeVisible();
  const box = (await cover.boundingBox())!;
  expect(box.width).toBeGreaterThan(100);
  expect(Math.abs(box.width - box.height)).toBeLessThan(2);
});

test("each library folder remembers its own sort", async ({ page }) => {
  await startClient(page);
  const mine = { id: "mine", name: "My Playlists" };
  const playlist = (id: string, name: string, folders: object[] = []) => ({
    id,
    name,
    images: [],
    owner: { id: "test-user", display_name: "test-user" },
    collaborative: false,
    folders,
  });
  await page.evaluate(
    (playlists) =>
      (window as any).__clientTest.emit({ type: "library", playlists }),
    [
      playlist("pl-z", "Zebra", [mine]),
      playlist("pl-a", "Apple", [mine]),
      playlist("pl-m", "Mango"),
    ],
  );
  const sortButton = page.getByTitle("Sort and view");
  const pick = async (name: string) => {
    await sortButton.click();
    await page
      .getByRole("dialog", { name: "Sort and view" })
      .getByRole("button", { name, exact: true })
      .click();
  };
  const names = () =>
    page
      .locator(".library-list [data-playlist-id^='pl-'] strong")
      .allTextContents();
  await expect(sortButton).toContainText("Recents");
  const sidebar = page.locator(".library-list");
  await sidebar.locator(".spotify-folder").first().click();
  // Like Spotify, a folder keeps its own order instead of the outside sort.
  await expect(sortButton).toContainText("Custom order");
  await expect.poll(names).toEqual(["Zebra", "Apple"]);
  await pick("Alphabetical");
  await expect.poll(names).toEqual(["Apple", "Zebra"]);
  const back = sidebar
    .locator(".library-folder-header")
    .getByRole("button", { name: "Back" });
  await back.click();
  await expect(sortButton).toContainText("Recents");
  await sidebar.locator(".spotify-folder").first().click();
  await expect(sortButton).toContainText("Alphabetical");
  await expect.poll(names).toEqual(["Apple", "Zebra"]);
});

test.describe("search box text", () => {
  test.use({ deviceScaleFactor: 2 });
  test("sits centred in the search box", async ({ page }) => {
    await startClient(page);
    const box = page.locator(".search-box").first();
    await box.locator("input").fill("HHHH");
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    const b = (await box.boundingBox())!;
    const input = (await box.locator("input").boundingBox())!;
    const shot = (await box.screenshot()).toString("base64");
    const rows = await page.evaluate(
      async ({ shot, from }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${shot}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(img, 0, 0);
        const data = context.getImageData(0, 0, img.width, img.height).data;
        const x0 = Math.round(from * img.width);
        const ink: number[] = [];
        for (let y = 4; y < img.height - 4; y++)
          for (let x = x0; x < x0 + 40; x++)
            if (data[(y * img.width + x) * 4] > 90) {
              ink.push(y);
              break;
            }
        return {
          top: ink[0],
          bottom: ink[ink.length - 1] + 1,
          height: img.height,
        };
      },
      { shot, from: (input.x - b.x) / b.width },
    );
    // Metropolis sets capitals high in their line, which reads as off-centre.
    const text = (rows.top + rows.bottom) / 2;
    expect(text).toBeGreaterThanOrEqual(rows.height / 2);
    expect(text).toBeLessThanOrEqual(rows.height / 2 + 2);
  });
});

test("compact library rows open instead of playing, covers centred", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate((settings) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "settings",
      settings: { ...settings, compact_library: true },
    });
    host.emit({
      type: "library",
      playlists: [
        {
          id: "compact-playlist",
          name: "Compact playlist",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    });
  }, emptyState.settings);
  const library = page.locator(".library-panel");
  const liked = page.locator(".library-liked");
  const playlist = page.locator('[data-playlist-id="compact-playlist"]');
  // Liked Songs playing must not push its cover off centre.
  await page.evaluate(
    ({ track, playback }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          context: "spotify:user:test-user:collection",
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { track, playback: emptyState.playback },
  );
  const panel = (await library.boundingBox())!;
  for (const row of [liked, playlist]) {
    await row.hover();
    await expect(row.locator(".library-cover-play")).toHaveCount(0);
    const cover = (await row.locator(".liked-cover, .cover").boundingBox())!;
    expect(cover.width).toBe(48);
    expect(
      Math.abs(cover.x + cover.width / 2 - (panel.x + panel.width / 2)),
    ).toBeLessThan(3);
  }
  // Clicking a cover opens the playlist rather than playing it.
  const requests = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "player",
        ).length,
    );
  const before = await requests();
  await playlist.locator(".cover").click();
  await expect(
    page.locator(".center-panel h1", { hasText: "Compact playlist" }),
  ).toBeVisible();
  expect(await requests()).toBe(before);
  await page
    .locator(".library-panel")
    .screenshot({ path: "target/diagnostics/compact-library.png" });
});

test("custom font lyric fill covers tall letters at every sweep position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(
    ({ settings, uri }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "settings",
        settings: { ...settings, lyric_font: "hemi head", reduce_motion: true },
      });
      host.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "Test",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "But please",
              start_ms: 0,
              end_ms: 1000,
              background: false,
              opposite: false,
              words: [
                { text: "But", start_ms: 0, end_ms: 400 },
                { text: " please", start_ms: 400, end_ms: 1000 },
              ],
            },
          ],
        },
      });
      host.emit({
        type: "native_position",
        uri,
        position_ms: 600,
        playing: false,
        observed_at: Date.now(),
      });
    },
    { settings: emptyState.settings, uri: track.uri },
  );
  await page.evaluate(() => document.fonts.ready);
  const line = page.locator(".lyrics-page .lyric-line");
  await expect(line).toHaveCount(1);
  await page.addStyleTag({
    content:
      ".lyric-line { text-shadow:none !important; filter:none !important; transition:none !important } .lyric-syllable { text-shadow:none !important; filter:none !important; translate:none !important; scale:none !important }",
  });
  await line.screenshot({
    path: "target/diagnostics/custom-font-fill-before.png",
  });
  // Expanding the paint vertically must not uncover additional glyph pixels.
  const before = await line.screenshot();
  await page.addStyleTag({
    content: ".lyric-paint { padding-block:2em; margin-block:-2em }",
  });
  const expanded = await line.screenshot();
  expect(before.equals(expanded)).toBe(true);
});

for (const failure of ["failed download", "corrupt cache"] as const) {
  test(`Spotify Canvas retries a ${failure} and advances beyond the poster`, async ({
    page,
  }) => {
    await startClient(page);
    await playLyricTrack(page);
    await showLyrics(page);
    const clip = await page.evaluate(async () => {
      const surface = document.createElement("canvas");
      surface.width = surface.height = 64;
      const context = surface.getContext("2d")!;
      const recorder = new MediaRecorder(surface.captureStream(20));
      const parts: Blob[] = [];
      const done = new Promise<Blob>((resolve) => {
        recorder.ondataavailable = (event) => parts.push(event.data);
        recorder.onstop = () => resolve(new Blob(parts));
      });
      recorder.start();
      for (const colour of ["red", "blue", "green", "purple"]) {
        context.fillStyle = colour;
        context.fillRect(0, 0, 64, 64);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      recorder.stop();
      return [...new Uint8Array(await (await done).arrayBuffer())];
    });
    const url = "https://canvaz.scdn.co/test.cnvs.mp4";
    await page.evaluate(
      ({ uri, url, clip, failure }) => {
        const host = (window as any).__clientTest;
        const original = window.fetch;
        host.clipRequests = [];
        window.fetch = async (input, init) => {
          if (input !== url) return original(input, init);
          host.clipRequests.push(init?.cache);
          // The broken entry has the right HTTP status, MIME type and length.
          if (init?.cache !== "reload" && failure === "failed download")
            throw new TypeError("Failed to fetch");
          const bytes =
            init?.cache === "reload"
              ? new Uint8Array(clip)
              : new Uint8Array(clip.length);
          return new Response(bytes, {
            headers: { "Content-Type": "video/webm" },
          });
        };
        host.emit({ type: "canvas_prefetch", uri, url });
        host.emit({ type: "canvas", uri, url });
      },
      { uri: track.uri, url, clip, failure },
    );
    const video = page.locator(".lyrics-canvas-cover video");
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(0.15);
    await expect(page.locator(".lyrics-canvas-backdrop")).toHaveAttribute(
      "data-painted",
      "",
    );
    await expect(page.locator(".now-playing video")).toHaveCount(0);
    await expect(video).toHaveAttribute("src", /^blob:/);
    expect(
      await page.evaluate(() => (window as any).__clientTest.clipRequests),
    ).toEqual(["default", "reload"]);
  });
}

test("NPV uses album artwork while Canvas plays on the lyrics page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...base, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  await emitCanvas(page);
  await expect(page.locator(".now-playing video")).toBeVisible();
  await showLyrics(page);
  await expect(page.locator(".lyrics-canvas-cover video")).toBeVisible();
  await expect(page.locator(".now-playing video")).toHaveCount(0);
  await expect(page.locator(".now-playing .now-artwork img")).toBeVisible();
  // Pausing leaves the Canvas frame on the lyrics page: neither the NPV nor
  // the lyrics backdrop swaps, on pause or on resume.
  await page.evaluate(() => {
    const w = window as any;
    w.__canvasFlicker = 0;
    // The ambience stays mounted under the Canvas and shows until a frame
    // paints, so only a change in what shows counts.
    const shown = () =>
      `${!!document.querySelector(".now-playing video")} ${!!document
        .querySelector(".lyrics-page .ambience")
        ?.checkVisibility()}`;
    let last = shown();
    new MutationObserver(() => {
      const now = shown();
      if (now !== last) w.__canvasFlicker++;
      last = now;
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  });
  for (const is_playing of [false, true, false])
    await page
      .evaluate(
        ({ base, track, is_playing }) =>
          (window as any).__clientTest.emit({
            type: "playback",
            playback: { ...base, item: track, is_playing },
            observed_at: Date.now(),
            changed: false,
          }),
        { base: emptyState.playback, track, is_playing },
      )
      .then(() => page.waitForTimeout(300));
  expect(await page.evaluate(() => (window as any).__canvasFlicker)).toBe(0);
  await expect(page.locator(".now-playing .now-artwork img")).toBeVisible();
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".now-playing video")).toBeVisible();
});

test("Canvas title and release year share the same left edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: {
            ...track,
            album: { ...track.album, release_date: "2026-01-01" },
          },
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  await showLyrics(page);
  await emitCanvas(page);
  const title = (await page
    .locator(".lyrics-title .song-title")
    .boundingBox())!;
  const year = (await page.locator(".lyrics-year").boundingBox())!;
  expect(Math.abs(title.x - year.x)).toBeLessThanOrEqual(1);
});

test("playlist artwork recovers when an inferred Spotify size does not exist", async ({
  page,
}) => {
  await startClient(page);
  const original =
    "https://i.scdn.co/image/ab67706c0000bebb0123456789abcdef01234567";
  await page.route("https://i.scdn.co/image/**", (route) =>
    route.request().url() === original
      ? route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#9670a7"/></svg>',
        })
      : route.fulfill({ status: 404, body: "Missing variant" }),
  );
  await page.evaluate(
    (url) =>
      (window as any).__clientTest.emit({
        type: "library",
        playlists: [
          {
            id: "cover-playlist",
            name: "Cover playlist",
            images: [{ url }],
            owner: { id: "test-user" },
            collaborative: false,
          },
        ],
      }),
    original,
  );
  const image = page.locator('[data-playlist-id="cover-playlist"] img');
  await expect
    .poll(() =>
      image.evaluate(
        (node: HTMLImageElement) => node.complete && node.naturalWidth > 0,
      ),
    )
    .toBe(true);
});

test("a paused Canvas backdrop survives entering and leaving full screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await page.evaluate(
    (base) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...base, is_playing: false },
        observed_at: Date.now(),
        changed: false,
      }),
    { ...emptyState.playback, item: track },
  );
  await emitCanvas(page);
  // The test Canvas is solid purple, so a painted backdrop is not black.
  const painted = () =>
    page.locator(".lyrics-canvas-backdrop").evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const [r, g, b] = canvas
        .getContext("2d")!
        .getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
      return r + g + b > 30;
    });
  const cover = page.locator(".lyrics-canvas-cover");
  const loop = cover.locator("video");
  await expect(cover).toHaveCSS("opacity", "0.75");
  await expect(loop).toHaveCSS("mask-image", /linear-gradient/);
  const pageMask = await loop.evaluate((el) => getComputedStyle(el).maskImage);
  await expect.poll(painted).toBe(true);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await expect(loop).not.toHaveCSS("mask-image", pageMask);
  await expect.poll(painted).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".application")).not.toHaveClass(/immersive/);
  await expect.poll(painted).toBe(true);

  await openSettings(page, "Appearance");
  await page
    .getByLabel("Dynamic background brightness", { exact: true })
    .fill("50");
  await expect(page.locator(".lyrics-canvas-backdrop")).toHaveCSS(
    "filter",
    /brightness\(0\.325/,
  );
  const background = page.getByLabel("Lyrics background", { exact: true });
  await background.selectOption("static");
  await expect(cover).toHaveCSS("opacity", "1");
  await expect(loop).toHaveCSS("mask-image", "none");
  await expect(page.locator(".lyrics-canvas-backdrop")).toHaveCount(0);
  await expect(page.locator(".lyrics-page .ambience")).toBeVisible();
  await background.selectOption("animated");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect.poll(painted).toBe(true);
});

for (const canvas of [false, true]) {
  test(`fullscreen controls follow ${canvas ? "Canvas dock" : "album artwork"} and disappear on idle`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await startClient(page);
    await showLyrics(page);
    await page.evaluate(() =>
      (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
    );
    if (canvas) await emitCanvas(page);
    await page.keyboard.press("F11");
    await expect(page.locator(".application")).toHaveClass(/immersive/);
    const section = page.locator(".lyrics-page");
    const controls = section.locator(".lyrics-fullscreen-controls");
    const title = section.locator(".lyrics-title");
    await page.mouse.move(900, 300);
    await expect(controls).toHaveCSS("opacity", "1");
    const awakeTitle = (await title.boundingBox())!;
    if (canvas) {
      // Lyrics start just inside the Canvas fade, as outside full screen.
      const video = (await section
        .locator(".lyrics-canvas-cover")
        .boundingBox())!;
      const lyrics = (await section.locator(".lyrics-body").boundingBox())!;
      const fadeEnd = video.x + video.width;
      expect(fadeEnd).toBeLessThanOrEqual(1920 * 0.46);
      expect(lyrics.x).toBeLessThan(fadeEnd);
      expect(lyrics.x).toBeGreaterThan(fadeEnd - 1920 * 0.04);
    }
    if (!canvas) {
      const cover = (await section
        .locator(".lyrics-media > .cover")
        .boundingBox())!;
      const buttons = (await controls
        .locator(".lyrics-fullscreen-buttons")
        .boundingBox())!;
      expect(buttons.y).toBeGreaterThan(cover.y);
      expect(buttons.y + buttons.height).toBeLessThan(cover.y + cover.height);
      // The like heart sits in the middle of the cover.
      const heart = (await controls
        .locator(".lyrics-fullscreen-like")
        .boundingBox())!;
      expect(
        Math.abs(heart.y + heart.height / 2 - (cover.y + cover.height / 2)),
      ).toBeLessThan(4);
      expect(
        Math.abs(heart.x + heart.width / 2 - (cover.x + cover.width / 2)),
      ).toBeLessThan(4);
      const toolbar = (await section.locator(".lyrics-toolbar").boundingBox())!;
      expect(toolbar.y).toBeGreaterThan(cover.y);
      // Both time labels reserve the duration's width, so the seek bar
      // keeps its length while the elapsed time changes.
      const times = controls.locator(".lyrics-fullscreen-times time");
      const elapsed = (await times.first().boundingBox())!.width;
      const total = (await times.last().boundingBox())!.width;
      expect(Math.abs(elapsed - total)).toBeLessThan(0.5);
    } else {
      // The song details sit just above the docked controls.
      const artists = (await section.locator(".lyrics-artists").boundingBox())!;
      const dock = (await controls.boundingBox())!;
      await expect
        .poll(async () => {
          const lifted = (await section
            .locator(".lyrics-artists")
            .boundingBox())!;
          return dock.y - (lifted.y + lifted.height);
        })
        .toBeLessThan(40);
      expect(dock.y).toBeGreaterThan(artists.y);
    }
    // Solid Spotify-style transport icons, not stroked and filled Lucide
    // shapes that blur into thick outlines when scaled up.
    await expect(
      controls.locator(
        ":is(.lucide-rewind, .lucide-fast-forward, .lucide-play, .lucide-pause)",
      ),
    ).toHaveCount(0);
    // Same dark frosted toolbar as outside full screen.
    await expect(section.locator(".lyrics-toolbar")).not.toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await page.screenshot({
      path: `target/diagnostics/fullscreen-${canvas ? "canvas" : "album"}-awake.png`,
    });
    await expect(controls).toHaveCSS("opacity", "0");
    await expect(controls).toHaveCSS("pointer-events", "none");
    if (canvas)
      await expect
        .poll(async () => (await title.boundingBox())!.y - awakeTitle.y)
        .toBeGreaterThan(80);
    else
      expect(
        Math.abs((await title.boundingBox())!.y - awakeTitle.y),
      ).toBeLessThan(1);
    await page.screenshot({
      path: `target/diagnostics/fullscreen-${canvas ? "canvas" : "album"}-idle.png`,
    });
    await page.keyboard.press("Escape");
    await expect(page.locator(".application")).not.toHaveClass(/immersive/);
  });
}

test("full screen Canvas with the artwork on the right keeps the song details right-aligned", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await emitCanvas(page);
  const section = page.locator(".lyrics-page");
  await section.hover();
  await section
    .locator('.lyrics-toolbar [data-icon="lyrics_artwork_right"]')
    .click();
  await expect(section).toHaveClass(/artwork-right/);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  const controls = section.locator(".lyrics-fullscreen-controls");
  await expect
    .poll(async () => {
      await page.mouse.move(1480, 480);
      await page.mouse.move(1500, 500);
      return controls.evaluate((element) => getComputedStyle(element).opacity);
    })
    .toBe("1");
  const dock = (await controls.boundingBox())!;
  for (const part of [
    ".lyrics-title .marquee-content",
    ".lyrics-artists .marquee-content",
  ]) {
    const box = (await section.locator(part).first().boundingBox())!;
    expect(Math.abs(box.x + box.width - (dock.x + dock.width))).toBeLessThan(
      24,
    );
  }
});

test("fullscreen seek stays usable through idle and commits once on release", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.keyboard.press("F11");
  const controls = page.locator(".lyrics-fullscreen-controls");
  const seek = controls.getByRole("slider", { name: "Seek position" });
  const bounds = (await seek.boundingBox())!;
  await page.mouse.move(
    bounds.x + bounds.width * 0.5,
    bounds.y + bounds.height / 2,
  );
  await page.mouse.down();
  await page.waitForTimeout(1100);
  await expect(controls).toHaveCSS("opacity", "1");
  await page.mouse.move(
    bounds.x + bounds.width * 0.85,
    bounds.y + bounds.height / 2,
  );
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.filter(
            (c: any) =>
              c.command === "player" && c.args.request.command === "seek",
          ).length,
      ),
    )
    .toBe(1);
  // Before playback reports the new spot, the bar stays where it was let go.
  const target = await page.evaluate(
    () =>
      (window as any).__clientTest.commands
        .filter(
          (c: any) =>
            c.command === "player" && c.args.request.command === "seek",
        )
        .at(-1).args.request.positionMs,
  );
  await page.waitForTimeout(300);
  expect(Math.abs(Number(await seek.inputValue()) - target)).toBeLessThan(500);
  await page.keyboard.press("Tab");
  await expect(controls).toHaveCSS("opacity", "1");
});

test("transport buttons brighten without moving and icons sit centred", async ({
  page,
}) => {
  await startClient(page);
  const bar = page.locator("footer.player-bar .transport-buttons");
  const previous = bar.getByTitle("Previous song");
  const before = (await previous.boundingBox())!;
  await previous.hover();
  await expect(previous).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(previous).toHaveCSS("transform", "none");
  const after = (await previous.boundingBox())!;
  expect(Math.abs(after.width - before.width)).toBeLessThan(0.5);
  // Each glyph's drawn shape is centred in its button: within half a pixel
  // for the symmetric icons, and at most a pixel right for the triangle.
  for (const name of ["Previous song", "Next song"]) {
    const offset = await bar.getByTitle(name).evaluate((button) => {
      const shape = button.querySelector("svg")!;
      const box = shape.getBoundingClientRect(),
        drawn = (shape as SVGSVGElement).getBBox(),
        scale = box.width / 16;
      return drawn.x * scale + (drawn.width * scale) / 2 - box.width / 2;
    });
    expect(Math.abs(offset)).toBeLessThan(0.5);
  }
  const play = await bar.locator(".play-toggle").evaluate((button) => {
    const shape = button.querySelector("svg")!;
    const box = shape.getBoundingClientRect(),
      drawn = (shape as SVGSVGElement).getBBox(),
      scale = box.width / 16,
      outer = button.getBoundingClientRect();
    return (
      box.left +
      drawn.x * scale +
      (drawn.width * scale) / 2 -
      (outer.left + outer.width / 2)
    );
  });
  expect(play).toBeGreaterThanOrEqual(0);
  expect(play).toBeLessThan(1);
  await page.locator("footer.player-bar").screenshot({
    path: "target/diagnostics/transport.png",
  });
});

test("the playing playlist turns green with a speaker and its cover pauses", async ({
  page,
}) => {
  await startClient(page);
  const id = "0123456789abcdefghijkl";
  const playback = (is_playing: boolean) =>
    page.evaluate(
      ({ base, track, id, is_playing }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...base,
            item: track,
            is_playing,
            context: `spotify:playlist:${id}`,
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { base: emptyState.playback, track, id, is_playing },
    );
  await page.evaluate(
    (id) =>
      (window as any).__clientTest.emit({
        type: "library",
        playlists: [
          {
            id,
            name: "Certified Jammers",
            images: [],
            owner: { id: "someone", display_name: "iPixelGalaxy" },
            collaborative: false,
          },
        ],
      }),
    id,
  );
  await playback(true);
  const row = page.locator(`[data-playlist-id="${id}"]`);
  await expect(row).toHaveClass(/playing/);
  await expect(row.locator(".library-item strong")).toHaveCSS(
    "color",
    "rgb(30, 215, 96)",
  );
  await expect(row.getByLabel("Playing")).toBeVisible();
  await row.screenshot({ path: "target/diagnostics/library-playing.png" });
  await row.hover();
  await row.screenshot({
    path: "target/diagnostics/library-playing-hover.png",
  });
  const cover = row.getByRole("button", { name: "Pause Certified Jammers" });
  await cover.click();
  const last = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((c: any) => c.command === "player")
          .at(-1)?.args.request.command,
    );
  expect(await last()).toBe("pause");
  // Paused: still green, no speaker, and the cover resumes.
  await playback(false);
  await expect(row.getByLabel("Playing")).toHaveCount(0);
  await row.getByRole("button", { name: "Play Certified Jammers" }).click();
  expect(await last()).toBe("play");
  await expect(page.locator(".library-liked")).not.toHaveClass(/playing/);
});

test("a green bar names the other device playing and opens the device list", async ({
  page,
}) => {
  await startClient(page);
  const bar = page.locator(".playing-elsewhere");
  await expect(bar).toHaveCount(0);
  const playOn = (name: string) =>
    page.evaluate(
      ({ base, track, name }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...base,
            item: track,
            is_playing: true,
            device: { id: "remote", name, is_active: true },
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { base: emptyState.playback, track, name },
    );
  await playOn("ARASHII-PC");
  await expect(bar).toHaveText("Playing on ARASHII-PC");
  await expect(bar.locator(".device-icon")).toHaveAttribute(
    "data-kind",
    "speaker",
  );
  // The icon matches the device: an iPhone from the device list.
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "devices",
      devices: [
        {
          id: "remote",
          name: "iPhone",
          is_active: true,
          kind: "phone",
          platform: "mac",
        },
      ],
    }),
  );
  await playOn("iPhone");
  await expect(bar.locator(".device-icon")).toHaveAttribute(
    "data-kind",
    "phone",
  );
  await expect(bar.locator(".device-icon rect").nth(1)).toHaveAttribute(
    "rx",
    "1.3",
  );
  // The Devices button shows it too, and a speaker again for this computer.
  const devicesButton = page.locator('footer [title="Devices"]');
  await expect(devicesButton.locator(".device-icon")).toHaveAttribute(
    "data-kind",
    "phone",
  );
  await expect(bar).toHaveCSS("background-color", "rgb(30, 215, 96)");
  await page.locator("footer.player-bar").screenshot({
    path: "target/diagnostics/playing-elsewhere.png",
  });
  // It spans the player's width, 8px in from the window edges.
  const footer = (await page.locator("footer.player-bar").boundingBox())!,
    box = (await bar.boundingBox())!;
  expect(Math.abs(box.x - (footer.x + 8))).toBeLessThan(1.5);
  expect(
    Math.abs(footer.x + footer.width - 8 - (box.x + box.width)),
  ).toBeLessThan(1.5);
  // With Liquid Glass it is the capsule's flush lower edge.
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, liquid_glass: true },
      }),
    emptyState.settings,
  );
  await expect(page.locator(".application")).toHaveClass(/liquid-glass/);
  const glass = (await page.locator("footer.player-bar").boundingBox())!,
    edge = (await bar.boundingBox())!;
  expect(Math.abs(edge.x - glass.x)).toBeLessThan(1.5);
  expect(
    Math.abs(glass.y + glass.height - (edge.y + edge.height)),
  ).toBeLessThan(1.5);
  await page.locator("footer.player-bar").screenshot({
    path: "target/diagnostics/playing-elsewhere-glass.png",
  });
  await bar.click();
  await expect(page.locator(".device-menu")).toBeVisible();
  // This computer playing shows no bar.
  await playOn("Lyssna (test)");
  await expect(bar).toHaveCount(0);
  await expect(devicesButton.locator(".device-icon")).toHaveCount(0);
  await expect(devicesButton.locator("svg")).toHaveCount(1);
  // Soloist plays for this computer, so it shows no bar while it is on.
  await playOn("Lyssna Player");
  await expect(bar).toHaveText("Playing on Lyssna Player");
  await page.keyboard.press("Escape");
  await openSettings(page, "Playback");
  await page.getByLabel("Play through Spotify Soloist").check();
  await expect(bar).toHaveCount(0);
});

test("volume bar turns Spotify green with a knob on hover", async ({
  page,
}) => {
  await startClient(page);
  const volume = page.getByRole("slider", { name: "Volume" });
  await volume.hover();
  await expect(volume).toHaveCSS("background-image", /rgb\(30, 215, 96\)/);
  expect(
    await volume.evaluate(
      (node) => getComputedStyle(node, "::-webkit-slider-thumb").opacity,
    ),
  ).toBe("1");
});

test("fullscreen seek clicks while playing send whole milliseconds", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ track, base }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          progress_ms: 40_000,
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { track, base: emptyState.playback },
  );
  await showLyrics(page);
  await page.keyboard.press("F11");
  const seek = page
    .locator(".lyrics-fullscreen-controls")
    .getByRole("slider", { name: "Seek position" });
  // A press and release without movement fires no change event, so the
  // seek commits the interpolated song clock, which has fractions.
  for (let i = 0; i < 5; i++) {
    await seek.dispatchEvent("pointerdown", { pointerId: 1, isPrimary: true });
    await seek.dispatchEvent("pointerup", { pointerId: 1, isPrimary: true });
    await page.waitForTimeout(37);
  }
  const positions: number[] = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter(
        (c: any) => c.command === "player" && c.args.request.command === "seek",
      )
      .map((c: any) => c.args.request.positionMs),
  );
  expect(positions.length).toBeGreaterThan(0);
  for (const position of positions)
    expect(Number.isInteger(position)).toBe(true);
});

for (const viewportWidth of [1200, 1500, 2000]) {
  test(`Your Library resizes by dragging its edge and collapses like Spotify at ${viewportWidth}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewportWidth, height: 900 });
    await startClient(page);
    const library = page.locator(".library-panel");
    const handle = page.locator(".library-resizer");
    const start = (await handle.boundingBox())!;
    const y = start.y + start.height / 2;
    const libraryWidth = async () => (await library.boundingBox())!.width;
    const initialWidth = await libraryWidth();
    await page.mouse.move(start.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(start.x + 120, y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(libraryWidth).toBeGreaterThan(initialWidth + 60);
    // Far left collapses to covers; dragging back out expands it.
    const edge = (await handle.boundingBox())!;
    await page.mouse.move(edge.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(60, y, { steps: 6 });
    await page.mouse.up();
    await expect(library).toHaveClass(/compact-library/);
    await expect(library).toHaveCSS("width", "84px");
    const collapsed = (await handle.boundingBox())!;
    await page.mouse.move(collapsed.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(380, y, { steps: 6 });
    await page.mouse.up();
    await expect(library).not.toHaveClass(/compact-library/);
    await expect.poll(libraryWidth).toBeGreaterThan(300);
    const expandedWidth = await libraryWidth();
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect.poll(libraryWidth).toBe(expandedWidth);
  });
}

test("animator presets import Spicy Lyrics share codes into Custom tuning", async ({
  page,
}) => {
  await startClient(page);
  await expect(page.locator("html")).toHaveAttribute("data-animator", "Lyssna");
  await openSettings(page, "Effects");
  const preset = page.getByRole("combobox", { name: "Animator preset" });
  await expect(preset).toHaveValue("Lyssna");
  await expect(preset.locator("option")).toHaveText([
    "Lyssna (Default)",
    "Lyssna (Legacy)",
    "Custom",
  ]);
  await preset.selectOption("Legacy");
  await expect(page.locator("html")).toHaveAttribute("data-animator", "Legacy");
  await preset.selectOption("Custom");
  await expect(page.locator("html")).toHaveAttribute("data-animator", "Custom");
  await showLyrics(page);
  await openSettings(page, "Effects");
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  // Like the fork, tuning floats beside full screen lyrics.
  const panel = page.getByRole("dialog", { name: "Animator Behavior" });
  await expect(panel).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toHaveCount(0);
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await expect(page.locator(".lyrics-page")).toBeVisible();
  // Default sits in the saved list; the prompt shows only until a choice.
  const saved = page.getByRole("combobox", { name: "Saved preset" });
  await expect(saved.locator("option")).toHaveText(["Choose…", "Default"]);
  await page.getByLabel("Word peak scale value", { exact: true }).fill("1.5");
  await page
    .getByLabel("Word peak scale value", { exact: true })
    .press("Enter");
  await saved.selectOption("default");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(saved.locator("option")).toHaveText(["Default"]);
  await expect(saved).toHaveValue("default");
  await expect(
    page.getByLabel("Word peak scale value", { exact: true }),
  ).toHaveValue("1.0505");
  await expect(
    page.getByRole("button", { name: "Delete Current", exact: true }),
  ).toBeDisabled();
  // A code shared from Spicy Lyrics pasted into the name box.
  await page
    .getByLabel("Preset name", { exact: true })
    .fill("SLP1:Bouncy|1.2,1.3,2,1,1,0.88,0.64,1.45,0.2,1.18,0.56");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".animator-message")).toHaveText(
    "Imported Bouncy.",
  );
  await expect(saved).toHaveValue(/^animator-/);
  await expect(
    page.getByLabel("Word peak scale value", { exact: true }),
  ).toHaveValue("1.2");
  const stored = await page.evaluate(
    () =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "save_settings")
        .at(-1)?.args.settings.lyrics_animator,
  );
  expect(stored.preset).toBe("Custom");
  expect(stored.saved[0].name).toBe("Bouncy");
  expect(stored.custom.verticalStrength).toBe(2);
  // A code copied elsewhere imports from the clipboard, read natively since
  // the webview refuses reads while it lacks focus.
  await page.evaluate(() => {
    (window as any).__clientTest.clipboard =
      "SLP1:Shared|1.1,1.2,2,1,1,0.88,0.64,1.45,0.2,1.18,0.56";
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".animator-message")).toHaveText(
    "Imported Shared.",
  );
  await expect(page.getByLabel("Preset name", { exact: true })).toHaveCSS(
    "color",
    "rgb(255, 255, 255)",
  );
  await page.screenshot({ path: "target/diagnostics/animator-panel.png" });
  // Closing leaves the full screen Manage entered.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".application")).not.toHaveClass(/immersive/);
  // Already in full screen, closing stays there.
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await page.mouse.move(900, 300);
  await page
    .locator(".lyrics-toolbar")
    .getByTitle("Lyssna settings", { exact: true })
    .click();
  await page.getByRole("tab", { name: "Effects", exact: true }).click();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "Close Animator Behavior" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".application")).toHaveClass(/immersive/);
});

test("queued songs show under Next in queue, then Next from the playlist", async ({
  page,
}) => {
  await startClient(page);
  const songs = ["Puppet", "High Forever", "Dracula"].map((name, index) => {
    const id = `queuedsong${index}`.padEnd(22, "x");
    return { ...track, id, uri: `spotify:track:${id}`, name };
  });
  await page.evaluate(
    ({ track, songs, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          context: "spotify:user:test-user:collection",
        },
        observed_at: Date.now(),
        changed: true,
      });
      host.emit({
        type: "playing_details",
        uri: track.uri,
        details: { artists: track.artists, queue: songs, queued: 1 },
      });
    },
    { track, songs, playback: emptyState.playback },
  );
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  const sections = page.locator(".queue-panel .queue-section");
  await expect(sections.locator("h3")).toHaveText([
    "Now playing",
    "Next in queue",
    "Next from: Liked Songs",
  ]);
  await expect(sections.nth(1).locator(".queue-row")).toHaveText(/Puppet/);
  await expect(sections.nth(2).locator(".queue-row")).toHaveCount(2);
  const sent = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "player")
          .at(-1)?.args.request,
    );
  // A queued song can be removed from its menu; playlist songs cannot.
  const menu = page.getByRole("menu", { name: "Song actions" });
  await sections.nth(1).locator(".queue-row").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Remove from queue" }).click();
  await expect.poll(sent).toMatchObject({
    command: "remove_from_queue",
    uri: songs[0].uri,
  });
  await sections
    .nth(2)
    .locator(".queue-row")
    .first()
    .click({ button: "right" });
  await expect(
    menu.getByRole("menuitem", { name: "Add to queue" }),
  ).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Remove from queue" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await sections.nth(1).getByRole("button", { name: "Clear queue" }).click();
  await expect.poll(sent).toMatchObject({ command: "clear_queue" });
});

test("DJ's queue shows only Now playing and songs the listener queued", async ({
  page,
}) => {
  await startClient(page);
  const songs = ["Puppet", "The Red", "The Kill"].map((name, index) => {
    const id = `djqueue${index}`.padEnd(22, "x");
    return { ...track, id, uri: `spotify:track:${id}`, name };
  });
  await page.evaluate(
    ({ track, songs, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({ type: "dj_context", active: true });
      host.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          context: "spotify:playlist:37i9dQZF1EYkqdzj48dyYq",
        },
        observed_at: Date.now(),
        changed: true,
      });
      host.emit({
        type: "playing_details",
        uri: track.uri,
        details: { artists: track.artists, queue: songs, queued: 1 },
      });
    },
    { track, songs, playback: emptyState.playback },
  );
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  const sections = page.locator(".queue-panel .queue-section");
  await expect(sections.locator("h3")).toHaveText([
    "Now playing",
    "Next in queue",
  ]);
  await expect(page.locator(".queue-panel")).not.toContainText("The Red");
});

test("Start a Jam from a song copies the invite and shows the Jam above the queue", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await startClient(page);
  await page.evaluate(
    ({ track, playback }) => {
      const host = (window as any).__clientTest;
      host.jamToStart = {
        session_id: "jamsession1",
        owner_id: "test-user",
        is_owner: true,
        members: [
          {
            id: "test-user",
            username: "test-user",
            display_name: "Stormanzani",
            image_url: null,
          },
        ],
        invite_url: "https://open.spotify.com/socialsession/jamtoken1",
        qr_svg:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><path d="M0 0h1v1H0zM1 1h1v1H1z"/></svg>',
        queue_only: false,
      };
      host.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
      host.emit({
        type: "playing_details",
        uri: track.uri,
        details: { artists: track.artists, queue: [], queued: 0 },
      });
    },
    { track, playback: emptyState.playback },
  );
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  await page
    .locator(".queue-panel .queue-row")
    .first()
    .click({ button: "right", force: true });
  const menu = page.getByRole("menu", { name: "Song actions" });
  await menu.getByRole("menuitem", { name: "Start a Jam" }).click();
  const jam = page.locator(".queue-panel .jam-card");
  await expect(jam.getByRole("heading")).toHaveText("Stormanzani’s Jam");
  await expect(jam).toContainText("Invite friends to your Jam");
  await expect(jam.locator(".jam-qr")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("https://open.spotify.com/socialsession/jamtoken1");
  // The Jam sits above Now playing.
  const above = await page.evaluate(
    () =>
      document
        .querySelector(".jam-card")!
        .compareDocumentPosition(document.querySelector(".queue-section")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(above).toBeTruthy();
  await jam
    .getByRole("switch", { name: "Let others change what's playing" })
    .click();
  await expect(
    jam.getByRole("switch", { name: "Let others change what's playing" }),
  ).not.toBeChecked();
  await jam.getByRole("button", { name: "Close invite" }).click();
  await expect(jam).not.toContainText("Invite friends to your Jam");
  // While a Jam runs, the song menu invites to it instead.
  await page
    .locator(".queue-panel .queue-row")
    .first()
    .click({ button: "right", force: true });
  await expect(menu.getByRole("menuitem", { name: "Start a Jam" })).toHaveCount(
    0,
  );
  await menu.getByRole("menuitem", { name: "Invite to Jam" }).click();
  await expect(jam).toContainText("Invite friends to your Jam");
  await jam.getByRole("button", { name: "End" }).click();
  await expect(jam).toHaveCount(0);
  // Pasting a Jam link from Spotify joins it.
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "https://spotify.link/IdREaHOTC7b");
    document.body.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  });
  await expect(jam.getByRole("heading")).toHaveText("Friend’s Jam");
  await expect(jam.getByRole("button", { name: "Leave" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "jam")
            .at(-1)?.args,
      ),
    )
    .toMatchObject({
      action: "join",
      link: "https://spotify.link/IdREaHOTC7b",
    });
  await jam.getByRole("button", { name: "Leave" }).click();
  await expect(jam).toHaveCount(0);
  await page
    .locator(".queue-panel .queue-row")
    .first()
    .click({ button: "right", force: true });
  await expect(
    menu.getByRole("menuitem", { name: "Start a Jam" }),
  ).toBeVisible();
});

test("A Jam that ends for this computer leaves the queue when Spotify reports it", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ track, playback }) => {
      const host = (window as any).__clientTest;
      host.jamToStart = {
        session_id: "jamsession1",
        owner_id: "friend",
        is_owner: false,
        members: [
          {
            id: "friend",
            username: "friend",
            display_name: "Friend",
            image_url: null,
          },
        ],
        invite_url: "https://open.spotify.com/socialsession/jamtoken1",
        qr_svg:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><path d="M0 0h1v1H0z"/></svg>',
        queue_only: false,
      };
      host.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
    },
    { track, playback: emptyState.playback },
  );
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData(
      "text/plain",
      "https://open.spotify.com/socialsession/jamtoken1",
    );
    document.body.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  });
  const jam = page.locator(".queue-panel .jam-card");
  await expect(jam.getByRole("heading")).toHaveText("Friend’s Jam");
  // The host ends the Jam: Spotify says so, and the card goes well before
  // the next periodic check.
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.jam = null;
    host.emit({ type: "jam_changed", following: false });
  });
  await expect(jam).toHaveCount(0, { timeout: 2000 });
});

test("a guest leaving drops off the Jam at once, even if a reply lags", async ({
  page,
}) => {
  await startClient(page);
  const member = (id: string, name: string) => ({
    id,
    username: id,
    display_name: name,
    image_url: null,
  });
  const started = {
    session_id: "jamsession2",
    owner_id: "me",
    is_owner: true,
    members: [member("me", "Me"), member("friend", "Friend")],
    invite_url: "https://open.spotify.com/socialsession/jamtoken2",
    qr_svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><path d="M0 0h1v1H0z"/></svg>',
    queue_only: false,
    timestamp: 1000,
  };
  await page.evaluate(
    ({ started, track, playback }) => {
      const host = (window as any).__clientTest;
      host.jam = started;
      host.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
    },
    { started, track, playback: emptyState.playback },
  );
  // A Jam this computer hosts, found when Spotify reports a change.
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "jam_changed",
      following: false,
    }),
  );
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  const members = page.locator(".queue-panel .jam-card .jam-members");
  await expect(members).toHaveAttribute("title", "2 in this Jam");
  // Spotify reports the friend left; the Jam service still answers with
  // its older view of the Jam.
  await page.evaluate(
    ({ started, me }) => {
      const host = (window as any).__clientTest;
      host.jam = started;
      host.emit({
        type: "jam_changed",
        following: false,
        jam: { ...started, members: [me], timestamp: 2000 },
      });
    },
    { started, me: member("me", "Me") },
  );
  await expect(members).toHaveAttribute("title", "1 in this Jam");
  await page.waitForTimeout(500);
  await expect(members).toHaveAttribute("title", "1 in this Jam");
});

test("a reshuffled queue never slides rows in from far away", async ({
  page,
}) => {
  await startClient(page);
  const songs = Array.from({ length: 30 }, (_, index) => ({
    ...track,
    uri: `spotify:track:song${String(index).padStart(2, "0")}`,
    name: `Song ${index}`,
  }));
  await page.evaluate(
    ({ track, songs }) =>
      (window as any).__clientTest.emit({
        type: "playing_details",
        uri: track.uri,
        details: { artists: track.artists, queue: songs },
      }),
    { track, songs },
  );
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  const panel = page.locator(".queue-panel");
  await expect(panel).toContainText("Song 29");
  // Skip to the next song, then Spotify sends a reshuffled queue.
  const shuffled = songs
    .slice(1)
    .map((song, index) => ({ song, key: (index * 17) % 29 }))
    .sort((a, b) => a.key - b.key)
    .map(({ song }) => song);
  await page.evaluate(
    ({ next, shuffled, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "playback",
        playback: { ...playback, item: next, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
      setTimeout(
        () =>
          host.emit({
            type: "playing_details",
            uri: next.uri,
            details: { artists: next.artists, queue: shuffled },
          }),
        150,
      );
    },
    { next: songs[0], shuffled, playback: emptyState.playback },
  );
  await page.waitForTimeout(210);
  await page.screenshot({ path: "target/diagnostics/queue-reshuffle.png" });
  // Mid-animation, the first rows sit near their places: no blank gap.
  const offsets = await panel
    .locator(".queue-section:last-child .queue-row")
    .evaluateAll((rows) =>
      rows.slice(0, 5).map((row) => {
        const transform = getComputedStyle(row).transform;
        return transform === "none"
          ? 0
          : Math.abs(new DOMMatrix(transform).m42);
      }),
    );
  for (const offset of offsets) expect(offset).toBeLessThan(80);
});

test("Settings reopen on the tab and scroll position they were left at", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Lyrics");
  const scroller = page.locator(".lyrics-settings-scroll");
  await scroller.evaluate((node) => node.scrollTo({ top: 300 }));
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(200);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Lyrics", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(200);
});

test("lyrics song and artist links dim on hover instead of underlining", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  const title = page.locator(".lyrics-title .song-title");
  await title.hover();
  await expect(title).toHaveCSS("text-decoration-line", "none");
  await expect(title).toHaveCSS("opacity", "0.75");
  const artist = page.locator(".lyrics-artists .artist-link").first();
  await artist.hover();
  await expect(artist).toHaveCSS("text-decoration-line", "none");
  await expect(artist).toHaveCSS("opacity", "0.75");
});

test("lyrics clip only at the page box, not at the text column", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await expect(page.locator(".lyrics-page .lyric-line").first()).toBeVisible();
  const room = await page
    .locator(".lyrics-page .lyric-scroll")
    .evaluate((scroller) => {
      const box = scroller.getBoundingClientRect();
      const text = scroller
        .querySelector(".lyric-line")!
        .getBoundingClientRect();
      return { left: text.left - box.left, right: box.right - text.right };
    });
  // A popping word at either edge has room before anything clips it.
  expect(room.left).toBeGreaterThanOrEqual(48);
  expect(room.right).toBeGreaterThanOrEqual(48);
});

test("bundled translations stay hidden unless turned on", async ({ page }) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Test",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Look to the rising sun",
            start_ms: 0,
            end_ms: 2000,
            translation: "迎着初升的朝阳",
            romanization: "",
            background: false,
            opposite: false,
            words: [],
          },
        ],
      },
    });
  }, track.uri);
  const line = page.locator(".lyrics-page .lyric-line").first();
  await expect(line).toContainText("Look to the rising sun");
  await expect(page.locator(".lyric-translation")).toHaveCount(0);
  await openSettings(page, "Lyrics");
  await page.getByRole("switch", { name: "Show translations" }).check();
  await page.keyboard.press("Escape");
  await expect(page.locator(".lyric-translation")).toHaveText("迎着初升的朝阳");
});

test("Space Gravity over Canvas starts words across the page, not bunched left", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, space_gravity: true },
      }),
    emptyState.settings,
  );
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await emitCanvas(page);
  await expect(page.locator(".lyrics-page")).toHaveClass(/canvas-lyrics/);
  await expect(
    page.locator(".gravity-word[data-spawned]").first(),
  ).toBeVisible();
  await page.waitForTimeout(300);
  const right = await page.locator(".lyrics-page").evaluate((root) => {
    const box = root.getBoundingClientRect();
    const words = [...root.querySelectorAll(".gravity-word[data-spawned]")];
    const centres = words.map((word) => {
      const rect = word.getBoundingClientRect();
      return (rect.left + rect.width / 2 - box.left) / box.width;
    });
    return centres.filter((x) => x > 0.5).length / centres.length;
  });
  // Lines are laid out in the lyrics column on the right before floating.
  expect(right).toBeGreaterThan(0.35);
});

async function gravityWithoutCanvas(page: Page) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          progress_ms: 40_000,
          device: { name: "Lyssna", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  await expect(
    page.locator(".gravity-word[data-spawned]").first(),
  ).toBeVisible();
}

test("in a small window the player's extra buttons keep clear of the progress bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startClient(page);
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: false,
          progress_ms: 0,
          device: { name: "Lyssna", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  const gap = await page.locator(".player-bar").evaluate((bar) => {
    const transport = bar.querySelector(".player-transport")!;
    const right = Math.max(
      ...[...transport.querySelectorAll("*")].map(
        (node) => node.getBoundingClientRect().right,
      ),
    );
    const extras = [...bar.querySelectorAll(".player-extras > *")]
      .map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.width > 0);
    return Math.min(...extras.map((rect) => rect.left)) - right;
  });
  await page.screenshot({ path: "test-results/player-small.png" });
  expect(gap).toBeGreaterThanOrEqual(12);
});

test("credits Show all opens Spotify's grouped Credits dialog", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: false,
          progress_ms: 0,
          device: { name: "Lyssna", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  const card = page.locator(".now-card", { hasText: "Credits" });
  await card.getByRole("button", { name: "Show all" }).click();
  const dialog = page.getByRole("dialog", { name: "Credits" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("h2")).toHaveText("Timing test");
  await expect(dialog.locator(".credits-group h3")).toHaveText([
    "Artist",
    "Composition & Lyrics",
    "Production & Engineering",
  ]);
  await expect(dialog).toContainText("Lyricist");
  await expect(dialog).toContainText("Test Label");
  // Main artists can be followed from the dialog, as in Spotify.
  await expect(dialog.getByRole("button", { name: /^Follow/ })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("lyrics artwork scales with the window and the title keeps to its width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await page.keyboard.press("Escape");
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate(
    ({ track, base }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: {
            ...track,
            name: "A song title long enough to run well past the artwork",
          },
          is_playing: false,
          progress_ms: 0,
          device: { name: "Lyssna", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback },
  );
  const measure = () =>
    page.locator(".lyrics-page").evaluate((root) => {
      const width = (selector: string) =>
        root.querySelector(selector)!.getBoundingClientRect().width;
      return {
        // The most the artwork may take: its column, or half the height.
        room: Math.min(width(".lyrics-album"), innerHeight / 2),
        cover: width(".lyrics-media > .cover"),
        title: width(".lyrics-title"),
        artists: width(".lyrics-artists"),
      };
    });
  const small = await measure();
  // It fills that room rather than stopping at a fixed size.
  expect(small.cover).toBeCloseTo(small.room, 0);
  expect(small.title).toBeLessThanOrEqual(small.cover + 1);
  expect(small.artists).toBeLessThanOrEqual(small.cover + 1);
  await page.screenshot({ path: "test-results/lyrics-art-1600.png" });
  await page.setViewportSize({ width: 2400, height: 1400 });
  await expect
    .poll(async () => (await measure()).cover)
    .toBeGreaterThan(small.cover * 1.2);
  const large = await measure();
  expect(large.cover).toBeCloseTo(large.room, 0);
  expect(large.cover).toBeGreaterThan(460);
  expect(large.title).toBeLessThanOrEqual(large.cover + 1);
  await page.screenshot({ path: "test-results/lyrics-art-2400.png" });
});

test("lyrics artwork loads a bigger size when it grows", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  await page.getByLabel("Canvas in lyrics").uncheck();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 760, height: 520 });
  await page.getByTitle("Lyrics", { exact: true }).click();
  const id = "0123456789abcdef01234567";
  await page.evaluate(
    ({ track, base, id }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: {
            ...track,
            album: {
              ...track.album,
              images: [
                { url: `https://i.scdn.co/image/ab67616d0000b273${id}` },
                { url: `https://i.scdn.co/image/ab67616d00001e02${id}` },
                { url: `https://i.scdn.co/image/ab67616d00004851${id}` },
              ],
            },
          },
          is_playing: false,
          progress_ms: 0,
          device: { name: "Lyssna", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { track, base: emptyState.playback, id },
  );
  const cover = page.locator(".lyrics-media > .cover img").first();
  await expect(cover).toHaveAttribute("src", /ab67616d00001e02/);
  await page.setViewportSize({ width: 2400, height: 1400 });
  await expect(cover).toHaveAttribute("src", /ab67616d0000b273/);
});

test("Space Gravity without Canvas floats around the artwork, not over it", async ({
  page,
}) => {
  await gravityWithoutCanvas(page);
  await page.waitForTimeout(2500);
  const result = await page.locator(".lyrics-page").evaluate((root) => {
    const rect = (selector: string) =>
      root.querySelector(selector)!.getBoundingClientRect();
    const cover = rect(".lyrics-media .cover");
    const title = rect(".lyrics-title");
    const column = rect(".lyrics-body");
    const words = [
      ...root.querySelectorAll(".gravity-word[data-spawned]:not(.exiting)"),
    ].map((word) => word.getBoundingClientRect());
    const centreInside = (word: DOMRect, box: DOMRect) => {
      const x = word.left + word.width / 2,
        y = word.top + word.height / 2;
      return x > box.left && x < box.right && y > box.top && y < box.bottom;
    };
    return {
      count: words.length,
      overCover: words.filter((word) => centreInside(word, cover)).length,
      overTitle: words.filter((word) => centreInside(word, title)).length,
      columnLeft: column.left,
      coverRight: cover.right,
    };
  });
  expect(result.count).toBeGreaterThan(0);
  expect(result.overCover).toBe(0);
  expect(result.overTitle).toBe(0);
  // Credits read as clearly as the pinned footer beside normal lyrics.
  const credits = await page.locator(".gravity-credits").evaluate((node) => ({
    size: parseFloat(getComputedStyle(node.querySelector("p")!).fontSize),
    gap: innerHeight - node.getBoundingClientRect().bottom,
  }));
  expect(credits.size).toBeGreaterThanOrEqual(15);
  // Credits keep their size and place when Space Gravity is turned off.
  const look = (root: string) =>
    page.locator(root).evaluate((node) => {
      const text = (selector: string) => {
        const element = node.querySelector(selector)!;
        return {
          size: parseFloat(getComputedStyle(element).fontSize),
          left: Math.round(element.getBoundingClientRect().left),
        };
      };
      return {
        writers: text(".writer-credits"),
        source: text(".lyric-source"),
        lineHeight: getComputedStyle(node.querySelector(".writer-credits")!)
          .lineHeight,
      };
    });
  const floating = await look(".gravity-credits");
  await openSettings(page, "Effects");
  await page.getByLabel("Space Gravity", { exact: true }).uncheck();
  await page.keyboard.press("Escape");
  const still = await look(".lyric-end-credits");
  expect(floating).toEqual(still);
});

test("Space Gravity keeps words in place when the same lyrics load again", async ({
  page,
}) => {
  await gravityWithoutCanvas(page);
  await page.waitForTimeout(600);
  const places = () =>
    page.locator(".gravity-word[data-spawned]").evaluateAll((words) =>
      Object.fromEntries(
        words.map((word) => {
          const rect = word.getBoundingClientRect();
          return [word.textContent, [rect.left, rect.top]];
        }),
      ),
    );
  const before = await places();
  await page.locator(".file-input").setInputFiles({
    name: "timing.ttml",
    mimeType: "application/xml",
    buffer: Buffer.from("<tt/>"),
  });
  await page.waitForTimeout(120);
  const after = await places();
  const moved = Object.keys(before)
    .filter((key) => after[key])
    .map((key) =>
      Math.hypot(
        after[key][0] - before[key][0],
        after[key][1] - before[key][1],
      ),
    );
  expect(moved.length).toBeGreaterThan(0);
  // Drift over a few frames, not a respawn across the page.
  expect(Math.max(...moved)).toBeLessThan(40);
});

test("clicking a queued song skips to it rather than playing it alone", async ({
  page,
}) => {
  await startClient(page);
  const songs = Array.from({ length: 3 }, (_, index) => ({
    ...track,
    uri: `spotify:track:next${String(index).padStart(2, "0")}`,
    name: `Next ${index}`,
  }));
  await page.evaluate(
    ({ uri, queue, artists }) =>
      (window as any).__clientTest.emit({
        type: "playing_details",
        uri,
        details: { artists, queue },
      }),
    { uri: track.uri, queue: songs, artists: track.artists },
  );
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  await page
    .locator(".queue-panel .queue-row")
    .filter({ hasText: "Next 1" })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "player")
          .map((entry: any) => entry.args.request)
          .at(-1),
      ),
    )
    .toMatchObject({ command: "skip_to", uri: "spotify:track:next01" });
});

test("the queue moves once on skip even when Spotify sends the queue first", async ({
  page,
}) => {
  await startClient(page);
  const songs = Array.from({ length: 12 }, (_, index) => ({
    ...track,
    uri: `spotify:track:next${String(index).padStart(2, "0")}`,
    name: `Next ${index}`,
  }));
  const details = (uri: string, queue: unknown[]) =>
    page.evaluate(
      ({ uri, queue, artists }) =>
        (window as any).__clientTest.emit({
          type: "playing_details",
          uri,
          details: { artists, queue },
        }),
      { uri, queue, artists: track.artists },
    );
  await details(track.uri, songs);
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  const panel = page.locator(".queue-panel");
  const firstNext = panel
    .locator(".queue-section:last-child .queue-row")
    .first();
  await expect(firstNext).toContainText("Next 0");
  await page.waitForTimeout(400);
  // The advanced queue arrives before the song change: nothing moves yet.
  await details(track.uri, songs.slice(1));
  await page.waitForTimeout(50);
  await expect(firstNext).toContainText("Next 0");
  // Then the song changes, and rows slide up from where they show,
  // never dropping back down mid-slide.
  const trace = await page.evaluate(
    async ({ next, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "playback",
        playback: { ...playback, item: next, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
      const tops: number[] = [];
      const row = () =>
        [...document.querySelectorAll(".queue-panel .queue-row")].find(
          (element) => element.textContent?.includes("Next 1"),
        )!;
      await new Promise<void>((resolve) => {
        const start = performance.now();
        const sample = () => {
          tops.push(row().getBoundingClientRect().top);
          if (performance.now() - start < 350) requestAnimationFrame(sample);
          else resolve();
        };
        requestAnimationFrame(sample);
      });
      return tops;
    },
    { next: songs[0], playback: emptyState.playback },
  );
  await expect(
    panel.locator(".queue-section:first-of-type .queue-row"),
  ).toContainText("Next 0");
  await expect(firstNext).toContainText("Next 1");
  for (let index = 1; index < trace.length; index += 1)
    expect(trace[index]).toBeLessThanOrEqual(trace[index - 1] + 0.5);
  expect(trace[0] - trace.at(-1)!).toBeGreaterThan(20);
});

test("the release year dot sits evenly between year and artist", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: {
            ...track,
            album: { ...track.album, release_date: "2025-01-01" },
          },
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  const gaps = await page.locator(".lyrics-artists").evaluate((root) => {
    const range = document.createRange();
    const box = (node: Node) => {
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const year = box(root.querySelector(".lyrics-year")!.firstChild!);
    const dot = box(root.querySelector(".lyrics-year-dot")!);
    const artist = box(root.querySelector(".lyrics-artists .text-link")!);
    return [dot.left - year.right, artist.left - dot.right];
  });
  expect(Math.abs(gaps[0] - gaps[1])).toBeLessThanOrEqual(2);
});

test("Settings is solid without Liquid Glass and glass with it", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "General");
  const panel = page.locator(".lyrics-settings").first();
  await expect(panel).toHaveCSS("background-color", "rgb(25, 25, 25)");
  await expect(panel).toHaveCSS("backdrop-filter", "none");
  // A clear dim sets Settings apart from the page behind.
  await expect(page.locator(".lyrics-settings-backdrop")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0.6)",
  );
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, liquid_glass: true },
      }),
    emptyState.settings,
  );
  await expect(panel).not.toHaveCSS("backdrop-filter", "none");
});

test("full screen artwork keeps its share of the screen at any resolution", async ({
  page,
}) => {
  const share = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    const cover = (await page.locator(".lyrics-media > .cover").boundingBox())!;
    return cover.height / height;
  };
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, canvas_lyrics: false },
      }),
    emptyState.settings,
  );
  await showLyrics(page);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  const hd = await share(1920, 1080);
  const uhd = await share(3840, 2160);
  expect(hd).toBeGreaterThan(0.4);
  expect(Math.abs(hd - uhd)).toBeLessThan(0.02);
});

test("sung lyrics paint every glyph to its tips, in any font", async ({
  page,
}) => {
  // The fill runs over each syllable's box. Glyphs that reach past their
  // advance (slanted tops, swash tails) must still be painted sung once the
  // syllable is sung, and not sung before it starts.
  const css = readFileSync("frontend/styles.css", "utf8");
  const paint = css.match(/\n\.lyric-paint \{[\s\S]*?\n\}/)![0];
  const fonts = ["Hemi Head", "Gabriola", "Times New Roman"];
  await page.setContent(`<style>
    body { margin: 0; background: #000; }
    ${paint}
    .row { font-size: 110px; padding: 40px 60px; white-space: nowrap; color: transparent; }
    .solid .lyric-paint { background: #fff; -webkit-background-clip: text; background-clip: text; }
    .lyric-paint { --sung-alpha: 1; --unsung-alpha: 0.4; }
  </style>
  ${fonts
    .map((font) =>
      ["solid", "sung", "unsung"]
        .map(
          (kind) =>
            `<div class="row ${kind}" style="font-family: '${font}'; font-style: italic; --gradient-ratio: ${kind === "unsung" ? -0.2 : 1}">${[..."lfjy"].map((letter) => `<span class="lyric-paint">${letter}</span>`).join("")}</div>`,
        )
        .join(""),
    )
    .join("")}`);
  await page.evaluate(() => document.fonts.ready);
  const rows = page.locator(".row");
  const pixels = async (index: number) => {
    const shot = await rows.nth(index).screenshot();
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const values = context.getImageData(0, 0, image.width, image.height).data;
      return Array.from({ length: values.length / 4 }, (_, i) => values[i * 4]);
    }, shot.toString("base64"));
  };
  for (let font = 0; font < fonts.length; font += 1) {
    const [solid, sung, unsung] = await Promise.all(
      [0, 1, 2].map((kind) => pixels(font * 3 + kind)),
    );
    const ink = solid.flatMap((value, index) => (value > 230 ? [index] : []));
    expect(ink.length).toBeGreaterThan(500);
    // Fully inside glyphs: sung is full white, unsung is dim.
    const dimSung = ink.filter((index) => sung[index] < 200).length;
    const brightUnsung = ink.filter((index) => unsung[index] > 140).length;
    expect(dimSung, `${fonts[font]} sung`).toBe(0);
    expect(brightUnsung, `${fonts[font]} unsung`).toBe(0);
  }
});

test("pinned lyric credits line up with the writers above", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, lyrics_pinned_footer: "no_writers" },
      }),
    emptyState.settings,
  );
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  const display = page.locator(".lyrics-page .lyrics-display");
  await display.locator(".lyric-scroll").evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const lefts = await display.evaluate((root) => {
    const range = document.createRange();
    const start = (node: Element) => {
      range.selectNodeContents(node);
      return range.getClientRects()[0]?.left;
    };
    return {
      writers: start(root.querySelector(".lyric-end-credits p")!),
      source: start(root.querySelector(".lyric-source")!),
    };
  });
  expect(Math.abs(lefts.writers! - lefts.source!)).toBeLessThanOrEqual(1);
});

test("hovering the progress bar previews the time under the pointer", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  const bar = page.getByLabel("Seek position");
  const box = (await bar.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
  const tooltip = page.locator(".seek-tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(/^\d+:\d{2}$/);
  expect(
    await bar.evaluate((node) =>
      parseFloat(node.style.getPropertyValue("--hover")),
    ),
  ).toBeCloseTo(75, 0);
  // The seek bar hovers like the volume bar: green fill, light preview.
  const background = (node: Element) => getComputedStyle(node).backgroundImage;
  const hovered = await bar.evaluate(background);
  expect(hovered).toContain("rgb(30, 215, 96)");
  expect(hovered).toContain("rgba(255, 255, 255, 0.3)");
  const volume = page.getByLabel("Volume", { exact: true });
  const volumeBox = (await volume.boundingBox())!;
  await page.mouse.move(
    volumeBox.x + volumeBox.width * 0.9,
    volumeBox.y + volumeBox.height / 2,
  );
  expect((await volume.evaluate(background)).replace(/[\d.]+%/g, "")).toBe(
    hovered.replace(/[\d.]+%/g, ""),
  );
  await page.mouse.move(box.x + box.width / 2, box.y - 200);
  await expect(tooltip).toHaveCount(0);
  // At rest both end in the same rounded cap.
  expect(await bar.evaluate(background)).toContain("radial-gradient");
});

test("the bell opens What's New with new and earlier releases", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const release = (name: string, isNew: boolean, daysAgo: number) => ({
      id: `music_release:${name}`,
      uri: `spotify:album:${name.padEnd(22, "x").slice(0, 22)}`,
      name,
      album_type: "SINGLE",
      artists: [
        {
          id: "0pWR7TsFhvSCnbmHDjWgrE",
          uri: "spotify:artist:0pWR7TsFhvSCnbmHDjWgrE",
          name: "Creepy Nuts",
        },
      ],
      images: [{ url: "https://artwork.example.test/cover.svg", width: 640 }],
      released: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      new: isNew,
    });
    (window as any).__clientTest.whatsNew = [
      release("Fresh", true, 4),
      release("Older", false, 8),
    ];
  });
  await page.getByRole("button", { name: "What's New" }).click();
  const feed = page.locator(".review-sidebar .whats-new-panel");
  await expect(feed.getByRole("heading", { name: "What’s New" })).toBeVisible();
  await expect(feed).toHaveClass(/overlay-scrolled/);
  await expect(feed.locator("section").first()).toContainText("New");
  await expect(feed.locator("section").first()).toContainText("Fresh");
  await expect(feed.locator("section").first()).toContainText(/Single\s*·/);
  await expect(feed.locator("section").nth(1)).toContainText("Earlier");
  await expect(feed.locator("section").nth(1)).toContainText("Older");
  const plays = await feed
    .getByRole("button", { name: /^Play / })
    .evaluateAll((buttons) =>
      buttons.map((button) => Math.round(button.getBoundingClientRect().right)),
    );
  expect(new Set(plays).size).toBe(1);
  await page.screenshot({ path: "target/diagnostics/whats-new.png" });
  await page.evaluate((song) => {
    (window as any).__discography = {
      tracks: { Freshxxxxxxxxxxxxxxxxx: [[song], {}] },
    };
  }, track);
  await feed.getByText("Fresh", { exact: true }).click({ button: "right" });
  await expect(page.locator(".song-menu:not(.entity-menu)")).toBeVisible();
  await page.keyboard.press("Escape");
  await feed.getByText("Older", { exact: true }).click({ button: "right" });
  await expect(page.locator(".entity-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await feed
    .getByRole("button", { name: "Save to Your Library" })
    .first()
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) => entry.command === "save_item" && entry.args.saved,
        ),
      ),
    )
    .toBe(true);
});
test("Local Files sorts by Recents like a playlist and stays on top only when pinned", async ({
  page,
}) => {
  await startClient(page);
  const road = {
    id: "4123456789abcdefghijkl",
    name: "Road trip",
    images: [],
    owner: { id: "test-user" },
    collaborative: false,
  };
  const order = (played: Record<string, number>, pinned: string[] = []) =>
    page.evaluate(
      ({ settings, played, pinned }) =>
        (window as any).__clientTest.emit({
          type: "settings",
          settings: {
            ...settings,
            show_local_files: true,
            library_order: {
              "test-user": { pinned, recent: [], items: [], played },
            },
          },
        }),
      { settings: emptyState.settings, played, pinned },
    );
  await page.evaluate(
    (road) =>
      (window as any).__clientTest.emit({ type: "library", playlists: [road] }),
    road,
  );
  const names = () =>
    page
      .locator(".library-list .library-item:not(.spotify-folder) strong")
      .allTextContents();
  // Played earlier than Road trip, from an earlier run: below it.
  await order({ "spotify:playlist:4123456789abcdefghijkl": 2000, local: 1000 });
  await expect
    .poll(async () => {
      const list = await names();
      return list.indexOf("Local Files") > list.indexOf("Road trip");
    })
    .toBe(true);
  await order({ "spotify:playlist:4123456789abcdefghijkl": 1000, local: 2000 });
  await expect
    .poll(async () => {
      const list = await names();
      return list.indexOf("Local Files") < list.indexOf("Road trip");
    })
    .toBe(true);
  // Pinned, it joins the pins above every unpinned row.
  await order(
    { "spotify:playlist:4123456789abcdefghijkl": 2000, local: 1000 },
    ["local"],
  );
  const local = page.locator(".library-local");
  await expect(local.locator(".pinned-mark")).toHaveCount(1);
  await expect
    .poll(async () => {
      const list = await names();
      return list.indexOf("Local Files") < list.indexOf("Road trip");
    })
    .toBe(true);
  await local.hover();
  await local.getByRole("button", { name: "Unpin Local Files" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings.library_order["test-user"].pinned,
      ),
    )
    .toEqual([]);
});

test("Your Library lists saved albums and followed artists", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    (window as any).__clientTest.libraryItems = {
      albums: [
        {
          id: "5jGFlFGPRbQYzKUM5ux9v3",
          uri: "spotify:album:5jGFlFGPRbQYzKUM5ux9v3",
          name: "Saved Single",
          images: [],
          artists: [
            { id: "0pWR7TsFhvSCnbmHDjWgrE", uri: "", name: "Creepy Nuts" },
          ],
        },
      ],
      artists: [
        {
          id: "0pWR7TsFhvSCnbmHDjWgrE",
          uri: "spotify:artist:0pWR7TsFhvSCnbmHDjWgrE",
          name: "Creepy Nuts",
          images: [],
        },
      ],
      // Followed just now, saved long ago: Recents puts the artist first.
      recency: {
        "spotify:artist:0pWR7TsFhvSCnbmHDjWgrE": Date.now() - 1000,
        "spotify:album:5jGFlFGPRbQYzKUM5ux9v3": 1,
      },
    };
  });
  const library = page.locator(".library-panel");
  // No Refresh buttons: F5 reloads the library, as in a browser.
  await expect(
    page.getByTitle(/^Refresh (library|page|personalized Home)$/),
  ).toHaveCount(0);
  await page.keyboard.press("F5");
  // No chip is chosen at first: playlists, albums and artists all show.
  await expect(library.locator(".library-filters .chip.selected")).toHaveCount(
    0,
  );
  await expect(
    library.locator(".library-item", { hasText: "Saved Single" }),
  ).toBeVisible();
  await expect(library.locator(".library-liked")).toBeVisible();
  // Mixed by Recents, not grouped by kind.
  const names = await library
    .locator(
      ".library-list > .library-item strong, .library-list > div:not(.library-liked, .library-local) .library-item strong",
    )
    .allTextContents();
  expect(names.indexOf("Creepy Nuts")).toBeLessThan(
    names.indexOf("Saved Single"),
  );
  // Test playlists carry no dates, so both collection rows come first.
  expect(names.slice(0, 2)).toEqual(["Creepy Nuts", "Saved Single"]);
  const playlists = library.getByRole("button", {
    name: "Playlists",
    exact: true,
  });
  await playlists.click();
  await expect(playlists).toHaveAttribute("aria-pressed", "true");
  await expect(
    library.locator(".library-item", { hasText: "Saved Single" }),
  ).toHaveCount(0);
  // Clicking it again goes back to everything.
  await playlists.click();
  await expect(playlists).toHaveAttribute("aria-pressed", "false");
  await expect(
    library.locator(".library-item", { hasText: "Saved Single" }),
  ).toBeVisible();
  await library.getByRole("button", { name: "Albums", exact: true }).click();
  const album = library.locator(".library-item", { hasText: "Saved Single" });
  await expect(album).toContainText("Album · Creepy Nuts");
  await expect(library.locator(".library-liked")).toBeHidden();
  await library.getByRole("button", { name: "Artists", exact: true }).click();
  const artist = library.locator(".library-item", { hasText: "Creepy Nuts" });
  await expect(artist).toContainText("Artist");
  await expect(artist.locator(".cover")).toHaveClass(/artist-cover/);
  await artist.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) =>
            entry.command === "browse" &&
            JSON.stringify(entry.args).includes(
              "artist:0pWR7TsFhvSCnbmHDjWgrE",
            ),
        ),
      ),
    )
    .toBe(true);
});

test("Sync feedback lists reviewer decisions and acknowledges them", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const host = window as any;
    host.__lyssnaAccount = { id: "me", role: "user" };
    host.__acknowledged = [];
    const submission = {
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_id: "song",
      song_title: "Bling-Bang-Bang-Born",
      kind: "new",
      submitter_id: "me",
      submitter_tier: 1,
      status: "changes_requested",
      decision_note: "Line two starts early at 0:42.",
      decided_by: "rev",
      decided_at: "2026-11-30T10:00:00Z",
      submitted_at: "2026-11-29T10:00:00Z",
      head_revision_id: "rev1",
      proposed_links: [
        { platform: "spotify", external_id: "0123456789abcdefghijkl" },
      ],
      major_rewrite: false,
      light_review: false,
      priority: false,
      head_score: 0,
      head_votes: 0,
    };
    host.__lyssnaReview = ({ method, path, body }: any) => {
      if (path === "/v1/me/submissions?limit=200") return [submission];
      if (path === "/v1/me/notifications?limit=200")
        return [
          {
            id: "n1",
            kind: "submission.comment",
            payload: { submission_id: "other", song: "Otonoke" },
            read: host.__acknowledged.includes("n1"),
            created_at: "2026-12-01T10:00:00Z",
          },
        ];
      if (method === "post" && path === "/v1/me/notifications/read") {
        host.__acknowledged.push(...body.ids);
        return null;
      }
      if (path === `/v1/submissions/${submission.id}`) return submission;
      if (path === `/v1/submissions/${submission.id}/comments`) return [];
      if (path === "/v1/revisions/rev1/ttml")
        return '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0:01.000" end="0:02.000">Line</p></div></body></tt>';
      if (path === "/v1/users/rev")
        return { username: "Reviewer", avatar_url: null };
      return null;
    };
    host.__clientTest.whatsNew = [];
  });
  await page.getByRole("button", { name: "What's New" }).click();
  const panel = page.locator(".whats-new-panel");
  const tab = panel.getByRole("button", { name: /Sync feedback/ });
  await expect(tab).toHaveText("Sync feedback (1)");
  await tab.click();
  await expect(
    panel.getByRole("region", { name: "Changes requested" }),
  ).toContainText("Bling-Bang-Bang-Born");
  await panel
    .getByRole("button", { name: /Acknowledge reviewer comment/ })
    .click();
  await expect(tab).toHaveText("Sync feedback");
  expect(await page.evaluate(() => (window as any).__acknowledged)).toEqual([
    "n1",
  ]);
  await panel.getByRole("button", { name: /Bling-Bang-Bang-Born/ }).click();
  await expect(panel).toContainText("Line two starts early at");
  await expect(panel.getByRole("button", { name: "Reviewer" })).toBeVisible();
  await page.screenshot({
    path: "target/diagnostics/sync-feedback.png",
  });
  await expect(
    panel.getByRole("button", { name: "Open in editor" }),
  ).toBeEnabled();
  await playLyricTrack(page);
  await panel.getByRole("button", { name: "0:42", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "TTML Creator" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) =>
            entry.command === "parse_lyric_file" &&
            entry.args.filename === "review.ttml",
        ),
      ),
    )
    .toBe(true);
  await panel.getByRole("button", { name: "All feedback" }).click();
  await panel.getByRole("button", { name: "Close What's New" }).click();
  await expect(panel).toHaveCount(0);
});

test("What's New waits for the session when the app opens on it", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const host = window as any;
    host.__clientTest.emit({ type: "native", ready: false, status: "" });
    host.__clientTest.whatsNew = [
      {
        id: "music_release:late",
        uri: "spotify:album:5jGFlFGPRbQYzKUM5ux9v3",
        name: "Late Release",
        album_type: "SINGLE",
        artists: [],
        images: [],
        released: new Date().toISOString(),
        new: true,
      },
    ];
  });
  await page.getByRole("button", { name: "What's New" }).click();
  const feed = page.locator(".whats-new-panel");
  await expect(feed).toContainText("Loading");
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (entry: any) => entry.command === "whats_new",
      ),
    ),
  ).toBe(false);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "native",
      ready: true,
      status: "",
    }),
  );
  await expect(feed).toContainText("Late Release");
});

test("Early scroll is on at 200 ms; its time hides with it and saves", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Lyrics");
  const slider = page.getByLabel("Early scroll time", { exact: true });
  const toggle = page.getByRole("switch", {
    name: "Early scroll",
    exact: true,
  });
  await expect(toggle).toBeChecked();
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue("200");
  await toggle.click();
  await expect(slider).toHaveCount(0);
  await toggle.click();
  await expect(slider).toBeEnabled();
  await slider.fill("500");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings.lyrics_early_scroll_ms,
      ),
    )
    .toBe(500);
});

test("lyrics show a loading skeleton until they arrive or fail", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const skeleton = page.locator(".lyrics-skeleton");
  await expect(skeleton).toBeVisible();
  await expect(
    page.getByRole("status", { name: "Loading lyrics" }),
  ).toBeVisible();
  await expect(skeleton.locator("p")).toHaveCount(0);
  await expect(skeleton.locator(".lyrics-skeleton-lines span")).toHaveCount(12);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyric_error",
      uri,
      message: "No lyrics",
    });
  }, track.uri);
  await expect(skeleton).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Lyrics unavailable" }),
  ).toBeVisible();

  await openSettings(page, "Lyrics");
  await page
    .getByRole("switch", { name: "Lyrics loading skeleton", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings.lyrics_skeleton,
      ),
    )
    .toBe(false);
});

test("credits follow a duet that ends on the right when asked", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (text: string, start: number, opposite: boolean) => ({
      text,
      start_ms: start,
      end_ms: start + 1000,
      translation: "",
      romanization: "",
      background: false,
      opposite,
      words: [],
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        songwriters: ["Test Writer"],
        lines: [line("Left", 1000, false), line("Right", 2000, true)],
      },
    });
  }, track.uri);
  const display = page.locator(".lyrics-display");
  const credits = display.locator(".lyric-end-credits");
  await expect(credits).toHaveCSS("text-align", "start");
  await openSettings(page, "Lyrics");
  await page
    .getByRole("switch", { name: "Credits follow the last singer" })
    .click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(display).toHaveClass(/credits-right/);
  await expect(credits).toHaveCSS("text-align", "right");
  await openSettings(page, "Lyrics");
  await page.getByRole("switch", { name: "Flip duet sides" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(credits).toHaveCSS("text-align", "start");
});

test("Persian duet lines read right to left on both sides", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (
      text: string,
      start: number,
      opposite: boolean,
      background = false,
      timed = true,
    ) => {
      const words = text.split(" ").map((word, index) => ({
        text: index ? ` ${word}` : word,
        start_ms: start + index * 300,
        end_ms: start + index * 300 + 300,
      }));
      return {
        text,
        start_ms: start,
        end_ms: start + 1500,
        translation: "",
        romanization: "",
        background,
        opposite,
        words: timed ? words : [],
      };
    };
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          { ...line("دلم برای تو تنگ شده", 1000, false), section: "کر" },
          { ...line("من هم دلم تنگ است", 3000, true), section: "کر" },
          line("تنگ است", 3200, true, true),
          line("بیا پیش من", 5000, true, false, false),
          line("Hello there friend", 7000, true),
        ],
      },
    });
  }, track.uri);
  const display = page.locator(".lyrics-display");
  const lines = display.locator(".lyric-line");
  await expect(lines).toHaveCount(5);
  const layout = (index: number) =>
    lines.nth(index).evaluate((line) => {
      const box = line.getBoundingClientRect();
      const style = getComputedStyle(line);
      const words = [...line.querySelectorAll(".lyric-main .lyric-word")].map(
        (word) => {
          const rect = word.getBoundingClientRect();
          return { left: rect.left, top: Math.round(rect.top) };
        },
      );
      const text = line.querySelector(".lyric-main")!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const ink = range.getBoundingClientRect();
      return {
        direction: style.direction,
        left: ink.left - box.left - parseFloat(style.paddingLeft),
        right: box.right - parseFloat(style.paddingRight) - ink.right,
        order: words,
      };
    });
  const rightToLeft = (order: { left: number; top: number }[]) =>
    order.every((word, index) => {
      const before = order[index - 1];
      if (!before) return true;
      return word.top === before.top
        ? word.left < before.left
        : word.top > before.top;
    });
  await expect(display).toHaveClass(/lyrics-flip-duet/);
  const lead = await layout(0);
  expect(lead.direction).toBe("rtl");
  expect(lead.order.length).toBe(5);
  expect(rightToLeft(lead.order)).toBe(true);
  expect(lead.right).toBeLessThan(2);
  for (const index of [1, 2]) {
    const duet = await layout(index);
    expect(duet.direction).toBe("rtl");
    expect(duet.order.length).toBeGreaterThan(1);
    expect(rightToLeft(duet.order)).toBe(true);
    expect(duet.left).toBeLessThan(2);
  }
  const plain = await layout(3);
  expect(plain.direction).toBe("rtl");
  expect(plain.left).toBeLessThan(2);
  const english = await layout(4);
  expect(english.direction).toBe("ltr");
  expect(english.left).toBeLessThan(2);
  await expect(lines.nth(1).locator(".lyric-paint").first()).toHaveCSS(
    "--sweep-angle",
    "270deg",
  );
  const sections = display.locator(".lyric-section");
  await expect(sections.nth(0)).toHaveCSS("direction", "rtl");
  await expect(sections.nth(0)).toHaveCSS("text-align", "right");
  await expect(sections.nth(1)).toHaveCSS("direction", "rtl");
  await expect(sections.nth(1)).toHaveCSS("text-align", "left");
  await openSettings(page, "Lyrics");
  await page.getByRole("switch", { name: "Flip duet sides" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(display).not.toHaveClass(/lyrics-flip-duet/);
  const flipped = await layout(1);
  expect(flipped.direction).toBe("rtl");
  expect(rightToLeft(flipped.order)).toBe(true);
  expect(flipped.right).toBeLessThan(2);
  const flippedLead = await layout(0);
  expect(rightToLeft(flippedLead.order)).toBe(true);
  expect(flippedLead.left).toBeLessThan(2);
});

test("Hebrew lyrics read right to left in Highlighter and Space Gravity", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate(
    ({ baseTrack, basePlayback, settings }) => {
      const api = (window as any).__clientTest;
      const ytmTrack = {
        ...baseTrack,
        uri: "ytm:track:hebrew-test",
        name: "יש בי אהבה (ישראל בידור) (feat. עדן בן זקן)",
      };
      api.emit({
        type: "playback",
        playback: {
          ...basePlayback,
          item: ytmTrack,
          is_playing: false,
          progress_ms: 1400,
          device: { id: "ytm", name: "YouTube Music", is_active: true },
        },
        observed_at: Date.now(),
      });
      api.emit({
        type: "lyrics",
        uri: ytmTrack.uri,
        lyrics: {
          source: "lrc.red",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "בין האתמול לעתיד",
              start_ms: 1000,
              end_ms: 3000,
              translation: "בין האתמול לעתיד",
              romanization: "",
              background: false,
              opposite: false,
              words: [
                { text: "בין", start_ms: 1000, end_ms: 1600 },
                { text: " האתמול", start_ms: 1600, end_ms: 2300 },
                { text: " לעתיד", start_ms: 2300, end_ms: 3000 },
              ],
            },
            {
              text: "ומחכים לבואה",
              start_ms: 3200,
              end_ms: 5200,
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [
                { text: "ומחכים", start_ms: 3200, end_ms: 4200 },
                { text: " לבואה", start_ms: 4200, end_ms: 5200 },
              ],
            },
          ],
        },
      });
      api.emit({
        type: "settings",
        settings: { ...settings, lyrics_highlighter: true },
      });
    },
    {
      baseTrack: track,
      basePlayback: emptyState.playback,
      settings: emptyState.settings,
    },
  );
  const title = page.locator(".lyrics-title .song-title");
  await expect(title).toHaveAttribute("dir", "auto");
  await expect(title).toHaveCSS("direction", "rtl");

  const firstLine = page.locator(".lyrics-display .lyric-line").first();
  await expect(firstLine).toHaveAttribute("dir", "rtl");
  await expect(firstLine.locator(".highlighter-ink")).toHaveCSS(
    "scale",
    "-1 1",
  );
  await expect(firstLine.locator(".highlighter-tip").first()).toBeVisible();
  const highlighterCheck = await firstLine.evaluate((line) => {
    const pieces = [
      ...line.querySelectorAll<HTMLElement>(".highlighter-piece"),
    ];
    const tip = line.querySelector<HTMLElement>(".highlighter-tip")!;
    const firstWord = pieces[0].getBoundingClientRect();
    const lastWord = pieces[pieces.length - 1].getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const tipCenter = (tipRect.left + tipRect.right) / 2;
    return {
      firstRightOfLast: firstWord.left > lastWord.left,
      tipOnFirstWord:
        tipCenter >= firstWord.left - 8 && tipCenter <= firstWord.right + 8,
    };
  });
  expect(highlighterCheck.firstRightOfLast).toBe(true);
  expect(highlighterCheck.tipOnFirstWord).toBe(true);

  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          lyrics_highlighter: false,
          space_gravity: true,
        },
      }),
    emptyState.settings,
  );
  const gravityLine = page.locator(".gravity-line").first();
  await expect(gravityLine).toHaveAttribute("dir", "rtl");
  await expect(gravityLine.locator(".lyric-paint").first()).toHaveCSS(
    "--sweep-angle",
    "270deg",
  );
});

test("Hebrew songs keep romanization readable and waiting dots on the right", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (parts: string[], start: number) => ({
      text: parts.join(""),
      start_ms: start,
      end_ms: start + 2000,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      direction: "rtl",
      words: parts.map((text, index) => ({
        text,
        start_ms: start + index * 300,
        end_ms: start + index * 300 + 300,
      })),
    });
    const api = (window as any).__clientTest;
    api.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            ...line(["בין", " האפל", " לנסתר"], 10000),
            reading: line(["Ben", " haa", "fel", " la", "ni", "star"], 10000),
          },
        ],
      },
    });
    api.emit({
      type: "native_position",
      uri,
      position_ms: 4000,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const reading = page.locator(".lyrics-page .lyric-romanization");
  await expect(reading).toHaveCSS("direction", "ltr");
  const lefts = await reading
    .locator(".lyric-syllable")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().left),
    );
  expect(lefts).toHaveLength(6);
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  const wait = page.locator(".lyrics-page .lyric-wait[aria-hidden='false']");
  await expect(wait).toBeVisible();
  const dots = await wait.evaluate((row) => {
    const box = row.getBoundingClientRect();
    const group = row.querySelector(".lyric-wait-dots")!;
    const [first, , last] = [...group.children].map(
      (dot) => dot.getBoundingClientRect().left,
    );
    return {
      gap: box.right - group.getBoundingClientRect().right,
      firstOnRight: first > last,
    };
  });
  expect(dots.gap).toBeLessThan(6);
  expect(dots.firstOnRight).toBe(true);
});

test("a Persian word split into syllables keeps its letters joined", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const pieces = ["دل", "تنگ", "م", " برای", " تو"];
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: pieces.join(""),
            start_ms: 1000,
            end_ms: 4000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: pieces.map((text, index) => ({
              text,
              start_ms: 1000 + index * 400,
              end_ms: 1400 + index * 400,
            })),
          },
        ],
      },
    });
  }, track.uri);
  const word = page.locator(".lyric-line .lyric-word").first();
  await expect(word).toHaveAttribute("data-joined-script", "true");
  await expect(word.locator(".lyric-syllable")).toHaveCount(3);
  await expect(word.locator(".lyric-syllable").first()).toHaveCSS(
    "display",
    "inline",
  );
  // Joined letters take their narrower connected forms.
  const widths = await word.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;white-space:pre";
    const whole = probe.cloneNode() as HTMLElement;
    whole.textContent = "دلتنگم";
    const split = probe.cloneNode() as HTMLElement;
    for (const text of ["دل", "تنگ", "م"]) {
      const box = document.createElement("span");
      box.style.display = "inline-block";
      box.textContent = text;
      split.append(box);
    }
    element.append(whole, split);
    const result = {
      word: [...element.querySelectorAll(".lyric-syllable")].reduce(
        (sum, syllable) => sum + syllable.getBoundingClientRect().width,
        0,
      ),
      whole: whole.getBoundingClientRect().width,
      split: split.getBoundingClientRect().width,
    };
    whole.remove();
    split.remove();
    return result;
  });
  expect(widths.split).toBeGreaterThan(widths.whole + 1);
  expect(Math.abs(widths.word - widths.whole)).toBeLessThan(1);
});

test("minimal lyrics mode hides sung lines in full screen only", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Minimal lyrics mode" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  const display = page.locator(".lyrics-display");
  await expect(display).toHaveClass(/minimal/);
  const past = display.locator(".lyric-line.past").first();
  const active = display.locator(".lyric-line.active").first();
  const coming = display.locator(".lyric-line:not(.past):not(.active)").last();
  await expect(past).toHaveCSS("opacity", "0.497");
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await expect(past).toHaveCSS("opacity", "0");
  await expect(coming).toHaveCSS("opacity", "0.5");
  await expect(active).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await expect(past).toHaveCSS("opacity", "0.497");
});

test("lyrics artwork crossfades to the next song's cover", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const cover = page.locator(".lyrics-media .cover");
  await expect
    .poll(() =>
      cover
        .locator("img")
        .first()
        .evaluate((image) => {
          const element = image as HTMLImageElement;
          return element.complete && element.naturalWidth > 0;
        }),
    )
    .toBe(true);
  await page.evaluate(
    ({ playback, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: {
            ...track,
            uri: "spotify:track:2123456789abcdefghijkl",
            id: "2123456789abcdefghijkl",
            album: {
              ...track.album,
              images: [{ url: "https://artwork.example.test/next.svg" }],
            },
          },
        },
        observed_at: Date.now(),
        changed: true,
      }),
    { playback: emptyState.playback, track },
  );
  await expect(cover.locator(".cover-previous")).toHaveCount(1);
  await expect(cover.locator(".cover-previous")).toHaveCount(0);
  await expect(cover.locator("img")).toHaveAttribute(
    "src",
    "https://artwork.example.test/next.svg",
  );
});

test("full screen can keep the time or controls up while idle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await openSettings(page, "Views");
  await page
    .getByLabel("Always show in full screen", { exact: true })
    .selectOption("time");
  await page.getByRole("button", { name: "Close settings" }).click();
  await showLyrics(page);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  const section = page.locator(".lyrics-page");
  await expect(section).toHaveAttribute("data-always-show", "time");
  const seek = section.locator(".lyrics-glass-seek");
  let buttons = section.locator(".lyrics-media .lyrics-fullscreen-buttons");
  // Idle: the time stays, the buttons hide.
  await page.mouse.move(900, 300);
  await page.mouse.move(901, 301);
  await expect(buttons).toHaveCSS("opacity", "1");
  await expect(buttons).toHaveCSS("opacity", "0", { timeout: 5000 });
  await expect(seek).toHaveCSS("opacity", "1");
  // Kept up, the time leaves the cover for the space under it, above the
  // song's title, as the fork's does; it does not swell on hover.
  const cover = (await section
    .locator(".lyrics-media > .cover")
    .boundingBox())!;
  const seekBox = (await seek.boundingBox())!;
  const title = (await section.locator(".lyrics-title").boundingBox())!;
  expect(seekBox.y).toBeGreaterThan(cover.y + cover.height);
  expect(seekBox.y + seekBox.height).toBeLessThan(title.y);
  await seek.hover();
  await page.waitForTimeout(400);
  expect(
    Math.abs((await seek.boundingBox())!.height - seekBox.height),
  ).toBeLessThan(0.5);
  await page.keyboard.press("Escape");
  await openSettings(page, "Views");
  await page
    .getByLabel("Always show in full screen", { exact: true })
    .selectOption("controls");
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("F11");
  await expect(section).toHaveAttribute("data-always-show", "controls");
  // The transport moves under the song details; the heart stays on the
  // cover.
  buttons = section.locator(".outside-transport .lyrics-fullscreen-buttons");
  await expect(seek).toHaveCSS("opacity", "0", { timeout: 5000 });
  await expect(buttons).toHaveCSS("opacity", "1");
  const artists = (await section.locator(".lyrics-artists").boundingBox())!;
  expect((await buttons.boundingBox())!.y).toBeGreaterThan(
    artists.y + artists.height,
  );
  await expect(
    section.locator(".lyrics-media .lyrics-fullscreen-like"),
  ).toHaveCount(1);
  await expect(
    section.locator(".lyrics-media").getByRole("button", { name: "Pause" }),
  ).toHaveCount(0);
});

test("compact full screen centres its controls and drops the time bar when idle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await openSettings(page, "Views");
  await page
    .getByLabel("Always show in full screen", { exact: true })
    .selectOption("time");
  await page
    .getByLabel("Full screen volume slider", { exact: true })
    .selectOption("right");
  await page.keyboard.press("Escape");
  await showLyrics(page);
  await page
    .locator(".lyrics-toolbar")
    .getByTitle("Compact lyrics", { exact: true })
    .click();
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  const section = page.locator(".lyrics-page.narrow");
  const play = section.getByRole("button", { name: "Play", exact: true });
  const seek = section.locator(".lyrics-glass-seek");
  await page.mouse.move(800, 450);
  await page.mouse.move(801, 451);
  const buttons = section.locator(".lyrics-fullscreen-buttons");
  await expect(buttons).toHaveCSS("opacity", "1");
  const box = (await play.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 800)).toBeLessThan(2);
  expect(box.y + box.height).toBeGreaterThan(820);
  const awake = (await seek.boundingBox())!.y;
  await expect(buttons).toHaveCSS("opacity", "0", { timeout: 5000 });
  await expect
    .poll(async () => (await seek.boundingBox())!.y)
    .toBeGreaterThan(awake + 40);
});

test("a song without lyrics fills full screen with its cover and controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "lyric_error",
        uri,
        message: "No lyrics found for this song",
      }),
    track.uri,
  );
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  const section = page.locator(".lyrics-page");
  await expect(section).toHaveClass(/no-lyrics/);
  await expect(section.locator(".lyrics-message")).toBeHidden();
  await page.mouse.move(800, 300);
  await page.mouse.move(801, 301);
  const cover = (await section
    .locator(".lyrics-media > .cover")
    .boundingBox())!;
  // The cover sits in the middle, the seek bar under it, then the title,
  // then the transport.
  expect(Math.abs(cover.x + cover.width / 2 - 800)).toBeLessThan(4);
  const seek = (await section.locator(".lyrics-glass-seek").boundingBox())!;
  const title = (await section.locator(".lyrics-title").boundingBox())!;
  const transport = (await section
    .locator(".outside-transport")
    .boundingBox())!;
  expect(seek.y).toBeGreaterThan(cover.y + cover.height);
  expect(title.y).toBeGreaterThan(seek.y);
  expect(transport.y).toBeGreaterThan(title.y + title.height);
  await page.screenshot({
    path: "target/diagnostics/fullscreen-no-lyrics.png",
  });
});

test("full screen volume slider sets the volume", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await expect(page.getByLabel("Full screen volume")).toHaveCount(0);
  await page.keyboard.press("Escape");
  for (const side of ["left", "below"]) {
    await openSettings(page, "Views");
    await page
      .getByLabel("Full screen volume slider", { exact: true })
      .selectOption(side);
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.keyboard.press("F11");
    await page.mouse.move(900, 300);
    await page.mouse.move(901, 302);
    await page.keyboard.press("Escape");
  }
  await emitCanvas(page);
  await page.keyboard.press("F11");
  await page.mouse.move(900, 300);
  await page.mouse.move(901, 302);
  const slider = page.getByLabel("Full screen volume");
  await expect(slider).toBeVisible();
  await slider.fill("40");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .map((entry: any) => entry.args?.request)
            .filter((request: any) => request?.command === "volume")
            .at(-1)?.volume,
      ),
    )
    .toBe(40);
});

test("full screen volume is a pill beside the cover that widens in use", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await openSettings(page, "Views");
  await page
    .getByLabel("Full screen volume slider", { exact: true })
    .selectOption("right");
  await page.getByRole("button", { name: "Close settings" }).click();
  for (const canvas of [false, true]) {
    if (canvas) await emitCanvas(page);
    await page.keyboard.press("F11");
    await page.mouse.move(900, 300);
    await page.mouse.move(901, 302);
    const pill = page.locator(".lyrics-volume-pill");
    await expect(pill).toBeVisible();
    if (!canvas) {
      // Beside the cover's right edge, about as tall as it.
      const cover = (await page
        .locator(".lyrics-media > .cover")
        .boundingBox())!;
      const box = (await pill.boundingBox())!;
      expect(box.x).toBeGreaterThan(cover.x + cover.width);
      expect(box.height).toBeGreaterThan(cover.height * 0.8);
    } else {
      // Beside a Canvas it lies flat under the seek bar, right of the
      // transport, which starts at the bottom-left.
      const seek = (await page.locator(".lyrics-glass-seek").boundingBox())!;
      const buttons = (await page
        .locator(".lyrics-fullscreen-buttons > button")
        .last()
        .boundingBox())!;
      const like = (await page
        .locator(".lyrics-fullscreen-like")
        .boundingBox())!;
      const box = (await pill.boundingBox())!;
      expect(box.width).toBeGreaterThan(box.height * 3);
      expect(box.y).toBeGreaterThan(seek.y + seek.height);
      expect(box.x).toBeGreaterThan(buttons.x + buttons.width);
      expect(Math.abs(like.x - seek.x)).toBeLessThan(4);
    }
    const axis = canvas ? "height" : "width";
    const before = (await pill.boundingBox())![axis];
    await pill.hover();
    await expect
      .poll(async () => (await pill.boundingBox())![axis])
      .toBeGreaterThan(before + 4);
    await page.screenshot({
      path: `target/diagnostics/fullscreen-volume-${canvas ? "canvas" : "album"}.png`,
    });
    // Its speaker mutes.
    await page.getByRole("button", { name: "Mute" }).click();
    await expect(pill).toHaveAttribute("data-level", "muted");
    await page.getByRole("button", { name: "Unmute" }).click();
    await page.keyboard.press("Escape");
  }
});

test("closing full screen can slide the lyrics away first", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Views");
  await page
    .getByRole("switch", { name: "Animate closing full screen" })
    .click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await showLyrics(page);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await page.keyboard.press("Escape");
  const section = page.locator(".lyrics-page");
  await expect(section).toHaveClass(/fullscreen-exit/);
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await expect(page.locator(".application")).not.toHaveClass(/immersive/);
  await expect(section).not.toHaveClass(/fullscreen-exit/);
});

test("lyrics view controls can sit at the bottom", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await openSettings(page, "Views");
  await page
    .getByLabel("View controls position", { exact: true })
    .selectOption("bottom");
  await page.getByRole("button", { name: "Close settings" }).click();
  await showLyrics(page);
  const section = page.locator(".lyrics-page");
  const toolbar = section.locator("> .lyrics-toolbar");
  await page.mouse.move(900, 400);
  const sectionBox = (await section.boundingBox())!;
  const box = (await toolbar.boundingBox())!;
  expect(sectionBox.y + sectionBox.height - (box.y + box.height)).toBeLessThan(
    30,
  );
  expect(sectionBox.x + sectionBox.width - (box.x + box.width)).toBeLessThan(
    30,
  );
  await emitCanvas(page);
  await page.mouse.move(901, 401);
  const canvasBox = (await toolbar.boundingBox())!;
  expect(
    sectionBox.y + sectionBox.height - (canvasBox.y + canvasBox.height),
  ).toBeLessThan(30);
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await page.mouse.move(900, 400);
  const fullBox = (await section.locator(".lyrics-toolbar").boundingBox())!;
  expect(fullBox.y).toBeLessThan(100);
});

test("the return-to-lyric button can be turned off", async ({ page }) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  const display = page.locator(".lyrics-display");
  const back = display.getByRole("button", { name: "Return to current lyric" });
  await display.locator(".lyric-scroll").hover();
  await page.mouse.wheel(0, 1400);
  await expect(display).toHaveAttribute("data-following", "false");
  await expect(back).toBeVisible();
  await openSettings(page, "Lyrics");
  await page
    .getByRole("switch", { name: "Show scroll to active button" })
    .click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(display).toHaveAttribute("data-following", "false");
  await expect(back).toHaveCount(0);
});

test("Now playing's dynamic background can be turned off", async ({ page }) => {
  await startClient(page);
  const panel = page.locator("aside.now-playing");
  await expect(panel.locator(".ambience")).toHaveCount(1);
  await openSettings(page, "Views");
  await page
    .getByRole("switch", { name: "Dynamic background in Now playing" })
    .click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(panel.locator(".ambience")).toHaveCount(0);
});

test("community profiles open in the browser by default", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "spicy_lyrics",
        synced: true,
        instrumental: false,
        attribution: {
          maker: {
            username: "Maker",
            id: "123456789012345678",
            url: "https://spicylyrics.org/profile/Maker",
          },
        },
        lines: [
          {
            text: "Hello",
            start_ms: 1000,
            end_ms: 2000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [],
          },
        ],
      },
    });
  }, track.uri);
  await page.getByRole("button", { name: "@Maker", exact: true }).click();
  const calls = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((call: any) =>
          ["open_link", "open_creator_profile"].includes(call.command),
        )
        .map((call: any) => [call.command, call.args?.url ?? null]),
    );
  await expect
    .poll(calls)
    .toEqual([["open_link", "https://spicylyrics.org/profile/Maker"]]);
});

test("every community profile links, even without a profile url", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "spicy_lyrics",
        synced: true,
        instrumental: false,
        attribution: {
          maker: {
            username: "Jevk",
            id: "284347537568301056",
          },
          uploader: { username: "Someone", id: "2" },
        },
        lines: [
          {
            text: "Hello",
            start_ms: 1000,
            end_ms: 2000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: [],
          },
        ],
      },
    });
  }, track.uri);
  await expect(
    page.getByRole("button", { name: "@Someone", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "@Jevk", exact: true }).click();
  const calls = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((call: any) =>
          ["open_link", "open_creator_profile"].includes(call.command),
        )
        .map((call: any) => [call.command, call.args?.url ?? null]),
    );
  await expect
    .poll(calls)
    .toEqual([["open_link", "https://spicylyrics.org/Jevk"]]);
});

test("Escape can leave the lyrics page as well as full screen", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.keyboard.press("Escape");
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await openSettings(page, "Views");
  await page
    .getByLabel("Escape key function", { exact: true })
    .selectOption("fully");
  // Escape closes Settings first without leaving the lyrics.
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toHaveCount(0);
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".application")).not.toHaveClass(/immersive/);
  await expect(page.locator(".lyrics-page")).toHaveCount(0);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".lyrics-page")).toHaveCount(0);
});

test("release year can sit after the artists or be left out", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: {
            ...track,
            album: { ...track.album, release_date: "2026-01-01" },
          },
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  await showLyrics(page);
  const artists = page.locator(".lyrics-page .lyrics-artists");
  const year = artists.locator(".lyrics-year");
  await expect(year).toHaveCount(1);
  await expect(artists.locator(":scope > *").first()).toHaveClass(
    /lyrics-year/,
  );
  await openSettings(page, "Views");
  const select = page.getByLabel("Release year position", { exact: true });
  await select.selectOption("right");
  await expect(artists.locator(":scope > *").last()).toHaveClass(
    /lyrics-year right/,
  );
  await select.selectOption("off");
  await expect(year).toHaveCount(0);
});

test("the lyrics cache button follows its chosen action", async ({ page }) => {
  await startClient(page);
  await showLyrics(page);
  const calls = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((call: any) =>
          ["refresh_lyrics", "clear_lyrics_cache"].includes(call.command),
        )
        .map((call: any) => [call.command, call.args?.keepSaved ?? null]),
    );
  const toolbar = page.locator(".lyrics-toolbar");
  await page.mouse.move(700, 400);
  await toolbar.getByTitle(/clears this song's saved copy/).click();
  await openSettings(page, "Sources");
  await page
    .getByLabel("Lyrics cache button action", { exact: true })
    .selectOption("reload");
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.mouse.move(701, 401);
  await toolbar.getByTitle(/keeps saved copies/).click();
  await openSettings(page, "Sources");
  await page
    .getByLabel("Lyrics cache button action", { exact: true })
    .selectOption("all");
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.mouse.move(702, 402);
  await toolbar.getByTitle(/clears every saved copy/).click();
  await expect.poll(calls).toEqual([
    ["refresh_lyrics", false],
    ["refresh_lyrics", true],
    ["clear_lyrics_cache", null],
  ]);
  await openSettings(page, "Sources");
  await page.getByRole("switch", { name: "Lyrics cache button" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(toolbar.locator('[data-icon="retry"]')).toHaveCount(0);
});

test("Settings can forget where it was closed", async ({ page }) => {
  await startClient(page);
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await openSettings(page, "Advanced");
  await page
    .getByRole("switch", { name: "Remember settings location" })
    .click();
  await page.getByRole("tab", { name: "Lyrics", exact: true }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(
    dialog.getByRole("tab", { name: "General", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("developer tools open only in Developer mode", async ({ page }) => {
  await startClient(page);
  const opened = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (call: any) => call.command === "open_devtools",
        ).length,
    );
  await page.keyboard.press("F12");
  expect(await opened()).toBe(0);
  await openSettings(page, "Tools");
  await expect(page.getByText("Developer tools", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("switch", { name: "Developer mode" }).click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect.poll(opened).toBe(1);
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("F12");
  await expect.poll(opened).toBe(2);
});

test("the full screen seek bar can drop its glass styling", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.keyboard.press("F11");
  const seek = page.locator(".lyrics-glass-seek");
  await expect(seek).not.toHaveCSS("backdrop-filter", "none");
  await page.keyboard.press("Escape");
  await openSettings(page, "Views");
  await page.getByRole("switch", { name: "Glass seek bar" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("F11");
  await expect(seek).toHaveCSS("backdrop-filter", "none");
});

test("unique word filters change the case of every lyric", async ({ page }) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  const line = page.locator(".lyrics-display .lyric-line").first();
  await expect(line).toContainText("Test lyric line 1");
  await openSettings(page, "Effects");
  await page
    .getByLabel("Unique word filters", { exact: true })
    .selectOption("upper");
  await expect(line).toContainText("TEST LYRIC LINE 1");
  await page
    .getByLabel("Unique word filters", { exact: true })
    .selectOption("lower");
  await expect(line).toContainText("test lyric line 1");
});

test("minimal mode keeps overlapping lines dimmed unless told not to", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Minimal lyrics mode" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await showLyrics(page);
  await page.evaluate((uri) => {
    const line = (text: string, start: number, end: number) => ({
      text,
      start_ms: start,
      end_ms: end,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: [],
    });
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          line("Long lead", 1000, 20000),
          line("Short overlap", 2000, 3000),
          line("Later", 30000, 31000),
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 5000,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  await page.keyboard.press("F11");
  const overlap = page.locator(".lyric-line", { hasText: "Short overlap" });
  await expect(overlap).toHaveClass(/past/);
  await expect(overlap).toHaveCSS("opacity", "0.45");
  await page.keyboard.press("Escape");
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Keep overlapping lines" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("F11");
  await expect(overlap).toHaveCSS("opacity", "0");
});

test("lyrics still follow the song with smooth scrolling off", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Lyrics");
  await page.getByRole("switch", { name: "Smooth scrolling" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 120_500,
        playing: false,
        observed_at: Date.now(),
      }),
    track.uri,
  );
  const flow = page.locator(".lyrics-display .lyric-scroll");
  await expect
    .poll(() =>
      flow.evaluate((node) => {
        const box = node.getBoundingClientRect(),
          line = node
            .querySelector(".lyric-line.active")!
            .getBoundingClientRect();
        return Math.abs(
          line.top + line.height / 2 - (box.top + box.height / 2),
        );
      }),
    )
    .toBeLessThan(40);
});

test("songs without lyrics can show only the song", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const fail = (message: string) =>
    page.evaluate(
      ({ uri, message }) =>
        (window as any).__clientTest.emit({
          type: "lyric_error",
          uri,
          message,
        }),
      { uri: track.uri, message },
    );
  await fail("No lyrics found for this song");
  const heading = page.getByRole("heading", { name: "No lyrics yet" });
  await expect(heading).toBeVisible();
  await page
    .locator(".lyrics-page")
    .screenshot({ path: "target/diagnostics/no-lyrics.png" });
  await page.getByRole("button", { name: "Join our Discord" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "open_link")
            .at(-1)?.args.url,
      ),
    )
    .toBe("https://discord.gg/qfYAsFQawp");
  await page.getByRole("button", { name: "Open TTML Creator" }).click();
  await expect(
    page.getByRole("region", { name: "TTML Creator" }),
  ).toBeVisible();
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect(heading).toBeVisible();
  await openSettings(page, "Lyrics");
  await page.getByRole("switch", { name: "No lyrics notice" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(heading).toHaveCount(0);
  await expect(page.locator(".lyrics-page .lyrics-title")).toContainText(
    "Timing test",
  );
  // A source that cannot be reached still says so.
  await fail("Spicy Lyrics is unreachable");
  await expect(
    page.getByRole("heading", { name: "Lyrics unavailable" }),
  ).toBeVisible();
});

test("a library pin stays in place while pressed and plays its pin animation", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "library",
      playlists: [
        {
          id: "4123456789abcdefghijkl",
          name: "Road trip",
          images: [],
          owner: { id: "test-user" },
          collaborative: false,
        },
      ],
    }),
  );
  const row = page.locator(".library-row", { hasText: "Road trip" }).first();
  await row.hover();
  const pin = row.getByRole("button", { name: "Pin Road trip" });
  const before = (await pin.boundingBox())!;
  await page.mouse.move(
    before.x + before.width / 2,
    before.y + before.height / 2,
  );
  await page.mouse.down();
  const pressed = (await pin.boundingBox())!;
  expect(
    Math.abs(pressed.y + pressed.height / 2 - (before.y + before.height / 2)),
  ).toBeLessThan(1);
  await page.mouse.up();
  expect(
    await row
      .locator(".library-pin svg")
      .evaluate((icon) => icon.getAnimations().length),
  ).toBe(1);
});

test("pinned lyric effects get a toggle on the lyrics toolbar", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  const toolbar = page.locator(".lyrics-toolbar");
  await expect(toolbar.locator('[data-icon="space_gravity"]')).toHaveCount(0);
  await openSettings(page, "Effects");
  const pin = page.getByRole("button", {
    name: "Pin Space Gravity to the lyrics toolbar",
  });
  const middle = async (box: Promise<{ y: number; height: number } | null>) => {
    const { y, height } = (await box)!;
    return y + height / 2;
  };
  expect(
    Math.abs(
      (await middle(pin.boundingBox())) -
        (await middle(
          page
            .getByRole("switch", { name: "Space Gravity", exact: true })
            .boundingBox(),
        )),
    ),
  ).toBeLessThan(1);
  await pin.click();
  await page
    .getByRole("button", { name: "Pin Highlighter to the lyrics toolbar" })
    .click();
  await page
    .getByRole("button", { name: "Pin Visualiser to the lyrics toolbar" })
    .click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(
    toolbar.locator('[data-icon="lyrics_visualiser"] .part-level'),
  ).toHaveCount(3);
  const gravity = toolbar.locator('[data-icon="space_gravity"]');
  await expect(gravity).toHaveAttribute("aria-pressed", "false");
  // The orbit turns about the planet in the middle, not its own corner.
  await expect(gravity.locator(".part-orbit")).toHaveCSS(
    "transform-box",
    "view-box",
  );
  await expect(toolbar.locator('[data-icon="lyrics_highlighter"]')).toHaveCount(
    1,
  );
  await gravity.click();
  await expect(gravity).toHaveAttribute("aria-pressed", "true");
  await openSettings(page, "Effects");
  await expect(
    page.getByRole("switch", { name: "Space Gravity", exact: true }),
  ).toBeChecked();
  await page
    .getByRole("button", { name: "Pin Space Gravity to the lyrics toolbar" })
    .click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(gravity).toHaveCount(0);
});
test("background brightness lightens or darkens the artwork shade", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  const shade = page.locator(".lyrics-page .ambient-shade");
  const alpha = () =>
    shade.evaluate((element) =>
      Number(
        getComputedStyle(element).backgroundColor.match(/[\d.]+(?=\))/)?.[0],
      ),
    );
  const normal = await alpha();
  expect(normal).toBeCloseTo(89 / 255, 2);
  await openSettings(page, "Appearance");
  const brightness = page.getByLabel("Dynamic background brightness", {
    exact: true,
  });
  await brightness.fill("50");
  await page.getByRole("button", { name: "Close settings" }).click();
  expect(await alpha()).toBeGreaterThan(normal);
  await openSettings(page, "Appearance");
  await brightness.fill("150");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect.poll(alpha).toBeLessThan(0.05);
});
test("lyrics can sit over the cover, the artist's header or nothing", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  const section = page.locator(".lyrics-page");
  const image = section.locator(".lyrics-image-background");
  await expect(section.locator(".ambience")).toHaveCount(1);
  await openSettings(page, "Appearance");
  const select = page.getByLabel("Lyrics background", { exact: true });
  const blur = page.getByLabel("Background blur", { exact: true });
  await expect(blur).toHaveCount(0);
  await select.selectOption("cover");
  await blur.fill("20");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(section.locator(".ambience")).toHaveCount(0);
  await expect(image).toHaveCSS("background-image", /cover\.svg/);
  await expect(image).toHaveCSS("filter", /blur\(20px\)/);
  await page.evaluate(
    ({ uri, artist }) =>
      (window as any).__clientTest.emit({
        type: "playing_details",
        uri,
        details: {
          artists: [
            {
              ...artist,
              header_image: "https://artwork.example.test/artist/banner.svg",
            },
          ],
          queue: [],
        },
      }),
    { uri: track.uri, artist: track.artists[0] },
  );
  await openSettings(page, "Appearance");
  await select.selectOption("artist");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(image).toHaveCSS("background-image", /banner\.svg/);
  await openSettings(page, "Appearance");
  await select.selectOption("none");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(image).toHaveCount(0);
  await expect(section.locator(".ambience")).toHaveCount(0);
});

test("fullscreen lyrics keep an embedded video beside them unless it's the background", async ({
  page,
}) => {
  const url = "https://www.youtube-nocookie.com/embed/lyssna-test";
  await page.route(`${url}**`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<script>parent.postMessage(JSON.stringify({
        event: "infoDelivery", info: { playerState: 1 }
      }), "*");</script>`,
    }),
  );
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(
    ({ uri, url }) => {
      const host = window as any;
      void host.__TAURI_INTERNALS__.invoke("import_lyrics");
      host.__clientTest.emit({ type: "canvas", uri, url });
    },
    { uri: track.uri, url },
  );
  await page.keyboard.press("F11");
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  const section = page.locator(".lyrics-page");
  const cover = section.locator(".lyrics-canvas-cover");
  const frame = cover.locator("iframe");
  const ambience = section.locator(".ambience");
  await expect(frame).toHaveCSS("opacity", "1");
  await expect(ambience).toBeVisible();
  await expect(section.locator(".lyrics-canvas-backdrop")).toBeHidden();
  await expect
    .poll(() =>
      cover.evaluate((element) => element.getBoundingClientRect().width),
    )
    .toBeLessThan((await section.boundingBox())!.width * 0.6);

  await page.keyboard.press("ControlOrMeta+,");
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toBeVisible();
  await openSettings(page, "Appearance");
  const background = page.getByLabel("Lyrics background", { exact: true });
  await background.selectOption("cover");
  await expect(section.locator(".lyrics-image-background")).toHaveCSS(
    "background-image",
    /cover\.svg/,
  );
  await expect(ambience).toHaveCount(0);
  await background.selectOption("color");
  await expect(section).toHaveCSS("background-image", /linear-gradient/);
  await background.selectOption("none");
  await expect(section).toHaveCSS("background-image", "none");
  await expect(ambience).toHaveCount(0);
  await expect(section.locator(".lyrics-canvas-backdrop")).toHaveCount(0);
  await expect(frame).toHaveCSS("opacity", "1");

  await openSettings(page, "Views");
  const videoBackground = page.getByRole("switch", {
    name: "Music video as background",
  });
  await expect(videoBackground).not.toBeChecked();
  await videoBackground.check();
  await expect
    .poll(() =>
      cover.evaluate((element) => element.getBoundingClientRect().width),
    )
    .toBeGreaterThan((await section.boundingBox())!.width * 0.95);
  // The video is darkened behind the lyrics but never blurred.
  const shade = await cover.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    return { blur: style.backdropFilter, background: style.backgroundImage };
  });
  expect(shade.blur).toBe("none");
  expect(shade.background).toContain("rgba(0, 0, 0, 0.72)");
});

test("animation frame rate can be capped", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  const rate = page.getByLabel("Animation frame rate", { exact: true });
  await expect(rate).toHaveCount(0);
  await page
    .getByRole("switch", { name: "Limit animation frame rate" })
    .click();
  await rate.fill("30");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const settings = (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "save_settings")
          .at(-1)?.args.settings;
        return [
          settings?.animation_fps_cap_enabled,
          settings?.animation_fps_cap,
        ];
      }),
    )
    .toEqual([true, 30]);
  const background = page.getByRole("switch", {
    name: "Slower animations in the background",
  });
  await expect(background).not.toBeChecked();
  await background.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings?.background_fps_cap,
      ),
    )
    .toBe(true);
});

test("settings can be hidden and shown again", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Lyrics");
  const row = page.getByRole("switch", { name: "Show romanized lyrics" });
  await expect(row).toBeVisible();
  await expect(page.getByTitle("Hide Show romanized lyrics")).toHaveCount(0);
  await openSettings(page, "Advanced");
  await page.getByRole("switch", { name: "Allow hiding settings" }).click();
  await expect(page.getByText("No hidden settings")).toBeVisible();
  await openSettings(page, "Lyrics");
  await page.getByTitle("Hide Show romanized lyrics").click();
  await expect(row).toHaveCount(0);
  await openSettings(page, "Advanced");
  const hidden = page
    .locator(".setting-row")
    .filter({ hasText: "Show romanized lyrics" });
  await expect(hidden).toBeVisible();
  // Hide buttons can go while hidden settings stay hidden.
  await page.getByRole("switch", { name: "Show hide buttons" }).click();
  await openSettings(page, "Lyrics");
  await expect(row).toHaveCount(0);
  await expect(page.locator(".setting-hide")).toHaveCount(0);
  await openSettings(page, "Advanced");
  await hidden.getByRole("button", { name: "Show" }).click();
  await openSettings(page, "Lyrics");
  await expect(row).toBeVisible();
});

test("every settings tab keeps its icon and label", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  await expect(page.locator(".lyrics-settings-tabs button")).toHaveText([
    "General",
    "Playback",
    "Appearance",
    "Lyrics",
    "Effects",
    "Views",
    "Library",
    "Sources",
    "Tools",
    "Advanced",
  ]);
  // Narrow windows drop the icons so all ten labels still fit at once.
  for (const [width, icons] of [
    [700, false],
    [900, false],
    [1024, true],
    [1920, true],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page
      .locator(".lyrics-settings-tabs")
      .evaluate((list) => list.scrollWidth - list.clientWidth);
    expect(overflow, `tab bar overflow at ${width}px`).toBeLessThan(1);
    const tabs = await page
      .locator(".lyrics-settings-tabs button")
      .evaluateAll((buttons) =>
        buttons.map((button) => ({
          label: button.textContent,
          icon: button.querySelector("svg")?.getBoundingClientRect().width,
          clipped: button.scrollWidth - button.clientWidth,
        })),
      );
    for (const tab of tabs) {
      if (icons)
        expect(tab.icon, `${tab.label} icon at ${width}px`).toBeGreaterThan(12);
      else expect(tab.icon ?? 0, `${tab.label} icon at ${width}px`).toBe(0);
      expect(tab.clipped, `${tab.label} label at ${width}px`).toBeLessThan(1);
    }
  }
  // The footer rule spans exactly the width of the setting cards, even
  // while the list scrolls.
  await page.setViewportSize({ width: 1024, height: 600 });
  await openSettings(page, "Lyrics");
  const edges = await page.evaluate(() => {
    const card = document
      .querySelector(".lyrics-settings-group")!
      .getBoundingClientRect();
    const footer = document
      .querySelector(".lyrics-settings-footer")!
      .getBoundingClientRect();
    return [card.left - footer.left, card.right - footer.right];
  });
  expect(Math.abs(edges[0])).toBeLessThan(1);
  expect(Math.abs(edges[1])).toBeLessThan(1);
  // A native scrollbar would narrow the cards in WebView2.
  await expect(page.locator(".lyrics-settings-scroll")).toHaveCSS(
    "scrollbar-width",
    "none",
  );
});

test("the Settings footer links to Discord, Ko-fi and GitHub and shows the build", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "General");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  const footer = dialog.locator(".lyrics-settings-footer");
  const opened = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "open_link")
          .at(-1)?.args.url,
    );
  await footer.getByRole("link", { name: "Discord" }).click();
  await expect.poll(opened).toBe("https://discord.gg/qfYAsFQawp");
  await footer.getByRole("link", { name: "Support us on Ko-fi" }).click();
  await expect.poll(opened).toBe("https://ko-fi.com/lyssna");
  await footer.getByRole("link", { name: "Star us on GitHub" }).click();
  await expect.poll(opened).toBe("https://github.com/LyssnaHQ/lyssna-app");
  // Each link's icon and label sit on the button's middle line.
  for (const link of await footer.locator(".settings-footer-links a").all()) {
    const offsets = await link.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      const icon = node.querySelector(".settings-footer-logo, svg")!;
      const iconBox = icon.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(node.lastChild!);
      const textBox = text.getBoundingClientRect();
      return [
        iconBox.top + iconBox.height / 2 - middle,
        textBox.top + textBox.height / 2 - middle,
      ];
    });
    for (const offset of offsets) expect(Math.abs(offset)).toBeLessThan(1.5);
    // The drawn icon, not its box, starts where the label ends.
    const gaps = await link.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const star = node.querySelector("svg path");
      let left = star?.getBoundingClientRect().left ?? 0;
      const logo = node.querySelector<HTMLImageElement>(
        ".settings-footer-logo img",
      );
      if (logo) {
        // The logo is drawn contained in its box.
        const frame = logo.getBoundingClientRect();
        const drawn = Math.min(
          frame.width,
          (frame.height * logo.naturalWidth) / logo.naturalHeight,
        );
        left = frame.left + (frame.width - drawn) / 2;
      }
      const text = document.createRange();
      text.selectNodeContents(node.lastChild!);
      return [left - box.left, box.right - text.getBoundingClientRect().right];
    });
    expect(Math.abs(gaps[0] - gaps[1])).toBeLessThan(0.75);
  }
  await footer.screenshot({ path: "target/diagnostics/settings-footer.png" });
  // The footer stays put while the rows scroll under it.
  const top = await footer.boundingBox();
  await dialog.locator(".lyrics-settings-scroll").evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  expect((await footer.boundingBox())?.y).toBe(top?.y);
  const trigger = footer.locator(".settings-build-trigger");
  await expect(trigger).toContainText(
    /(Stable|Nightly|Development) · v\d+\.\d+/,
  );
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "Builds" });
  await expect(menu).toBeVisible();
  await expect(menu.getByText("Stable", { exact: true })).toBeVisible();
  await expect(menu.getByText("Nightly", { exact: true })).toBeVisible();
  // Channel buttons match the Settings controls and hold their label.
  for (const button of await menu.locator(".setting-row button").all()) {
    const size = await button.evaluate((node) => {
      const text = document.createRange();
      text.selectNodeContents(node);
      return {
        height: node.getBoundingClientRect().height,
        text: text.getBoundingClientRect().height,
        font: getComputedStyle(node).fontSize,
      };
    });
    expect(size.height).toBe(32);
    expect(size.font).toBe("13px");
    expect(size.text).toBeLessThan(size.height - 8);
  }
  // Escape closes the menu before Settings.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test("settings slider values stay inside their rows", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Lyrics");
  const offset = page.getByRole("slider", { name: "Timing offset" });
  await offset.fill("-2000");
  await expect(page.getByLabel("Offset in milliseconds")).toHaveValue("-2000");
  await openSettings(page, "Appearance");
  await page
    .getByRole("switch", { name: "Limit animation frame rate" })
    .click();
  await page.getByRole("slider", { name: "Animation frame rate" }).fill("240");
  for (const tab of ["Appearance", "Lyrics", "Effects"]) {
    await openSettings(page, tab);
    const overflow = await page
      .locator(".lyrics-settings .settings-range:has(output)")
      .evaluateAll((ranges) =>
        ranges.map((range) => {
          const row = range.closest(".setting-row")!.getBoundingClientRect();
          const output = range.querySelector("output")!;
          // The text itself, which can spill past a too-narrow output box.
          const text = document.createRange();
          text.selectNodeContents(output);
          return {
            text: output.textContent,
            past: text.getBoundingClientRect().right - (row.right - 16),
          };
        }),
      );
    for (const { text, past } of overflow)
      expect(past, `${text} on ${tab}`).toBeLessThanOrEqual(0.5);
  }
});

test("gibberish respells lyrics and long phrases still wrap", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page
    .getByLabel("Unique word filters", { exact: true })
    .selectOption("gibberish");
  await showLyrics(page);
  const sentence =
    "We know me chain so much you are beautiful and I will be there forever and always";
  await page.evaluate(
    ({ track, playback, sentence }) => {
      const { emit } = (window as any).__clientTest;
      emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          progress_ms: 0,
        },
        observed_at: Date.now(),
        changed: false,
      });
      const words = sentence.split(" ");
      emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [0, 1].map((line) => ({
            start_ms: line * 20_000,
            end_ms: (line + 1) * 20_000,
            text: sentence,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: words.map((word, index) => ({
              start_ms: line * 20_000 + index * 500,
              end_ms: line * 20_000 + (index + 1) * 500,
              text: index < words.length - 1 ? `${word} ` : word,
            })),
          })),
        },
      });
    },
    { track, playback: emptyState.playback, sentence },
  );
  const line = page.locator(".lyrics-page .lyric-line").first();
  await expect(line).toContainText("winumichen");
  await expect(line).not.toContainText("beautiful");
  for (const width of [1000, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        line.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(2);
  }
});

test("highlighter inks sung words behind the text and keeps them", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await expect(page.getByLabel("Marker colour", { exact: true })).toHaveValue(
    "#d4b80f",
  );
  await showLyrics(page);
  await page.evaluate(
    ({ track, playback }) => {
      const { emit } = (window as any).__clientTest;
      emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: false,
          progress_ms: 1500,
        },
        observed_at: Date.now(),
        changed: false,
      });
      const words =
        "As he came into the window was a sound of a crescendo".split(" ");
      emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [0, 1].map((line) => ({
            start_ms: line * 6000,
            end_ms: (line + 1) * 6000,
            text: words.join(" "),
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: words.map((word, index) => ({
              start_ms: line * 6000 + index * 500,
              end_ms: line * 6000 + (index + 1) * 500,
              text: index < words.length - 1 ? `${word} ` : word,
            })),
          })),
        },
      });
    },
    { track, playback: emptyState.playback },
  );
  const active = page.locator(".lyrics-page .lyric-line.active");
  await expect(active.locator(".highlighter-piece")).toHaveCount(12);
  const inks = () =>
    active
      .locator(".highlighter-piece")
      .evaluateAll((pieces) =>
        pieces.map((piece) =>
          Number((piece as HTMLElement).style.getPropertyValue("--ink")),
        ),
      );
  // At 1.5 s the first three words are sung and the rest are not.
  await expect.poll(async () => (await inks()).slice(0, 3)).toEqual([1, 1, 1]);
  expect((await inks()).slice(4)).toEqual(Array(8).fill(0));
  // One stroke on the first row, its pen tip where "came " ends, behind
  // the text.
  const strokes = active.locator(".highlighter-stroke");
  await expect(strokes).toHaveCount(1);
  const reach = () =>
    active.evaluate((line) => {
      const stroke = line.querySelector(".highlighter-stroke")!;
      const tip = line.querySelector(".highlighter-tip")!;
      const came = line.querySelectorAll(".highlighter-piece")[2];
      // The pen leaves a word just before it ends to glide on, so the tip
      // may sit a little past it.
      return {
        gap: Math.abs(
          tip.getBoundingClientRect().right -
            came.getBoundingClientRect().right,
        ),
        behind:
          Number(getComputedStyle(stroke.closest(".highlighter-ink")!).zIndex) <
          Number(getComputedStyle(came).zIndex),
        mask: (stroke as HTMLElement).style.maskImage,
      };
    });
  await expect.poll(async () => (await reach()).gap).toBeLessThan(30);
  expect((await reach()).behind).toBe(true);
  expect((await reach()).mask).toContain("linear-gradient");
  // Lines yet to be sung carry no strokes.
  await expect(
    page.locator(".lyrics-page .lyric-line:not(.active) .highlighter-stroke"),
  ).toHaveCount(0);
  // Once sung, a line keeps its strokes over every row.
  await page.evaluate(
    ({ track, playback }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: false,
          progress_ms: 7000,
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { track, playback: emptyState.playback },
  );
  const sung = page.locator(".lyrics-page .lyric-line").first();
  await expect(sung).not.toHaveClass(/active/);
  const rows = await sung.evaluate(
    (line) =>
      new Set(
        [...line.querySelectorAll(".highlighter-piece")].map(
          (piece) => (piece as HTMLElement).offsetTop,
        ),
      ).size,
  );
  await expect(sung.locator(".highlighter-stroke")).toHaveCount(rows);
  // One pen tip per line, where the pen finished, not one per row.
  await expect(sung.locator(".highlighter-tip:not(.lifted)")).toHaveCount(1);
  // That tip sits after the last word: its middle is past the last letter.
  await expect
    .poll(() =>
      sung.evaluate((line) => {
        const tip = line.querySelector(".highlighter-tip:not(.lifted)")!;
        const pieces = line.querySelectorAll(".highlighter-piece");
        const last = pieces[pieces.length - 1];
        const range = document.createRange();
        range.selectNodeContents(last);
        return (
          (tip.getBoundingClientRect().left +
            tip.getBoundingClientRect().right) /
            2 -
          range.getBoundingClientRect().right
        );
      }),
    )
    .toBeGreaterThan(0);
  await openSettings(page, "Effects");
  await page
    .getByLabel("Marker colour", { exact: true })
    .selectOption("#3f8ee8");
  await showLyrics(page);
  expect(
    await sung
      .locator(".highlighter-stroke")
      .first()
      .evaluate((stroke) => getComputedStyle(stroke).backgroundColor),
  ).toBe("rgb(63, 142, 232)");
});

test("highlighter ink darkens when slow and marks a pause", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await showLyrics(page);
  await page.evaluate(
    ({ track, playback }) => {
      const { emit } = (window as any).__clientTest;
      emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: false,
          progress_ms: 4200,
        },
        observed_at: Date.now(),
        changed: false,
      });
      // Quick words, a pause after "was", then one long held word.
      const timing: [string, number, number][] = [
        ["Quick ", 0, 150],
        ["words ", 150, 300],
        ["was ", 300, 450],
        ["looong", 1650, 4000],
      ];
      emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [
            {
              start_ms: 0,
              end_ms: 4000,
              text: "Quick words was looong",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: timing.map(([text, start_ms, end_ms]) => ({
                text,
                start_ms,
                end_ms,
              })),
            },
            {
              start_ms: 5000,
              end_ms: 9000,
              text: "Next line",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [],
            },
          ],
        },
      });
    },
    { track, playback: emptyState.playback },
  );
  const strokes = page.locator(".lyrics-page .highlighter-stroke");
  await expect(strokes.first()).toBeVisible();
  const alphas = (
    await strokes.evaluateAll((elements) =>
      elements.map((element) => (element as HTMLElement).style.maskImage),
    )
  ).map((mask) =>
    mask
      .match(/rgba\(0, 0, 0, [\d.]+\)/g)!
      .map((stop) => Number(stop.slice(14, -1))),
  );
  const quick = alphas[0][0],
    held = alphas.at(-1)!.at(-1)!,
    mark = Math.max(...alphas.flat());
  // The quick words are lighter than the held word, and the pause left a
  // darker mark than either.
  expect(quick).toBeLessThan(held);
  expect(mark).toBeGreaterThan(held);
  // The ink itself turns darker over the held word than the quick ones.
  const shades = async () =>
    (
      await strokes.evaluateAll((elements) =>
        elements.map((element) =>
          (element as HTMLElement).style.getPropertyValue("--shade"),
        ),
      )
    ).map((shade) =>
      (
        shade.match(/rgba?\(0, 0, 0, [\d.]+\)|rgb\(0 0 0 \/ [\d.]+\)/g) ?? []
      ).map((stop) => Number(stop.match(/[\d.]+(?=\)$)/)![0])),
    );
  const finished = await shades();
  expect(finished[0][0]).toBeLessThan(finished.at(-1)!.at(-1)!);
  // While a slow word is being drawn, it darkens the longer it is held.
  const holdAt = (progress_ms: number) =>
    page.evaluate(
      ({ track, playback, progress_ms }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: track,
            is_playing: false,
            progress_ms,
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { track, playback: emptyState.playback, progress_ms },
    );
  await holdAt(1800);
  await page.waitForTimeout(300);
  const early = (await shades()).at(-1)!.at(-1)!;
  await holdAt(3000);
  await expect
    .poll(async () => (await shades()).at(-1)!.at(-1)!)
    .toBeGreaterThan(early);
});

test("highlighter tip glides and ink stays through the next line", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await showLyrics(page);
  const at = (progress_ms: number) =>
    page.evaluate(
      ({ track, playback, progress_ms }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: track,
            is_playing: false,
            progress_ms,
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { track, playback: emptyState.playback, progress_ms },
    );
  await at(1100);
  await page.evaluate(
    ({ track }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [
            {
              // The last word runs on after the next line begins.
              start_ms: 0,
              end_ms: 8000,
              text: "Mmmmmmmm",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [{ text: "Mmmmmmmm", start_ms: 0, end_ms: 9000 }],
            },
            {
              start_ms: 8000,
              end_ms: 12000,
              text: "Next line",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [],
            },
          ],
        },
      }),
    { track },
  );
  const first = page.locator(".lyrics-page .lyric-line").first();
  const width = () =>
    first
      .locator(".highlighter-tip")
      .evaluate((tip) => tip.getBoundingClientRect().right);
  await expect(first.locator(".highlighter-stroke")).toHaveCount(1);
  const early = await width();
  // Still inside the second letter: the tip has moved on regardless.
  await at(1250);
  await expect.poll(width).toBeGreaterThan(early + 2);
  // The next line has begun while this one's last word is still running:
  // this line keeps all its ink.
  // Near the end of the word, then the line ends: the tip glides to the
  // end of the line rather than jumping there.
  await at(7000);
  await expect.poll(width).toBeGreaterThan(early + 20);
  const before = await width();
  const end = await first
    .locator(".highlighter-piece")
    .last()
    .evaluate((piece) => piece.getBoundingClientRect().right);
  await at(9500);
  const next = await page.evaluate(
    () =>
      new Promise<number>((resolve) =>
        requestAnimationFrame(() =>
          resolve(
            document
              .querySelector(".lyrics-page .lyric-line .highlighter-tip")!
              .getBoundingClientRect().right,
          ),
        ),
      ),
  );
  expect(next).toBeLessThan(end - 4);
  expect(next).toBeGreaterThanOrEqual(before - 1);
  await expect.poll(width).toBeGreaterThan(end - 14);

  await expect(page.locator(".lyrics-page .lyric-line").nth(1)).toHaveClass(
    /active/,
  );
  await expect(first.locator(".highlighter-stroke")).toHaveCount(1);
});

test("highlighter keeps a word's syllables on one row", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await showLyrics(page);
  const syllables = [
    "Elo",
    "quence ",
    "be",
    "longs ",
    "to ",
    "the ",
    "con",
    "quer",
    "or ",
    "of ",
    "ev",
    "ery ",
    "na",
    "tion",
  ];
  await page.evaluate(
    ({ track, playback, syllables }) => {
      const { emit } = (window as any).__clientTest;
      emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: false,
          progress_ms: 500,
        },
        observed_at: Date.now(),
        changed: false,
      });
      emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [
            {
              start_ms: 0,
              end_ms: 7000,
              text: syllables.join(""),
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: syllables.map((text, index) => ({
                text,
                start_ms: index * 500,
                end_ms: (index + 1) * 500,
              })),
            },
          ],
        },
      });
    },
    { track, playback: emptyState.playback, syllables },
  );
  const line = page.locator(".lyrics-page .lyric-line").first();
  await expect(line.locator(".highlighter-piece")).toHaveCount(14);
  for (const width of [900, 1000, 1100, 1300, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    const tops = await line
      .locator(".highlighter-piece")
      .evaluateAll((pieces) =>
        pieces.map((piece) => piece.getBoundingClientRect().top),
      );
    // "con", "quer", "or" and "na", "tion" each share a row.
    expect(new Set(tops.slice(6, 9)).size, `conqueror at ${width}px`).toBe(1);
    expect(new Set(tops.slice(12)).size, `nation at ${width}px`).toBe(1);
  }
});

test("highlighter finishes a line at the singing's pace", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  // Early scroll, on by default, ends a line 200 ms before its last word.
  await openSettings(page, "Lyrics");
  await page.getByRole("switch", { name: "Early scroll", exact: true }).check();
  await showLyrics(page);
  const at = (progress_ms: number) =>
    page.evaluate(
      ({ track, playback, progress_ms }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: track,
            is_playing: false,
            progress_ms,
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { track, playback: emptyState.playback, progress_ms },
    );
  await at(3500);
  await page.evaluate(
    ({ track }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [
            {
              start_ms: 0,
              end_ms: 6000,
              text: "Slap box?",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [
                { text: "Slap ", start_ms: 0, end_ms: 2000 },
                { text: "box?", start_ms: 3000, end_ms: 6000 },
              ],
            },
            {
              start_ms: 6000,
              end_ms: 9000,
              text: "They said",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [],
            },
          ],
        },
      }),
    { track },
  );
  const first = page.locator(".lyrics-page .lyric-line").first();
  // 5.8 s: early scroll has moved on, but "box?" is still being sung.
  await at(5800);
  await expect(first).not.toHaveClass(/active/);
  // So the tip is still in "box?", not at its end.
  const spread = () =>
    first.evaluate((line) => {
      const tip = line.querySelector(".highlighter-tip:not(.lifted)")!;
      const box = line
        .querySelectorAll(".highlighter-piece")[1]
        .getBoundingClientRect();
      const middle =
        (tip.getBoundingClientRect().left + tip.getBoundingClientRect().right) /
        2;
      return (middle - box.left) / box.width;
    });
  await page.waitForTimeout(400);
  const halfway = await spread();
  expect(halfway).toBeGreaterThan(0.5);
  expect(halfway).toBeLessThan(1.02);
  // Once the word is sung the tip reaches the end.
  await at(6500);
  await expect.poll(spread).toBeGreaterThan(0.95);
});

test("highlighter ink edge sits on the letter being sung", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await showLyrics(page);
  const at = (progress_ms: number) =>
    page.evaluate(
      ({ track, playback, progress_ms }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: track,
            is_playing: false,
            progress_ms,
          },
          observed_at: Date.now(),
          changed: false,
        }),
      { track, playback: emptyState.playback, progress_ms },
    );
  await at(500);
  await page.evaluate(
    ({ track }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [
            {
              start_ms: 0,
              end_ms: 4000,
              text: "Mmmmmmmmmm",
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: [{ text: "Mmmmmmmmmm", start_ms: 0, end_ms: 4000 }],
            },
          ],
        },
      }),
    { track },
  );
  const first = page.locator(".lyrics-page .lyric-line").first();
  // Where the ink's edge sits, as a share of the word.
  const edge = () =>
    first.evaluate((line) => {
      const tip = line.querySelector(".highlighter-tip:not(.lifted)")!;
      const piece = line
        .querySelector(".highlighter-piece")!
        .getBoundingClientRect();
      const em = parseFloat(getComputedStyle(line).fontSize);
      const box = tip.getBoundingClientRect();
      return (
        ((box.left + box.right) / 2 - 0.09 * em - piece.left) / piece.width
      );
    });
  for (const [time, share] of [
    [1000, 0.25],
    [2000, 0.5],
    [3000, 0.75],
  ]) {
    await at(time);
    await expect.poll(edge).toBeGreaterThan(share - 0.04);
    expect(await edge()).toBeLessThan(share + 0.04);
  }
});

test("highlighter toggles mid-song without per-line layouts", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await page.evaluate(
    ({ track, playback }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: false,
          progress_ms: 120000,
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { track, playback: emptyState.playback },
  );
  await page.waitForTimeout(1000);
  await openSettings(page, "Effects");
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  const layouts = async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    return metrics.find((metric) => metric.name === "LayoutCount")!.value;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await layouts();
    await page.getByRole("switch", { name: "Highlighter" }).click();
    await expect(page.locator(".highlighter-stroke")).toHaveCount(60);
    // A constant number of layouts, rather than one for each sung line.
    expect((await layouts()) - before).toBeLessThan(15);
    await page.getByRole("switch", { name: "Highlighter" }).click();
    await expect(page.locator(".highlighter-stroke")).toHaveCount(0);
  }
  await session.detach();
});

async function highlighterAt(page: Page, progress_ms: number) {
  await page.evaluate(
    ({ track, playback, progress_ms }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: false, progress_ms },
        observed_at: Date.now(),
        changed: false,
      }),
    { track, playback: emptyState.playback, progress_ms },
  );
}

async function highlighterFixture(page: Page, words: string[]) {
  await startClient(page);
  await openSettings(page, "Effects");
  await page.getByRole("switch", { name: "Highlighter" }).click();
  await showLyrics(page);
  await highlighterAt(page, 500);
  await page.evaluate(
    ({ track, words }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          synced: true,
          instrumental: false,
          source: "spicy_lyrics",
          lines: [
            {
              start_ms: 0,
              end_ms: words.length * 1000,
              text: words.join(""),
              translation: "",
              romanization: "",
              background: false,
              opposite: false,
              words: words.map((text, index) => ({
                text,
                start_ms: index * 1000,
                end_ms: (index + 1) * 1000,
              })),
            },
          ],
        },
      }),
    { track, words },
  );
  return page.locator(".lyrics-page .lyric-line").first();
}

test("highlighter grows a wrapped row's tip from zero", async ({ page }) => {
  const line = await highlighterFixture(page, [
    "First ",
    "second ",
    "third ",
    "fourth",
  ]);
  await line.locator(".highlighter-words").evaluate((root) => {
    root.style.width = "350px";
  });
  const next = await line
    .locator(".highlighter-piece")
    .evaluateAll((pieces) => {
      const firstTop = (pieces[0] as HTMLElement).offsetTop;
      const index = pieces.findIndex(
        (piece) => (piece as HTMLElement).offsetTop > firstTop,
      );
      return { index, width: pieces[index].getBoundingClientRect().width };
    });
  expect(next.index).toBeGreaterThan(0);
  // Hold the first few pixels of the second row. A full nib must not pop in.
  await highlighterAt(page, next.index * 1000 + 3000 / next.width);
  await expect(line.locator(".highlighter-tip")).toHaveCount(2);
  const tip = line.locator(".highlighter-tip").nth(1);
  await expect
    .poll(() => tip.evaluate((node) => Number(getComputedStyle(node).opacity)))
    .toBeLessThan(0.25);
  await highlighterAt(page, next.index * 1000 + 500);
  await expect(tip).toHaveCSS("opacity", "1");
  await expect(line.locator(".highlighter-tip").first()).toHaveCSS(
    "opacity",
    "0",
  );
});

test("highlighter keeps a finished row complete after resize", async ({
  page,
}) => {
  const line = await highlighterFixture(page, ["Finished"]);
  await highlighterAt(page, 2000);
  await expect(line.locator(".highlighter-stroke")).toHaveCount(1);
  const resize = async (width: string) => {
    await line.locator(".highlighter-words").evaluate((root, width) => {
      root.style.fontSize = width;
    }, width);
    await page.waitForTimeout(150);
    return line.locator(".highlighter-stroke").evaluate((stroke) => {
      const insets = (stroke as HTMLElement).style.clipPath
        .slice(6)
        .split("round")[0]
        .trim()
        .split(/\s+/);
      return parseFloat(insets[1] ?? insets[0]);
    });
  };
  await resize("30px");
  expect(await resize("80px")).toBeLessThan(1);
  await highlighterAt(page, -1);
  await expect(line.locator(".highlighter-stroke")).toHaveCount(0);
  await highlighterAt(page, 2000);
  await expect(line.locator(".highlighter-stroke")).toHaveCount(1);
  expect(await resize("100px")).toBeLessThan(1);
});

test("highlighter has no extra hop at a row's end", async ({ page }) => {
  const line = await highlighterFixture(page, ["Finish"]);
  const reaches: number[] = [];
  for (const time of [970, 980, 990, 1000]) {
    await highlighterAt(page, time);
    await page.waitForTimeout(300);
    reaches.push(
      await line.locator(".highlighter-stroke").evaluate((stroke) => {
        const node = stroke as HTMLElement;
        const insets = node.style.clipPath
          .slice(6)
          .split("round")[0]
          .trim()
          .split(/\s+/);
        return (
          parseFloat(node.style.width) - parseFloat(insets[1] ?? insets[0])
        );
      }),
    );
  }
  const step = reaches[2] - reaches[1];
  expect(reaches[3] - reaches[2]).toBeLessThan(step * 1.5 + 0.2);
});

test("highlighter cancels queued ink when seeking before a frame", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  await page.evaluate(() =>
    (window as any).__TAURI_INTERNALS__.invoke("import_lyrics"),
  );
  await highlighterAt(page, 120000);
  await openSettings(page, "Effects");
  await page.evaluate(() => {
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    const held = new Map<number, FrameRequestCallback>();
    let serial = -1;
    window.requestAnimationFrame = (callback) => {
      held.set(--serial, callback);
      return serial;
    };
    window.cancelAnimationFrame = (id) => {
      held.delete(id);
      cancel(id);
    };
    (window as any).__resumeHighlighterFrames = () => {
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
      held.forEach((callback) => callback(performance.now()));
    };
    document
      .querySelector<HTMLElement>('[role="switch"][aria-label="Highlighter"]')!
      .click();
  });
  try {
    await expect(page.locator(".highlighter-words")).toHaveCount(80);
    await highlighterAt(page, 0);
    await expect(page.locator(".highlighter-piece").nth(59)).toHaveAttribute(
      "style",
      "--ink: 0;",
    );
  } finally {
    await page.evaluate(() => (window as any).__resumeHighlighterFrames());
  }
  // No previously queued finished line may repaint after the rewind.
  await page.waitForTimeout(150);
  await expect(page.locator(".highlighter-stroke")).toHaveCount(0);
});

test("Space Gravity over a canvas uses the left side too", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await emitCanvas(page);
  await openSettings(page, "Effects");
  await page
    .getByRole("switch", { name: "Space Gravity", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await showLyrics(page);
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    const lines = Array.from({ length: 12 }, (_, l) => ({
      text: "",
      start_ms: l * 2000,
      end_ms: l * 2000 + 1900,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: Array.from({ length: 6 }, (_, w) => ({
        text: (w ? " " : "") + `word${l}${w}`,
        start_ms: l * 2000 + w * 300,
        end_ms: l * 2000 + w * 300 + 280,
      })),
    }));
    lines.forEach(
      (line) => (line.text = line.words.map((w) => w.text).join("")),
    );
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines,
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 1000,
      playing: true,
      observed_at: Date.now(),
    });
  }, track.uri);
  await expect(page.locator(".canvas-lyrics video")).toBeVisible();
  await page
    .getByTitle(/screen/i)
    .first()
    .click();
  await expect(page.locator(".application")).toHaveClass(/immersive/);
  // Let several lines float in.
  await page.waitForTimeout(6000);
  const leftShare = await page.evaluate(() => {
    const stage = document
      .querySelector(".gravity-stage")!
      .getBoundingClientRect();
    const words = [
      ...document.querySelectorAll(".gravity-word[data-spawned]:not(.exiting)"),
    ].map((word) => {
      const box = word.getBoundingClientRect();
      return (box.left + box.right) / 2 - stage.left;
    });
    return words.filter((x) => x < stage.width / 2).length / words.length;
  });
  // Words spread over the canvas instead of crowding the right half.
  expect(leftShare).toBeGreaterThan(0.3);
});

test("the Lyrics popout button opens the popout window", async ({ page }) => {
  await startClient(page);
  await page
    .locator(".player-bar")
    .getByRole("button", { name: "Lyrics popout", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) => entry.command === "open_lyrics_popout",
        ),
      ),
    )
    .toBe(true);
});

test("the lyrics popout shows the song, its lyrics and a seek bar", async ({
  page,
}) => {
  await startClient(page);
  await page.goto("/?view=lyrics-popout");
  const popout = page.locator(".lyrics-popout");
  await expect(popout.locator(".lyrics-popout-title strong")).toHaveText(
    track.name,
  );
  // Only the popout renders: no main window chrome.
  await expect(page.locator(".application")).toHaveCount(0);
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: Array.from({ length: 30 }, (_, index) => ({
          text: `Popout line ${index + 1}`,
          start_ms: index * 2000,
          end_ms: (index + 1) * 2000,
          translation: "",
          romanization: "",
          words: [
            {
              text: `Popout line ${index + 1}`,
              start_ms: index * 2000,
              end_ms: (index + 1) * 2000,
            },
          ],
          background: false,
          opposite: false,
        })),
      },
    });
  }, track.uri);
  // The snapshot has the song 40 seconds in: line 21 is being sung.
  await expect(
    popout.locator(".lyric-line.active").filter({ hasText: "Popout line 21" }),
  ).toBeVisible();
  await expect(popout.getByLabel("Seek position")).toBeVisible();
  // Close and playback controls show only while the pointer moves.
  const controls = popout.locator(".lyrics-popout-controls");
  await expect(controls).toHaveCSS("opacity", "0");
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  await expect(controls).toHaveCSS("opacity", "1");
  await expect(
    popout.getByRole("button", { name: "Close lyrics popout" }),
  ).toBeVisible();
  await popout.getByRole("button", { name: "Next song" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request.command,
      ),
    )
    .toBe("next");
  await popout
    .locator(".lyric-line")
    .filter({ hasText: "Popout line 22" })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args,
      ),
    )
    .toMatchObject({ request: { command: "seek" }, target: "native" });
});

test("the lyrics popout says when a control fails", async ({ page }) => {
  await startClient(page);
  await page.goto("/?view=lyrics-popout");
  const popout = page.locator(".lyrics-popout");
  await expect(popout.locator(".lyrics-popout-title strong")).toHaveText(
    track.name,
  );
  await page.evaluate(() => {
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = (command: string, ...rest: unknown[]) =>
      command === "player"
        ? Promise.reject("the device is offline")
        : invoke(command, ...rest);
  });
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  await popout.getByRole("button", { name: "Next song" }).click();
  await expect(popout.locator(".toast.error")).toContainText(
    "the device is offline",
  );
  await popout.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(popout.locator(".toast")).toHaveCount(0);
});

test("a short rewind leaves the lyrics where they are and browsing sharpens them", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: Array.from({ length: 40 }, (_, index) => ({
          text: `Rewind line ${index + 1}`,
          start_ms: index * 2000,
          end_ms: (index + 1) * 2000,
          translation: "",
          romanization: "",
          words: [],
          background: false,
          opposite: false,
        })),
      },
    });
  }, track.uri);
  const flow = page.locator(".lyrics-page .lyric-scroll");
  const rest = async () => {
    let last = -1;
    await expect
      .poll(async () => {
        const before = last;
        last = await flow.evaluate((node) => node.scrollTop);
        return Math.abs(last - before);
      })
      .toBeLessThan(0.1);
    return last;
  };
  const active = page.locator(".lyrics-page .lyric-line.active");
  await at(40_500);
  await expect(active).toHaveText("Rewind line 21");
  await page.waitForTimeout(600);
  const before = await rest();
  await at(39_700);
  await expect(active).toHaveText("Rewind line 20");
  await page.waitForTimeout(400);
  expect(Math.abs((await rest()) - before)).toBeLessThan(1);
  await at(35_000);
  await expect(active).toHaveText("Rewind line 18");
  await page.waitForTimeout(800);
  expect(await rest()).toBeLessThan(before - 20);
  const far = page.locator(".lyrics-page .lyric-line").nth(21);
  await expect(far).not.toHaveCSS("filter", "blur(0px)");
  await flow.hover();
  await page.mouse.wheel(0, 1200);
  await expect(far).toHaveCSS("filter", "blur(0px)");
});

test("lyrics open on the current line instead of sliding up to it", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate(
    ({ uri }) =>
      (window as any).__clientTest.emit({
        type: "native_position",
        uri,
        position_ms: 40_500,
        playing: false,
        observed_at: Date.now(),
      }),
    { uri: track.uri },
  );
  // Record the scroll position from the first frame the lyrics show.
  await page.evaluate(() => {
    const trace: number[] = [];
    (window as any).__scrollTrace = trace;
    const sample = () => {
      const flow = document.querySelector(".lyrics-page .lyric-scroll");
      if (flow?.querySelector(".lyric-line")) trace.push(flow.scrollTop);
      if (trace.length < 40) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__scrollTrace.length))
    .toBe(40);
  const trace: number[] = await page.evaluate(
    () => (window as any).__scrollTrace,
  );
  expect(trace.at(-1)!).toBeGreaterThan(100);
  expect(Math.abs(trace[0] - trace.at(-1)!)).toBeLessThan(8);
});

test("the discography page shows the drawing mic while releases load", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__discography = { pending: true };
  });
  await startClient(page, "discography:0123456789abcdefghijkl");
  const loading = page.getByRole("status", { name: "Loading releases" });
  await expect(loading.locator("svg.mic-loader")).toBeVisible();
  // The head runs its own loop round from the base.
  await expect
    .poll(() =>
      loading
        .locator("circle")
        .evaluate((circle) => circle.getAnimations().length),
    )
    .toBe(1);
  // Centred in the page below the header.
  const page_ = await page.locator(".discography-page").boundingBox();
  const mic = await loading.locator("svg").boundingBox();
  expect(
    Math.abs(mic!.x + mic!.width / 2 - (page_!.x + page_!.width / 2)),
  ).toBeLessThan(2);
});

test("the discography header stays see-through with Liquid Glass", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__discography = { pending: true };
  });
  await startClient(page, "discography:0123456789abcdefghijkl");
  await openSettings(page, "Appearance");
  await page.getByRole("switch", { name: "Liquid Glass" }).check();
  await page.keyboard.press("Escape");
  const header = page.locator(".discography-header");
  await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const panel = await page.locator(".center-panel").boundingBox();
  const box = await header.boundingBox();
  expect(Math.abs(box!.x - panel!.x)).toBeLessThan(2);
  expect(Math.abs(box!.width - panel!.width)).toBeLessThan(2);
});

test("the discography page lists each release with its songs", async ({
  page,
}) => {
  const artistId = "0123456789abcdefghijkl";
  await page.addInitScript(
    ({ track }) => {
      const release = (id: string, name: string, type: string) => ({
        id,
        uri: `spotify:album:${id}`,
        name,
        album_type: type,
        release_date: "2025",
        total_tracks: 1,
        images: [{ url: "https://artwork.example.test/cover.svg" }],
      });
      // Set before the client's own init script fills in __clientTest.
      (window as any).__discography = {
        list: [
          release("aaaaaaaaaaaaaaaaaaaaaa", "Vampire Bat", "single"),
          release("bbbbbbbbbbbbbbbbbbbbbb", "Dreamland", "album"),
        ],
        tracks: {
          aaaaaaaaaaaaaaaaaaaaaa: [
            [{ ...track, uri: "spotify:track:vampire", name: "Vampire Bat" }],
            { "spotify:track:vampire": 16051998 },
          ],
        },
      };
    },
    { track },
  );
  await startClient(page, `discography:${artistId}`);
  const discography = page.locator(".discography-page");
  const first = discography.locator(".discography-release").first();
  await expect(first.locator(".discography-release-title")).toHaveText(
    "Vampire Bat",
  );
  await expect(first).toContainText("Single • 2025 • 1 song");
  await expect(first.locator(".discography-track-title strong")).toHaveText(
    "Vampire Bat",
  );
  await expect(first).toContainText("16,051,998");
  await first.locator(".discography-track").nth(1).hover();
  await first.getByRole("button", { name: "Play Vampire Bat" }).last().click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({
      command: "play_home",
      context: "spotify:album:aaaaaaaaaaaaaaaaaaaaaa",
      uri: "spotify:track:vampire",
    });
  // The filter narrows to one kind of release.
  await discography.getByRole("button", { name: "All" }).click();
  await page.getByRole("menuitemradio", { name: "Albums" }).click();
  await expect(discography.locator(".discography-release")).toHaveCount(1);
  await expect(discography.locator(".discography-release-title")).toHaveText(
    "Dreamland",
  );
  // A release's play button plays it on this computer.
  await discography.getByRole("button", { name: "Play Dreamland" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({
      command: "play_home",
      context: "spotify:album:bbbbbbbbbbbbbbbbbbbbbb",
    });
});
test("compact lyrics line the title up with the year and artists", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await startClient(page);
  await playLyricTrack(page, false);
  await showLyrics(page);
  await page
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Compact lyrics", { exact: true })
    .click();
  const left = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => node.getBoundingClientRect().left);
  await expect(page.locator(".lyrics-page.narrow")).toHaveCount(1);
  expect(
    Math.abs(
      (await left(".lyrics-page .lyrics-title .song-title")) -
        (await left(".lyrics-page .lyrics-artists")),
    ),
  ).toBeLessThan(0.5);
});

test("Cinema Lyrics: a setting shows its button, which toggles the window", async ({
  page,
}) => {
  await startClient(page);
  const button = page
    .locator(".player-bar")
    .getByRole("button", { name: "Cinema Lyrics", exact: true });
  // Off by default, as in the fork.
  await expect(button).toHaveCount(0);
  await openSettings(page, "Views");
  await page.getByLabel("Enable Cinema Lyrics Window", { exact: true }).check();
  await page.keyboard.press("Escape");
  await button.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) => entry.command === "toggle_cinema_lyrics",
        ),
      ),
    )
    .toBe(true);
});

test("the Cinema window shows the full screen lyrics page and its toolbar", async ({
  page,
}) => {
  await startClient(page);
  await page.goto("/?view=cinema");
  const cinema = page.locator(".application.immersive.cinema");
  await expect(cinema.locator(".lyrics-page")).toBeVisible();
  // Only the lyrics: no top bar, library or player bar.
  await expect(
    page.locator(".topbar, .library-panel, .player-bar"),
  ).toHaveCount(0);
  await expect(cinema.locator(".lyrics-title .song-title")).toHaveText(
    track.name,
  );
  const toolbar = cinema.getByRole("toolbar", { name: "Lyrics" });
  // Its controls show while the mouse moves, as in full screen.
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  await expect(
    toolbar.getByTitle("Full screen", { exact: true }),
  ).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: "Close Cinema" }),
  ).toBeVisible();
  // A toolbar toggle saves for every window.
  await toolbar.getByTitle("Compact lyrics", { exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "save_settings")
            .at(-1)?.args.settings.lyrics_compact,
      ),
    )
    .toBe(true);
  await expect(cinema.locator(".lyrics-page.narrow")).toHaveCount(1);
});

test("Cinema opens Settings over itself and Escape closes only Settings", async ({
  page,
}) => {
  await startClient(page);
  await page.goto("/?view=cinema");
  const cinema = page.locator(".application.immersive.cinema");
  await expect(cinema.locator(".lyrics-page")).toBeVisible();
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  await cinema
    .getByRole("toolbar", { name: "Lyrics" })
    .getByTitle("Lyssna settings", { exact: true })
    .click();
  await expect(cinema.getByText("Lyssna settings").last()).toBeVisible();
  await expect(cinema.locator(".lyrics-page")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cinema.getByRole("tab", { name: "Appearance" })).toHaveCount(0);
  await expect(cinema.locator(".lyrics-page")).toBeVisible();
});

test("the main window acts on the Cinema window's requests", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emitNamed("cinema-request", {
      kind: "settings",
    }),
  );
  await expect(
    page.getByRole("dialog", { name: "Lyssna settings" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() =>
    (window as any).__clientTest.emitNamed("cinema-request", {
      kind: "route",
      route: "album:0123456789abcdefghijkl",
    }),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "browse")
            .at(-1)?.args.key,
      ),
    )
    .toBe("album:0123456789abcdefghijkl");
});

test("the popout and Cinema windows show lyrics in the main window's font", async ({
  page,
}) => {
  await startClient(page);
  const font = async () => {
    await page.evaluate((uri) => {
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "Imported TTML",
          synced: true,
          instrumental: false,
          lines: [0, 1].map((index) => ({
            text: `Line ${index + 1}`,
            start_ms: index * 60000,
            end_ms: (index + 1) * 60000,
            translation: "",
            romanization: "",
            words: [],
            background: false,
            opposite: false,
          })),
        },
      });
    }, track.uri);
    const line = page.locator(".lyric-line").first();
    await expect(line).toBeVisible();
    return line.evaluate((line) => getComputedStyle(line).fontFamily);
  };
  await page.getByTitle("Lyrics", { exact: true }).click();
  const main = await font();
  expect(main).toContain("Inter Variable");
  for (const view of ["lyrics-popout", "cinema"]) {
    await page.goto(`/?view=${view}`);
    expect(await font()).toBe(main);
  }
});

test("a line keeps its size as it becomes the active line", async ({
  page,
}) => {
  await startClient(page);
  await showLyrics(page);
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  await page.evaluate((uri) => {
    const line = (start: number, words: string[]) => ({
      start_ms: start,
      end_ms: start + 4000,
      text: words.join(" "),
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: words.map((text, index) => ({
        text: index ? ` ${text}` : text,
        start_ms: start + index * 1000,
        end_ms: start + index * 1000 + 900,
      })),
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          line(0, ["I", "love,", "I", "love"]),
          line(4000, ["I've", "been", "so", "busy"]),
        ],
      },
    });
  }, track.uri);
  await at(3500);
  const second = page.locator(".lyrics-page .lyric-line").nth(1);
  // The last word, sung last, is unsung both before and after. Its drawn
  // size counts the line's own shrink too.
  const busy = () =>
    second
      .locator(".lyric-syllable")
      .last()
      .evaluate((node) => {
        const scale = (element: Element) => {
          const value = getComputedStyle(element).scale;
          return value === "none" ? 1 : Number(value);
        };
        return scale(node) * scale(node.closest(".lyric-main")!);
      });
  await expect(second).not.toHaveClass(/active/);
  const before = await busy();
  // Early scroll marks the line active a moment before it starts; its words
  // must not jump back to full size in between.
  await at(3900);
  await expect(second).toHaveClass(/active/);
  expect(Math.abs((await busy()) - before)).toBeLessThan(0.005);
  await at(4100);
  await page.waitForTimeout(300);
  expect(Math.abs((await busy()) - before)).toBeLessThan(0.005);
});

test("a line sync turns past as soon as the next line takes over", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    const line = (text: string, start_ms: number, end_ms: number) => ({
      text,
      start_ms,
      end_ms,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: [],
    });
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Spotify",
        synced: true,
        instrumental: false,
        lines: [line("First", 1000, 4000), line("Second", 4000, 7000)],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 3900,
      playing: false,
      observed_at: Date.now(),
    });
  }, track.uri);
  const first = page
    .locator(".lyrics-page .lyric-line")
    .filter({ hasText: "First" });
  await expect(
    page.locator(".lyrics-page .lyric-line").filter({ hasText: "Second" }),
  ).toHaveClass(/active/);
  await expect(first).toHaveClass(/past/);
});

test("split words keep their size as their line finishes", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  await page.evaluate((uri) => {
    const line = (start: number) => ({
      text: "spectacular",
      start_ms: start,
      end_ms: start + 3000,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: [
        ["spec", 0, 300],
        ["ta", 300, 600],
        ["cu", 600, 900],
        ["lar", 900, 1200],
      ].map(([text, from, to]) => ({
        text,
        start_ms: start + (from as number),
        end_ms: start + (to as number),
      })),
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          line(0),
          {
            ...line(4000),
            text: "view",
            words: [{ text: "view", start_ms: 4000, end_ms: 4500 }],
          },
        ],
      },
    });
  }, track.uri);
  const first = page
    .locator(".lyrics-page .lyric-line")
    .filter({ hasText: "spectacular" })
    .first();
  const sizes = () =>
    first
      .locator(".lyric-syllable")
      .evaluateAll((pieces) =>
        pieces.map((piece) => piece.getBoundingClientRect().height),
      );
  // The first three pieces are sung and settled while the last is sung...
  await at(950);
  await expect(first).toHaveClass(/active/);
  await page.waitForTimeout(1500);
  const sung = (await sizes()).slice(0, 3);
  for (const height of sung)
    expect(Math.abs(height - sung[0])).toBeLessThan(0.05);
  // ...and none grows once it has.
  await at(3600);
  await expect(first).toHaveClass(/past/);
  await page.waitForTimeout(300);
  const after = (await sizes()).slice(0, 3);
  after.forEach((height, index) =>
    expect(Math.abs(height - sung[index])).toBeLessThan(0.05),
  );
});

const emitHeldLyrics = (page: Page) =>
  page.evaluate((uri) => {
    const word = (text: string, start_ms: number, end_ms: number) => ({
      text,
      start_ms,
      end_ms,
    });
    const base = {
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
    };
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          {
            ...base,
            text: "Run from Dracula",
            start_ms: 1000,
            end_ms: 3600,
            words: [
              word("Run ", 1000, 1200),
              word("from ", 1200, 1300),
              word("Dra", 1300, 1600),
              word("cu", 1600, 1900),
              word("la", 1900, 3600),
            ],
          },
          {
            ...base,
            text: "next line",
            start_ms: 3700,
            end_ms: 6000,
            words: [word("next ", 3700, 4500), word("line", 4500, 6000)],
          },
        ],
      },
    });
  }, track.uri);

test("words keep their spacing from idle through sung", async ({ page }) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await emitHeldLyrics(page);
  const at = (position_ms: number) =>
    page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms },
    );
  const line = page
    .locator(".lyrics-page .lyric-line")
    .filter({ hasText: "Dracula" })
    .first();
  // The gap between "from" and "Dra", both unsung until 1200ms.
  const gap = () =>
    line.locator(".lyric-syllable").evaluateAll((pieces) => {
      const [, from, dra] = pieces.map((piece) =>
        piece.getBoundingClientRect(),
      );
      return dra.left - from.right;
    });
  await at(0);
  await page.waitForTimeout(200);
  const idle = await gap();
  // Early scroll makes the line active before it starts.
  await at(900);
  await expect(line).toHaveClass(/active/);
  await page.waitForTimeout(300);
  expect(Math.abs((await gap()) - idle)).toBeLessThan(0.75);
  await at(5000);
  await expect(line).toHaveClass(/past/);
  await page.waitForTimeout(2500);
  expect(Math.abs((await gap()) - idle)).toBeLessThan(0.75);
});

test("held letters glide back to rest once their word is sung", async ({
  page,
}) => {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await emitHeldLyrics(page);
  const line = page
    .locator(".lyrics-page .lyric-line")
    .filter({ hasText: "Dracula" })
    .first();
  await expect(line.locator(".lyric-letter")).toHaveCount(2);
  // Song time follows the clock, sampled after the held word ends.
  const start = Date.now() - 3000;
  const samples: number[][] = [];
  while (Date.now() - start < 5000) {
    await page.evaluate(
      ({ uri, position_ms }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, position_ms: Date.now() - start },
    );
    if (Date.now() - start > 3450)
      samples.push(
        await line
          .locator(".lyric-letter")
          .evaluateAll((letters) =>
            letters.map((letter) =>
              Number(
                getComputedStyle(letter).scale === "none"
                  ? 1
                  : getComputedStyle(letter).scale,
              ),
            ),
          ),
      );
    await page.waitForTimeout(25);
  }
  // No letter dips below full size and bounces back.
  expect(samples.length).toBeGreaterThan(10);
  for (const scales of samples)
    for (const scale of scales) expect(scale).toBeGreaterThan(0.999);
});

test("About the artist shows the About section's photo, as Spotify does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  const avatar = "https://i.scdn.co/image/avatar";
  const gallery = "https://i.scdn.co/image/gallery";
  const emit = (loaded: boolean) =>
    page.evaluate(
      ({ track, playback, avatar, gallery, loaded }) => {
        const host = (window as any).__clientTest;
        host.emit({
          type: "playback",
          playback: { ...playback, item: track, is_playing: true },
          observed_at: Date.now(),
          changed: true,
        });
        host.emit({
          type: "playing_details",
          uri: track.uri,
          details: {
            artists: [
              {
                ...track.artists[0],
                images: [{ url: avatar }],
                ...(loaded
                  ? { gallery_image: gallery, about_loaded: true }
                  : {}),
              },
            ],
            queue: [],
            queued: 0,
          },
        });
      },
      { track, playback: emptyState.playback, avatar, gallery, loaded },
    );
  // Until the About details arrive, no photo: the avatar never flashes.
  await emit(false);
  await expect(
    page.locator(".now-playing .artist-card .artist-portrait"),
  ).toBeVisible();
  await expect(
    page.locator(".now-playing .artist-card .artist-portrait img"),
  ).toHaveCount(0);
  await emit(true);
  await expect(
    page.locator(".now-playing .artist-card .artist-portrait img"),
  ).toHaveAttribute("src", gallery);
});

test("an artist's About sent ahead fills the card as the song starts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  const gallery = "https://i.scdn.co/image/ahead";
  await page.evaluate(
    ({ track, playback, gallery }) => {
      const host = (window as any).__clientTest;
      // Warmed while the previous song played.
      host.emit({
        type: "artist_about",
        id: track.artists[0].id,
        about: { about_loaded: true, gallery_image: gallery },
      });
      // The song starts; its details have not arrived yet.
      host.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
    },
    { track, playback: emptyState.playback, gallery },
  );
  await expect(
    page.locator(".now-playing .artist-card .artist-portrait img"),
  ).toHaveAttribute("src", gallery);
});

test("the artist card's verified badge never gets cut off", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.evaluate(
    ({ track, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
      host.emit({
        type: "playing_details",
        uri: track.uri,
        details: {
          artists: [
            {
              ...track.artists[0],
              name: "John Michael Howell And A Much Longer Name",
              verified: true,
              monthly_listeners: 5_983_396,
              about_loaded: true,
            },
          ],
          queue: [],
          queued: 0,
        },
      });
    },
    { track, playback: emptyState.playback },
  );
  const name = page.locator(".now-playing .artist-card-name");
  const badge = name.locator(".verified-badge");
  await expect(badge).toBeVisible();
  const box = (await name.boundingBox())!;
  const tick = (await badge.boundingBox())!;
  expect(tick.width).toBeGreaterThan(18);
  expect(tick.x + tick.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
});

test("Your Library and Now playing keep their dragged widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await startClient(page);
  const saved = () =>
    page.evaluate(() => {
      const last = (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "save_settings")
        .at(-1);
      return last?.args.settings ?? {};
    });
  const drag = async (handle: Locator, by: number) => {
    const box = (await handle.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 1 + by, y, { steps: 6 });
    await page.mouse.up();
  };
  await drag(page.locator(".library-resizer"), 80);
  await expect
    .poll(async () => (await saved()).library_width)
    .toBeGreaterThan(250);
  await drag(page.locator(".panel-resizer:not(.library-resizer)"), -60);
  await expect
    .poll(async () => (await saved()).now_playing_width)
    .toBeGreaterThan(360);
  // Saved widths come back with the settings on the next launch.
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const settings = (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "save_settings")
      .at(-1).args.settings;
    host.emit({
      type: "settings",
      settings: { ...settings, library_width: 400, now_playing_width: 450 },
    });
  });
  await expect(page.locator(".library-panel")).toHaveCSS("width", "400px");
  await expect(page.locator("aside.now-playing")).toHaveCSS("width", "450px");
});

test("Canvas fills a wide Now playing panel in a short window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await startClient(page);
  await page.evaluate(({ uri, settings }) => {
    const host = (window as any).__clientTest;
    host.emit({ type: "settings", settings });
    host.emit({
      type: "canvas",
      uri,
      url: "https://canvas.example.test/loop.mp4",
    });
  }, { uri: track.uri, settings: { ...emptyState.settings, now_playing_width: 520 } });
  const panel = page.locator("aside.now-playing");
  await expect(panel).toHaveCSS("width", "520px");
  await expect(page.locator(".canvas-hero")).toBeVisible();
  const [outer, hero] = await Promise.all([
    panel.boundingBox(),
    page.locator(".canvas-hero").boundingBox(),
  ]);
  expect(Math.abs(hero!.x - outer!.x)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(hero!.x + hero!.width - outer!.x - outer!.width),
  ).toBeLessThanOrEqual(1);
});

test("Listen on a creator profile plays the song in Lyssna", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "play_uri",
      uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
    }),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "player")
          .map((entry: any) => entry.args.request),
      ),
    )
    .toContainEqual({
      command: "play",
      uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
    });
});

test("Local Files sits in Your Library with its song count", async ({
  page,
}) => {
  await startClient(page);
  const row = page.locator('[data-context-route="local"]');
  await expect(row).toContainText("Local Files");
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "local_files", count: 3 }),
  );
  await expect(row).toContainText("Playlist · 3 tracks");
  await row.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "browse")
          .map((entry: any) => entry.args.key),
      ),
    )
    .toContain("local");
});

test("Now playing asks whether you follow its artist and says Following", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.evaluate(
    ({ track, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "playback",
        playback: { ...playback, item: track, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
      host.emit({
        type: "playing_details",
        uri: track.uri,
        details: { artists: [track.artists[0]], queue: [], queued: 0 },
      });
    },
    { track, playback: emptyState.playback },
  );
  const card = page.locator(".now-playing .artist-card");
  await expect(card.getByRole("button", { name: "Follow" })).toBeVisible();
  const asked = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "saved_status")
      .flatMap((entry: any) => entry.args.uris),
  );
  const uri = track.artists[0].uri ?? `spotify:artist:${track.artists[0].id}`;
  expect(asked).toContain(uri);
  await page.evaluate(
    (uri) =>
      (window as any).__clientTest.emit({
        type: "saved_many",
        items: { [uri]: true },
      }),
    uri,
  );
  await expect(card.getByRole("button", { name: "Following" })).toBeVisible();
});

test("a local song has no About the artist card", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await startClient(page);
  await page.evaluate(
    ({ track, playback }) => {
      const local = {
        ...track,
        id: undefined,
        uri: "spotify:local:Jeff+Guo:Album:Song:200",
        artists: [{ name: "Jeff Guo", uri: "" }],
        is_local: true,
        on_disk: true,
      };
      (window as any).__clientTest.emit({
        type: "playback",
        playback: { ...playback, item: local, is_playing: true },
        observed_at: Date.now(),
        changed: true,
      });
    },
    { track, playback: emptyState.playback },
  );
  await expect(page.locator(".now-playing .now-artists")).toContainText(
    "Jeff Guo",
  );
  await expect(page.locator(".now-playing .artist-card")).toHaveCount(0);
});

test("Nightly sets itself up and shows each step's progress", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Advanced");
  const version = page.getByRole("combobox", { name: "Version", exact: true });
  await expect(version.locator("option")).toHaveText(["Stable", "Nightly"]);
  const calls = (command: string) =>
    page.evaluate(
      (name) =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === name,
        ).length,
      command,
    );
  await version.selectOption("nightly");
  const dialog = page.getByRole("alertdialog", { name: "Switch to Nightly?" });
  await expect(dialog).toContainText("Windows asks for permission once");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(version).toHaveValue("stable");
  expect(await calls("nightly_build")).toBe(0);

  await version.selectOption("nightly");
  await dialog
    .getByRole("button", { name: "Build Nightly", exact: true })
    .click();
  // Chosen the moment Build Nightly is pressed, not only once it installs.
  await expect(version).toHaveValue("nightly");
  await expect.poll(() => calls("nightly_build")).toBe(1);
  const step = (
    id: string,
    label: string,
    state: string,
    progress: number | null = null,
    detail = "",
  ) => ({ id, label, state, progress, detail });
  const report = (steps: unknown[], extra = {}) =>
    page.evaluate(
      ({ steps, extra }) =>
        (window as any).__clientTest.emit({
          type: "nightly",
          report: {
            steps,
            running: true,
            error: null,
            note: null,
            finished: false,
            log: "C:/nightly.log",
            ...extra,
          },
        }),
      { steps, extra },
    );
  await report([
    step("cpp", "C++ build tools", "skipped"),
    step("rust", "Rust", "running", 0.4, "info: downloading component 'rustc'"),
    step("app", "Building Lyssna", "pending"),
  ]);
  const building = page.getByRole("alertdialog", { name: "Building Nightly" });
  await expect(
    building.getByRole("progressbar", { name: "Rust" }),
  ).toHaveAttribute("aria-valuenow", "40");
  await expect(building).toContainText("Already there");
  await expect(building).toContainText("downloading component");
  await expect(building).not.toContainText("Still building");
  await report([
    step("cpp", "C++ build tools", "skipped"),
    step("rust", "Rust", "done", 1),
    step(
      "app",
      "Building Lyssna",
      "running",
      760 / 762,
      "Building [=======> ] 760/762: lyssna(bin)",
    ),
  ]);
  await expect(building).toContainText("Still building, don’t worry");
  await building.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(building).toBeHidden();
  await expect(version).toHaveValue("nightly");
  await expect(page.getByText(/Building Nightly · \d+%/)).toBeVisible();
  await page
    .getByRole("button", { name: "Show progress", exact: true })
    .click();
  await report(
    [
      step("cpp", "C++ build tools", "skipped"),
      step("rust", "Rust", "done", 1),
      step("app", "Building Lyssna", "failed", null, "error[E0308]"),
    ],
    { running: false, error: "cargo failed (exit code 101)" },
  );
  const stopped = page.getByRole("alertdialog", {
    name: "Nightly build stopped",
  });
  await expect(stopped.getByRole("alert")).toHaveText(
    "cargo failed (exit code 101)",
  );
  await expect(version).toHaveValue("stable");
  await stopped.getByRole("button", { name: "Open log", exact: true }).click();
  await expect.poll(() => calls("nightly_log")).toBe(1);
  await stopped.getByRole("button", { name: "Try again", exact: true }).click();
  await expect.poll(() => calls("nightly_build")).toBe(2);
});

test("switching to Nightly shows the build on the top bar at once", async ({
  page,
}) => {
  await startClient(page);
  const ring = page.getByRole("button", { name: /Building Nightly update/ });
  await expect(ring).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "nightly",
      report: {
        running: true,
        finished: false,
        error: null,
        note: null,
        log: null,
        steps: [
          {
            id: "rust",
            label: "Rust",
            state: "running",
            progress: 0.2,
            detail: null,
          },
        ],
      },
    }),
  );
  await expect(ring).toBeVisible();
  // The tag tells of the build for five seconds, then only on hover.
  const tag = page.getByRole("button", { name: /Building update · / });
  await expect(tag).toHaveCSS("opacity", "1");
  await page.mouse.move(4, 400);
  await expect(tag).toHaveCSS("opacity", "0", { timeout: 7000 });
  await ring.hover();
  await expect(tag).toHaveCSS("opacity", "1");
  await tag.click();
  const dialog = page.getByRole("alertdialog", { name: "Building Nightly" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Hide" }).click();
  await expect(dialog).toBeHidden();
  await expect(ring).toBeVisible();
  // Closing the popup hands focus back, but the tag stays hidden, and the
  // button has no native tooltip repeating it.
  await page.mouse.move(4, 400);
  await expect(tag).toHaveCSS("opacity", "0");
  await expect(
    page.getByRole("button", { name: /^Building Nightly update/ }),
  ).not.toHaveAttribute("title");
  // Focus handed back by code after a click, as WebKit does when a popup
  // closes, leaves the tag hidden; only the keyboard shows it.
  await page.mouse.click(4, 400);
  await page
    .getByRole("button", { name: /^Building Nightly update/ })
    .evaluate((button: HTMLElement) => button.focus());
  await page.waitForTimeout(400);
  await expect(tag).toHaveCSS("opacity", "0");
});

test("Nightly's build cache can be cleared from Settings", async ({ page }) => {
  await startClient(page);
  await openSettings(page, "Advanced");
  // Only on Nightly.
  await expect(page.getByText("Nightly build cache")).toHaveCount(0);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, update_channel: "nightly" },
      }),
    emptyState.settings,
  );
  const row = page.locator(".setting-row", { hasText: "Nightly build cache" });
  await row.getByRole("button", { name: "Clear cache", exact: true }).click();
  await expect(
    page.getByText("Cleared 3,072 MB of Nightly build files."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) => entry.command === "nightly_clear_cache",
        ).length,
    ),
  ).toBe(1);
});

test("the Nightly button shows a building update, then restarts into it", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__nightlyCommit = "9dac40a".padEnd(40, "0");
  });
  await startClient(page);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, update_channel: "nightly" },
      }),
    emptyState.settings,
  );
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "nightly",
      report: {
        running: true,
        finished: false,
        error: null,
        note: null,
        log: null,
        steps: [
          {
            id: "crates",
            label: "Rust packages",
            state: "done",
            progress: null,
            detail: null,
          },
          {
            id: "app",
            label: "Building Lyssna",
            state: "running",
            progress: 0.5,
            detail: null,
          },
        ],
      },
    }),
  );
  const building = page.getByRole("button", {
    name: "Building Nightly update, 55%",
  });
  await expect(building).toBeVisible();
  await expect(building.locator(".nightly-ring")).toBeVisible();
  // The prompt stays out of the way until the build is clicked.
  const prompt = page.getByRole("dialog", {
    name: "Lyssna Nightly 1234567 is available",
  });
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "update",
      status: "Building update…",
      version: "Nightly 1234567",
    }),
  );
  await expect(prompt).toBeHidden();
  await page.getByRole("button", { name: "Building update · 55%" }).click();
  await expect(prompt).toBeVisible();
  // The build can be stopped from the prompt.
  await prompt
    .getByRole("button", { name: "Cancel build", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) => call.command === "nightly_cancel",
        ),
      ),
    )
    .toBe(true);
  // Clicking outside the prompt hides it.
  await page.mouse.click(4, 4);
  await expect(prompt).toBeHidden();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "nightly",
      report: {
        running: false,
        finished: true,
        error: null,
        note: null,
        log: null,
        steps: [],
      },
    });
    host.emit({
      type: "update",
      status: "Ready to install",
      version: "Nightly 1234567",
    });
  });
  await expect(
    page.getByRole("button", { name: "Restart to update" }),
  ).toBeVisible();
  await expect(prompt).toBeHidden();
  await page.getByRole("button", { name: "Restart to update" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "app_update" && call.args?.action === "install",
        ),
      ),
    )
    .toBe(true);
});

test("with automatic builds off, a new Nightly turns the button blue instead of popping up", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__nightlyCommit = "9dac40a".padEnd(40, "0");
  });
  await startClient(page);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          update_channel: "nightly",
          auto_build_nightly: false,
        },
      }),
    emptyState.settings,
  );
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "update",
      status: "Update available",
      version: "Nightly 1234567",
    }),
  );
  const button = page.getByRole("button", {
    name: "A newer Nightly is available",
  });
  await expect(button).toBeVisible();
  // Fades from its usual colour to blue.
  await expect(button).toHaveCSS("color", "rgb(77, 155, 255)");
  const prompt = page.getByRole("dialog", {
    name: "Lyssna Nightly 1234567 is available",
  });
  await expect(prompt).toBeHidden();
  await button.click();
  await expect(prompt).toBeVisible();
  await expect(
    prompt.getByRole("button", { name: "Build update", exact: true }),
  ).toBeEnabled();
});

test("lyssna:// links open songs and pages without playing", async ({
  page,
}) => {
  await startClient(page);
  // A song link opens its album with the song selected; the album is
  // looked up natively before the interface takes the link.
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.link = {
      kind: "open",
      value: "album:0000000000000000000abc",
      select: "spotify:track:item30",
    };
    host.emit({ type: "link" });
  });
  const row = page.locator('.track-row[data-uri="spotify:track:item30"]');
  await expect(row).toHaveClass(/selected/);
  await expect(row).toBeInViewport();
  await expect(page.locator(".track-row.selected")).toHaveCount(1);
  expect(
    await page.evaluate(() =>
      (window as any).__clientTest.commands.some(
        (call: any) =>
          call.command === "player" && call.args?.request?.command === "play",
      ),
    ),
  ).toBe(false);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.link = { kind: "open", value: "album:4uLU6hMCjMI75M1A2tKUQC" };
    host.emit({ type: "link" });
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "browse" &&
            JSON.stringify(call.args).includes("album:4uLU6hMCjMI75M1A2tKUQC"),
        ),
      ),
    )
    .toBe(true);
});

test("a Nightly copy checks for newer Nightly code from the top bar", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__nightlyCommit = "9dac40a".padEnd(40, "0");
  });
  await startClient(page);
  const refresh = page.getByRole("button", {
    name: "Check for a newer Nightly",
  });
  // Only while following Nightly.
  await expect(refresh).toHaveCount(0);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          update_channel: "nightly",
          auto_build_nightly: true,
        },
      }),
    emptyState.settings,
  );
  await refresh.click();
  await expect(page.getByText("You're on the latest Nightly.")).toBeVisible();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.nightlyCheck = "available";
    host.emit({
      type: "update",
      status: "Update available",
      version: "Nightly 1234567",
      notes:
        "1234567 new Shuffle is remembered.\nabcdef0 fixed Songs no longer pause.\nand 3 more",
    });
  });
  const prompt = page.getByRole("dialog", {
    name: "Lyssna Nightly 1234567 is available",
  });
  // It builds by itself, so it shows on the button, not over the app.
  await expect(prompt).toBeHidden();
  await refresh.click();
  await expect(prompt).toBeVisible();
  await expect(
    // Built in the background, as updates build automatically.
    prompt.getByRole("button", { name: "Building…", exact: true }),
  ).toBeDisabled();
  // Each new commit, and how far the build has got.
  await expect(prompt.getByText("You're using Nightly 9dac40a")).toBeVisible();
  await expect(
    prompt.getByRole("heading", { name: "5 commits since your Nightly" }),
  ).toBeVisible();
  await expect(prompt.getByText("9dac40a→1234567")).toBeVisible();
  await expect(
    prompt.getByRole("region", { name: "New" }).getByRole("listitem"),
  ).toHaveText(["Shuffle is remembered.1234567"]);
  await expect(
    prompt.getByRole("region", { name: "Fixed" }).getByRole("listitem"),
  ).toHaveText(["Songs no longer pause.abcdef0"]);
  await expect(prompt.getByText("and 3 older commits")).toBeVisible();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "nightly",
      report: {
        running: true,
        finished: false,
        error: null,
        note: null,
        log: null,
        steps: [
          {
            id: "crates",
            label: "Rust packages",
            state: "done",
            progress: null,
            detail: null,
          },
          {
            id: "app",
            label: "Building Lyssna",
            state: "running",
            progress: 0.5,
            detail: "Compiling librespot",
          },
        ],
      },
    }),
  );
  await expect(prompt.getByText("Building Lyssna")).toBeVisible();
  await expect(prompt.getByText("Compiling librespot")).toBeVisible();
  await expect(
    prompt.getByRole("progressbar", { name: "Building update" }),
  ).toHaveAttribute("aria-valuenow", /^[1-9]/);
  // Kept in the background while it builds; once ready the button offers the restart.
  await prompt
    .getByRole("button", { name: "Keep in background", exact: true })
    .click();
  await expect(prompt).toBeHidden();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "update",
      status: "Ready to install",
      version: "Nightly 1234567",
    }),
  );
  await expect(
    page.getByRole("button", { name: "Restart to update" }),
  ).toBeVisible();
  await expect(prompt).toBeHidden();
});

test("panel scrollers keep only the overlay bar after switching pages", async ({
  page,
}) => {
  await startClient(page);
  const scroller = page.locator(".browse-scroll");
  // Search and other pages share one scroller element with different classes.
  await page.getByPlaceholder("What do you want to play?").click();
  await page.keyboard.type("song");
  await page.keyboard.press("Enter");
  await expect(page.locator(".browse-scroll.search-scroll")).toBeVisible();
  await page
    .locator(".library-item")
    .filter({ hasText: "Liked Songs" })
    .click();
  await expect(page.locator(".track-row").first()).toBeVisible();
  await expect(scroller).not.toHaveClass(/search-scroll/);
  await expect(scroller).toHaveClass(/overlay-scrolled/);
  expect(
    await scroller.evaluate(
      (element: HTMLElement) => element.offsetWidth - element.clientWidth,
    ),
  ).toBe(0);
});

test("launch waits on a starting Spotify Soloist, once", async ({ page }) => {
  await page.addInitScript(() => {
    const clone = window.structuredClone;
    window.structuredClone = ((value: any, options?: any) => {
      const copy = clone(value, options);
      if (copy && typeof copy === "object" && "local_device_name" in copy) {
        copy.settings = { ...copy.settings, soloist: true };
        copy.soloist = { state: "starting" };
      }
      return copy;
    }) as typeof structuredClone;
  });
  await startClient(page);
  const boot = page.getByRole("status", { name: "Starting Spotify Soloist" });
  await expect(boot).toContainText("Starting Spotify Soloist");
  const emit = (state: string) =>
    page.evaluate(
      (state) =>
        (window as any).__clientTest.emit({
          type: "soloist",
          status: { state },
          keys_refused: false,
        }),
      state,
    );
  await emit("ready");
  await expect(boot).toHaveCount(0);
  await emit("starting");
  await expect(boot).toHaveCount(0);
});

test("Soloist greys out playback settings it cannot honour", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "soloist",
      status: null,
      keys_refused: true,
    }),
  );
  await openSettings(page, "Playback");
  const row = page.locator(".setting-row", { hasText: "Audio output" });
  const quality = page.getByLabel("Streaming quality", { exact: true });
  const crossfade = page.getByRole("switch", { name: "Crossfade songs" });
  await expect(row).not.toHaveClass(/unavailable/);
  await expect(crossfade).toBeVisible();
  await expect(quality.locator('option[value="lossless"]')).toHaveCount(0);
  await expect(page.locator(".soloist-refused")).toBeVisible();
  await page.getByLabel("Play through Spotify Soloist").click();
  // Turning it on hands over to the setup guide.
  await page
    .getByRole("dialog", { name: "Starting Spotify Soloist" })
    .getByRole("button", { name: "Hide" })
    .click();
  await openSettings(page, "Playback");
  await expect(row).toHaveClass(/unavailable/);
  // Soloist never crossfades.
  await expect(crossfade).toHaveCount(0);
  // Only Soloist plays Lossless.
  await quality.selectOption("lossless");
  await expect(quality).toHaveValue("lossless");
  await expect(row.locator(".setting-unavailable")).toContainText(
    "Spotify Soloist",
  );
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "soloist",
      status: { state: "needs_key" },
      keys_refused: true,
    }),
  );
  await page.getByRole("button", { name: "Continue setup" }).click();
  const guide = page.getByRole("dialog", { name: "Add your Soloist API key" });
  await guide.getByLabel("Soloist API key").fill("abc123abc123abc123");
  await guide.getByRole("button", { name: "Save key" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.find(
            (entry: any) => entry.command === "soloist_key",
          )?.args.key,
      ),
    )
    .toBe("abc123abc123abc123");
});

test("Soloist explains when this computer cannot run it", async ({ page }) => {
  await startClient(page);
  await page.evaluate(() => {
    const invoke = (window as any).__TAURI_INTERNALS__.invoke;
    (window as any).__TAURI_INTERNALS__.invoke = async (
      command: string,
      args: any,
    ) => (command === "soloist_supported" ? false : invoke(command, args));
  });
  await openSettings(page, "Playback");
  const row = page.locator(".setting-row", {
    hasText: "Play through Spotify Soloist",
  });
  await expect(row).toHaveClass(/unavailable/);
  await expect(row.locator(".setting-unavailable")).toContainText(
    "isn't available on this computer",
  );
  await expect(page.getByLabel("Soloist API key")).toHaveCount(0);
});

test("signing in to Lyssna as a moderator shows the Review button at once", async ({
  page,
}) => {
  await startClient(page);
  const button = page.getByRole("button", { name: /^Review submissions/ });
  await expect(button).toHaveCount(0);
  await page.evaluate(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "moderator" };
    host.__lyssnaReview = () => [];
    host.__clientTest.emit({ type: "lyssna_account" });
  });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByRole("region", { name: "Review" })).toBeVisible();
  await button.click();
  await expect(page.getByRole("region", { name: "Review" })).toHaveCount(0);
  await page.evaluate(() => {
    const host = window as any;
    host.__lyssnaAccount = null;
    host.__clientTest.emit({ type: "lyssna_account" });
  });
  await expect(button).toHaveCount(0);
});

test("reviewers ignore submissions for good with a reason", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "reviewer" };
    const submission = (id: string, title: string) => ({
      id,
      song_id: `song-${id}`,
      song_title: title,
      kind: "new",
      head_revision_id: `revision-${id}`,
      submitter_id: "u2",
      submitter_name: "newcomer",
      submitter_tier: 0,
      status: "pending",
      proposed_links: [],
      major_rewrite: false,
      light_review: false,
      priority: true,
      submitted_at: new Date(Date.now() - 3600_000).toISOString(),
      head_score: 0,
      head_votes: 0,
    });
    host.__lyssnaReview = (args: any) =>
      args.path.includes("lane=priority")
        ? [submission("a", "First Song"), submission("b", "Second Song")]
        : [];
  });
  await startClient(page);
  const button = page.getByRole("button", { name: /^Review submissions/ });
  await expect(button).toHaveAccessibleName("Review submissions, 2 waiting");
  await button.click();
  const panel = page.getByRole("region", { name: "Review" });
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  await panel
    .getByRole("listitem")
    .filter({ hasText: "First Song" })
    .getByRole("button", { name: "More options" })
    .click();
  const menu = page.getByRole("menu", { name: "Submission options" });
  const box = await menu.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  await menu.getByRole("menuitem", { name: "Don't know the language" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await expect(panel).not.toContainText("First Song");
  await expect(button).toHaveAccessibleName("Review submissions, 1 waiting");
  await page.reload();
  await expect(button).toHaveAccessibleName("Review submissions, 1 waiting");
  await button.click();
  await panel.getByRole("button", { name: "Show 1 ignored" }).click();
  await expect(panel).toContainText("Ignored: Don't know the language");
  await panel
    .getByRole("listitem")
    .filter({ hasText: "First Song" })
    .getByRole("button", { name: "More options" })
    .click();
  await page.getByRole("menuitem", { name: "Stop ignoring" }).click();
  await expect(button).toHaveAccessibleName("Review submissions, 2 waiting");
  await expect(panel).not.toContainText("Ignored");
});

test("reviewers see waiting submissions and decide them from the right sidebar", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "reviewer" };
    const submission = {
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_id: "1b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_title: "Come & Go",
      kind: "new",
      head_revision_id: "2b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      submitter_id: "u2",
      submitter_name: "newcomer",
      submitter_tier: 1,
      status: "pending",
      proposed_links: [
        { platform: "spotify", external_id: "0123456789abcdefghijkl" },
      ],
      major_rewrite: false,
      light_review: false,
      priority: true,
      submitted_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
      head_score: 0,
      head_votes: 0,
    };
    host.__reviewCalls = [];
    host.__lyssnaReview = (args: any) => {
      host.__reviewCalls.push(args);
      if (args.path.startsWith("/v1/queue"))
        return args.path.includes("priority") && !host.__decided
          ? [submission]
          : [];
      if (args.path.endsWith("/approve")) host.__decided = true;
      if (args.path.endsWith("/review-lock")) return { lock: null };
      if (args.method === "post" && args.path.endsWith("/comments"))
        return {
          id: "new-comment",
          author_name: "reviewer",
          body: args.body.body,
        };
      if (args.path.endsWith("/comments")) return [];
      if (args.path.endsWith("/ttml")) return "<tt></tt>";
      if (args.method === "get" && args.path.startsWith("/v1/submissions/"))
        return submission;
      return { ...submission, status: "approved" };
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  const button = page.getByRole("button", {
    name: "Review submissions, 1 waiting",
  });
  await expect(button).toContainText("1");
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  // Reviewing docks in the right sidebar; the TTML Creator stays closed.
  await expect(page.getByRole("region", { name: "TTML Creator" })).toHaveCount(
    0,
  );
  const panel = page.getByRole("region", { name: "Review" });
  await expect(panel).toContainText("Come & Go (with Marshmello)");
  await expect(panel).toContainText("Juice WRLD, Marshmello");
  await expect(panel).toContainText("New · @newcomer · Tier 1 · 3h ago");
  await panel.getByRole("button", { name: /Come & Go/ }).click();
  await panel
    .getByRole("textbox", { name: "Comment", exact: true })
    .fill("Check 0:12.345 and 1:02,5.");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await panel.getByRole("button", { name: "0:12.345", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({ command: "seek", positionMs: 12345 });
  await expect(
    panel.getByRole("button", { name: "1:02,5", exact: true }),
  ).toBeVisible();
  await panel.getByRole("radio", { name: "Changes" }).click();
  await expect(
    panel.getByRole("button", { name: "Ask for changes" }),
  ).toBeDisabled();
  await panel.getByRole("radio", { name: "Reject" }).click();
  await expect(panel.getByRole("radio", { name: "Spam" })).toBeVisible();
  await panel.getByRole("radio", { name: "Approve" }).click();
  await expect(
    panel.getByRole("button", { name: "Fix and approve" }),
  ).toBeDisabled();
  // Now playing takes the sidebar back; the open submission waits.
  await button.click();
  await expect(panel).toHaveCount(0);
  await button.click();
  await expect(panel.getByRole("heading", { name: "Come & Go" })).toBeVisible();
  const opens = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) =>
            entry.command === "parse_lyric_file" &&
            entry.args.filename === "review.ttml",
        ).length,
    );
  const opened = await opens();
  await panel.getByRole("button", { name: "Open in editor" }).click();
  await expect(
    page.getByRole("region", { name: "TTML Creator" }),
  ).toBeVisible();
  await expect.poll(opens).toBeGreaterThan(opened);
  await expect(panel).toBeVisible();
  const creatorLine = page.locator(".ttml-line:not(.empty)").first();
  await creatorLine.click({ button: "right" });
  await page.getByText("Comment on line…", { exact: true }).click();
  const decisionNote = panel.getByRole("textbox", { name: "Decision note" });
  await expect(decisionNote).toHaveValue(/^(\d+:\d\d\.\d+(, )?)* ?".+"\n$/);
  await decisionNote.fill("");
  await page.getByTitle("Lyrics", { exact: true }).click();
  const quoted = page.locator(".lyric-line[data-review-line]").first();
  await quoted.locator(".lyric-word-group").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Comment on word…" }).click();
  const note = panel.getByRole("textbox", { name: "Decision note" });
  await expect(note).toHaveValue(/^\d+:\d\d\.\d+(, \d+:\d\d\.\d+)* "\S+"\n$/);
  await expect(note).toBeFocused();
  await quoted.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Comment on line…" }).click();
  await expect(note).toHaveValue(/"\n\d+:\d\d\.\d+(, \d+:\d\d\.\d+)* ".+"\n$/);
  await note.fill("");
  await panel.getByRole("radio", { name: "Minor fixes" }).click();
  await panel.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    page.getByText("Approved Come & Go.", { exact: true }),
  ).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Review submissions/ }),
  ).toHaveAttribute("aria-pressed", "false");
  const approved = await page.evaluate(() =>
    (window as any).__reviewCalls.find((call: any) =>
      call.path.endsWith("/approve"),
    ),
  );
  expect(approved).toMatchObject({
    method: "post",
    path: "/v1/submissions/0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44/approve",
    body: { grade: 2 },
  });
  await page.getByRole("button", { name: /^Review submissions/ }).click();
  await expect(panel).toContainText("Nothing waiting here.");
});

test("approving the submission open in the TTML Creator brings back Submit", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "reviewer" };
    const submission = {
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_id: "1b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_title: "Come & Go",
      kind: "new",
      head_revision_id: "2b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      submitter_id: "u2",
      submitter_name: "newcomer",
      submitter_tier: 1,
      status: "pending",
      proposed_links: [
        { platform: "spotify", external_id: "0123456789abcdefghijkl" },
      ],
      major_rewrite: false,
      light_review: false,
      priority: true,
      submitted_at: new Date().toISOString(),
      head_score: 0,
      head_votes: 0,
    };
    host.__lyssnaReview = (args: any) => {
      if (args.path.startsWith("/v1/queue"))
        return args.path.includes("priority") && !host.__decided
          ? [submission]
          : [];
      if (args.path.endsWith("/approve")) host.__decided = true;
      if (args.path.endsWith("/review-lock")) return { lock: null };
      if (args.path.endsWith("/comments")) return [];
      if (args.path.endsWith("/ttml")) return "<tt></tt>";
      if (args.method === "get" && args.path.startsWith("/v1/submissions/"))
        return submission;
      return { ...submission, status: "approved" };
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  await page.getByRole("button", { name: /^Review submissions/ }).click();
  const panel = page.getByRole("region", { name: "Review" });
  await panel.getByRole("button", { name: /Come & Go/ }).click();
  await page.evaluate(() => {
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          {
            text: "submitted line",
            start_ms: 1000,
            end_ms: 2400,
            words: [
              { text: "submitted ", start_ms: 1000, end_ms: 1600 },
              { text: "line", start_ms: 1600, end_ms: 2400 },
            ],
            romanization: "",
            translation: "",
            background: false,
            opposite: false,
          },
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
  await panel.getByRole("button", { name: "Open in editor" }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const submit = creator.locator("button", { hasText: "Submit to Lyssna" });
  await expect(creator).toBeVisible();
  await expect(submit).toHaveCount(0);
  await panel.getByRole("radio", { name: "Approve" }).click();
  await panel.getByRole("radio", { name: "Minor fixes" }).click();
  await panel.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    page.getByText("Approved Come & Go.", { exact: true }),
  ).toBeVisible();
  await expect(submit).toBeVisible();
});

test("opening a submission shows Lyssna's stored singer colours over its own", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "reviewer" };
    host.__voiceColors = {
      ren: { name: "Ren", color: "#ff4455", source: "reviewer" },
      mira: { name: "Mira", color: "#3366ff", source: "upload" },
    };
    const submission = {
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_id: "1b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_title: "Come & Go",
      kind: "new",
      head_revision_id: "2b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      submitter_id: "u2",
      submitter_name: "newcomer",
      submitter_tier: 1,
      status: "pending",
      proposed_links: [
        { platform: "spotify", external_id: "0123456789abcdefghijkl" },
      ],
      major_rewrite: false,
      light_review: false,
      priority: true,
      submitted_at: new Date().toISOString(),
      head_score: 0,
      head_votes: 0,
    };
    host.__lyssnaReview = (args: any) => {
      if (args.path.startsWith("/v1/queue"))
        return args.path.includes("priority") && !host.__decided
          ? [submission]
          : [];
      if (args.path.endsWith("/approve")) host.__decided = true;
      if (args.path.endsWith("/review-lock")) return { lock: null };
      if (args.path.endsWith("/comments")) return [];
      if (args.method === "put" && args.path.endsWith("/ttml")) {
        host.__savedTtml = args.body.ttml;
        return { ...submission, head_revision_id: "saved" };
      }
      if (args.path.endsWith("/ttml")) return "<tt></tt>";
      if (args.method === "get" && args.path.startsWith("/v1/submissions/"))
        return submission;
      return { ...submission, status: "approved" };
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  await page.getByRole("button", { name: /^Review submissions/ }).click();
  const panel = page.getByRole("region", { name: "Review" });
  await panel.getByRole("button", { name: /Come & Go/ }).click();
  await page.evaluate(() => {
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          {
            text: "submitted line",
            section: "Verse",
            section_singer: "Ren, Mira & Aiko",
            voice_colors: { Ren: "#6ab8ff", Aiko: "#ffda68" },
            start_ms: 1000,
            end_ms: 2400,
            words: [
              { text: "submitted ", start_ms: 1000, end_ms: 1600 },
              { text: "line", start_ms: 1600, end_ms: 2400 },
            ],
            romanization: "",
            translation: "",
            background: false,
            opposite: false,
          },
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
  await panel.getByRole("button", { name: "Open in editor" }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const submit = creator.locator("button", { hasText: "Submit to Lyssna" });
  await expect(creator).toBeVisible();
  await expect(submit).toHaveCount(0);
  const voices = creator.locator(".ttml-part").first().locator(".ttml-voice");
  await expect(voices.nth(0)).toHaveCSS("color", "rgb(255, 68, 85)");
  await expect(voices.nth(1)).toHaveCSS("color", "rgb(51, 102, 255)");
  await expect(voices.nth(2)).toHaveCSS("color", "rgb(255, 218, 104)");
  // The colours are a fix to the submission, so they can be sent with it.
  await panel.getByRole("radio", { name: "Approve" }).click();
  await panel.getByRole("button", { name: "Fix and approve" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__savedTtml ?? "",
      ),
    )
    .toMatch(
      /name="Ren" color="#ff4455".*name="Mira" color="#3366ff".*name="Aiko" color="#ffda68"/s,
    );
});

test("review history filters decisions and opens older comments at their timestamps", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "reviewer" };
    const item = {
      id: "history-song",
      song_id: "history-lyrics",
      song_title: "Older song",
      kind: "new",
      status: "changes_requested",
      submitted_at: new Date(Date.now() - 7200_000).toISOString(),
      decided_at: new Date(Date.now() - 3600_000).toISOString(),
      submitter_id: "u2",
      submitter_name: "singer",
      submitter_tier: 1,
      decided_by: "u1",
      proposed_links: [
        { platform: "spotify", external_id: "1234567890abcdefghijkl" },
      ],
    };
    host.__lyssnaReview = ({ path }: { path: string }) => {
      if (path.startsWith("/v1/queue")) return [];
      if (path.endsWith("&offset=0"))
        return [
          {
            ...item,
            id: "self-approved",
            song_title: "Self approved",
            status: "approved",
            decided_by: "u2",
          },
          {
            ...item,
            id: "instrumental",
            song_title: "Instrumental song",
            status: "approved",
            instrumental: true,
          },
          ...Array.from({ length: 98 }, (_, index) => ({
            ...item,
            id: `pending-${index}`,
            status: "pending",
          })),
        ];
      if (path.endsWith("&offset=100")) return [item];
      if (path.endsWith("/comments"))
        return [
          {
            id: "older-comment",
            author_name: "reviewer",
            body: "Check 1:02.003 here.",
          },
        ];
      if (path.endsWith("/history-song")) return item;
      return null;
    };
  });
  await startClient(page);
  await page.getByRole("button", { name: /^Review submissions/ }).click();
  const panel = page.getByRole("region", { name: "Review" });
  await expect(panel.getByRole("tab")).toHaveText([
    "Priority",
    "Backlog",
    "History",
  ]);
  await panel.getByRole("tab", { name: "History" }).click();
  const older = panel.getByRole("button", {
    name: /Changes requested · 1h ago/,
  });
  await expect(older).toBeVisible();
  await expect(panel.getByText("Self approved", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    panel.getByText("Instrumental song", { exact: true }),
  ).toHaveCount(0);
  await panel.getByRole("checkbox", { name: "Ignore self-approved" }).uncheck();
  await panel.getByRole("checkbox", { name: "Ignore instrumentals" }).uncheck();
  await expect(panel.getByText("Self approved", { exact: true })).toBeVisible();
  await expect(
    panel.getByText("Instrumental song", { exact: true }),
  ).toBeVisible();
  await older.click();
  await panel.getByRole("button", { name: "1:02.003", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({
      command: "play",
      uri: "spotify:track:1234567890abcdefghijkl",
      positionMs: 62003,
    });
  await panel.getByRole("button", { name: "Back to the queue" }).click();
  await expect(panel.getByRole("tab", { name: "History" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(older).toBeVisible();
});

test("instrumental submissions review without lyrics and long titles stay in the panel", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { role: "reviewer" };
    const submission = {
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c45",
      song_id: "1b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c45",
      song_title:
        "aren't the stars so pretty tonight? (an unusually long instrumental title)",
      kind: "new",
      instrumental: true,
      submitter_id: "u2",
      submitter_name: "rain",
      submitter_tier: 3,
      status: "pending",
      proposed_links: [
        { platform: "spotify", external_id: "0123456789abcdefghijkl" },
      ],
      major_rewrite: false,
      light_review: false,
      priority: true,
      submitted_at: new Date(Date.now() - 3600_000).toISOString(),
      head_score: 0,
      head_votes: 0,
    };
    host.__lyssnaReview = (args: any) => {
      if (args.path.startsWith("/v1/queue"))
        return args.path.includes("priority") ? [submission] : [];
      if (args.path.endsWith("/comments")) return [];
      if (args.method === "get") return submission;
      return { ...submission, status: "approved" };
    };
  });
  await startClient(page);
  await playLyricTrack(page);
  await page
    .getByRole("button", { name: "Review submissions, 1 waiting" })
    .click();
  const panel = page.getByRole("region", { name: "Review" });
  await expect(panel).toContainText("Instrumental · @rain · Tier 3");
  await panel.locator(".review-list button").first().click();
  await expect(panel).toContainText("Marked instrumental by @rain");
  await expect(panel).toContainText("No lyrics sent.");
  await expect(
    panel.getByRole("button", { name: "Open in editor" }),
  ).toHaveCount(0);
  await expect(panel.getByRole("radio", { name: "Clean" })).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Fix and approve" }),
  ).toBeHidden();
  await expect(
    panel.getByRole("button", { name: "Approve as instrumental" }),
  ).toBeVisible();
  const fits = await panel.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [
      ...element.querySelectorAll(".review-head button, .review-reply button"),
    ].every((button) => button.getBoundingClientRect().right <= box.right);
  });
  expect(fits).toBe(true);
  await panel.screenshot({ path: "test-results/review-instrumental.png" });
});

test("TTML Creator draws only the lines near the view in a long draft", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByRole("button", { name: "Edit as text" }).click();
  await creator
    .getByLabel("Lyrics text")
    .fill(
      Array.from(
        { length: 300 },
        (_, index) => `line ${index + 1} goes here`,
      ).join("\n"),
    );
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(
    creator.locator('.ttml-line[data-line="0"] .ttml-word'),
  ).toHaveText(["line", "1", "goes", "here"]);
  await expect(creator.locator(".ttml-line-slot").first()).toBeAttached();
  expect(await creator.locator(".ttml-line").count()).toBeLessThan(100);
  await creator.locator(".ttml-lines").evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(
    creator.locator('.ttml-line[data-line="299"] .ttml-word'),
  ).toHaveText(["line", "300", "goes", "here"]);
  await expect(
    creator.locator('.ttml-line-slot[data-line="10"]'),
  ).toBeAttached();
  // Lines still draw as they come into view after another text edit.
  await creator.getByRole("button", { name: "Edit as text" }).click();
  await creator.getByRole("button", { name: "Done" }).click();
  await creator.locator(".ttml-lines").evaluate((list) => {
    list.scrollTop = list.scrollHeight / 2;
  });
  await expect(
    creator.locator('.ttml-line[data-line="150"] .ttml-word'),
  ).toHaveText(["line", "151", "goes", "here"]);
});

test("TTML Creator times words on the playing song, slows it and saves TTML", async ({
  page,
}) => {
  // Taps here land exactly where they should, so no early starts.
  await page.addInitScript(() =>
    localStorage.setItem("lyssna.ttml-predict-after-pause", "0"),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  const bar = page.locator(".player-extras");
  await expect(bar.getByTitle("TTML Creator", { exact: true })).toHaveCount(0);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator).toContainText("Come & Go (with Marshmello)");
  const card = creator.locator(".ttml-card").first();
  await expect(card.locator(".ttml-word")).toHaveText(
    "I am just a lyric line number 1".split(" "),
  );
  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  const help = page.getByRole("dialog", { name: "TTML Creator settings" });
  await help.getByRole("tab", { name: "Controls" }).click();
  for (const text of [
    "Split a word into syllables",
    "Start word",
    "Replay from a word",
    "Add a line below",
    "F2",
  ])
    await expect(help).toContainText(text);
  await help.getByRole("button", { name: "Close settings" }).click();
  await expect(help).toHaveCount(0);
  const firstLine = creator.locator(".ttml-line").first();
  await expect(firstLine.locator(".ttml-line-side")).toHaveText(
    /00:10\.000\s*00:13\.000/,
  );
  // A line-synced line keeps its line's time; its words have none of their own.
  await expect(firstLine.locator(".ttml-unit .ttml-pill").first()).toHaveText(
    "--:--.---",
  );
  await card
    .getByRole("button", { name: "am", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Word actions" })
    .getByRole("menuitem", { name: "Join to the word before" })
    .click();
  await card.getByRole("button", { name: "lyric", exact: true }).click();
  await page.keyboard.press("F2");
  const wordField = creator.getByLabel("Selected word", { exact: true });
  await expect(wordField).toBeFocused();
  await expect(wordField).toHaveValue("lyric");
  await wordField.fill("song");
  await wordField.press("Enter");
  await expect(wordField).not.toBeFocused();
  await expect(card.locator(".ttml-word").nth(4)).toHaveText("song");
  const translation = creator.getByLabel("Translation of line 1");
  await translation.fill("Hola");
  await translation.press("Enter");
  await expect(translation).toHaveValue("Hola");
  await creator.getByRole("button", { name: "Edit as text" }).click();
  await expect(creator.getByLabel("Lyrics text")).toHaveValue(
    /^I\|am just a song line number 1\nI am just a lyric line number 2\n/,
  );
  await creator.getByLabel("Lyrics text").fill("Hello wor|ld\n(ooh)");
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(creator.locator(".ttml-word")).toHaveText([
    "Hello",
    "wor",
    "ld",
    "ooh",
  ]);

  const at = (progress_ms: number, is_playing = false) =>
    page.evaluate(
      ([progress_ms, is_playing]) => {
        (window as any).__clientTest.emit({
          type: "playback",
          changed: false,
          observed_at: Date.now(),
          playback: {
            is_playing,
            progress_ms,
            shuffle_state: false,
            repeat_state: "off",
            device: {
              name: "Lyssna (test)",
              id: "local-device",
              is_active: true,
            },
            item: {
              id: "0123456789abcdefghijkl",
              uri: "spotify:track:0123456789abcdefghijkl",
              name: "Come & Go (with Marshmello)",
              artists: [
                { id: "a", name: "Juice WRLD" },
                { id: "b", name: "Marshmello" },
              ],
              album: {
                id: "0123456789abcdefghijkl",
                name: "Album",
                images: [],
              },
              duration_ms: 180000,
            },
          },
        });
      },
      [progress_ms, is_playing] as const,
    );
  const taps: [number, string][] = [
    [3000, "f"],
    [3500, "g"],
    [4000, "g"],
    [4500, "h"],
    [4600, "f"],
    [5000, "h"],
  ];
  for (const [time, key] of taps) {
    await at(time);
    await expect(creator.locator(".ttml-time")).toHaveText(
      `00:0${Math.floor(time / 1000)}.${String(time % 1000).padStart(3, "0")}`,
    );
    await page.keyboard.press(key);
  }
  await expect(creator.locator(".ttml-progress")).toHaveText("4/4 timed");
  await page.keyboard.press("Control+z");
  await expect(creator.locator(".ttml-progress")).toHaveText("3/4 timed");
  await page.keyboard.press("Control+y");
  await expect(creator.locator(".ttml-progress")).toHaveText("4/4 timed");
  const live = creator.locator(".ttml-unit.live .ttml-word");
  await at(3510);
  await expect(live).toHaveText("wor");
  await at(3490);
  await expect(live).toHaveText("wor");
  await at(3000);
  await expect(live).toHaveText("Hello");

  // A picked word is the one F times, even when the tap lands while the
  // line before is still being sung.
  const lineSides = creator.locator(".ttml-line .ttml-line-side");
  await creator.getByRole("button", { name: "ooh", exact: true }).click();
  await at(4400);
  await expect(creator.locator(".ttml-time")).toHaveText("00:04.400");
  await page.keyboard.press("f");
  await expect(lineSides.nth(1)).toHaveText(/00:04\.400\s*00:05\.000/);
  await expect(lineSides.nth(0)).toHaveText(/00:03\.000\s*00:04\.500/);
  await page.keyboard.press("Control+z");
  await expect(lineSides.nth(1)).toHaveText(/00:04\.600\s*00:05\.000/);
  // Under load a position sent right after the undo is sometimes missed,
  // so send it again until the line follows.
  await expect(async () => {
    await at(3000);
    await expect(live).toHaveText("Hello", { timeout: 1000 });
  }).toPass();

  const liveUnit = creator.locator(".ttml-unit.live");
  await expect(liveUnit).toHaveCSS("animation-name", "none");
  await expect(live).toHaveCSS("color", "rgb(163, 246, 191)");
  await expect(creator.getByLabel("Playback line")).toHaveCount(1);
  await openSettings(page, "Tools");
  const legacyAnimations = page.getByRole("switch", {
    name: "Legacy word animations",
  });
  await expect(legacyAnimations).not.toBeChecked();
  await legacyAnimations.check();
  await expect(liveUnit).toHaveCSS("animation-name", "ttml-burst");
  await legacyAnimations.uncheck();
  await expect(liveUnit).toHaveCSS("animation-name", "none");
  await page.getByRole("button", { name: "Close settings" }).click();

  const last = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .at(-1)?.args,
      command,
    );
  const speed = page
    .locator(".creator-speed-slot")
    .getByRole("slider", { name: "Playback speed" });
  await speed.fill("0.5");
  await expect.poll(() => last("playback_speed")).toEqual({ percent: 50 });
  await expect(speed).toHaveValue("0.5");
  await expect(page.locator(".creator-speed output")).toHaveText("0.50×");
  await speed.fill("1.25");
  await expect.poll(() => last("playback_speed")).toEqual({ percent: 125 });
  await speed.blur();

  const requests = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request),
    );
  expect(await requests()).toContainEqual({
    command: "repeat",
    repeat: "track",
  });
  const before = (await requests()).length;
  await at(179_000, true);
  await expect(creator.locator(".ttml-time")).toContainText("02:59");
  await at(400, true);
  await expect
    .poll(async () => (await requests()).slice(before))
    .toEqual([{ command: "pause" }, { command: "seek", positionMs: 179_800 }]);

  await page.keyboard.press("'");
  await expect.poll(() => last("playback_speed")).toEqual({ percent: 100 });
  for (const [key, positionMs] of [
    ["r", 4000],
    ["r", 3500],
    ["y", 4000],
  ] as const) {
    await page.keyboard.press(key);
    await expect
      .poll(async () => (await requests()).at(-1))
      .toEqual({ command: "seek", positionMs });
  }
  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  const keys = page.getByRole("dialog", { name: "TTML Creator settings" });
  await keys.getByRole("tab", { name: "Controls" }).click();
  await keys.getByRole("button", { name: "Jump to previous word key" }).click();
  await page.keyboard.press("q");
  await expect(
    keys.getByRole("button", { name: "Jump to previous word key" }),
  ).toHaveText("Q");
  await keys.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("q");
  await expect
    .poll(async () => (await requests()).at(-1))
    .toEqual({ command: "seek", positionMs: 3500 });

  await creator.getByTitle("Metadata").click();
  const metadata = page.getByRole("dialog", { name: "Song metadata" });
  await expect(metadata.getByLabel("Song title", { exact: true })).toHaveValue(
    "Come & Go (with Marshmello)",
  );
  for (const field of ["ISRC", "Your GitHub username"]) {
    await metadata.getByRole("button", { name: "Add field" }).click();
    await metadata.getByRole("menuitem", { name: field }).click();
  }
  await metadata.getByLabel("ISRC", { exact: true }).fill("bad");
  await expect(metadata.getByRole("alert")).toContainText("12 characters");
  await metadata.getByLabel("ISRC", { exact: true }).fill("USUM71703861");
  await expect(metadata.getByRole("alert")).toHaveCount(0);
  await metadata
    .getByLabel("Your GitHub username", { exact: true })
    .fill("someone");
  await metadata.getByRole("button", { name: "Close metadata" }).click();
  await expect(metadata).toHaveCount(0);

  await creator.getByRole("button", { name: "Submit to Lyssna" }).click();
  await expect(
    page.getByText(
      "Come & Go (with Marshmello) is waiting for review on Lyssna.",
    ),
  ).toBeVisible();
  const submitted = await last("lyssna_submit");
  expect(submitted.track.id).toBe("0123456789abcdefghijkl");
  expect(submitted.ttml).toContain(
    '<amll:meta key="isrc" value="USUM71703861"/>',
  );

  await creator.getByRole("button", { name: "Use for this song" }).click();
  const saved = await last("import_lyrics");
  expect(saved.contents).toContain(
    '<amll:meta key="isrc" value="USUM71703861"/>',
  );
  expect(saved.contents).toContain(
    '<amll:meta key="album" value="Album"/><amll:meta key="spotifyId" value="0123456789abcdefghijkl"/>',
  );
  expect(saved.contents).toContain(
    '<amll:meta key="ttmlAuthorGithubLogin" value="someone"/>',
  );
  expect(saved).toMatchObject({
    filename: "Come & Go (with Marshmello) - Juice WRLD, Marshmello.ttml",
    mode: "persistent",
  });
  expect(saved.contents).toContain(
    '<span begin="00:03.000" end="00:03.500">Hello</span> <span begin="00:03.500" end="00:04.000">wor</span><span begin="00:04.000" end="00:04.500">ld</span>',
  );
  expect(saved.contents).toContain(
    '<span ttm:role="x-bg" begin="00:04.600" end="00:05.000"><span begin="00:04.600" end="00:05.000">ooh</span></span>',
  );

  await bar.getByTitle("Lyrics", { exact: true }).click();
  await expect(creator).toHaveCount(0);
  expect((await requests()).at(-1)).toEqual({
    command: "repeat",
    repeat: "off",
  });
  await expect.poll(() => last("playback_speed")).toEqual({ percent: 100 });
  // The draft just worked on stands in for the song's lyrics.
  const banner = page.locator(".ttml-draft-banner");
  await expect(banner).toContainText("Showing your TTML draft");
  await expect(page.getByText("ooh", { exact: true })).toBeVisible();
  const lyricsPage = page.locator(".lyrics-page");
  const [bannerBox, pageBox] = await Promise.all([
    banner.boundingBox(),
    lyricsPage.boundingBox(),
  ]);
  expect(bannerBox!.y).toBeGreaterThan(pageBox!.y + pageBox!.height / 2);
  const reviewer = banner.getByRole("button", { name: "Reviewer mode" });
  await expect(reviewer).toHaveAttribute("aria-pressed", "false");
  await reviewer.click();
  await expect(reviewer).toHaveAttribute("aria-pressed", "true");
  await banner.getByRole("button", { name: "Original lyrics" }).click();
  await expect(banner).toHaveCount(0);
});

test("TTML Creator checks formatting before submitting", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__lyssnaAccount = { id: "me", role: "moderator" };
    const text = "I am just a lyric line number 1";
    (window as any).__formatCheck = (args: any) => {
      const flagged = new RegExp(`${text}(?!\\d)`).test(args.ttml);
      const start = text.indexOf("lyric");
      return {
        passed: !flagged,
        enforced: true,
        lines: [{ index: 0, begin_ms: 10000, text, spans: [], background: [] }],
        issues: flagged
          ? [
              {
                id: "split-1",
                rule: "syllable_split",
                category: "syllables",
                severity: "warning",
                disputable: true,
                disputed: false,
                line: 0,
                start,
                end: start + 5,
                spans: [4, 5],
                background: false,
                text: "lyric",
                message: "Check the split in lyric",
                suggestion: null,
                split: {
                  action: "recut",
                  current: ["l", "yric"],
                  suggested: ["ly", "ric"],
                },
              },
              {
                id: "spelling-1",
                rule: "spelling",
                category: "spelling",
                severity: "error",
                disputable: true,
                line: 0,
                start,
                end: start + 5,
                spans: null,
                background: false,
                text: "lyric",
                message: "“lyric” isn't in the word list.",
                suggestion: "lyrical",
                alternatives: [],
                word: "lyric",
                disputed: false,
              },
            ]
          : [],
        skipped: [],
        needs_version: false,
        content_version: {
          used: "explicit",
          detected: "explicit",
          source: "spotify",
          override: false,
        },
        capitalisation: (window as any).__style ?? {
          style: "normal",
          source: "default",
          title: null,
        },
        spelling: (window as any).__spelling ?? {
          region: "american",
          source: "default",
          artist: null,
          country: null,
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const check = creator.locator(".format-check > button");
  await expect(check.locator(".format-count")).toHaveText("1");
  await expect(
    creator.getByRole("button", { name: "Submit to Lyssna" }),
  ).toBeDisabled();
  await check.click();
  const panel = page.getByRole("dialog", { name: "Formatting check" });
  await expect(panel).toContainText(
    "1 formatting problem to fix or mark as right before submitting",
  );
  await expect(panel.getByRole("button", { name: "All (2)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panel.getByRole("button", { name: "Warnings (1)" }).click();
  await panel.getByText("Check the split in lyric").click();
  await expect(
    panel.getByRole("button", { name: "Use ly/ric" }),
  ).toBeDisabled();
  await expect(panel.getByText("“lyric” isn't in the word list.")).toHaveCount(
    0,
  );
  await panel.getByRole("button", { name: "Errors (1)" }).click();
  await panel.getByText("“lyric” isn't in the word list.").click();
  await expect(panel.locator(".format-context mark")).toHaveText("lyric");
  await expect(panel).toContainText("Censoring follows the explicit version");
  await expect(panel).toContainText("Capitalisation: Sentence case");
  await expect(panel).toContainText("Spelling: American English");
  await expect(
    panel.getByRole("group", { name: "This song's capitalisation" }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__clientTest.reviewCalls = [];
    (window as any).__lyssnaReview = (args: any) => {
      (window as any).__clientTest.reviewCalls.push(args);
      if (args.path.includes("album-styles"))
        return args.method === "put"
          ? {
              id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
              spotify_album_id: args.body.spotify_album_id,
              album: args.body.album,
              artist: args.body.artist,
              style: args.body.style,
            }
          : {};
      if (args.body.region)
        (window as any).__spelling = {
          region: args.body.region,
          source: "artist",
          artist: "Juice WRLD",
          country: null,
        };
      else
        (window as any).__style = {
          style: args.body.style,
          source: "song",
          title: null,
        };
      return {};
    };
  });
  const spelling = panel.getByRole("group", { name: "Juice WRLD's spelling" });
  await spelling.getByRole("button", { name: "UK", exact: true }).click();
  await expect(panel).toContainText("Spelling: British English");
  await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Lyssna",
        synced: true,
        instrumental: false,
        song_id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0",
        lines: [],
      },
    });
  }, "spotify:track:0123456789abcdefghijkl");
  const style = panel.getByRole("group", {
    name: "This song's capitalisation",
  });
  await style.getByRole("button", { name: "aa", exact: true }).click();
  await expect(panel).toContainText("Capitalisation: lowercase");
  await expect(panel).toContainText("Album: No override");
  const album = panel.getByRole("group", {
    name: "This album's capitalisation",
  });
  await album.getByRole("button", { name: "AA", exact: true }).click();
  await expect(panel).toContainText("Album: UPPERCASE");
  await album.getByRole("button", { name: "Clear album override" }).click();
  await expect(panel).toContainText("Album: No override");
  expect(
    await page.evaluate(() => (window as any).__clientTest.reviewCalls),
  ).toEqual([
    {
      method: "put",
      path: "/v1/admin/format-check/spelling-regions",
      body: { artist: "Juice WRLD", region: "british" },
    },
    {
      method: "put",
      path: "/v1/admin/format-check/styles",
      body: {
        song_id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0",
        style: "lowercase",
      },
    },
    {
      method: "put",
      path: "/v1/admin/format-check/album-styles",
      body: {
        spotify_album_id: "0123456789abcdefghijkl",
        style: "uppercase",
        album: "Album",
        artist: "Juice WRLD",
      },
    },
    {
      method: "delete",
      path: "/v1/admin/format-check/album-styles/9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    },
  ]);
  await panel.screenshot({ path: test.info().outputPath("format-panel.png") });
  await check.screenshot({ path: test.info().outputPath("format-button.png") });
  await panel.getByRole("button", { name: "Use lyrical" }).click();
  await expect(
    creator.locator(".ttml-card").first().locator(".ttml-word"),
  ).toHaveText("I am just a lyrical line number 1".split(" "));
  await expect(check.locator(".format-ok")).toBeVisible();
  await expect(
    creator.getByRole("button", { name: "Submit to Lyssna" }),
  ).toBeEnabled();
});

test("TTML Creator lets a song through the check while it isn't enforced", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const texts = [1, 2].map((n) => `I am just a lyric line number ${n}`);
    const start = texts[0].indexOf("lyric");
    (window as any).__formatCheck = (args: any) => {
      const disputed = (args.format?.disputes ?? []).some(
        (d: any) => d.rule === "spelling" && d.word === "lyric",
      );
      return {
        passed: disputed,
        enforced: false,
        lines: texts.map((text, index) => ({
          index,
          begin_ms: 10000 + index * 3000,
          text,
          spans: [],
          background: [],
        })),
        issues: texts.map((_, line) => ({
          id: `spelling-${line}`,
          rule: "spelling",
          category: "spelling",
          severity: "error",
          disputable: true,
          line,
          start,
          end: start + 5,
          spans: null,
          background: false,
          text: "lyric",
          message: "“lyric” isn't in the word list.",
          suggestion: null,
          alternatives: [],
          word: "lyric",
          disputed,
        })),
        skipped: [],
        needs_version: false,
        content_version: {
          used: "explicit",
          detected: "explicit",
          source: "spotify",
          override: false,
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const check = creator.locator(".format-check > button");
  await expect(check.locator(".format-count")).toHaveText("2");
  await expect(
    creator.getByRole("button", { name: "Submit anyway" }),
  ).toBeEnabled();
  await check.click();
  const panel = page.getByRole("dialog", { name: "Formatting check" });
  await expect(panel).toContainText(
    "the problems go to the reviewer as they are",
  );
  const flags = panel.locator(".format-issue");
  await flags.first().locator("summary").click();
  await flags
    .first()
    .getByRole("button", { name: "This is right as written" })
    .click();
  await flags.first().locator("textarea").fill("A gaming word");
  await flags
    .first()
    .getByRole("button", { name: "Mark all 2 as right" })
    .click();
  await flags.nth(1).locator("summary").click();
  await expect(panel.locator(".format-disputed")).toHaveCount(2);
  await expect(panel.locator(".format-disputed").first()).toContainText(
    "Marked as right in all 2 places in the song. A reviewer checks it when you submit.",
  );
  await expect(check.locator(".format-ok")).toBeVisible();
  const last = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .at(-1)?.args,
      command,
    );
  const disputes = [{ rule: "spelling", word: "lyric", note: "A gaming word" }];
  expect((await last("lyssna_format_check")).format.disputes).toEqual(disputes);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("lyssna.ttml-format-disputes") ?? "[]"),
    ),
  ).toEqual([
    [
      "spotify:track:0123456789abcdefghijkl",
      {
        "word:spelling:lyric": {
          dispute: disputes[0],
          line: 0,
          text: "lyric",
        },
      },
    ],
  ]);
  await page.keyboard.press("Escape");
  await creator.getByRole("button", { name: "Submit to Lyssna" }).click();
  await expect
    .poll(async () => (await last("lyssna_submit"))?.format.disputes)
    .toEqual(disputes);
  await check.click();
  await flags.nth(1).locator("summary").click();
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect(panel.locator(".format-disputed")).toHaveCount(0);
  await expect(check.locator(".format-count")).toHaveText("2");
});

test("TTML Creator keeps a held word lit under the next one", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "held.qrc",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "[10000,2000]you, (10000,1500)and (11000,200)die(11200,800)",
    ),
  });
  await expect(
    creator.getByRole("button", { name: "you,", exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "native_position",
      uri: "spotify:track:0123456789abcdefghijkl",
      position_ms: 11100,
    }),
  );
  await expect(creator.locator(".ttml-unit.live .ttml-word")).toHaveText([
    "you,",
    "and",
  ]);
});

test("TTML Creator jumps to a problem while the song plays", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const text = "I am just a lyric line number 28";
    (window as any).__formatCheck = () => ({
      passed: false,
      enforced: false,
      lines: [{ index: 27, begin_ms: 91000, text, spans: [], background: [] }],
      issues: [
        {
          id: "spelling-28",
          rule: "spelling",
          category: "spelling",
          severity: "error",
          disputable: true,
          line: 27,
          start: text.indexOf("lyric"),
          end: text.indexOf("lyric") + 5,
          spans: null,
          background: false,
          text: "lyric",
          message: "“lyric” isn't in the word list.",
          suggestion: null,
          alternatives: [],
          word: "lyric",
          disputed: false,
        },
      ],
      skipped: [],
      needs_version: false,
      content_version: {
        used: "explicit",
        detected: "explicit",
        source: "spotify",
        override: false,
      },
    });
  });
  await startClient(page);
  await playLyricTrack(page);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const check = creator.locator(".format-check > button");
  await expect(check.locator(".format-count")).toHaveText("1");
  await check.click();
  const panel = page.getByRole("dialog", { name: "Formatting check" });
  await expect(panel.locator(".format-foot")).toHaveText(
    "Uses Lyssna's formatting rules.",
  );
  await panel.getByText("“lyric” isn't in the word list.").click();
  await panel.getByRole("button", { name: "Go to line" }).click();
  const target = creator.locator('[data-line="27"]');
  await expect(target).toBeInViewport();
  for (const position_ms of [13000, 16000, 19000]) {
    await page.evaluate(
      (position_ms) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri: "spotify:track:0123456789abcdefghijkl",
          position_ms,
        }),
      position_ms,
    );
    await page.waitForTimeout(400);
  }
  await expect(target).toBeInViewport();
});

test("TTML Creator marks an explicit song's version for the check", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__versions = [] as (string | undefined)[];
    host.__formatCheck = (args: any) => {
      const chosen = args.format?.contentVersion;
      host.__versions.push(chosen);
      return {
        passed: !!chosen,
        enforced: false,
        lines: [],
        issues: [],
        skipped: [],
        needs_version: !chosen,
        content_version: {
          used: chosen ?? null,
          detected: null,
          source: chosen ? "user" : "none",
          override: !!chosen,
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".format-check .format-ok")).toBeVisible({
    timeout: 15000,
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__versions))
    .toEqual([undefined, "explicit"]);
  await creator.locator(".format-check > button").click();
  const panel = page.getByRole("dialog", { name: "Formatting check" });
  await expect(panel).toContainText("Censoring follows the explicit version");
  await panel.getByRole("button", { name: "Clean", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__versions.at(-1)))
    .toBe("clean");
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as any).__versions.at(-1))).toBe(
    "clean",
  );

  // The choice belongs to the song, so reopening the creator keeps it.
  await creator.locator(".format-check > button").click();
  await expect(panel).toBeHidden();
  const toggle = page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true });
  await toggle.click();
  await expect(creator).toBeHidden();
  await page.evaluate(() => ((window as any).__versions = []));
  await toggle.click();
  await expect(creator.locator(".format-check .format-ok")).toBeVisible({
    timeout: 15000,
  });
  expect(
    await page.evaluate(() => [...new Set((window as any).__versions)]),
  ).toEqual(["clean"]);
});

test("TTML Creator fixes house-style text by itself", async ({ page }) => {
  await page.addInitScript(() => {
    const text = "I am just a lyric line number 1";
    (window as any).__formatCheck = (args: any) => {
      const flagged = new RegExp(`${text}(?!\\d)`).test(args.ttml);
      const start = text.indexOf("lyric");
      return {
        passed: !flagged,
        enforced: false,
        lines: [{ index: 0, begin_ms: 10000, text, spans: [], background: [] }],
        issues: flagged
          ? [
              {
                id: "regional-1",
                rule: "regional_spelling",
                category: "spelling",
                severity: "warn",
                disputable: true,
                line: 0,
                start,
                end: start + 5,
                spans: null,
                background: false,
                text: "lyric",
                message: "British English spells this “lyrick”.",
                suggestion: "lyrick",
                alternatives: [],
                word: "lyric",
                disputed: false,
              },
            ]
          : [],
        skipped: [],
        needs_version: false,
        content_version: {
          used: "explicit",
          detected: "explicit",
          source: "spotify",
          override: false,
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(
    creator.locator(".ttml-card").first().locator(".ttml-word"),
  ).toHaveText("I am just a lyrick line number 1".split(" "), {
    timeout: 15000,
  });
  await expect(
    page.getByText("Fixed 1 formatting problem for you."),
  ).toBeVisible();
  await expect(creator.locator(".format-check .format-ok")).toBeVisible({
    timeout: 15000,
  });
  // Taken back, the fix stays back when the next check asks for it again.
  await page.keyboard.press("Control+z");
  await expect(creator.locator(".format-check .format-ok")).toHaveCount(0, {
    timeout: 15000,
  });
  await page.waitForTimeout(1000);
  await expect(
    creator.locator(".ttml-card").first().locator(".ttml-word"),
  ).toHaveText("I am just a lyric line number 1".split(" "));
});

test("TTML Creator waits to fix a line until its words are typed", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const text = "I am just a lyric line number 1";
    (window as any).__formatCheck = async (args: any) => {
      while (!(window as any).__go)
        await new Promise((done) => setTimeout(done, 50));
      const flagged = new RegExp(`${text}(?!\\d)`).test(args.ttml);
      const start = text.indexOf("lyric");
      return {
        passed: !flagged,
        enforced: false,
        lines: [{ index: 0, begin_ms: 10000, text, spans: [], background: [] }],
        issues: flagged
          ? [
              {
                id: "regional-1",
                rule: "regional_spelling",
                category: "spelling",
                severity: "warn",
                disputable: true,
                line: 0,
                start,
                end: start + 5,
                spans: null,
                background: false,
                text: "lyric",
                message: "British English spells this “lyrick”.",
                suggestion: "lyrick",
                alternatives: [],
                word: "lyric",
                disputed: false,
              },
            ]
          : [],
        skipped: [],
        needs_version: false,
        content_version: {
          used: "explicit",
          detected: "explicit",
          source: "spotify",
          override: false,
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const words = creator.locator(".ttml-card").first().locator(".ttml-word");
  await creator.getByRole("textbox", { name: "Add words to line 1" }).focus();
  await page.evaluate(() => ((window as any).__go = true));
  await expect(creator.locator(".format-check")).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(words).toHaveText("I am just a lyric line number 1".split(" "));
  await creator.getByRole("textbox", { name: "Add words to line 1" }).blur();
  await expect(words).toHaveText("I am just a lyrick line number 1".split(" "));
});

test("TTML Creator runs one formatting check at a time", async ({ page }) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__checks = { active: 0, most: 0, sent: [] as string[] };
    host.__formatCheck = async (args: any) => {
      const checks = host.__checks;
      checks.active++;
      checks.most = Math.max(checks.most, checks.active);
      checks.sent.push(
        args.ttml.match(/I am [a-z ]+ line number 1(?!\d)/)?.[0],
      );
      await new Promise((done) => setTimeout(done, 2500));
      checks.active--;
      return {
        passed: true,
        enforced: false,
        lines: [],
        issues: [],
        skipped: [],
        needs_version: false,
        content_version: {
          used: "explicit",
          detected: "explicit",
          source: "spotify",
          override: false,
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  await expect
    .poll(() => page.evaluate(() => (window as any).__checks.active))
    .toBe(1);
  for (const [from, to] of [
    ["lyric", "song"],
    ["just", "only"],
  ]) {
    await card.getByRole("button", { name: from, exact: true }).click();
    await page.keyboard.press("F2");
    const field = creator.getByLabel("Selected word", { exact: true });
    await field.fill(to);
    await field.press("Enter");
    await page.waitForTimeout(1100);
  }
  await expect(creator.locator(".format-check .format-ok")).toBeVisible({
    timeout: 15000,
  });
  const checks = await page.evaluate(() => (window as any).__checks);
  expect(checks.most).toBe(1);
  expect(checks.sent.at(-1)).toBe("I am only a song line number 1");
  expect(checks.sent).not.toContain("I am just a song line number 1");
});

test("TTML Creator uploads an edit of Apple Music's sync as one", async ({
  page,
}) => {
  await page.addInitScript(
    () => ((window as any).__lyssnaAccount = { id: "me", role: "user" }),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate(
    () =>
      ((window as any).__geniusText =
        "[Verse 1]\nTest line one\n[Chorus]\nSecond line here"),
  );
  await page.evaluate(() => {
    const word = (text: string, start_ms: number) => ({
      text,
      start_ms,
      end_ms: start_ms + 400,
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "apple_music",
        synced: true,
        instrumental: false,
        apple_original: { apple_id: "1440857781", sha256: "a".repeat(64) },
        source_credit: {
          text: "Lyrics provided by Lyssna",
          url: "https://lyssna.org",
        },
        lines: [
          {
            text: "Test line one",
            start_ms: 1000,
            end_ms: 2200,
            background: false,
            opposite: false,
            words: [
              word("Test", 1000),
              word(" line", 1400),
              word(" one", 1800),
            ],
            translation: "",
            romanization: "",
          },
          {
            text: "Second line here",
            start_ms: 2400,
            end_ms: 3600,
            background: false,
            opposite: false,
            words: [
              word("Second", 2400),
              word(" line", 2800),
              word(" here", 3200),
            ],
            translation: "",
            romanization: "",
          },
        ],
      },
    });
  });
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  await creator
    .getByRole("button", { name: "Start from current lyrics" })
    .click();
  // Apple Music has no sections; Genius's arrive without a word.
  await expect(creator.locator(".ttml-part")).toHaveText(["Verse", "Chorus"]);
  await expect(
    page.getByRole("dialog", { name: "Sections from Genius" }),
  ).toHaveCount(0);
  await creator.getByRole("button", { name: "Submit to Lyssna" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "lyssna_submit")
            .at(-1)?.args.appleOriginal,
      ),
    )
    .toEqual({ apple_id: "1440857781", sha256: "a".repeat(64) });
});

test("TTML Creator closes to the lyrics after an upload goes live", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate(() => {
    (window as any).__lyssnaSubmitStatus = "approved";
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "lrclib",
        synced: true,
        instrumental: false,
        lines: [
          {
            text: "Test line one",
            start_ms: 1000,
            end_ms: 2200,
            background: false,
            opposite: false,
            words: [
              { text: "Test ", start_ms: 1000, end_ms: 1400 },
              { text: "line ", start_ms: 1400, end_ms: 1800 },
              { text: "one", start_ms: 1800, end_ms: 2200 },
            ],
            translation: "",
            romanization: "",
          },
        ],
      },
    });
  });
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  await creator
    .getByRole("button", { name: "Start from current lyrics" })
    .click();
  await creator.getByRole("button", { name: "Submit to Lyssna" }).click();
  await expect(page.getByText(/is live on Lyssna\./)).toBeVisible();
  await expect(creator).toHaveCount(0);
  await expect(page.locator(".lyrics-page")).toBeVisible();
  await expect(page.locator(".ttml-draft-banner")).toHaveCount(0);
});

test("TTML Creator Show preview opens the draft on the Lyrics page", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-extras");
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  const toggle = creator.getByRole("button", { name: "Show preview" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const tools = creator.locator(".ttml-edit-tools > button");
  await expect(tools.nth(0)).toHaveText("Show preview");
  await expect(tools.nth(1)).toHaveText("Start from current lyrics");

  await bar.getByTitle("Lyrics", { exact: true }).click();
  const banner = page.locator(".ttml-draft-banner");
  await expect(banner).toContainText("Showing your TTML draft");
  await banner.getByRole("button", { name: "Back to Creator" }).click();
  await creator.getByRole("button", { name: "Show preview" }).click();
  await expect(creator).toHaveCount(0);
  await expect(banner).toContainText("Showing your TTML draft");
});

test("TTML Creator takes plain lyrics from Genius into the text editor", async ({
  page,
}) => {
  await page.addInitScript(
    () => ((window as any).__lyssnaAccount = { id: "me", role: "user" }),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-extras");
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await creator
    .getByRole("menuitem", { name: "Lyrics from Genius", exact: true })
    .click();
  const text = creator.getByLabel("Lyrics text");
  await expect(text).toHaveValue("From Genius one\nFrom Genius two");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "genius_lyrics" && !!call.args.track?.uri,
        ),
      ),
    )
    .toBe(true);
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(creator.locator(".ttml-word").first()).toHaveText("From");
});

test("Lyrics from Genius wraps long lines inside its panel", async ({
  page,
}) => {
  await page.addInitScript(
    () => ((window as any).__lyssnaAccount = { id: "me", role: "user" }),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const words = await creator.locator(".ttml-line").evaluateAll((lines) =>
    lines.map((line) =>
      Array.from(line.querySelectorAll(".ttml-word"))
        .map((word) => word.textContent)
        .join(" "),
    ),
  );
  await page.evaluate(
    (words) =>
      ((window as any).__geniusText = [
        "[Verse]",
        words[0],
        "(Oh, need a love, now, somebody to hold me close tonight)",
        "(My heart is thinking of you every single day and night)",
        `${words[1]} and a few more words Genius has here`,
        ...words.slice(2),
      ].join("\n")),
    words,
  );
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await creator
    .getByRole("menuitem", { name: "Fix lyrics from Genius" })
    .click();
  const fixes = page.getByRole("dialog", { name: "Lyrics from Genius" });
  await expect(fixes).toContainText("missing from your draft");
  await expect(fixes).toContainText("Differs from Genius");
  expect(
    await fixes.evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
  ).toBe(true);
  await expect(fixes.getByRole("button", { name: "Keep" })).toBeInViewport({
    ratio: 1,
  });
  if (process.env.REVIEW_SHOT)
    await fixes.screenshot({ path: process.env.REVIEW_SHOT });
});

test("TTML Creator names sections from Genius without touching timings", async ({
  page,
}) => {
  test.slow();
  await page.addInitScript(
    () => ((window as any).__lyssnaAccount = { id: "me", role: "user" }),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  const read = () =>
    creator.locator(".ttml-line").evaluateAll((lines) =>
      lines.map((line) =>
        Array.from(line.querySelectorAll(".ttml-word"))
          .map((word) => word.textContent)
          .join(" "),
      ),
    );
  const words = await read();
  expect(words.length).toBeGreaterThan(1);
  const sectionDialog = page.getByRole("form", { name: "Edit song section" });
  const saveSection = async (name?: string, singers?: string) => {
    if (name !== undefined)
      await sectionDialog
        .getByRole("combobox", { name: "Section name" })
        .fill(name);
    if (singers !== undefined) {
      const remove = sectionDialog.getByRole("button", { name: /^Remove / });
      while (await remove.count()) await remove.first().click();
      if (singers) {
        const adder = sectionDialog.getByRole("combobox", {
          name: "Add singer",
        });
        await adder.fill(singers);
        await adder.press("Enter");
        await adder.press("Escape");
      }
    }
    await sectionDialog.getByRole("button", { name: "Save section" }).click();
    await expect(sectionDialog).toHaveCount(0);
  };
  const startSection = async (line: number, name: string) => {
    await creator.locator(".ttml-line").nth(line).click({ button: "right" });
    await page
      .getByRole("menu", { name: "Line actions" })
      .getByRole("menuitem", { name: "Start a section here…" })
      .click();
    await saveSection(name);
  };
  const editSection = async (part: number, name?: string, singers?: string) => {
    await creator.locator(".ttml-part").nth(part).click();
    await saveSection(name, singers);
  };
  // Singers belong to sections, so the line menu stays short.
  await startSection(0, "Verse");
  await creator.locator(".ttml-line").first().click({ button: "right" });
  const lineMenu = page.getByRole("menu", { name: "Line actions" });
  await expect(lineMenu).toBeVisible();
  await expect(
    lineMenu.getByRole("menuitem", { name: /sung by|add artist/i }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await creator.locator(".ttml-part").first().click({ button: "right" });
  await page
    .getByRole("menu", { name: "Section actions" })
    .getByRole("menuitem", { name: "Remove section" })
    .click();
  await page.evaluate(
    (words) =>
      ((window as any).__geniusText = [
        "[Verse 1: Someone]",
        words[0],
        "[]",
        "[Chorus]",
        ...words.slice(1),
      ].join("\n")),
    words,
  );
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await creator.getByRole("menuitem", { name: "Sections from Genius" }).click();
  await expect(creator.locator(".ttml-part")).toHaveText([
    "Verse - Someone",
    "Chorus",
  ]);
  // Section lines, even an empty "[]", never become lyrics.
  expect(await read()).toEqual(words);

  // What changed waits beside the draft until it's kept or undone.
  const review = page.getByRole("dialog", { name: "Sections from Genius" });
  await expect(review).toContainText("2 sections");
  await expect(review).not.toContainText("missing from your draft");
  if (process.env.REVIEW_SHOT)
    await page.screenshot({ path: process.env.REVIEW_SHOT });
  await review.getByRole("button", { name: "Undo" }).click();
  await expect(review).toBeHidden();
  await expect(creator.locator(".ttml-part")).toHaveCount(0);
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await creator.getByRole("menuitem", { name: "Sections from Genius" }).click();
  await review.getByRole("button", { name: "Keep" }).click();
  await expect(review).toHaveCount(0);
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await creator
    .getByRole("menuitem", { name: "Fix lyrics from Genius" })
    .click();
  const fixes = page.getByRole("dialog", { name: "Lyrics from Genius" });
  await expect(fixes).toContainText("Your lyrics already match Genius");
  await fixes.getByRole("button", { name: "Keep" }).click();
  await expect(fixes).toHaveCount(0);

  const sections = page.getByRole("menu", { name: "Section actions" });
  await creator.locator(".ttml-part").first().click();
  await sectionDialog.getByRole("combobox", { name: "Section name" }).fill("");
  await sectionDialog
    .getByRole("option", { name: "Intro", exact: true })
    .click();
  await saveSection();
  await expect(creator.locator(".ttml-part").first()).toHaveText(
    "Intro - Someone",
  );
  await startSection(2, "Bridge");
  await expect(creator.locator(".ttml-part")).toHaveText([
    "Intro - Someone",
    "Chorus",
    "Bridge",
  ]);
  await editSection(2, undefined, "Aiko & Ren");
  await expect(creator.locator(".ttml-part").nth(2)).toHaveText(
    "Bridge - Aiko & Ren",
  );
  const voices = creator.locator(".ttml-part").nth(2).locator(".ttml-voice");
  await expect(voices.nth(0)).toHaveCSS("color", "rgb(255, 138, 92)");
  await expect(voices.nth(1)).toHaveCSS("color", "rgb(110, 231, 183)");
  await expect(voices.nth(1)).toHaveCSS("font-style", "normal");
  const bridgeWord = creator
    .locator(".ttml-line")
    .nth(2)
    .locator(".ttml-unit")
    .first();
  await bridgeWord.click({ button: "right" });
  const wordMenu = page.getByRole("menu", { name: "Word actions" });
  await wordMenu.getByRole("menuitem", { name: "Word sung by" }).hover();
  const singers = page.getByRole("menu", { name: "Word sung by" });
  await expect(singers.getByRole("menuitem")).toHaveText(["Aiko", "Ren"]);
  await singers.getByRole("menuitem", { name: "Ren" }).click();
  await expect(wordMenu).toHaveCount(0);
  await expect(bridgeWord.locator(".ttml-word")).toHaveClass(/sung-second/);
  await bridgeWord.click({ button: "right" });
  await wordMenu.getByRole("menuitem", { name: "Line sung by" }).hover();
  await page
    .getByRole("menu", { name: "Line sung by" })
    .getByRole("menuitem", { name: "Ren" })
    .click();
  await expect(creator.locator(".ttml-line").nth(2)).toHaveClass(/sung-second/);
  await bridgeWord.click({ button: "right" });
  await wordMenu.getByRole("menuitem", { name: "Line sung by" }).hover();
  await page
    .getByRole("menu", { name: "Line sung by" })
    .getByRole("menuitem", { name: "Aiko" })
    .click();
  await creator.locator(".ttml-part").nth(2).click();
  await sectionDialog.getByRole("button", { name: "Color for Ren" }).click();
  const picker = sectionDialog.getByRole("group", { name: "Color for Ren" });
  await picker.getByRole("button", { name: "Use #68baff" }).click();
  await expect(picker.getByRole("textbox", { name: "Hex color" })).toHaveValue(
    "#68baff",
  );
  await picker.getByRole("button", { name: "Close color picker" }).click();
  await saveSection();
  await expect(voices.nth(1)).toHaveCSS("color", "rgb(104, 186, 255)");
  await expect(voices.nth(0)).toHaveCSS("color", "rgb(255, 138, 92)");
  await creator.locator(".ttml-part").nth(2).click();
  await sectionDialog.getByRole("button", { name: "Color for Ren" }).click();
  await sectionDialog
    .getByRole("button", { name: "Restore automatic color" })
    .click();
  await saveSection();
  await expect(voices.nth(1)).toHaveCSS("color", "rgb(110, 231, 183)");
  await editSection(0, undefined, "Someone");
  await creator.locator(".ttml-part").nth(2).click();
  const remove = sectionDialog.getByRole("button", { name: /^Remove / });
  while (await remove.count()) await remove.first().click();
  await sectionDialog.getByRole("combobox", { name: "Add singer" }).focus();
  const suggested = sectionDialog
    .getByRole("listbox", { name: "Add singer suggestions" })
    .getByRole("option");
  await expect(suggested.first()).toBeVisible();
  expect(await suggested.allTextContents()).toContain("Someone");
  await suggested.filter({ hasText: "Someone" }).click();
  await expect(
    sectionDialog.getByRole("textbox", { name: "Singer 1" }),
  ).toHaveValue("Someone");
  await page.keyboard.press("Escape");
  await saveSection();
  await expect(creator.locator(".ttml-part").nth(2)).toHaveText(
    "Bridge - Someone",
  );
  await creator.locator(".ttml-part").nth(2).click({ button: "right" });
  await sections.getByRole("menuitem", { name: "Remove section" }).click();
  await expect(creator.locator(".ttml-part")).toHaveText([
    "Intro - Someone",
    "Chorus",
  ]);
  await expect(review).toBeHidden();
  await expect(creator.locator(".ttml-part")).toHaveCount(2);
});

test("a new TTML Creator draft gets sections, duet sides and a tempo by itself", async ({
  page,
}) => {
  test.slow();
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { id: "me", role: "user" };
    host.__geniusAlign = (request: any) => {
      if (request.mode !== "sections") throw "Unexpected request";
      host.__firstAsk ??= Date.now();
      if (Date.now() - host.__firstAsk < 1000)
        throw "Genius is busy. Try again in a moment";
      return {
        song: null,
        genius_text: "text",
        unknown_sections: [],
        mode: "sections",
        changed: true,
        lines: request.lines.map((line: any, at: number) =>
          at === 0
            ? { ...line, part: "Verse", singer: "Juice" }
            : at === 4
              ? { ...line, part: "Chorus", singer: "Marshmello" }
              : line,
        ),
        sources: request.lines.map((_: any, at: number) => at),
        draft_text: "",
        changes: {
          kind: "sections",
          sections: [],
          backgrounds: [],
          singers: [],
          mixed: [],
          leads: [],
          echoes: [],
          missing: [],
          commas: [],
          differs: [],
          earlier: [],
        },
      };
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-part")).toHaveText([
    "Verse - Juice WRLD",
    "Chorus - Marshmello",
  ]);
  const duet = (line: number) =>
    creator
      .locator(".ttml-line")
      .nth(line)
      .getByRole("button", { name: "Duet" });
  // Marshmello sings most of the lines, so Juice WRLD takes the second side.
  await expect(duet(0)).toHaveAttribute("aria-pressed", "true");
  await expect(duet(4)).toHaveAttribute("aria-pressed", "false");
  await page.getByTitle("Show the spectrogram").click();
  await expect(
    page.getByRole("button", { name: "Tempo and beat grid" }),
  ).toContainText("120 BPM");
  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  const automate = page.getByRole("combobox", { name: "When Creator opens" });
  await expect(automate).toHaveValue("always");
  if (process.env.AUTOMATE_SHOT)
    await page.screenshot({ path: process.env.AUTOMATE_SHOT });
  await automate.selectOption("off");
  await expect(
    page.getByRole("switch", { name: "Auto-split new drafts" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Tempo and beat grid" }),
  ).not.toContainText("BPM");
});

for (const named of [false, true])
test(`line-synced lyrics ${named ? "whose sections name no singers " : ""}start a TTML Creator draft with splits and sections`, async ({
  page,
}) => {
  test.slow();
  await page.addInitScript(() => {
    const host = window as any;
    sessionStorage.setItem("auto-split-test", "1");
    host.__lyssnaAccount = { id: "me", role: "user" };
    host.__geniusText =
      "[Verse: Juice]\nBeautiful morning yesterday\n[Chorus: Marshmello]\nRemember everything together";
  });
  await startClient(page);
  await playLyricTrack(page, false);
  const emitLyrics = () =>
    page.evaluate((named) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: "spotify:track:0123456789abcdefghijkl",
        lyrics: {
          source: "spotify",
          synced: true,
          instrumental: false,
          estimated_words: true,
          lines: [
            "Beautiful morning yesterday",
            "Remember everything together",
          ].map((text, at) => ({
            text,
            ...(named && { section: at ? "Chorus" : "Intro" }),
            start_ms: 1000 + at * 3000,
            end_ms: 3900 + at * 3000,
            background: false,
            opposite: false,
            translation: "",
            romanization: "",
            words: text.split(" ").map((word, index) => ({
              text: index ? ` ${word}` : word,
              start_ms: 1000 + at * 3000 + index * 900,
              end_ms: 1900 + at * 3000 + index * 900,
              estimated: true,
            })),
          })),
        },
      }),
      named,
    );
  await emitLyrics();
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const open = () =>
    page
      .locator(".player-extras")
      .getByTitle("TTML Creator", { exact: true })
      .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const automated = async () => {
    await expect(creator.locator(".ttml-part")).toHaveText([
      "Verse - Juice WRLD",
      "Chorus - Marshmello",
    ]);
    await expect(
      creator.locator(".ttml-line").first().locator(".ttml-word"),
    ).toHaveText(["Beau", "ti", "ful", "mor", "ning", "ye", "ster", "day"]);
  };
  // Saved by opening it with automation off, then never edited.
  await page.evaluate(() =>
    localStorage.setItem("lyssna.ttml-automate-new-drafts", "0"),
  );
  await open();
  const parts = creator.locator(".ttml-part");
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  await expect(parts).toHaveText(named ? ["Intro", "Chorus"] : []);
  const saved = () =>
    page.evaluate(() =>
      localStorage.getItem(
        "lyssna.ttml-draft.spotify:track:0123456789abcdefghijkl",
      ),
    );
  await expect.poll(saved).not.toBeNull();
  await open();
  await expect(creator).toHaveCount(0);
  await page.evaluate(() =>
    localStorage.setItem("lyssna.ttml-automate-new-drafts", "1"),
  );
  await open();
  await automated();
  await expect.poll(saved).toContain("Marshmello");
  // An edited draft without sections stays as it was left.
  await open();
  await expect(creator).toHaveCount(0);
  await page.evaluate(() => {
    const key = "lyssna.ttml-draft.spotify:track:0123456789abcdefghijkl";
    const draft = JSON.parse(localStorage.getItem(key)!);
    for (const line of draft.lines) {
      delete line.part;
      delete line.singer;
    }
    draft.lines[0].units[0].text = "Bow";
    localStorage.setItem(key, JSON.stringify(draft));
  });
  await open();
  await expect(creator.locator(".ttml-word").first()).toHaveText("Bow");
  await page.waitForTimeout(1000);
  await expect(parts).toHaveCount(0);
});

for (const glass of [false, true])
  test(`TTML Creator asks before running Auto fetch${glass ? " in Liquid Glass" : ""}`, async ({
    page,
  }) => {
    test.slow();
    await page.addInitScript(() => {
      const host = window as any;
      sessionStorage.setItem("auto-split-test", "1");
      sessionStorage.setItem("auto-fetch-test", "1");
      host.__lyssnaAccount = { id: "me", role: "user" };
    });
    await startClient(page);
    await playLyricTrack(page, false);
    await openSettings(page, "Tools");
    await page
      .getByRole("switch", { name: "TTML Creator", exact: true })
      .check();
    await page
      .getByRole("dialog", { name: "Lyssna settings" })
      .getByRole("button", { name: "Close settings" })
      .click();
    if (glass)
      await page.evaluate(() =>
        document.querySelector(".application")!.classList.add("liquid-glass"),
      );
    await page.evaluate(() =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: "spotify:track:0123456789abcdefghijkl",
        lyrics: {
          source: "spotify",
          synced: true,
          instrumental: false,
          estimated_words: true,
          lines: [
            {
              text: "Beautiful morning",
              start_ms: 1000,
              end_ms: 3000,
              background: false,
              opposite: false,
              translation: "",
              romanization: "",
              words: ["Beautiful", " morning"].map((text, index) => ({
                text,
                start_ms: 1000 + index * 1000,
                end_ms: 2000 + index * 1000,
                estimated: true,
              })),
            },
          ],
        },
      }),
    );
    const toggle = page
      .locator(".player-extras")
      .getByTitle("TTML Creator", { exact: true });
    const creator = page.getByRole("region", { name: "TTML Creator" });
    const words = page.locator(".ttml-creator .ttml-line .ttml-word");
    const prompt = page.getByRole("dialog", { name: "Run Auto fetch?" });
    const whole = ["Beautiful", "morning"];

    await toggle.click();
    await expect(prompt).toBeVisible();
    await expect(words).toHaveText(whole);
    if (process.env.AUTO_FETCH_SHOT)
      await page.screenshot({
        path: `${process.env.AUTO_FETCH_SHOT}-${glass ? "glass" : "plain"}.png`,
      });
    const middles = await prompt.evaluate((element) => {
      const middle = (each: Element) => {
        const box = each.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      const centre = (inner: Element, outer: Element) =>
        middle(inner) - middle(outer);
      const span = (from: Element, to: Element) =>
        (from.getBoundingClientRect().top + to.getBoundingClientRect().bottom) /
        2;
      const find = (selector: string) => element.querySelector(selector)!;
      return [
        span(find("h2"), find("header p")) - middle(find(".auto-fetch-mark")),
        centre(find("label span"), find(".toggle")),
        ...[...element.querySelectorAll("li")].map(
          (row) =>
            span(row.querySelector("strong")!, row.querySelector("small")!) -
            middle(row.querySelector("svg")!),
        ),
        ...[...element.querySelectorAll("footer button")].map((button) =>
          centre(button.firstElementChild!, button),
        ),
      ];
    });
    const tops = await prompt
      .locator("footer button")
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top));
    expect(new Set(tops).size).toBe(1);
    if (process.env.AUTO_FETCH_SHOT) {
      await page.evaluate(
        () => (document.documentElement.style.colorScheme = "light"),
      );
      await page.screenshot({
        path: `${process.env.AUTO_FETCH_SHOT}-${glass ? "glass" : "plain"}-light.png`,
      });
      await page.evaluate(() =>
        document.documentElement.style.removeProperty("color-scheme"),
      );
    }
    for (const off of middles) expect(Math.abs(off)).toBeLessThanOrEqual(0.5);

    if (glass) {
      await prompt.getByRole("switch", { name: "Remember my choice" }).check();
      await prompt.getByRole("button", { name: "Always run" }).click();
      await expect(words).toHaveText(["Beau", "ti", "ful", "mor", "ning"]);
      expect(
        await page.evaluate(() =>
          localStorage.getItem("lyssna.ttml-automate-new-drafts"),
        ),
      ).toBe("1");
      return;
    }
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveCount(0);
    await expect(creator).toBeVisible();
    await expect(words).toHaveText(whole);
    // Skipping covers the song, even after leaving the creator.
    await toggle.click();
    await expect(creator).toHaveCount(0);
    await toggle.click();
    await expect(words).toHaveText(whole);
    await expect(prompt).toHaveCount(0);
    const button = creator.getByRole("button", { name: "Auto fetch" });
    await expect(button.locator(".format-ok")).toHaveCount(0);
    await button.click();
    await expect(words).toHaveText(["Beau", "ti", "ful", "mor", "ning"]);
    await expect(button.locator(".format-ok")).toBeVisible();
    if (process.env.AUTO_FETCH_SHOT)
      await page.screenshot({
        path: `${process.env.AUTO_FETCH_SHOT}-button.png`,
      });
  });

test("TTML Creator suggests artists' stored colours and blends groups", async ({
  page,
}) => {
  test.slow();
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { id: "me", role: "reviewer" };
    host.__voiceColors = {
      ren: { name: "Ren", color: "#ff4455", source: "upload" },
      mira: { name: "Mira", color: "#3366ff", source: "upload" },
    };
    host.__defaults = [];
    host.__lyssnaReview = (args: any) => {
      if (args.path.startsWith("/v1/voice-colors/")) host.__defaults.push(args);
      return null;
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.locator(".ttml-line").first().click({ button: "right" });
  await page
    .getByRole("menu", { name: "Line actions" })
    .getByRole("menuitem", { name: /^Start a section here/ })
    .click();
  const dialog = page.getByRole("form", { name: "Edit song section" });
  await dialog.getByRole("combobox", { name: "Section name" }).fill("Verse");
  const adder = dialog.getByRole("combobox", { name: "Add singer" });
  const swatch = (name: string) =>
    dialog.getByRole("button", { name: `Color for ${name}`, exact: true });
  const add = async (name: string) => {
    await adder.fill(name);
    await adder.press("Enter");
    await adder.press("Escape");
  };
  await add("Ren");
  await expect(swatch("Ren")).not.toHaveAttribute("data-suggested");
  await add("Mira");
  await add("Mira & Ren,");
  await expect(swatch("Ren").locator("i")).toHaveCSS(
    "background-color",
    "rgb(255, 68, 85)",
  );
  await swatch("Mira & Ren").click();
  const blend = dialog.getByRole("group", { name: "Color for Mira & Ren" });
  await expect(blend).toContainText("Blended from Mira & Ren");
  await expect(blend.getByRole("button", { name: /default/ })).toHaveCount(0);
  const blended = await blend
    .getByRole("textbox", { name: "Hex color" })
    .inputValue();
  await swatch("Mira").click();
  const mira = dialog.getByRole("group", { name: "Color for Mira" });
  await expect(mira).toContainText("Suggested for Mira");
  if (process.env.SUGGEST_SHOT)
    await page.screenshot({ path: process.env.SUGGEST_SHOT });
  await mira.getByRole("button", { name: "Use #87e39a" }).click();
  await mira.getByRole("button", { name: "Save as Mira's default" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__defaults))
    .toEqual([
      {
        method: "put",
        path: "/v1/voice-colors/Mira",
        body: { color: "#87e39a" },
      },
    ]);
  await swatch("Mira & Ren").click();
  await expect(
    blend.getByRole("textbox", { name: "Hex color" }),
  ).not.toHaveValue(blended);
  await swatch("Ren").click();
  const ren = dialog.getByRole("group", { name: "Color for Ren" });
  await ren.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(ren.getByRole("button", { name: "Use", exact: true })).toBeVisible();
  await expect(swatch("Mira & Ren")).not.toHaveAttribute("data-suggested");
  await ren.getByRole("button", { name: "Use", exact: true }).click();
  await ren
    .getByRole("button", { name: "Restore suggested color" })
    .click();
  await expect(ren).toContainText("Suggested for Ren");
  await dialog.getByRole("button", { name: "Save section" }).click();
  const voices = creator.locator(".ttml-part").first().locator(".ttml-voice");
  await expect(voices.nth(0)).toHaveCSS("color", "rgb(255, 68, 85)");
  await expect(voices.nth(1)).toHaveCSS("color", "rgb(135, 227, 154)");
});

test("TTML Creator spectrogram zooms, scrolls, reads out and seeks", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("lyssna.ttml-spectrum-pitch-scale", '"linear"');
    localStorage.setItem("lyssna.ttml-spectrum-volume-scale", '"linear"');
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const toggle = page.getByRole("button", {
    name: "Spectrogram",
    exact: true,
  });
  const panel = page.getByRole("region", { name: "Spectrogram" });
  const asked = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "track_spectrogram")
        .map((entry: any) => entry.args),
    );
  const wave = page.getByRole("slider", { name: "Song position" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle.locator(".lucide-audio-waveform")).toHaveCount(1);
  await expect(page.locator(".creator-extras-slot button")).toHaveAttribute(
    "aria-label",
    "Spectrogram",
  );
  await expect(panel).toHaveCount(0);
  await expect(wave).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toBeVisible();
  await expect(
    page.getByRole("region", { name: "TTML Creator" }).getByRole("region", {
      name: "Spectrogram",
    }),
  ).toBeVisible();
  await expect(wave).toBeVisible();
  await expect
    .poll(async () => (await asked())[0])
    .toEqual({
      uri: "spotify:track:0123456789abcdefghijkl",
      fromMs: 0,
      toMs: 5000,
      columns: 1024,
      rows: 256,
    });
  await expect(panel.locator(".ttml-spectrum-tile").first()).toBeVisible();

  const plot = panel.locator(".ttml-spectrum-plot");
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + box.height - 2);
  await expect(panel.locator(".ttml-spectrum-tip")).toHaveText(
    /^00:01\.000 \(0\.\d\d kHz \/ [A-G]#?\d+\)$/,
  );
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect
    .poll(async () =>
      (await asked()).some((args: any) => args.columns === 2048),
    )
    .toBe(true);
  await page.mouse.wheel(0, 400);
  await expect
    .poll(async () => (await asked()).some((args: any) => args.fromMs >= 5000))
    .toBe(true);

  await page.mouse.click(box.x + 100, box.y + box.height / 2);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({ command: "seek" });

  const playhead = panel.locator(".ttml-spectrum-playhead");
  await page.mouse.move(box.x + 100, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + box.height / 2, { steps: 5 });
  await expect(playhead).toHaveClass(/dragging/);
  const held = await playhead.evaluate(
    (element) => element.getBoundingClientRect().x,
  );
  expect(held).toBeGreaterThan(box.x + 250);
  await page.mouse.up();
  await expect(playhead).not.toHaveClass(/dragging/);

  await panel.getByRole("button", { name: "Spectrogram colours" }).click();
  await page.getByRole("menuitemradio", { name: "Green" }).click();
  expect(
    await page.evaluate(() =>
      localStorage.getItem("lyssna.ttml-spectrum-palette"),
    ),
  ).toBe('"green"');
  await panel.getByRole("button", { name: "Spectrogram colours" }).click();
  await page.getByRole("button", { name: "Customize this palette" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Custom" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Add colour" }).click();
  expect(
    await page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem("lyssna.ttml-spectrum-color-stops") ?? "[]",
        ).length,
    ),
  ).toBe(6);
  await panel.getByRole("button", { name: "Spectrogram colours" }).click();
  const every = panel.getByRole("button", { name: "Show every line" });
  await expect(every).toHaveAttribute("aria-pressed", "true");
  await every.click();
  await expect(every).toHaveAttribute("aria-pressed", "false");
  await expect(every).toContainText("Show every line");
  const centre = panel.getByRole("button", { name: "Center playhead" });
  await expect(centre).toHaveAttribute("aria-pressed", "false");
  await centre.click();
  await expect(centre).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(() =>
      localStorage.getItem("lyssna.ttml-spectrum-center"),
    ),
  ).toBe("true");
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect(wave).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.ttml-spectrogram")),
  ).toBe(null);
});

test("TTML Creator spectrogram switches between linear and logarithmic scales", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  const asked = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "track_spectrogram")
        .map((entry: any) => entry.args),
    );
  const pitchToggle = panel.getByRole("button", {
    name: "Logarithmic pitch scale",
  });
  const volumeToggle = panel.getByRole("button", {
    name: "Logarithmic volume",
  });
  await expect(pitchToggle).toHaveAttribute("aria-pressed", "true");
  await expect(volumeToggle).toHaveAttribute("aria-pressed", "true");
  await expect(panel.locator(".ttml-spectrum-scale")).toContainText("100");
  await expect(panel.locator(".ttml-spectrum-scale")).toContainText("1k");
  await expect
    .poll(async () =>
      (await asked()).some(
        (args: any) => args.pitchScale === "log" && args.volumeScale === "log",
      ),
    )
    .toBe(true);

  const plot = panel.locator(".ttml-spectrum-plot");
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + box.height / 2);
  await expect(panel.locator(".ttml-spectrum-tip")).toHaveText(
    /^00:01\.000 \((?:9\d\d Hz|1\.0\d kHz) \/ [A-G]#?\d+\)$/,
  );
  await page.mouse.move(box.x + 200, box.y + box.height - 2);
  await expect(panel.locator(".ttml-spectrum-tip")).toHaveText(
    /^00:01\.000 \(5\d Hz \/ [A-G]#?\d+\)$/,
  );

  await pitchToggle.click();
  await volumeToggle.click();
  await expect(pitchToggle).toHaveAttribute("aria-pressed", "false");
  await expect(volumeToggle).toHaveAttribute("aria-pressed", "false");
  expect(
    await page.evaluate(() => [
      localStorage.getItem("lyssna.ttml-spectrum-pitch-scale"),
      localStorage.getItem("lyssna.ttml-spectrum-volume-scale"),
    ]),
  ).toEqual(['"linear"', '"linear"']);
  await expect
    .poll(async () =>
      (await asked()).some(
        (args: any) => !args.pitchScale && !args.volumeScale,
      ),
    )
    .toBe(true);
});

test("TTML Creator finds the tempo and draws a beat grid", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await expect(panel.locator(".ttml-spectrum-beat")).toHaveCount(0);
  await panel.getByRole("button", { name: "Tempo and beat grid" }).click();
  const tempo = page.getByRole("dialog", { name: "Tempo and beat grid" });
  await tempo.getByRole("button", { name: "Find BPM" }).click();
  const candidates = tempo.getByLabel("BPM candidates").getByRole("button");
  await expect(candidates.first()).toContainText("120 BPM");
  await candidates.first().click();
  await expect(
    panel.locator(".ttml-spectrum-beat.preview").first(),
  ).toBeVisible();
  await tempo.getByRole("button", { name: "Apply preview" }).click();
  await expect(tempo.getByLabel("BPM", { exact: true })).toHaveValue("120");
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("lyssna.ttml-beats") ?? "{}"),
  );
  expect(saved["spotify:track:0123456789abcdefghijkl"].bpm).toBe(120);
  await expect(panel.locator(".ttml-spectrum-beat.bar").first()).toBeVisible();

  const snap = tempo.getByRole("button", { name: "Snap to grid" });
  await expect(snap).toHaveAttribute("aria-pressed", "false");
  await snap.click();
  await expect(snap).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("lyssna.ttml-timing-assistance")!).mode,
    ),
  ).toBe("beat");
  await tempo.getByRole("button", { name: "Clear grid" }).click();
  await expect(panel.locator(".ttml-spectrum-beat")).toHaveCount(0);
});

test("TTML Creator spectrogram gives each vocal its own header row", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.lys",
    mimeType: "text/plain",
    buffer: Buffer.from(
      [
        "[4]one (300,500)two (800,400)three(1200,600)",
        "[7](ooh (900,500)ah)(1400,500)",
        "[5]over (1000,600)lap(1600,800)",
      ].join(String.fromCharCode(10)),
    ),
  });
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await panel.getByRole("button", { name: "Follow playback" }).click();
  await panel.locator(".ttml-spectrum-plot").hover();
  for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, -2000);
  const word = (text: string) =>
    panel.locator(".ttml-spectrum-word", { hasText: text });
  await expect(word("two")).toHaveClass(/\bmain\b/);
  await expect(word("over")).toHaveClass(/\boverlap\b/);
  await expect(word("ooh")).toHaveClass(/\bbackground\b/);
  const head = async (text: string) =>
    (await word(text).locator(".ttml-spectrum-head").boundingBox())!;
  const column = async (text: string) => (await word(text).boundingBox())!;
  const [lead, over, backing] = [
    await head("two"),
    await head("over"),
    await head("ooh"),
  ];
  expect(over.y).toBeGreaterThanOrEqual(lead.y + lead.height);
  expect(backing.y).toBeGreaterThanOrEqual(over.y + over.height);
  const plot = (await panel.locator(".ttml-spectrum-plot").boundingBox())!;
  for (const text of ["two", "over", "ooh"]) {
    const box = await column(text);
    expect(box.y + box.height).toBeGreaterThan(plot.y + plot.height - 2);
  }
  // Overlapping words in lower rows must not cover the rows above them.
  for (const text of ["two", "over", "ooh"]) {
    const box = await head(text);
    const hit = await page.evaluate(
      ({ x, y }) =>
        document
          .elementFromPoint(x, y)
          ?.closest(".ttml-spectrum-word")
          ?.querySelector(".ttml-spectrum-head span")?.textContent,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    expect(hit).toBe(text);
  }
});

test("a lyric file dropped on the TTML Creator loads into it with word timings", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator).toBeVisible();
  await page.evaluate(() => {
    const word = (text: string, start_ms: number, end_ms: number) => ({
      text,
      start_ms,
      end_ms,
    });
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          {
            text: "dropped words",
            start_ms: 1000,
            end_ms: 2400,
            words: [word("dropped ", 1000, 1600), word("words", 1600, 2400)],
            romanization: "",
            translation: "",
            background: false,
            opposite: false,
          },
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
  for (const target of [".ttml-lines", ".player-bar.creator-mode"]) {
    await page.evaluate((selector) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File(["<tt></tt>"], "song.ttml", { type: "application/ttml+xml" }),
      );
      const at = document.querySelector(selector)!;
      at.dispatchEvent(
        new DragEvent("dragover", { bubbles: true, dataTransfer: transfer }),
      );
      at.dispatchEvent(
        new DragEvent("drop", { bubbles: true, dataTransfer: transfer }),
      );
    }, target);
    await expect(creator.locator(".ttml-unit")).toHaveText([
      /dropped/,
      /words/,
    ]);
  }
  const commands = await page.evaluate(() =>
    (window as any).__clientTest.commands.map((entry: any) => entry.command),
  );
  expect(commands).not.toContain("import_lyrics");
  expect(
    commands.filter((name: string) => name === "parse_lyric_file"),
  ).toHaveLength(2);
  await creator.locator(".ttml-unit").first().click();
  await expect(
    creator.locator('input[aria-label="Selected word"]'),
  ).toHaveValue("dropped");
  await expect(creator).toContainText("00:01.000");
});

test("line-synced lyrics show as whole lines on the TTML Creator spectrogram", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await page.evaluate(() => {
    const line = (text: string, start_ms: number, end_ms: number) => ({
      text,
      start_ms,
      end_ms,
      words: [],
      romanization: "",
      translation: "",
      background: false,
      opposite: false,
    });
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          line("one two three", 300, 1800),
          line("four five", 1800, 3000),
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.lrc",
    mimeType: "text/plain",
    buffer: Buffer.from("[00:00.30]one two three"),
  });
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await panel.getByRole("button", { name: "Follow playback" }).click();
  const whole = panel.locator(".ttml-spectrum-word.whole");
  await expect(whole).toHaveCount(2);
  await expect(whole.first()).toHaveText("one two three");
  await expect(whole.first()).toHaveAttribute(
    "title",
    "one two three 00:00.300 – 00:01.800",
  );
  const requests = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request),
    );
  const before = (await requests()).length;
  await whole.nth(1).click({ button: "right" });
  await expect
    .poll(async () => (await requests()).slice(before))
    .toEqual([{ command: "seek", positionMs: 1800 }]);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "play_clip")
          .map((entry: any) => [entry.args.fromMs, entry.args.toMs]),
      ),
    )
    .toEqual([[1800, 3000]]);
});

test("right-clicking a word on the TTML Creator spectrogram plays only that word", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.qrc",
    mimeType: "text/plain",
    buffer: Buffer.from("[300,1500]one (300,500)two (800,200)three (1000,800)"),
  });
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await panel.getByRole("button", { name: "Follow playback" }).click();
  await panel.locator(".ttml-spectrum-plot").hover();
  for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, -2000);
  const two = panel.locator(".ttml-spectrum-word", { hasText: "two" });
  await expect(two).toHaveAttribute("title", "two 00:00.800 – 00:01.000");
  const emit = (progress: number) =>
    page.evaluate((progress) => {
      (window as any).__clientTest.emit({
        type: "playback",
        changed: false,
        observed_at: Date.now(),
        playback: {
          is_playing: true,
          progress_ms: progress,
          shuffle_state: false,
          repeat_state: "track",
          device: {
            name: "Lyssna (test)",
            id: "local-device",
            is_active: true,
          },
          item: {
            id: "0123456789abcdefghijkl",
            uri: "spotify:track:0123456789abcdefghijkl",
            name: "Come & Go (with Marshmello)",
            artists: [{ id: "a", name: "Juice WRLD" }],
            album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
            duration_ms: 180000,
          },
        },
      });
    }, progress);
  const requests = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request),
    );
  // The song pauses at the word, and Lyssna's own output plays exactly
  // 800 to 1000 ms of it, whatever the player's buffering.
  await emit(1300);
  const before = (await requests()).length;
  await two.click({ button: "right" });
  await expect
    .poll(async () => (await requests()).slice(before))
    .toEqual([{ command: "pause" }, { command: "seek", positionMs: 800 }]);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "play_clip")
          .map((entry: any) => entry.args),
      ),
    )
    .toEqual([
      {
        uri: "spotify:track:0123456789abcdefghijkl",
        fromMs: 800,
        toMs: 1000,
      },
    ]);
  // The playhead runs across the word while it plays.
  const playhead = panel.locator(".ttml-spectrum-playhead");
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as any).__playhead = seen;
    const sample = () => {
      const line = document.querySelector<HTMLElement>(
        ".ttml-spectrum-playhead",
      );
      if (line) seen.push(parseFloat(line.style.left));
      if (seen.length < 120) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  // The song waits at the word's end, where the playhead stopped.
  await expect
    .poll(async () => (await requests()).slice(before))
    .toEqual([
      { command: "pause" },
      { command: "seek", positionMs: 800 },
      { command: "seek", positionMs: 1000 },
    ]);
  const lefts: number[] = await page.evaluate(() => (window as any).__playhead);
  const start = (await two.boundingBox())!;
  const moving = [...new Set(lefts)];
  expect(moving.length).toBeGreaterThan(4);
  expect(Math.max(...lefts) - Math.min(...lefts)).toBeGreaterThan(
    start.width * 0.4,
  );
  await expect(playhead).toBeAttached();
});

test("TTML Creator spectrogram waits after scrolling before following again", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const emit = host.emit;
    host.emit = (payload: any) => {
      if (payload.type === "playback") host.lastPlayback = payload;
      return emit(payload);
    };
  });
  await playLyricTrack(page, true);
  const playAt = (progress_ms: number) =>
    page.evaluate((progress_ms) => {
      const host = (window as any).__clientTest;
      const last = host.lastPlayback;
      host.emit({
        ...last,
        observed_at: Date.now(),
        playback: { ...last.playback, progress_ms },
      });
    }, progress_ms);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await expect(
    panel.getByRole("button", { name: "Follow playback" }),
  ).toHaveAttribute("aria-pressed", "true");
  const scroll = () =>
    panel
      .locator(".ttml-spectrum-content")
      .evaluate((element) =>
        Math.round(-new DOMMatrix(getComputedStyle(element).transform).m41),
      );
  const box = (await panel.locator(".ttml-spectrum-plot").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 3000);
  await expect.poll(scroll).toBeGreaterThan(1000);
  await page.waitForTimeout(500);
  const away = await scroll();
  await playAt(3300);
  await page.waitForTimeout(1500);
  await playAt(3600);
  await page.waitForTimeout(500);
  expect(await scroll()).toBe(away);
  await page.waitForTimeout(3000);
  await playAt(3900);
  await expect.poll(scroll).toBeLessThan(away);
});

test("TTML Creator spectrogram retimes words while the song plays", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.qrc",
    mimeType: "text/plain",
    buffer: Buffer.from("[300,1500]one (300,500)two (800,400)three (1200,600)"),
  });
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await panel.getByRole("button", { name: "Follow playback" }).click();
  await panel.locator(".ttml-spectrum-plot").hover();
  for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, -2000);
  await expect(panel.locator(".ttml-spectrum-content")).toHaveAttribute(
    "style",
    /translate3d\(0px/,
  );
  const two = panel.locator(".ttml-spectrum-word", { hasText: "two" });
  await expect(two).toHaveAttribute("title", "two 00:00.800 – 00:01.200");

  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: {
          id: "0123456789abcdefghijkl",
          uri: "spotify:track:0123456789abcdefghijkl",
          name: "Come & Go (with Marshmello)",
          artists: [{ id: "a", name: "Juice WRLD" }],
          album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
          duration_ms: 180000,
        },
      },
    });
  });
  const time = page.locator(".ttml-bar-time").first();
  const before = await time.textContent();
  await expect.poll(() => time.textContent()).not.toBe(before);
  // 200 px per second: 20 px is 100 ms.
  const edge = (await two.getByLabel("Move the end of two").boundingBox())!;
  await page.mouse.move(edge.x + 4, edge.y + 20);
  await page.mouse.down();
  for (let step = 1; step <= 4; step++) {
    await page.mouse.move(edge.x + 4 + step * 5, edge.y + 20);
    await page.waitForTimeout(60);
  }
  // Holding still lets the playhead move on before letting go.
  await page.waitForTimeout(400);
  await page.mouse.up();
  await expect(two).toHaveAttribute("title", "two 00:00.800 – 00:01.300");
  await expect(
    panel.locator(".ttml-spectrum-word", { hasText: "three" }),
  ).toHaveAttribute("title", "three 00:01.300 – 00:01.800");

  const body = (await two.boundingBox())!;
  await page.mouse.move(body.x + body.width / 2, body.y + 60);
  await page.mouse.down();
  for (let step = 1; step <= 4; step++) {
    await page.mouse.move(body.x + body.width / 2 - step * 5, body.y + 60);
    await page.waitForTimeout(60);
  }
  // Holding still lets the playhead move on before letting go.
  await page.waitForTimeout(400);
  await page.mouse.up();
  await expect(two).toHaveAttribute("title", "two 00:00.700 – 00:01.200");
  await expect(
    panel.locator(".ttml-spectrum-word", { hasText: "one" }),
  ).toHaveAttribute("title", "one 00:00.300 – 00:00.700");
});

test("layout the TTML Creator borrowed comes back after a restart", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("restarted")) return;
    sessionStorage.setItem("restarted", "1");
    localStorage.setItem(
      "lyssna.layout-before-ttml",
      JSON.stringify({ now_playing_open: true, compact_library: false }),
    );
  });
  await startClient(page);
  const saved = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "save_settings")
        .map((entry: any) => ({
          now_playing_open: entry.args.settings.now_playing_open,
          compact_library: entry.args.settings.compact_library,
        })),
    );
  await expect
    .poll(async () => (await saved()).at(-1))
    .toEqual({ now_playing_open: true, compact_library: false });
  expect(
    await page.evaluate(() =>
      localStorage.getItem("lyssna.layout-before-ttml"),
    ),
  ).toBe(null);

  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const creator = page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true });
  await creator.click();
  await expect
    .poll(async () => (await saved()).at(-1))
    .toEqual({ now_playing_open: false, compact_library: true });
  expect(
    JSON.parse(
      (await page.evaluate(() =>
        localStorage.getItem("lyssna.layout-before-ttml"),
      ))!,
    ),
  ).toEqual({ now_playing_open: true, compact_library: false });
});

test("TTML Creator plays a paused song itself when Soloist would play it", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const clone = window.structuredClone;
    window.structuredClone = ((value: any, options?: any) => {
      const copy = clone(value, options);
      if (copy && typeof copy === "object" && "local_device_name" in copy) {
        copy.settings = { ...copy.settings, soloist: true };
        copy.soloist = { state: "ready" };
      }
      return copy;
    }) as typeof structuredClone;
  });
  await startClient(page);
  const song = {
    id: "0123456789abcdefghijkl",
    uri: "spotify:track:0123456789abcdefghijkl",
    name: "Come & Go (with Marshmello)",
    artists: [{ id: "a", name: "Juice WRLD" }],
    album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
    duration_ms: 180000,
  };
  await page.evaluate((song) => {
    (window as any).__clientTest.emit({
      type: "playback",
      changed: true,
      observed_at: Date.now(),
      playback: {
        is_playing: false,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna (test)", id: "native", is_active: false },
        item: song,
      },
    });
  }, song);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const calls = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .map((entry: any) => entry.args),
      command,
    );
  const transport = async () =>
    (await calls("player"))
      .map((args: any) => args.request)
      .filter((request: any) => request.command !== "repeat");
  const before = (await transport()).length;
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await expect.poll(() => calls("creator_prepare")).not.toHaveLength(0);
  const bar = page.locator(".player-bar");
  await bar.getByRole("button", { name: "Play", exact: true }).click();
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  const [first] = await calls("creator_play");
  expect(first.fromMs).toBe(3000);
  expect((await transport()).slice(before)).toEqual([]);
});

test("TTML Creator plays the song itself, slowed, while Spotify Soloist plays", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const clone = window.structuredClone;
    window.structuredClone = ((value: any, options?: any) => {
      const copy = clone(value, options);
      if (copy && typeof copy === "object" && "local_device_name" in copy) {
        copy.settings = { ...copy.settings, soloist: true };
        copy.soloist = { state: "ready" };
      }
      return copy;
    }) as typeof structuredClone;
  });
  await startClient(page);
  const song = {
    id: "0123456789abcdefghijkl",
    uri: "spotify:track:0123456789abcdefghijkl",
    name: "Come & Go (with Marshmello)",
    artists: [{ id: "a", name: "Juice WRLD" }],
    album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
    duration_ms: 180000,
  };
  await page.evaluate((song) => {
    (window as any).__clientTest.emit({
      type: "playback",
      changed: true,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna Player", id: "soloist", is_active: true },
        item: song,
      },
    });
  }, song);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const calls = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .map((entry: any) => entry.args),
      command,
    );
  const requests = async () =>
    (await calls("player")).map((args: any) => args.request);
  const before = (await requests()).length;
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  // Soloist pauses and Lyssna plays on from the same moment at 1×.
  const transport = async (from: number) =>
    (await requests())
      .slice(from)
      .filter((request: any) => request.command !== "repeat");
  await expect.poll(() => transport(before)).toEqual([{ command: "pause" }]);
  await expect.poll(() => calls("creator_play")).toHaveLength(1);
  const [first] = await calls("creator_play");
  expect(first.uri).toBe(song.uri);
  expect(first.speed).toBe(100);
  expect(first.toMs).toBeNull();
  // Soloist's song kept playing while the creator opened.
  expect(first.fromMs).toBeGreaterThanOrEqual(3000);
  expect(first.fromMs).toBeLessThan(20000);
  const bar = page.locator(".player-bar");
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  // Paused, Soloist drops out of Spotify's device list; Lyssna plays on.
  const steady = (await requests()).length;
  await page.evaluate((song) => {
    (window as any).__clientTest.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: false,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "track",
        device: { name: "", id: "", is_active: false },
        item: song,
      },
    });
  }, song);
  await page.waitForTimeout(300);
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  expect(await transport(steady)).toEqual([]);
  expect(await calls("creator_play")).toHaveLength(1);

  // Speed works: the slider is on and restarts Lyssna's playback slower.
  const speed = bar.getByRole("slider", { name: "Playback speed" });
  await expect(speed).toBeEnabled();
  await speed.fill("0.5");
  await expect
    .poll(async () => (await calls("creator_play")).at(-1)?.speed)
    .toBe(50);
  // Lyssna's own player keeps 1×; only the creator's playback slows.
  expect(
    (await calls("playback_speed")).filter((args: any) => args.percent !== 100),
  ).toEqual([]);
  const wave = (await bar.locator(".creator-wave-slot").boundingBox())!;
  const dial = (await speed.boundingBox())!;
  expect(dial.x).toBeGreaterThan(wave.x + wave.width);
  await bar.getByRole("button", { name: "Reset playback speed" }).dblclick();
  await expect(speed).toHaveValue("1");

  // Pausing and seeking stay with Lyssna; Soloist hears none of it.
  const quiet = (await requests()).length;
  await page.keyboard.press("Space");
  await expect(
    bar.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await expect.poll(() => calls("stop_clip")).not.toHaveLength(0);
  const time = bar.locator(".creator-wave-slot .ttml-bar-time").first();
  const paused = await time.textContent();
  await page.waitForTimeout(400);
  await expect(time).toHaveText(paused!);
  expect(await transport(quiet)).toEqual([]);

  // Closing hands the song back to Soloist where Lyssna left it, playing
  // again if Lyssna was.
  await page.keyboard.press("Space");
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  const handing = (await requests()).length;
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await expect
    .poll(async () =>
      (await transport(handing)).map((request: any) => request.command),
    )
    .toEqual(["seek", "play"]);
});

test("TTML Creator records Spotify Soloist and slows down what it has heard", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const clone = window.structuredClone;
    window.structuredClone = ((value: any, options?: any) => {
      const copy = clone(value, options);
      if (copy && typeof copy === "object" && "local_device_name" in copy) {
        copy.settings = { ...copy.settings, soloist: true };
        copy.soloist = { state: "ready" };
      }
      return copy;
    }) as typeof structuredClone;
  });
  await startClient(page);
  const song = {
    id: "0123456789abcdefghijkl",
    uri: "spotify:track:0123456789abcdefghijkl",
    name: "Come & Go (with Marshmello)",
    artists: [{ id: "a", name: "Juice WRLD" }],
    album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
    duration_ms: 180000,
  };
  await page.evaluate((song) => {
    const test = (window as any).__clientTest;
    test.answers = {
      ...test.answers,
      creator_record_soloist: { audioId: 7, durationMs: 180000 },
      creator_recording: { revision: 3, covered: [[0, 60000]] },
    };
    test.emit({
      type: "playback",
      changed: true,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "off",
        device: { name: "Lyssna Player", id: "soloist", is_active: true },
        item: song,
      },
    });
  }, song);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const calls = (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .map((entry: any) => entry.args),
      command,
    );
  const transport = async (from: number) =>
    (await calls("player"))
      .map((args: any) => args.request)
      .slice(from)
      .filter((request: any) => request.command !== "repeat");
  const before = (await calls("player")).length;
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  // Soloist keeps playing at 1× while Lyssna records it.
  // React's development remount asks twice; both get the same recording.
  await expect
    .poll(async () => (await calls("creator_record_soloist")).at(-1))
    .toEqual({ uri: song.uri, durationMs: 180000 });
  await expect
    .poll(async () => (await calls("track_waveform")).at(-1)?.audioId)
    .toBe(7);
  await page.waitForTimeout(300);
  expect(await transport(before)).toEqual([]);
  expect(await calls("creator_prepare")).toEqual([]);
  expect(await calls("creator_play")).toEqual([]);

  // Slowing down plays the recording itself, from where Soloist was.
  const bar = page.locator(".player-bar");
  const speed = bar.getByRole("slider", { name: "Playback speed" });
  await expect(speed).toBeEnabled();
  await speed.fill("0.5");
  await expect.poll(() => calls("creator_play")).toHaveLength(1);
  const [slowed] = await calls("creator_play");
  expect(slowed.audioId).toBe(7);
  expect(slowed.speed).toBe(50);
  expect(slowed.fromMs).toBeGreaterThanOrEqual(3000);
  expect(await transport(before)).toEqual([{ command: "pause" }]);

  // Back at 1×, Soloist plays on from there.
  const handing = (await calls("player")).length;
  await bar.getByRole("button", { name: "Reset playback speed" }).dblclick();
  await expect
    .poll(async () =>
      (await transport(handing)).map((request: any) => request.command),
    )
    .toEqual(["seek", "play"]);
  expect(await calls("creator_prepare")).toEqual([]);
});

async function openCreatorWithSoloist(
  page: import("@playwright/test").Page,
  device: { name: string; id: string },
) {
  await page.addInitScript(() => {
    const clone = window.structuredClone;
    window.structuredClone = ((value: any, options?: any) => {
      const copy = clone(value, options);
      if (copy && typeof copy === "object" && "local_device_name" in copy) {
        copy.settings = { ...copy.settings, soloist: true };
        copy.soloist = { state: "ready" };
      }
      return copy;
    }) as typeof structuredClone;
  });
  await startClient(page);
  const song = {
    id: "0123456789abcdefghijkl",
    uri: "spotify:track:0123456789abcdefghijkl",
    name: "Come & Go (with Marshmello)",
    artists: [{ id: "a", name: "Juice WRLD" }],
    album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
    duration_ms: 180000,
  };
  await page.evaluate(
    ({ song, device }) => {
      const test = (window as any).__clientTest;
      test.answers = {
        ...test.answers,
        creator_record_soloist: { audioId: 7, durationMs: 180000 },
        creator_recording: { revision: 3, covered: [[0, 60000]] },
        creator_sync: true,
      };
      test.emit({
        type: "playback",
        changed: true,
        observed_at: Date.now(),
        playback: {
          is_playing: true,
          progress_ms: 3000,
          shuffle_state: false,
          repeat_state: "off",
          device: { ...device, is_active: true },
          item: song,
        },
      });
    },
    { song, device },
  );
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  return (command: string) =>
    page.evaluate(
      (command) =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === command)
          .map((entry: any) => entry.args),
      command,
    );
}

test("TTML Creator uses the song's own audio while Lyssna plays it, even with Soloist on", async ({
  page,
}) => {
  const calls = await openCreatorWithSoloist(page, {
    name: "Lyssna (test)",
    id: "native",
  });
  await expect
    .poll(async () => (await calls("track_waveform")).length)
    .toBeGreaterThan(0);
  expect(await calls("creator_record_soloist")).toEqual([]);
  expect((await calls("track_waveform")).at(-1)?.audioId).toBeUndefined();
  await expect(
    page.getByRole("button", { name: "Sync waveform and spectrogram" }),
  ).toHaveCount(0);
});

test("TTML Creator Sync hands the recording pass to Lyssna", async ({
  page,
}) => {
  const calls = await openCreatorWithSoloist(page, {
    name: "Lyssna Player",
    id: "soloist",
  });
  const sync = page.getByRole("button", {
    name: "Sync waveform and spectrogram",
  });
  await expect(sync).toBeVisible();
  const before = (await calls("player")).length;
  await sync.click();
  await expect
    .poll(async () => (await calls("creator_sync")).at(-1))
    .toEqual({ audioId: 7 });
  await expect(
    page.getByText("Waveform and spectrogram synced."),
  ).toBeVisible();
  // Lyssna drives Soloist itself; the page sends no player commands.
  expect((await calls("player")).slice(before)).toEqual([]);
});

test("TTML Creator Sync can be cancelled", async ({ page }) => {
  const calls = await openCreatorWithSoloist(page, {
    name: "Lyssna Player",
    id: "soloist",
  });
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers.creator_sync = new Promise((_, reject) => {
      test.failSync = reject;
    });
  });
  await page
    .getByRole("button", { name: "Sync waveform and spectrogram" })
    .click();
  const lock = page.getByRole("alertdialog", { name: "Syncing waveform…" });
  await lock.getByRole("button", { name: "Cancel" }).click();
  await expect
    .poll(async () => (await calls("creator_sync_cancel")).length)
    .toBe(1);
  await expect(
    lock.getByRole("button", { name: "Cancelling…" }),
  ).toBeDisabled();
  await page.evaluate(() =>
    (window as any).__clientTest.failSync("it was cancelled."),
  );
  await expect(lock).toHaveCount(0);
  await expect(page.getByText("Sync cancelled.")).toBeVisible();
});

test("TTML Creator puts a waveform and speed in the player bar", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const wave = page.getByRole("slider", { name: "Song position" });
  await expect(wave).toBeVisible();
  await expect(page.locator(".player-song")).toHaveCount(1);
  await expect(
    page.locator(".player-transport .creator-wave-slot"),
  ).toContainText("03:00");
  await expect(
    page.locator(".player-bar.creator-mode .transport-buttons"),
  ).toBeVisible();
  await expect(wave).not.toHaveClass(/loading/);
  expect(
    await page.evaluate(
      () =>
        (window as any).__clientTest.commands.find(
          (entry: any) => entry.command === "track_waveform",
        )?.args,
    ),
  ).toEqual({ uri: "spotify:track:0123456789abcdefghijkl", buckets: 2400 });
  const box = (await wave.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({ command: "seek" });
  const sought = await page.evaluate(
    () =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .at(-1).args.request.positionMs,
  );
  expect(Math.abs(sought - 90_000)).toBeLessThan(1000);
  await page
    .locator(".creator-speed-slot")
    .getByRole("slider", { name: "Playback speed" })
    .fill("0.75");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "playback_speed")
            .at(-1)?.args,
      ),
    )
    .toEqual({ percent: 75 });
  await expect(page.locator(".player-song")).toHaveCount(1);
  const extras = page.locator(".player-extras button");
  const titles = await extras.evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("title")),
  );
  expect(titles.slice(-3)).toEqual([
    "Lyrics popout",
    "TTML Creator",
    "Full screen lyrics",
  ]);
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await expect(page.getByRole("region", { name: "TTML Creator" })).toHaveCount(
    0,
  );
  await expect(page.locator(".player-song")).toHaveCount(1);
  await expect(wave).toHaveCount(0);
});

test("TTML Creator can bring back separate Lyrics, Sync and Preview tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-extras");
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.getByRole("tab")).toHaveCount(0);
  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  const help = page.getByRole("dialog", { name: "TTML Creator settings" });
  const toggle = help.getByRole("switch", {
    name: "Separate Lyrics, Sync and Preview tabs",
  });
  await expect(toggle).not.toBeChecked();
  const predictive = help.getByRole("switch", {
    name: "Predictive word after pause",
  });
  await expect(predictive).toBeChecked();
  await predictive.uncheck();
  expect(
    await page.evaluate(() =>
      localStorage.getItem("lyssna.ttml-predict-after-pause"),
    ),
  ).toBe("0");
  await expect(help.getByRole("slider", { name: "Softness" })).toHaveCount(0);
  await help
    .getByRole("combobox", { name: "Timing assistance" })
    .selectOption("spectrum");
  await expect(help.getByRole("slider", { name: "Softness" })).toBeVisible();
  await expect(help.getByRole("slider", { name: "Accuracy" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("lyssna.ttml-timing-assistance")!),
    ),
  ).toEqual({ mode: "spectrum", softness: 35, accuracy: 60 });
  await toggle.check();
  await help.getByRole("button", { name: "Close settings" }).click();
  const tab = (name: string) => creator.getByRole("tab", { name });
  await expect(tab("Lyrics")).toHaveAttribute("aria-selected", "true");
  // The Lyrics tab edits words as chips, with no timing in sight.
  await expect(
    creator.getByRole("button", { name: "Continue to Sync" }),
  ).toBeVisible();
  await expect(creator.locator(".ttml-chip").first()).toBeVisible();
  await expect(creator.locator(".ttml-lines .ttml-pill")).toHaveCount(0);
  await expect(
    creator.getByRole("toolbar", { name: "Edit lyrics" }),
  ).toHaveCount(0);
  await expect(creator.locator(".ttml-transport")).toHaveCount(0);
  await tab("Sync").click();
  await expect(creator.locator(".ttml-transport")).toBeVisible();
  await expect(
    creator.getByRole("toolbar", { name: "Edit lyrics" }),
  ).toHaveCount(0);
  await tab("Preview").click();
  await expect(creator.locator(".ttml-preview")).toContainText("Come & Go");
  await expect(creator.locator(".ttml-lines")).toHaveCount(0);

  await tab("Lyrics").click();
  await page.evaluate(() => {
    const line = (text: string, start_ms: number, end_ms: number) => ({
      text,
      start_ms,
      end_ms,
      words: text.split(" ").map((word, index, all) => ({
        text: index < all.length - 1 ? `${word} ` : word,
        start_ms: start_ms + index * 500,
        end_ms: start_ms + (index + 1) * 500,
      })),
      romanization: "",
      translation: "",
      background: false,
      opposite: false,
    });
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          line("first one", 0, 1000),
          line("second one", 1000, 2000),
          line("third one here", 2600, 4100),
          line("fourth one", 9000, 10000),
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.ttml",
    mimeType: "application/ttml+xml",
    buffer: Buffer.from("<tt></tt>"),
  });
  await creator.locator(".ttml-chip", { hasText: "second" }).click();
  await page.keyboard.press("Enter");
  const edit = creator.locator(".ttml-chip-edit");
  await expect(edit).toBeFocused();
  await page.keyboard.type("2nd");
  await page.keyboard.press("Enter");
  await expect(creator.locator(".ttml-chip", { hasText: "2nd" })).toHaveCount(
    1,
  );
  await creator.locator(".ttml-chip", { hasText: "2nd" }).click();
  await page.keyboard.press("Backspace");
  await expect(creator.locator(".ttml-chip", { hasText: "2nd" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Control+z");
  await expect(creator.locator(".ttml-chip", { hasText: "2nd" })).toHaveCount(
    1,
  );
  await creator.locator(".ttml-chip", { hasText: "first" }).click();
  await tab("Sync").click();
  await expect(creator.locator(".ttml-line.current")).toHaveAttribute(
    "data-line",
    "0",
  );
  await tab("Preview").click();
  await tab("Sync").click();
  // The song sits between 3 and 4 seconds, in the third line.
  await expect(creator.locator(".ttml-line.current")).toHaveAttribute(
    "data-line",
    "2",
  );

  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await expect(tab("Lyrics")).toHaveAttribute("aria-selected", "true");
});

test("TTML Creator walkthrough opens once, waits for tried keys and reopens from Controls", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("tour-test", "1"));
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-extras");
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const tour = page.getByRole("dialog", { name: "Walkthrough" });
  await expect(tour).toContainText("Welcome to the TTML Creator");
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.ttml-tour-done")),
  ).toBe("1");
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Your lyrics");
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Play and pause");
  await page.keyboard.press("Space");
  await expect(tour).toContainText("Time the words");
  await expect(tour).toContainText("Press F, G or H");
  // Playing far into the song leaves the list still while the tour is open.
  const list = creator.locator(".ttml-lines");
  const still = await list.evaluate((element) => element.scrollTop);
  await page.evaluate(() => {
    (window as any).__clientTest.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 70_500,
        shuffle_state: false,
        repeat_state: "track",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: {
          id: "0123456789abcdefghijkl",
          uri: "spotify:track:0123456789abcdefghijkl",
          name: "Come & Go (with Marshmello)",
          artists: [
            { id: "a", name: "Juice WRLD" },
            { id: "b", name: "Marshmello" },
          ],
          album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
          duration_ms: 180000,
        },
      },
    });
  });
  await expect(creator.locator(".ttml-line.playing")).toHaveAttribute(
    "data-line",
    "20",
  );
  await page.waitForTimeout(800);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(still);
  // Playback scrolls lines away from the selected word; the card stays.
  await creator
    .locator(".ttml-lines")
    .evaluate((list) => (list.scrollTop = list.scrollHeight));
  await page.waitForTimeout(400);
  await expect(tour).toBeInViewport();
  await tour.getByRole("button", { name: "Back" }).click();
  await expect(tour).toContainText("Play and pause");
  await tour.getByRole("button", { name: "Next" }).click();
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Move around");
  await page.keyboard.press("ArrowRight");
  await expect(tour).toContainText("Fix mistakes");
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Edit a word");
  await page.keyboard.press("F2");
  await expect(tour).toContainText("Word options");
  await page.keyboard.press("Escape");
  await tour.getByRole("button", { name: "Close walkthrough" }).click();
  await expect(tour).toHaveCount(0);
  // Closing it brings the playing line back into view.
  await expect(creator.locator('.ttml-line[data-line="20"]')).toBeInViewport();
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.ttml-tour-done")),
  ).toBe("1");

  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await expect(creator).toBeVisible();
  await expect(tour).toHaveCount(0);
  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("dialog", { name: "TTML Creator settings" })
    .getByRole("button", { name: "Start walkthrough" })
    .click();
  await expect(tour).toContainText("1 of 13");
  for (let step = 1; step < 13; step++)
    await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Settings and controls");
  await tour.getByRole("button", { name: "Finish" }).click();
  await expect(tour).toHaveCount(0);
});

test("TTML Creator offers Type word here on the active or hovered line", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const first = creator.locator(".ttml-card").nth(0);
  const second = creator.locator(".ttml-card").nth(1);
  const add = first.getByPlaceholder("Type word here");
  await expect(add).toBeVisible();
  await expect(second.getByPlaceholder("Type word here")).toBeHidden();
  await second.locator(".ttml-card-number").hover();
  await expect(second.getByPlaceholder("Type word here")).toBeVisible();
  await second.locator(".ttml-card-number").click();
  await expect(second).toHaveClass(/current/);
  await expect(first).not.toHaveClass(/current/);
  await page.mouse.move(0, 0);
  await expect(second.getByPlaceholder("Type word here")).toBeVisible();
  await first.locator(".ttml-card-number").click();
  const words = first.locator(".ttml-word");
  const units = first.locator(".ttml-unit");
  const before = await words.count();
  await add.pressSequentially("extra wo|rds");
  await add.press("Enter");
  await expect(words).toHaveCount(before + 3);
  await expect(add).toHaveValue("");
  await expect(add).toBeFocused();
  await expect(words.last()).toHaveText("rds");
  await expect(words.nth(-3)).toHaveText("extra");
  await expect(units.last()).toHaveClass(/joined/);
  await expect(units.nth(-2)).not.toHaveClass(/joined/);
  await add.pressSequentially("so");
  await add.press("Enter");
  await expect(units.last()).not.toHaveClass(/joined/);
  await add.pressSequentially("|y");
  await add.press("Enter");
  await expect(units.last()).toHaveClass(/joined/);
  // The plus adds a blank line holding only Type word here.
  const count = await creator.locator(".ttml-card").count();
  await first.getByRole("button", { name: "Add line below" }).click();
  await expect(creator.locator(".ttml-card")).toHaveCount(count + 1);
  const blank = creator.locator(".ttml-card").nth(1);
  await expect(blank.locator(".ttml-unit")).toHaveCount(0);
  await expect(creator.getByPlaceholder("New line, then Enter")).toHaveCount(0);
  const blankAdd = blank.getByPlaceholder("Type word here");
  await expect(blankAdd).toBeFocused();
  await blankAdd.fill("fresh");
  await blankAdd.press("Enter");
  await expect(blank.locator(".ttml-word")).toHaveText(["fresh"]);
  // Undo and Backspace reach the creator from an empty new line.
  const lines = await creator.locator(".ttml-card").count();
  await blank.getByRole("button", { name: "Add line below" }).click();
  await expect(creator.locator(".ttml-card")).toHaveCount(lines + 1);
  const fresh = creator
    .locator(".ttml-card")
    .nth(2)
    .getByPlaceholder("Type word here");
  await expect(fresh).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(creator.locator(".ttml-card")).toHaveCount(lines);
  await blank.getByRole("button", { name: "Add line below" }).click();
  await expect(fresh).toBeFocused();
  await page.keyboard.press("Backspace");
  await expect(creator.locator(".ttml-card")).toHaveCount(lines);
});

test("TTML Creator moves Ctrl or Shift picked words as a bunch", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  const word = (name: string) =>
    card.getByRole("button", { name, exact: true });
  await word("just").click();
  await word("lyric").click({ modifiers: ["Control"] });
  await expect(creator.locator(".ttml-pick-bar")).toHaveCount(0);
  await expect(card.locator(".ttml-unit.chosen .ttml-word")).toHaveText([
    "just",
    "lyric",
  ]);
  await word("just").dragTo(word("I"), { targetPosition: { x: 2, y: 10 } });
  await expect(card.locator(".ttml-word")).toHaveText(
    "Just lyric I am a line number 1".split(" "),
  );
  await word("I").click();
  await word("a").click({ modifiers: ["Shift"] });
  await expect(card.locator(".ttml-unit.chosen .ttml-word")).toHaveText([
    "I",
    "am",
    "a",
  ]);
  await word("I").click();
  await word("am").click({ modifiers: ["Control"] });
  await page.keyboard.press("Control+Delete");
  await expect(card.locator(".ttml-word")).toHaveText(
    "Just lyric a line number 1".split(" "),
  );
  await page.keyboard.press("Control+z");
  await expect(card.locator(".ttml-word")).toHaveText(
    "Just lyric I am a line number 1".split(" "),
  );
  await word("I").click();
  await word("a").click({ modifiers: ["Shift"] });
  await word("I").dragTo(word("1"));
  await expect(card.locator(".ttml-word")).toHaveText(
    "Just lyric line number I am a 1".split(" "),
  );

  await word("1").click();
  const box = card.locator(".ttml-chip-add");
  await box.fill("Ooh-ooh-ooh");
  await box.press("Enter");
  await expect(word("Ooh-")).toBeVisible();
  await word("Ooh-").click();
  await card
    .getByRole("button", { name: "ooh-", exact: true })
    .click({ modifiers: ["Shift"] });
  await expect(card.locator(".ttml-unit.chosen .ttml-word")).toHaveText([
    "Ooh-",
    "ooh-",
  ]);
  await page.keyboard.press("Control+Delete");
  await expect(card.locator(".ttml-word")).toHaveText(
    "Just lyric line number I am a 1 ooh".split(" "),
  );
});

test("TTML Creator replaces one word or every identical word", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-card");
  const menu = page.getByRole("menu", { name: "Word actions" });
  const dialog = page.getByRole("dialog", { name: "Replace word" });
  const field = dialog.getByRole("textbox", { name: "New word:" });
  const matchCase = dialog.getByRole("checkbox", { name: "Match case" });

  await cards
    .first()
    .getByRole("button", { name: "lyric", exact: true })
    .click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Replace word…" }).click();
  await expect(field).toHaveValue("lyric");
  await expect(field).toBeFocused();
  await expect(matchCase).toBeDisabled();
  await page.keyboard.type("song");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(cards.first().locator(".ttml-word")).toHaveText(
    "I am just a song line number 1".split(" "),
  );
  await expect(cards.nth(1).locator(".ttml-word")).toHaveText(
    "I am just a lyric line number 2".split(" "),
  );

  await cards
    .first()
    .getByRole("button", { name: "line", exact: true })
    .click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Replace word…" }).click();
  await field.fill("verse");
  await dialog
    .getByRole("checkbox", { name: "Replace all identical words" })
    .check();
  await expect(matchCase).toBeEnabled();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(cards.nth(1).locator(".ttml-word")).toHaveText(
    "I am just a lyric verse number 2".split(" "),
  );
  await cards
    .first()
    .getByRole("button", { name: "verse", exact: true })
    .click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Replace word…" }).click();
  const replaceAll = dialog.getByRole("checkbox", {
    name: "Replace all identical words",
  });
  await expect(replaceAll).toBeChecked();
  await replaceAll.uncheck();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await cards
    .first()
    .getByRole("button", { name: "verse", exact: true })
    .click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Replace word…" }).click();
  await expect(replaceAll).toBeChecked();
});

test("TTML Creator split dialog forgets a remembered split", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("lyssna.ttml-splits", '{"lyric":[1],"line":[2]}'),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  await card.getByRole("button", { name: "lyric", exact: true }).click({
    button: "right",
  });
  await page
    .getByRole("menu", { name: "Word actions" })
    .getByRole("menuitem", { name: "Split word…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Split word" });
  const pressed = (letter: number) =>
    dialog.getByRole("button", { name: `Split before letter ${letter}` });
  await expect(pressed(2)).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Forget split" }).click();
  await expect(
    dialog.getByRole("button", { name: "Forget split" }),
  ).toHaveCount(0);
  await expect(pressed(2)).toHaveAttribute("aria-pressed", "false");
  await expect(pressed(3)).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.ttml-splits")),
  ).toBe('{"line":[2]}');
});

test("TTML Creator lets moderators edit the shared syllable dictionary", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const host = window as any;
    host.__lyssnaAccount = { id: "me", role: "moderator" };
    host.__sharedSplits = [];
    host.__lyssnaReview = (args: any) => {
      if (args.method !== "put") return [];
      host.__sharedSplits.push(args);
      return null;
    };
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator
    .locator(".ttml-card")
    .first()
    .getByRole("button", { name: "lyric", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Word actions" })
    .getByRole("menuitem", { name: "Split word…" })
    .click();
  await page
    .getByRole("dialog", { name: "Split word" })
    .getByRole("button", { name: "Shared dictionary" })
    .click();
  const shared = page.getByRole("dialog", {
    name: "Shared syllable dictionary",
  });
  await shared.getByRole("button", { name: "Split before letter 4" }).click();
  await shared.getByLabel("Reason (optional)").fill("Sung as ly-ric");

  await shared.getByRole("button", { name: /for everyone$/ }).click();
  await expect(shared.getByRole("status")).toContainText("for everyone");
  expect(await page.evaluate(() => (window as any).__sharedSplits)).toEqual([
    {
      method: "put",
      path: "/v1/admin/syllables/words/lyric",
      body: { parts: ["ly", "r", "ic"], note: "Sung as ly-ric" },
    },
  ]);
  await shared.getByRole("button", { name: "Back to split" }).click();
  await expect(page.getByRole("dialog", { name: "Split word" })).toBeVisible();
});

test("TTML Creator auto-splits a new draft and forgets all splits", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("auto-split-test")) return;
    sessionStorage.setItem("auto-split-test", "1");
    localStorage.setItem("lyssna.ttml-splits", '{"lyric":[1]}');
  });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  await expect(
    card.getByRole("button", { name: "yric", exact: true }),
  ).toBeVisible();
  await expect(creator.getByRole("button", { name: "Fix splits" })).toHaveCount(
    0,
  );

  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  const help = page.getByRole("dialog", { name: "TTML Creator settings" });
  await expect(
    help.getByRole("switch", { name: "Auto-split new drafts" }),
  ).toBeChecked();
  await help.getByRole("button", { name: "Forget all splits" }).click();
  await help.getByRole("button", { name: "Confirm" }).click();
  await expect(
    help.getByRole("button", { name: "Forget all splits" }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.ttml-splits")),
  ).toBeNull();
  await help.getByRole("switch", { name: "Fix splits" }).check();
  expect(
    await page.evaluate(() =>
      localStorage.getItem("lyssna.ttml-show-fix-ing-splits"),
    ),
  ).toBe("1");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  await creator.getByRole("button", { name: "Fix splits" }).first().click();
  await expect(page.getByText("No splits to fix.")).toBeVisible();
});

test("TTML Creator merges picked words on Shift+double-click", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  const word = (name: string) =>
    card.getByRole("button", { name, exact: true });
  await word("a").click();
  await word("line").click({ modifiers: ["Shift"] });
  await word("a").dblclick({ modifiers: ["Shift"] });
  await expect(word("a lyric line")).toBeVisible();
  await expect(word("lyric")).toHaveCount(0);
});

test("TTML Creator drops a line dragged into the gap between lines", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-card");
  await expect(cards.nth(2)).toBeVisible();
  await expect(
    cards.first().getByRole("button", { name: "Select line 1" }),
  ).toBeVisible();
  await expect(
    cards.first().getByRole("button", { name: "Background" }),
  ).toBeVisible();
  await expect(
    cards.first().getByRole("button", { name: "Duet" }),
  ).toBeVisible();
  const list = creator.locator(".ttml-lines");
  const listBox = (await list.boundingBox())!;
  const second = (await cards.nth(1).boundingBox())!;
  const third = (await cards.nth(2).boundingBox())!;
  const gapY = (second.y + second.height + third.y) / 2;
  await cards
    .first()
    .getByRole("button", { name: "Select line 1" })
    .dragTo(list, {
      targetPosition: { x: 200, y: gapY - listBox.y },
    });
  await expect(cards.nth(1).locator(".ttml-word").last()).toHaveText("1");
  await expect(cards.first().locator(".ttml-word").last()).toHaveText("2");
});

test("TTML Creator word menu splits words and moves them to new lines", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  const menu = page.getByRole("menu", { name: "Word actions" });

  await card.getByRole("button", { name: "number", exact: true }).click({
    button: "right",
  });
  await menu.getByRole("menuitem", { name: "Auto-segment word" }).click();
  await expect(card.locator(".ttml-word")).toHaveText(
    "I am just a lyric line num ber 1".split(" "),
  );

  await card.getByRole("button", { name: "lyric", exact: true }).click({
    button: "right",
  });
  await menu.getByRole("menuitem", { name: "Split word…" }).click();
  const dialog = page.getByRole("dialog", { name: "Split word" });
  await expect(
    dialog.getByRole("button", { name: "Split before letter 3" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    dialog.getByRole("button", { name: "Syllable split" }),
  ).toBeDisabled();
  await dialog
    .getByRole("checkbox", {
      name: "Split all identical words using each word's timing",
    })
    .check();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    creator.locator(".ttml-card").nth(1).locator(".ttml-word"),
  ).toHaveText("I am just a ly ric line number 2".split(" "));
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.ttml-splits")),
  ).toBe('{"lyric":[2]}');

  await card.getByRole("button", { name: "line", exact: true }).click({
    button: "right",
  });
  await menu
    .getByRole("menuitem", { name: "Move following words to new line" })
    .click();
  await expect(
    creator.locator(".ttml-card").nth(1).locator(".ttml-word"),
  ).toHaveText("Line num ber 1".split(" "));
  await expect(creator.locator(".ttml-card-number").nth(1)).toHaveText("2");

  await card
    .getByRole("button", { name: "am", exact: true })
    .dragTo(card.getByRole("button", { name: "I", exact: true }), {
      targetPosition: { x: 2, y: 10 },
    });
  await expect(card.locator(".ttml-word")).toHaveText(
    "Am I just a ly ric".split(" "),
  );

  const moved = creator.locator(".ttml-card").nth(1);
  for (const [name, item] of [
    ["ber", "Space before this syllable"],
    ["num", "Join to the word before"],
  ]) {
    await moved
      .getByRole("button", { name, exact: true })
      .click({ button: "right" });
    await menu.getByRole("menuitem", { name: item }).click();
  }
  await expect(
    moved.getByRole("button", { name: "num", exact: true }),
  ).toHaveClass(/joined/);
  await expect(
    moved.getByRole("button", { name: "ber", exact: true }),
  ).not.toHaveClass(/joined/);

  await creator
    .locator(".ttml-card-number")
    .nth(2)
    .dragTo(card, { targetPosition: { x: 20, y: 2 } });
  await expect(
    creator.locator(".ttml-card").first().locator(".ttml-word"),
  ).toHaveText("I am just a ly ric line number 2".split(" "));

  await creator
    .locator(".ttml-card")
    .first()
    .getByRole("button", { name: "just", exact: true })
    .click();
  const reading = creator.getByLabel("Reading of the selected word");
  await reading.fill("jasuto");
  await reading.press("Enter");
  await expect(reading).toHaveValue("jasuto");
  await creator.getByRole("button", { name: "Auto romanize" }).click();
  await expect(creator.getByRole("status")).toContainText(
    "Nothing to romanize",
  );
  await creator
    .getByRole("button", { name: "Romanization", exact: true })
    .click();
  await expect(
    creator.locator(".ttml-word", { hasText: "jasuto" }),
  ).toHaveCount(1);
  await expect(
    creator.locator(".ttml-word", { hasText: "jasuto" }),
  ).toHaveAttribute("title", "just");

  await page.evaluate(() => {
    const client = (window as any).__clientTest;
    client.answers = {
      ...client.answers,
      translate_english: {
        lines: ["Only a lyric line"],
        from_genius: 1,
        source: "es",
      },
    };
  });
  await creator.getByRole("button", { name: "Auto translate" }).click();
  await expect(creator.getByLabel("Translation of line 1")).toHaveValue(
    "Only a lyric line",
  );
  await expect(page.getByText("Translated 1 line from Genius")).toBeVisible();

  await creator
    .locator(".ttml-card-number")
    .first()
    .click({ modifiers: ["Control"] });
  const picks = creator.getByRole("toolbar", { name: "Selected lines" });
  await picks.getByRole("button", { name: "Select all" }).click();
  await picks.getByRole("button", { name: "Clear translations" }).click();
  await expect(creator.getByLabel("Translation of line 1")).toHaveValue("");
  await expect(
    picks.getByRole("button", { name: "Clear translations" }),
  ).toBeDisabled();
});

test("double-clicking a TTML Creator word edits it when paused and replays while playing", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await page.evaluate(() => {
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          {
            text: "hello there",
            start_ms: 5000,
            end_ms: 6000,
            words: [
              { text: "hello ", start_ms: 5000, end_ms: 5500 },
              { text: "there", start_ms: 5500, end_ms: 6000 },
            ],
            romanization: "",
            translation: "",
            background: false,
            opposite: false,
          },
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.ttml",
    mimeType: "application/ttml+xml",
    buffer: Buffer.from("<tt></tt>"),
  });
  const seeks = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter(
          (entry: any) =>
            entry.command === "player" && entry.args.request.command === "seek",
        ).length,
    );
  const field = creator.locator('input[aria-label="Selected word"]');
  const inline = creator.locator(".ttml-unit .ttml-inline-word");
  const before = await seeks();
  const resting = (await creator.locator(".ttml-unit").nth(1).boundingBox())!;
  await creator.locator(".ttml-unit").nth(1).dblclick();
  await expect(inline).toBeFocused();
  await expect(inline).toHaveValue("there");
  // Start time above the word and end time below, as when not editing.
  const editing = creator.locator(".ttml-unit.editing");
  const [start, end] = await Promise.all([
    editing.locator(".ttml-pill").first().boundingBox(),
    editing.locator(".ttml-pill.end").boundingBox(),
  ]);
  const word = await inline.boundingBox();
  expect(start!.y + start!.height).toBeLessThanOrEqual(word!.y + 1);
  expect(end!.y).toBeGreaterThanOrEqual(word!.y + word!.height - 1);
  const [cell, neighbour] = await Promise.all([
    editing.boundingBox(),
    creator.locator(".ttml-unit").nth(0).boundingBox(),
  ]);
  expect(cell!.height).toBeLessThanOrEqual(neighbour!.height + 1);
  // Same width as before editing, with the box inset from the cell's edges.
  expect(Math.abs(cell!.width - resting.width)).toBeLessThanOrEqual(1);
  expect(word!.width).toBeLessThan(cell!.width - 8);
  await page.keyboard.type("a much longer word than before");
  expect(
    Math.abs((await editing.boundingBox())!.width - resting.width),
  ).toBeLessThanOrEqual(1);
  await inline.fill("there");
  await inline.selectText();
  await expect(field).not.toBeFocused();
  expect(await seeks()).toBe(before);
  await page.keyboard.type("world");
  await page.keyboard.press("Enter");
  await expect(inline).toHaveCount(0);
  await expect(creator.locator(".ttml-unit .ttml-word").nth(1)).toHaveText(
    "world",
  );
  await expect(
    creator.locator(".ttml-unit").nth(1).locator(".ttml-pill").first(),
  ).toHaveText("00:05.500");
  await creator.locator(".ttml-unit").nth(1).dblclick();
  await page.keyboard.type("nope");
  await page.keyboard.press("Escape");
  await expect(creator.locator(".ttml-unit .ttml-word").nth(1)).toHaveText(
    "world",
  );

  await playLyricTrack(page, true);
  await creator.locator(".ttml-unit").nth(1).dblclick();
  await expect.poll(seeks).toBe(before + 1);
  await expect(inline).toHaveCount(0);

  // With replay turned off, a double-click edits even while playing.
  await creator.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "TTML Creator settings" });
  await settings
    .getByRole("switch", { name: "Double-click to play section" })
    .uncheck();
  await settings.getByRole("tab", { name: "Controls" }).click();
  await expect(settings).toContainText("Edit a word while playing");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await creator.locator(".ttml-unit").nth(1).dblclick();
  await expect(inline).toBeFocused();
  expect(await seeks()).toBe(before + 1);
  await page.keyboard.press("Escape");
});

test("in Repeat One the TTML Creator's Previous and Next go to the song's edges", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, true);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-bar");
  const players = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request),
    );
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await expect(bar.getByTitle("Next song")).toBeVisible();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 3000,
        shuffle_state: false,
        repeat_state: "track",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: {
          id: "0123456789abcdefghijkl",
          uri: "spotify:track:0123456789abcdefghijkl",
          name: "Come & Go (with Marshmello)",
          explicit: true,
          artists: [
            { id: "a", name: "Juice WRLD" },
            { id: "b", name: "Marshmello" },
          ],
          album: {
            id: "0123456789abcdefghijkl",
            name: "Album",
            images: [{ url: "https://artwork.example.test/cover.svg" }],
          },
          duration_ms: 180000,
          is_local: false,
        },
      },
    });
  });
  const before = (await players()).length;
  await bar.getByTitle("Song end").click();
  await bar.getByTitle("Song start").click();
  await expect
    .poll(async () => (await players()).slice(before))
    .toEqual([
      { command: "pause" },
      { command: "seek", positionMs: 179999 },
      { command: "seek", positionMs: 0 },
    ]);
});

test("clicking away from Type word here leaves the box", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const box = creator.locator(".ttml-chip-add:visible").first();
  const card = box.locator(
    "xpath=ancestor::*[contains(@class,'ttml-line')][1]",
  );
  await box.click();
  await expect(box).toBeFocused();
  await card.locator(".ttml-unit").first().click();
  await expect(box).not.toBeFocused();
  await box.click();
  await expect(box).toBeFocused();
  const edge = (await card.boundingBox())!;
  await page.mouse.click(edge.x + edge.width - 12, edge.y + edge.height / 2);
  await expect(box).not.toBeFocused();
  await box.click();
  await expect(box).toBeFocused();
  await page.getByRole("slider", { name: "Song position" }).click();
  await expect(box).not.toBeFocused();
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  await box.click();
  await expect(box).toBeFocused();
  await page
    .getByRole("region", { name: "Spectrogram" })
    .locator(".ttml-spectrum-plot")
    .click();
  await expect(box).not.toBeFocused();
});

test("TTML Creator menus join picked words, take arrow keys and remove sections", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const offset = creator.getByLabel("Tap offset in milliseconds");
  await offset.fill("");
  await offset.pressSequentially("-120");
  await expect(offset).toHaveValue("-120");
  await offset.press("Enter");
  await expect(offset).not.toBeFocused();
  await expect(offset).toHaveValue("-120");

  const card = creator.locator(".ttml-card").first();
  const word = (name: string) =>
    card.getByRole("button", { name, exact: true });
  await word("just").click();
  await word("a").click({ modifiers: ["Control"] });
  await word("a").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Word actions" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem").last()).toBeFocused();
  await menu.getByRole("menuitem", { name: "Remove spaces" }).click();
  await expect(word("a")).toHaveClass(/joined/);

  // Seeking on the timeline lets go of the picked words.
  await word("I").click();
  await word("am").click({ modifiers: ["Control"] });
  await expect(card.locator(".ttml-unit.chosen")).toHaveCount(2);
  await page
    .getByRole("slider", { name: "Song position" })
    .click({ position: { x: 40, y: 8 } });
  await expect(card.locator(".ttml-unit.chosen")).toHaveCount(0);

  await creator.getByRole("button", { name: "Edit as text" }).click();
  await creator.getByLabel("Lyrics text").fill("[Verse]\nHello there");
  await creator.getByRole("button", { name: "Done" }).click();
  const line = creator.locator(".ttml-line").first();
  const heading = creator.locator(".ttml-lines").getByText("Verse");
  await expect(heading).toHaveCount(1);
  const box = (await line.boundingBox())!;
  await page.mouse.click(box.x + box.width - 12, box.y + box.height - 8, {
    button: "right",
  });
  await page
    .getByRole("menu", { name: "Line actions" })
    .getByRole("menuitem", { name: "Remove section" })
    .click();
  await expect(heading).toHaveCount(0);
});

test("right-clicking a TTML Creator line opens line actions", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-line");
  const count = await cards.count();
  const menu = page.getByRole("menu", { name: "Line actions" });
  const lineMenu = async (index: number) => {
    const box = (await cards.nth(index).boundingBox())!;
    await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2, {
      button: "right",
    });
  };
  await lineMenu(1);
  await expect(menu).toBeVisible();
  await expect(page.getByRole("menu", { name: "Word actions" })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Insert line below" }).click();
  await expect(cards).toHaveCount(count + 1);
  await expect(cards.nth(2)).toHaveClass(/empty/);

  await lineMenu(1);
  await menu.getByRole("menuitem", { name: "Background vocal" }).click();
  await expect(cards.nth(1)).toHaveClass(/background/);

  await lineMenu(2);
  await menu.getByRole("menuitem", { name: "Delete line" }).click();
  await expect(cards).toHaveCount(count);

  await cards.nth(0).locator(".ttml-unit").first().click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Word actions" })).toBeVisible();
  await expect(menu).toHaveCount(0);
});

test("Now playing lyrics card folds while the TTML Creator is open", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  const card = page.locator(".now-playing .lyric-preview");
  await expect(card).not.toHaveClass(/\bcollapsed\b/);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const creator = page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true });
  const npvButton = page
    .locator(".player-extras")
    .getByTitle("Now playing", { exact: true });
  await expect(page.locator(".library-panel")).not.toHaveClass(
    /compact-library/,
  );
  await creator.click();
  // The creator closes Now playing and compacts the library.
  await expect(page.locator(".now-playing")).toHaveCount(0);
  await expect(page.locator(".library-panel")).toHaveClass(/compact-library/);
  await npvButton.click();
  await expect(card).toHaveClass(/\bcollapsed\b/);
  await card.getByTitle("Show lyrics").click();
  await expect(card).not.toHaveClass(/\bcollapsed\b/);
  await card.getByTitle("Hide lyrics").click();
  expect(
    await page.evaluate(() => localStorage.getItem("lyssna.npv-lyrics-card")),
  ).not.toContain('"open":false');
  // Closing it gives back the layout from before.
  await npvButton.click();
  await expect(page.locator(".now-playing")).toHaveCount(0);
  await creator.click();
  await expect(page.locator(".now-playing")).toHaveCount(1);
  await expect(page.locator(".library-panel")).not.toHaveClass(
    /compact-library/,
  );
});

test("TTML Creator holds crossfade so its repeat never fades into itself", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const creator = page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true });
  const holds = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "hold_crossfade")
        .map((entry: any) => entry.args.held)
        .at(-1),
    );
  await creator.click();
  await expect.poll(holds).toBe(true);
  await creator.click();
  await expect.poll(holds).toBe(false);
});

test("TTML Creator stops at the song's end and plays it again only when asked", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const requests = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === "player")
        .map((entry: any) => entry.args.request),
    );
  const emit = (is_playing: boolean, progress_ms: number) =>
    page.evaluate(
      ({ is_playing, progress_ms }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          changed: true,
          observed_at: Date.now(),
          playback: {
            is_playing,
            progress_ms,
            shuffle_state: false,
            repeat_state: "track",
            device: {
              name: "Lyssna (test)",
              id: "local-device",
              is_active: true,
            },
            item: {
              id: "0123456789abcdefghijkl",
              uri: "spotify:track:0123456789abcdefghijkl",
              name: "Come & Go (with Marshmello)",
              artists: [{ id: "a", name: "Juice WRLD" }],
              album: {
                id: "0123456789abcdefghijkl",
                name: "Album",
                images: [],
              },
              duration_ms: 180000,
            },
          },
        }),
      { is_playing, progress_ms },
    );
  const before = (await requests()).length;
  await emit(true, 179_000);
  await expect
    .poll(async () => (await requests()).slice(before))
    .toContainEqual(expect.objectContaining({ command: "pause" }));
  // It stays at the end rather than going back to the start.
  expect(
    (await requests())
      .slice(before)
      .some((request: any) => request.command === "seek"),
  ).toBe(false);
  await emit(false, 179_800);
  const paused = (await requests()).length;
  await emit(true, 179_800);
  await expect
    .poll(async () => (await requests()).slice(paused))
    .toContainEqual(
      expect.objectContaining({ command: "seek", positionMs: 0 }),
    );
});

test("TTML Creator Sync follows the playing line", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const list = creator.locator(".ttml-lines");
  const box = (await list.boundingBox())!;
  const grip = (await creator
    .locator(".ttml-card-number")
    .first()
    .boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 20, grip.y + 30, { steps: 4 });
  await page.mouse.move(box.x + 100, box.y + box.height - 4, { steps: 4 });
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(200);
  await page.mouse.up();

  await page.evaluate(() => {
    (window as any).__clientTest.emit({
      type: "playback",
      changed: false,
      observed_at: Date.now(),
      playback: {
        is_playing: true,
        progress_ms: 70_500,
        shuffle_state: false,
        repeat_state: "track",
        device: { name: "Lyssna (test)", id: "local-device", is_active: true },
        item: {
          id: "0123456789abcdefghijkl",
          uri: "spotify:track:0123456789abcdefghijkl",
          name: "Come & Go (with Marshmello)",
          artists: [
            { id: "a", name: "Juice WRLD" },
            { id: "b", name: "Marshmello" },
          ],
          album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
          duration_ms: 180000,
        },
      },
    });
  });
  const playing = creator.locator(".ttml-line.playing");
  await expect(playing).toHaveAttribute("data-line", "20");
  await expect(playing).toBeInViewport();
  await expect(
    creator.locator('.ttml-line[data-line="0"]'),
  ).not.toBeInViewport();
});

test("TTML Creator stays on words being worked on while the song plays", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const first = creator.locator('.ttml-line[data-line="0"]');
  const play = (progress: number) =>
    page.evaluate((progress_ms) => {
      (window as any).__clientTest.emit({
        type: "playback",
        changed: false,
        observed_at: Date.now(),
        playback: {
          is_playing: true,
          progress_ms,
          shuffle_state: false,
          repeat_state: "track",
          device: {
            name: "Lyssna (test)",
            id: "local-device",
            is_active: true,
          },
          item: {
            id: "0123456789abcdefghijkl",
            uri: "spotify:track:0123456789abcdefghijkl",
            name: "Come & Go (with Marshmello)",
            artists: [
              { id: "a", name: "Juice WRLD" },
              { id: "b", name: "Marshmello" },
            ],
            album: { id: "0123456789abcdefghijkl", name: "Album", images: [] },
            duration_ms: 180000,
          },
        },
      });
    }, progress);

  await first
    .getByRole("button", { name: "lyric", exact: true })
    .click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Word actions" })).toBeVisible();
  await play(70_500);
  const playing = creator.locator(".ttml-line.playing");
  await expect(playing).toHaveAttribute("data-line", "20");
  await page.waitForTimeout(600);
  await expect(first).toBeInViewport();

  await page.keyboard.press("Escape");
  await first.locator(".ttml-chip-add").focus();
  await play(75_500);
  await expect(playing).not.toHaveAttribute("data-line", "20");
  await page.waitForTimeout(600);
  await expect(first).toBeInViewport();

  await first.locator(".ttml-chip-add").blur();
  await creator.getByLabel("Selected word", { exact: true }).focus();
  const typed = await playing.getAttribute("data-line");
  await play(80_500);
  await expect(playing).not.toHaveAttribute("data-line", typed!);
  await page.waitForTimeout(600);
  await expect(first).toBeInViewport();

  await creator.getByLabel("Selected word", { exact: true }).blur();
  const before = await playing.getAttribute("data-line");
  await play(90_500);
  await expect(playing).not.toHaveAttribute("data-line", before!);
  await expect(playing).toBeInViewport();
  await expect(first).not.toBeInViewport();
});

test("TTML Creator selects a line by its blank space and keeps it in view", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const row = creator.locator('.ttml-line[data-line="20"]');
  await row.scrollIntoViewIfNeeded();
  const cells = (await row.locator(".ttml-cells").boundingBox())!;
  const list = creator.locator(".ttml-lines");
  const scrolled = await list.evaluate((element) => element.scrollTop);
  await page.mouse.click(cells.x + cells.width - 4, cells.y + 4);
  await expect(row).toHaveClass(/\bcurrent\b/);
  await expect(row.locator(".ttml-unit").first()).toHaveClass(/\bselected\b/);
  const word = creator.locator('.ttml-line[data-line="21"] .ttml-unit').first();
  await word.click();
  await expect(word).toHaveClass(/\bselected\b/);
  await page.waitForTimeout(500);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled);
  await expect(creator.locator('.ttml-card[data-line="21"]')).toBeInViewport();
  await expect(creator.locator('.ttml-card[data-line="21"]')).toHaveClass(
    /\bcurrent\b/,
  );
  await expect(creator.locator(".ttml-card.current")).toHaveCount(1);
  await expect(
    creator.locator('.ttml-card[data-line="0"]'),
  ).not.toBeInViewport();
});

test("TTML Creator changes several selected lines at once", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-card");
  const total = await cards.count();
  const number = (index: number) =>
    cards.nth(index).locator(".ttml-card-number");
  await number(1).click({ modifiers: ["Control"] });
  await number(3).click({ modifiers: ["Shift"] });
  const bar = creator.getByRole("toolbar", { name: "Selected lines" });
  await expect(bar).toContainText("3 lines selected");
  await number(5).click({ modifiers: ["Control"] });
  await expect(bar).toContainText("4 lines selected");
  await number(5).click({ modifiers: ["Control"] });
  await expect(bar).toContainText("3 lines selected");
  await expect(cards.nth(2)).toHaveClass(/\bpicked\b/);
  await bar.getByRole("button", { name: "Background" }).click();
  for (const index of [1, 2, 3])
    await expect(cards.nth(index)).toHaveClass(/\bbackground\b/);
  await expect(cards.nth(0)).not.toHaveClass(/\bbackground\b/);
  await expect(cards.nth(4)).not.toHaveClass(/\bbackground\b/);
  await cards.nth(2).hover();
  await cards.nth(2).getByTitle("Second singer").click();
  for (const index of [1, 2, 3])
    await expect(cards.nth(index)).toHaveClass(/\bopposite\b/);
  await expect(cards.nth(4)).not.toHaveClass(/\bopposite\b/);
  await cards.nth(3).hover();
  await cards.nth(3).getByTitle("Background vocal").click();
  for (const index of [1, 2, 3])
    await expect(cards.nth(index)).not.toHaveClass(/\bbackground\b/);
  await expect(bar).toContainText("3 lines selected");
  await bar.getByRole("button", { name: "Delete" }).click();
  await expect(cards).toHaveCount(total - 3);
  await expect(bar).toHaveCount(0);
  // A plain click selects one whole line; Delete removes it.
  const second = await cards.nth(1).locator(".ttml-word").allTextContents();
  await number(0).click();
  await expect(bar).toContainText("1 line selected");
  await page.keyboard.press("Delete");
  await expect(cards).toHaveCount(total - 4);
  await expect(cards.nth(0).locator(".ttml-word")).toHaveText(second);
});

test("TTML Creator imports and exports other lyric formats", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByLabel("Lyric file to import").setInputFiles({
    name: "song.qrc",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "[1000,900]For (1000,300)ev(1300,200)er(1500,400)\n[2000,600](ooh)(2000,600)",
    ),
  });
  const cards = creator.locator(".ttml-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1)).toHaveClass(/\bbackground\b/);
  const words = cards.first().locator(".ttml-word");
  const units = cards.first().locator(".ttml-unit");
  await expect(words).toHaveText(["For", "ev", "er"]);
  await expect(units.nth(2)).toHaveClass(/\bjoined\b/);
  await units.nth(2).click();
  await page.keyboard.press("F2");
  const field = creator.getByLabel("Selected word", { exact: true });
  await expect(field).toHaveValue("er");
  await field.fill("oops");
  await page.keyboard.press("Escape");
  await expect(field).not.toBeFocused();
  await expect(words).toHaveText(["For", "ev", "er"]);
  await units.nth(1).click();
  await page.keyboard.press("Control+Delete");
  await expect(words).toHaveText(["For", "er"]);
  await expect(units.nth(1)).not.toHaveClass(/\bjoined\b/);
  await page.keyboard.press("Control+z");
  await expect(words).toHaveText(["For", "ev", "er"]);
  await expect(creator.locator(".ttml-progress")).toHaveText("4/4 timed");

  await creator.getByTitle("Save lyrics file").click();
  const saved = page.waitForEvent("download");
  await creator.getByRole("menuitem", { name: "Lyricify Syllable" }).click();
  const download = await saved;
  expect(download.suggestedFilename()).toBe(
    "Come & Go (with Marshmello) - Juice WRLD, Marshmello.lys",
  );
});

test("TTML Creator never starts from Spicy Lyrics or Apple Music lyrics", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "spicy_lyrics",
        synced: true,
        instrumental: false,
        lines: Array.from({ length: 30 }, (_, index) => {
          const start = 10000 + index * 3000;
          return {
            text: `I lyric ${index + 1}`,
            start_ms: start,
            end_ms: start + 3000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: ["I", " lyric", ` ${index + 1}`].map((text, word) => ({
              text,
              start_ms: start + word * 1000,
              end_ms: start + word * 1000 + 900,
            })),
          };
        }),
      },
    });
  });
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator).toBeVisible();
  await expect(creator.locator(".ttml-card")).toHaveCount(0);
  const current = creator
    .getByRole("group", { name: "Start from" })
    .getByRole("button", { name: /Current lyrics/ });
  await expect(current).toBeDisabled();
  await expect(current).toContainText(
    "Spicy Lyrics and Unison lyrics, and Apple Music lyrics that don't come through Lyssna, can't be used as a starting point",
  );
});

test("TTML Creator starts from Apple Music lyrics that came through Lyssna", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    host.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "apple_music",
        source_credit: {
          text: "Lyrics provided by Apple Music via Lyssna",
          url: "https://lyssna.org",
        },
        synced: true,
        instrumental: false,
        lines: Array.from({ length: 30 }, (_, index) => {
          const start = 10000 + index * 3000;
          return {
            text: `I lyric ${index + 1}`,
            start_ms: start,
            end_ms: start + 3000,
            translation: "",
            romanization: "",
            background: false,
            opposite: false,
            words: ["I", " lyric", ` ${index + 1}`].map((text, word) => ({
              text,
              start_ms: start + word * 1000,
              end_ms: start + word * 1000 + 900,
            })),
          };
        }),
      },
    });
  });
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator).toBeVisible();
  await expect(creator.locator(".ttml-card")).toHaveCount(30);
});

test("TTML Creator saves drafts with a time and keeps versions", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-extras");
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const card = creator.locator(".ttml-card").first();
  await expect(card.locator(".ttml-word").first()).toHaveText("I");
  await expect(creator.locator(".ttml-saved")).toHaveText("Not saved yet");
  await card.getByRole("button", { name: "lyric", exact: true }).click();
  await page.keyboard.press("F2");
  await creator.getByLabel("Selected word", { exact: true }).fill("song");
  await creator.getByLabel("Selected word", { exact: true }).press("Enter");
  await expect(creator.locator(".ttml-saved")).toHaveText(/^Saved \d/);

  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await expect(creator).toHaveCount(0);
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  await expect(creator.locator(".ttml-word", { hasText: "song" })).toHaveCount(
    1,
  );
  await expect(creator.locator(".ttml-saved")).toHaveText(/^Saved \d/);

  await creator.getByTitle("Saves and earlier versions").click();
  const saves = page.getByRole("dialog", { name: "TTML saves" });
  await expect(saves.locator("li")).toHaveCount(2);
  await expect(saves).toContainText("Come & Go (with Marshmello)");
  await saves.getByRole("button", { name: "Restore" }).click();
  await expect(saves).toHaveCount(0);
  await expect(page.getByText(/Restored the save from/)).toBeVisible();
});

test("light theme follows the setting and keeps lyrics and heroes dark", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await startClient(page, "playlist:0123456789abcdefghijkl");
  await openSettings(page, "Appearance");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await dialog.getByRole("combobox", { name: "Theme" }).selectOption("light");
  await dialog.screenshot({ path: "target/diagnostics/light-settings.png" });
  await page.keyboard.press("Escape");
  const scheme = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => getComputedStyle(node).colorScheme);
  await expect.poll(() => scheme("html")).toBe("light");
  await expect
    .poll(() =>
      page.evaluate(
        () => getComputedStyle(document.documentElement).backgroundColor,
      ),
    )
    .toBe("rgb(255, 255, 255)");
  expect(await scheme(".page-hero")).toBe("dark");
  expect(await scheme(".now-playing")).toBe("dark");
  await page.screenshot({ path: "target/diagnostics/light-playlist.png" });
  await page.locator(".track-row").first().click({ button: "right" });
  await page.screenshot({ path: "target/diagnostics/light-menu.png" });
  await page.keyboard.press("Escape");
  await page.getByPlaceholder("What do you want to play?").fill("song");
  await page.screenshot({ path: "target/diagnostics/light-search.png" });
  await page.getByRole("button", { name: "Home", exact: true }).first().click();
  await page.screenshot({ path: "target/diagnostics/light-home.png" });
  await openSettings(page, "Appearance");
  await dialog.getByRole("switch", { name: "Liquid Glass" }).check();
  await page.keyboard.press("Escape");
  await page.screenshot({ path: "target/diagnostics/light-glass.png" });
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Settings", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "target/diagnostics/light-glass-profile.png" });
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Liked Songs" })
    .first()
    .click({ button: "right" });
  await page.screenshot({ path: "target/diagnostics/light-glass-menu.png" });
});

test("Browse all opens categories with shelves, subcategories and more", async ({
  page,
}) => {
  await startClient(page, "home");
  const box = page.locator(".search-box");
  const border = () =>
    box.evaluate((node) => getComputedStyle(node).borderColor);
  const resting = await border();
  const browse = page.getByRole("button", { name: "Browse", exact: true });
  await expect(browse).toHaveAttribute("aria-pressed", "false");
  await browse.click();
  await expect(browse).toHaveAttribute("aria-pressed", "true");
  expect(await border()).toBe(resting);
  await page.getByLabel("Search Spotify").focus();
  await expect.poll(border).not.toBe(resting);
  await page.getByLabel("Search Spotify").blur();
  await expect(page.getByRole("heading", { name: "Browse all" })).toBeVisible();
  await expect(page.locator(".browse-tile")).toHaveText([
    "Music",
    "Pop",
    "Dance/Electronic",
  ]);
  // Long names wrap at the slash, never inside a word.
  const lines = await page
    .locator(".browse-tile", { hasText: "Dance" })
    .locator("span")
    .evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].map((rect) => Math.round(rect.top));
    });
  expect(new Set(lines).size).toBeLessThanOrEqual(2);
  await page.screenshot({ path: "target/diagnostics/browse-all.png" });
  await page.locator(".browse-tile", { hasText: "Music" }).click();
  await expect(page.locator(".browse-category-hero h1")).toHaveText("Music");
  await expect(
    page.getByRole("region", { name: "Playlists from our Editors" }),
  ).toBeVisible();
  await expect(page.locator(".browse-subcategories .browse-tile")).toHaveText([
    "Pop",
  ]);
  await page.screenshot({ path: "target/diagnostics/browse-category.png" });
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(
    page.getByRole("region", { name: "Featured Charts" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
  await page.locator(".browse-subcategories .browse-tile").click();
  await expect(page.locator(".browse-category-hero h1")).toHaveText("Pop");
  await page.getByTitle("Go back", { exact: true }).click();
  await expect(page.locator(".browse-category-hero h1")).toHaveText("Music");
});

test("top bar matches Spotify's sizes and spacing", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 864 });
  await startClient(page);
  const box = async (selector: string) =>
    (await page.locator(selector).first().boundingBox())!;
  const near = (value: number, target: number) =>
    expect(Math.abs(value - target)).toBeLessThan(1.5);
  // Measured from Spotify's Windows client, in CSS pixels.
  near((await box(".topbar")).height, 63);
  near((await box("main")).y, 63);
  const dots = await box(".app-menu-button svg");
  near(dots.x + dots.width / 2, 31.8);
  near(dots.y + dots.height / 2, 31.2);
  const back = await box(".history-buttons button:first-child svg");
  const forward = await box(".history-buttons button:last-child svg");
  near(back.x + (back.width * 11) / 24, 77.9);
  near(forward.x + (forward.width * 13) / 24, 112.1);
  near(back.height * (16 / 24), 16.7);
  const home = await box(".home-button");
  const search = await box(".search-box");
  near(home.width, 48);
  near(home.height, 48);
  near(search.height, 48);
  near(search.width, 471.5);
  near(search.x - (home.x + home.width), 8);
  near((home.x + search.x + search.width) / 2, 768);
  await page.screenshot({
    path: "target/diagnostics/topbar.png",
    clip: { x: 0, y: 0, width: 1536, height: 90 },
  });
});

test("recent searches open the song or artist menu on right-click", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const track = {
      id: "0123456789abcdefghij01",
      uri: "spotify:track:0123456789abcdefghij01",
      name: "Recent song",
      duration_ms: 180000,
      artists: [{ id: "0123456789abcdefghij02", name: "Recent artist" }],
      album: { id: "0123456789abcdefghij03", name: "Album", images: [] },
    };
    localStorage.setItem(
      "lyssna.recent-searches.test-user",
      JSON.stringify([
        {
          uri: track.uri,
          route: "track:0123456789abcdefghij01",
          name: track.name,
          subtitle: "Recent artist",
          kind: "Song",
          images: [],
          track,
        },
        {
          uri: "spotify:artist:0123456789abcdefghij02",
          route: "artist:0123456789abcdefghij02",
          name: "Recent artist",
          subtitle: "",
          kind: "Artist",
          images: [],
        },
      ]),
    );
  });
  await startClient(page);
  const search = page.getByPlaceholder("What do you want to play?");
  await search.focus();
  const list = page.getByRole("listbox", { name: "Recent searches" });
  const artistRow = list.locator(
    '.recent-search[data-context-name="Recent artist"]',
  );
  const playArtist = artistRow.getByRole("button", {
    name: "Play Recent artist",
  });
  await expect(playArtist).toHaveCSS("opacity", "0");
  await artistRow.hover();
  await expect(playArtist).toHaveCSS("opacity", "1");
  const [button, cover] = [
    (await playArtist.boundingBox())!,
    (await artistRow.locator(".cover").boundingBox())!,
  ];
  expect(Math.abs(button.x - cover.x)).toBeLessThan(1);
  expect(Math.abs(button.y - cover.y)).toBeLessThan(1);
  await playArtist.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "player" &&
            call.args?.request?.command === "play_home" &&
            call.args.request.context ===
              "spotify:artist:0123456789abcdefghij02",
        ),
      ),
    )
    .toBe(true);
  await list
    .locator(".recent-search", { hasText: "Recent song" })
    .click({ button: "right" });
  const queue = page.getByRole("menuitem", {
    name: "Add to queue",
    exact: true,
  });
  await expect(queue).toBeVisible();
  await expect(list).toBeVisible();
  await queue.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "player" &&
            call.args?.request?.command === "enqueue" &&
            call.args.request.uri === "spotify:track:0123456789abcdefghij01",
        ),
      ),
    )
    .toBe(true);
  await expect(list).toBeVisible();
  await expect(search).toBeFocused();
  await list
    .locator('.recent-search[data-context-name="Recent artist"]')
    .click({ button: "right" });
  await expect(
    page.getByRole("menu", { name: "artist actions" }),
  ).toBeVisible();
  await expect(list).toBeVisible();
});

test("hovering a suggestion shows a play button over its cover", async ({
  page,
}) => {
  await startClient(page);
  await page.getByPlaceholder("What do you want to play?").fill("song");
  const list = page.getByRole("listbox", { name: "Search suggestions" });
  const song = list.locator(".recent-search", { hasText: "Suggested song" });
  const play = song.getByRole("button", { name: "Play Suggested song" });
  await expect(play).toHaveCSS("opacity", "0");
  await song.hover();
  await expect(play).toHaveCSS("opacity", "1");
  const [button, cover] = [
    (await play.boundingBox())!,
    (await song.locator(".cover").boundingBox())!,
  ];
  expect(Math.abs(button.x - cover.x)).toBeLessThan(1);
  expect(Math.abs(button.y - cover.y)).toBeLessThan(1);
  await play.click();
  const artist = list.locator(
    '.recent-search[data-context-name="Suggested artist"]',
  );
  await artist.hover();
  await artist.getByRole("button", { name: "Play Suggested artist" }).click();
  await expect(list).toBeVisible();
  const requests = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter((call: any) => call.command === "player")
        .map((call: any) => call.args.request),
    );
  await expect
    .poll(async () => (await requests()).map((request: any) => request.command))
    .toEqual(expect.arrayContaining(["play", "play_home"]));
  const sent = await requests();
  expect(sent.find((request: any) => request.command === "play").uri).toBe(
    "spotify:track:0123456789abcdefghij01",
  );
  expect(
    sent.find((request: any) => request.command === "play_home").context,
  ).toBe("spotify:artist:0123456789abcdefghij02");
});

test("a suggested song has the song menu, a tick when saved and an inline E", async ({
  page,
}) => {
  await startClient(page);
  const search = page.getByPlaceholder("What do you want to play?");
  await search.fill("song");
  const list = page.getByRole("listbox", { name: "Search suggestions" });
  const row = list.locator(".recent-search", { hasText: "Suggested song" });
  const badge = row.locator(".explicit-badge");
  const subtitle = row.locator("small");
  const [mark, line] = [
    (await badge.boundingBox())!,
    (await subtitle.boundingBox())!,
  ];
  expect(mark.height).toBeLessThan(line.height + 1);
  expect(Math.abs(mark.x - line.x)).toBeLessThan(1);
  expect(
    Math.abs(mark.y + mark.height / 2 - (line.y + line.height / 2)),
  ).toBeLessThan(4);

  await row
    .getByRole("button", { name: "Save Suggested song to Liked Songs" })
    .click();
  const tick = row.getByRole("button", {
    name: "Remove Suggested song from Liked Songs",
  });
  await expect(tick.locator("svg")).toHaveAttribute("stroke", "#000");
  await page.mouse.move(700, 600);
  await expect(tick).toHaveCSS("color", "rgb(30, 215, 96)");
  await page.screenshot({ path: "target/diagnostics/suggestion-saved.png" });

  await row.click({ button: "right" });
  const queue = page.getByRole("menuitem", {
    name: "Add to queue",
    exact: true,
  });
  await expect(queue).toBeVisible();
  await expect(list).toBeVisible();
  await page.screenshot({ path: "target/diagnostics/suggestion-menu.png" });
  await queue.click();
  await expect(queue).toBeHidden();
  await expect(list).toBeVisible();
  await expect(search).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "player" &&
            call.args?.request?.command === "enqueue" &&
            call.args.request.uri === "spotify:track:0123456789abcdefghij01",
        ),
      ),
    )
    .toBe(true);
});

test("typing shows Spotify's suggestions; only Enter opens the search page", async ({
  page,
}) => {
  await startClient(page);
  const search = page.getByRole("textbox", {
    name: "Search Spotify",
    exact: true,
  });
  const searched = () =>
    page.evaluate(() =>
      (window as any).__clientTest.commands
        .filter(
          (entry: any) =>
            entry.command === "browse" && entry.args.key?.startsWith("search:"),
        )
        .map((entry: any) => entry.args.key),
    );
  const layout = () =>
    page.evaluate(() => {
      const box = document.querySelector(".search-box")!;
      const icon = box.querySelector(":scope > svg")!.getBoundingClientRect();
      const input = box.querySelector("input")!.getBoundingClientRect();
      return [icon.width, icon.left, input.left];
    });
  await page.mouse.move(0, 400);
  const resting = await layout();
  await page.locator(".search-box").hover();
  await expect(page.locator(".search-shortcut")).toHaveCSS("opacity", "1");
  expect(await layout()).toEqual(resting);
  await search.fill("DYK");
  const list = page.getByRole("listbox", { name: "Search suggestions" });
  await expect(list.getByRole("option")).toHaveText([
    "dyk",
    "dyk demo version",
    /Suggested artist\s*Artist/,
    /Suggested song\s*Song • Suggested artist/,
  ]);
  await page.waitForTimeout(400);
  expect(await searched()).toEqual([]);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands
          .filter((entry: any) => entry.command === "search_warm")
          .map((entry: any) => entry.args.query),
      ),
    )
    .toEqual(["DYK"]);
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  await expect(list.getByRole("option").nth(1)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await search.press("Enter");
  await expect(search).toHaveValue("dyk demo version");
  await expect(list).toBeHidden();
  await expect.poll(searched).toEqual(["search:dyk demo version"]);
  await search.fill("dykily");
  await expect(list).toBeVisible();
  await search.press("Enter");
  await expect(list).toBeHidden();
  await expect.poll(searched).toContain("search:dykily");
  await search.fill("");
  await search.fill("slow");
  await expect(page.getByLabel("Loading suggestions")).toBeVisible();
  await expect(list.getByRole("option").first()).toHaveText("slow");
  await page.screenshot({ path: "target/diagnostics/suggestions.png" });
  await search.fill("dy");
  await list.getByRole("option", { name: /Suggested song/ }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (call: any) =>
            call.command === "player" &&
            call.args?.request?.uri === "spotify:track:0123456789abcdefghij01",
        ),
      ),
    )
    .toBe(true);
});

test("TTML Creator reopens at the paused song position", async ({ page }) => {
  await startClient(page);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const emit = host.emit;
    host.emit = (payload: any) => {
      if (payload.type === "playback") host.lastPlayback = payload;
      return emit(payload);
    };
  });
  await playLyricTrack(page, false);
  const pauseAt = (progress_ms: number) =>
    page.evaluate((progress_ms) => {
      const host = (window as any).__clientTest;
      const last = host.lastPlayback;
      host.emit({
        ...last,
        observed_at: Date.now(),
        playback: { ...last.playback, is_playing: false, progress_ms },
      });
    }, progress_ms);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  const bar = page.locator(".player-extras");
  await bar.getByTitle("TTML Creator", { exact: true }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator).toBeVisible();
  await page.evaluate(() => {
    const line = (text: string, start_ms: number) => ({
      text,
      start_ms,
      end_ms: start_ms + 2000,
      words: [{ text, start_ms, end_ms: start_ms + 2000 }],
      romanization: "",
      translation: "",
      background: false,
      opposite: false,
    });
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [line("one", 1000), line("two", 30_000), line("three", 60_000)],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["<tt></tt>"], "song.ttml", { type: "application/ttml+xml" }),
    );
    const at = document.querySelector(".ttml-lines")!;
    at.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, dataTransfer: transfer }),
    );
    at.dispatchEvent(
      new DragEvent("drop", { bubbles: true, dataTransfer: transfer }),
    );
  });
  await expect(creator.locator(".ttml-unit")).toHaveText([
    /one/,
    /two/,
    /three/,
  ]);
  await page.getByRole("button", { name: "Spectrogram", exact: true }).click();
  const panel = page.getByRole("region", { name: "Spectrogram" });
  await expect(panel).toBeVisible();

  await bar.getByTitle("Lyrics", { exact: true }).click();
  await pauseAt(60_500);
  await page
    .locator(".ttml-draft-banner")
    .getByRole("button", { name: "Back to Creator" })
    .click();
  await expect(creator.locator(".ttml-line.current")).toHaveAttribute(
    "data-line",
    "2",
  );
  await expect(panel).toBeVisible();
  await expect
    .poll(() =>
      panel
        .locator(".ttml-spectrum-content")
        .evaluate((element) =>
          Math.round(-new DOMMatrix(getComputedStyle(element).transform).m41),
        ),
    )
    .toBeGreaterThan(1000);
});

test("per-song offsets add to the offset for all songs", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page, false);
  const saved = () =>
    page.evaluate(() => {
      const saves = (window as any).__clientTest.commands.filter(
        (entry: any) => entry.command === "save_settings",
      );
      const last = saves[saves.length - 1]?.args.settings;
      return {
        all: last?.lyric_offset_ms,
        songs: last?.lyric_song_offsets ?? {},
      };
    });
  await openSettings(page, "Lyrics");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await dialog.getByRole("button", { name: "+100", exact: true }).click();
  await expect.poll(saved).toEqual({ all: 100, songs: {} });
  await dialog.getByRole("radio", { name: "This song" }).click();
  const field = dialog.getByLabel("Offset in milliseconds");
  await expect(field).toHaveValue("0");
  await dialog.getByRole("button", { name: "-10", exact: true }).click();
  await dialog.getByRole("button", { name: "-10", exact: true }).click();
  const uri = "spotify:track:0123456789abcdefghijkl";
  await expect.poll(saved).toEqual({ all: 100, songs: { [uri]: -20 } });
  await field.fill("250");
  await field.press("Enter");
  await expect.poll(saved).toEqual({ all: 100, songs: { [uri]: 250 } });
  // Back on All songs, the slider shows the shared offset again.
  await dialog.getByRole("radio", { name: "All songs" }).click();
  await expect(field).toHaveValue("+100");
  await dialog
    .locator(".offset-setting")
    .screenshot({ path: "target/diagnostics/lyric-offset.png" });
  // Zero removes the song's own offset.
  await dialog.getByRole("radio", { name: "This song" }).click();
  await field.fill("0");
  await field.press("Enter");
  await expect.poll(saved).toEqual({ all: 100, songs: {} });
});

test("TTML Creator follows the lyrics timing offset", async ({ page }) => {
  await startClient(page);
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const emit = host.emit;
    host.emit = (payload: any) => {
      if (payload.type === "playback") host.lastPlayback = payload;
      return emit(payload);
    };
  });
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await openSettings(page, "Lyrics");
  await page.getByLabel("Timing offset").fill("500");
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await page.evaluate(() => {
    const host = (window as any).__clientTest;
    const last = host.lastPlayback;
    host.emit({
      ...last,
      observed_at: Date.now(),
      playback: { ...last.playback, is_playing: false, progress_ms: 10_000 },
    });
  });
  await expect(
    page.getByRole("region", { name: "TTML Creator" }).locator(".ttml-time"),
  ).toHaveText("00:10.500");
});

test("TTML Creator moves selected words to a new line", async ({ page }) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-card");
  const card = cards.first();
  const word = (name: string) =>
    card.getByRole("button", { name, exact: true });
  await expect(card.locator(".ttml-word")).toHaveText(
    "I am just a lyric line number 1".split(" "),
  );
  await word("just").click();
  await word("line").click({ modifiers: ["Control"] });
  await word("line").click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Move selected words to new line" })
    .click();
  await expect(card.locator(".ttml-word")).toHaveText(
    "I am a lyric number 1".split(" "),
  );
  await expect(cards.nth(1).locator(".ttml-word")).toHaveText(["Just", "line"]);
});

test("TTML Creator keyboard shortcuts select, duplicate and save", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-card");
  const total = await cards.count();
  const card = cards.first();
  await card.getByRole("button", { name: "am", exact: true }).click();
  await page.keyboard.press("Control+a");
  await expect(card.locator(".ttml-unit.chosen")).toHaveCount(0);
  await expect(
    creator.getByRole("toolbar", { name: "Selected lines" }),
  ).toContainText(`${total} lines selected`);
  await page.keyboard.press("Escape");
  await expect(creator.locator(".ttml-saved")).toHaveText("Not saved yet");
  await page.keyboard.press("Control+s");
  await expect(creator.locator(".ttml-saved")).toHaveText("Not saved yet");
  await page.keyboard.press("Control+d");
  await expect(cards).toHaveCount(total + 1);
  await expect(cards.nth(1).locator(".ttml-word")).toHaveText(
    await card.locator(".ttml-word").allTextContents(),
  );
  await expect(creator.locator(".ttml-saved")).toContainText("Saved");
  await page.keyboard.press("Control+d");
  await expect(cards).toHaveCount(total + 2);
  await page.keyboard.press("Control+s");
  await creator.getByTitle("Saves and earlier versions").click();
  await expect(
    page.locator(".ttml-dialog").getByRole("button", { name: "Restore" }),
  ).toHaveCount(2);
});

test("TTML Creator copies, pastes and duplicates picked lines, and undoes from controls", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const cards = creator.locator(".ttml-card");
  const total = await cards.count();
  const words = (index: number) =>
    cards.nth(index).locator(".ttml-word").allTextContents();
  const first = await words(0);
  const second = await words(1);
  const number = (index: number) =>
    cards.nth(index).locator(".ttml-card-number");
  await number(0).click({ modifiers: ["Control"] });
  await number(1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+d");
  await expect(cards).toHaveCount(total + 2);
  expect(await words(2)).toEqual(first);
  expect(await words(3)).toEqual(second);
  // A paste goes below the line picked last.
  await number(5).click({ modifiers: ["Control"] });
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "Pasted one\nPasted two");
    document.body.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  });
  await expect(cards).toHaveCount(total + 4);
  await expect(cards.nth(6).locator(".ttml-word")).toHaveText([
    "Pasted",
    "one",
  ]);
  await expect(cards.nth(7).locator(".ttml-word")).toHaveText([
    "Pasted",
    "two",
  ]);
  // Undo still works while a switch or untouched field has focus.
  await page.keyboard.press("Escape");
  await creator.locator("input[type=text], input:not([type])").first().focus();
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(total + 2);
  await page.getByRole("slider", { name: "Playback speed" }).first().focus();
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(total);
  await page.keyboard.press("Control+y");
  await expect(cards).toHaveCount(total + 2);
});

// Song time holds between the first two lines, so only the first line's
// words come to rest and nothing scrolls.
async function finishedLineRest(page: Page, view: string) {
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.mouse.move(2, 2);
  const start = await page.evaluate((uri) => {
    const host = (window as any).__clientTest;
    const line = (text: string, at: number) => {
      const words = text.split(" ").map((word, index, all) => ({
        text: index < all.length - 1 ? word + " " : word,
        start_ms: at + index * 300,
        end_ms: at + (index + 1) * 300,
      }));
      return {
        text,
        start_ms: at,
        end_ms: at + words.length * 300,
        translation: "",
        romanization: "",
        background: false,
        opposite: false,
        words,
      };
    };
    host.emit({
      type: "lyrics",
      uri,
      lyrics: {
        source: "Imported TTML",
        synced: true,
        instrumental: false,
        lines: [
          line("Hello there my old friend", 1000),
          line("Second line comes after it", 3000),
          line("Third line stays waiting", 6000),
        ],
      },
    });
    host.emit({
      type: "native_position",
      uri,
      position_ms: 1000,
      playing: true,
      observed_at: Date.now(),
    });
    return Date.now();
  }, track.uri);
  if (view === ".lyric-preview")
    await page.locator("footer").getByTitle("Lyrics", { exact: true }).click();
  const first = page.locator(`${view} .lyric-line`).first();
  await expect(first.locator(".lyric-syllable")).toHaveCount(5);
  const frames: {
    moving: boolean;
    x: number;
    y: number;
    ink: number;
  }[] = [];
  while (Date.now() - start < 8000) {
    await page.evaluate(
      ({ uri, at }) =>
        (window as any).__clientTest.emit({
          type: "native_position",
          uri,
          position_ms: at,
          playing: false,
          observed_at: Date.now(),
        }),
      { uri: track.uri, at: Math.min(2800, 1000 + Date.now() - start) },
    );
    const shot = (await first.screenshot({ animations: "allow" })).toString(
      "base64",
    );
    const info = await first.evaluate(async (element, shot) => {
      const img = new Image();
      img.src = `data:image/png;base64,${shot}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(img, 0, 0);
      const data = context.getImageData(0, 0, img.width, img.height).data;
      let sx = 0,
        sy = 0,
        sw = 0;
      for (let y = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++) {
          const v = data[(y * img.width + x) * 4];
          if (v > 60) {
            sx += x * v;
            sy += y * v;
            sw += v;
          }
        }
      return {
        moving:
          !!element.querySelector<HTMLElement>(".lyric-syllable")!.style.length,
        x: sx / sw,
        y: sy / sw,
        ink: sw,
      };
    }, shot);
    frames.push(info);
    if (frames.length > 1 && !info.moving && frames.at(-2)!.moving) break;
  }
  // The last frame of motion and the first at rest match.
  const [before, after] = frames.slice(-2);
  expect(before.moving && !after.moving).toBe(true);
  expect(Math.abs(after.x - before.x)).toBeLessThan(0.15);
  expect(Math.abs(after.y - before.y)).toBeLessThan(0.15);
  expect(Math.abs(after.ink / before.ink - 1)).toBeLessThan(0.005);
}

for (const [name, view] of [
  ["lyrics page", ".lyrics-page"],
  ["Now Playing lyrics", ".lyric-preview"],
])
  test(`finished lines in the ${name} stay put when their words rest`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    await finishedLineRest(page, view);
  });

test("device menu points at the Devices button, which turns green when open or playing elsewhere", async ({
  page,
}) => {
  await startClient(page);
  const button = page.locator(".player-bar").getByTitle("Devices");
  await expect(button).not.toHaveClass(/active|connected/);
  await button.click();
  const menu = page.locator(".device-menu");
  await expect(button).toHaveClass(/\bactive\b/);
  await expect(menu.locator("h3")).toHaveCSS("text-align", "center");
  await expect(menu.locator(".device-row.current strong")).toHaveCSS(
    "color",
    "rgb(30, 215, 96)",
  );
  const arrow = (await page.locator(".device-menu-arrow").boundingBox())!;
  const box = (await button.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(
    Math.abs(arrow.x + arrow.width / 2 - (box.x + box.width / 2)),
  ).toBeLessThan(2);
  expect(arrow.y + arrow.height).toBeLessThan(box.y);
  expect(menuBox.y + menuBox.height).toBeLessThan(box.y);
  await button.click();
  await expect(menu).toHaveCount(0);
  await expect(button).not.toHaveClass(/\bactive\b/);
  await page.evaluate(
    ({ base, track }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...base,
          item: track,
          is_playing: true,
          device: { id: "remote", name: "iPhone", is_active: true },
        },
        observed_at: Date.now(),
        changed: false,
      }),
    { base: emptyState.playback, track },
  );
  await expect(button).toHaveClass(/\bconnected\b/);
  await expect(button).toHaveCSS("color", "rgb(30, 215, 96)");
});

test("lyrics page pops Up next in for the last 30 seconds and skips to it", async ({
  page,
}) => {
  await startClient(page);
  const next = {
    ...track,
    id: "upnextsong".padEnd(22, "x"),
    uri: `spotify:track:${"upnextsong".padEnd(22, "x")}`,
    name: "Dracula",
  };
  await page.evaluate(
    ({ track, next, playback }) => {
      const host = (window as any).__clientTest;
      host.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          progress_ms: 0,
        },
        observed_at: Date.now(),
        changed: true,
      });
      host.emit({
        type: "playing_details",
        uri: track.uri,
        details: { artists: track.artists, queue: [next], queued: 0 },
      });
      host.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          source: "spotify",
          synced: true,
          instrumental: false,
          lines: [
            {
              text: "Only line",
              start_ms: 1000,
              end_ms: 3000,
              background: false,
              opposite: false,
              words: [],
              translation: "",
              romanization: "",
            },
          ],
        },
      });
    },
    { track, next, playback: emptyState.playback },
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  const card = page.locator(".lyrics-up-next");
  await expect(page.locator(".lyric-end-credits")).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.evaluate(
    ({ track, playback }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          progress_ms: track.duration_ms - 20000,
        },
        observed_at: Date.now(),
        changed: true,
      }),
    { track, playback: emptyState.playback },
  );
  await expect(
    page.locator(".lyric-end-credits .lyrics-up-next"),
  ).toBeVisible();
  await expect(card).toContainText("Up Next");
  await expect(card).toContainText("Dracula");
  await card.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "player")
            .at(-1)?.args.request,
      ),
    )
    .toMatchObject({ command: "skip_to", uri: next.uri });
  await page.evaluate(
    ({ track, playback }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: true,
          progress_ms: track.duration_ms - 20000,
          repeat_state: "track",
        },
        observed_at: Date.now(),
        changed: true,
      }),
    { track, playback: emptyState.playback },
  );
  await expect(card).toHaveCount(0);
});

test("the Now playing card's credits never cover lines still to come", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await startClient(page);
  const line = (start: number, text: string) => ({
    text,
    start_ms: start,
    end_ms: start + 2000,
    background: false,
    opposite: false,
    words: [],
    translation: "",
    romanization: "",
  });
  const lines = [
    ...Array.from({ length: 12 }, (_, index) =>
      line(1000 + index * 2000, `Line ${index} with a few more words to wrap`),
    ),
    line(25000, "Ooh-ooh-ooh-ooh"),
    line(27000, "Ooh-ooh-ooh-ooh"),
  ];
  await page.evaluate(
    ({ track, playback }) =>
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: { ...track, duration_ms: 40000 },
          is_playing: false,
          progress_ms: 23500,
        },
        observed_at: Date.now(),
        changed: true,
      }),
    { track, playback: emptyState.playback },
  );
  await page.evaluate(
    ({ track, lines }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          source: "spotify",
          synced: true,
          instrumental: false,
          lines,
          songwriters: ["Chen Kordova", "Aviv Barenholtz", "Eytan Peled"],
        },
      }),
    { track, lines },
  );
  const card = page.locator(".now-playing .lyric-preview .lyric-scroll");
  await expect(card).toBeVisible();
  const covered = () =>
    card.evaluate((box) => {
      const credits = box.querySelector(":scope > .lyric-end-credits");
      const above = credits?.previousElementSibling;
      if (!credits || !above) return 0;
      return Math.round(
        above.getBoundingClientRect().bottom -
          credits.getBoundingClientRect().top,
      );
    });
  for (let check = 0; check < 8; check++) {
    expect(await covered()).toBeLessThanOrEqual(1);
    await page.waitForTimeout(150);
  }
});

test("the Now playing card keeps a line above the current one up to the end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await startClient(page);
  const lines = Array.from({ length: 16 }, (_, index) => ({
    text:
      index % 3
        ? `Life ${index}`
        : `A longer line ${index} that wraps onto two rows`,
    start_ms: 1000 + index * 2000,
    end_ms: 2900 + index * 2000,
    background: false,
    opposite: false,
    words: [],
    translation: "",
    romanization: "",
  }));
  const at = (progress: number) =>
    page.evaluate(
      ({ track, playback, progress }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: { ...track, duration_ms: 40000 },
            is_playing: false,
            progress_ms: progress,
          },
          observed_at: Date.now(),
          changed: true,
        }),
      { track, playback: emptyState.playback, progress },
    );
  await at(17500);
  await page.evaluate(
    ({ track, lines }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          source: "spotify",
          synced: true,
          instrumental: false,
          lines,
          songwriters: ["Chevelle", "Peter Loeffler"],
        },
      }),
    { track, lines },
  );
  const card = page.locator(".now-playing .lyric-preview .lyric-scroll");
  await expect(card).toBeVisible();
  const tops: number[] = [];
  for (let index = 9; index < lines.length; index++) {
    await at(lines[index].start_ms + 500);
    await page.waitForTimeout(1200);
    tops.push(
      await card.evaluate(
        (box, index) =>
          Math.round(
            box
              .querySelectorAll(":scope > .lyric-line")
              [index].getBoundingClientRect().top -
              box.getBoundingClientRect().top,
          ),
        index,
      ),
    );
  }
  for (const top of tops) expect(top).toBeGreaterThanOrEqual(30);
});

test("Now playing card credits let go when the lyrics scroll back up", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await startClient(page);
  const line = (start: number, text: string) => ({
    text,
    start_ms: start,
    end_ms: start + 2000,
    background: false,
    opposite: false,
    words: [],
    translation: "",
    romanization: "",
  });
  const lines = [
    ...Array.from({ length: 10 }, (_, index) =>
      line(1000 + index * 2000, `Line ${index}`),
    ),
    line(21000, "Let's all live in your imaginary life"),
    line(23000, "Life"),
    line(25000, "Life"),
    line(27000, "Life"),
  ];
  const at = (progress: number) =>
    page.evaluate(
      ({ track, playback, progress }) =>
        (window as any).__clientTest.emit({
          type: "playback",
          playback: {
            ...playback,
            item: { ...track, duration_ms: 40000 },
            is_playing: false,
            progress_ms: progress,
          },
          observed_at: Date.now(),
          changed: true,
        }),
      { track, playback: emptyState.playback, progress },
    );
  await at(27500);
  await page.evaluate(
    ({ track, lines }) =>
      (window as any).__clientTest.emit({
        type: "lyrics",
        uri: track.uri,
        lyrics: {
          source: "spotify",
          synced: true,
          instrumental: false,
          lines,
          songwriters: ["Chevelle", "Peter Loeffler"],
        },
      }),
    { track, lines },
  );
  const card = page.locator(".now-playing .lyric-preview .lyric-scroll");
  await expect(card).toBeVisible();
  await page.waitForTimeout(1500);
  await at(21500);
  const covered = () =>
    card.evaluate((box) => {
      const credits = box.querySelector(":scope > .lyric-end-credits");
      const above = credits?.previousElementSibling;
      if (!credits || !above) return 0;
      return Math.round(
        above.getBoundingClientRect().bottom -
          credits.getBoundingClientRect().top,
      );
    });
  await page.waitForTimeout(400);
  for (let check = 0; check < 8; check++) {
    expect(await covered()).toBeLessThanOrEqual(1);
    await page.waitForTimeout(150);
  }
});

// Room below the credits keeps the scroll resting above the end, with the
// current line holding it, as long pages do.
for (const room of [0, 320])
  test(`credits in view stay whole when a pause's dots open near the end (${room}px below)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await startClient(page);
    await page.addStyleTag({
      content: `.lyrics-page .lyric-scroll > .lyric-end-credits { margin-bottom: ${room}px; }`,
    });
    await page.evaluate(
      (settings) =>
        (window as any).__clientTest.emit({
          type: "settings",
          settings: {
            ...settings,
            lyrics_pinned_footer: "no_writers",
            lyric_size: 20,
          },
        }),
      emptyState.settings,
    );
    const line = (start: number, text: string) => ({
      text,
      start_ms: start,
      end_ms: start + 2000,
      background: false,
      opposite: false,
      words: [],
      translation: "",
      romanization: "",
    });
    const lines = [
      ...Array.from({ length: 30 }, (_, index) =>
        line(1000 + index * 2000, `Line ${index}`),
      ),
      line(75000, "Closing line"),
      line(77000, "Closing line two"),
      line(79000, "Closing line three"),
    ];
    const emitAt = (progress: number) =>
      page.evaluate(
        ({ track, playback, progress }) =>
          (window as any).__clientTest.emit({
            type: "playback",
            playback: {
              ...playback,
              item: { ...track, duration_ms: 84000 },
              is_playing: false,
              progress_ms: progress,
            },
            observed_at: Date.now(),
            changed: true,
          }),
        { track, playback: emptyState.playback, progress },
      );
    await emitAt(58000);
    await page.evaluate(
      ({ track, lines }) =>
        (window as any).__clientTest.emit({
          type: "lyrics",
          uri: track.uri,
          lyrics: {
            source: "spotify",
            synced: true,
            instrumental: false,
            lines,
            songwriters: ["Writer One", "Writer Two"],
          },
        }),
      { track, lines },
    );
    await page.getByTitle("Lyrics", { exact: true }).click();
    const scroller = page.locator(".lyrics-page .lyric-scroll");
    const credits = page.locator(
      ".lyrics-page .lyric-scroll > .lyric-end-credits",
    );
    const overhang = () =>
      page.evaluate(() => {
        const box = document
          .querySelector(".lyrics-page .lyric-scroll")!
          .getBoundingClientRect();
        const end = document
          .querySelector(".lyrics-page .lyric-scroll > .lyric-end-credits")!
          .getBoundingClientRect();
        return Math.round(end.bottom - box.bottom);
      });
    await expect(credits).toBeVisible();
    await expect(scroller).toBeVisible();
    await expect.poll(overhang).toBeLessThanOrEqual(1);
    // Played on, not a seek: the last line before the pause scrolls in, then
    // the dots open as it ends.
    const resting = () =>
      scroller.evaluate(
        (box) =>
          new Promise<number>((resolve) => {
            const from = box.scrollTop;
            setTimeout(() => resolve(Math.abs(box.scrollTop - from)), 300);
          }),
      );
    await emitAt(59500);
    await page.waitForTimeout(1500);
    await expect.poll(resting).toBe(0);
    await emitAt(60800);
    // Read after layout, as painted: a later observer runs after the view's.
    const worst = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const box = document.querySelector(".lyrics-page .lyric-scroll")!;
          const end = box.querySelector(":scope > .lyric-end-credits")!;
          let worst = 0;
          const read = () => {
            const off =
              end.getBoundingClientRect().bottom -
              box.getBoundingClientRect().bottom;
            // The lyrics running into the pinned credits.
            const into =
              (
                end.previousElementSibling as HTMLElement
              ).getBoundingClientRect().bottom -
              end.getBoundingClientRect().top;
            worst = Math.max(worst, Math.abs(off - first), into - firstInto);
          };
          const firstInto =
            (end.previousElementSibling as HTMLElement).getBoundingClientRect()
              .bottom - end.getBoundingClientRect().top;
          const first =
            end.getBoundingClientRect().bottom -
            box.getBoundingClientRect().bottom;
          const observer = new ResizeObserver(read);
          box
            .querySelectorAll(".lyric-wait")
            .forEach((row) => observer.observe(row));
          setTimeout(() => {
            observer.disconnect();
            resolve(Math.round(worst * 100) / 100);
          }, 1200);
        }),
    );
    await emitAt(61600);
    // The lyrics may graze the credits' top padding by a few pixels while
    // the scroll catches up with the growth; the text never meets.
    expect(await worst).toBeLessThanOrEqual(3);
    // Held credits are at the end, so the bottom fade never covers them.
    await expect(scroller).toHaveAttribute("data-hold-end", "");
    await scroller.evaluate((box) => box.setAttribute("data-at-end", "false"));
    await expect(scroller).toHaveCSS("--lyric-end-alpha", "1");
    await expect(
      page.locator(".lyric-wait:not([aria-hidden='true'])"),
    ).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect.poll(overhang).toBeLessThanOrEqual(1);
  });

const noLyricsAs = async (page: Page, account: object) => {
  await page.addInitScript(
    (account) => ((window as any).__lyssnaAccount = account),
    account,
  );
  await startClient(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  await page.evaluate((uri) => {
    (window as any).__clientTest.emit({
      type: "lyric_error",
      uri,
      message: "No lyrics found for this song",
    });
  }, track.uri);
  await expect(
    page.getByRole("heading", { name: "No lyrics yet" }),
  ).toBeVisible();
};

const commandArgs = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      (window as any).__clientTest.commands
        .filter((entry: any) => entry.command === name)
        .map((entry: any) => entry.args),
    name,
  );

async function creatorAs(page: Page, account: { role: string; tier: number }) {
  await page.addInitScript(
    (account) => ((window as any).__lyssnaAccount = account),
    account,
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator).toBeVisible();
  return creator;
}

const showLyssnaLyrics = (page: Page) =>
  page.evaluate(() => {
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "lyssna",
        synced: true,
        instrumental: false,
        lines: [{ startTimeMs: 0, words: "Papa-paparazzi" }],
      },
    });
  });

test("the TTML Creator can mark a song with lyrics instrumental after asking", async ({
  page,
}) => {
  const creator = await creatorAs(page, { role: "uploader", tier: 1 });
  // Lyrics from another source: an uploader sends the mark to review.
  await creator.getByRole("button", { name: "Mark instrumental" }).click();
  await expect(commandArgs(page, "lyssna_submit")).resolves.toEqual([]);
  await creator
    .getByRole("button", { name: "Hide its lyrics for everyone?" })
    .click();
  await expect
    .poll(async () =>
      (await commandArgs(page, "lyssna_submit")).map((args: any) => [
        args.ttml ?? null,
        args.track.uri,
      ]),
    )
    .toEqual([[null, "spotify:track:0123456789abcdefghijkl"]]);
});

test("Trusted members mark a song Lyssna has lyrics for instrumental at once", async ({
  page,
}) => {
  const creator = await creatorAs(page, { role: "user", tier: 3 });
  await showLyssnaLyrics(page);
  await creator.getByRole("button", { name: "Mark instrumental" }).click();
  await creator
    .getByRole("button", { name: "Hide its lyrics for everyone?" })
    .click();
  await expect
    .poll(async () =>
      (await commandArgs(page, "lyssna_mark_instrumental")).map((args: any) => [
        args.instrumental,
        args.track.uri,
      ]),
    )
    .toEqual([[true, "spotify:track:0123456789abcdefghijkl"]]);
  expect(await commandArgs(page, "lyssna_submit")).toEqual([]);
});

test("listeners signed out of Lyssna can request lyrics but not mark instrumental", async ({
  page,
}) => {
  await noLyricsAs(page, null as any);
  await expect(
    page.getByRole("button", { name: "Mark instrumental" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Request lyrics" }).click();
  await expect
    .poll(async () => (await commandArgs(page, "lyssna_request_lyrics")).length)
    .toBe(1);
});

test("Trusted members send a song without lyrics as instrumental", async ({
  page,
}) => {
  await noLyricsAs(page, { role: "user", tier: 3 });
  await page.getByRole("button", { name: "Mark instrumental" }).click();
  await expect
    .poll(async () =>
      (await commandArgs(page, "lyssna_submit")).map((args: any) => [
        args.ttml ?? null,
        args.track.uri,
      ]),
    )
    .toEqual([[null, track.uri]]);
  await expect(
    page.getByText("Sent to Lyssna for review as instrumental."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open TTML Creator" }).click();
  await expect(
    page
      .getByRole("region", { name: "TTML Creator" })
      .getByRole("button", { name: "Mark instrumental" }),
  ).toBeVisible();
});

test("admins can choose an account to upload lyrics as", async ({ page }) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    (window as any).__lyssnaAccount = {
      id: "u1",
      username: "Arashii",
      role: "admin",
      reputation: 5,
      tier_name: "Trusted",
      email_verified: true,
    };
    test.answers = {
      ...test.answers,
      lyssna_act_as: null,
      lyssna_act_as_find: [
        {
          id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0",
          username: "Reserved Artist",
          reserved: true,
        },
      ],
      lyssna_act_as_set: {
        id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0",
        username: "Reserved Artist",
        until: Date.now() + 4 * 60 * 60 * 1000,
      },
    };
  });
  await openSettings(page);
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await expect(
    dialog.getByText("Upload as another account", { exact: true }).first(),
  ).toBeVisible();
  await dialog.getByLabel("Account name or user ID").fill("Reserved");
  await dialog.getByRole("button", { name: "Reserved Artist" }).click();
  await expect(
    dialog.getByText("Uploading as Reserved Artist", { exact: true }).first(),
  ).toBeVisible();
  expect(await commandArgs(page, "lyssna_act_as_find")).toEqual([
    { query: "Reserved" },
  ]);
  expect(await commandArgs(page, "lyssna_act_as_set")).toEqual([
    { id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0", username: "Reserved Artist" },
  ]);
  await dialog
    .getByRole("button", { name: "Stop uploading as Reserved Artist" })
    .click();
  await expect(
    dialog.getByText("Upload as another account", { exact: true }).first(),
  ).toBeVisible();
  expect(await commandArgs(page, "lyssna_act_as_clear")).toHaveLength(1);
});

test("TTML Creator matches a local file to an ISRC before it can be submitted", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = {
      ...test.answers,
      local_track_isrc: null,
      local_match_isrc: "USAT21811534",
    };
  });
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page.evaluate(
    ({ track, playback }) => {
      (window as any).__clientTest.emit({
        type: "playback",
        playback: {
          ...playback,
          item: {
            ...track,
            id: undefined,
            uri: "spotify:local:Panic:Pray:The+Greatest+Show:174",
            name: "The Greatest Show",
            artists: [{ name: "Panic! At The Disco", uri: "" }],
            is_local: true,
            on_disk: true,
          },
          is_playing: true,
        },
        observed_at: Date.now(),
        changed: true,
      });
    },
    { track, playback: emptyState.playback },
  );
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const submit = creator.getByRole("button", { name: /Submit to Lyssna/ });
  await expect(submit).toHaveAttribute(
    "title",
    "Match this local file to an ISRC first",
  );
  await creator.getByLabel("ISRC or Spotify link").fill("USAT21811534");
  await creator.getByRole("button", { name: "Match", exact: true }).click();
  await expect(creator.getByLabel("ISRC or Spotify link")).toHaveCount(0);
  await expect(submit).toHaveAttribute(
    "title",
    "Send these lyrics to Lyssna so everyone gets them",
  );
  const matched = await commandArgs(page, "local_match_isrc");
  expect(matched).toHaveLength(1);
  expect(matched[0].value).toBe("USAT21811534");
});

test("TTML Creator clears the whole draft after a second click", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-card").first()).toBeVisible();
  const clear = creator.getByRole("button", { name: "Clear draft" }).first();
  await clear.click();
  await expect(creator.locator(".ttml-card").first()).toBeVisible();
  await creator
    .getByRole("button", { name: "Click again to clear" })
    .first()
    .click();
  await expect(creator.locator(".ttml-card")).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(creator.locator(".ttml-card")).toHaveCount(0);
});

test("the lyrics toolbar chooses the lyrics source for the playing song", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = { ...test.answers, lyrics_song_source: "apple" };
  });
  await playLyricTrack(page, false);
  if (!(await page.locator(".lyrics-page").count()))
    await page.getByTitle("Lyrics", { exact: true }).click();
  const button = page.getByTitle("Lyrics source", { exact: true });
  const menu = page.getByRole("menu", { name: "Lyrics source" });
  const choose = async (name: string) => {
    await button.click();
    await menu.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(menu).toHaveCount(0);
  };
  await button.click();
  await expect(
    menu.getByRole("menuitemradio", { name: "Apple Music", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  const below = await menu.evaluate(
    (list) =>
      list.getBoundingClientRect().top >=
      document.querySelector('[data-icon="source"]')!.getBoundingClientRect()
        .bottom,
  );
  expect(below).toBe(true);
  await page.locator(".popover-dismiss").click();
  await expect(menu).toHaveCount(0);
  await expect(button).toHaveClass(/active/);
  await choose("lrc.red");
  await choose("Your source order");
  await expect(button).not.toHaveClass(/active/);
  expect(await commandArgs(page, "set_lyrics_song_source")).toEqual([
    { source: "lrcred" },
    { source: null },
  ]);
});

test("backing vocals get their word layers before they start", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(
    ({ uri, track, playback }) => {
      const host = (window as any).__clientTest;
      const line = (text: string, start: number, background: boolean) => ({
        text,
        start_ms: start,
        end_ms: 60_000,
        background,
        opposite: false,
        words: [{ text, start_ms: start, end_ms: 60_000 }],
      });
      host.emit({
        type: "lyrics",
        uri,
        lyrics: {
          source: "test",
          synced: true,
          instrumental: false,
          lines: [line("Lead", 0, false), line("Backing", 40_000, true)],
        },
      });
      host.emit({
        type: "playback",
        playback: {
          ...playback,
          item: track,
          is_playing: false,
          progress_ms: 5000,
        },
        observed_at: Date.now(),
        changed: false,
      });
    },
    { uri: track.uri, track, playback: emptyState.playback },
  );
  await page.getByTitle("Lyrics", { exact: true }).click();
  const backing = page.locator(".lyrics-page .lyric-line.background-vocal");
  await expect(page.locator(".lyrics-page .lyric-line.active")).toHaveCount(1);
  await expect(backing).not.toHaveClass(/active/);
  expect(
    await backing
      .locator(".lyric-syllable")
      .first()
      .evaluate((node) => getComputedStyle(node).willChange),
  ).toBe("transform");
});

test("TTML Creator resets a draft to source lyrics and labels its buttons when wide", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    const line = (text: string, start: number) => ({
      text,
      start_ms: start,
      end_ms: start + 1000,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: [{ text, start_ms: start, end_ms: start + 1000 }],
    });
    test.answers = {
      ...test.answers,
      source_lyrics: {
        source: "Apple Music",
        synced: true,
        instrumental: false,
        lines: [line("One", 0), line("beautiful", 1000), line("Three", 2000)],
      },
    };
  });
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-card").first()).toBeVisible();
  const saves = creator.getByTitle("Saves and earlier versions");
  await expect(saves.locator(".ttml-label")).toBeVisible();
  await creator.getByRole("button", { name: "Reset to source" }).click();
  await expect(creator.locator(".ttml-card")).toHaveCount(3);
  expect(await commandArgs(page, "source_lyrics")).toHaveLength(1);
  // The source stays as it came, without the automatic splits.
  await expect(
    page.getByText("Auto fetch is paused for this draft"),
  ).toBeVisible();
  await expect(creator.locator(".ttml-word")).toHaveText([
    "One",
    "beautiful",
    "Three",
  ]);
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(saves.locator(".ttml-label")).toBeHidden();
  await expect(saves).toBeVisible();
});

test("the account menu switches to, adds and removes accounts signed in here", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    test.answers = {
      ...test.answers,
      saved_accounts: [
        { id: "test-user", display_name: "Test Listener" },
        { id: "second", display_name: "Second Account", images: [] },
        { id: "third", display_name: "Third Account", images: [] },
      ],
      remove_account: null,
      switch_account: null,
    };
    test.emit({
      type: "providers",
      connected_providers: [{ id: "spotify", state: "connected" }],
    });
  });
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Account" });
  await expect(menu.locator(".profile-account")).toHaveCount(2);
  await menu
    .getByRole("button", { name: "Remove Third Account from Lyssna" })
    .click();
  await expect(menu.locator(".profile-account")).toHaveCount(1);
  await menu.getByRole("menuitem", { name: "Second Account" }).click();
  await expect(menu).toHaveCount(0);
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add account" }).click();
  expect(await commandArgs(page, "remove_account")).toEqual([{ id: "third" }]);
  expect(await commandArgs(page, "switch_account")).toEqual([
    { id: "second" },
    { id: null },
  ]);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "signed_out",
      switching: true,
      restoring: true,
    }),
  );
  await expect(page.locator(".setup-dialog")).toHaveCount(0);
  await expect(page.locator(".track-row")).toHaveCount(0);
});

test("Spotify Free caps quality at High and Soloist hides crossfade, keeping the choices", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Playback");
  const crossfade = page.locator(".setting-row", {
    hasText: "Crossfade songs",
  });
  await expect(crossfade).toBeVisible();
  await page.getByLabel("Play through Spotify Soloist").click();
  await page
    .getByRole("dialog", { name: "Starting Spotify Soloist" })
    .getByRole("button", { name: "Hide" })
    .click();
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "account_plan", free: true }),
  );
  await openSettings(page, "Playback");
  const quality = page.getByLabel("Streaming quality", { exact: true });
  await expect(quality.locator('option[value="lossless"]')).toHaveCount(0);
  await expect(
    page.locator(".setting-row", { hasText: "Streaming quality" }),
  ).toContainText("Spotify Free plays up to High");
  await expect(crossfade).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({ type: "account_plan", free: false }),
  );
  await expect(quality.locator('option[value="lossless"]')).toHaveCount(1);
});

test("snow falls behind a winter song's lyrics only in its season", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page);
  await page.getByTitle("Lyrics", { exact: true }).click();
  const snow = page.locator(".lyrics-page .lyrics-snowfall");
  const season = (startsInDays: number, endsInDays: number) =>
    page.evaluate(
      ([starts, ends]) => {
        const local = (days: number) => {
          const date = new Date(Date.now() + days * 86_400_000);
          const pad = (value: number) => String(value).padStart(2, "0");
          return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
        };
        const host = (window as any).__clientTest;
        host.emit({
          type: "lyrics",
          uri: "spotify:track:0123456789abcdefghijkl",
          lyrics: {
            source: "lyssna",
            synced: true,
            instrumental: false,
            lines: [
              {
                text: "Snow is falling",
                start_ms: 1000,
                end_ms: 3000,
                background: false,
                opposite: false,
                words: [],
              },
            ],
            winter: { starts: local(starts), ends: local(ends) },
          },
        });
      },
      [startsInDays, endsInDays],
    );
  await season(-1, 1);
  await expect(snow).toHaveCount(1);
  await season(1, 2);
  await expect(snow).toHaveCount(0);
  await season(-1, 1);
  await expect(snow).toHaveCount(1);
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, lyrics_snowfall: false },
      }),
    emptyState.settings,
  );
  await expect(snow).toHaveCount(0);
});

test("TTML Creator keeps Genius's sections when it starts from nothing", async ({
  page,
}) => {
  await page.addInitScript(
    () => ((window as any).__lyssnaAccount = { id: "me", role: "user" }),
  );
  await startClient(page);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page.evaluate(() => {
    (window as any).__geniusText =
      "[Verse 1]\nFrom Genius one\n[Chorus]\nFrom Genius two";
  });
  await playLyricTrack(page, false);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: { source: "none", synced: false, instrumental: false, lines: [] },
    }),
  );
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await creator
    .getByRole("menuitem", { name: "Lyrics from Genius", exact: true })
    .click();
  await expect(creator.getByLabel("Lyrics text")).toHaveValue(
    "[Verse]\nFrom Genius one\n[Chorus]\nFrom Genius two",
  );
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(creator.locator(".ttml-part")).toHaveText(["Verse", "Chorus"]);
});

test("TTML Creator's Genius asks for a Lyssna sign-in and sends lines in the API's shape", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-line").first()).toBeVisible();
  const genius = creator.getByRole("button", { name: "Sign in for Genius" });
  await genius.click();
  await expect(
    page.getByText("Sign in to Lyssna in Settings to use Genius"),
  ).toBeVisible();
  await expect(creator.getByRole("menu")).toHaveCount(0);
  const asked = () =>
    page.evaluate(
      () =>
        (window as any).__clientTest.commands.filter((call: any) =>
          call.command.startsWith("genius_"),
        ).length,
    );
  expect(await asked()).toBe(0);

  // Signed in, the draft goes to Lyssna with sungBy renamed and the rest as it is.
  await page.evaluate(() => {
    (window as any).__lyssnaAccount = { id: "me", role: "user" };
    window.dispatchEvent(new Event("focus"));
  });
  await page
    .locator(".player-extras")
    .getByTitle("Lyrics", { exact: true })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await creator.getByRole("button", { name: "Genius", exact: true }).click();
  await page.evaluate(() => {
    (window as any).__geniusAlign = (request: any) => {
      (window as any).__geniusAsked = request;
      throw "Too many Genius requests. Try again in 15 seconds";
    };
  });
  await creator.getByRole("menuitem", { name: "Sections from Genius" }).click();
  await expect(
    page.getByText("Too many Genius requests. Try again in 15 seconds"),
  ).toBeVisible();
  const request = await page.evaluate(() => (window as any).__geniusAsked);
  expect(request.mode).toBe("sections");
  expect(request.lines.length).toBeGreaterThan(0);
  expect(JSON.stringify(request.lines)).not.toContain("sungBy");
  expect(request.lines[0].units[0]).toHaveProperty("text");
});

test("Discord status for the TTML Creator needs a Discord-linked Lyssna account and the switch", async ({
  page,
}) => {
  await startClient(page);
  await playLyricTrack(page, false);
  await openSettings(page, "Tools");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  await dialog
    .getByRole("switch", { name: "TTML Creator", exact: true })
    .check();
  const discord = dialog.getByRole("switch", {
    name: "Show syncing on Discord",
  });
  await expect(dialog).toContainText(
    "Sign in to Lyssna with Discord to use this.",
  );
  await dialog.getByRole("button", { name: "Close settings" }).click();
  await page.evaluate(() => {
    (window as any).__lyssnaAccount = { id: "me", role: "user", discord: true };
  });
  await openSettings(page, "Tools");
  await expect(dialog).not.toContainText("Sign in to Lyssna with Discord");
  await discord.check();
  await dialog.getByRole("button", { name: "Close settings" }).click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as any).__clientTest.commands
              .filter((entry: any) => entry.command === "ttml_presence")
              .at(-1)?.args.presence?.song,
        ),
      { timeout: 10_000 },
    )
    .toBe("Come & Go (with Marshmello)");
  await page.getByRole("region", { name: "TTML Creator" }).waitFor();
  await page.getByTitle("Lyrics", { exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands
            .filter((entry: any) => entry.command === "ttml_presence")
            .at(-1)?.args.presence,
      ),
    )
    .toBeNull();
});

test("the profile chip beside search opens the Lyssna account", async ({
  page,
}) => {
  await startClient(page);
  await openSettings(page, "Appearance");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  // Signed out, it starts the Lyssna sign-in from General's Account section.
  const signIn = dialog.getByRole("button", { name: "Sign in to Lyssna" });
  await expect(signIn).toHaveText("Sign in");
  await signIn.click();
  await expect(
    dialog.getByRole("tab", { name: "General", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => commandArgs(page, "lyssna_sign_in")).toHaveLength(1);
  const avatar = "https://artwork.example.test/lyssna-avatar.svg";
  await page.evaluate(
    (avatar_url) =>
      ((window as any).__lyssnaAccount = {
        id: "me",
        username: "Arashii",
        role: "user",
        reputation: 1,
        tier_name: "New",
        email_verified: true,
        avatar_url,
      }),
    avatar,
  );
  await openSettings(page, "Appearance");
  const chip = dialog.getByRole("button", { name: "Lyssna account, Arashii" });
  await expect(chip).toHaveText("Arashii");
  await expect(chip.locator("img")).toHaveAttribute("src", avatar);
  // Chip, search and close share one height and line, in that order.
  const boxes = await Promise.all(
    [
      chip,
      dialog.locator(".lyrics-settings-search"),
      dialog.getByRole("button", { name: "Close settings" }),
    ].map(async (element) => (await element.boundingBox())!),
  );
  for (const box of boxes) {
    expect(box.height).toBe(boxes[0].height);
    expect(box.y).toBe(boxes[0].y);
  }
  expect(boxes[0].x + boxes[0].width).toBeLessThan(boxes[1].x);
  expect(boxes[1].x + boxes[1].width).toBeLessThan(boxes[2].x);
  // The name's capitals, not its font's padded line box, sit in the middle.
  const offset = await chip.evaluate((button) => {
    const name = button.querySelector("span")!.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return name.top + name.height / 2 - (box.top + box.height / 2);
  });
  expect(
    await chip
      .locator("span")
      .evaluate((name) => getComputedStyle(name).textBoxTrim),
  ).toBe("trim-both");
  // Windows display scaling keeps the capitals centred too.
  const cdp = await page.context().newCDPSession(page);
  const viewport = page.viewportSize()!;
  for (const scale of [1.25, 1.5, 2]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      ...viewport,
      deviceScaleFactor: scale,
      mobile: false,
    });
    const shift = await chip.evaluate((button) => {
      const name = button.querySelector("span")!.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return name.top + name.height / 2 - (box.top + box.height / 2);
    });
    expect(Math.abs(shift), `name offset at ${scale}x`).toBeLessThanOrEqual(1);
  }
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  expect(Math.abs(offset)).toBeLessThanOrEqual(1);
  await dialog.screenshot({ path: "target/diagnostics/settings-dialog.png" });
  await chip.click();
  await expect(
    dialog.getByRole("tab", { name: "General", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByText("New · 1 reputation")).toBeVisible();
  expect(await commandArgs(page, "lyssna_sign_in")).toHaveLength(1);
  // Glass and light theme keep the same header.
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, liquid_glass: true, theme: "light" },
      }),
    emptyState.settings,
  );
  await openSettings(page, "Appearance");
  await page.waitForTimeout(500);
  await dialog.screenshot({
    path: "target/diagnostics/settings-dialog-glass-light.png",
  });
  await page.setViewportSize({ width: 900, height: 600 });
  for (const tab of ["General", "Appearance", "Lyrics", "Advanced"]) {
    await openSettings(page, tab);
    const overflow = await dialog
      .locator(".lyrics-settings-scroll")
      .evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow, `${tab} at 900×600`).toBeLessThan(1);
  }
});

test("Advanced resets settings to their defaults after asking, keeping sign-ins", async ({
  page,
}) => {
  await startClient(page);
  const saved = [{ id: "mine", name: "Mine", values: {} }];
  await page.evaluate(
    ({ settings, saved }) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: {
          ...settings,
          client_id: "developer-client",
          offline_location: "E:\Music",
          lyric_size: 48,
          liquid_glass: true,
          lyrics_background: "none",
          lyrics_animator: { preset: "custom", saved },
        },
      }),
    { settings: emptyState.settings, saved },
  );
  await openSettings(page, "Advanced");
  const dialog = page.getByRole("dialog", { name: "Lyssna settings" });
  const ask = page.getByRole("alertdialog", { name: "Reset Lyssna?" });
  const saves = async () => (await commandArgs(page, "save_settings")).length;
  const before = await saves();
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(ask).toBeVisible();
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await ask.screenshot({ path: "target/diagnostics/settings-reset.png" });
  // Escape and Cancel close only the question and change nothing.
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  expect(await saves()).toBe(before);
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await ask.getByRole("button", { name: "Reset all settings" }).click();
  await expect(ask).toHaveCount(0);
  await expect(dialog).toBeVisible();
  // Fields left out are saved as their defaults; the developer setup,
  // download folder and saved animator presets stay.
  const { settings } = (await commandArgs(page, "save_settings")).at(-1);
  expect(settings).toMatchObject({
    client_id: "developer-client",
    offline_location: "E:\Music",
    lyrics_animator: { saved },
  });
  expect(settings.lyrics_animator).not.toHaveProperty("preset");
  expect(settings).not.toHaveProperty("lyric_size");
  expect(settings).not.toHaveProperty("liquid_glass");
  expect(settings).not.toHaveProperty("lyrics_background");
  for (const command of [
    "lyssna_sign_out",
    "disconnect_provider",
    "sign_out",
    "remove_account",
  ])
    expect(await commandArgs(page, command), command).toHaveLength(0);
});

test("authors whose syncs were pulled are told how to ask for copies, once", async ({
  page,
}) => {
  await page.addInitScript(() => ((window as any).__pulledSyncs = "author-1"));
  await startClient(page);
  const notice = page.getByRole("alertdialog", {
    name: "Request copies of your Spicy Lyrics syncs",
  });
  await expect(notice).toBeVisible();
  // The shade covers the top bar too.
  const shade = await page.locator(".pulled-syncs-backdrop").boundingBox();
  expect(shade!.y).toBe(0);
  await page.screenshot({ path: "target/diagnostics/pulled-syncs.png" });
  await notice.getByRole("button", { name: "Open request form" }).click();
  await expect(notice).toHaveCount(0);
  const opened = await page.evaluate(() =>
    (window as any).__clientTest.commands
      .filter((entry: any) => entry.command === "open_link")
      .map((entry: any) => entry.args.url),
  );
  expect(opened).toEqual(["https://lyssna.org/spicy-email-request-generate"]);
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest?.commands.filter(
            (entry: any) => entry.command === "lyssna_pulled_syncs",
          ).length ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  await page.waitForTimeout(200);
  await expect(notice).toHaveCount(0);
});

test("the Soloist device pick opens the Spotify app on this computer", async ({
  page,
}) => {
  await startClient(page);
  await page.evaluate(() => {
    const test = (window as any).__clientTest;
    const invoke = (window as any).__TAURI_INTERNALS__.invoke;
    (window as any).__TAURI_INTERNALS__.invoke = async (
      command: string,
      args: any,
    ) => {
      if (command === "spotify_app_installed") return true;
      if (command === "open_spotify_app") {
        test.commands.push({ command, args });
        return undefined;
      }
      return invoke(command, args);
    };
  });
  const soloist = (status: unknown, prompt = false) =>
    page.evaluate(
      ({ status, prompt }) =>
        (window as any).__clientTest.emit({
          type: "soloist",
          status,
          keys_refused: true,
          prompt,
        }),
      { status, prompt },
    );
  await soloist(null, true);
  await page
    .getByRole("alertdialog", { name: "This account needs Spotify Soloist" })
    .getByRole("button", { name: "Set up Soloist" })
    .click();
  await soloist({ state: "needs_pairing" });
  const pick = page.getByRole("alertdialog", {
    name: "Pick “Lyssna Player” once",
  });
  const phone = pick.getByText("Open the Spotify app on your phone");
  await expect(pick).toContainText("Connect to a device");
  await expect(phone).toBeHidden();
  await pick.getByRole("button", { name: "Open Spotify" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) => entry.command === "open_spotify_app",
        ),
      ),
    )
    .toBe(true);
  await pick.getByText("Use your phone instead").click();
  await expect(phone).toBeVisible();
});

test("a refused account opens the Soloist setup guide, which follows each step", async ({
  page,
}) => {
  await startClient(page);
  const soloist = (status: unknown, prompt = false) =>
    page.evaluate(
      ({ status, prompt }) =>
        (window as any).__clientTest.emit({
          type: "soloist",
          status,
          keys_refused: true,
          prompt,
        }),
      { status, prompt },
    );
  await soloist(null, true);
  const guide = page.getByRole("alertdialog", {
    name: "This account needs Spotify Soloist",
  });
  await expect(guide).toBeVisible();
  // Mandatory: no way to dismiss it before Soloist is set up.
  await expect(guide.getByRole("button", { name: "Not now" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.click(10, 500);
  await expect(guide).toBeVisible();
  await guide.getByRole("button", { name: "Set up Soloist" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) =>
            entry.command === "save_settings" && entry.args.settings.soloist,
        ),
      ),
    )
    .toBe(true);
  await soloist({ state: "needs_key" });
  const keyStep = page.getByRole("alertdialog", {
    name: "Add your Soloist API key",
  });
  const key = keyStep.getByLabel("Soloist API key");
  await key.fill("not a key");
  await expect(keyStep.getByRole("alert")).toContainText(
    "doesn't look like a Soloist API key",
  );
  await expect(
    keyStep.getByRole("button", { name: "Save key" }),
  ).toBeDisabled();
  await key.fill("abcdEFGH1234_-.xyz");
  await keyStep.getByRole("button", { name: "Save key" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__clientTest.commands.find(
            (entry: any) => entry.command === "soloist_key",
          )?.args.key,
      ),
    )
    .toBe("abcdEFGH1234_-.xyz");
  await soloist({ state: "installing" });
  const download = page.getByRole("alertdialog", {
    name: "Downloading Spotify Soloist",
  });
  await expect(download).toBeVisible();
  await expect(download.getByRole("button")).toHaveCount(0);
  await soloist({ state: "needs_pairing" });
  await expect(
    page.getByRole("alertdialog", { name: "Pick “Lyssna Player” once" }),
  ).toBeVisible();
  await soloist({ state: "ready" });
  const done = page.getByRole("alertdialog", { name: "Soloist is ready" });
  await done.getByRole("button", { name: "Done" }).click();
  await expect(done).toHaveCount(0);
});

async function showConnectionPill(page: Page) {
  await page.evaluate(
    (settings) =>
      (window as any).__clientTest.emit({
        type: "settings",
        settings: { ...settings, show_connection_status: true },
      }),
    emptyState.settings,
  );
}

test("Connection pill shows each service and copies diagnostics", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__presetAnswers = {
      connection_check: {
        checked_at: Date.UTC(2026, 11, 21, 18, 4),
        version: "0.9.0",
        os: "windows",
        arch: "x86_64",
        probes: [
          {
            id: "lyssna_api",
            label: "Lyssna API",
            health: "ok",
            status: 200,
            latency_ms: 84,
            detail: "Healthy",
          },
          {
            id: "lyssna_key",
            label: "App key",
            health: "ok",
            status: 200,
            latency_ms: 91,
            detail: "Accepted",
          },
          {
            id: "lyssna_account",
            label: "Lyssna account",
            health: "down",
            status: null,
            latency_ms: 8003,
            detail: "Cannot reach Lyssna: Timed out",
          },
          {
            id: "website",
            label: "lyssna.org",
            health: "ok",
            status: 200,
            latency_ms: 62,
            detail: "Reachable",
          },
          {
            id: "updates",
            label: "Update server",
            health: "ok",
            status: 200,
            latency_ms: 47,
            detail: "Reachable",
          },
          {
            id: "spotify",
            label: "Spotify servers",
            health: "ok",
            status: 401,
            latency_ms: 38,
            detail: "Reachable",
          },
          {
            id: "lyrics_provider",
            label: "Lyrics provider",
            health: "skipped",
            status: null,
            latency_ms: null,
            detail: "Not configured",
          },
        ],
      },
    };
  });
  await startClient(page);
  await expect(page.locator(".connection-pill")).toHaveCount(0);
  await showConnectionPill(page);
  const pill = page.locator(".connection-pill");
  await expect(pill).toHaveText("Issues", { timeout: 10_000 });
  await pill.click();
  const panel = page.getByRole("dialog", { name: "Connection status" });
  await expect(panel).toContainText("Cannot reach Lyssna: Timed out");
  await expect(panel).toContainText("Player");
  await page.waitForTimeout(300);
  if (process.env.CONNECTION_SHOTS)
    await page.screenshot({
      path: `${process.env.CONNECTION_SHOTS}/connection-dark.png`,
      clip: { x: 900, y: 0, width: 700, height: 700 },
    });
  const offsets = await page.evaluate(() =>
    [
      [".connection-pill", ".connection-label"],
      [".connection-pill", ".connection-dot"],
      [".connection-copy", ".connection-copy span"],
      [".connection-copy", ".connection-copy svg"],
    ].map(([box, inner]) => {
      const outer = document.querySelector(box)!.getBoundingClientRect();
      const text = document.querySelector(inner)!.getBoundingClientRect();
      return text.top + text.height / 2 - (outer.top + outer.height / 2);
    }),
  );
  for (const offset of offsets) expect(Math.abs(offset)).toBeLessThan(0.6);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await panel.getByRole("button", { name: "Copy diagnostics" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(
    "- Lyssna account: DOWN (8003 ms) — Cannot reach Lyssna: Timed out",
  );
  expect(copied).toContain("Version 0.9.0 · Windows x86_64");
  if (process.env.CONNECTION_SHOTS) {
    await page.evaluate(() =>
      document.querySelector(".application")?.classList.add("liquid-glass"),
    );
    await page.waitForTimeout(300);
    await page.screenshot({
      path: `${process.env.CONNECTION_SHOTS}/connection-glass.png`,
      clip: { x: 900, y: 0, width: 700, height: 700 },
    });
  }
});

test("Connection pill shows the API ping when everything is healthy", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const ok = (id: string, label: string, latency_ms: number) => ({
      id,
      label,
      health: "ok",
      status: 200,
      latency_ms,
      detail: "Reachable",
    });
    (window as any).__presetAnswers = {
      connection_check: {
        checked_at: Date.UTC(2026, 11, 21, 18, 4),
        version: "0.9.0",
        os: "windows",
        arch: "x86_64",
        probes: [
          ok("lyssna_api", "Lyssna API", 84),
          ok("lyssna_key", "App key", 16),
          ok("lyssna_account", "Lyssna account", 781),
          ok("website", "lyssna.org", 75),
          ok("updates", "Update server", 68),
          ok("spotify", "Spotify servers", 129),
          ok("lyrics_provider", "Lyrics provider", 20),
        ],
      },
    };
  });
  await startClient(page);
  await showConnectionPill(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "native",
      ready: true,
      status: "Lyssna (test) ready",
    }),
  );
  const pill = page.locator(".connection-pill");
  await expect(pill).toHaveText("84 ms", { timeout: 10_000 });
  await expect(pill).toHaveClass(/\bok\b/);
  if (process.env.CONNECTION_SHOTS) {
    await pill.click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: `${process.env.CONNECTION_SHOTS}/connection-ok.png`,
      clip: { x: 900, y: 0, width: 700, height: 640 },
    });
  }
});

test("Connection pill says when a service is rate limiting", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__presetAnswers = {
      connection_check: {
        checked_at: Date.UTC(2026, 11, 21, 18, 4),
        version: "0.9.0",
        os: "windows",
        arch: "x86_64",
        probes: [
          {
            id: "lyssna_api",
            label: "Lyssna API",
            health: "ok",
            status: 200,
            latency_ms: 84,
            detail: "Healthy",
          },
          {
            id: "spotify_web_api",
            label: "Spotify Web API",
            health: "degraded",
            status: 401,
            latency_ms: 38,
            detail:
              "Rate limited by Spotify; retry in 12 min. Playback still works",
          },
        ],
      },
    };
  });
  await startClient(page);
  await showConnectionPill(page);
  await page.evaluate(() =>
    (window as any).__clientTest.emit({
      type: "native",
      ready: true,
      status: "Lyssna (test) ready",
    }),
  );
  const pill = page.locator(".connection-pill");
  await expect(pill).toHaveText("Rate limited", { timeout: 10_000 });
  await pill.click();
  await expect(
    page.getByRole("dialog", { name: "Connection status" }),
  ).toContainText("retry in 12 min");
  if (process.env.CONNECTION_SHOTS) {
    await page.waitForTimeout(300);
    await page.screenshot({
      path: `${process.env.CONNECTION_SHOTS}/connection-rate.png`,
      clip: { x: 960, y: 0, width: 640, height: 300 },
    });
  }
});

test("Advanced settings turn the connection pill on, off by default", async ({
  page,
}) => {
  await startClient(page);
  await expect(page.locator(".connection-pill")).toHaveCount(0);
  await openSettings(page, "Advanced");
  const toggle = page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("switch", { name: "Show connection status" });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__clientTest.commands.some(
          (entry: any) => entry.args?.settings?.show_connection_status === true,
        ),
      ),
    )
    .toBe(true);
});

async function openTtmlCreator(page: Page) {
  await openSettings(page, "Tools");
  await page.getByRole("switch", { name: "TTML Creator", exact: true }).check();
  await page
    .getByRole("dialog", { name: "Lyssna settings" })
    .getByRole("button", { name: "Close settings" })
    .click();
  await page
    .locator(".player-extras")
    .getByTitle("TTML Creator", { exact: true })
    .click();
  return page.getByRole("region", { name: "TTML Creator" });
}

/** A pending submission whose saves and decisions the test can look at. */
async function hostSubmission(page: Page, own = false) {
  await page.addInitScript((own) => {
    const host = window as any;
    host.__lyssnaAccount = { id: "me", role: own ? "user" : "reviewer" };
    const submission = {
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_id: "1b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      song_title: "Come & Go",
      kind: "new",
      head_revision_id: "opened",
      submitter_id: own ? "me" : "u2",
      submitter_name: "newcomer",
      submitter_tier: 1,
      status: own ? "changes_requested" : "pending",
      decided_by: own ? "rev" : undefined,
      proposed_links: [
        { platform: "spotify", external_id: "0123456789abcdefghijkl" },
      ],
      major_rewrite: false,
      light_review: false,
      priority: true,
      submitted_at: new Date().toISOString(),
      head_score: 0,
      head_votes: 0,
    };
    host.__reviewCalls = [];
    host.__lyssnaReview = (args: any) => {
      const { method, path } = args;
      if (method !== "get" && !path.endsWith("/review-lock"))
        host.__reviewCalls.push(args);
      if (path.startsWith("/v1/queue"))
        return path.includes("priority") ? [submission] : [];
      if (path.startsWith("/v1/me/submissions")) return own ? [submission] : [];
      if (path.startsWith("/v1/me/notifications")) return [];
      if (path.endsWith("/review-lock")) return { lock: null };
      if (path.endsWith("/comments")) return [];
      if (method === "put" && path.endsWith("/ttml")) {
        submission.head_revision_id = "corrected";
        return { ...submission };
      }
      if (path.endsWith("/ttml")) return "<tt></tt>";
      if (path.endsWith("/approve")) {
        if (host.__refuseApproval) throw new Error("Lyssna is busy");
        return { ...submission, status: "approved" };
      }
      if (path === `/v1/submissions/${submission.id}`) return { ...submission };
      return null;
    };
  }, own);
}

async function answerSubmittedLines(page: Page) {
  await page.evaluate(() => {
    (window as any).__clientTest.answers = {
      parse_lyric_file: {
        lines: [
          {
            text: "submitted line",
            start_ms: 1000,
            end_ms: 2400,
            words: [
              { text: "submitted ", start_ms: 1000, end_ms: 1600 },
              { text: "line", start_ms: 1600, end_ms: 2400 },
            ],
            romanization: "",
            translation: "",
            background: false,
            opposite: false,
          },
        ],
        source: "file",
        instrumental: false,
        synced: true,
      },
    };
  });
}

test("Fix and approve saves the corrections before publishing them", async ({
  page,
}) => {
  await hostSubmission(page);
  await startClient(page);
  await playLyricTrack(page);
  await page.getByRole("button", { name: /^Review submissions/ }).click();
  const panel = page.getByRole("region", { name: "Review" });
  await panel.getByRole("button", { name: /Come & Go/ }).click();
  await answerSubmittedLines(page);
  await panel.getByRole("button", { name: "Open in editor" }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const words = creator.locator(".ttml-card .ttml-word");
  await expect(words).toHaveText(["submitted", "line"]);
  await panel.getByRole("radio", { name: "Approve" }).click();
  await panel.getByRole("radio", { name: "Minor fixes" }).click();
  const approve = panel.getByRole("button", { name: "Approve", exact: true });
  const fix = panel.getByRole("button", { name: "Fix and approve" });
  await expect(approve).toBeEnabled();
  await expect(fix).toBeDisabled();

  await words.nth(1).click();
  await page.keyboard.press("Delete");
  await expect(words).toHaveText(["submitted"]);
  await expect(approve).toBeDisabled();
  await page.evaluate(() => ((window as any).__refuseApproval = true));
  await fix.click();
  await expect(panel.getByRole("alert")).toContainText(
    "Your corrections are saved. Approve to publish them.",
  );
  const calls = () => page.evaluate(() => (window as any).__reviewCalls);
  const id = "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44";
  const [saved, refused] = await calls();
  expect(saved).toMatchObject({
    method: "put",
    path: `/v1/submissions/${id}/ttml`,
    body: { expected_head_revision_id: "opened" },
  });
  expect(saved.body.ttml).toContain("submitted");
  expect(saved.body.ttml).not.toContain(">line<");
  expect(refused.path).toBe(`/v1/submissions/${id}/approve`);

  await page.evaluate(() => ((window as any).__refuseApproval = false));
  await expect(fix).toBeDisabled();
  await approve.click();
  await expect(
    page.getByText("Approved Come & Go.", { exact: true }),
  ).toBeVisible();
  const all = await calls();
  expect(all).toHaveLength(3);
  expect(all[2].body).toMatchObject({
    grade: 2,
    expected_head_revision_id: "corrected",
  });
  expect(await commandArgs(page, "lyssna_submit")).toEqual([]);
});

test("a review's corrections stay tied to it after a restart", async ({
  page,
}) => {
  await hostSubmission(page);
  await startClient(page);
  await playLyricTrack(page);
  await page.getByRole("button", { name: /^Review submissions/ }).click();
  const panel = page.getByRole("region", { name: "Review" });
  await panel.getByRole("button", { name: /Come & Go/ }).click();
  await answerSubmittedLines(page);
  await panel.getByRole("button", { name: "Open in editor" }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  const words = creator.locator(".ttml-card .ttml-word");
  await expect(words).toHaveText(["submitted", "line"]);
  await words.nth(1).click();
  await page.keyboard.press("Delete");
  await expect(words).toHaveText(["submitted"]);
  await page.waitForTimeout(600);

  await page.reload();
  await playLyricTrack(page);
  await openTtmlCreator(page);
  await expect(words).toHaveText(["submitted"]);
  await expect(
    creator.locator("button", { hasText: "Submit to Lyssna" }),
  ).toHaveCount(0);
  await creator
    .getByRole("button", { name: "Reset to submitted lyrics" })
    .click();
  await expect(words).toHaveText(["submitted", "line"]);
  expect(await commandArgs(page, "source_lyrics")).toEqual([]);
  await page.keyboard.press("Control+z");
  await expect(words).toHaveText(["submitted"]);
});

test("requested changes go back to the submission they were asked for", async ({
  page,
}) => {
  await hostSubmission(page, true);
  await startClient(page);
  await playLyricTrack(page);
  await answerSubmittedLines(page);
  await page.getByRole("button", { name: "What's New" }).click();
  const panel = page.locator(".whats-new-panel");
  await panel.getByRole("button", { name: /Sync feedback/ }).click();
  await panel.getByRole("button", { name: /Come & Go/ }).click();
  await panel.getByRole("button", { name: "Open in editor" }).click();
  const creator = page.getByRole("region", { name: "TTML Creator" });
  await expect(creator.locator(".ttml-card .ttml-word")).toHaveText([
    "submitted",
    "line",
  ]);
  await creator.locator("button", { hasText: "Submit to Lyssna" }).click();
  await expect
    .poll(async () => (await commandArgs(page, "lyssna_submit"))[0]?.resend)
    .toEqual({
      id: "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44",
      revision: "opened",
    });
});

test("undoing Clear brings back the credit, and uploads leave out a linked video's delay", async ({
  page,
}) => {
  await page.addInitScript(
    () => ((window as any).__lyssnaAccount = { id: "me", role: "user" }),
  );
  await startClient(page);
  await playLyricTrack(page, false);
  await page.evaluate(() => {
    const word = (text: string, start_ms: number) => ({
      text,
      start_ms,
      end_ms: start_ms + 400,
    });
    (window as any).__clientTest.emit({
      type: "lyrics",
      uri: "spotify:track:0123456789abcdefghijkl",
      lyrics: {
        source: "lyssna",
        synced: true,
        instrumental: false,
        offset_ms: 1500,
        apple_original: { apple_id: "1440857781", sha256: "a".repeat(64) },
        lines: [
          {
            text: "Test line",
            start_ms: 4500,
            end_ms: 5300,
            background: false,
            opposite: false,
            words: [word("Test ", 4500), word("line", 4900)],
            translation: "",
            romanization: "",
          },
        ],
      },
    });
  });
  const creator = await openTtmlCreator(page);
  await creator
    .getByRole("button", { name: "Start from current lyrics" })
    .click();
  const words = creator.locator(".ttml-card .ttml-word");
  await expect(words).toHaveText(["Test", "line"]);
  await creator.getByRole("button", { name: "Clear draft" }).first().click();
  await creator
    .getByRole("button", { name: "Click again to clear" })
    .first()
    .click();
  await expect(words).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(words).toHaveText(["Test", "line"]);
  await creator.locator("button", { hasText: "Submit to Lyssna" }).click();
  await expect
    .poll(async () => (await commandArgs(page, "lyssna_submit")).length)
    .toBe(1);
  const [sent] = await commandArgs(page, "lyssna_submit");
  expect(sent.appleOriginal).toEqual({
    apple_id: "1440857781",
    sha256: "a".repeat(64),
  });
  expect(sent.ttml).toMatch(/begin="(00:0?)?0?3\.000s?"/);
  expect(sent.ttml).not.toMatch(/begin="(00:0?)?0?4\.500s?"/);
});
