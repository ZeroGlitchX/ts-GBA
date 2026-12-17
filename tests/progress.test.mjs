import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Machine } from "../dist/machine.js";
import { saveState, loadState, saveBattery, loadBattery } from "../dist/state.js";
import { DirectServices } from "../dist/firmware.js";
import { fixture } from "./fixture.mjs";
import { scene, input } from "./scene.mjs";

const game = tag => new Machine(Buffer.concat([fixture(), Buffer.from(tag)]));
const base = 0x0e000000, ram = 0x02000000, serial = 0x0dffff00;

function dma(bus, source, dest, length, units) {
    bus.storeWord(0x040000d4, source);
    bus.storeWord(0x040000d8, dest);
    bus.storeWord(0x040000dc, 0x80000000 | length);
    bus.serviceDma(units);
}

function recover(m, length) {
    const raw = m.backup.export();
    const saved = saveBattery(m);
    const restored = m.fresh();
    loadBattery(restored, saved);
    assert.equal(raw.length, length);
    assert.deepEqual(raw, restored.backup.export());
    const imported = m.fresh();
    imported.backup.import(raw);
    assert.deepEqual(saveBattery(imported), saved);
    saved[80] ^= 1;
    assert.throws(() => loadBattery(restored, saved), /checksum/);
    assert.throws(() => restored.backup.import(raw.subarray(1)), /size/);
    assert.deepEqual(raw, restored.backup.export());
}

test("cartridge identity ignores path and surrounding bytes, covers payload, and isolates battery records", () => {
    const rom = scene();
    const view = Buffer.concat([Buffer.alloc(8), rom]).subarray(8);
    const m = new Machine(view);
    assert.equal(m.identity, createHash("sha256").update(rom).digest("hex"));
    m.cpu.bus.storeByte(base, 42);
    recover(m, 32768);
    const other = Buffer.from(rom);
    other[0x401] ^= 1;
    const wrong = new Machine(other);
    assert.throws(() => loadBattery(wrong, saveBattery(m)), /another game/);
    assert.equal(wrong.sram[0], 255);
});

for (const [tag, size, device] of [["FLASH_V121", 65536, 0x1c], ["FLASH512_V130", 65536, 0x1c],
    ["FLASH1M_V102", 131072, 9]]) {
    test(tag + " unlock, ID, program, banks, sector and chip erase, export and recovery", () => {
        const m = game(tag), bus = m.cpu.bus;
        const put = (address, value) => bus.storeByte(base + address, value);
        const get = address => bus.loadByte(base + address);
        function unlock() { put(0x5555, 0xaa); put(0x2aaa, 0x55); }
        function command(op) { unlock(); put(0x5555, op); }
        function program(address, value) { command(0xa0); put(address, value); }
        function bank(n) { command(0xb0); put(0, n); }
        put(0x5555, 0xa0);
        put(0x3100, 1);
        assert.equal(get(0x3100), 255);
        command(0x90);
        assert.deepEqual([get(0), get(1)], [0xc2, device]);
        command(0xf0);
        program(0x3100, 0xf0);
        program(0x3100, 0x77);
        assert.equal(get(0x3100), 0x70);
        bank(1);
        assert.equal(get(0x3100), size === 131072 ? 255 : 0x70);
        program(0x3101, 4);
        program(0x4100, 5);
        recover(m, size);
        command(0x80);
        unlock();
        put(0x3000, 0x30);
        assert.equal(get(0x3101), 255);
        assert.equal(get(0x4100), 5);
        bank(0);
        assert.equal(get(0x3100), size === 131072 ? 0x70 : 255);
        command(0x80);
        command(0x10);
        assert.ok(m.backup.data.every(v => v === 255));
    });
}

const bits = (n, length) => Array.from({length}, (_, i) => n >> (length - 1 - i) & 1);
for (const width of [6, 14]) {
    test("DMA3 EEPROM " + width + "-bit address, mid-command restore, busy polling and streamed readback", () => {
        const m = game("EEPROM_V122"), bus = m.cpu.bus;
        const size = width === 6 ? 512 : 8192;
        const address = bits(size / 8 - 1, width);
        const payload = [23, 45, 67, 89, 123, 145, 167, 189];
        const data = payload.flatMap(v => bits(v, 8));
        const write = [1, 0, ...address, ...data, 0];
        write.forEach((bit, i) => bus.storeHalf(ram + 2 * i, bit));
        dma(bus, ram, serial, write.length, 29);
        assert.equal(m.backup.size, 0);
        const resumed = loadState(m, saveState(m));
        for (const machine of [m, resumed]) {
            const b = machine.cpu.bus;
            b.serviceDma();
            assert.equal(machine.backup.size, size);
            assert.equal(b.loadHalf(serial), 0);
            b.internalCycle(110000);
            assert.equal(b.loadHalf(serial), 1);
            assert.deepEqual([...machine.backup.export().slice(-8)], payload);
            const read = [1, 1, ...address, 0];
            read.forEach((bit, i) => b.storeHalf(ram + 2 * i, bit));
            dma(b, ram, serial, read.length);
            dma(b, serial, ram, 68);
            assert.deepEqual(Array.from({ length: 68 }, (_, i) => b.loadHalf(ram + i * 2)), [0, 0, 0, 0, ...data]);
        }
        assert.deepEqual(saveState(resumed), saveState(m));
        recover(m, size);
    });
}

test("large EEPROM images decode only the high 256 bytes of the final ROM window", () => {
    const rom = Buffer.alloc(0x1000002);
    fixture().copy(rom);
    rom.write("EEPROM_V124", 0xd0);
    rom.writeUInt16LE(0x9876, 0x1000000);
    const { bus } = new Machine(rom).cpu;
    assert.equal(bus.loadHalf(0x0d000000), 0x9876);
    assert.equal(bus.loadHalf(serial), 1);
});

test("GPIO data, direction and read enable on a rumble board", () => {
    const image = scene();
    image.write("V49E", 0xac);
    image[0xbd] = -image.subarray(0xa0, 0xbd).reduce((a, b) => a + b, 0x19);
    const m = new Machine(image), bus = m.cpu.bus;
    bus.storeHalf(0x080000c6, 8);
    bus.storeHalf(0x080000c4, 15);
    assert.equal(bus.rumble, true);
    assert.equal(bus.loadHalf(0x080000c4), image.readUInt16LE(0xc4));
    bus.storeHalf(0x080000c8, 1);
    assert.equal(bus.loadHalf(0x080000c4), 8);
    assert.equal(loadState(m, saveState(m)).cpu.bus.rumble, true);
    bus.storeHalf(0x080000c4, 0);
    assert.equal(bus.rumble, false);
});

test("mid-DMA resume matches 600 native frames, audio samples and complete hardware state", () => {
    const m = new Machine(scene());
    const bus = m.cpu.bus;
    while (!bus.io.nextDma()) m.cpu.step();
    bus.serviceDma(321);
    assert.equal(bus.io.nextDma().remaining, 0x5000 - 321);
    const resumed = loadState(m, saveState(m));
    const streams = [m, resumed].map(machine => {
        const audio = createHash("sha256");
        const sample = Buffer.alloc(4);
        machine.output = (l, r) => {
            sample.writeInt16LE(l);
            sample.writeInt16LE(r, 2);
            audio.update(sample);
        };
        return audio;
    });
    for (let i = 1; i <= 600; i++) assert.deepEqual(resumed.step(input(i)), m.step(input(i)));
    assert.deepEqual(streams[0].digest(), streams[1].digest());
    assert.deepEqual(saveState(resumed), saveState(m));
});

test("bad lengths, versions, hashes, game, clock fields and firmware never change the live machine", () => {
    const cart = scene(), m = new Machine(cart);
    m.step(8);
    const state = saveState(m);
    const corrupt = state.slice();
    corrupt[0x888] ^= 1;
    assert.throws(() => loadState(m, corrupt), /checksum/);
    assert.throws(() => loadState(m, state.subarray(1)), /length/);
    const version = state.slice();
    version[4]++;
    assert.throws(() => loadState(m, version), /version/);
    const invalid = state.slice();
    new DataView(invalid.buffer).setFloat64(80, 1, true);
    invalid.set(createHash("sha256").update(invalid.subarray(0, -32)).digest(), invalid.length - 32);
    assert.throws(() => loadState(m, invalid), /hardware/);
    const changed = Buffer.from(cart);
    changed[0x501]++;
    assert.throws(() => loadState(m, saveState(new Machine(changed))), /another game/);
    const bios = new Uint8Array(16384);
    const reset = new Machine(cart, cart.length, bios);
    const other = new Machine(cart, cart.length, bios.slice().fill(1));
    assert.throws(() => loadState(reset, saveState(other)), /firmware/);
    assert.throws(() => loadState(m, saveState(reset)));
    assert.deepEqual(saveState(loadState(reset, saveState(reset))), saveState(reset));
    assert.deepEqual(saveState(m), state);
});

test("direct reset preserves stacks, affine calls use signed fixed point and Huffman and delta data decode", () => {
    const bus = new Machine(fixture()).cpu.bus, service = new DirectServices();
    const call = (id, ...args) => service.invoke(id, new Uint32Array(args), bus, 0);
    bus.storeWord(0x03000000, 17);
    bus.storeWord(0x03007e00, 21);
    call(1, 0xfe);
    assert.equal(bus.loadWord(0x03000000), 0);
    assert.equal(bus.loadWord(0x03007e00), 21);
    bus.storeWord(ram, 2560);
    bus.storeWord(ram + 4, 5120);
    bus.storeWord(ram + 8, 0x00040003);
    bus.storeWord(ram + 12, 0x02000100);
    bus.storeHalf(ram + 16, 0x4000);
    const dst = ram + 128;
    call(14, ram, dst, 1);
    assert.deepEqual([0, 2, 4, 6].map(i => bus.loadSignedHalf(dst + i)), [0, -256, 512, 0]);
    assert.equal(bus.loadWord(dst + 8), 3584);
    assert.equal(bus.loadWord(dst + 12), 3584);
    call(15, ram + 12, dst, 1, 8);
    assert.equal(bus.loadSignedHalf(dst + 8), -256);
    bus.storeWord(ram, 0x428);
    bus.storeWord(ram + 4, 0x0201c001);
    bus.storeWord(ram + 8, 0x60000000);
    call(19, ram, dst);
    assert.equal(bus.loadWord(dst), 0x01020201);
    bus.storeWord(ram, 0x482);
    bus.storeWord(ram + 4, 0xffff0008);
    call(24, ram, dst);
    assert.equal(bus.loadWord(dst), 0x00070008);
});

test("VBlankIntrWait survives a nested HBlank and a state restore inside the inner IRQ", () => {
    const cart = Buffer.concat([fixture("NESTED IRQ"), Buffer.alloc(128)]);
    const code = [
        0xef050000, 0xe3a0902a, 0xeafffffe, // VBlankIntrWait, MOV r9,#42, loop
        // The direct IRQ vector supplies r0 = 04000000. The outer handler
        // enables HBlank, then waits in System mode for the nested handler.
        0xe3140001, 0x1a00000e,             // TST r4,#1 and BNE inner
        0xe3a04001,                         // MOV r4,#1
        0xe3a01803, 0xe3811002, 0xe5801200, // clear both flags and select HBlank
        0xe14f5000, 0xe1a0600e,             // save SPSR_irq and LR_irq
        0xe321f01f,                         // MSR CPSR_c,#System
        0xe3580002, 0x1afffffd,             // wait for r8 = 2
        0xe3a07001,                         // outer handler continued
        0xe321f092, 0xe16ff005, 0xe1a0e006, // restore IRQ mode, SPSR and LR
        0xe5004008, 0xe12fff1e,             // set BIOS flag at 03007FF8 and BX lr
        0xe3a01802, 0xe5801200,             // inner: acknowledge HBlank, disable IE
        0xe3a08002, 0xe12fff1e              // MOV r8,#2 and BX lr
    ];
    code.forEach((word, i) => cart.writeUInt32LE(word, 0xc0 + 4 * i));
    const m = new Machine(cart);
    const { cpu } = m;
    cpu.bus.storeWord(0x03007ffc, 0x080000cc);
    cpu.bus.storeHalf(0x04000004, 0x18);
    cpu.bus.storeHalf(0x04000200, 1);
    for (let i = 0; i < 2000 && !cpu.registers[8]; i++) cpu.step();
    assert.equal(cpu.registers[8], 2);
    assert.equal(cpu.cpsr & 31, 0x12);
    const restored = loadState(m, saveState(m));
    for (const { cpu } of [m, restored]) {
        for (let i = 0; i < 50 && !cpu.registers[9]; i++) cpu.step();
        assert.equal(cpu.registers[7], 1, "outer handler must finish before resuming the wait");
        assert.equal(cpu.registers[9], 42);
        assert.equal(cpu.bus.peekIwramWord(0x7ff8), 0);
        assert.equal(cpu.bus.io.halted, false);
    }
    assert.deepEqual(saveState(restored), saveState(m));
});

test("an RC1 direct-entry slot upgrades without changing cartridge data", () => {
    const m = new Machine(scene());
    m.step(0);
    m.step(8);
    const slot = saveState(m);
    assert.equal(slot[4], 2);
    // Reconstruct the v1 record. Seven scalars precede the new IRQ depth.
    const offset = 80 + 7 * 8;
    const legacy = new Uint8Array(slot.length - 8);
    legacy.set(slot.subarray(0, offset));
    legacy.set(slot.subarray(offset + 8), offset);
    legacy[4] = 1;
    new DataView(legacy.buffer).setUint32(8, legacy.length, true);
    legacy.set(createHash("sha256").update(legacy.subarray(0, -32)).digest(), legacy.length - 32);
    // Captured from the same generated scene on 7523c97, little-endian host.
    if (legacy[6] === 1) assert.equal(createHash("sha256").update(legacy).digest("hex"),
        "d95394c780990cce16b4b34c5127386ee32d1432abecc09a23afbcdde31eb526");
    const restored = loadState(m, legacy);
    assert.deepEqual(saveState(restored), slot);
    assert.deepEqual(saveBattery(restored), saveBattery(m));
    assert.equal(saveBattery(restored)[4], 1);
});
