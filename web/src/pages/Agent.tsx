import { useEffect, useState } from "react";
import { bridge } from "../live/bridge";
import { captureDaw } from "../live/capture";
import { LiveRoom } from "../live/room";

/**
 * Runs inside a cloud studio, not in anyone's browser. It joins the session
 * the studio is open in, streams the DAW, and keeps the files saved.
 */
export default function Agent() {
  const [status, setStatus] = useState("starting");
  useEffect(() => {
    const agent = bridge?.agent;
    if (!agent) return setStatus("This page is for studios.");
    let room: LiveRoom | null = null;
    let audio: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;

    const start = async () => {
      // The socket's first question is "which session am I in?", so join with whatever the server says.
      const probe = new LiveRoom("", { studioToken: agent.token });
      room = probe;
      await new Promise<void>((resolve) => (probe.socket.connected ? resolve() : probe.socket.once("connect", () => resolve())));
      const info = await probe.ask<{ sessionId: string | null }>("studio:info");
      if (stopped || !info.sessionId) return;
      await agent.openSession(info.sessionId);
      await probe.moveTo(info.sessionId);
      const stream = await captureDaw();
      await probe.startHosting(stream);
      setStatus("live");

      // Music playing counts as the studio being in use, even if nobody touches the mouse.
      let level = () => 0;
      if (stream.getAudioTracks().length) {
        audio = new AudioContext();
        const meter = audio.createAnalyser();
        audio.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(meter);
        const buf = new Float32Array(meter.fftSize);
        level = () => (meter.getFloatTimeDomainData(buf), Math.max(...buf.map(Math.abs)));
      }
      let heard = 0;
      let beats = 0;
      timer = setInterval(() => {
        const people = probe.state.participants.some((p) => p.kind === "person");
        if (level() > 0.001) heard = Date.now();
        if (++beats % 10 === 0) probe.socket.emit("studio:alive", { active: people && Date.now() - Math.max(probe.lastInput, heard) < 60_000 });
      }, 2000);

      probe.on((e) => e.type === "changed" && e.topic === "files" && bridge!.sync.poke(probe.sessionId));
      probe.socket.on("save-and-stop", () => void agent.save().then(() => probe.socket.emit("studio:saved")));
      probe.socket.on("open", ({ sessionId }: { sessionId: string }) => {
        // Files first: nobody in the new session should see the last one's project on screen or on disk.
        void agent.openSession(sessionId).then(() => probe.moveTo(sessionId));
      });
    };
    start().catch((err: Error) => {
      console.error("studio failed", err.message);
      setTimeout(() => location.reload(), 5000);
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      void audio?.close();
      room?.close();
    };
  }, []);
  return <p>{status}</p>;
}
