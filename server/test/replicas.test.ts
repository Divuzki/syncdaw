import pino from "pino";
import { io } from "socket.io-client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createServerFrom } from "../src/server";
import { type App, type Person, URL_, ask, join, next, start } from "./harness";

// Two copies of the server behind one address, the way Azure runs them.
let one: App;
let two: Awaited<ReturnType<typeof createServerFrom>>;
let base: string;
let ada: Person, bo: Person;
let id: string;
beforeAll(async () => {
  one = await start();
  two = await createServerFrom(one.ctx.config, { log: pino({ level: "silent" }), mail: one.ctx.mail, studios: one.fake });
  base = `http://127.0.0.1:${await two.listen(0)}`;
  ada = await one.signUp("ada@example.com");
  bo = await one.signUp("bo@example.com");
  id = (await ada.call("POST", "/sessions", { name: "Split", dawId: "lmms", host: "cloud" })).body.id;
  await one.invite(ada, id, bo, "editor");
});
afterAll(async () => {
  await two.close();
  await one.stop();
});

it("people on different copies see, hear and reach each other", async () => {
  const a = one.connect({ cookie: ada.cookie });
  const b = io(base, { transports: ["websocket"], extraHeaders: { cookie: bo.cookie, origin: URL_ } });
  const meA = await join(a, id);
  const arrived = next(a, "joined");
  const meB = await join(b, id);
  expect((await arrived).userId).toBe(bo.id);
  expect(meB.participants.map((p) => p.userId)).toEqual([ada.id]);

  const signal = next(a, "signal");
  b.emit("signal", { to: meA.self.id, data: { hi: 1 } });
  expect((await signal).from.id).toBe(meB.self.id);

  const chat = next(b, "chat");
  await ada.call("POST", `/sessions/${id}/messages`, { body: "across" });
  expect((await chat).body).toBe("across");

  // Only one host at a time, even when the two are on different copies.
  expect((await ask(a, "hosting", { on: true })).ok).toBe(true);
  expect(await ask(b, "hosting", { on: true })).toMatchObject({ ok: false, code: "already_hosting" });

  const demoted = next(b, "participant", (p: any) => p.userId === bo.id && p.role === "viewer");
  await ada.call("PATCH", `/sessions/${id}/members/${bo.id}`, { role: "viewer" });
  await demoted;
  const removed = next(b, "removed");
  await ada.call("DELETE", `/sessions/${id}/members/${bo.id}`);
  await removed;
  b.disconnect();
});

it("only one copy does the housekeeping at a time", async () => {
  let running = 0;
  let most = 0;
  const work = async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 150));
    running--;
  };
  const ran = await Promise.all([one.ctx.db.exclusive("job:x", work), two.ctx.db.exclusive("job:x", work)]);
  expect(ran.filter(Boolean)).toHaveLength(1);
  expect(most).toBe(1);
});
