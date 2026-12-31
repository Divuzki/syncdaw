import { PLANS, PLAN_IDS, dawById } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { api, post } from "../api";
import { ago, bytes, duration } from "../format";
import { useAction, useTitle } from "../ui/hooks";
import { Button, Field, Loading, Problem } from "../ui/kit";

interface Overview {
  totals: { users: number; paying: number; new_users: number; sessions: number; storage_bytes: number; studio_seconds: number };
  maxRunning: number;
  studios: Array<{ id: string; daw_id: string; state: string; detail: string | null; started_at: string | null; state_at: string; email: string | null; session: string | null }>;
}
interface Row { id: string; email: string; name: string; plan: keyof typeof PLANS; suspended_at: string | null; created_at: string; paying: boolean }

export default function Admin() {
  useTitle("Admin");
  const [q, setQ] = useState("");
  const search = useDeferredValue(q);
  const [run] = useAction();
  const over = useQuery({ queryKey: ["admin"], queryFn: () => api<Overview>("/admin/overview"), refetchInterval: 15_000 });
  const users = useQuery({ queryKey: ["admin-users", search], queryFn: () => api<Row[]>(`/admin/users?q=${encodeURIComponent(search)}`) });
  if (over.isPending) return <Loading />;
  if (over.error) return <Problem error={over.error} />;
  const t = over.data.totals;
  return (
    <div className="page admin">
      <h1 className="page-title">Admin</h1>
      <dl className="facts">
        <div><dt>People</dt><dd>{t.users}</dd><dd>{t.new_users} this week</dd></div>
        <div><dt>Paying</dt><dd>{t.paying}</dd></div>
        <div><dt>Sessions</dt><dd>{t.sessions}</dd></div>
        <div><dt>Storage</dt><dd>{bytes(t.storage_bytes)}</dd></div>
        <div><dt>Studio time this month</dt><dd>{duration(t.studio_seconds)}</dd></div>
      </dl>
      <section>
        <h2>Studios running: {over.data.studios.filter((s) => s.state !== "failed").length} of {over.data.maxRunning}</h2>
        {over.data.studios.length ? (
          <div className="scroll"><table>
            <thead><tr><th>Owner</th><th>DAW</th><th>Session</th><th>State</th><th>Since</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>{over.data.studios.map((s) => (
              <tr key={s.id}><td>{s.email ?? "Deleted account"}</td><td>{dawById(s.daw_id)?.name}</td><td>{s.session}</td><td title={s.detail ?? undefined}>{s.state}</td><td>{ago(s.started_at ?? s.state_at)}</td>
                <td>{["starting", "ready"].includes(s.state) && <Button look="quiet" onClick={() => void run(() => post(`/admin/studios/${s.id}/stop`), "Stopping").then(() => over.refetch())}>Stop</Button>}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <p className="hint">Nothing is running.</p>}
      </section>
      <section>
        <h2>People</h2>
        <Field label="Find someone" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" />
        <div className="scroll"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Plan</th><th>Joined</th><th><span className="sr">Actions</span></th></tr></thead>
          <tbody>{users.data?.map((u) => (
            <tr key={u.id} className={u.suspended_at ? "off" : ""}><td>{u.name}</td><td>{u.email}</td>
              <td>{u.paying ? `${PLANS[u.plan].name}, paying` : <select aria-label={`Plan for ${u.name}`} value={u.plan} onChange={(e) => void run(() => api(`/admin/users/${u.id}`, "PATCH", { plan: e.target.value }), "Plan changed").then(() => users.refetch())}>{PLAN_IDS.map((p) => <option key={p} value={p}>{PLANS[p].name}</option>)}</select>}</td>
              <td>{ago(u.created_at)}</td>
              <td><Button look="quiet" onClick={() => void run(() => api(`/admin/users/${u.id}`, "PATCH", { suspended: !u.suspended_at })).then(() => users.refetch())}>{u.suspended_at ? "Let back in" : "Suspend"}</Button></td></tr>
          ))}</tbody>
        </table></div>
      </section>
    </div>
  );
}
