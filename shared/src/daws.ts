/**
 * The DAWs an artist can choose from.
 *
 * `license` describes what the vendor allows:
 *  - "open":     free software. Every studio can ship with it, on any plan.
 *  - "personal": the artist needs their own license. It can only be offered as
 *                "included" after the vendor agrees in writing, and the operator
 *                then lists the DAW in INCLUDED_LICENSE_DAWS.
 */
export type StudioOs = "linux" | "windows";

export interface Daw {
  id: string;
  name: string;
  maker: string;
  /** Operating system of the cloud studio, or null when it can't run on Azure. */
  cloudOs: StudioOs | null;
  /** Computers that can host this DAW from the desktop app. */
  hostOn: Array<"mac" | "windows" | "linux">;
  license: "open" | "personal";
  licenseUrl?: string;
  /** Why the DAW can't run in the cloud, in words for artists. */
  cloudNote?: string;
}

export const DAWS: readonly Daw[] = [
  { id: "fl-studio", name: "FL Studio", maker: "Image-Line", cloudOs: "windows", hostOn: ["mac", "windows"], license: "personal", licenseUrl: "https://www.image-line.com/" },
  { id: "ableton-live", name: "Ableton Live", maker: "Ableton", cloudOs: "windows", hostOn: ["mac", "windows"], license: "personal", licenseUrl: "https://www.ableton.com/" },
  { id: "logic-pro", name: "Logic Pro", maker: "Apple", cloudOs: null, hostOn: ["mac"], license: "personal", cloudNote: "Logic Pro only runs on a Mac. Host the session from yours and everyone joins live." },
  { id: "reaper", name: "REAPER", maker: "Cockos", cloudOs: "linux", hostOn: ["mac", "windows", "linux"], license: "personal", licenseUrl: "https://www.reaper.fm/purchase.php" },
  { id: "bitwig-studio", name: "Bitwig Studio", maker: "Bitwig", cloudOs: "linux", hostOn: ["mac", "windows", "linux"], license: "personal", licenseUrl: "https://www.bitwig.com/" },
  { id: "studio-one", name: "Studio One", maker: "PreSonus", cloudOs: "windows", hostOn: ["mac", "windows"], license: "personal" },
  { id: "cubase", name: "Cubase", maker: "Steinberg", cloudOs: "windows", hostOn: ["mac", "windows"], license: "personal" },
  { id: "pro-tools", name: "Pro Tools", maker: "Avid", cloudOs: "windows", hostOn: ["mac", "windows"], license: "personal" },
  { id: "ardour", name: "Ardour", maker: "Ardour community", cloudOs: "linux", hostOn: ["mac", "windows", "linux"], license: "open" },
  { id: "lmms", name: "LMMS", maker: "LMMS community", cloudOs: "linux", hostOn: ["mac", "windows", "linux"], license: "open" },
  { id: "garageband", name: "GarageBand", maker: "Apple", cloudOs: null, hostOn: ["mac"], license: "personal", cloudNote: "GarageBand only runs on a Mac. Host the session from yours and everyone joins live." },
] as const;

export const dawById = (id: string): Daw | undefined => DAWS.find((d) => d.id === id);

/** What the "new session" screen needs to know about a DAW for the signed-in artist. */
export interface DawOption extends Daw {
  cloud: {
    available: boolean;
    /** Set when `available` is false. */
    reason?: "not_on_cloud" | "not_installed" | "studios_off" | "plan";
    /** "included" means the plan covers the license. */
    license: "included" | "own";
  };
}
