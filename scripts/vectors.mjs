import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { frameHash } from "./frameHash.mjs";
import { frameClocks } from "../dist/video.js";
import { Arm7tdmi } from "../dist/cpu.js";

// jsmolka/gba-tests a7113b67e63f83a9b321696ddd7042ccfad6c881
// Check the MOVS in m_test_eval, then the native mode 4 "All tests passed" image.
const passingFrame = "59ce42abae9825c2d2579c5cd838e47d88be917e37ea36ff162d46fc5d0991e3";
const suites = [
    ["arm", 0x08001d74, 12, "77ee88662552bdc885c1080c0172ff119d54db791bd73b21808cf1ff1fe5b40e"],
    ["thumb", 0x0800095c, 7, "b5cb2291df4ab314b31c598acd9bff2ccfa0b38efff29daadfe97422ce369b67"],
    ["bios", 0x08000270, 12, "9d7b369fa1aa661ff03692b3d79c6f644b623d72983d0fc890e6d87a0409a3c9"],
    ["memory", 0x08000378, 12, "21024fb6aae6343f5f0466dd54e3149de1fbeb23f78e7d85a015c983684d2f87"]
];
const root = process.argv[2];
if (!root) throw new Error("Usage: npm run vectors -- /path/to/gba-tests");
let passed = 0;
for (const [name, address, reg, hash] of suites) {
    try {
        const image = readFileSync(join(root, name, name + ".gba"));
        if (createHash("sha256").update(image).digest("hex") !== hash) throw new Error("Unexpected image digest");
        const cpu = Arm7tdmi.directEntry(image);
        while (cpu.address !== address && cpu.bus.cycles < 1000000) cpu.step();
        if (cpu.address !== address || cpu.thumb || cpu.opcode !== 0xe1b0c000 + reg) {
            throw new Error("Missed evaluation, stopped at 0x" + cpu.address.toString(16));
        }
        if (cpu.registers[reg]) throw new Error("Failed test " + cpu.registers[reg]);
        const evaluation = cpu.bus.cycles;
        while (cpu.bus.cycles < 4 * frameClocks) cpu.step();
        const digest = frameHash(cpu.bus.video.frame);
        if (digest !== passingFrame) throw new Error("Unexpected result screen SHA-256 " + digest);
        console.log(name, "passed at clock", evaluation, "and matched the mode 4 result screen");
        passed++;
    } catch (error) {
        console.error(name, error.message);
    }
}
console.log(passed, "suites passed,", suites.length - passed, "failed");
if (passed !== suites.length) process.exitCode = 1;
