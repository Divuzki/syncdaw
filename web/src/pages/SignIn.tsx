import { dawById } from "@syncdaw/shared";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, KeyRound } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiFailure, api, post, queries } from "../api";
import { bridge } from "../live/bridge";
import { Footer } from "../ui/Shell";
import { useAction, useInfo, useMe, useTitle } from "../ui/hooks";
import { Button, Field, Loading, Logo } from "../ui/kit";

const ERRORS: Record<string, string> = {
  expired: "That took too long. Try again.",
  google_failed: "Google sign-in didn't finish. Try again, or use your email.",
  google_unverified: "Google hasn't verified that email address. Use your email instead.",
  suspended: "This account is suspended. Contact support if you think that's a mistake.",
};

const GoogleMark = () => (
  <svg viewBox="0 0 18 18" width="17" height="17" aria-hidden>
    <path fill="#4285F4" d="M17.6 9.200c0-.6-.1-1.200-.2-1.800H9v3.500h4.800a4.100 4.100 0 0 1-1.800 2.700v2.200h2.900c1.700-1.600 2.700-3.900 2.700-6.600z" />
    <path fill="#34A853" d="M9 18c2.400 0 4.500-.8 6-2.200l-2.900-2.200c-.8.5-1.800.9-3.100.9-2.300 0-4.300-1.600-5-3.700H1v2.300A9 9 0 0 0 9 18z" />
    <path fill="#FBBC05" d="M4 10.700a5.400 5.400 0 0 1 0-3.400V5H1a9 9 0 0 0 0 8z" />
    <path fill="#EA4335" d="M9 3.600c1.300 0 2.500.5 3.400 1.300L15 2.300A9 9 0 0 0 1 5l3 2.300C4.700 5.200 6.700 3.600 9 3.600z" />
  </svg>
);

export function SignIn() {
  useTitle("Sign in");
  const [params] = useSearchParams();
  const next = /^\/(?![/\\])/.test(params.get("next") ?? "") ? params.get("next")! : "/";
  const go = useNavigate();
  const me = useMe();
  const info = useInfo().data;
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [problem, setProblem] = useState<string | null>(ERRORS[params.get("error") ?? ""] ?? null);
  const [run, busy] = useAction();

  if (me.data) return <Navigate to={next} replace />;
  const done = async () => {
    await queries.invalidateQueries({ queryKey: ["me"] });
    void go(next, { viewTransition: true });
  };
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setProblem(null);
    try {
      await post("/auth/email/start", { email });
      setStep("code");
    } catch (err) {
      setProblem((err as Error).message);
    }
  };
  const passkey = () =>
    run(async () => {
      const { flow, options } = await post<{ flow: string; options: never }>("/auth/passkeys/login/start");
      await post("/auth/passkeys/login/finish", { flow, response: await startAuthentication({ optionsJSON: options }) });
      await done();
    });

  return (
    <div className="gate">
      <Logo />
      <main id="main" className="gate-card">
        {step === "email" ? (
          <>
            <h1>Sign in or create an account</h1>
            <form onSubmit={(e) => void run(() => send(e))}>
              <Field label="Email" type="email" name="email" autoComplete="username webauthn" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} error={problem} hint="We'll send you a code. There's no password to remember." />
              <Button look="primary" type="submit" busy={busy}>Send code</Button>
            </form>
            {bridge?.kind === "desktop" ? (
              <div className="gate-more">
                <Button icon={<ExternalLink size={17} />} onClick={() => void run(async () => (await bridge!.signIn(), done()))}>Sign in with your browser</Button>
              </div>
            ) : (
              <div className="gate-more">
                {info?.google && (
                  <a className="btn" href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}>
                    <GoogleMark /> Continue with Google
                  </a>
                )}
                {browserSupportsWebAuthn() && <Button icon={<KeyRound size={17} />} onClick={() => void passkey()}>Use a passkey</Button>}
              </div>
            )}
          </>
        ) : (
          <CodeStep email={email} onBack={() => (setStep("email"), setProblem(null))} onResend={() => send()} onDone={done} />
        )}
      </main>
      <Footer />
    </div>
  );
}

function CodeStep({ email, onBack, onResend, onDone }: { email: string; onBack: () => void; onResend: () => Promise<void>; onDone: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const verify = async (value: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const { isNew } = await post<{ isNew: boolean }>("/auth/email/verify", { email, code: value });
      if (isNew) setNaming(true);
      else await onDone();
    } catch (err) {
      setProblem((err as Error).message);
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  if (naming)
    return (
      <>
        <h1>What should people call you?</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            api("/me", "PATCH", { name })
              .then(onDone, (err: Error) => setProblem(err.message))
              .finally(() => setBusy(false));
          }}
        >
          <Field key="name" label="Name" name="name" autoComplete="nickname" autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} error={problem} hint="Your artist name is fine. It shows next to your pointer and on your saves." />
          <Button look="primary" type="submit" busy={busy}>Continue</Button>
        </form>
      </>
    );
  return (
    <>
      <h1>Check your email</h1>
      <p>We sent a 6-digit code to <strong>{email}</strong>.</p>
      <form onSubmit={(e) => (e.preventDefault(), void verify(code))}>
        <Field
          label="Code"
          name="code"
          className="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
          required
          value={code}
          error={problem}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, "").slice(0, 6);
            setCode(v);
            if (v.length === 6 && !busy) void verify(v);
          }}
        />
        <Button look="primary" type="submit" busy={busy} disabled={code.length !== 6}>Sign in</Button>
      </form>
      <div className="gate-links">
        <button type="button" className="link" disabled={sent} onClick={() => void onResend().then(() => setSent(true))}>{sent ? "New code sent" : "Send a new code"}</button>
        <button type="button" className="link" onClick={onBack}>Use a different email</button>
      </div>
    </>
  );
}

/** Opened by the desktop app in the browser. The person approves, and the app is signed in. */
export function DesktopLogin() {
  useTitle("Sign in to the app");
  const [params] = useSearchParams();
  const me = useMe().data;
  const [link, setLink] = useState<string | null>(null);
  const [run, busy] = useAction();
  const challenge = params.get("challenge") ?? "";
  const state = params.get("state") ?? "";
  if (!/^[\w-]{43}$/.test(challenge) || !/^[\w-]{10,64}$/.test(state)) return <Navigate to="/" replace />;
  const approve = () =>
    run(async () => {
      const { code } = await post<{ code: string }>("/auth/desktop/authorize", { challenge });
      const url = `syncdaw://auth?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
      setLink(url);
      location.href = url;
    });
  return (
    <div className="gate">
      <Logo />
      <main id="main" className="gate-card">
        {link ? (
          <>
            <h1>You can go back to the app</h1>
            <p>SyncDAW should have opened. If it didn't, <a href={link}>open it here</a>.</p>
          </>
        ) : (
          <>
            <h1>Sign in to the desktop app?</h1>
            <p>It will use your account, <strong>{me?.email}</strong>. Only continue if you just clicked “Sign in with your browser” in SyncDAW.</p>
            <div className="row">
              <Button look="primary" busy={busy} onClick={() => void approve()}>Sign in to the app</Button>
              <Link to="/" className="btn">Cancel</Link>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

export function Join() {
  useTitle("Join a session");
  const { token = "" } = useParams();
  const go = useNavigate();
  const me = useMe();
  const invite = useQuery({ queryKey: ["invite", token], queryFn: () => api<{ sessionId: string; name: string; dawId: string; role: "editor" | "viewer"; from: string }>(`/invites/${encodeURIComponent(token)}`), retry: false });
  const [run, busy] = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [invite.data]);
  const accept = () =>
    run(async () => {
      const { sessionId } = await post<{ sessionId: string }>(`/invites/${encodeURIComponent(token)}/accept`);
      void go(`/s/${sessionId}`, { replace: true, viewTransition: true });
    });
  return (
    <div className="gate">
      <Logo />
      <main id="main" className="gate-card">
        {invite.isPending || me.isPending ? (
          <Loading />
        ) : invite.error ? (
          <>
            <h1>This invite doesn't work</h1>
            <p>{(invite.error as ApiFailure).message}</p>
            <Link to="/" className="btn">Go to your sessions</Link>
          </>
        ) : (
          <>
            <h1 ref={heading} tabIndex={-1}>{invite.data.from} invited you to {invite.data.name}</h1>
            <p>
              It's a {dawById(invite.data.dawId)?.name} session. {invite.data.role === "editor" ? "You'll be able to play, edit and save." : "You'll be able to watch, listen and talk."} You don't need to install anything.
            </p>
            {me.data ? (
              <Button look="primary" busy={busy} onClick={() => void accept()}>Join session</Button>
            ) : (
              <Link className="btn primary" to={`/signin?next=${encodeURIComponent(`/join/${token}`)}`}>Sign in to join</Link>
            )}
          </>
        )}
      </main>
    </div>
  );
}
