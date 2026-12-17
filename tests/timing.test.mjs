import { test } from "node:test";
import assert from "node:assert/strict";
import { Bus } from "../dist/bus.js";
import { Arm7tdmi } from "../dist/cpu.js";
import { program, traceDma, traceInterrupt } from "./timingFixture.mjs";

const io = 0x04000000, ram = 0x03000000, rom = 0x08000000;
const fresh = () => new Bus(program(0x12345678, 0xface80ff));

test("generated timer program sleeps, takes IRQ, acknowledges IF and resumes once", () => {
    const trace = traceInterrupt();
    const edge = trace.find(s => s.flags);
    assert.deepEqual(trace.filter(s => s.halt).map(s => [s.cycle, s.pc, s.flags]),
        [[108, rom + 40, 0], [230, rom + 40, 8]]);
    assert.equal(edge.cycle, 230);
    assert.deepEqual(trace.filter(s => s.pc === 0x18).map(s => [s.mode, s.cycle]), [[0x12, 240]]);
    assert.equal(trace.find(s => s.pc === rom + 0x30).flags, 8);
    assert.equal(trace.find(s => s.pc === rom + 0x40).flags, 0);
    assert.deepEqual(trace.at(-1), { cycle: 350, pc: rom + 44, mode: 31, halt: false, flags: 0, result: 42 });
});

test("DMA3 owns the bus before a waiting ARM fetch, first WAITCNT difference is clock 20", () => {
    const slow = traceDma(0), fast = traceDma(8);
    for (const t of [slow, fast]) {
        assert.equal(t.word, 0x1234abcd);
        assert.equal(t.executed, 1);
        assert.deepEqual(t.events.map(e => e.kind), ["dma-start", "dma-read", "dma-write",
            "dma-read", "dma-write", "fetch", "fetch"]);
        assert.deepEqual(t.events.slice(1).map(e => e.address), [rom + 12, ram, rom + 14, ram + 2, rom + 8, rom + 10]);
        assert.equal(t.events[1].cycle, 20);
    }
    assert.deepEqual(slow.events.map(e => e.clocks), [2, 5, 1, 3, 1, 5, 3]);
    assert.deepEqual(fast.events.map(e => e.clocks), [2, 3, 1, 3, 1, 3, 3]);
    assert.deepEqual([slow.cycles, fast.cycles], [38, 34]);
});

test("all ROM windows share contents and have independent first and second waits", () => {
    const bus = fresh();
    const cost = address => {
        const before = bus.cycles;
        assert.equal(bus.loadWord(address), 0x12345678);
        return bus.cycles - before;
    };
    const windows = [rom, 0x0a000000, 0x0c000000];
    assert.deepEqual(windows.map(cost), [8, 10, 14]);
    bus.storeHalf(io + 0x204, (5 << 2) | (6 << 5) | (7 << 8));
    assert.deepEqual(windows.map(cost), [6, 5, 11]);
});

test("prefetch uses idle clocks, partial fills, eight halfword capacity and branch flush", () => {
    const bus = fresh();
    const fetch = (offset, seq) => {
        const before = bus.cycles;
        bus.fetch(rom + offset, true, seq);
        return bus.cycles - before;
    };
    bus.storeHalf(io + 0x204, 0x4000);
    assert.equal(fetch(0, false), 5);
    bus.internalCycle(1);
    assert.equal(fetch(2, true), 2);
    bus.internalCycle(100);
    for (let i = 0; i < 12; i++) assert.equal(fetch(4 + 2 * i, true), 1);
    assert.equal(fetch(28, true), 3);
    bus.internalCycle(8);
    assert.equal(fetch(30, false), 5);
    bus.internalCycle(8);
    bus.loadHalf(rom);
    assert.equal(fetch(32, true), 3);
    bus.internalCycle(8);
    bus.storeHalf(io + 0x204, 0);
    assert.equal(fetch(34, true), 3);
});

test("EWRAM data cycles fill the CPU's next Game Pak fetch", () => {
    const cpu = Arm7tdmi.directEntry(program(0xe5901000, 0xe1a00000));
    cpu.registers[0] = 0x02000000;
    cpu.bus.storeHalf(io + 0x204, 0x4000);
    cpu.step();
    const before = cpu.bus.cycles;
    cpu.step();
    assert.equal(cpu.bus.cycles - before, 2);
});

test("LCD flags, comparison and interrupt requests at line and frame boundaries", () => {
    const bus = fresh();
    bus.storeHalf(io + 4, 0xa038); // LYC = 160, enable three IRQs
    const advanceTo = clock => bus.internalCycle(clock - bus.cycles);
    advanceTo(1005);
    assert.equal(bus.io.flags, 0);
    advanceTo(1006);
    assert.equal(bus.io.flags, 2);
    assert.equal(bus.loadHalf(io + 4) & 7, 2);
    advanceTo(1232);
    assert.equal(bus.loadHalf(io + 6), 1);
    assert.equal(bus.loadHalf(io + 4) & 7, 0);
    advanceTo(197120);
    assert.equal(bus.io.flags, 7);
    assert.equal(bus.loadWord(io + 4), 0x00a0a03d);
    bus.storeByte(io + 0x202, 5);
    assert.equal(bus.io.flags, 2);
    advanceTo(227 * 1232);
    assert.equal(bus.loadHalf(io + 4) & 1, 0);
    advanceTo(280896);
    assert.equal(bus.io.line, 0);
});

test("timer reloads, cascade chain and prescaler advance independently of CPU execution", () => {
    const bus = fresh();
    bus.storeWord(io + 0x10c, 0x00c4ffff);
    bus.storeWord(io + 0x108, 0x00c4ffff);
    bus.storeWord(io + 0x104, 0x00c4fffe);
    bus.storeWord(io + 0x100, 0x00c1ffff);
    bus.internalCycle(65);
    assert.equal(bus.io.flags, 0);
    bus.internalCycle();
    assert.equal(bus.io.flags, 8);
    bus.internalCycle(64);
    assert.equal(bus.io.flags, 0x78);
    assert.equal(bus.loadHalf(io + 0x104), 0xfffe);
    bus.storeHalf(io + 0x100, 0x7fff);
    assert.equal(bus.loadHalf(io + 0x100), 0xffff);
    bus.internalCycle(64);
    assert.equal(bus.loadHalf(io + 0x100), 0x7fff);
});

test("KEYINPUT polarity, AND and OR IRQ requests, HALT wake while IME is zero", () => {
    const cpu = Arm7tdmi.directEntry(program(0xef020000, 0xe3a0002a));
    const { bus } = cpu;
    bus.storeHalf(io + 0x200, 0x1000);
    bus.storeHalf(io + 0x132, 0xc003);
    cpu.step();
    bus.io.setKeys(1);
    assert.equal(bus.io.wake, false);
    assert.equal(bus.loadHalf(io + 0x130), 0x3fe);
    cpu.step();
    assert.equal(cpu.address, rom + 4);
    bus.io.setKeys(3);
    assert.equal(bus.io.irq, false);
    assert.equal(bus.io.wake, true);
    cpu.step();
    assert.equal(cpu.registers[0], 42);
    bus.storeByte(io + 0x203, 0x10);
    assert.equal(bus.io.wake, false);
    bus.io.setKeys(0);
    bus.storeHalf(io + 0x132, 0x4003);
    bus.io.setKeys(2);
    assert.equal(bus.io.wake, true);
});

test("HBlank DMA repeat reloads destination, advances source and skips VBlank lines", () => {
    const bus = fresh();
    bus.storeWord(ram, 0x22221111);
    bus.storeWord(io + 0xb0, ram);
    bus.storeWord(io + 0xb4, ram + 8);
    bus.storeWord(io + 0xb8, 0xe2600001);
    bus.internalCycle(1006 - bus.cycles);
    assert.equal(bus.serviceDma(), true);
    assert.equal(bus.peekIwramWord(8), 0x1111);
    assert.equal(bus.io.flags, 0x100);
    bus.internalCycle(1232);
    bus.serviceDma();
    assert.equal(bus.peekIwramWord(8), 0x2222);
    bus.storeHalf(io + 0xba, 0);
    bus.internalCycle(197120 - bus.cycles);
    bus.storeHalf(io + 0xba, 0xa260);
    bus.internalCycle(1006);
    assert.equal(bus.serviceDma(), false);
});

test("VBlank launches DMA channels in priority order, word decrement and completion IRQ", () => {
    const bus = fresh();
    bus.storeWord(ram, 123);
    bus.storeWord(ram + 4, 456);
    // Channel 1 copies the result of channel 0.
    bus.storeWord(io + 0xbc, ram + 8);
    bus.storeWord(io + 0xc0, ram + 16);
    bus.storeWord(io + 0xc4, 0xd4000002);
    bus.storeWord(io + 0xb0, ram + 4);
    bus.storeWord(io + 0xb4, ram + 8);
    bus.storeWord(io + 0xb8, 0xd4800002);
    assert.equal(bus.serviceDma(), false);
    bus.internalCycle(197120 - bus.cycles);
    bus.serviceDma();
    assert.equal(bus.peekIwramWord(16), 456);
    assert.equal(bus.peekIwramWord(20), 123);
    assert.equal(bus.io.flags, 0x300);
    assert.equal(bus.loadHalf(io + 0xba) & 0x8000, 0);
});

test("a higher priority HBlank DMA pauses an immediate burst between units", () => {
    const reads = [];
    const bus = new Bus(program(0), e => {
        if (e.kind === "dma-read") reads.push([e.address, e.sequential]);
    });
    bus.storeWord(io + 0xb0, ram + 0x40);
    bus.storeWord(io + 0xb4, ram + 0x80);
    bus.storeWord(io + 0xb8, 0xa0000001);
    bus.storeWord(io + 0xd4, ram);
    bus.storeWord(io + 0xd8, ram + 0x20);
    bus.internalCycle(1001 - bus.cycles);
    bus.storeWord(io + 0xdc, 0x80000003); // first write ends at clock 1006
    bus.serviceDma();
    assert.deepEqual(reads, [[ram, false], [ram + 0x40, false], [ram + 2, false], [ram + 4, true]]);
});

test("Thumb VBlankIntrWait clears stale BIOS flags and returns from ARM IRQ in Thumb state", () => {
    const cpu = Arm7tdmi.directEntry(program(
        0xe28f1001, 0xe12fff11, // switch to Thumb
        0x242adf05, // SWI VBlankIntrWait and MOVS r4,#42
        0xe7fee7fe,
        0xe3a01001, // ARM handler sets the BIOS interrupt check
        0xe5001008, // STR r1, [r0,#-8]
        0xe3811801, // ORR r1,r1,#0x10000
        0xe5801200, // acknowledge VBlank while keeping IE
        0xe12fff1e));
    const { bus } = cpu;
    bus.storeWord(ram + 0x7ffc, rom + 16);
    bus.storeWord(ram + 0x7ff8, 1);
    bus.storeHalf(io + 4, 8);
    bus.storeHalf(io + 0x200, 1);
    cpu.step();
    cpu.step();
    cpu.step();
    assert.equal(bus.io.halted, true);
    assert.equal(bus.peekIwramWord(0x7ff8), 0);
    for (let i = 0; i < 400 && !cpu.registers[4]; i++) cpu.step();
    assert.equal(cpu.registers[4], 42);
    assert.equal(cpu.thumb, true);
    assert.equal(cpu.address, rom + 12);
    assert.equal(cpu.registers[13], ram + 0x7f00);
    assert.equal(bus.io.flags, 0);
    assert.equal(bus.peekIwramWord(0x7ff8), 0);
    assert.equal(bus.io.line, 160);
});
