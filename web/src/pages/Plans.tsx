import { PLANS, PLAN_IDS, type PlanPrice } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, post, queries } from "../api";
import { bytes, duration, money } from "../format";
import { useAction, useInfo, useMe, useTitle } from "../ui/hooks";
import { Button, Meter } from "../ui/kit";

export default function Plans() {
  useTitle("Plans");
  const me = useMe().data!;
  const info = useInfo().data;
  const prices = useQuery({ queryKey: ["prices"], queryFn: () => api<PlanPrice[]>("/billing/prices"), staleTime: 600_000 });
  const [interval, setInterval_] = useState<"month" | "year">("month");
  const [params, setParams] = useSearchParams();
  const [run, busy] = useAction();
  const mine = PLANS[me.plan];

  // Stripe tells the server a moment after the person returns, so look again until it has.
  useEffect(() => {
    if (!params.has("done")) return;
    toast.success("Thanks! Your plan is being switched on.");
    setParams({}, { replace: true });
    let n = 0;
    const t = setInterval(() => {
      void queries.invalidateQueries({ queryKey: ["me"] });
      if (++n >= 8) clearInterval(t);
    }, 1500);
  }, [params, setParams]);

  const leave = (path: string, body?: unknown) => run(async () => void (location.href = (await post<{ url: string }>(path, body)).url));
  const price = (id: string) => prices.data?.find((p) => p.plan === id && p.interval === interval);

  return (
    <div className="page">
      <h1 className="page-title">Plans</h1>
      <section className="usage" aria-label="What you've used">
        <h2>You're on {mine.name}</h2>
        <Meter label="Cloud studio this month" used={me.usage.studioSeconds} max={mine.limits.studioSeconds} format={duration} />
        <Meter label="Storage" used={me.usage.storageBytes} max={mine.limits.storageBytes} format={bytes} />
        <Meter label="Sessions" used={me.usage.sessions} max={mine.limits.sessions} format={String} />
        {info?.billing && me.plan !== "free" && <Button busy={busy} onClick={() => void leave("/billing/portal")}>Manage billing</Button>}
      </section>
      {!!prices.data?.some((p) => p.interval === "year") && (
        <fieldset className="seg small">
          <legend className="sr">Pay</legend>
          {(["month", "year"] as const).map((i) => (
            <label key={i}><input type="radio" name="interval" checked={interval === i} onChange={() => setInterval_(i)} /><span>{i === "month" ? "Monthly" : "Yearly"}</span></label>
          ))}
        </fieldset>
      )}
      <div className="plans">
        {PLAN_IDS.map((id) => {
          const p = PLANS[id];
          const cost = price(id);
          const l = p.limits;
          return (
            <section key={id} className={`plan ${id} ${me.plan === id ? "mine" : ""}`}>
              <h2>{p.name}</h2>
              <p className="cost">{id === "free" ? "Free" : cost ? <>{money(cost.amount, cost.currency)} <span>a {cost.interval}</span></> : <span>Coming soon</span>}</p>
              <p>{p.pitch}</p>
              <ul>
                <li>{duration(l.studioSeconds)} of cloud studio a month</li>
                <li>{l.studioOs.includes("windows") ? "Every cloud DAW, including Windows ones" : "Ardour, LMMS and other Linux DAWs in the cloud"}</li>
                <li>Any DAW from your own computer</li>
                <li>{l.people} people in a session</li>
                <li>{l.sessions} sessions</li>
                <li>{bytes(l.storageBytes)} for projects and versions</li>
                {l.includedLicenses && <li>DAW licenses we offer are included</li>}
              </ul>
              {me.plan === id ? <p className="v-now">Your plan</p> : id !== "free" && cost && <Button look="primary" busy={busy} onClick={() => void leave(me.plan === "free" ? "/billing/checkout" : "/billing/portal", { plan: id, interval })}>{me.plan === "free" ? `Get ${p.name}` : `Switch to ${p.name}`}</Button>}
            </section>
          );
        })}
      </div>
      <p className="hint">Listening and joining other people's sessions is free on every plan. Studio hours reset on the 1st, and only the owner's hours are used.</p>
    </div>
  );
}
