# Desktop app

The app adds three things to the website: hosting a session from your own computer with sound and shared control, keeping a project folder in sync, and opening invite links directly.

## Build and publish it

1. In GitHub, open **Settings, Secrets and variables, Actions, Variables** and add `SYNCDAW_URL` with your site's address. It's built into the app, so artists never type it.
2. Push a tag:
   ```bash
   git tag v1.0.0 && git push origin v1.0.0
   ```
3. When the **Release desktop app** workflow finishes, check the draft release on GitHub and publish it. People who have the app already are updated automatically.

## Signing

Unsigned apps work, but macOS and Windows warn people about them, and automatic updates on macOS don't work. Add these as Actions **secrets**:

| Secret | From |
|---|---|
| `MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD` | A "Developer ID Application" certificate exported as .p12, then `base64 -i cert.p12` |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Your Apple account, for notarising |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` | A code-signing certificate as .pfx, in base64 |

## Permissions on a Mac

The first time someone hosts, macOS asks for **Screen Recording** and **Accessibility**. The app opens the right page of System Settings for each.

## What's been tested

The Linux app was tested end to end: first run, sign-in, folder sync, hosting and stopping. Mac and Windows use the same code but weren't run while SyncDAW was built. Before you publish, try hosting on each and check that sound comes through and that a guest can click and type.
