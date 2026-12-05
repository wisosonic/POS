// First run of a new HQ, against a REAL server (npm run test:first-run-hq; docs/23-first-run.md §7).
//
// Starts a fresh HQ as a program (own temp folder, a free port, 127.0.0.1 only) with NO account made by hand, then drives it in a real browser:
//   1. A request that looks like it came through a proxy (the public address) is refused before anything is made.
//   2. The sign-in page of an HQ with no accounts goes to the first-run page by itself (the browser is on the HQ machine).
//   3. The owner is made (a short and a mismatched password are refused first) and is signed in at once.
//   4. The chain's exchange rate (whole lira only) is saved and is the rate HQ holds.
//   5. The last step says plainly that HQ is not making backups (none is configured), and Go to the overview opens the overview.
//   6. The door is shut: a second admin is refused, the first-run page sends a signed-out visitor to sign in, and the owner signs in again.
// The browser tests in cloud-hq/ mock the server; this one does not. It needs the Playwright browser the till's tests use. About a minute. Not part of CI.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PASSWORD = "first-run-hq-test-password";

const work = mkdtempSync(join(tmpdir(), "first-run-hq-"));
const children = [];
const checks = [];
const ok = (what) => {
  checks.push(what);
  console.log(`  ok  ${what}`);
};
const must = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  ok(what);
};

function npm(cwd, args, env = {}) {
  const r = spawnSync("npm", args, {
    cwd,
    env: { ...process.env, ALERT_WEBHOOK_URL: '', ...env },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (r.status !== 0)
    throw new Error(
      `npm ${args.join(" ")} failed in ${cwd}\n${(r.stderr || r.stdout || "").split("\n").slice(-12).join("\n")}`,
    );
}

const freePort = () =>
  new Promise((done, fail) => {
    const s = net.createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

function start(name, cwd, env) {
  mkdirSync(join(work, "logs"), { recursive: true });
  const log = openSync(join(work, "logs", `${name}.log`), "a");
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd,
    env: { ...process.env, ALERT_WEBHOOK_URL: '', FORCE_COLOR: "0", HOST: "127.0.0.1", ...env },
    stdio: ["ignore", log, log],
  });
  children.push(child);
  return child;
}
const stopAll = () => {
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (process.platform === "win32")
      spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    else c.kill("SIGTERM");
  }
};
const tail = (name) => {
  try {
    return readFileSync(join(work, "logs", `${name}.log`), "utf8")
      .split("\n")
      .filter(
        (l) => l && !/"msg":"(incoming request|request completed)"/.test(l),
      )
      .slice(-15)
      .join("\n");
  } catch {
    return "";
  }
};

async function main() {
  console.log("first run of HQ: building the HQ screen");
  npm(join(repo, "cloud-hq"), ["run", "build"]);

  const hqDir = join(repo, "cloud-hq");
  const hqDb = join(work, "hq", "hq.db");
  mkdirSync(join(work, "hq"), { recursive: true });
  // NO create-admin: a fresh HQ has no accounts, which is the whole point.
  const port = await freePort();
  const HQ = `http://127.0.0.1:${port}`;
  start("hq", hqDir, {
    PORT: String(port),
    DATABASE_PATH: hqDb,
    UPLOADS_DIR: join(work, "hq", "uploads"),
    WEB_DIST: join(hqDir, "web", "dist"),
  });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${HQ}/api/v1/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const J = { "content-type": "application/json" };
  const state0 = await (await fetch(`${HQ}/api/v1/setup/state`)).json();
  must(
    state0.needsSetup === true && state0.fromThisMachine === true,
    "a fresh HQ says it needs its first admin",
  );

  // 1. a request that came through a proxy (the public address) is refused, and nothing is made
  const viaProxy = await fetch(`${HQ}/api/v1/setup/admin`, {
    method: "POST",
    headers: { ...J, "X-Forwarded-For": "203.0.113.9" },
    body: JSON.stringify({
      username: "sneaky",
      name: "Sneaky",
      password: "a-long-password-from-outside",
    }),
  });
  must(
    viaProxy.status === 403 &&
      (await viaProxy.json()).code === "SETUP_FROM_HQ_MACHINE_ONLY",
    "a request that came through a proxy (the public address) is refused",
  );
  must(
    (await (await fetch(`${HQ}/api/v1/setup/state`)).json()).needsSetup ===
      true,
    "and nothing was made",
  );

  const { chromium } = createRequire(join(repo, "till", "package.json"))(
    "@playwright/test",
  );
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1366, height: 768 },
    });
    const problems = [];
    const page = await ctx.newPage();
    page.on("pageerror", (e) => problems.push(`script error: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !/status of 4\d\d/.test(m.text()))
        problems.push(`console: ${m.text()}`);
    });

    // 2. the sign-in page of an HQ with no accounts goes to first run by itself
    await page.goto(`${HQ}/`);
    await page.getByTestId("first-run-owner").waitFor();
    must(
      page.url().endsWith("/first-run"),
      "the sign-in page of a fresh HQ goes to the first-run page by itself",
    );

    // 3. the owner
    await page.getByTestId("first-run-fullname").fill("The Owner");
    await page.getByTestId("first-run-username").fill("owner");
    await page.getByTestId("first-run-password").fill("short");
    await page.getByTestId("first-run-make-owner").click();
    must(
      (await page.getByRole("alert").innerText()).includes(
        "at least 12 characters",
      ),
      "a short password is refused in words, before anything is sent",
    );
    await page.getByTestId("first-run-password").fill(PASSWORD);
    await page.getByTestId("first-run-password2").fill(`${PASSWORD}-different`);
    await page.getByTestId("first-run-make-owner").click();
    must(
      (await page.getByRole("alert").innerText()).includes("not the same"),
      "two different passwords are refused",
    );
    must(
      (await (await fetch(`${HQ}/api/v1/setup/state`)).json()).needsSetup ===
        true,
      "and still no account was made",
    );
    await page.getByTestId("first-run-password2").fill(PASSWORD);
    await page.getByTestId("first-run-make-owner").click();
    await page.getByTestId("first-run-rate").waitFor();
    must(
      (await page.getByTestId("first-run-step").innerText()).includes(
        "Step 2 of 3",
      ),
      "the owner was made and signed in: the page moves to step 2",
    );

    // 4. the rate
    await page.getByTestId("first-run-rate-input").fill("91,000.5");
    await page.getByTestId("first-run-rate-save").click();
    must(
      (await page.getByRole("alert").innerText()).includes("whole numbers"),
      "a rate that is not whole lira is refused",
    );
    await page.getByTestId("first-run-rate-input").fill("91,000");
    await page.getByTestId("first-run-rate-save").click();

    // 5. ready
    await page.getByTestId("first-run-ready").waitFor();
    await page.getByTestId("first-run-backups").waitFor();
    must(
      (await page.getByTestId("first-run-backups").innerText()).includes(
        "not making backups",
      ),
      "the last step says plainly that HQ is not making backups yet",
    );

    // what HQ really holds now
    const login = await (
      await fetch(`${HQ}/api/v1/auth/login`, {
        method: "POST",
        headers: J,
        body: JSON.stringify({ username: "owner", password: PASSWORD }),
      })
    ).json();
    const H = { authorization: `Bearer ${login.token}` };
    must(
      login.user.role === "admin" && login.user.mustResetPassword === false,
      "the owner is an admin and does not have to change the password again",
    );
    const rates = await (
      await fetch(`${HQ}/api/v1/exchange-rates`, { headers: H })
    ).json();
    must(
      rates.data.some((r) => r.rateLbpPerUsd === 91000),
      "HQ holds the exchange rate that was typed (91,000)",
    );

    await page.getByTestId("first-run-finish").click();
    await page.getByRole("heading", { name: "The chain today" }).waitFor();
    ok("Go to the overview opens the overview");

    // 6. the door is shut
    const second = await fetch(`${HQ}/api/v1/setup/admin`, {
      method: "POST",
      headers: J,
      body: JSON.stringify({
        username: "second",
        name: "Second",
        password: "another-long-password-1",
      }),
    });
    must(
      second.status === 409 && (await second.json()).code === "ALREADY_SET_UP",
      "a second admin cannot be made",
    );
    // a visitor who is not signed in: a new browser context, with none of the owner's session
    const out = await (await browser.newContext()).newPage();
    await out.goto(`${HQ}/first-run`);
    await out.getByRole("heading", { name: "HQ sign in" }).waitFor();
    must(
      out.url().endsWith("/login"),
      "a signed-out visitor to the first-run page is sent to sign in",
    );
    await out.getByLabel("Name").fill("owner");
    await out.getByLabel("Password").fill(PASSWORD);
    await out.getByRole("button", { name: "Sign in" }).click();
    await out.getByRole("heading", { name: "The chain today" }).waitFor();
    ok("the owner signs in again with the password that was typed");

    must(
      problems.length === 0,
      `no script or console errors${problems.length ? `: ${problems.join(" | ")}` : ""}`,
    );
  } finally {
    await browser.close();
  }
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error(
    `\n${e instanceof Error ? e.message : e}\n\n--- HQ log\n${tail("hq")}`,
  );
} finally {
  stopAll();
  await new Promise((r) => setTimeout(r, 1500)); // let the program let go of its files
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* a log still held open: the temp folder is cleaned by the system later */
  }
}
console.log(
  failed
    ? "\nfirst run of HQ: FAILED"
    : `\nfirst run of HQ: ${checks.length} checks passed`,
);
process.exit(failed ? 1 : 0);
