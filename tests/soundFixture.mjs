import { createHash } from "node:crypto";
import { Bus } from "../dist/bus.js";

const io = 0x04000000, ram = 0x03000000;

// Interleave signed, centered output as 16-bit little-endian left/right pairs.
// No host filtering or scaling is part of the reference signal.
export function pcmHash(frames) {
    const bytes = Buffer.alloc(frames.length * 4);
    frames.forEach(([left, right], i) => {
        bytes.writeInt16LE(left, 4 * i);
        bytes.writeInt16LE(right, 4 * i + 2);
    });
    return createHash("sha256").update(bytes).digest("hex");
}

export function stereoProbe() {
    const bus = new Bus(new Uint8Array(8));
    const frames = [];
    bus.io.sound.onSample = (l, r) => frames.push([l, r]);
    bus.storeHalf(io + 0x84, 0x80);
    bus.storeHalf(io + 0x82, 0x120c); // A left, B right, both timer 0, full level
    for (let channel = 0; channel < 2; channel++) {
        const fifo = io + 0xa0 + channel * 4;
        const source = ram + channel * 128;
        const dma = io + 0xbc + channel * 12;
        for (let n = 0; n < 96; n++) {
            const value = channel ? 127 - n * 3 : n * 5 - 128;
            bus.storeByte(n < 32 ? fifo : source + n - 32, value);
        }
        bus.storeWord(dma, source);
        bus.storeWord(dma + 4, fifo);
        bus.storeWord(dma + 8, 0xb2000001); // repeat, FIFO timing overrides width, count, destination mode
    }
    bus.storeWord(io + 0x100, 0x0080fe00);
    while (frames.length < 65) {
        bus.idle();
        bus.serviceDma();
    }
    return frames;
}

export function fifoRace(video) {
    const events = [];
    const bus = new Bus(new Uint8Array(8), event => {
        if (event.kind === "dma-write") events.push([event.cycle, event.address]);
    });
    bus.storeHalf(io + 0x84, 128);
    bus.storeHalf(io + 0x82, 0x300);
    for (let i = 0; i < 17; i++) bus.storeByte(io + 0xa0, i);
    bus.storeWord(io + 0xbc, ram);
    bus.storeWord(io + 0xc0, io + 0xa0);
    bus.storeWord(io + 0xc4, 0xf2000000);
    if (video) {
        bus.storeWord(io + 0xb0, ram + 16);
        bus.storeWord(io + 0xb4, 0x05000000);
        bus.storeWord(io + 0xb8, 0xa4000002);
    }
    // Enable completes one clock from now. Allow two startup clocks, then
    // reach the low-water mark precisely at the first HBlank edge.
    const reload = 65536 - (1006 - bus.cycles - 3);
    bus.storeWord(io + 0x100, 0x00800000 | reload);
    bus.internalCycle(1005 - bus.cycles);
    if (bus.io.nextDma()) throw new Error("Early DMA request");
    bus.internalCycle();
    const request = bus.cycles;
    bus.serviceDma();
    return { request, events, flags: bus.io.flags, done: bus.cycles };
}
