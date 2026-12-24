import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The build target rewrites :dir() into a :lang() list that never matches
// lyrics, so right-to-left rules must key off the dir attribute.
it("styles never rely on :dir()", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  expect(css).not.toMatch(/:dir\(/);
});

// :has() on the root makes every change anywhere recheck the whole page,
// which slowed each TTML Creator tap by about 30 ms.
it("styles never use :has() on the root elements", () => {
  for (const file of ["./styles.css", "./ttml-creator.css"]) {
    const css = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(css).not.toMatch(
      /(^|[\s,}])(html|body|:root|#root|\.application)[.\w-]*:has\(/m,
    );
  }
});
