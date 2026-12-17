import { test } from "node:test";
import assert from "node:assert/strict";
import { frameHash as hash } from "../scripts/frameHash.mjs";
import { Orbit } from "../dist/orbit.js";
import { bits } from "../dist/gamepads.js";
import { Bus } from "../dist/bus.js";
import { frameClocks } from "../dist/video.js";

const io = 0x04000000, pal = 0x05000000, vram = 0x06000000, oam = 0x07000000;
const colors = [0x0142, 0x001f, 0x03e0, 0x7c00, 0x03ff, 0x7c1f, 0x7fe0, 0x7fff];
const fresh = () => new Bus(new Uint8Array(8));
const row = (bus, y = 0) => bus.video.frame.subarray(y * 240, y * 240 + 240);
function until(bus, clock) {
    assert.ok(bus.cycles <= clock);
    bus.internalCycle(clock - bus.cycles);
}
function nextFrame(bus) {
    until(bus, (Math.floor(bus.cycles / frameClocks) + 1) * frameClocks);
}
function palette(bus) {
    colors.forEach((color, i) => bus.storeHalf(pal + i * 2, color));
}

// Build tile patterns through the bus. Fill large bitmap payloads in forced blank
// through the same backing memory, independently of the expected image below.
function pattern(mode) {
    const bus = fresh();
    palette(bus);
    const bg = [0, 2, 3, 2, 2, 2][mode];
    if (mode === 0) {
        bus.storeHalf(io + 8, 0x0800);
        for (let y = 0; y < 8; y++) {
            bus.storeWord(vram + y * 4, 0x76543210 ^ (y * 0x11111111));
        }
    } else if (mode < 3) {
        bus.storeHalf(io + 8 + bg * 2, 0x2800);
        if (mode === 1) {
            bus.storeWord(io + 0x20, 256 << 16); // u = y
            bus.storeWord(io + 0x24, 0xff00);   // v = 127 - x
            bus.storeWord(io + 0x2c, 127 << 8);
        } else {
            bus.storeWord(io + 0x38, -5 * 256);  // BG3 samples five dots to the left
        }
        for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 8; x += 2) {
                bus.storeHalf(vram + y * 8 + x, (x ^ y) | (((x + 1) ^ y) << 8));
            }
        }
    } else {
        const mem = bus.video.vram;
        if (mode === 3) {
            for (let dot = 0; dot < 38400; dot++) {
                mem.setUint16(dot * 2, 0x8000 | colors[Math.floor((dot % 240) / 30)], true);
            }
        } else if (mode === 4) {
            for (let dot = 0; dot < 38400; dot++) mem.setUint8(0xa000 + dot, (dot >> 2) & 7);
        } else {
            for (let dot = 0; dot < 20480; dot++) mem.setUint16(0xa000 + dot * 2, colors[((dot % 160) >> 3) & 7], true);
        }
    }
    bus.storeHalf(io, mode | (0x100 << bg) | (mode >= 3 ? 0x10 : 0));
    nextFrame(bus);
    nextFrame(bus);
    return bus;
}

for (let mode = 0; mode < 6; mode++) {
    test("mode " + mode + " matches each BGR555 pixel and the complete little-endian frame digest", t => {
        const bus = pattern(mode);
        const expected = new Uint16Array(240 * 160);
        for (let y = 0; y < 160; y++) {
            for (let x = 0; x < 240; x++) {
                let index = (x & 7) ^ (y & 7);
                if (mode === 1) index = (y & 7) ^ ((127 - x) & 7);
                if (mode === 2) index = ((x - 5) & 7) ^ (y & 7);
                if (mode === 3) index = Math.floor(x / 30);
                if (mode === 4) index = ((x >> 2) + 4 * y) & 7;
                if (mode === 5) index = y >= 128 || x >= 160 ? 0 : (x >> 3) & 7;
                expected[y * 240 + x] = colors[index];
            }
        }
        const first = bus.video.frame.findIndex((p, i) => p !== expected[i]);
        assert.equal(first, -1, "first differing pixel offset " + first);
        assert.equal(hash(bus.video.frame), hash(expected));
        t.diagnostic(hash(expected));
        if (mode === 4 || mode === 5) {
            bus.storeHalf(io, 0x400 | mode);
            nextFrame(bus);
            assert.equal(row(bus, 4)[10], mode === 4 ? colors[0] : 0);
        }
    });
}

test("text screens cross all four map blocks, with palette bank and both flips", () => {
    const bus = fresh();
    bus.storeHalf(io + 8, 0xc800);
    bus.storeHalf(io + 16, 255);
    bus.storeHalf(io + 18, 255);
    bus.storeWord(vram, 1);
    for (let block = 0; block < 4; block++) {
        const offset = vram + 0x4000 + block * 2048;
        const tx = block & 1 ? 0 : 31, ty = block & 2 ? 0 : 31;
        const flips = (tx ? 1024 : 0) | (ty ? 2048 : 0);
        bus.storeHalf(offset + 2 * (tx + ty * 32), (block << 12) | flips);
        bus.storeHalf(pal + 2 + block * 32, 0x1111 + block);
    }
    bus.storeHalf(io, 0x100);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 2), ...row(bus, 1).slice(0, 2)], [0x1111, 0x1112, 0x1113, 0x1114]);
});

test("affine signed reference clips or wraps, changes at HBlank and reloads next frame", () => {
    const bus = fresh();
    palette(bus);
    bus.storeHalf(io + 12, 0x0800);
    bus.storeHalf(vram + 6, 0x0300);
    bus.storeHalf(vram, 0x0201);
    bus.storeWord(io + 0x28, -256);
    bus.storeHalf(io, 0x401);
    until(bus, 1006);
    assert.deepEqual([...row(bus).slice(8, 11)], [colors[3], colors[1], colors[2]]);
    bus.storeHalf(io + 12, 0x2800);
    bus.storeWord(io + 0x2c, 0);
    until(bus, 2238);
    assert.deepEqual([...row(bus, 1).slice(0, 3)], [colors[3], colors[1], colors[2]]);
    bus.storeHalf(io + 0x20, -256);
    bus.storeWord(io + 0x28, 256);
    bus.storeWord(io + 0x2c, 0);
    nextFrame(bus);
    assert.deepEqual([...row(bus, 2).slice(0, 3)], [colors[2], colors[1], colors[3]]);
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 3)], [colors[2], colors[1], colors[3]]);
});

test("horizontal and vertical mosaic sample the same upper left dot, bitmap ignores wrapping", () => {
    const bus = fresh();
    bus.storeHalf(io + 12, 0x2040);
    bus.storeHalf(io + 0x4c, 0x12);
    bus.storeHalf(pal, 0x123);
    bus.storeWord(vram, 0x22221111);
    bus.storeHalf(vram + 6, 0x3333);
    bus.storeHalf(vram + 960, 0x4444);
    bus.storeHalf(io, 0x403);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus, 1).slice(0, 4)], [0x1111, 0x1111, 0x1111, 0x3333]);
    assert.equal(row(bus, 2)[1], 0x4444);
    bus.storeWord(io + 0x28, 240 * 256);
    nextFrame(bus);
    assert.equal(row(bus, 1)[0], 0x123);
});

function sprite(bus, index, a, b, c) {
    bus.storeWord(oam + index * 8, (b << 16) | a);
    bus.storeHalf(oam + index * 8 + 4, c);
}
function prepareObjects(bus) {
    for (let i = 0; i < 128; i++) bus.storeHalf(oam + 8 * i, 0x200);
    bus.storeHalf(pal + 0x202, 31);
    bus.storeHalf(pal + 0x204, 992);
    bus.storeHalf(pal + 0x206, 31744);
    bus.storeWord(vram + 0x10000, 0x30000021);
}

test("OBJ sorting, flips, wrapped X, affine double-size and transparent dots", () => {
    const bus = fresh();
    prepareObjects(bus);
    sprite(bus, 0, 0, 0, 0x400);
    sprite(bus, 1, 0, 0x1000, 0);
    sprite(bus, 2, 0, 0, 0);
    sprite(bus, 3, 1, 511, 0);
    sprite(bus, 4, 0x300, 10, 0);
    bus.storeHalf(oam + 6, 256);
    bus.storeHalf(oam + 30, 256);
    bus.storeHalf(io, 0x1000);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 3)], [31744, 992, 0]);
    assert.equal(row(bus, 1)[0], 992);
    assert.equal(row(bus, 4)[14], 31);
    assert.equal(row(bus, 4)[15], 992);
});

test("8-bit OBJ mapping, bitmap tile restrictions and HBlank-free object budget", () => {
    const bus = fresh();
    prepareObjects(bus);
    sprite(bus, 0, 0x2000, 0x4000, 1); // 16x16, 8 bpp
    bus.storeHalf(vram + 0x10000 + 32 * 32, 3);
    bus.storeHalf(vram + 0x10000 + 5 * 32, 2);
    bus.storeHalf(io, 0x1000);
    nextFrame(bus);
    assert.equal(row(bus, 8)[0], 31744);
    bus.storeHalf(io, 0x1040);
    nextFrame(bus);
    assert.equal(row(bus, 8)[0], 992);
    bus.storeHalf(io, 0x1043);
    nextFrame(bus);
    assert.equal(row(bus, 8)[0], 0);
    for (let i = 0; i < 15; i++) sprite(bus, i, 0, 0xc100, 0);
    sprite(bus, 15, 0, 0, 0);
    bus.storeHalf(io, 0x1020);
    nextFrame(bus);
    assert.equal(row(bus)[0], 0);
    bus.storeHalf(io, 0x1000);
    nextFrame(bus);
    assert.equal(row(bus)[0], 31);
});

test("WIN0 overrides WIN1, then OBJ window and outside mask, with independent effect enable", () => {
    const bus = fresh();
    prepareObjects(bus);
    sprite(bus, 0, 0x800, 3, 0);
    bus.storeHalf(pal, 0x7c00);
    bus.storeHalf(pal + 2, 31);
    bus.storeWord(vram, 0x11111111);
    bus.storeHalf(io + 8, 0x800);
    bus.storeWord(io + 0x40, 0x01030002); // WIN0 [0,2), WIN1 [1,3)
    bus.storeWord(io + 0x44, 0x00010001);
    bus.storeHalf(io + 0x48, 0x2101);
    bus.storeHalf(io + 0x4a, 0x0100);
    bus.storeHalf(io + 0x50, 0x81);
    bus.storeHalf(io + 0x54, 31);
    bus.storeHalf(io, 0xf100);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 6)], [31, 31, 0x7fff, 31, 31, 0x7c00]);
});

test("alpha uses only the next visible layer, OBJ wins ties and can force alpha, brightness clamps", () => {
    const bus = fresh();
    prepareObjects(bus);
    sprite(bus, 0, 0x400, 0, 0);
    bus.storeHalf(pal, 992);
    bus.storeHalf(pal + 2, 31744);
    bus.storeWord(vram, 0x11111111);
    bus.storeHalf(io + 8, 0x800);
    bus.storeHalf(io + 0x50, 0x0100); // BG0 second target
    bus.storeHalf(io + 0x52, 0x0808);
    bus.storeHalf(io, 0x1100);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 3)], [0x3c0f, 0x3de0, 31744]);
    bus.storeHalf(io + 0x50, 0x2041); // cannot blend through the BG to backdrop
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 3)], [31, 992, 0x3de0]);
    bus.storeHalf(io + 0x50, 0xc1);
    bus.storeHalf(io + 0x54, 8);
    nextFrame(bus);
    assert.equal(row(bus)[2], 0x4000);
});

test("an in-flight palette change and forced blank affect only future dots", () => {
    const bus = fresh();
    bus.storeHalf(pal, 0x123);
    bus.storeHalf(io, 0);
    until(bus, 4 * 80 - 2);
    bus.storeHalf(pal, 0x456);
    until(bus, 4 * 160 - 1);
    bus.storeByte(io, 0x80);
    until(bus, 1006);
    assert.deepEqual(row(bus), new Uint16Array(240).fill(0x123).fill(0x456, 80).fill(0x7fff, 160));
});

test("access costs follow forced blank, visible lines, HBlank-free OBJ and VBlank", () => {
    const bus = fresh();
    function cost(address) {
        const before = bus.cycles;
        bus.loadHalf(address);
        return bus.cycles - before;
    }
    const times = () => [pal, vram, vram + 0x10000, oam].map(cost);
    assert.deepEqual(times(), [1, 1, 1, 1]);
    bus.storeHalf(io, 0x1000);
    assert.deepEqual(times(), [2, 2, 2, 2]);
    until(bus, 1006);
    assert.deepEqual(times(), [1, 1, 2, 2]);
    bus.storeByte(io, 0x20);
    assert.deepEqual(times(), [1, 1, 1, 1]);
    bus.storeByte(io, 0);
    until(bus, 160 * 1232);
    assert.deepEqual(times(), [1, 1, 1, 1]);
});

test("VCOUNT match alone changes the palette at the beginning of line 76", () => {
    const bus = fresh();
    bus.storeHalf(io + 4, (76 << 8) | 32);
    bus.storeHalf(io + 0x200, 4);
    bus.storeHalf(io + 0x208, 1);
    bus.storeHalf(io, 0);
    until(bus, 76 * 1232 - 1);
    assert.equal(bus.io.irq, false);
    bus.internalCycle();
    assert.equal(bus.io.irq, true);
    assert.equal(bus.serviceDma(), false);
    bus.storeHalf(pal, 0x3456);
    bus.storeHalf(io + 0x202, 4);
    nextFrame(bus);
    assert.equal(bus.io.flags, 0);
    assert.ok(row(bus, 75).every(p => p === 0));
    assert.ok(row(bus, 76).every(p => p === 0x3456));
});

test("HBlank DMA alone draws one bright scanline at row 73 for 600 consecutive frames", () => {
    const bus = fresh();
    const table = 0x03000000;
    bus.storeHalf(io, 0);
    bus.storeHalf(table + 2 * 72, 0x7fff);
    bus.storeWord(io + 0xb0, table);
    bus.storeWord(io + 0xb4, pal);
    const expected = new Uint16Array(240 * 160).fill(0x7fff, 73 * 240, 74 * 240);
    for (let frame = 0; frame < 600; frame++) {
        bus.storeWord(io + 0xb8, 0xa2400001); // repeated halfword, fixed destination
        for (let y = 0; y < 160; y++) {
            until(bus, frame * frameClocks + 1232 * y + 1006);
            assert.equal(bus.serviceDma(), true);
        }
        bus.storeHalf(io + 0xba, 0);
        until(bus, (frame + 1) * frameClocks);
        assert.equal(bus.io.flags, 0);
        assert.equal(bus.video.frame.findIndex((p, i) => p !== expected[i]), -1, "split moved on frame " + frame);
    }
    assert.equal(bus.cycles, 168537600);
});

test("Orbit samples L and R through KEYINPUT, rotates around the ship and returns to the same frame", () => {
    const scene = new Orbit();
    const original = scene.step(0).slice();
    let rotated;
    for (let i = 0; i < 64; i++) rotated = scene.step(bits.r);
    assert.equal(rotated[80 * 240 + 120], original[80 * 240 + 120]);
    assert.notEqual(hash(rotated), hash(original));
    // A quarter turn maps the right-hand starfield downwards.
    assert.equal(rotated[130 * 240 + 120], original[80 * 240 + 170]);
    const quarter = hash(rotated);
    for (let i = 0; i < 8; i++) rotated = scene.step(bits.l | bits.r);
    assert.equal(hash(rotated), quarter);
    for (let i = 0; i < 64; i++) rotated = scene.step(bits.l);
    assert.equal(hash(rotated), hash(original));
});

test("8 bpp text ignores palette banks and shares priority and blend ordering across backgrounds", () => {
    const bus = fresh();
    palette(bus);
    bus.storeHalf(io + 8, 0x0880);  // BG0 8 bpp
    bus.storeHalf(io + 10, 0x0904); // BG1 4 bpp, different character block
    bus.storeHalf(vram + 0x4000, 0xb000);
    bus.storeHalf(vram, 0x0001);
    bus.storeHalf(vram + 0x4000 + 32, 0x0022);
    bus.storeHalf(vram + 0x4800, 1);
    bus.storeHalf(io, 0x300);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus).slice(0, 2)], [colors[1], colors[2]]);
    bus.storeHalf(io + 8, 0x0881);
    nextFrame(bus);
    assert.equal(row(bus, 1)[0], colors[0]);
    nextFrame(bus);
    assert.equal(row(bus)[0], colors[2]);
    bus.storeHalf(io + 0x50, 0x142); // BG1 over BG0
    bus.storeHalf(io + 0x52, 0x1f1f);
    nextFrame(bus);
    nextFrame(bus);
    assert.equal(row(bus)[0], 0x03ff);
});

test("sprite mosaic repeats the upper left sample independently of BG mosaic", () => {
    const bus = fresh();
    prepareObjects(bus);
    sprite(bus, 0, 0x1000, 0, 0);
    bus.storeHalf(io + 0x4c, 0x1200);
    bus.storeHalf(io, 0x1000);
    nextFrame(bus);
    nextFrame(bus);
    assert.deepEqual([...row(bus, 1).slice(0, 4)], [31, 31, 31, 0]);
    assert.equal(row(bus, 2)[0], 0);
});
