import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps the lodge sign-in and skips the animated landing page", () => {
  const html = readFileSync("public/landing.html", "utf8");
  const form = readFileSync("src/app/signin/SignInForm.tsx", "utf8");
  expect(html).not.toMatch(/<canvas|requestAnimationFrame|drawSquareAndCompass/i);
  expect(html).toContain('content="0; url=/study"');
  expect(html).toContain('href="/study"');
  expect(form).toContain("var(--brass)");
});
