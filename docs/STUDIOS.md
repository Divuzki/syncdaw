# Studios and DAW licenses

## Two ways to run a DAW

**In the cloud.** SyncDAW starts a machine with the DAW installed. Linux DAWs work on every plan; Windows DAWs need a paid plan because they cost about twice as much to run.

**On someone's own computer.** The desktop app shares the DAW they already have. This works with every DAW, costs you nothing to run, and is how Logic Pro and GarageBand sessions work.

## Licenses

**This part needs your attention before you offer a commercial DAW in the cloud.** It isn't legal advice; check with a lawyer and with each maker.

| DAW | What its license says (read December 2026) |
|---|---|
| LMMS, Ardour | Free software. You can offer them to anyone. |
| Ableton Live | "You may not rent, lease, or sublicense the Ableton Product on a temporary or permanent basis." |
| FL Studio | Licenses are "non-transferable, non-rentable", for "a single person who uses the Software personally". |
| REAPER | "You may not sell, rent, lease, sublicense, transfer, resell for profit or otherwise distribute the Software". |
| Logic Pro, GarageBand | Mac only. Apple's license ties macOS to Apple hardware, and Azure has none. |
| Bitwig, Studio One, Cubase, Pro Tools | Not checked. Read them before you offer them. |

So for commercial DAWs:

- **License included in your plan:** you need a written agreement with the maker first. When you have one, add the DAW to `INCLUDED_LICENSE_DAWS` and deploy. Until then SyncDAW treats it as bring-your-own.
- **Bring your own:** artists activate their own license in their own studio, once. This is better, but hosting the DAW for them, and letting guests use it, may still need the maker's permission. Ask.

`build-studio.sh` makes you confirm this for every commercial DAW.

**Windows itself** also needs checking. Offering Windows desktops to customers normally needs hosting rights from Microsoft beyond the price of the machine. Ask Microsoft or an Azure partner before opening Windows studios to the public.

## Build a Windows studio

You need a direct link to the DAW's installer, and a virtual sound driver, because cloud machines have no sound card. [VB-CABLE](https://vb-audio.com/Cable/) is a common choice; its maker asks for a license for commercial use.

```bash
INSTALLER_URL="https://…/flstudio_installer.exe" \
AUDIO_DRIVER_URL="https://…/VBCABLE_Driver_Pack.zip" \
./scripts/build-studio.sh fl-studio
```

> **Try this before you promise it.** The Linux studios were tested end to end while SyncDAW was built. The Windows setup was only checked for mistakes, because it needs a real Azure Windows machine. Expect to adjust `studio/windows/setup.ps1` for each DAW's installer. DAW makers also don't officially support Windows Server.

## Add a DAW

1. Add it to `shared/src/daws.ts`.
2. Add how to install it to `studio/linux/setup.sh` or `studio/windows/setup.ps1`.
3. Add its name to the list in `scripts/build-studio.sh`.
4. Deploy, then build its image.

## How a studio stays safe

- Nothing can connect to it. It calls out, and the network refuses everything coming in.
- It can't reach other studios or the database.
- Its key works for one start, only for the session it's open in, and only as an editor.
- When it moves to another session, the first session's files are saved and removed before the new people see it.
- It stops when quiet, out of hours, or out of contact. A sweep every 10 minutes stops any machine that shouldn't be running.

**What guests can do:** an editor uses the owner's studio as the owner would, including the activated DAW. The invite window says so.
