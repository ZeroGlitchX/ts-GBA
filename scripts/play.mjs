import { readFileSync } from "node:fs";
import { Arm7tdmi } from "../dist/cpu.js";
import { frameClocks } from "../dist/video.js";
import { Machine } from "../dist/machine.js";
import { frameHash } from "./frameHash.mjs";

// First frame is 1. Each run supplies a positive keypad mask, then releases it.
// These are observations of two local revisions, independent of the public fixture.
const a = 1, b = 2, start = 8, right = 16, left = 32;
const taps = (...frames) => frames.map(frame => [frame, a, 5]);
const repeat = (first, count, interval) => taps(...Array.from({length: count}, (_, i) => first + i * interval));
const movies = {
    AFZE: {
        inputs: [[361, start, 5], ...taps(451, 511, 571, 631, 691), [703, start, 5],
            ...taps(723, 788, 868, 948, 1028, 1118, 1218, 1328),
            [1628, a, 380], [2008, a | right, 180], [2188, a, 330], [2518, a | left, 120]],
        checkpoints: new Map([
            [2277, "a7ec89c368c251e4a3aaed5172ef3d77eeb9f41551a464ec3143c3dd698f7937"],
            [2377, "e6855a593d0c3fbbb9d1d4eaa121e0a98c5c16e157dea2021b4336287d5a1149"],
            [2637, "e1db2b7b579ec19c8733745ae274d8acc5336f4a23a67110def4f2995cf5cb07"]
        ])
    },
    AMTP: {
        inputs: [...taps(61), [241, start, 5], [361, start, 5], ...taps(471, 551, 641),
            [801, start, 5], ...taps(1031), [1251, start, 5], ...taps(1471),
            ...repeat(1691, 120, 120), ...repeat(16091, 55, 90), ...taps(21041, 21101, 21201, 21421),
            [21681, right, 150], [21832, right | b, 28], [21872, right, 260],
            [22112, left, 54], [22166, left | b, 30], [22196, left, 205]],
        checkpoints: new Map([
            [22290, "f354d7095c0334274a804cadd0ce9b325e26fe2afeec1bcf03825e7f3dd81de4"],
            [22400, "5a6db486596302eb4f5e77201783bb20620de346fb1773eda6aa4a27dcdc9ee1"]
        ])
    }
};

// Independent idle boot with bus observation enabled only for this short trace.
function observeSram(image, sram) {
    let reads = 0, writes = 0, firstRead, firstWrite;
    const cpu = Arm7tdmi.directEntry(image, event => {
        if (event.address >>> 25 !== 7) return;
        if (event.kind === "read") {
            reads++;
            firstRead ??= event.cycle;
        } else if (event.kind === "write") {
            writes++;
            firstWrite ??= event.cycle;
        }
    }, sram);
    while (cpu.bus.cycles < 360 * frameClocks) cpu.step();
    console.log({ reads, writes, firstRead, firstWrite });
}

const paths = process.argv.slice(2);
const trace = paths[0] === "--sram";
if (trace) paths.shift();
if (!paths.length) throw new Error("Supply paths to local AFZE or AMTP .gba files.");
for (const path of paths) {
    const image = readFileSync(path);
    const machine = new Machine(image);
    const { code, version, backup } = machine.info;
    const movie = movies[code];
    if (!movie) throw new Error("No recorded input for " + code);
    console.log(code, "revision", version, backup, machine.identity.slice(0, 16));
    if (version !== 0 && !trace) console.warn("No reference hashes for this revision.");
    if (!machine.sram) throw new Error("Expected an SRAM cartridge");
    if (trace) {
        observeSram(image, machine.sram);
        continue;
    }
    const keys = new Uint16Array(Math.max(...movie.checkpoints.keys()) + 1);
    for (const [first, mask, count] of movie.inputs) keys.fill(mask, first, first + count);
    for (let frame = 1; frame < keys.length; frame++) {
        const video = machine.step(keys[frame]);
        const expected = movie.checkpoints.get(frame);
        if (!expected) continue;
        const digest = frameHash(video);
        console.log(code, frame, digest);
        if (version === 0 && digest !== expected) {
            console.error("Frame mismatch for", code, "revision 0 at frame", frame);
            process.exitCode = 1;
        }
    }
}
