import { expect, it, vi } from "vitest";
import { emptyState } from "./state";

const native = vi.hoisted(() => ({ reply: undefined as unknown }));
vi.mock("./bridge", () => ({ rpc: async () => native.reply }));

import {
  exportStandaloneSettings,
  prepareStandaloneImport,
} from "./settings-transfer";

it("keeps values only Lyssna Lyrics knows and names shared ones its way", async () => {
  vi.stubGlobal("localStorage", { length: 0, key: () => null });
  const settings = {
    ...emptyState.settings,
    lyrics_sections: false,
    cinema_lyrics: false,
    lyrics_popout_button: true,
    pinned_lyric_effects: ["animator" as const],
  };
  native.reply = {
    settings,
    lyrics: [],
    preserved: {
      standalone: {
        settings: {
          only_in_the_extension: 7,
          lyrics_section_display: "on",
          pinned_lyric_effects: ["romanized", "lyric_font"],
        },
      },
    },
  };
  const file = await exportStandaloneSettings();
  const written = file.standalone!.settings;
  expect(written).toMatchObject({
    only_in_the_extension: 7,
    lyrics_section_display: "off",
    cinema_lyrics: true,
    cinema_window: false,
    // Unpinned here since, so only the pin this app lacks comes back.
    pinned_lyric_effects: ["animator", "romanized"],
  });
  expect(prepareStandaloneImport(file).settings).toMatchObject({
    lyrics_sections: false,
    cinema_lyrics: false,
    lyrics_popout_button: true,
  });
});
