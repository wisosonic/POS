# 19. Till hardware: printer, cash drawer, scanner

Status: **H1 built** (printer connections and storage in the till agent, §6) and **H2 built** (the Settings → Hardware page, §7); H3 to H5 designed, not built (decided 2026-11-28).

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

## 8. Open

- Printer model (still deferred by the owner, `docs/QUESTIONS.md`).
