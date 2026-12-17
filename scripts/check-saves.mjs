import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { Machine } from "../dist/machine.js";
import { saveState, loadState, saveBattery, loadBattery } from "../dist/state.js";

// Optional private media check. Never write a game image, save or frame to disk.
const args = process.argv.slice(2);
const matrix = args.includes("--matrix");
const dir = args.find(arg => arg !== "--matrix") ?? "roms";
if (matrix) console.log("Code  Revision  ROM SHA-256 prefix  Device and bytes  Result");
const counts = {};
let checked = 0, failed = 0, batteries = 0;
for (const file of readdirSync(dir).filter(name => /\.gba$/i.test(name))) {
    const bytes = readFileSync(join(dir, file));
    try {
        const m = new Machine(bytes);
        for (let i = 0; i < 120; i++) m.step(0);
        const record = saveState(m);
        const copy = loadState(m, record);
        assert.ok(Buffer.from(saveState(copy)).equals(record), "State round trip mismatch");
        const type = m.backup ? m.backup.kind + " " + (m.backup.size || "undetermined") : m.info.backup;
        counts[type] = (counts[type] ?? 0) + 1;
        if (m.backup?.size) {
            const fresh = m.fresh();
            loadBattery(fresh, saveBattery(m));
            assert.ok(Buffer.from(m.backup.export()).equals(fresh.backup.export()), "Battery round trip mismatch");
            batteries++;
        }
        for (let i = 0; i < 10; i++) {
            m.step(i < 4 ? 1 : 0);
            copy.step(i < 4 ? 1 : 0);
        }
        assert.ok(Buffer.from(saveState(copy)).equals(saveState(m)), "Replay mismatch");
        if (matrix) console.log(m.info.code, "rev", m.info.version, m.identity.slice(0, 16), type, "pass");
        checked++;
    } catch (e) {
        failed++;
        console.error(bytes.toString("ascii", 0xac, 0xb0), "rev", bytes[0xbc], "failed", e.message);
    }
}
console.log({ checked, failed, batteries, counts });
if (failed || !checked) process.exitCode = 1;
