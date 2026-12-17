import { test } from "node:test";
import assert from "node:assert/strict";
import { Arm7tdmi } from "../dist/cpu.js";
import { Bus } from "../dist/bus.js";
import { probe } from "./fixture.mjs";

// cycle before execution, Game Pak offset, encoding, Thumb state
const expected = [
    [14, 0x00, 0xea00002e, false],
    [34, 0xc0, 0xe3a00403, false],
    [40, 0xc4, 0xe3a0102a, false],
    [46, 0xc8, 0xe5801000, false],
    [53, 0xcc, 0xe5902000, false],
    [63, 0xd0, 0xe28f3001, false],
    [71, 0xd4, 0xe12fff13, false],
    [85, 0xd8, 0x3201, true],
    [88, 0xda, 0x6042, true],
    [92, 0xdc, 0xe7fe, true]
];

function checkProgram(cpu) {
    for (const [i, row] of expected.entries()) {
        assert.deepEqual([cpu.bus.cycles, cpu.address - 0x08000000, cpu.opcode, cpu.thumb], row,
            "Execution diverged at step " + (i + 1));
        assert.equal(cpu.registers[15], cpu.address + (cpu.thumb ? 4 : 8));
        cpu.step();
    }
    assert.equal(cpu.bus.peekIwramWord(0), 42);
    assert.equal(cpu.bus.peekIwramWord(4), 43);
    assert.equal(cpu.registers[3], 0x080000d9);
    assert.equal(cpu.cpsr, 0x3f);
    assert.equal(cpu.address, 0x080000dc);
    assert.equal(cpu.opcode, 0xe7fe);
    assert.equal(cpu.bus.cycles, 105);
}

function step(cpu, count) {
    for (let i = 0; i < count; i++) cpu.step();
}

function armProgram(...words) {
    const image = probe();
    words.forEach((word, i) => image.writeUInt32LE(word, i * 4));
    return Arm7tdmi.directEntry(image);
}

test("direct entry executes the ten steps and the Thumb loop stays at DC", () => {
    const cpu = Arm7tdmi.directEntry(probe());
    checkProgram(cpu);
    step(cpu, 2);
    assert.equal(cpu.address, 0x080000dc);
    assert.equal(cpu.bus.cycles, 127);
});

test("bus observation records the pipeline, discarded fetches and data transfers", () => {
    const events = [];
    const image = probe();
    checkProgram(Arm7tdmi.directEntry(image, e => events.push(e)));
    let time = 0;
    for (const e of events) {
        assert.equal(e.cycle, time);
        time += e.clocks;
        if (e.kind === "fetch") {
            assert.equal(e.width, 16);
            assert.equal(e.value, image.readUInt16LE(e.address - 0x08000000));
            assert.equal(e.clocks, e.sequential ? 3 : 5);
        }
    }
    assert.equal(time, 105);
    assert.deepEqual(events.filter(e => e.kind === "fetch")
        .map(e => (e.sequential ? "S" : "N") + (e.address - 0x08000000).toString(16)), [
        "N0", "S2", "S4", "S6", "S8", "Sa", "Nc0", "Sc2", "Sc4", "Sc6",
        "Sc8", "Sca", "Scc", "Sce", "Sd0", "Sd2", "Nd4", "Sd6", "Nd8", "Sda",
        "Sdc", "Sde", "Nd8", "Sda", "Sdc", "Sde", "Ne0", "Ndc", "Sde"
    ]);
    assert.deepEqual(events.filter(e => e.kind !== "fetch"), [
        {cycle: 52, clocks: 1, kind: "write", width: 32, address: 0x03000000, sequential: false, value: 42},
        {cycle: 61, clocks: 1, kind: "read", width: 32, address: 0x03000000, sequential: false, value: 42},
        {cycle: 62, clocks: 1, kind: "internal"},
        {cycle: 91, clocks: 1, kind: "write", width: 32, address: 0x03000004, sequential: false, value: 43}
    ]);
});

test("one word of branch displacement fails the trace at the first changed encoding", () => {
    const image = probe();
    image.writeUInt32LE(0xea00002f);
    const cpu = Arm7tdmi.directEntry(image);
    assert.throws(() => checkProgram(cpu), /diverged at step 1/);
    cpu.step();
    assert.equal(cpu.address, 0x080000c4);
    assert.equal(cpu.opcode, 0xe3a0102a);
    assert.equal(cpu.bus.peekIwramWord(0), 0);
});

test("signed ARM branch discards both fall-through instructions on every refill", () => {
    const cpu = armProgram(0xe2800001, 0xeafffffd, 0xe3a010ff, 0xe3a020ff);
    step(cpu, 6);
    assert.equal(cpu.address, 0x08000000);
    assert.deepEqual([...cpu.registers.slice(0, 3)], [3, 0, 0]);
});

test("failed ARM conditions suppress writes and even undecoded instructions", () => {
    const cpu = armProgram(0xe3b04000, 0x03a05007, 0x13a05009, 0x1fffffff, 0x15805000);
    step(cpu, 5);
    assert.equal(cpu.registers[5], 7);
    assert.equal(cpu.cpsr, 0x4000001f);
    assert.equal(cpu.bus.cycles, 44);
});

test("rotated immediates, ADDS overflow and carry, and the ARM predicates", () => {
    const words = Array.from({length: 16}, (_, i) => ((i << 28) | 0x02866001) >>> 0);
    const cpu = armProgram(0xe3b04102, 0xe2944102, ...words);
    cpu.step();
    assert.equal(cpu.registers[4], 0x80000000);
    assert.equal(cpu.cpsr, 0xa000001f);
    cpu.step();
    assert.equal(cpu.cpsr, 0x7000001f);
    for (const cond of words.keys()) {
        const before = cpu.registers[6];
        cpu.step();
        assert.equal(cpu.registers[6] - before, Number([0,2,5,6,9,11,13,14].includes(cond)));
    }
});

test("Thumb ADDS computes 32-bit result and flags from data, not the fixture constants", () => {
    const cpu = Arm7tdmi.directEntry(probe());
    step(cpu, 7);
    cpu.registers[2] = 0xffffffff;
    step(cpu, 2);
    assert.equal(cpu.bus.peekIwramWord(4), 0);
    assert.equal(cpu.cpsr, 0x6000003f);
});

test("Thumb BX can return to ARM and refills with words", () => {
    const image = probe();
    image.writeUInt32LE(0xe28f4010, 0xc8); // ADD r4, pc, #16 -> E0
    image.writeUInt16LE(0x4720, 0xd8); // BX r4
    image.writeUInt32LE(0xe3a070fe, 0xe0);
    const cpu = Arm7tdmi.directEntry(image);
    step(cpu, 8);
    assert.equal(cpu.thumb, false);
    assert.equal(cpu.address, 0x080000e0);
    cpu.step();
    assert.equal(cpu.registers[7], 254);
});

test("unsupported ARM and Thumb instructions fail with state, encoding, PC and time", () => {
    assert.throws(() => armProgram(0xef000000).step(), /ARM opcode 0xef000000 at 0x08000000 on cycle 20/);
    const image = probe();
    image.writeUInt16LE(0xde01, 0xd8);
    const cpu = Arm7tdmi.directEntry(image);
    step(cpu, 7);
    assert.throws(() => cpu.step(), /Thumb opcode 0xde01 at 0x080000d8 on cycle 88/);
    assert.equal(cpu.bus.peekIwramWord(4), 0);
});

test("offset ROM views, 128 KiB burst breaks and little-endian IWRAM instruction fetch", () => {
    const bytes = Buffer.alloc(0x20010).subarray(7);
    bytes.writeUInt32LE(0xabcd1234, 0x20000);
    const bus = new Bus(bytes);
    assert.equal(bus.fetch(0x0801fffe, true, true), 0);
    assert.equal(bus.fetch(0x08020000, false, true), 0xabcd1234);
    assert.equal(bus.cycles, 3 + 5 + 3);
    bus.storeWord(0x03007ffc, 0xf0102040);
    assert.equal(bus.fetch(0x03007ffc, true, false), 0x2040);
    assert.equal(bus.fetch(0x03007ffe, true, true), 0xf010);
    assert.equal(bus.cycles, 14);
});

test("ROM reads and signed word offsets work, unmapped and unsupported accesses stop", () => {
    const cpu = armProgram(0xe3a00403, 0xe2800004, 0xe59f1004, 0xe5001004, 0xe5102004, 0xdeadbeef);
    step(cpu, 5);
    assert.equal(cpu.registers[2], 0xdeadbeef);
    assert.equal(cpu.bus.peekIwramWord(0), 0xdeadbeef);
    assert.throws(() => cpu.bus.storeWord(0x08000000, 1), /Unsupported write/);
    assert.throws(() => cpu.bus.loadWord(0x03000002), /Unaligned/);
    assert.throws(() => cpu.bus.storeWord(0x03000001, 42), /Unaligned/);
    assert.throws(() => cpu.bus.fetch(0x08000100, false, true), /Unsupported fetch/);
    assert.throws(() => Arm7tdmi.directEntry(new Uint8Array(4)), /Unsupported fetch/);
});
