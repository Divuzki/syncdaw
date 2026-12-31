import type { Member, Participant } from "@syncdaw/shared";
import { Check, Copy, X } from "lucide-react";
import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

type Look = "primary" | "plain" | "quiet" | "danger";
export function Button({ look = "plain", busy, icon, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: Look; busy?: boolean; icon?: ReactNode }) {
  return (
    <button type="button" {...rest} className={`btn ${look} ${children ? "" : "square"} ${className}`} disabled={rest.disabled || busy} aria-busy={busy || undefined}>
      {busy ? <span className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | null }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...rest} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${id}-d` : undefined} />
      {(error || hint) && (
        <p id={`${id}-d`} className={error ? "problem" : "hint"} role={error ? "alert" : undefined}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

/** Built on <dialog>, so focus is trapped, Escape closes it, and it goes back where it was. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current!;
    if (!el.open) el.showModal();
  }, []);
  return (
    <dialog ref={ref} className={wide ? "wide" : ""} aria-labelledby={id} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="dialog-body">
        <header>
          <h2 id={id}>{title}</h2>
          <Button look="quiet" icon={<X size={18} />} aria-label="Close" onClick={() => ref.current?.close()} />
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function CopyBox({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copybox">
      <input readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
      <Button
        look="primary"
        icon={done ? <Check size={16} /> : <Copy size={16} />}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => setDone(true));
          setTimeout(() => setDone(false), 2000);
        }}
      >
        {done ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => [...w][0] ?? "")
    .join("")
    .toUpperCase();

export function Chip({ who, live, size }: { who: Pick<Member | Participant, "name" | "color">; live?: boolean; size?: "small" }) {
  return (
    <span className={`chip ${live ? "live" : ""} ${size ?? ""}`} style={{ "--track": who.color } as React.CSSProperties} title={who.name}>
      {initials(who.name)}
    </span>
  );
}

export function Meter({ label, used, max, format }: { label: string; used: number; max: number; format: (n: number) => string }) {
  const part = Math.min(1, used / max);
  return (
    <div className="meter">
      <div className="meter-text">
        <span>{label}</span>
        <span>
          {format(used)} of {format(max)}
        </span>
      </div>
      <div className="meter-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={used} aria-valuetext={`${format(used)} of ${format(max)}`}>
        <span style={{ transform: `scaleX(${part})` }} className={part > 0.9 ? "full" : ""} />
      </div>
    </div>
  );
}

export function Loading({ what = "Loading" }: { what?: string }) {
  return (
    <div className="loading" role="status">
      <span className="bars" aria-hidden>
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className="sr">{what}</span>
    </div>
  );
}

export function Problem({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div className="empty" role="alert">
      <h2>That didn't load</h2>
      <p>{error.message}</p>
      {retry && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

export function Logo() {
  return (
    <Link to="/" className="logo" viewTransition>
      <svg viewBox="0 0 34 26" aria-hidden width="34" height="26">
        <rect x="0" y="1" width="17" height="6" rx="1.5" fill="#D9552B" />
        <rect x="8" y="10" width="22" height="6" rx="1.5" fill="var(--accent)" />
        <rect x="0" y="19" width="13" height="6" rx="1.5" fill="#0E8F8A" />
        <path className="logo-head" d="M19 0v26" stroke="currentColor" strokeWidth="2" />
      </svg>
      SyncDAW
    </Link>
  );
}
