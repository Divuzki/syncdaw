import type { ActivityItem, Member, Snapshot } from "@syncdaw/shared";
import { useMemo } from "react";
import { ago } from "../format";

export interface Clip {
  id: string;
  userId: string | null;
  at: string;
  label: string;
}

/**
 * A session's history drawn the way musicians already read time: one lane per
 * person, a clip for each stretch of saves, and snapshots as markers on top.
 */
export function Arrangement({ members, clips, snapshots = [], onSnapshot }: { members: Member[]; clips: Clip[]; snapshots?: Snapshot[]; onSnapshot?: (s: Snapshot) => void }) {
  const { lanes, marks, days } = useMemo(() => layout(members, clips, snapshots), [members, clips, snapshots]);
  if (!clips.length) return null;
  return (
    <figure className="arr" aria-label="Who worked on this session, and when">
      <div className="arr-scroll" tabIndex={0} role="group" aria-label="Timeline">
        <div className="arr-inner" style={{ "--cols": days.cols } as React.CSSProperties}>
          <div className="arr-ruler">
            {days.labels.map((d) => (
              <span key={d.col} style={{ gridColumnStart: d.col + 1 }}>
                {d.text}
              </span>
            ))}
          </div>
          {marks.length > 0 && (
            <div className="arr-marks">
              {marks.map((m) => (
                <button key={m.s.id} type="button" style={{ gridColumnStart: m.col + 1 }} onClick={() => onSnapshot?.(m.s)} title={`${m.s.name}, ${ago(m.s.createdAt)}`}>
                  {m.s.name}
                </button>
              ))}
            </div>
          )}
          {lanes.map((l) => (
            <div key={l.name} className="arr-lane" style={{ "--track": l.color } as React.CSSProperties}>
              <span className="arr-name">{l.name}</span>
              <div className="arr-grid">
                {l.runs.map((r, i) => (
                  <span key={i} className="clip" style={{ gridColumn: `${r.from + 1} / ${r.to + 2}`, "--i": r.from } as React.CSSProperties} title={`${l.name}: ${r.labels.length} ${r.labels.length === 1 ? "save" : "saves"}, ${ago(r.at)}`}>
                    <b>{r.labels.at(-1)}</b>
                    <Wave seed={r.at} />
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </figure>
  );
}

function layout(members: Member[], clips: Clip[], snapshots: Snapshot[]) {
  // Time is squeezed: each stretch of work gets a column, and long gaps don't.
  const events = [...clips.map((c) => ({ at: +new Date(c.at), c, s: null })), ...snapshots.map((s) => ({ at: +new Date(s.createdAt), c: null, s }))].sort((a, b) => a.at - b.at);
  let col = -1;
  let last = 0;
  let day = "";
  const labels: Array<{ col: number; text: string }> = [];
  const marks: Array<{ col: number; s: Snapshot }> = [];
  const lanes = new Map<string, { name: string; color: string; runs: Array<{ from: number; to: number; at: string; labels: string[] }> }>();
  let lastWho = "";
  for (const e of events) {
    const who = e.c ? (e.c.userId ?? "studio") : lastWho;
    if (col < 0 || e.at - last > 20 * 60_000 || who !== lastWho) col++;
    last = e.at;
    lastWho = who;
    const d = new Date(e.at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    if (d !== day) {
      if (labels.at(-1)?.col !== col) labels.push({ col, text: d });
      day = d;
    }
    if (e.s) {
      marks.push({ col, s: e.s });
      continue;
    }
    const m = members.find((x) => x.userId === who);
    const lane = lanes.get(who) ?? { name: m?.name ?? (who === "studio" ? "Studio" : "Former member"), color: m?.color ?? "#7b8894", runs: [] };
    lanes.set(who, lane);
    const run = lane.runs.at(-1);
    if (run && run.to >= col - 1) {
      run.to = col;
      run.at = e.c!.at;
      run.labels.push(e.c!.label);
    } else lane.runs.push({ from: col, to: col, at: e.c!.at, labels: [e.c!.label] });
  }
  return { lanes: [...lanes.values()], marks, days: { labels, cols: Math.max(col + 1, 8) } };
}

/** A small waveform that's always the same for the same moment. */
function Wave({ seed }: { seed: string }) {
  const d = useMemo(() => {
    let h = 0;
    for (const c of seed) h = (h * 31 + c.charCodeAt(0)) | 0;
    let out = "";
    for (let x = 0; x < 48; x++) {
      h = (h * 1103515245 + 12345) & 0x7fffffff;
      const a = 1 + ((h >> 8) % 100) / 100 * 6 * Math.abs(Math.sin(x / 5 + (h % 7) / 9));
      out += `M${x * 2} ${8 - a}V${8 + a}`;
    }
    return out;
  }, [seed]);
  return (
    <svg viewBox="0 0 96 16" preserveAspectRatio="none" aria-hidden>
      <path d={d} />
    </svg>
  );
}

export const clipsFromActivity = (items: ActivityItem[]): Clip[] =>
  items.filter((a) => a.type === "file.saved").map((a) => ({ id: a.id, userId: a.userId, at: a.at, label: String(a.data.path ?? "").split("/").pop() ?? "" }));
