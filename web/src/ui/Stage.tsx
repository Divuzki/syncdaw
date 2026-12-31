import type { InputEvent } from "@syncdaw/shared";
import { Heart, Maximize, Minimize, Volume2, VolumeX } from "lucide-react";
import { type PointerEvent as RPointerEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Keyboard } from "../live/keys";
import type { LiveRoom } from "../live/room";
import { PointerShape } from "./Jam";
import { Button } from "./kit";

/** The DAW, live. What you do here happens there; everyone's pointer is visible to everyone else. */
export function Stage({ room }: { room: LiveRoom }) {
  const state = useSyncExternalStore(room.subscribe, room.snapshot);
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(16 / 9);
  const [needsTap, setNeedsTap] = useState(false);
  const [volume, setVolume] = useState(1);
  const [full, setFull] = useState(false);
  const [active, setActive] = useState(false);
  const host = state.participants.find((p) => p.hosting);
  const canPlay = state.self?.role !== "viewer";
  const hostOs = useRef(host?.os);
  hostOs.current = host?.os;
  const keys = useMemo(() => new Keyboard((e) => room.control(e), () => hostOs.current), [room]);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.srcObject = state.daw;
    if (!state.daw) return;
    el.play().then(
      () => setNeedsTap(false),
      // Browsers hold sound back until the first click. Show the picture now and ask for the click.
      () => {
        el.muted = true;
        void el.play().catch(() => {});
        setNeedsTap(true);
      },
    );
  }, [state.daw]);
  useEffect(() => {
    if (video.current) video.current.volume = volume;
  }, [volume]);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", on);
    return () => {
      document.removeEventListener("fullscreenchange", on);
      keys.release();
    };
  }, [keys]);

  const place = (e: { clientX: number; clientY: number }) => {
    const r = video.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const sent = useRef({ move: 0, cursor: 0 });
  const move = (e: RPointerEvent) => {
    const now = performance.now();
    const p = place(e);
    if (now - sent.current.move > 12) {
      sent.current.move = now;
      room.control({ t: "move", ...p });
    }
    if (now - sent.current.cursor > 45) {
      sent.current.cursor = now;
      room.moveCursor(p.x, p.y);
    }
  };
  const press = (t: "down" | "up") => (e: RPointerEvent) => {
    if (e.button > 2) return;
    if (t === "down") {
      e.currentTarget.setPointerCapture(e.pointerId);
      (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    }
    room.control({ t, b: e.button as 0 | 1 | 2, ...place(e) });
  };

  // React attaches wheel listeners as passive, which can't stop the page from scrolling.
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!canPlay) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      room.control({ t: "wheel", dx: e.deltaX * k, dy: e.deltaY * k, ...place(e) } as InputEvent);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [room, canPlay]);

  const toggleFull = async () => {
    if (document.fullscreenElement) return void document.exitFullscreen();
    await frame.current?.requestFullscreen().catch(() => {});
    // In full screen, let shortcuts like Ctrl+W reach the DAW instead of closing the tab.
    await (navigator as { keyboard?: { lock?: () => Promise<void> } }).keyboard?.lock?.().catch(() => {});
  };

  return (
    <div className={`stage ${full ? "full" : ""}`} ref={frame}>
      <div className="stage-fit" style={{ "--ratio": ratio } as React.CSSProperties}>
        <video ref={video} playsInline autoPlay onResize={(e) => e.currentTarget.videoWidth && setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)} />
        <div
          ref={surface}
          className={`stage-surface ${canPlay ? "can-play" : ""}`}
          tabIndex={canPlay ? 0 : -1}
          role="application"
          aria-label={canPlay ? "The DAW. Your mouse and keyboard control it while it's focused. Press Shift and Escape to leave." : "The DAW, view only"}
          onPointerMove={move}
          onPointerDown={canPlay ? press("down") : undefined}
          onPointerUp={canPlay ? press("up") : undefined}
          onPointerCancel={() => room.control({ t: "release" })}
          onContextMenu={(e) => e.preventDefault()}
          onFocus={() => setActive(true)}
          onBlur={() => {
            setActive(false);
            keys.release();
          }}
          onKeyDown={(e) => {
            if (!canPlay) return;
            if (e.code === "Escape" && e.shiftKey) {
              e.currentTarget.blur();
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            keys.down(e.nativeEvent);
          }}
          onKeyUp={(e) => canPlay && (e.preventDefault(), keys.up(e.nativeEvent))}
        />
        <Pointers room={room} />
        {needsTap && (
          <button
            type="button"
            className="stage-tap"
            autoFocus
            onClick={() => {
              video.current!.muted = false;
              void video.current!.play();
              setNeedsTap(false);
            }}
          >
            <Volume2 size={20} aria-hidden /> Turn on sound
          </button>
        )}
        {state.link && !["connected", "new"].includes(state.link) && (
          <div className="stage-wait" role="status">
            {state.link === "connecting" ? "Connecting to the studio" : "Reconnecting to the studio"}
          </div>
        )}
      </div>
      <div className="stage-bar">
        <Controller room={room} />
        <Quality room={room} />
        <Button look="quiet" icon={<Heart size={18} />} aria-label="Love it" title="Love it" onClick={() => room.react("love")} />
        <label className="volume">
          <span className="sr">DAW volume</span>
          <button type="button" className="btn quiet square" aria-label={volume ? "Mute the DAW for you" : "Unmute the DAW"} onClick={() => setVolume(volume ? 0 : 1)}>
            {volume ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <input type="range" min={0} max={1} step={0.02} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
        </label>
        <Button look="quiet" icon={full ? <Minimize size={18} /> : <Maximize size={18} />} aria-label={full ? "Leave full screen" : "Full screen"} onClick={() => void toggleFull()} />
      </div>
      {active && canPlay && <p className="sr" role="status">You're controlling the DAW. Press Shift and Escape to leave.</p>}
    </div>
  );
}

/** Says who has the controls, so nobody wonders why the mouse is moving. */
function Controller({ room }: { room: LiveRoom }) {
  const s = useSyncExternalStore(room.subscribe, room.snapshot);
  const who = room.person(s.controller);
  const text = who ? (who.id === s.self?.id ? "You have the controls" : `${who.name} has the controls`) : s.self?.role === "viewer" ? "You're listening in" : "Controls are free. Click the DAW to play.";
  return (
    <p className="controller" style={{ "--track": who?.color ?? "var(--soft)" } as React.CSSProperties}>
      <i aria-hidden /> {text}
    </p>
  );
}

function Quality({ room }: { room: LiveRoom }) {
  const [q, setQ] = useState<Awaited<ReturnType<LiveRoom["quality"]>>>(null);
  useEffect(() => {
    const t = setInterval(() => void room.quality().then(setQ, () => {}), 2000);
    return () => clearInterval(t);
  }, [room]);
  if (q?.ms == null) return null;
  const level = q.ms < 60 ? 3 : q.ms < 130 ? 2 : 1;
  return (
    <span className="quality" title={`${q.height ?? "?"}p at ${Math.round(q.fps ?? 0)} frames a second${q.relayed ? ", through a relay" : ", direct"}`}>
      <svg viewBox="0 0 14 12" width="14" height="12" aria-hidden>
        {[1, 2, 3].map((n) => (
          <rect key={n} x={(n - 1) * 5} y={12 - n * 4} width="3.500" height={n * 4} rx="1" opacity={n <= level ? 1 : 0.25} fill="currentColor" />
        ))}
      </svg>
      {q.ms} ms
    </span>
  );
}

/** Other people's pointers, drawn outside React so they glide at the screen's own pace. */
function Pointers({ room }: { room: LiveRoom }) {
  const s = useSyncExternalStore(room.subscribe, room.snapshot);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = new Map<string, { x: number; y: number }>();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = box.current;
      if (!el) return;
      const { clientWidth: w, clientHeight: h } = el;
      for (const child of el.children as HTMLCollectionOf<HTMLElement>) {
        const id = child.dataset.id!;
        const target = room.cursors.get(id);
        const fresh = target && performance.now() - target.at < 4000;
        child.style.opacity = fresh ? "1" : "0";
        if (!target) continue;
        const p = at.get(id) ?? { x: target.x, y: target.y };
        p.x += (target.x - p.x) * 0.35;
        p.y += (target.y - p.y) * 0.35;
        at.set(id, p);
        child.style.transform = `translate(${p.x * w}px, ${p.y * h}px)`;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [room]);
  return (
    <div className="pointers" ref={box} aria-hidden>
      {s.participants.filter((p) => p.kind === "person").map((p) => (
        <span key={p.id} data-id={p.id} className={`ptr ${s.controller === p.id ? "holding" : ""}`} style={{ "--track": p.color } as React.CSSProperties}>
          <PointerShape />
          <em>{p.name}</em>
        </span>
      ))}
    </div>
  );
}

/** Plays everyone's voices, and marks whoever is speaking. */
export function Voices({ room }: { room: LiveRoom }) {
  const s = useSyncExternalStore(room.subscribe, room.snapshot);
  return (
    <>
      {Object.entries(s.voices).map(([id, stream]) => (
        <Voice key={id} id={id} stream={stream} />
      ))}
    </>
  );
}
function Voice({ id, stream }: { id: string; stream: MediaStream }) {
  const el = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    el.current!.srcObject = stream;
    void el.current!.play().catch(() => {});
    const ctx = new AudioContext();
    const meter = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(meter);
    const buf = new Float32Array(meter.fftSize);
    const t = setInterval(() => {
      meter.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      document.querySelector(`[data-person="${id}"]`)?.toggleAttribute("data-speaking", Math.sqrt(sum / buf.length) > 0.015);
    }, 120);
    return () => {
      clearInterval(t);
      void ctx.close();
      document.querySelector(`[data-person="${id}"]`)?.removeAttribute("data-speaking");
    };
  }, [id, stream]);
  return <audio ref={el} autoPlay />;
}
