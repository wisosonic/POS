// The chain set-up screens, against REAL servers (npm run test:chain-screens).
//
// Starts a throwaway HQ and a fresh branch server as programs (own temp folder, free ports, 127.0.0.1 only), then drives them in a real browser:
//   1. HQ makes a branch and its one-time code (API: the Branches page has its own browser test in cloud-hq).
//   2. At the branch, Settings > HQ link: a wrong code is refused in words, the right one connects, the state says online, Compare with HQ agrees.
//   3. On HQ's Exchange rate page a rate is set: whole lira only, and it shows as the rate in force.
//   4. The branch receives that rate by itself, and its own Exchange rate page says the rate is set at HQ and offers no form.
//   5. Disconnect (after "are you sure") returns the branch to the setup wizard.
//   6. The wizard end to end: the branch asks to join, is not active (no tills) while it waits, HQ's admin accepts on the Branches page, the branch connects
//      by itself and a till can be added.
// The browser tests in till/ and cloud-hq/ mock the other side; this is the one that does not. It needs the Playwright browser the till's tests use
// (npm run setup, then `npx playwright install chromium` in till/). About a minute. Not part of CI (CI has no browser installed for it).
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
const HQ_PASSWORD = "chain-screens-hq-password";
const BRANCH_PASSWORD = "chain-screens-branch-password";

const work = mkdtempSync(join(tmpdir(), "chain-screens-"));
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
    // the program's own lines, not one line per request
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
async function waitUp(name, url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${name} did not come up\n${tail(name)}`);
}

async function main() {
  console.log("chain screens: building both screens");
  npm(join(repo, "till"), ["run", "build"]);
  npm(join(repo, "cloud-hq"), ["run", "build"]);

  const hqDir = join(repo, "cloud-hq");
  const brDir = join(repo, "branch-server");
  const hqDb = join(work, "hq", "hq.db");
  const brDb = join(work, "branch", "pos.db");
  mkdirSync(join(work, "hq"), { recursive: true });
  mkdirSync(join(work, "branch"), { recursive: true });
  npm(hqDir, ["run", "create-admin", "--", "owner", HQ_PASSWORD], {
    DATABASE_PATH: hqDb,
  });
  npm(brDir, ["run", "create-admin", "--", "admin", BRANCH_PASSWORD], {
    DATABASE_PATH: brDb,
  });

  const hqPort = await freePort();
  const brPort = await freePort();
  const HQ = `http://127.0.0.1:${hqPort}`;
  const BR = `http://127.0.0.1:${brPort}`;
  start("hq", hqDir, {
    PORT: String(hqPort),
    DATABASE_PATH: hqDb,
    UPLOADS_DIR: join(work, "hq", "uploads"),
    WEB_DIST: join(hqDir, "web", "dist"),
  });
  start("branch", brDir, {
    PORT: String(brPort),
    DATABASE_PATH: brDb,
    UPLOADS_DIR: join(work, "branch", "uploads"),
    BACKUP_DIR: join(work, "branch", "backups"), // a run must never back up into a project folder
    JWT_SECRET: "chain-screens-secret-".padEnd(40, "x"),
    WEB_DIST: join(repo, "till", "web", "dist"),
  });
  await waitUp("hq", `${HQ}/api/v1/healthz`);
  await waitUp("branch", `${BR}/api/v1/healthz`);
  ok("HQ and a fresh branch server are running as programs");

  // 1. HQ makes a branch and its one-time code
  const login = await (
    await fetch(`${HQ}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: HQ_PASSWORD }),
    })
  ).json();
  const made = await (
    await fetch(`${HQ}/api/v1/branches`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${login.token}`,
      },
      body: JSON.stringify({ code: "VER", name: "Verdun", kind: "sale" }),
    })
  ).json();
  must(
    typeof made.enrolCode === "string" && made.enrolCode.length >= 8,
    "HQ made a branch and a one-time code",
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
    const watch = (page, who) => {
      page.on("pageerror", (e) => problems.push(`${who}: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() === "error" && !/status of 4\d\d/.test(m.text()))
          problems.push(`${who} console: ${m.text()}`);
      });
    };

    // 2. the branch's HQ link page
    const br = await ctx.newPage();
    watch(br, "branch");
    await br.goto(`${BR}/login`);
    await br.getByLabel("Username").fill("admin");
    await br.getByLabel("Password").fill(BRANCH_PASSWORD);
    await br.getByRole("button", { name: "Sign in" }).click();
    const open = br.getByRole("button", { name: "Open register" });
    await open.or(br.getByTestId("checkout")).waitFor();
    if (await open.isVisible()) {
      await br.getByLabel("Cash LBP").fill("0");
      await open.click();
      await br.getByTestId("checkout").waitFor();
    }
    await br.goto(`${BR}/settings/hq`);
    await br.getByTestId("join-form").waitFor(); // the setup wizard is the first way in
    await br
      .getByRole("button", { name: "I have a one-time code from HQ" })
      .click();
    await br.getByTestId("hq-connect").waitFor();
    ok("the branch shows the wizard, and the connect form for a one-time code");

    await br.getByLabel("HQ address").fill(HQ);
    await br.getByLabel("One-time code").fill("WRONG-CODE-123");
    await br.getByRole("button", { name: "Connect to HQ" }).click();
    await br.getByRole("alert").waitFor();
    must(
      (await br.getByRole("alert").innerText()).includes(
        "wrong, already used or has expired",
      ),
      "a wrong code is refused in words",
    );
    must(
      await br.getByTestId("hq-connect").isVisible(),
      "and the branch is still not connected",
    );

    await br.getByLabel("One-time code").fill(made.enrolCode);
    await br.getByRole("button", { name: "Connect to HQ" }).click();
    await br.waitForFunction(
      () =>
        document
          .querySelector("[data-testid=hq-state]")
          ?.textContent?.includes("in step with HQ"),
      null,
      { timeout: 30000 },
    );
    must(
      (await br.getByTestId("hq-state").innerText()).includes("online"),
      "the right code connects: the state says online",
    );
    must(
      await br.getByText("Verdun (VER)").isVisible(),
      "the branch shows its name and code as HQ knows them",
    );

    // Right after connecting the branch is still sending what it already held, and Compare says "not the same yet": ask again until it agrees.
    let same = false;
    let said = "";
    for (let i = 0; i < 30 && !same; i++) {
      await br.getByRole("button", { name: "Compare with HQ" }).click();
      await br.getByTestId("hq-verify").waitFor();
      said = await br.getByTestId("hq-verify").innerText();
      same = said.includes("exactly what this branch holds");
      if (!same) await br.waitForTimeout(1500);
    }
    must(
      same,
      `Compare with HQ says both hold the same (last answer: ${said})`,
    );

    // 3. HQ's Exchange rate page
    const hq = await ctx.newPage();
    watch(hq, "HQ");
    await hq.goto(`${HQ}/`);
    await hq.getByLabel("Name").fill("owner");
    await hq.getByLabel("Password").fill(HQ_PASSWORD);
    await hq.getByRole("button", { name: "Sign in" }).click();
    await hq.getByRole("link", { name: "Exchange rate" }).click();
    await hq.getByLabel("New rate (L.L. for one dollar)").fill("89,500.5");
    await hq.getByRole("button", { name: "Set the rate" }).click();
    must(
      (await hq.getByRole("alert").innerText()).includes("whole numbers"),
      "HQ refuses a rate that is not whole lira, in words",
    );
    await hq.getByLabel("New rate (L.L. for one dollar)").fill("89,500");
    await hq.getByRole("button", { name: "Set the rate" }).click();
    await hq.waitForFunction(
      () =>
        document
          .querySelector("[data-testid=current-rate]")
          ?.textContent?.includes("89,500"),
      null,
      { timeout: 15000 },
    );
    ok("HQ shows 89,500 as the rate in force");

    // 4. it reaches the branch by itself, and the branch's page says whose it is
    await br.goto(`${BR}/settings/rate`);
    await br.getByTestId("hq-owns-rate").waitFor();
    let got = false;
    for (let i = 0; i < 40 && !got; i++) {
      await br.reload();
      await br.getByTestId("current-rate").waitFor();
      got = (await br.getByTestId("current-rate").innerText()).includes(
        "89,500",
      );
      if (!got) await br.waitForTimeout(1500);
    }
    must(got, "the rate set at HQ reaches the branch by itself");
    must(
      await br.getByRole("button", { name: "Set the rate" }).isHidden(),
      "the connected branch is not offered a rate form",
    );

    // 5. disconnect asks first, then returns to the form
    await br.goto(`${BR}/settings/hq`);
    await br.getByTestId("hq-state").waitFor();
    br.once("dialog", (d) => void d.dismiss());
    await br.getByRole("button", { name: "Disconnect from HQ" }).click();
    must(
      await br.getByTestId("hq-state").isVisible(),
      'saying no to "Disconnect?" changes nothing',
    );
    br.once("dialog", (d) => void d.accept());
    await br.getByRole("button", { name: "Disconnect from HQ" }).click();
    await br.getByTestId("join-form").waitFor();
    ok("disconnecting returns the branch to the setup wizard");

    // 6. the wizard end to end: the branch ASKS to join, HQ's admin accepts on the Branches page, and the branch connects by itself and can add tills
    const branchLogin = await (
      await fetch(`${BR}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "admin", password: BRANCH_PASSWORD }),
      })
    ).json();
    const addTill = (name) =>
      fetch(`${BR}/api/v1/terminals`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${branchLogin.accessToken}`,
        },
        body: JSON.stringify({ name }),
      });
    await br.getByTestId("join-url").fill(HQ);
    await br.getByTestId("join-name").fill("Hamra");
    await br.getByTestId("join-send").click();
    await br.getByTestId("join-waiting").waitFor();
    must(
      (await br.getByTestId("join-waiting").innerText()).includes(
        "Waiting for HQ to accept",
      ),
      "the branch says it is waiting for HQ to accept",
    );
    const refused = await addTill("Till 2");
    const refusedBody = await refused.json();
    must(
      refused.status === 409 && refusedBody.code === "BRANCH_NOT_ACTIVE",
      "while it waits the branch is not active: a till cannot be added",
    );

    await hq.getByRole("link", { name: /^Branches/ }).click();
    const request = hq
      .getByTestId("join-request")
      .filter({ hasText: "Hamra" });
    await request.waitFor();
    must(
      await hq.getByTestId("requests-badge").isVisible(),
      "HQ shows the request on the Branches page and a number in its menu",
    );
    await request.getByTestId("join-accept").click();
    await request.getByTestId("join-accept-confirm").click();
    await request.waitFor({ state: "detached" });
    ok("HQ's admin accepted it on the Branches page");

    await br.getByTestId("join-accepted").waitFor({ timeout: 60000 });
    must(
      (await br.getByTestId("hq-state").innerText()).includes("online") ||
        (await br.getByTestId("hq-state").innerText()).includes("Connected"),
      "the branch connected by itself, with no code typed",
    );
    must(
      (await br.getByText("Hamra (HAMRA)").count()) > 0,
      "the branch carries the name and code HQ's admin confirmed",
    );
    const allowed = await addTill("Till 2");
    must(
      allowed.status === 201,
      "now it is active: a till can be added",
    );

    must(
      problems.length === 0,
      `no script or console errors in either screen${problems.length ? `: ${problems.join(" | ")}` : ""}`,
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
    `\n${e instanceof Error ? e.message : e}\n\n--- HQ log\n${tail("hq")}\n--- branch log\n${tail("branch")}`,
  );
} finally {
  stopAll();
  await new Promise((r) => setTimeout(r, 1500)); // let the programs let go of their files
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* a log still held open: the temp folder is cleaned by the system later */
  }
}
console.log(
  failed
    ? "\nchain screens: FAILED"
    : `\nchain screens: ${checks.length} checks passed`,
);
process.exit(failed ? 1 : 0);
