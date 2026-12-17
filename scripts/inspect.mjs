import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { inspectHeader } from "../dist/cartridge.js";

const root = process.argv[2] ?? "roms";
const files = (await readdir(root)).filter(name => /\.gba$/i.test(name));
const unique = new Set(), codes = new Set();
const report = { files: files.length, sizesMiB: {}, codeSuffix: {}, hints: {}, fixed: 0, complement: 0, branch: 0, rtc: 0 };
function count(group, key) { group[key] = (group[key] ?? 0) + 1; }

for (const name of files) {
    const bytes = await readFile(join(root, name));
    const info = inspectHeader(bytes);
    const raw = bytes.toString("latin1");
    const tags = raw.match(/(?:EEPROM|SRAM_F|SRAM|FLASH1M|FLASH512|FLASH)_V[0-9]{3}/g) ?? [];
    const hints = new Set(tags.map(tag => tag.split("_V")[0]));
    unique.add(createHash("sha256").update(bytes).digest("hex"));
    codes.add(info.code);
    count(report.sizesMiB, bytes.length / 1048576);
    count(report.codeSuffix, info.code.at(-1) ?? "unknown");
    count(report.hints, [...hints].sort().join("+") || "unknown");
    for (const key of ["fixed", "complement", "branch"]) if (info[key]) report[key]++;
    if (/SIIRTC_V[0-9]{3}/.test(raw)) report.rtc++;
}
console.log({ ...report, unique: unique.size, codes: codes.size });
