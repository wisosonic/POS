# 19. Till hardware: printer, cash drawer, scanner

Status: **H1 built** (printer connections and storage in the till agent, §6) **H2 built** (the Settings → Hardware page, §7) **H3 built** (the cash drawer, §8) and **H4 built** (COM and network scanners, §9) and **H5 built** (the check, the install fixes and the checklist, §10). **H1 to H5 are all built; none has been run on real hardware** (decided 2026-11-28).

## 1. Today

- Printer: one Windows printer name, branch-wide in `store_settings.printer_name` (server mode) or in the print agent's `agent.json` (agent mode, set by CLI flags). No serial, LAN or Bluetooth path.
- Drawer: only an ESC/POS kick added to the receipt bytes. No setting of its own.
- Scanner: keyboard wedge only (`till/web/src/hooks/useScanner.ts`).
- The till's own server already has loopback-only settings routes (`/till/config`, docs/11 §8.4).

## 2. Decisions

1. **Settings belong to each till, not to the branch.** The hardware is plugged into one PC, so the till agent stores them on that PC (a hardware config file next to its other state). The branch-wide printer name stays only for the old single-PC server mode.
2. **A till with no hardware configured keeps working exactly as today** (owner, 2026-11-28): the branch server prints through its own printer name, the keyboard scanner needs nothing. The Hardware page is never required before use.
3. **Admin only, and the agent holds no token.** The page is shown to admins. The screen sends the signed-in token with each save; the agent asks the branch server whether the role is admin and discards the token (the same way the link monitor does). The routes are also loopback-only, like `/till/config`. A cashier at the PC cannot change the hardware.
4. **Transports live in the till agent** behind the existing `ReceiptPrinter` interface. Receipt bytes, the duplicate and drawer rules (decided by the server) and rule 7 (a printer failure never fails a sale) do not change.
5. **ESC/POS only.** No printer-model profiles in v1: code page, paper width and drawer pin are plain fields.

## 3. What each choice means

| Device | Choices |
|---|---|
| **Printer** | **USB (Windows printer):** pick from the installed printer queues (what most USB printers need). **COM port:** pick the port (USB-serial printers, and Bluetooth printers after pairing in Windows, which assigns a COM port). **LAN:** IP and port (default 9100). |
| **Drawer** | **Through the printer** (default): pin 2 or 5 and pulse length. **COM port** or **LAN** for a drawer with its own serial adapter or network relay. Drawers are almost never Bluetooth or LAN themselves. |
| **Scanner** | **Keyboard** (USB or Bluetooth HID): the default, nothing to configure. **COM port:** the agent reads lines and feeds the same scan handler. **LAN:** optional, later. |

Bluetooth Low Energy printers are not supported in v1; classic Bluetooth works through its COM port.

## 4. Safety rules

- COM names must match `COM1` to `COM99`.
- LAN addresses must be private IPv4 (10.x, 172.16 to 31.x, 192.168.x), so the page cannot probe other networks. The port is range-checked.
- Every failure is a clear message and never affects a sale.
- No secret is stored or shown. The admin token is never kept.
- Test buttons: **Test print**, **Test drawer**, **Test scan** (scan something now and the code read is shown). Each device shows connected or not.

## 5. Slices

- **H1, transports and storage.** Windows queue, serial (`serialport`) and TCP printers behind one interface; the hardware config file; loopback `/till/hardware` routes with the admin check; lists of installed printers and COM ports. Tested with a fake TCP printer and a fake serial port.
- **H2, Settings → Hardware page.** Printer card (protocol dropdown, fields that change with it), admin-only menu entry in `lib/nav.ts`, English and Arabic, touch targets and keyboard rules, a browser test. Test print.
- **H3, the drawer.** The three modes, pin and pulse. The server still decides when it opens. Test drawer.
- **H4, serial and LAN scanners.** The agent reads lines; the screen picks them up from a loopback feed; they enter through the same `onScan` path, so a person typing in a field still wins.
- **H5, docs and install.** `docs/07` and the preflight check read the new config; a per-model cheat sheet; a hardware checklist for the first real till PC.

Everything is tested against fakes. Real printers, drawers and scanners stay untested until the first till PC.

## 6. H1 as built (2026-11-28)

Files in `till/agent/src`: `hardware.ts` (the setting, its checks, `hardware.json` in the till's data folder), `transports.ts` (COM, LAN, the configured printer, the test slip, the printer and port lists), routes in `tillServer.ts`, and the print agent's `run` in `cli.ts`.

- **Routes (this PC only):** `GET /till/hardware` (open on this PC: the saved printer and a description); with an admin's `Authorization: Bearer` (checked by asking the branch server `GET /api/v1/me`, then forgotten): `PUT /till/hardware` (`{ printer: {...} | null }`, `null` goes back to the branch server's printer), `GET /till/hardware/printers`, `GET /till/hardware/ports`, `POST /till/hardware/test-print` (the form's setting if given, else the saved one; a printer failure answers 200 with `ok: false` and the reason).
- **Where it takes effect:** the print agent (`print-agent run`) reads `hardware.json` (`--data-dir`, else `TILL_DATA_DIR`, else `data`) again for every receipt, so a change needs no restart; with nothing chosen it uses the Windows name from `enrol`, as before. `enrol --printer` is now optional. A till whose `print_mode` is `server` still prints through the branch server's printer name: this page does not change that.
- **COM ports use Windows' own serial support through PowerShell**, like the spooler printing, so the project gets no new program to install. (`serialport` was tried first; npm crashed on installing it into this workspace, with an arborist error that has nothing to do with the package.) Speeds offered: 1200 to 115200, default 9600, 8 data bits, no parity, one stop bit, no flow control. A scanner that must be READ from a COM port (H4) may need a different approach.
- **Checked on this PC:** the printer and port lists run for real (Windows printers, and three COM ports, two of them Bluetooth). **Not done:** no byte was sent to a real port or printer; the COM script is exercised only through a replaced runner. Code page and paper width are not settings here: the server builds the bytes (`receipt_width` in the store settings).

## 7. H2 as built (2026-11-28)

The page is **Settings → Hardware** (`/settings/hardware`, admin only, like the other administration pages; `till/web/src/features/settings/HardwarePage.tsx`, the calls and the form logic in `lib/hardware.ts`).

- **What it offers:** one choice, "How the printer is connected": *The branch server prints (as before)* (saves as no setting), *USB: a printer installed in Windows* (a list of the installed printers), *COM port (USB-serial or Bluetooth)* (a list of the PC's ports with the device name where Windows knows it, and the speed), *Network (LAN)* (address and port). Each choice shows only its own fields, with a hint (a Bluetooth printer is paired in Windows first and then appears as a COM port). **Refresh the lists** reads the PC again. **Test print** sends the slip to the setting in the form, **before** it is saved; **Save** keeps it.
- **What it never sends:** a form with something missing or wrong (no printer chosen, a COM name that is not a COM port, an address outside the shop network, a port outside 1 to 65535) cannot be saved or tested, and says what is missing; the till's server checks the same things again.
- **Sign-in:** the calls carry the signed-in admin's token (`getAccessToken`) and ask for a new one once if it has expired; the till's server checks it with the branch server (§6). Opened away from the till PC (the routes are loopback only) the page says to open it on the till PC. When the app is served by the branch server itself there is no till server and the page says there is nothing to set.
- **English and Arabic:** every text has its Arabic (the dictionary test checks it).
- **Tested:** `till/web/tests/hardware.test.ts` (the form: each kind becomes exactly the setting the server expects, what is missing is named, a saved setting comes back into the form, shop addresses only); `till/tests/e2e/hardware.spec.ts` (5, a made-up till server: Windows printer chosen, tested, saved, kept after a reload and put back to "the branch server prints"; a COM port at 115200; a network printer where a public address or a bad port cannot be saved and a failed test says why; the page away from the till PC; a cashier is sent back). One deliberate bug (any address accepted) made the network test fail. Not run: the `production-build` project against the real till server, and nothing was sent to a real printer.

## 8. H3 as built (2026-11-28)

The drawer setting lives in the same `hardware.json` as the printer (`drawer`, saved and loaded apart: a damaged part is "not set" without taking the other with it), and has its own card on the Hardware page (`DrawerCard.tsx`).

- **The server still decides WHEN.** It builds the receipt with the pulse in it only for the first print of a sale that took cash, and tells the agent through the job's `drawer` flag. The agent passes that flag to the printer (`PrintOptions.drawer`) and **never opens the drawer for a print without it** (a reprint stays closed, whatever the setting says). This setting only says HOW.
- **Through the printer (the default):** the pulse the server put in the receipt (`ESC p 0 25 50`, right after the 5 bytes of initialisation) is replaced by the chosen connector (pin 2 or 5) and pulse length (10 to 500 ms; the "on" time is half the length in units of 2 ms, the pause twice that, capped at 255). Pin 2 at 50 ms is byte for byte what the server sends, so choosing nothing changes nothing. `drawer.test.ts` pins the server's format: if the pulse ever moves, that test fails instead of the drawer silently ignoring the setting.
- **On its own COM port or network address:** the receipt goes without the pulse, then the pulse (`ESC @` and the pulse) goes to the drawer's own connection. If that fails, **the receipt is still reported as printed** (the paper is out; a "Retry" would print a duplicate for nothing) and the agent's log says "The receipt printed but the cash drawer did not open: ...". The cashier sees the drawer shut and opens it with the key. A receipt that fails to print never pulses the drawer.
- **Routes (admin, this PC only):** `PUT /till/hardware` now takes `{ printer }`, `{ drawer }` or both (one never changes the other; a body with neither is refused); `GET /till/hardware` also answers `drawer` and `drawerDescription`; `POST /till/hardware/test-drawer` opens it once with the form's setting (not saved), else the saved one. A drawer through the printer needs a printer set on this PC (`NO_PRINTER`), because with the branch server printing there is nothing here to open it through.
- **The page:** "How the drawer is opened" (through the printer, its own COM port, network), the connector (pin 2 "most drawers", pin 5, with a hint to try the other pin), the pulse length, **Test drawer** and **Save**. Nothing incomplete or outside 10 to 500 ms can be saved or tested. Nothing saved shows as "through the printer, pin 2, 50 ms", which is today's behaviour. English and Arabic.
- **Tested:** `till/agent/tests/drawer.test.ts` (28: the server's pulse format pinned, the three settings and what is refused, kept beside the printer, the pulse bytes and their limits, each way of opening with a receipt including a reprint that never opens, a drawer that fails without failing the receipt, a receipt that fails without pulsing, and the routes); `till/web/tests/drawer-form.test.ts` (4); three more browser tests in `till/tests/e2e/hardware.spec.ts` (8 in all). One deliberate bug (the receipt's own pulse not removed when the drawer is on its own port) made the agent test fail. **Not done:** nothing was sent to a real drawer; the cash drawer on a real printer needs the pin and length found by trying (the page says so).

## 9. H4 as built (2026-11-28)

A keyboard scanner (USB or Bluetooth, the usual kind) needs **nothing**: it types the code like a keyboard and the screen already listens for that (`useScanner`). H4 adds scanners that are **not** keyboards: on a COM port (USB-serial, or Bluetooth paired in Windows) or on the network. The setting is `scanner` in the same `hardware.json` (`null` = keyboard), saved apart from the printer and drawer.

- **Who reads it:** the till's own server (not the print agent), because the screens already talk to it. `till/agent/src/scanner.ts`: a COM port is read through a PowerShell child using Windows' serial support (the same way the printer is written; the script is parsed for syntax in a check, but no real port was opened), a network scanner by a TCP connection from the till to the scanner's address (private addresses only, like a printer). The bytes are cut into codes **one per line (CR, LF or both)**: control characters are dropped, an empty or overlong (over 100 characters) line is dropped, any other text is a code (rule 8: a barcode is any string; no checksum is asked). **The scanner must end each code with Enter**: that is a setting on the scanner, and the page says so.
- **Staying connected:** a port that cannot be opened (busy, unplugged, wrong name) or a scanner that goes away is shown with the reason and **tried again by itself** (2 s, doubling to 30 s). Saving a new setting starts reading it at once and stops the old reader, whose late bytes are ignored. Changing back to a keyboard scanner stops reading the port.
- **How a code reaches the screen:** `GET /till/scanner` (is one set, how is it doing, the newest number) and `GET /till/scans?after=N&wait=S` (a long poll, up to 25 s, answered the moment a code is read, and released when the screen hangs up or the till server closes). Loopback only, no sign-in: they only hand out what a scanner read, to this PC. The feed keeps the newest 100 codes and **hands out only those under 10 seconds old**, so a page that was away or reloaded never replays old scans; a screen starts listening after the newest number. `useScanner` (checkout and stocktake count) now also runs `watchScans`, which finds nothing to read for a keyboard scanner and stops. A till program that does not answer is tried again slowly.
- **Differences from a keyboard scan (on purpose):** a scan is dropped while a dialog is open (like a keyboard scan), but **a field with the focus does not block it**, because a serial scanner never types into a field: the code goes to the till's scan handler, not into the box. Two browser windows open on the same till would both receive each scan; a till is one browser.
- **Routes:** `PUT /till/hardware` takes `scanner` (admin, like the others); `POST /till/hardware/test-scan` (admin) waits up to 15 s for one code from the form's setting (not saved) or the saved one, pausing the live reader meanwhile (a COM port has one user), and answers the code or why nothing came; a test scan is **not** put in the feed. `GET /till/hardware` also answers `scanner` and `scannerDescription`.
- **The page:** a Barcode scanner card: how it is connected (keyboard, COM port, network), the port and speed or the address and port, how the saved scanner is doing (connected, or why not, refreshed every 3 s), **Test scan** (a keyboard scanner is tested on the page itself: click it, then scan) and **Save**. English and Arabic.
- **Tested:** `till/agent/tests/scanner.test.ts` (24: the splitter, the feed with its age limit and waiting, the setting, the reader with a made-up COM child and a real local network scanner including reconnecting, a changed setting hearing nothing from the old reader, the test, and the routes including a waiting screen answered at once and one that hangs up); `till/web/tests/scanner-feed.test.ts` (9: the form, and the watcher: nothing for a keyboard scanner, order, a dialog dropping a scan, slow retries, a restarted till program); four more browser tests (12 in `till/tests/e2e/hardware.spec.ts`), among them a scan read from a COM port putting the product in the cart with nobody typing. One deliberate bug (the watcher ignoring scans) made that browser test fail. **Not done:** nothing was read from a real scanner or port; the `production-build` browser project and the rest of the browser suite were not run; the real scanner's end-of-line setting and a scanner that is a TCP server of its own that connects to the till (the other kind of network scanner) are not covered.

### 9b. Tested for real under the till PC's own setup (2026-11-28)

`till/tests/e2e-prod/hardware.spec.ts` (3 tests, the `production-build` browser project: the BUILT app, the REAL till server under the real Content-Security-Policy, in front of a real branch server; nothing is made up, unlike `tests/e2e/hardware.spec.ts`). The "devices" are plain TCP listeners on this PC, at this PC's own shop-network address (a till refuses any other), so the tests are skipped on a PC with none. **Proved:** the admin's sign-in is really checked by the branch server; a **test slip really arrives as bytes** at a LAN printer (`POS TEST PRINT`); `hardware.json` is really written and read back, and survives a reload; **a drawer pulse arrives as exactly `ESC @` then `ESC p 0 25 50`** through that printer; saving the drawer does not touch the printer; a **LAN scanner is connected to by the till program by itself, the page says "connected", and a code the scanner sends comes through `GET /till/scans`**; a cashier and an anonymous caller are refused (403 and 401) and nothing changes; the policy blocks nothing on the page. A deliberate bug (the pulse length) made the first test fail. **Still not proved:** a Windows printer queue, a COM port, a real device.

## 10. H5 as built (2026-11-28)

- **A read-only check of the PC's hardware** (`till/agent/src/check.ts`, `npm run check-hardware --prefix till`, arguments `--data-dir` and `--config`, or `TILL_DATA_DIR`): reads `hardware.json`, asks Windows which printers and COM ports exist, and opens a network connection (closing it at once, sending nothing) to a network device. **FAIL** when a device that is set cannot be found (a printer not installed, a COM port this PC does not have, a network address that does not answer, two devices on one COM port); **WARN** when Windows cannot be asked, when the hardware file is damaged, when a drawer setting would not be used (no printer chosen here), or when the PC is not enrolled as a print agent; exit code 1 only on a FAIL. It never prints, never pulses a drawer and never reads a scanner: those are the test buttons. It was run for real on this PC (real COM ports found, a COM port that does not exist failed).
- **Three gaps this slice found and closed:** (1) the print agent started by the Windows startup task and the till's own server could keep `hardware.json` in **different folders** (each defaulted to `data` under its own working folder), so the Hardware page's choices would never have reached the agent: `run-print-agent.ps1` and `install-print-agent.ps1` now take `-TillDataDir` (default `C:\POS\till`) and pass `--data-dir`; the till's server must be started with the same `TILL_DATA_DIR`. (2) `install-print-agent.ps1` insisted on `-Printer` although the page now sets the printer: it is optional. (3) `enrol --printer` is optional too (since H1). The scripts were parsed and the dry run was run with no `-Printer`; the install itself was not run.
- **`docs/07-operations.md` "Hardware on a till PC":** what the page offers, what is not supported (Bluetooth Low Energy, a scanner that connects to the till itself, printers that do not speak ESC/POS), what to find out about any printer model before the day (there is still no chosen model, so no per-model table: one would be guessing), a **first-till hardware checklist** (install, test print, test drawer, test scan, the check, a real cash sale, **unplug the printer and sell anyway**, a restart, a spare printer and a drawer key) and a table of signs and what to look at.
- **The till's own server now has its startup task too** (`install-till-server.ps1`, `docs/07`), using the same data folder (`C:\POS\till`) the print agent reads. Not run on a real till PC.
- **Tested:** `till/agent/tests/check.test.ts` (12); the till web and agent unit suites pass; typecheck, lint and format clean.

## 11. Open

- Printer model (still deferred by the owner, `docs/QUESTIONS.md`).
