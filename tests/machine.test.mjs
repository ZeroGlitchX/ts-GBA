import { test } from "node:test";
import assert from "node:assert/strict";
import { Machine } from "../dist/machine.js";
import { Bus } from "../dist/bus.js";
import { DirectServices } from "../dist/firmware.js";
import { frameClocks } from "../dist/video.js";
import { fixture } from "./fixture.mjs";
import { scene } from "./scene.mjs";
import { frameHash } from "../scripts/frameHash.mjs";

test("insertion requires a complete read, in-range entry and valid complement", () => {
    const bytes = fixture();
    assert.throws(() => new Machine(bytes, 257), /Incomplete/);
    const headerOnly = bytes.subarray(0, 192);
    headerOnly.writeUInt32LE(0xeafffffe); // In range, but there is no payload.
    assert.throws(() => new Machine(headerOnly), /payload/);
    bytes.writeUInt32LE(0xea00003e);
    assert.throws(() => new Machine(bytes), /branch/);
    bytes.writeUInt32LE(0xea00002e);
    bytes[0xb2] = 0;
    assert.throws(() => new Machine(bytes), /complement/);
    bytes[0xbd] += 0x96;
    assert.equal(new Machine(bytes).info.fixed, false);
});

test("only unambiguous SRAM markers allocate session memory", () => {
    for (const [tag, device] of [
        ["SRAM_F_V103", "SRAM"], ["SRAM_V111", "SRAM"], ["FLASH_V120", "Flash"],
        ["FLASH512_V130", "Flash"], ["FLASH1M_V103", "Flash"], ["EEPROM_V122", "EEPROM"],
        ["SRAM_V111 EEPROM_V121", "Unknown"], ["SRAM_V00", "Unknown"], ["", "Unknown"]
    ]) {
        const m = new Machine(Buffer.concat([fixture(), Buffer.alloc(65536), Buffer.from(tag)]));
        assert.equal(m.info.backup, device);
        if (device === "SRAM") {
            assert.equal(m.sram.length, 32768);
            assert.ok(m.sram.every(value => value === 255));
        } else assert.equal(m.sram, undefined);
    }
});

test("Contra uses passwords only when the cartridge has no save markers", () => {
    for (const code of ["AAWP", "AAWE", "AAWJ"]) {
        const m = new Machine(fixture("PASSWORD", code));
        assert.equal(m.info.backup, "Password");
        assert.equal(m.info.capacity, 0);
        assert.equal(m.backup, undefined);
    }
    const withTag = tag => new Machine(Buffer.concat([fixture("TEST", "AAWP"), Buffer.from(tag)]));
    assert.equal(withTag("SRAM_V111").backup.kind, "SRAM");
    assert.equal(withTag("SRAM_V111 FLASH_V120").info.backup, "Unknown");
    assert.equal(new Machine(fixture("CONTRAADVANC", "AAWX")).info.backup, "Unknown");
});

test("SRAM mirrors repeat one bus byte and charge one WAITCNT transfer", () => {
    const events = [];
    const sram = new Uint8Array(32768);
    const bus = new Bus(fixture(), e => events.push(e), undefined, sram);
    const base = 0x0e000000;
    bus.storeWord(base + 2, 0xaabbccdd);
    assert.deepEqual([...sram.slice(0, 4)], [0, 0, 0xbb, 0]);
    assert.equal(bus.loadWord(base + 0x8002), 0xbbbbbbbb);
    bus.storeHalf(base + 1, 0xddee);
    assert.equal(bus.loadHalf(0x0f000001), 0xdddd);
    assert.equal(bus.loadByte(0x0fffff01), 0);
    assert.ok(events.every(e => e.width === 8 && e.clocks === 5 && !e.sequential));
    bus.storeHalf(0x04000204, 2);
    bus.storeByte(0x0fffffff, 42);
    assert.equal(bus.loadByte(base + 32767), 42);
    assert.equal(events.at(-1).clocks, 3);
    assert.throws(() => new Bus(fixture(), undefined, undefined, sram.subarray(1)), /32 KiB/);
});

test("DMA3 cannot write SRAM through the Game Pak bus", () => {
    const sram = new Uint8Array(32768).fill(255);
    const bus = new Bus(fixture(), undefined, undefined, sram);
    bus.storeWord(0x03000000, 0x12345678);
    bus.storeWord(0x040000d4, 0x03000000);
    bus.storeWord(0x040000d8, 0x0e000000);
    bus.storeWord(0x040000dc, 0x84000001);
    assert.ok(bus.serviceDma());
    assert.equal(sram[0], 255);
});

test("ARM display program latches Start at VBlank, persists night on reset and accepts B", () => {
    const cart = scene();
    const m = new Machine(cart);
    let samples = 0;
    m.output = (l, r) => { if (l && r) samples++; };
    m.step(0);
    const day = frameHash(m.step(0));
    assert.equal(day, "47f95e45b52206ebb71d24c7243f2dbd1135860b6914cbd471277efbd3a565e2");
    assert.equal(frameHash(m.step(8)), day);
    const night = frameHash(m.step(0));
    assert.equal(night, "617c86aa7ef047b905f6f5f955c7ea04ac07db5ebf042290545b4865fd7b8511");
    assert.equal(m.sram[0], 16);
    const first = samples;
    assert.ok(first > 0);
    m.reset();
    m.step(0);
    assert.equal(frameHash(m.step(0)), night);
    assert.ok(samples > first);
    m.step(2);
    assert.equal(frameHash(m.step(0)), day);
    assert.equal(m.cpu.bus.cycles, frameClocks * 4);
    assert.equal(new Machine(cart).sram[0], 255);
});

test("a branch that crosses a frame boundary never accumulates drift", () => {
    const machine = new Machine(fixture());
    for (let i = 1; i <= 20; i++) {
        machine.step(0);
        const excess = machine.cpu.bus.cycles - i * frameClocks;
        assert.ok(excess >= 0 && excess < 32);
    }
});

function decompress(id, compressed) {
    const bus = new Bus(fixture());
    const source = 0x02000000, destination = id === 0x12 || id === 0x15 ? 0x06000000 : 0x03000000;
    compressed.forEach((value, i) => bus.storeByte(source + i, value));
    new DirectServices().invoke(id, new Uint32Array([source, destination]), bus, 0);
    return Array.from({ length: 8 }, (_, i) => bus.loadByte(destination + i));
}

test("direct LZ77 and run-length calls copy literals, overlaps and runs into RAM and VRAM", () => {
    for (const id of [0x11, 0x12]) {
        assert.deepEqual(decompress(id, [0x10, 8, 0, 0, 0x20, 1, 2, 0x30, 1]), [1, 2, 1, 2, 1, 2, 1, 2]);
        assert.deepEqual(decompress(id, [0x10, 7, 0, 0, 0x40, 3, 0x30, 0]), [3, 3, 3, 3, 3, 3, 3, 0]);
    }
    for (const id of [0x14, 0x15]) {
        assert.deepEqual(decompress(id, [0x30, 8, 0, 0, 2, 1, 2, 3, 0x82, 9]), [1, 2, 3, 9, 9, 9, 9, 9]);
    }
    assert.throws(() => decompress(0x11, [0x10, 8, 0, 0, 0x80, 0, 1]), /distance/);
    assert.throws(() => decompress(0x14, [0x30, 0, 0, 5]), /Invalid compressed/);
    assert.throws(() => decompress(0x11, [0x30, 1, 0, 0]), /Invalid compressed/);
});

test("MidiKey2Freq reads the wave base frequency and honors fine pitch", () => {
    const bus = new Bus(fixture());
    bus.storeWord(0x03000004, 0x1000000);
    for (const [key, fine, expected] of [[60, 0, 16384], [72, 0, 32768], [60, 128, 16864]]) {
        const r = new Uint32Array([0x03000000, key, fine]);
        new DirectServices().invoke(0x1f, r, bus, 0);
        assert.equal(r[0], expected);
    }
});

test("a disconnected parallel save bus reads FF on both mirrors, independent of the opcode latch", () => {
    for (const tag of ["", "EEPROM_V122"]) {
        const machine = new Machine(Buffer.concat([fixture(), Buffer.from(tag)]));
        const bus = machine.cpu.bus;
        for (const address of [0x0e000000, 0x0f000000]) {
            bus.storeByte(address, 0x42);
            assert.equal(bus.loadByte(address), 0xff);
            assert.equal(bus.loadHalf(address + 1), 0xffff);
            assert.equal(bus.loadWord(address), 0xffffffff);
        }
        assert.equal(machine.backup?.revision ?? 0, 0);
        assert.equal(bus.loadWord(0x01000000), 0); // ordinary unmapped memory still sees the last fetch
    }
});
