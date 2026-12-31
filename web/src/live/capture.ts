import { bridge } from "./bridge";

/** Records the screen and its sound untouched: no echo cancelling, no volume riding, no noise gate. */
const CLEAN: MediaTrackConstraints & Record<string, unknown> = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, sampleRate: 48_000 };

export async function captureDaw(): Promise<MediaStream> {
  // Linux studios play into a virtual sound card that shows up as the default input.
  const viaInput = bridge?.kind === "agent" && bridge.platform === "linux";
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 60, max: 60 }, displaySurface: "monitor" },
    audio: viaInput ? false : { ...CLEAN, suppressLocalAudioPlayback: false },
  } as DisplayMediaStreamOptions);
  if (viaInput) {
    const sound = await navigator.mediaDevices.getUserMedia({ audio: CLEAN }).catch((err) => (console.warn("no sound from this studio", err), null));
    sound?.getAudioTracks().forEach((t) => stream.addTrack(t));
  }
  return stream;
}
