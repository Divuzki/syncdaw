import { describe, expect, it } from "vitest";
import { Arbiter, parseInput } from "./arbiter";
import { tuneAudio } from "./sdp";

const move = (x = 0.1) => ({ t: "move", x, y: 0.1 });
const down = { t: "down", b: 0, x: 0.2, y: 0.2 };
const up = { t: "up", b: 0, x: 0.3, y: 0.3 };

describe("Arbiter", () => {
  it("lets one person finish a drag before anyone else can move the mouse", () => {
    const a = new Arbiter();
    expect(a.handle("ada", "editor", down, 0)).toHaveLength(1);
    expect(a.handle("bo", "editor", move(), 5000)).toEqual([]);
    expect(a.handle("ada", "editor", up, 5001)).toHaveLength(1);
    expect(a.handle("bo", "editor", move(), 5100)).toEqual([]);
    expect(a.handle("bo", "editor", move(), 5900)).toHaveLength(1);
    expect(a.controller).toBe("bo");
  });
  it("ignores listeners entirely", () => {
    const a = new Arbiter();
    expect(a.handle("cy", "viewer", down)).toEqual([]);
    expect(a.controller).toBeNull();
  });
  it("releases held keys and buttons when someone drops out", () => {
    const seen: Array<string | null> = [];
    const a = new Arbiter((id) => seen.push(id));
    a.handle("ada", "owner", { t: "key", code: "ControlLeft", down: true }, 0);
    a.handle("ada", "owner", down, 1);
    expect(a.drop("bo")).toEqual([]);
    expect(a.drop("ada")).toEqual([{ t: "key", code: "ControlLeft", down: false }, { t: "up", b: 0, x: 0.2, y: 0.2 }]);
    expect(seen).toEqual(["ada", null]);
  });
  it("frees the controls when a release gets lost", () => {
    const a = new Arbiter();
    a.handle("ada", "owner", { t: "key", code: "KeyA", down: true }, 0);
    expect(a.tick(9000)).toEqual([]);
    expect(a.tick(11_000)).toEqual([{ t: "key", code: "KeyA", down: false }]);
    expect(a.controller).toBeNull();
  });
  it("won't let a refused press end someone else's", () => {
    const a = new Arbiter();
    a.handle("ada", "editor", move(), 0);
    expect(a.handle("bo", "editor", up, 5000)).toEqual([]);
    expect(a.controller).toBe("ada");
  });
});

it("parseInput rejects anything malformed", () => {
  for (const bad of [null, 1, "x", {}, { t: "move", x: 2, y: 0 }, { t: "move", x: NaN, y: 0 }, { t: "down", b: 5, x: 0, y: 0 }, { t: "key", code: "rm -rf", down: true }, { t: "key", code: "KeyA" }, { t: "text", text: "" }, { t: "text", text: "x".repeat(5000) }])
    expect(parseInput(bad)).toBeNull();
  expect(parseInput({ t: "wheel", x: 0, y: 0, dx: 0, dy: 1e9 })).toMatchObject({ dy: 2000 });
});

it("tuneAudio asks for stereo music, once", () => {
  const sdp = ["m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1", "m=video 9 UDP/TLS/RTP/SAVPF 96", ""].join("\r\n");
  const out = tuneAudio(sdp);
  expect(out).toContain("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=510000");
  expect(tuneAudio(out)).toBe(out);
});
