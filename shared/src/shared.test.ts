import { describe, expect, it } from "vitest";
import { DAWS, PLANS, cleanPath, isIgnoredFile, planForDaw } from "./index";

describe("cleanPath", () => {
  it.each([
    ["Song.flp", "Song.flp"],
    ["Samples\\Kick 01.wav", "Samples/Kick 01.wav"],
    ["Cafe\u0301.als", "Caf\u00e9.als"],
  ])("accepts %s", (input, out) => expect(cleanPath(input)).toBe(out));

  it.each(["", "/etc/passwd", "../x", "a/../../x", "a//b", "C:/x", "a/./b", "NUL", "con.txt", "a\u0000b", "what?.wav", "trailing.", ".syncdaw/state.json", "x".repeat(401)])(
    "rejects %j",
    (input) => expect(cleanPath(input)).toBeNull(),
  );
});

describe("catalog", () => {
  it("has unique ids and explains every DAW that can't run in the cloud", () => {
    expect(new Set(DAWS.map((d) => d.id)).size).toBe(DAWS.length);
    for (const d of DAWS) if (!d.cloudOs) expect(d.cloudNote).toBeTruthy();
  });
  it("offers open-source DAWs on the free plan and Windows DAWs on paid plans", () => {
    expect(planForDaw(DAWS.find((d) => d.id === "lmms")!)).toBe("free");
    expect(planForDaw(DAWS.find((d) => d.id === "fl-studio")!)).toBe("creator");
    expect(planForDaw(DAWS.find((d) => d.id === "logic-pro")!)).toBeNull();
  });
  it("never gives a higher plan less than a lower one", () => {
    const order = [PLANS.free, PLANS.creator, PLANS.studio];
    for (let i = 1; i < order.length; i++)
      for (const k of ["sessions", "people", "storageBytes", "studioSeconds"] as const)
        expect(order[i]!.limits[k]).toBeGreaterThan(order[i - 1]!.limits[k]);
  });
});

it("ignores scratch files but keeps music", () => {
  expect(isIgnoredFile("Song.flp")).toBe(false);
  expect(isIgnoredFile("a/.DS_Store")).toBe(true);
  expect(isIgnoredFile("kick.wav.asd")).toBe(true);
  expect(isIgnoredFile("recover.mmp")).toBe(true);
});
