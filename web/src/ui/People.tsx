import { type Participant, type SessionDetail, dawById } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, MicOff, Send, UserPlus } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { ChatMessage } from "@syncdaw/shared";
import { api, post, queries } from "../api";
import { ago, clock } from "../format";
import type { LiveRoom } from "../live/room";
import { useAction, useMe } from "./hooks";
import { Button, Chip, CopyBox, Dialog, Field, Loading } from "./kit";

export function Chat({ session }: { session: SessionDetail }) {
  const q = useQuery({ queryKey: ["chat", session.id], queryFn: () => api<ChatMessage[]>(`/sessions/${session.id}/messages`), staleTime: Infinity });
  const [text, setText] = useState("");
  const [run] = useAction();
  const me = useMe().data;
  const list = useRef<HTMLOListElement>(null);
  const count = q.data?.length ?? 0;
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText("");
    void run(async () => {
      try {
        addMessage(session.id, await post<ChatMessage>(`/sessions/${session.id}/messages`, { body }));
      } catch (err) {
        setText(body);
        throw err;
      }
    });
  };
  return (
    <div className="panel chat">
      {q.isPending ? (
        <Loading />
      ) : (
        <ol ref={list} aria-live="polite" aria-label="Messages" tabIndex={0}>
          {!count && <li className="panel-empty">Say hello. Messages stay here for anyone who joins later.</li>}
          {q.data?.map((m, i) => {
            const prev = q.data[i - 1];
            const same = prev?.userId === m.userId && +new Date(m.at) - +new Date(prev!.at) < 5 * 60_000;
            return (
              <li key={m.id} className={`${m.userId === me?.id ? "mine" : ""} ${same ? "same" : ""}`} style={{ "--track": session.members.find((x) => x.userId === m.userId)?.color ?? "#7b8894" } as React.CSSProperties}>
                {!same && <span className="chat-who"><strong>{m.name}</strong> <time dateTime={m.at}>{clock(m.at)}</time></span>}
                <p>{m.body}</p>
              </li>
            );
          })}
        </ol>
      )}
      <form onSubmit={send}>
        <input aria-label="Message" placeholder="Message" value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        <Button look="primary" type="submit" icon={<Send size={16} />} aria-label="Send" disabled={!text.trim()} />
      </form>
    </div>
  );
}

export const addMessage = (sessionId: string, m: ChatMessage) => queries.setQueryData<ChatMessage[]>(["chat", sessionId], (old) => (old && !old.some((x) => x.id === m.id) ? [...old, m] : old));

export function PeoplePanel({ session, participants }: { session: SessionDetail; participants: Participant[] }) {
  const me = useMe().data;
  const [run] = useAction();
  const go = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const here = new Set(participants.map((p) => p.userId));
  const owner = session.role === "owner";
  return (
    <div className="panel people">
      <p className="hint">{session.members.length} of {session.peopleLimit} places taken</p>
      <ul>
        {session.members.map((m) => (
          <li key={m.userId}>
            <Chip who={m} live={here.has(m.userId)} />
            <div>
              <strong>{m.name}{m.userId === me?.id && " (you)"}</strong>
              <span>{here.has(m.userId) ? "Here now" : "Away"}</span>
            </div>
            {owner && m.role !== "owner" ? (
              <>
                <select aria-label={`What ${m.name} can do`} value={m.role} onChange={(e) => void run(() => api(`/sessions/${session.id}/members/${m.userId}`, "PATCH", { role: e.target.value }))}>
                  <option value="editor">Editor</option>
                  <option value="viewer">Listener</option>
                </select>
                <Button look="quiet" onClick={() => void run(() => api(`/sessions/${session.id}/members/${m.userId}`, "DELETE"), `${m.name} was removed`)}>Remove</Button>
              </>
            ) : (
              <span className="role">{{ owner: "Owner", editor: "Editor", viewer: "Listener" }[m.role]}</span>
            )}
          </li>
        ))}
      </ul>
      {!owner && <Button onClick={() => setLeaving(true)}>Leave session</Button>}
      {leaving && (
        <Dialog title={`Leave ${session.name}?`} onClose={() => setLeaving(false)}>
          <p>You'll need a new invite to come back. Everything you added stays in the session.</p>
          <Button look="danger" onClick={() => void run(async () => (await api(`/sessions/${session.id}/members/${me!.id}`, "DELETE"), queries.invalidateQueries({ queryKey: ["sessions"] }), go("/")))}>Leave session</Button>
        </Dialog>
      )}
    </div>
  );
}

export function InviteButton({ session, eager }: { session: SessionDetail; eager?: boolean }) {
  const [open, setOpen] = useState(!!eager);
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  const [email, setEmail] = useState("");
  const [links, setLinks] = useState<Partial<Record<"editor" | "viewer", string>>>({});
  const [run, busy] = useAction();
  const existing = useQuery({ queryKey: ["invites", session.id], queryFn: () => api<Array<{ id: string; role: string; uses: number; expiresAt: string }>>(`/sessions/${session.id}/invites`), enabled: open });
  const make = () => run(async () => {
    const { url } = await post<{ url: string }>(`/sessions/${session.id}/invites`, { role });
    setLinks((l) => ({ ...l, [role]: url }));
    void existing.refetch();
  });
  return (
    <>
      <Button look="primary" icon={<UserPlus size={17} />} onClick={() => setOpen(true)}><span className="wide-only">Invite</span></Button>
      {open && (
        <Dialog title="Invite people" onClose={() => setOpen(false)}>
          <fieldset className="seg">
            <legend className="sr">What they can do</legend>
            {(["editor", "viewer"] as const).map((r) => (
              <label key={r}>
                <input type="radio" name="role" checked={role === r} onChange={() => setRole(r)} />
                <span><strong>{r === "editor" ? "Editor" : "Listener"}</strong>{r === "editor" ? "Plays, edits and saves" : "Watches, listens and talks"}</span>
              </label>
            ))}
          </fieldset>
          {role === "editor" && session.host === "cloud" && session.licenseMode === "own" && <p className="hint">Editors use the studio as you, including the DAW you've activated. Invite people you trust.</p>}
          {links[role] ? <CopyBox value={links[role]!} label="Invite link" /> : <Button look="primary" busy={busy} onClick={() => void make()}>Create link</Button>}
          <form className="inline" onSubmit={(e) => (e.preventDefault(), void run(() => post(`/sessions/${session.id}/invites`, { role, email }), `Invite sent to ${email}`).then((r) => r && setEmail("")))}>
            <Field label="Or send it by email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" required />
            <Button type="submit">Send</Button>
          </form>
          {!!existing.data?.length && (
            <ul className="invite-list" aria-label="Links that still work">
              {existing.data.map((i) => (
                <li key={i.id}>
                  <span>{i.role === "editor" ? "Editor" : "Listener"} link, used {i.uses} {i.uses === 1 ? "time" : "times"}, ends {ago(i.expiresAt)}</span>
                  <Button look="quiet" onClick={() => void run(async () => (await api(`/sessions/${session.id}/invites/${i.id}`, "DELETE"), setLinks({}), existing.refetch()))}>Turn off</Button>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
    </>
  );
}

/** The owner's own key, to hand when the DAW asks for it. */
export function LicenseButton({ session, room }: { session: SessionDetail; room: LiveRoom }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [run, busy] = useAction();
  const daw = dawById(session.dawId)!;
  const saved = useQuery({ queryKey: ["license", daw.id], queryFn: () => api<{ key: string }>(`/licenses/${daw.id}`).catch(() => null), enabled: open, gcTime: 0 });
  return (
    <>
      <Button icon={<KeyRound size={16} />} onClick={() => setOpen(true)}>License</Button>
      {open && (
        <Dialog title={`Your ${daw.name} license`} onClose={() => setOpen(false)}>
          <p>Activate {daw.name} in the studio the way you would on a new computer. It stays activated on your studio, for every session you use it in.</p>
          {saved.data ? (
            <>
              <CopyBox value={saved.data.key} label="License key" />
              <div className="row">
                <Button onClick={() => (room.control({ t: "text", text: saved.data!.key }), setOpen(false))}>Type it into the studio</Button>
                <Button look="quiet" onClick={() => void run(() => api(`/licenses/${daw.id}`, "DELETE"), "License forgotten").then(() => saved.refetch())}>Forget it</Button>
              </div>
              <p className="hint">Click the box in {daw.name} where the key goes first. Everyone in the session can see the screen while it's typed.</p>
            </>
          ) : (
            <form onSubmit={(e) => (e.preventDefault(), void run(() => api(`/licenses/${daw.id}`, "PUT", { key }), "License saved").then(() => (setKey(""), saved.refetch())))}>
              <Field label="License key or serial" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} required hint="Optional. We store it encrypted and only show it to you." />
              <Button look="primary" type="submit" busy={busy}>Save license</Button>
            </form>
          )}
        </Dialog>
      )}
    </>
  );
}

export function LivePeople({ room, participants, self }: { room: LiveRoom; participants: Participant[]; self: Participant | null }) {
  const [bursts, setBursts] = useState<Array<{ key: number; id: string }>>([]);
  useEffect(
    () =>
      room.on((e) => {
        if (e.type !== "reaction") return;
        const key = Math.random();
        setBursts((b) => [...b.slice(-20), { key, id: e.id }]);
        setTimeout(() => setBursts((b) => b.filter((x) => x.key !== key)), 1200);
      }),
    [room],
  );
  const people = [...(self?.kind === "person" ? [self] : []), ...participants.filter((p) => p.kind === "person")];
  return (
    <ul className="live-people" aria-label="Here now">
      {people.map((p) => (
        <li key={p.id} data-person={p.id}>
          <Chip who={p} live />
          {!p.mic && <MicOff size={10} className="muted" aria-label="Muted" />}
          {bursts.filter((b) => b.id === p.id).map((b) => <i key={b.key} className="burst" aria-hidden />)}
        </li>
      ))}
    </ul>
  );
}
