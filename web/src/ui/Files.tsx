import type { FileInfo, FileVersion, Member, SessionDetail, Snapshot } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { Download, FolderOpen, FolderSync, Hand, History, RotateCcw, Trash2, Upload } from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type UploadProgress, api, post, queries, uploadFile } from "../api";
import { ago, bytes } from "../format";
import { type SyncStatus, bridge } from "../live/bridge";
import { useAction, useInfo, useMe } from "./hooks";
import { Button, Dialog, Field, Loading } from "./kit";

const download = async (sessionId: string, versionId: string) => {
  const { url } = await api<{ url: string }>(`/sessions/${sessionId}/versions/${versionId}/url`);
  const a = document.createElement("a");
  a.href = url;
  a.click();
};
export const nameOf = (members: Member[], id: string | null) => (id ? (members.find((m) => m.userId === id)?.name ?? "A former member") : "The studio");

export function FilesPanel({ session }: { session: SessionDetail }) {
  const files = useQuery({ queryKey: ["files", session.id], queryFn: () => api<FileInfo[]>(`/sessions/${session.id}/files`) });
  const [progress, setProgress] = useState<Record<string, UploadProgress>>({});
  const [over, setOver] = useState(false);
  const [history, setHistory] = useState<FileInfo | null>(null);
  const [removing, setRemoving] = useState<FileInfo | null>(null);
  const [run] = useAction();
  const me = useMe().data;
  const input = useRef<HTMLInputElement>(null);
  const canEdit = session.role !== "viewer";

  async function add(list: Array<{ file: File; path: string }>) {
    for (const { file, path } of list) {
      try {
        await uploadFile(session.id, file, path, files.data ?? [], undefined, (p) => setProgress((all) => ({ ...all, [p.path]: p })));
      } catch (err) {
        toast.error((err as Error).message);
      }
      setProgress(({ [path]: _done, ...rest }) => rest);
    }
    void queries.invalidateQueries({ queryKey: ["files", session.id] });
  }
  const drop = async (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    // Entries have to be collected before the first await, or the browser empties the list.
    const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry()).filter((x) => !!x);
    const out: Array<{ file: File; path: string }> = [];
    const walk = async (entry: FileSystemEntry): Promise<void> => {
      if (entry.isFile) {
        const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
        out.push({ file, path: entry.fullPath.slice(1) });
        return;
      }
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
        if (!batch.length) break;
        for (const b of batch) await walk(b);
      }
    };
    for (const en of entries) await walk(en);
    await add(out);
  };

  return (
    <div className={`panel files ${over ? "over" : ""}`} onDragOver={canEdit ? (e) => (e.preventDefault(), setOver(true)) : undefined} onDragLeave={() => setOver(false)} onDrop={canEdit ? (e) => void drop(e) : undefined}>
      {canEdit && (
        <div className="panel-act">
          <Button icon={<Upload size={16} />} onClick={() => input.current?.click()}>Add files</Button>
          <input ref={input} type="file" multiple hidden onChange={(e) => (void add([...(e.target.files ?? [])].map((file) => ({ file, path: file.name }))), (e.target.value = ""))} />
          <SnapshotButton session={session} disabled={!files.data?.length} />
        </div>
      )}
      <LinkedFolder session={session} />
      {Object.values(progress).map((p) => (
        <div key={p.path} className="uploading">
          <span>{p.path}</span>
          <progress max={1} value={p.fraction} aria-label={`Uploading ${p.path}`} />
        </div>
      ))}
      {files.isPending ? (
        <Loading />
      ) : !files.data?.length ? (
        <p className="panel-empty">{session.host === "cloud" ? "Anything you save in the studio appears here, with every version kept." : "Drop your project here, or link its folder in the desktop app. Every save is kept as a version."}</p>
      ) : (
        <ul className="file-list">
          {files.data.map((f) => {
            const holder = f.lockedBy && session.members.find((m) => m.userId === f.lockedBy);
            const mine = f.lockedBy === me?.id;
            return (
              <li key={f.id}>
                <div className="file-main">
                  <strong title={f.path}>{f.path}</strong>
                  <span>Version {f.version}, {nameOf(session.members, f.updatedBy)}, {ago(f.updatedAt)}, {bytes(f.size)}</span>
                  {f.lockedBy && <span className="held" style={{ "--track": holder ? holder.color : undefined } as React.CSSProperties}>{mine ? "You're working on this" : `${nameOf(session.members, f.lockedBy)} is working on this`}</span>}
                </div>
                <div className="file-act">
                  <Button look="quiet" icon={<Download size={16} />} aria-label={`Download ${f.path}`} onClick={() => void run(() => download(session.id, f.versionId))} />
                  <Button look="quiet" icon={<History size={16} />} aria-label={`Versions of ${f.path}`} onClick={() => setHistory(f)} />
                  {canEdit && (
                    <>
                      <Button look="quiet" icon={<Hand size={16} />} aria-pressed={!!f.lockedBy} disabled={!!f.lockedBy && !mine && session.role !== "owner"} aria-label={f.lockedBy ? `Release ${f.path}` : `Hold ${f.path} while you work on it`} title={f.lockedBy ? "Release" : "Hold while you work on it"} onClick={() => void run(() => api(`/sessions/${session.id}/files/${f.id}/lock`, f.lockedBy ? "DELETE" : "PUT"))} />
                      <Button look="quiet" icon={<Trash2 size={16} />} aria-label={`Delete ${f.path}`} onClick={() => setRemoving(f)} />
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {history && <Versions session={session} file={history} onClose={() => setHistory(null)} />}
      {removing && (
        <Dialog title={`Delete ${removing.path}?`} onClose={() => setRemoving(null)}>
          <p>It disappears for everyone in the session. You can get it back by going to an earlier snapshot.</p>
          <div className="row">
            <Button look="danger" onClick={() => void run(() => api(`/sessions/${session.id}/files/${removing.id}?baseVersion=${removing.version}`, "DELETE"), "Deleted").then(() => setRemoving(null))}>Delete file</Button>
            <Button onClick={() => setRemoving(null)}>Keep it</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Versions({ session, file, onClose }: { session: SessionDetail; file: FileInfo; onClose: () => void }) {
  const q = useQuery({ queryKey: ["versions", file.id, file.version], queryFn: () => api<FileVersion[]>(`/sessions/${session.id}/files/${file.id}/versions`) });
  const [run, busy] = useAction();
  return (
    <Dialog title={file.path} onClose={onClose} wide>
      {q.isPending ? (
        <Loading />
      ) : (
        <ol className="versions">
          {q.data?.map((v, i) => (
            <li key={v.id} style={{ "--track": session.members.find((m) => m.userId === v.createdBy)?.color ?? "#7b8894" } as React.CSSProperties}>
              <span className="v-num">{v.number}</span>
              <div>
                <strong>{v.note ?? nameOf(session.members, v.createdBy)}</strong>
                <span>{v.note ? `${nameOf(session.members, v.createdBy)}, ` : ""}{ago(v.createdAt)}, {bytes(v.size)}</span>
              </div>
              <Button look="quiet" icon={<Download size={16} />} aria-label={`Download version ${v.number}`} onClick={() => void run(() => download(session.id, v.id))} />
              {i > 0 && session.role !== "viewer" ? (
                <Button icon={<RotateCcw size={15} />} disabled={busy} onClick={() => void run(() => post(`/sessions/${session.id}/files/${file.id}/restore`, { versionId: v.id }), `Version ${v.number} is back`).then(onClose)}>Bring back</Button>
              ) : (
                <span className="v-now">{i === 0 ? "Current" : ""}</span>
              )}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}

export function SnapshotButton({ session, disabled }: { session: SessionDetail; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [run, busy] = useAction();
  return (
    <>
      <Button disabled={disabled} onClick={() => setOpen(true)}>Take snapshot</Button>
      {open && (
        <Dialog title="Take a snapshot" onClose={() => setOpen(false)}>
          <p>Marks every file as it is right now, so you can come back to this exact moment.</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => post(`/sessions/${session.id}/snapshots`, { name, note: note || undefined }), "Snapshot taken").then((r) => {
                if (!r) return;
                setOpen(false);
                setName("");
                setNote("");
                void queries.invalidateQueries({ queryKey: ["snapshots", session.id] });
              });
            }}
          >
            <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Before the drop change" required maxLength={80} autoFocus />
            <Field label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
            <Button look="primary" type="submit" busy={busy}>Take snapshot</Button>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function SnapshotDialog({ session, snapshot, onClose }: { session: SessionDetail; snapshot: Snapshot; onClose: () => void }) {
  const [run, busy] = useAction();
  return (
    <Dialog title={snapshot.name} onClose={onClose}>
      <p>
        Taken by {nameOf(session.members, snapshot.createdBy)} {ago(snapshot.createdAt)}, with {snapshot.fileCount} {snapshot.fileCount === 1 ? "file" : "files"}.
      </p>
      {snapshot.note && <blockquote>{snapshot.note}</blockquote>}
      {session.role !== "viewer" && (
        <>
          <p>Going back to it changes the files for everyone. We'll snapshot how things are now first, so you can undo it.</p>
          <Button look="primary" busy={busy} icon={<RotateCcw size={16} />} onClick={() => void run(() => post(`/sessions/${session.id}/snapshots/${snapshot.id}/restore`), `Back to “${snapshot.name}”`).then(onClose)}>Go back to this</Button>
        </>
      )}
    </Dialog>
  );
}

/** Desktop app only: a folder on this computer that always matches the session. */
function LinkedFolder({ session }: { session: SessionDetail }) {
  const info = useInfo().data;
  const [s, setS] = useState<SyncStatus | null>(null);
  const [run, busy] = useAction();
  useEffect(() => {
    if (bridge?.kind !== "desktop") return;
    void bridge.sync.status(session.id).then(setS);
    return bridge.sync.onStatus((v) => v.sessionId === session.id && setS(v));
  }, [session.id]);
  if (bridge?.kind !== "desktop") {
    if (session.host !== "own" || !info?.downloadUrl) return null;
    return <p className="hint">Tired of uploading by hand? The <a href={info.downloadUrl}>desktop app</a> keeps your project folder in sync.</p>;
  }
  if (!s)
    return session.role === "viewer" ? null : (
      <div className="folder">
        <p>Link a folder and every save in your DAW becomes a version here.</p>
        <Button icon={<FolderSync size={16} />} busy={busy} onClick={() => void run(async () => setS(await bridge!.sync.link(session.id, session.name)))}>Link a folder</Button>
      </div>
    );
  return (
    <div className={`folder ${s.state}`} role="status">
      <p>
        <strong>{s.state === "synced" ? "Folder is up to date" : s.state === "syncing" ? `Syncing${s.pending ? ` ${s.pending} ${s.pending === 1 ? "file" : "files"}` : ""}` : s.state === "paused" ? "Syncing is paused" : "Syncing hit a problem"}</strong>
        <span title={s.folder}>{s.message ?? s.folder}</span>
        {s.conflicts.length > 0 && <span>Someone else changed a file you were editing. Your copy was kept as {s.conflicts.at(-1)}.</span>}
      </p>
      <div className="row">
        <Button icon={<FolderOpen size={16} />} onClick={() => void bridge!.sync.open(session.id)}>Open folder</Button>
        {s.state === "paused" && <Button onClick={() => void bridge!.sync.resume(session.id)}>I removed them on purpose</Button>}
        <Button look="quiet" onClick={() => void bridge!.sync.unlink(session.id).then(() => setS(null))}>Unlink</Button>
      </div>
    </div>
  );
}
