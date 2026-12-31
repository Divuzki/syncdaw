# Security

**Reporting a problem:** use **Security, Report a vulnerability** on this repository.

- **Sign-in:** email codes last 10 minutes, allow 5 guesses and work once. Passkeys and Google are optional. There are no passwords to leak. Login cookies can't be read by scripts, and only their hashes are stored.
- **Sessions:** one function checks every request. People outside a session get "not found", so ids reveal nothing.
- **Files:** go straight between people and private storage through signed links that expire. The storage account accepts no shared keys.
- **License keys:** encrypted with AES-256-GCM, tied to their owner and DAW, and shown only to that person.
- **Shared control:** only editors' input is used, and every event is checked before it reaches the machine. On someone's own computer, hosting starts only after a system dialog and can always be stopped with a badge or a shortcut outside the page.
- **Calls:** encrypted between the people in them. The relay passes on data it can't read, and refuses private addresses.
- **Secrets in Azure:** held as Container Apps secrets, never in the repository. Access to storage and studios uses a managed identity.

**Keep `APP_SECRET` safe.** Saved license keys can't be read without it. The deploy script never replaces it once the app is running.

## Known limits

- An editor in a cloud studio can do anything its owner could on that machine. Invite people you trust.
- Files aren't scanned for viruses.
- Request limits are counted by each copy of the server, so the real limit grows with the number of copies.
- No outside security review has been done. Get one before you hold a lot of customers' work.
