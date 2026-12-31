# Development

```bash
npm install && cp .env.example .env
docker compose up -d
npm run dev          # http://localhost:5173, codes are printed in the terminal
```

| Command | What it does |
|---|---|
| `npm test` | Tests for every part. The server's use a real Postgres and a real storage emulator |
| `npm run build -w web && npm run e2e` | Two real browsers using the product together |
| `npm run typecheck`, `npm run lint` | Checks |
| `npm run start -w desktop` | The desktop app |

Tests expect Postgres at `postgres://postgres:postgres@127.0.0.1:5432/postgres`. Set `TEST_DATABASE_URL` to use another; it must be allowed to create databases.

## Cloud studios on your computer

Linux studios run in Docker, with the same setup as in Azure:

```bash
npm run pack:agent -w desktop
docker build -f studio/linux/Dockerfile --build-arg DAW=lmms -t syncdaw-studio-lmms .
```

In `.env`, set `STUDIO_PROVIDER=docker`. Containers can't reach `127.0.0.1` on your computer, so also change the `BlobEndpoint` address in `STORAGE_CONNECTION_STRING` to one that both can reach, such as your computer's address on the network. Then run the built version, which containers can open:

```bash
npm run build
PUBLIC_URL=http://localhost:3001 STUDIO_DOCKER_SERVER_URL=http://host.docker.internal:3001 WEB_DIR=$PWD/web/dist npm run dev -w server
```

## Where to look

- `server/src/access.ts` decides who can touch a session. Every route goes through it.
- `server/src/studios.ts` is a studio's whole life: start, meter, idle, stop, sweep.
- `web/src/live/` is the live room. `peer.ts` is one connection, `room.ts` is the session, `arbiter.ts` decides whose hands are on the controls.
- `desktop/src/sync.ts` keeps a folder and a session matched. `plan()` holds the rules.

To change the database, add a new numbered file in `server/migrations/`. Never edit one that has been released. The server applies new ones when it starts.
