import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { frameHash } from "./frameHash.mjs";
import { frameClocks } from "../dist/video.js";
import { BackupChip } from "../dist/backup.js";
import { Arm7tdmi } from "../dist/cpu.js";

const revision = "a7113b67e63f83a9b321696ddd7042ccfad6c881";
// Check the MOVS in m_test_eval, then the native mode 4 "All tests passed" image.
const passingFrame = "59ce42abae9825c2d2579c5cd838e47d88be917e37ea36ff162d46fc5d0991e3";
const suites = [
    ["arm", 0x08001d74, 12, "77ee88662552bdc885c1080c0172ff119d54db791bd73b21808cf1ff1fe5b40e"],
    ["thumb", 0x0800095c, 7, "b5cb2291df4ab314b31c598acd9bff2ccfa0b38efff29daadfe97422ce369b67"],
    ["bios", 0x08000270, 12, "9d7b369fa1aa661ff03692b3d79c6f644b623d72983d0fc890e6d87a0409a3c9"],
    ["memory", 0x08000378, 12, "21024fb6aae6343f5f0466dd54e3149de1fbeb23f78e7d85a015c983684d2f87"],
    // Upstream embeds placeholder (non-versioned) library tags. Supply the
    // requested board here without loosening production Game Pak detection.
    ["save/none", 0x08000158, 12, "edb34ba6590d070c8a50cf0f3566b1e3cc679377b978224ff1b872d27f2b1630"],
    ["save/sram", 0x08000320, 12, "a37ad99c31e3f805eb05a00e498b65bd78e6f43a0a139cd695bea1f88229af2c", 32768],
    ["save/flash64", 0x08000978, 12, "7e2aa32e943aedde88bd750eadcdbf55152d3a1ec61385011b7f15cd85b07c02", 65536],
    ["save/flash128", 0x08000afc, 12, "9ac50e51d3ce4209dbdf85e472e70c067d5827e9af1bb3e707f6bd9059d5f0c6", 131072]
];

const graphics = [
    ["ppu/stripes", "80d6cc05b5f289b9a2392621fc245270f08e9f0d77fd33982120cef240f5a504",
        x => (x & 8) ? 0x6290 : 0x560b],
    ["ppu/shades", "127ce348f17e4d5fd8a0821a7af757eda6109c66c9f7b8f7d1e0fa31831b407d",
        x => (x >> 4) << 11],
    ["ppu/hello", "38aed48b67bc0f701e8aa222b0c3334bd306bd29888707bb7224d81f5576c264"]
];
const greeting = "56cd131fb3915fe7e410be228a8c09e99132064799f148583636ca75745bedf7";
const root = process.argv[2];
if (!root) throw new Error("Usage: npm run vectors -- /path/to/gba-tests");
console.log("jsmolka/gba-tests", revision, "· direct entry");
let passed = 0;
for (const [name, address, reg, hash, capacity] of suites) {
    try {
        const chip = capacity && new BackupChip(capacity === 32768 ? "SRAM" : "Flash", capacity);
        const cpu = boot(name, hash, chip);
        // Both flash programs write and verify an entire 64 KiB bank.
        const deadline = capacity >= 65536 ? 100 * frameClocks : 1000000;
        while (cpu.address !== address && cpu.bus.cycles < deadline) cpu.step();
        if (cpu.address !== address || cpu.thumb || cpu.opcode !== 0xe1b0c000 + reg) {
            throw new Error("Missed evaluation, stopped at 0x" + cpu.address.toString(16));
        }
        if (cpu.registers[reg]) throw new Error("Failed test " + cpu.registers[reg]);
        const evaluation = cpu.bus.cycles;
        const frame = render(cpu, Math.floor(evaluation / frameClocks) + 4);
        const digest = frameHash(frame);
        if (digest !== passingFrame) throw new Error("Unexpected result screen SHA-256 " + digest);
        console.log(name, "passed at clock", evaluation, "and matched the mode 4 result screen");
        passed++;
    } catch (error) {
        console.error(name, error.message);
    }
}

for (const [name, hash, expected] of graphics) {
    try {
        const frame = render(boot(name, hash), 4);
        if (expected) {
            const index = frame.findIndex((pixel, i) => pixel !== expected(i % 240));
            if (index >= 0) throw new Error("Unexpected pixel at " + index % 240 + ", " + Math.floor(index / 240));
        } else if (frameHash(frame) !== greeting) throw new Error("Unexpected greeting frame");
        console.log(name, "passed", frameHash(frame));
        passed++;
    } catch (error) {
        console.error(name, error.message);
    }
}

const failed = suites.length + graphics.length - passed;
console.log(passed, "images passed,", failed, "failed");
if (failed) process.exitCode = 1;

function boot(name, digest, chip) {
    const path = name.includes("/") ? name : join(name, name);
    const image = readFileSync(join(root, path + ".gba"));
    if (createHash("sha256").update(image).digest("hex") !== digest) throw new Error("Unexpected image digest");
    return Arm7tdmi.directEntry(image, undefined, chip);
}

function render(cpu, frames) {
    while (cpu.bus.cycles < frames * frameClocks) cpu.step();
    return cpu.bus.video.frame;
}
