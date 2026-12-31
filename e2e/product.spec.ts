import { type Browser, type Page, expect, test } from "@playwright/test";

let n = 0;
async function person(browser: Browser, name: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const email = `${name.toLowerCase()}-${process.pid}-${Date.now()}-${n++}@example.com`;
  await page.goto("/signin");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await page.getByLabel("Code").waitFor();
  const mail = await (await page.request.get(`/__mail?to=${encodeURIComponent(email)}`)).json();
  await page.getByLabel("Code").fill(mail.text.match(/\d{6}/)[0]);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Start your first session" })).toBeVisible();
  return { page, email, errors, context };
}
async function newSession(page: Page, name: string, daw = "Logic Pro") {
  await page.goto("/new");
  await page.getByRole("radio", { name: new RegExp(daw) }).check();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Create session" }).click();
  await page.waitForURL(/\/s\//);
  // A new session hosted from your own computer opens with the invite window.
  await expect(page.getByRole("dialog", { name: "Invite people" })).toBeVisible();
}
async function inviteLink(page: Page, role: "Editor" | "Listener") {
  const dialog = page.getByRole("dialog", { name: "Invite people" });
  await dialog.getByRole("radio", { name: new RegExp(role) }).check();
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = await dialog.getByLabel("Invite link").inputValue();
  await page.keyboard.press("Escape");
  return url;
}

test("the front page can be played", async ({ page }) => {
  await page.goto("/");
  const cell = page.getByRole("button", { name: "Lead, step 3", exact: true });
  await cell.click();
  await expect(cell).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.locator(".jam-cells .now").first()).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
});

test("two people share a DAW from one computer, with voice, chat and roles", async ({ browser }) => {
  const ada = await person(browser, "Ada");
  await newSession(ada.page, "Night drive");
  const url = await inviteLink(ada.page, "Listener");

  const bo = await person(browser, "Bo");
  await bo.page.goto(url);
  await expect(bo.page.getByRole("heading", { name: "Ada invited you to Night drive" })).toBeVisible();
  await bo.page.getByRole("button", { name: "Join session" }).click();
  await bo.page.waitForURL(/\/s\//);

  await ada.page.getByRole("button", { name: "Share from this browser" }).click();
  await expect(ada.page.getByRole("heading", { name: "You're hosting" })).toBeVisible();
  await expect.poll(() => bo.page.evaluate(() => (document.querySelector("video")?.currentTime ?? 0) > 0), { timeout: 15_000 }).toBe(true);
  await expect(bo.page.getByText("You're listening in")).toBeVisible();

  // Someone who arrives later sees it too, and so does someone who reloads.
  await bo.page.reload();
  await expect.poll(() => bo.page.evaluate(() => (document.querySelector("video")?.currentTime ?? 0) > 0), { timeout: 15_000 }).toBe(true);

  await bo.page.getByRole("button", { name: "Turn on your microphone" }).click();
  // The fake microphone beeps for a moment each second, so look on every frame.
  await ada.page.waitForFunction(() => !!document.querySelector("[data-speaking]"), null, { timeout: 12_000 });

  await bo.page.getByRole("textbox", { name: "Message" }).fill("that bass though");
  await bo.page.keyboard.press("Enter");
  await expect(ada.page.getByText("that bass though")).toBeVisible();

  await ada.page.getByRole("tab", { name: "People" }).click();
  await ada.page.getByLabel("What Bo can do").selectOption("editor");
  await expect(bo.page.getByText("Controls are free")).toBeVisible();
  await ada.page.getByRole("button", { name: "Remove" }).click();
  await expect(bo.page).toHaveURL("/");

  await ada.page.getByRole("button", { name: "Stop hosting" }).click();
  await expect(ada.page.getByRole("heading", { name: "Nobody is hosting right now" })).toBeVisible();
  expect([...ada.errors, ...bo.errors]).toEqual([]);
});

test("files keep their history, and snapshots bring it back", async ({ browser }) => {
  const { page, errors } = await person(browser, "Cy");
  await newSession(page, "Versions", "Ableton Live");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Files" }).click();
  const add = (text: string) => page.locator('input[type="file"]').setInputFiles({ name: "Song.als", mimeType: "application/octet-stream", buffer: Buffer.from(text) });
  await add("first idea");
  await expect(page.getByText(/Version 1, Cy/)).toBeVisible();
  await page.getByRole("button", { name: "Take snapshot" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("The good one");
  await page.getByRole("dialog").getByRole("button", { name: "Take snapshot" }).click();
  await expect(page.getByText("Snapshot taken")).toBeVisible();
  await add("ruined it");
  await expect(page.getByText(/Version 2, Cy/)).toBeVisible();

  await page.getByRole("button", { name: "The good one" }).first().click();
  await page.getByRole("button", { name: "Go back to this" }).click();
  await expect(page.getByText(/Version 3, Cy/)).toBeVisible();

  await page.getByRole("button", { name: "Versions of Song.als" }).click();
  await expect(page.getByText("From snapshot")).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download version 3" }).click()]);
  const { readFile } = await import("node:fs/promises");
  expect(await readFile(await download.path(), "utf8")).toBe("first idea");
  expect(download.suggestedFilename()).toBe("Song.als");
  expect(errors).toEqual([]);
});

test("a passkey signs you in", async ({ browser }) => {
  const { page, context } = await person(browser, "Di");
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto("/settings");
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByText("Passkey added")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: /Make the track together/ })).toBeVisible();
  await page.goto("/signin");
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.getByRole("heading", { name: "Start your first session" })).toBeVisible();
});

test("the desktop app's sign-in asks first, then hands over a code", async ({ browser }) => {
  const { page } = await person(browser, "Ed");
  await page.goto(`/desktop-login?challenge=${"c".repeat(43)}&state=${"s".repeat(22)}`);
  await expect(page.getByRole("heading", { name: "Sign in to the desktop app?" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in to the app" }).click();
  await expect(page.getByRole("link", { name: "open it here" })).toHaveAttribute("href", /^syncdaw:\/\/auth\?code=[\w-]+&state=s{22}$/);
});

test("pages have names, landmarks and labels", async ({ browser }) => {
  const { page } = await person(browser, "Flo");
  await newSession(page, "Access");
  for (const path of ["/", "/new", "/plans", "/settings", new URL(page.url()).pathname]) {
    await page.goto(path);
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.locator("h1")).toHaveCount(1);
    const nameless = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("button, a, input, select")].filter((el) => {
        const labels = (el as HTMLInputElement).labels;
        return !(el.innerText?.trim() || el.textContent?.trim() || el.getAttribute("aria-label") || el.title || labels?.length || el.hidden);
      }).map((el) => el.outerHTML.slice(0, 120)),
    );
    expect(nameless, path).toEqual([]);
  }
});
