import { type ActivityItem, type SessionDetail, type Snapshot, dawById } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Files, History, MessageSquare, Mic, MicOff, MoreHorizontal, Power, Users } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiFailure, api, post, queries } from "../api";
import { ago, duration } from "../format";
import { bridge } from "../live/bridge";
import { captureDaw } from "../live/capture";
import { LiveRoom } from "../live/room";
import { Arrangement, clipsFromActivity } from "../ui/Arrangement";
import { FilesPanel, SnapshotButton, SnapshotDialog, nameOf } from "../ui/Files";
import { Chat, InviteButton, LicenseButton, LivePeople, PeoplePanel, addMessage } from "../ui/People";
import { Stage, Voices } from "../ui/Stage";
import { useAction, useInfo, useTitle } from "../ui/hooks";
import { Button, Dialog, Field, Loading, Problem } from "../ui/kit";

export default function SessionPage() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: ["session", id], queryFn: () => api<SessionDetail>(`/sessions/${id}`) });
  useTitle(q.data?.name ?? "Session");
  if (q.isPending) return <Loading what="Opening the session" />;
  if (q.error)
    return (q.error as ApiFailure).status === 404 ? (
      <div className="empty tall">
        <h1>You can't open this session</h1>
        <p>It may have been deleted, or you may need an invite from its owner.</p>
        <Link to="/" className="btn primary">Go to your sessions</Link>
      </div>
    ) : (
      <Problem error={q.error} retry={() => void q.refetch()} />
    );
  return <Room key={id} session={q.data} />;
}

const TABS = [
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "files", label: "Files", icon: Files },
  { id: "history", label: "History", icon: History },
  { id: "people", label: "People", icon: Users },
] as const;
type Tab = (typeof TABS)[number]["id"];

function useRoom(sessionId: string) {
  const [room, setRoom] = useState<LiveRoom | null>(null);
  useEffect(() => {
    const r = new LiveRoom(sessionId);
    setRoom(r);
    return () => r.close();
  }, [sessionId]);
  return room;
}

function Room({ session }: { session: SessionDetail }) {
  const room = useRoom(session.id);
  return room ? <RoomView session={session} room={room} /> : <Loading />;
}

function RoomView({ session, room }: { session: SessionDetail; room: LiveRoom }) {
  const live = useSyncExternalStore(room.subscribe, room.snapshot);
  const go = useNavigate();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>("chat");
  const [unread, setUnread] = useState(0);
  const [run, busy] = useAction();
  const tabNow = useRef(tab);
  tabNow.current = tab;
  const daw = dawById(session.dawId)!;
  const host = live.participants.find((p) => p.hosting);
  const canEdit = session.role !== "viewer";

  useEffect(
    () =>
      room.on((e) => {
        if (e.type === "changed") {
          void queries.invalidateQueries({ queryKey: ["session", session.id] });
          if (e.topic === "files") {
            for (const k of ["files", "snapshots"]) void queries.invalidateQueries({ queryKey: [k, session.id] });
            bridge?.sync.poke(session.id);
          }
          void queries.invalidateQueries({ queryKey: ["activity", session.id] });
        } else if (e.type === "chat") {
          addMessage(session.id, e.message);
          if (tabNow.current !== "chat" && e.message.userId !== room.state.self?.userId) setUnread((n) => n + 1);
        } else if (e.type === "notice") {
          if (e.kind === "idle") toast("It's been quiet. The studio stops soon to save your hours.", { id: "idle", duration: 110_000, action: { label: "I'm still here", onClick: () => void room.ask("here") } });
          else toast(`${e.minutes} ${e.minutes === 1 ? "minute" : "minutes"} of studio time left this month.`, { id: "hours" });
        } else if (e.type === "joined" && e.who.kind === "person") toast(`${e.who.name} joined`, { duration: 2500 });
      }),
    [room, session.id],
  );
  useEffect(() => {
    if (live.status !== "removed") return;
    toast("You're no longer in that session.");
    void queries.invalidateQueries({ queryKey: ["sessions"] });
    void go("/");
  }, [live.status, go]);
  useEffect(() => bridge?.host.onStopped(() => void room.stopHosting()), [room]);

  const hostHere = () =>
    run(async () => {
      if (bridge?.kind === "desktop" && !(await bridge.host.start(session.name))) return;
      const stream = await captureDaw();
      try {
        await room.startHosting(stream);
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop());
        await bridge?.host.stop();
        throw err;
      }
    });

  return (
    <div className={`room ${host || live.hosting ? "is-live" : ""}`}>
      <header className={`room-top ${bridge?.platform === "mac" ? "mac" : ""}`} style={{ viewTransitionName: `s-${session.id}` }}>
        <Link to="/" className="btn quiet square" aria-label="Back to sessions" viewTransition><ArrowLeft size={19} /></Link>
        <div className="room-name">
          <h1>{session.name}</h1>
          <p>{daw.name}<StudioClock session={session} /></p>
        </div>
        <LivePeople room={room} participants={live.participants} self={live.self} />
        <Button icon={live.micOn ? <Mic size={18} /> : <MicOff size={18} />} className={live.micOn ? "on" : ""} aria-pressed={live.micOn} aria-label={live.micOn ? "Turn off your microphone" : "Turn on your microphone"} onClick={() => void run(() => room.setMic(!live.micOn))} />
        {session.host === "cloud" && session.role === "owner" && session.licenseMode === "own" && <LicenseButton session={session} room={room} />}
        {session.studio && ["ready", "starting"].includes(session.studio.state) && canEdit && <StopStudio session={session} />}
        {session.role === "owner" && <InviteButton session={session} eager={params.has("new") && session.members.length === 1 && session.host === "own"} />}
        {session.role === "owner" && <SessionMenu session={session} />}
      </header>
      {live.status === "reconnecting" && <div className="notice" role="status">You've lost connection. Trying to get back in.</div>}
      {live.status === "refused" && <div className="notice bad" role="alert">{live.error} <Button onClick={() => location.reload()}>Reload</Button></div>}

      <main id="main" className="room-main">
        {live.hosting ? (
          <div className="hosting">
            <h2>You're hosting</h2>
            <p>Switch to {daw.name} and play. {live.participants.filter((p) => p.kind === "person").length || "Nobody else"} {live.participants.filter((p) => p.kind === "person").length === 1 ? "person is" : live.participants.some((p) => p.kind === "person") ? "people are" : "is"} here{bridge ? ", and editors can use your mouse and keyboard." : ". They can watch and listen; to let them play too, host from the desktop app."}</p>
            <Button look="danger" onClick={() => void room.stopHosting()}>Stop hosting</Button>
          </div>
        ) : host && session.studio?.state !== "stopping" ? (
          <Stage room={room} />
        ) : (
          <Quiet session={session} onHost={() => void hostHere()} busy={busy} />
        )}
      </main>
      <Voices room={room} />

      <aside className="side" aria-label="Session details">
        <div role="tablist" aria-label="Session details" onKeyDown={(e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          const next = TABS[(TABS.findIndex((t) => t.id === tab) + d + TABS.length) % TABS.length]!.id;
          setTab(next);
          document.getElementById(`tab-${next}`)?.focus();
        }}>
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-controls="side-panel" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1} onClick={() => (setTab(t.id), t.id === "chat" && setUnread(0))}>
              <t.icon size={17} aria-hidden /> {t.label}
              {t.id === "chat" && unread > 0 && <span className="count" aria-label={`${unread} new`}>{unread}</span>}
            </button>
          ))}
        </div>
        <div id="side-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {tab === "chat" ? <Chat session={session} /> : tab === "files" ? <FilesPanel session={session} /> : tab === "history" ? <HistoryPanel session={session} /> : <PeoplePanel session={session} participants={[...(live.self ? [live.self] : []), ...live.participants]} />}
        </div>
      </aside>
    </div>
  );
}

function StudioClock({ session }: { session: SessionDetail }) {
  const since = session.studio?.startedAt;
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (session.studio?.state !== "ready" || !since) return null;
  return <span className="badge">Studio on for {duration((Date.now() - +new Date(since)) / 1000)}</span>;
}

function StopStudio({ session }: { session: SessionDetail }) {
  const [open, setOpen] = useState(false);
  const [run, busy] = useAction();
  return (
    <>
      <Button icon={<Power size={17} />} onClick={() => setOpen(true)}><span className="wide-only">Stop studio</span></Button>
      {open && (
        <Dialog title="Stop the studio?" onClose={() => setOpen(false)}>
          <p>It closes for everyone in the session. Save in the DAW first: anything saved to the session folder is kept as a version, and unsaved changes are lost.</p>
          <div className="row">
            <Button look="danger" busy={busy} onClick={() => void run(() => post(`/sessions/${session.id}/studio/stop`)).then(() => setOpen(false))}>Stop studio</Button>
            <Button onClick={() => setOpen(false)}>Keep playing</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** What fills the page while no DAW is streaming: how to start, and how the track got here. */
function Quiet({ session, onHost, busy }: { session: SessionDetail; onHost: () => void; busy: boolean }) {
  const daw = dawById(session.dawId)!;
  const info = useInfo().data;
  const [run, starting] = useAction();
  const [move, setMove] = useState<string | null>(null);
  const canEdit = session.role !== "viewer";
  const studio = session.studio;
  const start = (moveHere = false) =>
    run(async () => {
      try {
        await post(`/sessions/${session.id}/studio/start`, { move: moveHere });
        setMove(null);
        await queries.invalidateQueries({ queryKey: ["session", session.id] });
      } catch (err) {
        if (err instanceof ApiFailure && err.code === "studio_busy" && err.extra.canMove) return setMove(err.message);
        throw err;
      }
    });

  let body: ReactNode;
  if (session.host === "cloud") {
    if (studio?.state === "starting" || studio?.state === "ready") body = <Warming name={daw.name} slow={studio.state === "ready"} />;
    else if (studio?.state === "stopping") body = <><h2>The studio is shutting down</h2><p>Saving the last changes. You can start it again in a minute.</p></>;
    else
      body = (
        <>
          <h2>{studio?.detail && studio.state !== "failed" ? studio.detail : `Open ${daw.name}`}</h2>
          {studio?.state === "failed" && <p className="problem" role="alert">{studio.detail}</p>}
          <p>{canEdit ? "The studio takes a minute or two to start. Everyone here will see and hear it, with your files already in place." : "When an editor starts the studio, you'll see and hear it here."}</p>
          {canEdit && <Button look="primary" className="big" icon={<Power size={18} />} busy={starting} onClick={() => void start()}>Start studio</Button>}
        </>
      );
  } else {
    body = (
      <>
        <h2>Nobody is hosting right now</h2>
        <p>{canEdit ? `Open ${daw.name}, then host it here. Everyone in the session sees and hears it live.` : "When someone hosts, you'll see and hear their DAW here."}</p>
        {canEdit && (
          <div className="row center">
            <Button look="primary" className="big" busy={busy} onClick={onHost}>{bridge ? "Host from this computer" : "Share from this browser"}</Button>
            {!bridge && info?.downloadUrl && <a className="btn big" href={info.downloadUrl}>Get the desktop app</a>}
          </div>
        )}
        {canEdit && !bridge && <p className="hint">Sharing from a browser lets people watch and listen. The desktop app also lets them play, and shares sound on every system.</p>}
      </>
    );
  }
  return (
    <div className="room-idle">
      <div className="quiet-card">{body}</div>
      <SessionArrangement session={session} />
      {move && (
        <Dialog title="Move your studio here?" onClose={() => setMove(null)}>
          <p>{move} The other session's files are saved first, and people in it will stop seeing the studio.</p>
          <div className="row">
            <Button look="primary" busy={starting} onClick={() => void start(true)}>Move it here</Button>
            <Button onClick={() => setMove(null)}>Leave it</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Warming({ name, slow }: { name: string; slow: boolean }) {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const line = slow || s > 70 ? "Connecting to its screen and sound" : s > 35 ? `Opening ${name}` : s > 12 ? "Bringing in your files" : "Waking up the machine";
  return (
    <div className="warming" role="status">
      <div className="warm-lanes" aria-hidden>
        {[0, 1, 2, 3].map((i) => <span key={i} style={{ "--i": i } as React.CSSProperties} />)}
        <b />
      </div>
      <h2>Starting your studio</h2>
      <p>{line}</p>
    </div>
  );
}

const useHistory = (id: string) => ({
  activity: useQuery({ queryKey: ["activity", id], queryFn: () => api<ActivityItem[]>(`/sessions/${id}/activity`) }),
  snapshots: useQuery({ queryKey: ["snapshots", id], queryFn: () => api<Snapshot[]>(`/sessions/${id}/snapshots`) }),
});

function SessionArrangement({ session }: { session: SessionDetail }) {
  const { activity, snapshots } = useHistory(session.id);
  const [open, setOpen] = useState<Snapshot | null>(null);
  const clips = useMemo(() => clipsFromActivity(activity.data ?? []), [activity.data]);
  return (
    <>
      <Arrangement members={session.members} clips={clips} snapshots={snapshots.data} onSnapshot={setOpen} />
      {open && <SnapshotDialog session={session} snapshot={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function HistoryPanel({ session }: { session: SessionDetail }) {
  const { activity, snapshots } = useHistory(session.id);
  const [open, setOpen] = useState<Snapshot | null>(null);
  if (activity.isPending) return <Loading />;
  const who = (id: string | null) => nameOf(session.members, id);
  const file = (a: ActivityItem) => String(a.data.path ?? "").split("/").pop();
  const say = (a: ActivityItem): string | null => {
    switch (a.type) {
      case "file.saved": return `${who(a.userId)} saved ${file(a)}, version ${a.data.version}`;
      case "file.deleted": return `${who(a.userId)} deleted ${file(a)}`;
      case "snapshot.created": return `${who(a.userId)} took a snapshot, “${a.data.name}”`;
      case "snapshot.restored": return `${who(a.userId)} went back to “${a.data.name}”`;
      case "member.joined": return `${who(a.userId)} joined`;
      case "member.left": return `${who(a.userId)} left`;
      case "member.removed": return `${who(a.userId)} removed someone`;
      case "session.created": return `${who(a.userId)} started the session`;
      case "session.renamed": return `${who(a.userId)} renamed the session to ${a.data.name}`;
      case "studio.started": return `${who(a.userId)} started the studio`;
      case "studio.stopped": return a.data.detail ? String(a.data.detail) : "The studio was stopped";
      default: return null;
    }
  };
  return (
    <div className="panel history">
      {session.role !== "viewer" && <div className="panel-act"><SnapshotButton session={session} /></div>}
      {!!snapshots.data?.length && (
        <section>
          <h2>Snapshots</h2>
          <ul className="snaps">
            {snapshots.data.map((s) => (
              <li key={s.id}><button type="button" onClick={() => setOpen(s)}><strong>{s.name}</strong><span>{who(s.createdBy)}, {ago(s.createdAt)}</span></button></li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2>Everything that's happened</h2>
        <ol className="log">
          {activity.data?.map((a) => {
            const text = say(a);
            return text && <li key={a.id} style={{ "--track": session.members.find((m) => m.userId === a.userId)?.color ?? "#7b8894" } as React.CSSProperties}><p>{text}</p><time dateTime={a.at}>{ago(a.at)}</time></li>;
          })}
        </ol>
      </section>
      {open && <SnapshotDialog session={session} snapshot={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function SessionMenu({ session }: { session: SessionDetail }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(session.name);
  const [sure, setSure] = useState(false);
  const [run, busy] = useAction();
  const go = useNavigate();
  return (
    <>
      <Button look="quiet" icon={<MoreHorizontal size={19} />} aria-label="Session settings" onClick={() => setOpen(true)} />
      {open && (
        <Dialog title="Session settings" onClose={() => (setOpen(false), setSure(false))}>
          <form className="inline" onSubmit={(e) => (e.preventDefault(), void run(() => api(`/sessions/${session.id}`, "PATCH", { name }), "Renamed").then(() => setOpen(false)))}>
            <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
            <Button type="submit" busy={busy}>Rename</Button>
          </form>
          <hr />
          {sure ? (
            <>
              <p><strong>Delete {session.name} for everyone?</strong> Its files, versions and chat go with it. Support can recover it for 30 days.</p>
              <div className="row">
                <Button look="danger" busy={busy} onClick={() => void run(async () => (await api(`/sessions/${session.id}`, "DELETE"), queries.invalidateQueries({ queryKey: ["sessions"] }), go("/")), "Session deleted")}>Delete session</Button>
                <Button onClick={() => setSure(false)}>Keep it</Button>
              </div>
            </>
          ) : (
            <Button look="danger" onClick={() => setSure(true)}>Delete session</Button>
          )}
        </Dialog>
      )}
    </>
  );
}
