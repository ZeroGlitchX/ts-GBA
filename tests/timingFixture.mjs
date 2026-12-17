import { Arm7tdmi } from "../dist/cpu.js";

export function program(...words) {
    const image = Buffer.alloc(Math.max(64, words.length * 4));
    words.forEach((word, i) => image.writeUInt32LE(word, i * 4));
    return image;
}

// The cartridge installs its own ARM handler, programs TM0 and acknowledges IF.
// The main thread can produce 42 only after the handler increments r4.
export function timerProbe() {
    return program(
        0xe3a00301, // MOV r0, #0x04000000
        0xe59f103c, // LDR r1, [pc, #0x3c] -> handler
        0xe5001004, // STR r1, [r0, #-4]
        0xe3a01008, 0xe5801200, // IE = timer 0
        0xe3a01001, 0xe5801208, // IME = 1
        0xe59f1028, 0xe5801100, // TM0 reload and control
        0xef020000, // SWI Halt
        0xe2845029, // ADD r5, r4, #41
        0xeafffffe, // B .
        0xe3a01000, 0xe5801100, // handler at +30, stop timer
        0xe59f1010, 0xe5801200, // preserve IE and acknowledge IF
        0xe2844001, 0xe12fff1e, // ADD r4, #1 and BX lr
        0x08000030, 0x00c0ff80, 0x00080008
    );
}

export function traceInterrupt() {
    const steps = [];
    const cpu = Arm7tdmi.directEntry(timerProbe());
    const { bus } = cpu;
    for (let i = 0; i < 64; i++) {
        steps.push({ cycle: bus.cycles, pc: cpu.address, mode: cpu.cpsr & 31,
            halt: bus.io.halted, flags: bus.io.flags, result: cpu.registers[5] });
        if (cpu.address === 0x0800002c) return steps;
        cpu.step();
    }
    throw new Error("Timer handler did not return to the idle loop");
}

export function traceDma(waitcnt) {
    const events = [];
    const cpu = Arm7tdmi.directEntry(program(0xe3a00001, 0xeafffffe, 0xe1a00000, 0x1234abcd),
        event => events.push(event));
    const { bus } = cpu;
    bus.storeHalf(0x04000204, waitcnt);
    bus.storeWord(0x040000d4, 0x0800000c);
    bus.storeWord(0x040000d8, 0x03000000);
    bus.storeWord(0x040000dc, 0x80000002); // DMA3, immediate, two halfwords
    events.length = 0;
    cpu.step();
    return { events, word: bus.peekIwramWord(0), cycles: bus.cycles, executed: cpu.registers[0] };
}
