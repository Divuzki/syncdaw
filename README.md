# SyncDAW

Make music together, live, in the same DAW. Pick a DAW, send a link, and everyone in the session sees it, hears it and can play it. Every save is kept as a version.

It's a complete product: website, server, cloud studios, desktop app for Mac, Windows and Linux, subscriptions, and everything needed to run it on Azure.

## Put it online

You need an Azure account. From [Azure Cloud Shell](https://shell.azure.com), with nothing to install:

```bash
git clone https://github.com/divuzki/syncdaw && cd syncdaw
cp infra/settings.example.env infra/settings.env   # set LOCATION and ADMIN_EMAILS
./scripts/deploy.sh                                # about 25 minutes the first time
./scripts/build-studio.sh lmms                     # your first cloud DAW, about 25 minutes
```

The full guide, with what it costs and when to make each account, is in **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## Run it on your computer

You need Node 22 and Docker.

```bash
npm install
cp .env.example .env
docker compose up -d     # database and file storage
npm run dev              # http://localhost:5173
```

Sign-in codes are printed in the terminal. To run real cloud studios on your own machine too, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## What's where

| Folder | What it is |
|---|---|
| `web/` | The website and the live session room (React) |
| `server/` | Accounts, sessions, files, billing, studios and live connections (Node, Postgres) |
| `desktop/` | The Mac, Windows and Linux app, and the app that runs inside cloud studios (Electron) |
| `studio/` | Turns a clean machine into a studio, for Linux and Windows |
| `shared/` | DAW list, plans and types used by all of the above |
| `infra/` | Everything in Azure, described in Bicep |
| `scripts/` | Deploy, and build a studio image |
| `docs/` | Guides |

## How a session works

```
 Artist's browser ──── picture, sound, mouse, keys (WebRTC) ────┐
 Another artist   ──── straight to the studio, not through us ──┤
        │                                                       ▼
        │ accounts, chat, who's here               Studio: a cloud machine,
        ▼                                          or someone's own computer
  SyncDAW server ◄──── saves become versions ───────────────────┘
        │
  Postgres and Azure Blob Storage
```

- **Live:** the studio streams its screen and stereo sound directly to each person, up to 1080p at 60 frames a second and 510 kbps audio.
- **Sharing one mouse:** whoever is in the middle of something keeps control until they pause. Nobody can grab a fader out of your hand.
- **History:** the studio watches the project folder. When you save in the DAW, the new version appears in the session with your name on it.
- **One studio per DAW:** each artist has their own machine for each DAW, so a license is activated once. Only the open session's files are ever on it.

## Guides

- [Deploy to Azure](docs/DEPLOY.md)
- [Studios and DAW licenses](docs/STUDIOS.md)
- [Desktop app](docs/DESKTOP.md)
- [Running it day to day](docs/OPERATIONS.md)
- [Development](docs/DEVELOPMENT.md)
- [Security](docs/SECURITY.md)
