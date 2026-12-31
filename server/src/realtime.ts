import type { Server as HttpServer } from "node:http";
import { type JoinResult, type Participant, ROLE_RANK, type Role, TRACK_COLORS } from "@syncdaw/shared";
import { createAdapter } from "@socket.io/postgres-adapter";
import { type Socket, Server } from "socket.io";
import { z } from "zod";
import { access } from "./access";
import { type Principal, authenticate } from "./auth";
import type { Ctx } from "./context";
import { turnCredentials } from "./crypto";
import { ApiError } from "./errors";
import { isUuid } from "./http";
import { finishStop, studioAlive, studioReady, touchStudio } from "./studios";

export type ChangeTopic = "session" | "files" | "studio";

/** What the rest of the server can ask the live layer to do. All of it works across replicas. */
export interface Realtime {
  toSession(sessionId: string, event: string, data: unknown): void;
  changed(sessionId: string, topic: ChangeTopic): void;
  setRole(sessionId: string, userId: string, role: Role): Promise<void>;
  kick(sessionId: string, userId: string): void;
  closeSession(sessionId: string): void;
  disconnectUser(userId: string): void;
  disconnectLogin(loginId: string): void;
  toStudio(studioId: string, event: string, data: unknown): void;
}

interface Data {
  principal: Principal;
  sessionId?: string;
  self?: Participant;
  seen?: number;
}
type S = Socket<any, any, any, Data>;

const room = (id: string) => `session:${id}`;
const seat = (sessionId: string, socketId: string) => `seat:${sessionId}:${socketId}`;
const Signal = z.object({ to: z.string().max(40), data: z.unknown() });

export function createRealtime(getCtx: () => Ctx, http: HttpServer): { io: Server; realtime: Realtime } {
  const io = new Server<any, any, any, Data>(http, {
    // WebSocket only: long polling would need sticky routing between replicas.
    transports: ["websocket"],
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 10_000,
    pingTimeout: 10_000,
    allowRequest: (req, cb) => {
      // Browsers always send Origin on WebSockets; this stops other sites from opening one with our cookie.
      const { PUBLIC_URL, STUDIO_DOCKER_SERVER_URL } = getCtx().config;
      const origin = req.headers.origin;
      cb(null, !origin || origin === PUBLIC_URL || origin === STUDIO_DOCKER_SERVER_URL);
    },
  });

  io.use(async (socket: S, next) => {
    const token = socket.handshake.auth?.studioToken;
    const who = await authenticate(getCtx(), {
      cookie: typeof token === "string" ? undefined : socket.handshake.headers.cookie,
      authorization: typeof token === "string" ? `Bearer ${token}` : undefined,
    }).catch(() => null);
    if (!who) return next(new Error("signed_out"));
    socket.data.principal = who;
    next();
  });

  const everyone = async (sessionId: string): Promise<Participant[]> => (await io.in(room(sessionId)).fetchSockets()).map((s) => (s.data as Data).self).filter((p): p is Participant => !!p);

  const update = (socket: S, change: Partial<Participant>) => {
    if (!socket.data.self || !socket.data.sessionId) return;
    socket.data.self = { ...socket.data.self, ...change };
    io.to(room(socket.data.sessionId)).emit("participant", socket.data.self);
  };

  const leave = (socket: S) => {
    const { sessionId } = socket.data;
    if (!sessionId) return;
    void socket.leave(room(sessionId));
    void socket.leave(seat(sessionId, socket.id));
    socket.data.sessionId = undefined;
    socket.data.self = undefined;
    socket.to(room(sessionId)).emit("left", { id: socket.id });
  };

  async function join(socket: S, sessionId: unknown): Promise<JoinResult> {
    const ctx = getCtx();
    if (!isUuid(sessionId)) throw new ApiError(404, "not_found", "We couldn't find that session.");
    // Re-read the login: it may have been revoked, or the studio moved, since the socket opened.
    let who = socket.data.principal;
    if (who.kind === "studio") who = (await authenticate(ctx, { authorization: `Bearer ${socket.handshake.auth.studioToken}` })) ?? who;
    const { role, session } = await access(ctx.db, sessionId, who, "viewer");
    leave(socket);
    if ((await everyone(sessionId)).length >= 40) throw new ApiError(409, "session_full", "This session has too many open windows. Close one and try again.");
    const self: Participant =
      who.kind === "studio"
        ? { id: socket.id, userId: null, name: "Studio", color: TRACK_COLORS[6], role: "editor", kind: "studio", mic: false, hosting: false }
        : { id: socket.id, userId: who.user.id, name: who.user.name, color: session.color, role, kind: "person", mic: false, hosting: false };
    socket.data.sessionId = sessionId;
    socket.data.self = self;
    await socket.join([room(sessionId), seat(sessionId, socket.id)]);
    socket.to(room(sessionId)).emit("joined", self);
    // Read the room after entering it, so two people arriving together always see each other.
    const people = (await everyone(sessionId)).filter((p) => p.id !== socket.id);
    if (who.kind === "user" && session.host === "cloud") await touchStudio(ctx, sessionId);
    const { TURN_SECRET, TURN_URLS } = ctx.config;
    const iceServers = TURN_SECRET && TURN_URLS.length ? [{ urls: TURN_URLS.map((u) => u.replace(/^turns?:/, "stun:").replace(/\?.*$/, "")).slice(0, 1) }, { urls: TURN_URLS, ...turnCredentials(TURN_SECRET, socket.id) }] : [{ urls: "stun:stun.l.google.com:19302" }];
    return { self, participants: people, iceServers };
  }

  io.on("connection", (socket: S) => {
    const who = socket.data.principal;
    if (who.kind === "user") void socket.join([`user:${who.user.id}`, `login:${who.loginId}`]);
    else void socket.join(`studio:${who.studioId}`);

    const on = (event: string, fn: (arg: any) => Promise<unknown> | unknown) =>
      socket.on(event, async (arg: unknown, ack?: unknown) => {
        const reply = typeof ack === "function" ? (ack as (v: unknown) => void) : () => {};
        try {
          reply({ ok: true, data: await fn(arg) });
        } catch (err) {
          if (!(err instanceof ApiError)) getCtx().log.error({ err, event }, "socket event failed");
          reply({ ok: false, error: err instanceof ApiError ? err.message : "Something went wrong. Try again.", code: err instanceof ApiError ? err.code : "error" });
        }
      });

    on("join", (a) => join(socket, a?.sessionId));
    on("leave", () => leave(socket));
    on("signal", (a) => {
      const m = Signal.parse(a);
      const { sessionId, self } = socket.data;
      // The address includes our own session, so a signal can't reach anyone outside it.
      if (sessionId && self) io.to(seat(sessionId, m.to)).emit("signal", { from: self, data: m.data });
    });
    /** "I'm still here", in answer to the idle warning. */
    on("here", () => (socket.data.self?.kind === "person" && socket.data.sessionId ? touchStudio(getCtx(), socket.data.sessionId) : undefined));
    on("mic", (a) => update(socket, { mic: !!a?.on }));
    on("hosting", async (a) => {
      const { self, sessionId } = socket.data;
      if (!self || !sessionId) return;
      if (a?.on) {
        if (ROLE_RANK[self.role] < ROLE_RANK.editor) throw new ApiError(403, "forbidden", "Listeners can't host. Ask the owner to make you an editor.");
        if ((await everyone(sessionId)).some((p) => p.hosting && p.id !== socket.id)) throw new ApiError(409, "already_hosting", "Someone is already hosting this session.");
      }
      update(socket, { hosting: !!a?.on, os: a?.on && ["mac", "windows", "linux"].includes(a.os) ? a.os : undefined });
      if (who.kind === "studio" && a?.on) await studioReady(getCtx(), who.studioId);
    });
    on("cursor", (a) => {
      const { sessionId, self } = socket.data;
      if (sessionId && self && Number.isFinite(a?.x) && Number.isFinite(a?.y)) socket.to(room(sessionId)).volatile.emit("cursor", { id: socket.id, x: a.x, y: a.y });
    });
    on("reaction", (a) => {
      const { sessionId, self } = socket.data;
      if (sessionId && self && typeof a?.kind === "string" && a.kind.length <= 12) io.to(room(sessionId)).emit("reaction", { id: socket.id, kind: a.kind });
    });
    on("controller", (a) => {
      const { sessionId, self } = socket.data;
      if (sessionId && self?.hosting) socket.to(room(sessionId)).emit("controller", { id: typeof a?.id === "string" ? a.id : null });
    });
    on("studio:alive", async (a) => {
      if (who.kind === "studio") await studioAlive(getCtx(), who.studioId, !!a?.active);
    });
    on("studio:saved", () => (who.kind === "studio" ? finishStop(getCtx(), who.studioId) : undefined));
    on("studio:info", async () => {
      if (who.kind !== "studio") throw new ApiError(403, "forbidden", "Studios only.");
      const s = await getCtx().db.one("SELECT session_id, daw_id FROM studios WHERE id = $1", [who.studioId]);
      return { sessionId: s?.session_id ?? null, dawId: s?.daw_id };
    });

    socket.on("disconnecting", () => leave(socket));
  });

  const realtime: Realtime = {
    toSession: (id, event, data) => void io.to(room(id)).emit(event, data),
    changed: (id, topic) => void io.to(room(id)).emit("changed", { topic }),
    async setRole(id, userId, role) {
      for (const s of await io.in(room(id)).fetchSockets()) {
        const self = (s.data as Data).self;
        if (self?.userId === userId) io.serverSideEmit("syncdaw:role", s.id, role), applyRole(s.id, role);
      }
    },
    kick(id, userId) {
      void io
        .in(room(id))
        .fetchSockets()
        .then((all) => {
          for (const s of all)
            if ((s.data as Data).self?.userId === userId) {
              s.emit("removed");
              s.disconnect(true);
            }
        });
    },
    closeSession(id) {
      io.to(room(id)).emit("removed");
      io.in(room(id)).disconnectSockets(true);
    },
    disconnectUser: (id) => io.in(`user:${id}`).disconnectSockets(true),
    disconnectLogin: (id) => io.in(`login:${id}`).disconnectSockets(true),
    toStudio: (id, event, data) => void io.to(`studio:${id}`).emit(event, data),
  };

  function applyRole(socketId: string, role: Role) {
    const s = io.sockets.sockets.get(socketId) as S | undefined;
    if (s) update(s, { role, ...(role === "viewer" ? { hosting: false } : {}) });
  }
  io.on("syncdaw:role", applyRole);

  return { io, realtime };
}

export function useSharedAdapter(io: Server, ctx: Ctx) {
  io.adapter(createAdapter(ctx.db.pool as never, { errorHandler: (err: unknown) => ctx.log.warn({ err }, "socket adapter") } as never));
}
