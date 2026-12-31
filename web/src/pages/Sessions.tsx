import { type SessionSummary, dawById } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ago } from "../format";
import { useTitle } from "../ui/hooks";
import { Chip, Loading, Problem } from "../ui/kit";

export function Sessions() {
  useTitle("Sessions");
  const q = useQuery({ queryKey: ["sessions"], queryFn: () => api<SessionSummary[]>("/sessions"), refetchInterval: 30_000 });
  if (q.isPending) return <Loading what="Loading your sessions" />;
  if (q.error) return <Problem error={q.error} retry={() => void q.refetch()} />;
  if (!q.data.length)
    return (
      <div className="empty tall">
        <div className="empty-lanes" aria-hidden><i /><i /><i /></div>
        <h1>Start your first session</h1>
        <p>Pick a DAW, and send the link to whoever you're writing with.</p>
        <Link to="/new" className="btn primary big" viewTransition>New session</Link>
      </div>
    );
  return (
    <div className="page">
      <h1 className="page-title">Sessions</h1>
      <ul className="tracks">
        {q.data.map((s) => (
          <SessionTrack key={s.id} s={s} />
        ))}
      </ul>
    </div>
  );
}

/** A session reads like a track: its name on the left, its history as clips on the right. */
function SessionTrack({ s }: { s: SessionSummary }) {
  const daw = dawById(s.dawId);
  const owner = s.members.find((m) => m.userId === s.ownerId);
  const live = s.studioState === "ready" || s.studioState === "starting";
  const colors = new Map(s.members.map((m) => [m.userId, m.color]));
  return (
    <li>
      <Link to={`/s/${s.id}`} viewTransition className="track" style={{ "--track": owner?.color, viewTransitionName: `s-${s.id}` } as React.CSSProperties}>
        <div className="track-head">
          <h2>{s.name}</h2>
          <p>
            {daw?.name}
            {live && <span className="badge">{s.studioState === "ready" ? "Studio on" : "Starting"}</span>}
          </p>
        </div>
        <div className="track-clips" aria-hidden>
          {s.recentVersions.slice(-28).map((v, i) => (
            <i key={i} style={{ "--track": colors.get(v.userId ?? "") ?? "#7b8894", "--i": i } as React.CSSProperties} />
          ))}
        </div>
        <div className="track-end">
          <span className="chips">
            {s.members.slice(0, 5).map((m) => (
              <Chip key={m.userId} who={m} size="small" />
            ))}
            {s.members.length > 5 && <span className="more">+{s.members.length - 5}</span>}
          </span>
          <time dateTime={s.updatedAt}>{ago(s.updatedAt)}</time>
        </div>
      </Link>
    </li>
  );
}
