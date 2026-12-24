import { expect, test } from "vitest";
import { allowedLink } from "./link-policy";

test("only listed sites become links", () => {
  expect(allowedLink("https://genius.com/a-lyrics")).toBe(
    "https://genius.com/a-lyrics",
  );
  expect(allowedLink("https://www.youtube.com/watch?v=a")).toBeTruthy();
  for (const url of [
    "https://genius.com.evil.example/",
    "https://user@genius.com/",
    "https://www.youtube.com/redirect?q=https://evil.example",
    "javascript:alert(1)",
  ])
    expect(allowedLink(url)).toBeUndefined();
});

test("Lyssna's list decides, down to addresses that forward", () => {
  const policy = {
    hosts: [
      {
        domain: "example.org",
        blocked_paths: ["/out"],
        blocked_params: ["next"],
      },
    ],
  };
  expect(allowedLink("https://example.org/outside", policy)).toBeTruthy();
  for (const url of [
    "https://example.org//%6fut/a",
    "https://example.org/a?next=//evil.example",
    "https://genius.com/",
  ])
    expect(allowedLink(url, policy)).toBeUndefined();
});
