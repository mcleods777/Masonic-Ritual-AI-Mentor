import { it, expect } from "vitest";
import { chunkCue, splitLine } from "../line-practice";

it("keeps sentences intact across titles, initials and long clauses", () => {
  const first = "Yesterday Mr. A.B. crossed the broad river, stopped beside a small tree and waited for his friends to return before walking back along the old road.";
  const second = "The friends arrived before dark and they all walked home together with the supplies they had collected.";
  expect(splitLine(`${first} ${second}`)).toEqual([first, second]);
  const single = Array(55).fill("blue").join(" ");
  expect(splitLine(single)).toEqual([single]);
});

it("keeps separate initials and the last cue with the scored phrase", () => {
  const parts = ["Today Mr. J.K. wrote and mailed", "the letter near home before dinner today"];
  const cue = "Tdy Mr J K wrt @ mld t ltr nr hm bfr dnr tdy";
  expect(chunkCue(cue, parts, 0, false)).toBe("Tdy Mr J K wrt @ mld");
  expect(chunkCue(cue, parts, 1, false)).toBe("t ltr nr hm bfr dnr tdy");
  expect(chunkCue(cue, parts, 1, true)).toBe(cue);
  expect(chunkCue(cue + " gd nt", [...parts, "good night"], 2, true)).toBe("t ltr nr hm bfr dnr tdy gd nt");
});
