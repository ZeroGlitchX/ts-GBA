import assert from "node:assert/strict";
import { test } from "node:test";
import { SoundCheck } from "../dist/music.js";
import { Orbit } from "../dist/orbit.js";
import { Io } from "../dist/io.js";
import { Bus } from "../dist/bus.js";
import { fifoRace, pcmHash, stereoProbe } from "./soundFixture.mjs";

const base = 0x04000000;
function setup() {
    const io = new Io(), frames = [];
    const write = (offset, value, mask = 0xffff) => io.write(offset, value, mask);
    const read = offset => io.read(offset, 0xdead);
    write(0x84, 0x80);
    write(0x82, 2);
    io.sound.onSample = (left, right, rate, cycle) => frames.push([left, right, rate, cycle]);
    return { io, frames, write, read };
}

test("sound power gates PSG registers and preserves wave RAM, mixing and bias controls", () => {
    const { io, write, read } = setup();
    write(0x90, 0x7f24);
    write(0x82, 0xffff);
    write(0x88, 0xffff);
    write(0x80, 0xffff);
    write(0x62, 0xffff);
    write(0x64, 0xffff);
    assert.deepEqual([read(0x62), read(0x64), read(0x80), read(0x84)], [0xffc0, 0x4000, 0xff77, 0x81]);
    write(0x84, 0);
    write(0x62, 0xf000);
    assert.deepEqual([read(0x62), read(0x80), read(0x84)], [0, 0, 0]);
    assert.deepEqual([read(0x82), read(0x88), read(0x90)], [0x770f, 0xc3fe, 0x7f24]);
    assert.equal(read(0xa0), 0xdead);
    assert.equal(io.cycles, 0);
});

test("two pulse duties, pan and independent side gains run on the master clock", () => {
    const { io, write, frames } = setup();
    write(0x80, 0x1273); // pulse 1 left x8, pulse 2 right x4
    write(0x62, 0x5080);
    write(0x68, 0x3040);
    write(0x64, 0x87e0); // one duty step per 512 clocks
    write(0x6a, 0x87e0);
    io.advance(4096);
    assert.deepEqual(frames.map(([l]) => l), [40, 40, 40, -40, -40, -40, -40, 40]);
    assert.deepEqual(frames.map(([, r]) => r), [12, -12, -12, -12, -12, -12, -12, 12]);
    write(0x82, 1);
    io.advance(512);
    assert.deepEqual(frames.at(-1).slice(0, 2), [20, 6]);
});

test("length, envelope and repeated sweep overflow follow the 512 Hz sequencer", () => {
    const { io, write, read, frames } = setup();
    write(0x80, 0x2277);
    write(0x68, 0x2980);
    write(0x6a, 0x8000);
    write(0x78, 0x103f); // one length tick
    write(0x7c, 0xc000);
    write(0x60, 0x11); // 1000 -> 1500, next 2250 overflows
    write(0x62, 0x4080);
    write(0x64, 0x8000 + 1000);
    io.advance(32767);
    assert.equal(read(0x84), 0x8b);
    io.advance(1);
    assert.equal(read(0x84), 0x83);
    io.advance(2 * 32768);
    assert.equal(read(0x84), 0x82);
    io.advance(5 * 32768);
    assert.equal(Math.abs(frames.at(-2)[0]), 16);
    assert.equal(Math.abs(frames.at(-1)[0]), 24);
    write(0x68, 0, 0xff00);
    assert.equal(read(0x84), 0x80);
});

test("wave samples are high nibble first, alternate banks and honor forced 75 percent volume", () => {
    const { io, write, read, frames } = setup();
    write(0x80, 0x4477);
    write(0x90, 0x1023); // bank 1
    write(0x70, 64);
    write(0x90, 0x7ef0); // bank 0
    write(0x70, 0xa0);
    assert.equal(read(0x90), 0x1023);
    write(0x72, 0x2000);
    write(0x74, 0x8780); // 1024 clocks per digit
    io.advance(33 * 1024);
    assert.deepEqual(frames.slice(0, 6).map(f => f[0]), [120, -120, -120, -8, -8, 104]);
    assert.deepEqual(frames.slice(-3).map(f => f[0]), [-88, -88, -72]);
    write(0x72, 0x8000);
    write(0x74, 0x8780);
    io.advance(512);
    assert.equal(frames.at(-1)[0], 88);
    write(0x70, 0);
    assert.equal(read(0x84), 128);
});

test("7-bit and 15-bit noise generators have distinct deterministic feedback sequences", () => {
    for (const [mode, first, second] of [[0, 15, 29], [8, 7, 13]]) {
        const { io, write, frames } = setup();
        write(0x80, 0x8877);
        write(0x78, 0x6000);
        write(0x7c, 0x8040 | mode); // one LFSR tick per sample
        io.advance(32 * 512);
        assert.deepEqual(frames.flatMap(([l], i) => l > 0 ? [i + 1] : []).slice(0, 2), [first, second]);
        const before = frames.slice(0, 32).map(f => f[0]);
        write(0x7c, 0x8040 | mode);
        io.advance(32 * 512);
        assert.deepEqual(frames.slice(32).map(f => f[0]), before);
    }
});

test("both timer selectors, signed FIFO ordering, coincident DAC edge, held byte and reset strobe", () => {
    const { io, write, read, frames } = setup();
    write(0x82, 0x520c); // timer 0 feeds A to L, timer 1 feeds B to R
    write(0xa0, 0xff80);
    write(0xa2, 0x7f01);
    write(0xa4, 0x4030);
    write(0x104, 0xfffe);
    write(0x106, 0x84); // cascaded, one B byte every two A bytes
    write(0x100, 0xfe02);
    write(0x102, 0x80);
    write(0x100, 0xfe00); // first tick 510+2, then every 512
    io.advance(5 * 512);
    assert.deepEqual(frames.map(f => f.slice(0, 2)), [
        [-512, 0], [-4, 192], [4, 192], [508, 256], [508, 256]
    ]);
    write(0x82, 0xda00, 0xff00);
    assert.equal(read(0x82), 0x520c);
    io.advance(512);
    assert.deepEqual(frames.at(-1).slice(0, 2), [0, 0]);
});

test("bias precision selects all four DAC rates and saturates after summing", () => {
    for (let i = 0; i < 4; i++) {
        const { io, write, frames } = setup();
        write(0x88, 0x020e | (i << 14));
        const clocks = 512 >> i;
        io.advance(clocks);
        assert.deepEqual(frames[0], [[14, 12, 8, 0][i], [14, 12, 8, 0][i], 32768 << i, clocks]);
        write(0x82, 0x330c);
        write(0xa0, 0x807f);
        write(0xa4, 0x807f);
        write(0x100, 65536 - clocks + 2);
        write(0x102, 128);
        io.advance(clocks * 2);
        assert.equal(frames[1][0], 512 - (2 << i));
        assert.equal(frames[2][1], -512);
    }
});

test("stereo fixture matches independent byte ramps and pinned native PCM digest through repeated DMA", () => {
    const actual = stereoProbe();
    const signed = x => (x << 24) >> 24;
    const expected = [[0, 0]];
    for (let i = 0; i < 64; i++) expected.push([signed(5 * i - 128) * 4, signed(127 - 3 * i) * 4]);
    assert.deepEqual(actual, expected);
    assert.equal(pcmHash(actual), "5d4d6aff55a63d63509e61d384555be40dcdff823741c40e7f3858fd5770bf7e");
});

test("DMA0 HBlank contention delays all four fixed-destination sound writes by eight clocks", () => {
    for (const video of [false, true]) {
        const { request, events, flags, done } = fifoRace(video);
        assert.equal(request, 1006);
        assert.equal(flags, 0x200);
        assert.equal(done, video ? 1024 : 1016);
        if (video) assert.deepEqual(events.splice(0, 2), [[1009, 0x05000000], [1012, 0x05000004]]);
        assert.deepEqual(events, [1009, 1011, 1013, 1015].map(t => [t + (video ? 8 : 0), base + 0xa0]));
    }
});

test("DMA2 can feed FIFO A, respects the low-water mark and disables after a nonrepeat transfer", () => {
    const bus = new Bus(new Uint8Array(8));
    bus.storeHalf(base + 0x84, 128);
    bus.storeHalf(base + 0x82, 0x300);
    for (let i = 0; i < 18; i++) bus.storeByte(base + 0xa0, i);
    bus.storeWord(base + 0xc8, 0x03000000);
    bus.storeWord(base + 0xcc, base + 0xa0);
    bus.storeWord(base + 0xd0, 0xb000ffff);
    bus.storeWord(base + 0x100, 0x0080ff80);
    bus.internalCycle(130);
    assert.equal(bus.serviceDma(), false);
    bus.internalCycle(128);
    assert.equal(bus.io.nextDma().index, 2);
    assert.equal(bus.serviceDma(), true);
    assert.equal(bus.loadHalf(base + 0xd2) & 0x8000, 0);
    bus.internalCycle(32 * 128);
    assert.equal(bus.serviceDma(), false);
});

test("the four-note check produces a repeatable panned signal and decays to silence", () => {
    const frames = [];
    const check = new SoundCheck((l, r) => frames.push([l, r]));
    for (let i = 0; i < 39; i++) assert.equal(check.step(), i < 38);
    assert.equal(frames.length, 21396);
    assert.deepEqual(frames[0], [66, 0]);
    assert.deepEqual(frames[3300], [-30, 66]);
    assert.ok(frames.slice(-512).every(([l, r]) => !l && !r));
    assert.equal(pcmHash(frames), "9bb17d60e79f6b4bdd3f2e9798ef5738daf67f3fe9356c75fb2730aa6c6c662c");
});

test("Orbit generates stereo independently of presentation, with stable video and clock phase", () => {
    let count = 0, last = 0, stereo = false;
    const live = new Orbit((l, r, rate, cycle) => {
        count++;
        assert.equal(rate, 32768);
        assert.equal(cycle, last + 512);
        last = cycle;
        stereo ||= l !== r;
    });
    const silent = new Orbit();
    for (let i = 0; i < 20; i++) {
        const keys = i < 10 ? 256 : 512;
        assert.deepEqual(live.step(keys), silent.step(keys));
    }
    assert.ok(stereo);
    assert.equal(count, Math.floor(280896 * 20 / 512));
});

test("disabling the sound sink for a span never alters subsequent samples", () => {
    const reference = setup(), muted = setup();
    for (const { write } of [reference, muted]) {
        write(0x80, 0x8877);
        write(0x78, 0xf200);
        write(0x7c, 0x8042);
    }
    const listen = muted.io.sound.onSample;
    muted.io.sound.onSample = undefined;
    muted.io.advance(123456);
    muted.io.sound.onSample = listen;
    muted.io.advance(10000);
    reference.io.advance(133456);
    assert.deepEqual(muted.frames, reference.frames.filter(f => f[3] > 123456));
});
