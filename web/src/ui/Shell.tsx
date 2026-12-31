import { Monitor, Moon, Plus, Sun } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { bridge } from "../live/bridge";
import { useInfo, useMe } from "./hooks";
import { Button, Chip, Logo } from "./kit";

export function Shell({ children }: { children: ReactNode }) {
  const me = useMe().data;
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className={`top ${bridge?.platform === "mac" ? "mac" : ""}`}>
        <Logo />
        <nav aria-label="Main">
          <NavLink to="/" end viewTransition>Sessions</NavLink>
          <NavLink to="/plans" viewTransition>Plans</NavLink>
          {me?.isAdmin && <NavLink to="/admin" viewTransition>Admin</NavLink>}
        </nav>
        <div className="top-end">
          <ThemeButton />
          <Link to="/new" className="btn primary" viewTransition>
            <Plus size={17} aria-hidden /> <span className="wide-only">New session</span>
          </Link>
          {me && (
            <Link to="/settings" aria-label="Settings" className="me" viewTransition>
              <Chip who={me} />
            </Link>
          )}
        </div>
      </header>
      <UpdateBar />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

const THEMES = ["system", "light", "dark"] as const;
export function ThemeButton() {
  const [theme, setTheme] = useState<(typeof THEMES)[number]>(() => (localStorage.getItem("theme") as "light" | null) ?? "system");
  const Icon = { system: Monitor, light: Sun, dark: Moon }[theme];
  return (
    <Button
      look="quiet"
      icon={<Icon size={18} />}
      aria-label={`Theme: ${theme}. Change theme`}
      onClick={() => {
        const next = THEMES[(THEMES.indexOf(theme) + 1) % 3]!;
        const apply = () => {
          if (next === "system") {
            localStorage.removeItem("theme");
            delete document.documentElement.dataset.theme;
          } else {
            localStorage.setItem("theme", next);
            document.documentElement.dataset.theme = next;
          }
          setTheme(next);
        };
        if (document.startViewTransition) document.startViewTransition(apply);
        else apply();
      }}
    />
  );
}

function UpdateBar() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => bridge?.updates.onReady(setVersion), []);
  if (!version) return null;
  return (
    <div className="notice" role="status">
      SyncDAW {version} is ready. <Button onClick={() => bridge!.updates.install()}>Restart and update</Button>
    </div>
  );
}

export function Footer() {
  const info = useInfo().data;
  return (
    <footer className="foot">
      {info?.termsUrl && <a href={info.termsUrl}>Terms</a>}
      {info?.privacyUrl && <a href={info.privacyUrl}>Privacy</a>}
      {info?.supportEmail && <a href={`mailto:${info.supportEmail}`}>Get help</a>}
    </footer>
  );
}
