// First run of a new branch server, against a REAL server (npm run test:first-run; docs/23-first-run.md).
//
// Starts a fresh branch server as a program (own temp folder, a free port, 127.0.0.1 only) with NO account made by hand, then drives it in a real browser:
//   1. The sign-in page of a server with no accounts goes to the first-run page by itself (the browser is on the server's own PC).
//   2. The admin is made (a wrong second password and a short one are refused first), and is signed in at once.
//   3. The shop's name, address, phone and receipt width are saved: the receipt header stops being the Darwish default.
//   4. "Works on its own": today's exchange rate (whole pounds only) is saved and is the rate the till uses.
//   5. The last step says the server answers only this PC (the default), that the shop is on its own, and offers the tills.
//   6. The door is shut: the first-run page sends a signed-out visitor to sign in, a second admin is refused, and the new admin signs in again.
// The browser tests in till/ mock the server; this one does not. It needs the Playwright browser the till's tests use. About a minute. Not part of CI.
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
const PASSWORD = "first-run-test-password";

const work = mkdtempSync(join(tmpdir(), "first-run-"));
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
  console.log("first run: building the till screens");
  npm(join(repo, "till"), ["run", "build"]);

  const brDir = join(repo, "branch-server");
  const brDb = join(work, "branch", "pos.db");
  mkdirSync(join(work, "branch"), { recursive: true });
  // NO create-admin: a fresh server has no accounts, which is the whole point.
  const port = await freePort();
  const BR = `http://127.0.0.1:${port}`;
  start("branch", brDir, {
    PORT: String(port),
    DATABASE_PATH: brDb,
    UPLOADS_DIR: join(work, "branch", "uploads"),
    BACKUP_DIR: join(work, "branch", "backups"), // a run must never back up into a project folder
    JWT_SECRET: "first-run-secret-".padEnd(40, "x"),
    WEB_DIST: join(repo, "till", "web", "dist"),
  });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BR}/api/v1/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const J = { "content-type": "application/json" };
  const state0 = await (await fetch(`${BR}/api/v1/setup/state`)).json();
  must(
    state0.needsSetup === true && state0.fromThisPc === true,
    "a fresh server says it needs its first admin",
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
    const br = await ctx.newPage();
    br.on("pageerror", (e) => problems.push(`script error: ${e.message}`));
    br.on("console", (m) => {
      if (m.type() === "error" && !/status of 4\d\d/.test(m.text()))
        problems.push(`console: ${m.text()}`);
    });

    // 1. the sign-in page of a server with no accounts goes to first run by itself
    await br.goto(`${BR}/login`);
    await br.getByTestId("first-run-admin").waitFor();
    must(
      br.url().endsWith("/first-run"),
      "the sign-in page of a fresh server goes to the first-run page by itself",
    );

    // 2. the admin
    await br.getByTestId("first-run-fullname").fill("Shop Owner");
    await br.getByTestId("first-run-username").fill("owner");
    await br.getByTestId("first-run-password").fill("short");
    await br.getByTestId("first-run-make-admin").click();
    await br.getByRole("alert").waitFor();
    must(
      (await br.getByRole("alert").innerText()).includes(
        "at least 10 characters",
      ),
      "a short password is refused in words, before anything is sent",
    );
    await br.getByTestId("first-run-password").fill(PASSWORD);
    await br.getByTestId("first-run-password2").fill(`${PASSWORD}-different`);
    await br.getByTestId("first-run-make-admin").click();
    must(
      (await br.getByRole("alert").innerText()).includes("not the same"),
      "two different passwords are refused",
    );
    must(
      (await (await fetch(`${BR}/api/v1/setup/state`)).json()).needsSetup ===
        true,
      "and still no account was made",
    );
    await br.getByTestId("first-run-password2").fill(PASSWORD);
    await br.getByTestId("first-run-make-admin").click();
    await br.getByTestId("first-run-shop").waitFor();
    must(
      (await br.getByTestId("first-run-step").innerText()).includes(
        "Step 2 of 4",
      ),
      "the admin was made and signed in: the page moves to step 2",
    );

    // 3. the shop
    await br.getByTestId("first-run-shop-next").click();
    must(
      (await br.getByRole("alert").innerText()).includes("name of the shop"),
      "the shop's name is required",
    );
    await br.getByTestId("first-run-shop-name").fill("Test Market Hamra");
    await br.getByTestId("first-run-address").fill("Hamra street, Beirut");
    await br.getByTestId("first-run-phone").fill("01 234 567");
    await br.getByTestId("first-run-width").selectOption("32");
    await br.getByTestId("first-run-shop-next").click();

    // 4. on its own, with today's rate
    await br.getByTestId("first-run-mode").waitFor();
    await br.getByTestId("first-run-alone").click();
    await br.getByTestId("first-run-rate-input").fill("91,000.5");
    await br.getByTestId("first-run-rate-save").click();
    must(
      (await br.getByRole("alert").innerText()).includes("whole Lebanese"),
      "a rate that is not whole pounds is refused",
    );
    await br.getByTestId("first-run-rate-input").fill("91,000");
    await br.getByTestId("first-run-rate-save").click();

    // 5. ready
    await br.getByTestId("first-run-ready").waitFor();
    must(
      (await br.getByTestId("first-run-step").innerText()).includes(
        "Step 4 of 4",
      ),
      "step 4: the server is ready",
    );
    await br
      .getByTestId("first-run-chain-state")
      .filter({ hasText: "works on its own" })
      .waitFor();
    ok("it says this shop works on its own");
    await br.getByTestId("first-run-network").waitFor();
    must(
      (await br.getByTestId("first-run-network").innerText()).includes(
        "answers only this PC",
      ),
      "it says plainly that this server answers only its own PC (the default)",
    );
    must(
      (await br.getByTestId("first-run-tills").getAttribute("href")) ===
        "/settings/tills",
      "it offers adding the tills",
    );

    // what the server really holds now
    const login = await (
      await fetch(`${BR}/api/v1/auth/login`, {
        method: "POST",
        headers: J,
        body: JSON.stringify({ username: "owner", password: PASSWORD }),
      })
    ).json();
    const H = { authorization: `Bearer ${login.accessToken}` };
    const shop = await (
      await fetch(`${BR}/api/v1/settings/public`, { headers: H })
    ).json();
    must(
      shop.name === "Test Market Hamra" && shop.receiptWidth === 32,
      "the shop's own name and receipt width replaced the defaults (not Darwish Market)",
    );
    const full = await (
      await fetch(`${BR}/api/v1/settings`, { headers: H })
    ).json();
    must(
      full.address === "Hamra street, Beirut" && full.phone === "01 234 567",
      "its address and phone are saved",
    );
    const rate = await (
      await fetch(`${BR}/api/v1/exchange-rates/current`, { headers: H })
    ).json();
    must(
      JSON.stringify(rate).includes("91000"),
      "the exchange rate is the one that was typed (91,000)",
    );

    await br.getByTestId("first-run-finish").click();
    await br
      .getByTestId("checkout")
      .or(br.getByRole("button", { name: "Open register" }))
      .waitFor();
    ok("Go to the till opens the till");

    // 6. the door is shut
    const second = await fetch(`${BR}/api/v1/setup/admin`, {
      method: "POST",
      headers: J,
      body: JSON.stringify({
        username: "second",
        name: "Second",
        password: "another-long-password",
      }),
    });
    must(
      second.status === 409 && (await second.json()).code === "ALREADY_SET_UP",
      "a second admin cannot be made",
    );
    must(
      (await (await fetch(`${BR}/api/v1/setup/state`)).json()).needsSetup ===
        false,
      "the server no longer says it needs setup",
    );
    // a visitor who is not signed in: a new browser context, with none of the admin's cookies
    const out = await (await browser.newContext()).newPage();
    await out.goto(`${BR}/first-run`);
    await out.getByRole("heading", { name: "Sign in" }).waitFor();
    must(
      out.url().endsWith("/login"),
      "a signed-out visitor to the first-run page is sent to sign in",
    );
    await out.getByLabel("Username").fill("owner");
    await out.getByLabel("Password").fill(PASSWORD);
    await out.getByRole("button", { name: "Sign in" }).click();
    await out
      .getByTestId("checkout")
      .or(out.getByRole("button", { name: "Open register" }))
      .waitFor();
    ok("the new admin signs in with the password that was typed");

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
    `\n${e instanceof Error ? e.message : e}\n\n--- branch log\n${tail("branch")}`,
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
    ? "\nfirst run: FAILED"
    : `\nfirst run: ${checks.length} checks passed`,
);
process.exit(failed ? 1 : 0);
