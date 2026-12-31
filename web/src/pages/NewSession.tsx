import { type DawOption, PLANS, planForDaw } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { Cloud, Laptop } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, post, queries } from "../api";
import { useAction, useMe, useTitle } from "../ui/hooks";
import { Button, Field, Loading, Problem } from "../ui/kit";

const HUES = ["#D9552B", "#0E8F8A", "#7A5AE0", "#B07A00", "#CF3F78", "#3E8E41", "#2C7BD1", "#9A5B34"];

export default function NewSession() {
  useTitle("New session");
  const q = useQuery({ queryKey: ["daws"], queryFn: () => api<DawOption[]>("/daws") });
  const me = useMe().data!;
  const [dawId, setDaw] = useState<string | null>(null);
  const [host, setHost] = useState<"cloud" | "own" | null>(null);
  const [name, setName] = useState("");
  const [run, busy] = useAction();
  const go = useNavigate();
  if (q.isPending) return <Loading what="Loading DAWs" />;
  if (q.error) return <Problem error={q.error} retry={() => void q.refetch()} />;

  const daw = q.data.find((d) => d.id === dawId);
  const place = host ?? (daw ? (daw.cloud.available ? "cloud" : "own") : null);
  const pick = (d: DawOption) => {
    setDaw(d.id);
    setHost(null);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!daw || !place) return;
    void run(async () => {
      const { id } = await post<{ id: string }>("/sessions", { name, dawId: daw.id, host: place });
      void queries.invalidateQueries({ queryKey: ["sessions"] });
      void go(`/s/${id}?new=1`, { viewTransition: true });
    });
  };
  const upgrade = daw?.cloud.reason === "plan" ? PLANS[planForDaw(daw)!] : null;

  return (
    <form className="page new" onSubmit={submit}>
      <h1 className="page-title">New session</h1>
      <fieldset className="daw-grid">
        <legend>Which DAW?</legend>
        {q.data.map((d, i) => (
          <label key={d.id} className={`daw ${d.id === dawId ? "picked" : ""}`} style={{ "--track": HUES[i % HUES.length] } as React.CSSProperties}>
            <input type="radio" name="daw" value={d.id} checked={d.id === dawId} onChange={() => pick(d)} />
            <strong>{d.name}</strong>
            <span>{d.cloud.available ? (d.cloud.license === "included" ? "Ready in the cloud" : "Cloud, with your license") : d.cloud.reason === "plan" ? `Cloud on ${PLANS[planForDaw(d)!].name}` : "From your computer"}</span>
          </label>
        ))}
      </fieldset>

      {daw && (
        <div className="new-rest">
          <fieldset className="places">
            <legend>Where should {daw.name} run?</legend>
            <label className={`place ${place === "cloud" ? "picked" : ""} ${daw.cloud.available ? "" : "off"}`}>
              <input type="radio" name="host" checked={place === "cloud"} disabled={!daw.cloud.available} onChange={() => setHost("cloud")} />
              <Cloud size={22} aria-hidden />
              <span>
                <strong>In the cloud</strong>
                {daw.cloud.available
                  ? daw.cloud.license === "included"
                    ? "Nothing to install and no license to buy. Uses your monthly studio hours."
                    : `Already installed. You activate your own ${daw.name} license once, and it stays activated. Uses your monthly studio hours.`
                  : upgrade
                    ? <>Needs the {upgrade.name} plan. <Link to="/plans">See plans</Link></>
                    : (daw.cloudNote ?? "Not available yet. You can host from your own computer.")}
              </span>
            </label>
            <label className={`place ${place === "own" ? "picked" : ""}`}>
              <input type="radio" name="host" checked={place === "own"} onChange={() => setHost("own")} />
              <Laptop size={22} aria-hidden />
              <span>
                <strong>On your {daw.hostOn.length === 1 && daw.hostOn[0] === "mac" ? "Mac" : "computer"}</strong>
                Your own {daw.name}, plugins and sounds, shared live through the SyncDAW desktop app. No studio hours used.
              </span>
            </label>
          </fieldset>
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Night drive" maxLength={80} required autoComplete="off" />
          <div className="row">
            <Button look="primary" type="submit" className="big" busy={busy} disabled={!name.trim()}>Create session</Button>
            <span className="hint">
              {me.usage.sessions} of {PLANS[me.plan].limits.sessions} sessions used
            </span>
          </div>
        </div>
      )}
    </form>
  );
}
