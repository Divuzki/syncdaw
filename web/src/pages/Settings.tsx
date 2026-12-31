import { type StudioInfo, TRACK_COLORS, dawById } from "@syncdaw/shared";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, post, queries } from "../api";
import { ago } from "../format";
import { bridge } from "../live/bridge";
import { Footer } from "../ui/Shell";
import { useAction, useMe, useTitle } from "../ui/hooks";
import { Button, Chip, Dialog, Field } from "../ui/kit";

const COLOR_NAMES = ["Orange", "Teal", "Violet", "Amber", "Pink", "Green", "Blue", "Brown"];

export default function Settings() {
  useTitle("Settings");
  const me = useMe().data!;
  const [name, setName] = useState(me.name);
  const [run, busy] = useAction();
  const studios = useQuery({ queryKey: ["studios"], queryFn: () => api<Array<StudioInfo & { lastUsedAt: string }>>("/studios") });
  const logins = useQuery({ queryKey: ["logins"], queryFn: () => api<Array<{ id: string; userAgent: string; lastUsedAt: string; current: boolean }>>("/me/logins") });
  const [resetting, setResetting] = useState<StudioInfo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState("");
  const refresh = () => queries.invalidateQueries({ queryKey: ["me"] });

  const addPasskey = () =>
    run(async () => {
      const { flow, options } = await post<{ flow: string; options: never }>("/auth/passkeys/register/start");
      await post("/auth/passkeys/register/finish", { flow, response: await startRegistration({ optionsJSON: options }) });
      await refresh();
    }, "Passkey added");
  const signOut = () => run(async () => {
    await post("/auth/logout");
    queries.clear();
    location.assign("/");
  });

  return (
    <div className="page settings">
      <h1 className="page-title">Settings</h1>
      <section>
        <h2>You</h2>
        <form className="inline" onSubmit={(e) => (e.preventDefault(), void run(() => api("/me", "PATCH", { name }), "Saved").then(refresh))}>
          <Field label="Name" hint="What people see next to your pointer and saves." value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
          <Button type="submit" busy={busy} disabled={name.trim() === me.name}>Save</Button>
        </form>
        <fieldset className="colors">
          <legend>Your track color</legend>
          {TRACK_COLORS.map((c, i) => (
            <label key={c} style={{ "--track": c } as React.CSSProperties}>
              <input type="radio" name="color" checked={me.color === c} onChange={() => void run(() => api("/me", "PATCH", { color: c })).then(refresh)} />
              <span className="sr">{COLOR_NAMES[i]}</span>
            </label>
          ))}
          <Chip who={me} />
        </fieldset>
      </section>

      <section>
        <h2>Signing in</h2>
        <p>You sign in as <strong>{me.email}</strong>.</p>
        {!bridge && browserSupportsWebAuthn() && (
          <div className="row">
            <Button onClick={() => void addPasskey()}>{me.hasPasskey ? "Add another passkey" : "Add a passkey"}</Button>
            {me.hasPasskey && <Button look="quiet" onClick={() => void run(() => api("/me/passkeys", "DELETE"), "Passkeys removed").then(refresh)}>Remove passkeys</Button>}
            <span className="hint">Sign in with your fingerprint, face or screen lock.</span>
          </div>
        )}
        <ul className="rows">
          {logins.data?.map((l) => (
            <li key={l.id}>
              <span><strong>{device(l.userAgent)}</strong>{l.current ? "This device" : `Last used ${ago(l.lastUsedAt)}`}</span>
              {l.current ? <Button onClick={() => void signOut()}>Sign out</Button> : <Button look="quiet" onClick={() => void run(() => api(`/me/logins/${l.id}`, "DELETE")).then(() => logins.refetch())}>Sign it out</Button>}
            </li>
          ))}
        </ul>
      </section>

      {!!studios.data?.length && (
        <section>
          <h2>Your cloud studios</h2>
          <p>You have one machine for each DAW. It keeps your settings and activated licenses between sessions. Studios you don't open for {me.plan === "free" ? "14" : "90"} days are cleared; your session files are kept either way.</p>
          <ul className="rows">
            {studios.data.map((s) => (
              <li key={s.id}>
                <span><strong>{dawById(s.dawId)?.name}</strong>{s.state === "off" || s.state === "failed" ? `Last used ${ago(s.lastUsedAt)}` : "Running"}</span>
                <Button look="quiet" disabled={!["off", "failed"].includes(s.state)} onClick={() => setResetting(s)}>Reset</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2>Your data</h2>
        <div className="row">
          <a className="btn" href="/api/me/export" download>Download your data</a>
          <Button look="danger" onClick={() => setDeleting(true)}>Delete account</Button>
        </div>
      </section>
      <Footer />

      {resetting && (
        <Dialog title={`Reset your ${dawById(resetting.dawId)?.name} studio?`} onClose={() => setResetting(null)}>
          <p>Its settings, extra plugins and activated license are erased, and you start fresh next time. Deactivate the license in the DAW first if your vendor limits activations. Session files aren't affected.</p>
          <Button look="danger" busy={busy} onClick={() => void run(() => api(`/studios/${resetting.id}`, "DELETE"), "Studio reset").then(() => (setResetting(null), studios.refetch()))}>Reset studio</Button>
        </Dialog>
      )}
      {deleting && (
        <Dialog title="Delete your account?" onClose={() => setDeleting(false)}>
          <p>This ends your plan and deletes every session you own, for everyone in them. It can't be undone. Download anything you want to keep first.</p>
          <form onSubmit={(e) => (e.preventDefault(), void run(async () => (await api("/me", "DELETE", { email: confirm }), queries.clear(), location.assign("/"))))}>
            <Field label={`Type ${me.email} to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" required />
            <Button look="danger" type="submit" busy={busy}>Delete account</Button>
          </form>
        </Dialog>
      )}
    </div>
  );
}

function device(ua: string): string {
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /Linux/.test(ua) ? "Linux" : "Unknown device";
  const app = /Electron/.test(ua) ? "SyncDAW app" : /Edg\//.test(ua) ? "Edge" : /Firefox/.test(ua) ? "Firefox" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : null;
  return app ? `${app} on ${os}` : os;
}
