import { test } from "node:test";
import assert from "node:assert/strict";
import { Arm7tdmi } from "../dist/cpu.js";
import { Bus } from "../dist/bus.js";
import { program } from "./timingFixture.mjs";

const rom = 0x08000000, ram = 0x03000000;
const arm = (...ops) => Arm7tdmi.directEntry(program(...ops));
function steps(cpu, count) {
    for (let i = 0; i < count; i++) cpu.step();
}

test("single load rotations, signed odd halfword, aligned stores and unrotated multiple transfers", () => {
    const bus = new Bus(program(0));
    bus.storeWord(ram + 3, 0x80ff7f01);
    assert.deepEqual([0, 1, 2, 3].map(n => bus.loadWord(ram + n)),
        [0x80ff7f01, 0x0180ff7f, 0x7f0180ff, 0xff7f0180]);
    assert.equal(bus.loadMultiple(ram + 3, false), 0x80ff7f01);
    assert.equal(bus.loadHalf(ram + 3), 0xff000080);
    assert.equal(bus.loadSignedHalf(ram + 3), -128);
    assert.equal(bus.loadSignedHalf(ram + 2), -32513);
    bus.storeHalf(ram + 1, 0x1234);
    assert.equal(bus.peekIwramWord(0), 0x80ff1234);
});

test("video byte stores replicate on BG and palette, ignore OBJ and OAM, respect mirrors", () => {
    const bus = new Bus(program(0));
    bus.storeByte(0x05000401, 0x34);
    assert.equal(bus.loadHalf(0x05000000), 0x3434);
    bus.storeByte(0x06020001, 0x67);
    assert.equal(bus.loadHalf(0x06000000), 0x6767);
    bus.storeByte(0x06018000, 0xee);
    assert.equal(bus.loadHalf(0x06010000), 0);
    bus.storeHalf(0x04000000, 3);
    bus.storeByte(0x06018000, 0x55);
    assert.equal(bus.loadHalf(0x06010000), 0x5555);
    bus.storeHalf(0x07000000, 0xaabb);
    bus.storeByte(0x07000401, 0);
    assert.equal(bus.loadHalf(0x07000000), 0xaabb);
});

test("unmapped reads use the concurrent ARM or Thumb fetch and select byte lanes", () => {
    const cpu = arm(0xe5901000, 0xe1a00000, 0x12345678);
    cpu.registers[0] = 0x10000001;
    cpu.step();
    assert.equal(cpu.registers[1], 0x78123456);
    const { bus } = cpu;
    bus.fetch(rom + 8, true, false);
    assert.equal(bus.loadWord(0x01000000), 0x56785678);
    assert.equal(bus.loadByte(0x01000003), 0x56);
    bus.storeWord(ram, 0xaabbccdd);
    bus.fetch(ram, true, false);
    bus.fetch(ram + 2, true, true);
    assert.equal(bus.loadWord(0x01000000), 0xaabbccdd);
});

test("register shifts distinguish 0, 32, 33 and 256, RRX uses old carry", () => {
    for (const [amount, expected, flags] of [[0, 0x80000001, 8], [32, 0, 6], [33, 0, 4], [256, 0x80000001, 8]]) {
        const cpu = arm(0xe1b02110); // MOVS r2, r0, LSL r1
        cpu.registers.set([0x80000001, amount]);
        cpu.step();
        assert.equal(cpu.registers[2], expected);
        assert.equal(cpu.cpsr >>> 28, flags);
        assert.equal(cpu.bus.cycles, 21);
    }
    const cpu = arm(0xe3500000, 0xe1b01060); // CMP r0,#0 then MOVS r1,r0,RRX
    cpu.registers[0] = 2;
    steps(cpu, 2);
    assert.equal(cpu.registers[1], 0x80000001);
    assert.equal(cpu.cpsr >>> 28, 8);
});

test("ADC and SBC track carry, borrow and signed overflow independently", () => {
    const cpu = arm(0xe3500000, 0xe0b02001, 0xe0d33003);
    cpu.registers[0] = 0x7fffffff;
    steps(cpu, 2);
    assert.equal(cpu.registers[2], 0x80000000);
    assert.equal(cpu.cpsr >>> 28, 9);
    cpu.step();
    assert.equal(cpu.registers[3], 0xffffffff);
    assert.equal(cpu.cpsr >>> 28, 8);
});

test("long multiply and accumulate preserve low bits beyond double precision", () => {
    const cpu = arm(0xe0832190, 0xe0b32190, 0xe0d32190); // UMULL, UMLALS, SMULLS
    cpu.registers.set([0xffffffff, 0xffffffff]);
    cpu.step();
    assert.deepEqual([...cpu.registers.slice(2, 4)], [1, 0xfffffffe]);
    cpu.step();
    assert.deepEqual([...cpu.registers.slice(2, 4)], [2, 0xfffffffc]);
    assert.equal(cpu.cpsr >>> 28, 8);
    cpu.step();
    assert.deepEqual([...cpu.registers.slice(2, 4)], [1, 0]);
    assert.equal(cpu.cpsr >>> 28, 0);
});

test("FIQ restores shared registers from SPSR on a test with PC destination, without a refill", () => {
    const cpu = arm(0xe3a0802a, 0xe321f011, 0xe3a080ff, 0xe361f01f, 0xe150f001, 0xe2888001);
    steps(cpu, 4);
    assert.equal(cpu.cpsr, 0x11);
    assert.equal(cpu.registers[8], 255);
    cpu.step();
    assert.equal(cpu.cpsr, 31);
    assert.equal(cpu.registers[8], 42);
    assert.equal(cpu.address, rom + 20);
    assert.equal(cpu.bus.cycles, 44);
    cpu.step();
    assert.equal(cpu.registers[8], 43);
});

test("privileged STM/LDM with ^ access user bank, user MSR cannot change mode", () => {
    const cpu = arm(0xe321f011, 0xe8c02100, 0xe8d12100, 0xe321f010, 0xe321f012);
    cpu.registers.set([ram, ram + 8]);
    cpu.registers[8] = 99;
    cpu.bus.storeWord(ram + 8, 100);
    cpu.bus.storeWord(ram + 12, ram + 16);
    steps(cpu, 3);
    assert.equal(cpu.bus.peekIwramWord(0), 99);
    assert.equal(cpu.bus.peekIwramWord(4), ram + 0x7f00);
    assert.equal(cpu.registers[8], 0);
    steps(cpu, 2);
    assert.equal(cpu.registers[8], 100);
    assert.equal(cpu.registers[13], ram + 16);
    assert.equal(cpu.cpsr, 0x10);
});

test("Thumb BL, PUSH, POP to PC and a signed Thumb service call preserve Thumb state", () => {
    const cpu = arm(0xe28f1001, 0xe12fff11, // ADD r1,pc,#1 and BX r1
        0xf801f000, // BL +2
        0xb500df06, // SWI Div, PUSH {lr}
        0xbd002209); // MOVS r2,#9 and POP {pc}
    steps(cpu, 7);
    assert.equal(cpu.address, rom + 12);
    assert.equal(cpu.registers[13], ram + 0x7f00);
    cpu.registers.set([-17, 5]);
    cpu.step();
    assert.equal(cpu.thumb, true);
    assert.deepEqual([...cpu.registers.slice(0, 4)], [0xfffffffd, 0xfffffffe, 9, 3]);
});

test("direct services fill and copy with CpuSet and CpuFastSet, unknown Thumb SWI includes PC", () => {
    const cpu = arm(0xef0b0000, 0xef0c0000, 0xef080000);
    cpu.bus.storeHalf(ram, 0xabcd);
    cpu.registers.set([ram, ram + 4, 0x01000010]);
    cpu.step();
    assert.equal(cpu.bus.peekIwramWord(32), 0xabcdabcd);
    cpu.registers.set([ram + 4, ram + 36, 1]);
    cpu.step();
    assert.equal(cpu.bus.peekIwramWord(64), 0xabcdabcd);
    cpu.registers[0] = 0xffffffff;
    cpu.step();
    assert.equal(cpu.registers[0], 65535);
    const unknown = arm(0xe28f1001, 0xe12fff11, 0xdfff);
    steps(unknown, 2);
    assert.throws(() => unknown.step(), /SWI 0xff at 0x08000008/);
});

test("synthetic local firmware starts at reset, sees BIOS data and vectors SWI and undefined", () => {
    const image = program(0xefab0000, 0xee000010, 0xeafffffe);
    assert.throws(() => Arm7tdmi.reset(image), /local BIOS/);
    assert.throws(() => Arm7tdmi.reset(image, Buffer.alloc(16383)), /16 KiB/);
    const bios = Buffer.alloc(0x4000);
    bios.writeUInt32LE(0xe59ff010, 0);   // LDR pc,[pc,#16] -> Game Pak
    bios.writeUInt32LE(0xe1b0f00e, 4);   // MOVS pc,lr (undefined)
    bios.writeUInt32LE(0xe3a0502a, 8);   // SWI exception handler sets r5
    bios.writeUInt32LE(0xe1b0f00e, 12);
    bios.writeUInt32LE(rom, 24);
    const cpu = Arm7tdmi.reset(image, bios);
    assert.deepEqual([cpu.cpsr, cpu.address, cpu.bus.cycles], [0xd3, 0, 2]);
    cpu.step();
    assert.equal(cpu.address, rom);
    assert.equal(cpu.bus.loadWord(24), 0xe3a0502a); // protected, last BIOS fetch at 8
    cpu.step();
    assert.deepEqual([cpu.address, cpu.registers[14]], [8, rom + 4]);
    steps(cpu, 2);
    assert.equal(cpu.registers[5], 42);
    assert.equal(cpu.address, rom + 4);
    cpu.step();
    assert.deepEqual([cpu.address, cpu.cpsr, cpu.registers[14]], [4, 0xdb, rom + 8]);
    cpu.step();
    assert.deepEqual([cpu.address, cpu.cpsr, cpu.registers[14]], [rom + 8, 0xd3, rom + 4]);
});
