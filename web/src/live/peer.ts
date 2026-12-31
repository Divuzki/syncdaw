import type { IceServer, Participant } from "@syncdaw/shared";
import { tuneAudio } from "./sdp";

export type StreamKind = "daw" | "voice";
interface Signal {
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  streams?: Record<string, StreamKind>;
}

/**
 * One connection to one other person or studio, using "perfect negotiation":
 * either side can change what it sends at any moment, and when both do so at
 * once the polite side gives way.
 */
export class Peer {
  readonly pc: RTCPeerConnection;
  /** Ordered, reliable: clicks and keys. */
  readonly input: RTCDataChannel;
  /** Unordered, lossy: pointer moves, where only the newest matters. */
  readonly pointer: RTCDataChannel;
  private making = false;
  private ignoring = false;
  private queue: Promise<unknown> = Promise.resolve();
  private kinds: Record<string, StreamKind> = {};
  private incoming = new Map<string, MediaStream>();
  private senders = new Map<StreamKind, { stream: MediaStream; senders: RTCRtpSender[] }>();

  constructor(
    readonly other: Participant,
    private polite: boolean,
    iceServers: IceServer[],
    private send: (data: Signal) => void,
    private onStream: (kind: StreamKind, stream: MediaStream | null) => void,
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
    pc.onnegotiationneeded = () => void this.offer();
    pc.onconnectionstatechange = () => {
      onState(pc.connectionState);
      if (pc.connectionState === "failed") pc.restartIce();
    };
    pc.ontrack = ({ track, streams, receiver }) => {
      // Play as soon as possible; a smooth but late picture is useless when you're holding a fader.
      if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = track.kind === "video" ? 0 : 20;
      const stream = streams[0];
      if (!stream) return;
      this.incoming.set(stream.id, stream);
      stream.onremovetrack = () => {
        if (stream.getTracks().length) return;
        this.incoming.delete(stream.id);
        this.onStream(this.kinds[stream.id] ?? "voice", null);
      };
      this.announce(stream);
    };
  }

  private announce(stream: MediaStream) {
    const kind = this.kinds[stream.id];
    if (kind) this.onStream(kind, stream);
  }

  private myStreams() {
    return Object.fromEntries([...this.senders].map(([kind, s]) => [s.stream.id, kind]));
  }

  private async offer() {
    try {
      this.making = true;
      const offer = await this.pc.createOffer();
      if (this.pc.signalingState !== "stable") return;
      await this.pc.setLocalDescription({ type: "offer", sdp: tuneAudio(offer.sdp ?? "") });
      this.send({ description: this.pc.localDescription!.toJSON(), streams: this.myStreams() });
    } catch (err) {
      if (this.pc.signalingState !== "closed") console.warn("offer failed", err);
    } finally {
      this.making = false;
    }
  }

  /** Signals are handled strictly in the order they arrive. */
  receive(data: unknown) {
    this.queue = this.queue.then(() => this.apply(data as Signal)).catch((err) => this.pc.signalingState !== "closed" && console.warn("signal failed", err));
  }

  private async apply({ description, candidate, streams }: Signal) {
    const { pc } = this;
    if (pc.signalingState === "closed") return;
    if (description) {
      const clash = description.type === "offer" && (this.making || pc.signalingState !== "stable");
      this.ignoring = !this.polite && clash;
      if (this.ignoring) return;
      if (streams) this.kinds = streams;
      await pc.setRemoteDescription(description);
      for (const s of this.incoming.values()) this.announce(s);
      if (description.type === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription({ type: "answer", sdp: tuneAudio(answer.sdp ?? "") });
        this.send({ description: pc.localDescription!.toJSON(), streams: this.myStreams() });
      }
    } else if (candidate) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        if (!this.ignoring) throw err;
      }
    }
  }

  setStream(kind: StreamKind, stream: MediaStream | null) {
    const old = this.senders.get(kind);
    if (old?.stream === stream) return;
    old?.senders.forEach((s) => this.pc.removeTrack(s));
    this.senders.delete(kind);
    if (!stream) return;
    const senders = stream.getTracks().map((t) => this.pc.addTrack(t, stream));
    this.senders.set(kind, { stream, senders });
    for (const s of senders) void this.tune(s, kind);
  }

  private async tune(sender: RTCRtpSender, kind: StreamKind) {
    const p = sender.getParameters();
    if (!p.encodings?.length) p.encodings = [{}];
    const enc = p.encodings[0]!;
    if (sender.track?.kind === "video") {
      enc.maxBitrate = 8_000_000;
      enc.maxFramerate = 60;
      // Text and knobs must stay sharp; drop frames before pixels.
      p.degradationPreference = "maintain-resolution";
    } else enc.maxBitrate = kind === "daw" ? 510_000 : 64_000;
    enc.networkPriority = enc.priority = kind === "daw" ? "high" : "medium";
    await sender.setParameters(p).catch(() => {});
  }

  close() {
    this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}
