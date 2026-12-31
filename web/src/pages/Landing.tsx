import { DAWS, PLANS } from "@syncdaw/shared";
import { Link } from "react-router-dom";
import { Jam } from "../ui/Jam";
import { Footer, ThemeButton } from "../ui/Shell";
import { useTitle } from "../ui/hooks";
import { Logo } from "../ui/kit";

export function Landing() {
  useTitle("SyncDAW");
  return (
    <div className="landing">
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <Logo />
        <div className="top-end">
          <ThemeButton />
          <Link to="/signin" className="btn" viewTransition>Sign in</Link>
        </div>
      </header>
      <main id="main">
        <div className="hero">
          <div className="hero-copy">
            <h1>Make the track together, in the same DAW</h1>
            <p>Open FL Studio, Ableton, Logic or Ardour in a session and send a link. Everyone hears it live, everyone can reach for the knobs, and every version is kept.</p>
            <div className="hero-act">
              <Link to="/signin?next=/new" className="btn primary big" viewTransition>Start a session</Link>
              <span>Free, no card needed</span>
            </div>
          </div>
          <Jam />
        </div>

        <section className="how">
          <h2>How a session goes</h2>
          <ol>
            <li>
              <h3>Pick a DAW</h3>
              <p>We start a studio in the cloud with it already installed. Bring your own license and it stays activated for next time. On a Mac with Logic? Host from there instead.</p>
            </li>
            <li>
              <h3>Send the link</h3>
              <p>People join from a browser. Editors can play and mix, listeners can watch and talk. Nobody needs the DAW, the plugins or a fast computer.</p>
            </li>
            <li>
              <h3>Go back whenever</h3>
              <p>Every save becomes a version with a name on it. Snapshot the mix you loved, try something reckless, and bring the old one back if it didn't work.</p>
            </li>
          </ol>
        </section>

        <section className="daws-strip">
          <h2>Works with the DAW you know</h2>
          <ul>
            {DAWS.map((d) => (
              <li key={d.id}>
                <strong>{d.name}</strong>
                <span>{d.cloudOs ? "Cloud or your computer" : "Your Mac"}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="plans-teaser">
          <h2>Free to start</h2>
          <p>
            The free plan has {PLANS.free.limits.sessions} sessions, {PLANS.free.limits.people} people in each, and {PLANS.free.limits.studioSeconds / 3600} hours of cloud studio a month. Joining someone else's session never costs anything.
          </p>
          <Link to="/signin?next=/new" className="btn primary big" viewTransition>Start a session</Link>
        </section>
      </main>
      <Footer />
    </div>
  );
}
