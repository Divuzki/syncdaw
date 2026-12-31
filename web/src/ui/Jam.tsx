import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { calm } from "./hooks";

const STEPS = 16;
const LANES = [
  { name: "Drums", color: "#D9552B" },
  { name: "Bass", color: "#0E8F8A" },
  { name: "Keys", color: "#7A5AE0" },
  { name: "Lead", color: "#B07A00" },
] as const;
const GUESTS = [
  { name: "Noor", color: "#CF3F78", lanes: [1, 3] },
  { name: "Kai", color: "#2C7BD1", lanes: [0, 2] },
];
type Cell = string | null;
const START: Cell[][] = LANES.map((_, l) => Array.from({ length: STEPS }, (_, s) => ([[0, 4, 8, 12], [0, 6, 10], [4, 12], []][l]!.includes(s) ? LANES[l]!.color : null)));
const BASS = [41.2, 41.2, 55, 49];
const LEAD = [329.6, 392, 440, 493.9, 587.3, 659.3];
const CHORD = [[164.8, 246.9, 392], [130.8, 196, 329.6]];

/**
 * The front page is a working session. Tap a square and it plays; two guests
 * are already in there with you, adding parts of their own.
 */
export function Jam() {
  const [grid, setGrid] = useState(START);
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(-1);
  const [guests, setGuests] = useState(GUESTS.map((g, i) => ({ ...g, x: 30 + i * 35, y: 30 + i * 30 })));
  const audio = useRef<AudioContext | null>(null);
  const latest = useRef(grid);
  const box = useRef<HTMLDivElement>(null);
  latest.current = grid;

  useEffect(() => {
    if (!playing) return;
    const ctx = (audio.current ??= new AudioContext());
    void ctx.resume();
    const out = ctx.createDynamicsCompressor();
    const vol = ctx.createGain();
    vol.gain.value = 0.5;
    out.connect(vol).connect(ctx.destination);
    let n = 0;
    let at = ctx.currentTime + 0.08;
    const beat = 60 / 104 / 4;
    // Notes are booked slightly ahead, so timing holds even when the page is busy.
    const t = setInterval(() => {
      while (at < ctx.currentTime + 0.12) {
        const s = n % STEPS;
        latest.current.forEach((lane, l) => lane[s] && voice(ctx, out, l, s, at));
        setTimeout(() => setStep(s), Math.max(0, (at - ctx.currentTime) * 1000));
        at += beat;
        n++;
      }
    }, 25);
    return () => {
      clearInterval(t);
      vol.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      setStep(-1);
    };
  }, [playing]);
  useEffect(() => () => void audio.current?.close(), []);

  // The guests wander over and add or remove a note now and then.
  useEffect(() => {
    if (calm()) return;
    let turn = 0;
    const t = setInterval(() => {
      if (document.hidden) return;
      const g = turn++ % GUESTS.length;
      const who = GUESTS[g]!;
      const l = who.lanes[Math.floor(Math.random() * who.lanes.length)]!;
      const s = Math.floor(Math.random() * STEPS);
      const cell = box.current?.querySelector<HTMLElement>(`[data-cell="${l}-${s}"]`);
      const frame = box.current?.getBoundingClientRect();
      if (!cell || !frame) return;
      const r = cell.getBoundingClientRect();
      const x = ((r.left + r.width * 0.6 - frame.left) / frame.width) * 100;
      const y = ((r.top + r.height * 0.6 - frame.top) / frame.height) * 100;
      setGuests((all) => all.map((v, i) => (i === g ? { ...v, x, y } : v)));
      setTimeout(() => setGrid((old) => old.map((lane, li) => {
        if (li !== l) return lane;
        const mine = lane.filter((c) => c === who.color).length;
        return lane.map((c, si) => (si !== s ? c : c === who.color ? null : c === null && mine < 3 ? who.color : c));
      })), 750);
    }, 1900);
    return () => clearInterval(t);
  }, []);

  const toggle = useCallback((l: number, s: number) => setGrid((old) => old.map((lane, li) => (li === l ? lane.map((c, si) => (si === s ? (c ? null : LANES[l]!.color) : c)) : lane))), []);

  return (
    <section className="jam" aria-label="Try a session">
      <div className="jam-bar">
        <button type="button" className="jam-play" onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>
          {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          {playing ? "Pause" : "Play"}
        </button>
        <p>
          Tap a square to add a note.
        </p>
      </div>
      <div className="jam-grid" ref={box}>
        {LANES.map((lane, l) => (
          <div className="jam-lane" key={lane.name} role="group" aria-label={lane.name}>
            <span>{lane.name}</span>
            <div className="jam-cells">
              {grid[l]!.map((c, s) => (
                <button key={s} type="button" data-cell={`${l}-${s}`} className={`${c ? "on" : ""} ${s === step ? "now" : ""}`} style={{ "--track": c ?? lane.color } as React.CSSProperties} aria-pressed={!!c} aria-label={`${lane.name}, step ${s + 1}`} onClick={() => toggle(l, s)} />
              ))}
            </div>
          </div>
        ))}
        {guests.map((g) => (
          <PointerTag key={g.name} name={g.name} color={g.color} x={g.x} y={g.y} />
        ))}
      </div>
    </section>
  );
}

export function PointerTag({ name, color, x, y }: { name: string; color: string; x: number; y: number }) {
  return (
    <span className="ptr" aria-hidden style={{ left: `${x}%`, top: `${y}%`, "--track": color } as React.CSSProperties}>
      <PointerShape />
      <em>{name}</em>
    </span>
  );
}
export const PointerShape = () => (
  <svg width="18" height="20" viewBox="0 0 18 20">
    <path d="M1.500 1.500l14 7.200-6.300 1.900-3.100 6.200z" fill="var(--track)" stroke="#fff" strokeWidth="1.500" strokeLinejoin="round" />
  </svg>
);

function voice(ctx: AudioContext, out: AudioNode, lane: number, s: number, at: number) {
  const tone = (type: OscillatorType, f: number, len: number, gain: number, cut?: number) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    let end: AudioNode = o;
    if (cut) {
      const f2 = ctx.createBiquadFilter();
      f2.frequency.setValueAtTime(cut, at);
      f2.frequency.exponentialRampToValueAtTime(cut / 4, at + len);
      end = o.connect(f2);
    }
    end.connect(g).connect(out);
    o.start(at);
    o.stop(at + len + 0.02);
    return o;
  };
  if (lane === 0) {
    if (s % 8 === 4) {
      const len = ctx.sampleRate * 0.14;
      const b = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
      const n = ctx.createBufferSource();
      n.buffer = b;
      const g = ctx.createGain();
      g.gain.value = 0.35;
      n.connect(g).connect(out);
      n.start(at);
    } else tone("sine", 130, 0.22, 0.9).frequency.exponentialRampToValueAtTime(42, at + 0.12);
  } else if (lane === 1) tone("sawtooth", BASS[Math.floor(s / 4)]! * 2, 0.24, 0.35, 700);
  else if (lane === 2) CHORD[s < 8 ? 0 : 1]!.forEach((f) => tone("triangle", f, 0.6, 0.12));
  else tone("square", LEAD[(s * 5) % LEAD.length]!, 0.2, 0.08, 2600);
}
