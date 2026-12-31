import type { IceServer, Participant } from "@syncdaw/shared";
import { tuneAudio } from "./sdp";

interface Signal {
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
  /** Asks the offering side to rebuild a connection that failed. */
  restart?: true;
}
export interface Outgoing {
  daw: MediaStream | null;
  voice: MediaStream | null;
}

/**
 * One connection to one other person or studio.
 *
 * One side, always the same one, makes the offers, so the two can never talk
 * over each other. Three lanes (the DAW's picture, the DAW's sound, a voice)
 * are opened once, both ways, and left open. Hosting or unmuting only puts a
 * track into a lane, which takes effect at once and never renegotiates.
 */
export class Peer {
  readonly pc: RTCPeerConnection;
  /** Ordered, reliable: clicks and keys. */
  readonly input: RTCDataChannel;
  /** Unordered, lossy: pointer moves, where only the newest matters. */
  readonly pointer: RTCDataChannel;
  /** What arrives from the other side. Silent and dark until they send something. */
  readonly daw = new MediaStream();
  readonly voice = new MediaStream();
  private queue: Promise<unknown> = Promise.resolve();
  private early: RTCIceCandidateInit[] = [];
  private lanes: RTCRtpTransceiver[] = [];
  private sending: Outgoing = { daw: null, voice: null };

  constructor(
    readonly other: Participant,
    private offers: boolean,
    iceServers: IceServer[],
    private send: (data: Signal) => void,
    onInput: (raw: unknown) => void,
    onState: (s: RTCPeerConnectionState) => void,
  ) {
    const pc = (this.pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" }));
    this.input = pc.createDataChannel("input", { negotiated: true, id: 1 });
    this.pointer = pc.createDataChannel("pointer", { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 });
    for (const ch of [this.input, this.pointer])
      ch.onmessage = (m) => {
        if (typeof m.data !== "string" || m.data.length > 20_000) return;
        try {
          onInput(JSON.parse(m.data));
        } catch {
          // Not JSON, so not ours.
        }
      };
    pc.onicecandidate = ({ candidate }) => candidate && send({ candidate: candidate.toJSON() });
    pc.onconnectionstatechange = () => {
      onState(pc.connectionState);
      if (pc.connectionState !== "failed") return;
      if (this.offers) pc.restartIce();
      else send({ restart: true });
    };
    if (offers) {
      pc.onnegotiationneeded = () => void this.offer();
      this.open(["video", "audio", "audio"].map((kind) => pc.addTransceiver(kind, { direction: "sendrecv" })));
    }
  }

  private open(lanes: RTCRtpTransceiver[]) {
    this.lanes = lanes;
    const [video, sound, voice] = lanes;
    if (!video || !sound || !voice) return;
    // Grouping picture and sound keeps them in step with each other.
    const group = new MediaStream();
    for (const l of [video, sound]) l.sender.setStreams?.(group);
    this.daw.addTrack(video.receiver.track);
    this.daw.addTrack(sound.receiver.track);
    this.voice.addTrack(voice.receiver.track);
    // Play as soon as possible; a smooth but late picture is useless when you're holding a fader.
    if ("jitterBufferTarget" in video.receiver) {
      video.receiver.jitterBufferTarget = 0;
      sound.receiver.jitterBufferTarget = 20;
    }
    void this.fill();
  }

  private async offer() {
    try {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription({ type: "offer", sdp: tuneAudio(offer.sdp ?? "") });
      this.send({ description: this.pc.localDescription!.toJSON() });
    } catch (err) {
      if (this.pc.signalingState !== "closed") console.warn("offer failed", err);
    }
  }

  /** Signals are handled strictly in the order they arrive. */
  receive(data: unknown) {
    this.queue = this.queue.then(() => this.apply(data as Signal)).catch((err) => this.pc.signalingState !== "closed" && console.warn("signal failed", err));
  }

  private async apply({ description, candidate, restart }: Signal) {
    const { pc } = this;
    if (pc.signalingState === "closed") return;
    if (restart && this.offers) pc.restartIce();
    if (description && (description.type === "offer") !== this.offers) {
      await pc.setRemoteDescription(description);
      if (description.type === "offer") {
        if (!this.lanes.length) {
          const lanes = pc.getTransceivers();
          for (const l of lanes) l.direction = "sendrecv";
          this.open(lanes);
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription({ type: "answer", sdp: tuneAudio(answer.sdp ?? "") });
        this.send({ description: pc.localDescription!.toJSON() });
      }
      for (const c of this.early.splice(0)) await pc.addIceCandidate(c);
      await this.tune();
    }
    if (candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(candidate).catch((err) => console.warn("candidate refused", err));
      else this.early.push(candidate);
    }
  }

  setOutgoing(out: Outgoing) {
    this.sending = out;
    void this.fill();
  }

  private async fill() {
    const { daw, voice } = this.sending;
    const tracks = [daw?.getVideoTracks()[0], daw?.getAudioTracks()[0], voice?.getAudioTracks()[0]];
    await Promise.all(this.lanes.map((l, i) => l.sender.replaceTrack(tracks[i] ?? null))).catch((err) => this.pc.signalingState !== "closed" && console.warn("track failed", err));
    await this.tune();
  }

  private async tune() {
    const limits = [8_000_000, 510_000, 64_000];
    for (const [i, lane] of this.lanes.entries()) {
      const p = lane.sender.getParameters();
      const enc = p.encodings?.[0];
      if (!enc) continue;
      enc.maxBitrate = limits[i];
      enc.networkPriority = enc.priority = i < 2 ? "high" : "medium";
      if (i === 0) {
        enc.maxFramerate = 60;
        // Text and knobs must stay sharp; drop frames before pixels.
        p.degradationPreference = "maintain-resolution";
      }
      await lane.sender.setParameters(p).catch(() => {});
    }
  }

  close() {
    this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}
