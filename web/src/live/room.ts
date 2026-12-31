import type { ChatMessage, IceServer, InputEvent, JoinResult, Participant } from "@syncdaw/shared";
import { type Socket, io } from "socket.io-client";
import { Arbiter } from "./arbiter";
import { bridge } from "./bridge";
import { Peer } from "./peer";

export interface Cursor {
  x: number;
  y: number;
  at: number;
}
export interface RoomState {
  status: "connecting" | "live" | "reconnecting" | "removed" | "refused";
  error: string | null;
  self: Participant | null;
  participants: Participant[];
  /** The DAW's picture and sound, from whoever is hosting. */
  daw: MediaStream | null;
  /** Whether the connection to the host is up. */
  link: RTCPeerConnectionState | null;
  voices: Record<string, MediaStream>;
  /** Participant id of the person at the controls. */
  controller: string | null;
  micOn: boolean;
  hosting: boolean;
}

export type RoomEvent =
  | { type: "changed"; topic: "session" | "files" | "studio" }
  | { type: "chat"; message: ChatMessage }
  | { type: "notice"; kind: "idle" | "hours"; minutes: number }
  | { type: "reaction"; id: string; kind: string }
  | { type: "joined" | "left"; who: Participant };

const EMPTY: RoomState = { status: "connecting", error: null, self: null, participants: [], daw: null, link: null, voices: {}, controller: null, micOn: false, hosting: false };

/** Everything live about a session, kept outside React so frames and cursors never wait for a render. */
export class LiveRoom {
  state = EMPTY;
  readonly cursors = new Map<string, Cursor>();
  readonly socket: Socket;
  private listeners = new Set<() => void>();
  private events = new Set<(e: RoomEvent) => void>();
  private peers = new Map<string, Peer>();
  private ice: IceServer[] = [];
  private mic: MediaStream | null = null;
  private output: MediaStream | null = null;
  private arbiter = new Arbiter((id) => {
    this.set({ controller: id });
    this.socket.emit("controller", { id });
    bridge?.agent?.setActor(this.person(id)?.userId ?? null);
  });
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private waiting: Array<() => void> | null = null;
  /** When someone last touched the controls here. Only meaningful while hosting. */
  lastInput = 0;

  constructor(
    public sessionId: string,
    opts: { studioToken?: string } = {},
  ) {
    this.socket = io({ transports: ["websocket"], auth: opts.studioToken ? { studioToken: opts.studioToken } : {}, reconnectionDelayMax: 4000 });
    const s = this.socket;
    s.on("connect", () => {
      if (this.sessionId) void this.join();
    });
    s.on("disconnect", (reason) => {
      if (this.closed || this.state.status === "removed") return;
      this.dropPeers();
      this.set({ status: "reconnecting", participants: [], daw: null, link: null, voices: {}, controller: null });
      if (reason === "io server disconnect") s.connect();
    });
    s.on("connect_error", (err) => {
      if (err.message === "signed_out") this.set({ status: "refused", error: "Your sign-in has expired. Sign in again." });
    });
    s.on("joined", (p: Participant) =>
      this.whenIn(() => {
        if (this.person(p.id)) return;
        this.set({ participants: [...this.state.participants, p] });
        this.addPeer(p);
        this.emit({ type: "joined", who: p });
      }),
    );
    s.on("left", ({ id }: { id: string }) =>
      this.whenIn(() => {
        const who = this.person(id);
        this.removePeer(id);
        this.set({ participants: this.state.participants.filter((p) => p.id !== id), ...(this.state.controller === id ? { controller: null } : {}) });
        if (who) this.emit({ type: "left", who });
      }),
    );
    s.on("participant", (p: Participant) => {
      if (p.id === this.state.self?.id) {
        this.set({ self: p });
        if (this.output && !p.hosting && this.state.hosting && p.role === "viewer") void this.stopHosting();
        return;
      }
      this.set({ participants: this.state.participants.map((x) => (x.id === p.id ? p : x)) });
      this.listen();
      if (p.role === "viewer") this.inject(this.arbiter.drop(p.id));
    });
    s.on("signal", ({ from, data }: { from: Participant; data: unknown }) => this.whenIn(() => this.person(from.id) && this.peers.get(from.id)?.receive(data)));
    s.on("cursor", ({ id, x, y }: { id: string; x: number; y: number }) => this.cursors.set(id, { x, y, at: performance.now() }));
    s.on("controller", ({ id }: { id: string | null }) => this.set({ controller: id }));
    s.on("changed", ({ topic }) => this.emit({ type: "changed", topic }));
    s.on("chat", (message) => this.emit({ type: "chat", message }));
    s.on("notice", (n) => this.emit({ type: "notice", ...n }));
    s.on("reaction", (r) => this.emit({ type: "reaction", ...r }));
    s.on("removed", () => {
      this.set({ status: "removed" });
      this.close();
    });
    this.timer = setInterval(() => this.state.hosting && this.inject(this.arbiter.tick()), 1000);
  }

  // ── Store ───────────────────────────────────────────────────────────────
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.state;
  on(fn: (e: RoomEvent) => void) {
    this.events.add(fn);
    return () => void this.events.delete(fn);
  }
  private set(change: Partial<RoomState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((fn) => fn());
  }
  private emit(e: RoomEvent) {
    this.events.forEach((fn) => fn(e));
  }
  person(id: string | null) {
    return id === null ? undefined : id === this.state.self?.id ? this.state.self : this.state.participants.find((p) => p.id === id);
  }

  async ask<T = unknown>(event: string, data: unknown = {}): Promise<T> {
    const res = await this.socket.timeout(10_000).emitWithAck(event, data);
    if (!res.ok) throw Object.assign(new Error(res.error), { code: res.code });
    return res.data as T;
  }

  /** Events can arrive before the answer to "join". They wait until we know who's here. */
  private whenIn(fn: () => void) {
    if (this.waiting) this.waiting.push(fn);
    else fn();
  }

  private async join() {
    this.waiting = [];
    try {
      const { self, participants, iceServers } = await this.ask<JoinResult>("join", { sessionId: this.sessionId });
      this.ice = iceServers;
      this.dropPeers();
      this.set({ status: "live", error: null, self, participants, daw: null, voices: {} });
      for (const p of participants) this.addPeer(p);
      const missed = this.waiting ?? [];
      this.waiting = null;
      missed.forEach((fn) => fn());
      if (this.output) await this.ask("hosting", { on: true, os: bridge?.platform });
      if (this.mic) this.socket.emit("mic", { on: true });
    } catch (err) {
      this.waiting = null;
      const e = err as Error & { code?: string };
      if (e.code) {
        this.set({ status: "refused", error: e.message });
        this.close();
      } else setTimeout(() => this.socket.connected && !this.closed && void this.join(), 2000);
    }
  }

  /** Moves this connection to another session. Used by studios. */
  async moveTo(sessionId: string) {
    this.sessionId = sessionId;
    if (this.socket.connected) await this.join();
  }

  // ── Peers ───────────────────────────────────────────────────────────────
  private addPeer(p: Participant) {
    this.removePeer(p.id);
    const peer = new Peer(
      p,
      // Both sides work this out the same way, so exactly one of them makes the offers.
      this.state.self!.id < p.id,
      this.ice,
      (data) => this.socket.emit("signal", { to: p.id, data }),
      (raw) => {
        if (!this.state.hosting) return;
        const who = this.person(p.id);
        if (!who || who.kind !== "person") return;
        const events = this.arbiter.handle(p.id, who.role, raw);
        if (events.length) this.lastInput = Date.now();
        this.inject(events);
      },
      (link) => {
        if (this.person(p.id)?.hosting) this.set({ link });
      },
    );
    this.peers.set(p.id, peer);
    peer.setOutgoing({ daw: this.output, voice: this.mic });
    this.listen();
  }

  /** Works out who to watch and hear. The lanes are always open; these flags say which are in use. */
  private listen() {
    const { participants, daw: old, voices: had } = this.state;
    const host = participants.find((p) => p.hosting);
    const from = host && this.peers.get(host.id);
    const voices: Record<string, MediaStream> = {};
    for (const p of participants) {
      const peer = p.mic && this.peers.get(p.id);
      if (peer) voices[p.id] = peer.voice;
    }
    const sameVoices = Object.keys(voices).length === Object.keys(had).length && Object.entries(voices).every(([k, v]) => had[k] === v);
    const daw = from?.daw ?? null;
    if (daw !== old || !sameVoices) this.set({ daw, voices: sameVoices ? had : voices, link: from?.pc.connectionState ?? null });
  }
  private share() {
    for (const p of this.peers.values()) p.setOutgoing({ daw: this.output, voice: this.mic });
  }
  private removePeer(id: string) {
    this.cursors.delete(id);
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.close();
    this.peers.delete(id);
    this.inject(this.arbiter.drop(id));
    this.listen();
  }
  private dropPeers() {
    for (const id of [...this.peers.keys()]) this.removePeer(id);
    this.cursors.clear();
  }
  private inject(events: InputEvent[]) {
    if (events.length) bridge?.host.input(events);
  }

  // ── What the interface can do ───────────────────────────────────────────
  /** Sends mouse and keyboard to whoever is hosting. */
  control(e: InputEvent) {
    const host = this.state.participants.find((p) => p.hosting);
    const peer = host && this.peers.get(host.id);
    if (!peer || this.state.self?.role === "viewer") return;
    const ch = e.t === "move" ? peer.pointer : peer.input;
    if (ch.readyState !== "open") return;
    // A slow link shouldn't build up a queue of stale pointer positions.
    if (e.t === "move" && ch.bufferedAmount > 2000) return;
    ch.send(JSON.stringify(e));
  }
  moveCursor(x: number, y: number) {
    this.socket.volatile.emit("cursor", { x, y });
  }
  react(kind: string) {
    this.socket.emit("reaction", { kind });
  }

  async setMic(on: boolean) {
    if (on === !!this.mic) return;
    if (on) {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.closed) return this.stopTracks(this.mic);
    } else {
      this.stopTracks(this.mic);
      this.mic = null;
    }
    this.share();
    this.set({ micOn: on });
    this.socket.emit("mic", { on });
  }

  async startHosting(stream: MediaStream) {
    await this.ask("hosting", { on: true, os: bridge?.platform });
    this.output = stream;
    for (const t of stream.getTracks()) t.contentHint = t.kind === "video" ? "detail" : "music";
    this.share();
    this.set({ hosting: true });
    stream.getVideoTracks()[0]?.addEventListener("ended", () => void this.stopHosting());
  }
  async stopHosting() {
    if (!this.output) return;
    this.stopTracks(this.output);
    this.output = null;
    if (this.state.controller) this.inject(this.arbiter.drop(this.state.controller));
    this.share();
    this.set({ hosting: false, controller: null });
    this.socket.emit("hosting", { on: false });
    if (bridge?.kind === "desktop") await bridge.host.stop();
  }
  private stopTracks(s: MediaStream | null) {
    s?.getTracks().forEach((t) => t.stop());
  }

  /** Round-trip time and picture details for the connection readout. */
  async quality(): Promise<{ ms: number | null; relayed: boolean; height: number | null; fps: number | null } | null> {
    const host = this.state.participants.find((p) => p.hosting);
    const pc = host && this.peers.get(host.id)?.pc;
    if (!pc) return null;
    const out = { ms: null as number | null, relayed: false, height: null as number | null, fps: null as number | null };
    const stats = await pc.getStats();
    stats.forEach((r) => {
      if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") {
        out.ms = r.currentRoundTripTime === undefined ? null : Math.round(r.currentRoundTripTime * 1000);
        out.relayed = stats.get(r.localCandidateId)?.candidateType === "relay" || stats.get(r.remoteCandidateId)?.candidateType === "relay";
      }
      if (r.type === "inbound-rtp" && r.kind === "video") {
        out.height = r.frameHeight ?? null;
        out.fps = r.framesPerSecond ?? null;
      }
    });
    return out;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    void this.stopHosting();
    this.stopTracks(this.mic);
    this.mic = null;
    this.dropPeers();
    this.socket.disconnect();
  }
}
