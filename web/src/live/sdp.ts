/**
 * WebRTC treats audio as speech unless told otherwise: mono, about 32 kbps.
 * This asks for stereo Opus at up to 510 kbps, which is what a mix deserves.
 */
export function tuneAudio(sdp: string): string {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`, "g"), (line, params: string) => (params.includes("stereo=1") ? line : `a=fmtp:${pt} ${params};stereo=1;sprop-stereo=1;maxaveragebitrate=510000`));
}
