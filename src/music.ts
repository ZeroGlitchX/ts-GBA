import { Io } from "./io.js";
import type { SampleSink } from "./sound.js";
import { frameClocks } from "./video.js";

function pitch(hz: number) {
    return 2048 - Math.round(131072 / hz);
}

// The Test button plays an ascending four-note phrase, alternating L and R.
// Each note uses a pulse envelope. The final silent frames let it decay.
export class SoundCheck {
    private readonly io = new Io();
    private frame = 0;

    constructor(output: SampleSink) {
        const io = this.io;
        io.sound.onSample = output;
        io.write(0x84, 128, 0xffff);
        io.write(0x80, 0x1255, 0xffff);
        io.write(0x82, 2, 0xffff);
        io.write(0x62, 0xb180, 0xffff);
        io.write(0x68, 0xb180, 0xffff);
    }

    step() {
        if (this.frame < 24 && this.frame % 6 === 0) {
            const note = this.frame / 6;
            const hz = [523.25, 659.25, 783.99, 1046.5][note];
            this.io.write(note & 1 ? 0x6a : 0x64, 0x8000 | pitch(hz), 0xffff);
        }
        this.io.advance(frameClocks);
        return ++this.frame < 39;
    }
}

const melody = [523, 784, 988, 0, 880, 659, 587, 0, 392, 587, 784, 0, 659, 494, 440, 0];
const bass = [131, 110, 98, 110];

export function orbitMusic(io: Io, turning: boolean) {
    const frame = Math.floor(io.cycles / frameClocks);
    if (frame === 0) {
        io.write(0x84, 128, 0xffff);
        io.write(0x80, 0xde55, 0xffff); // pulses alternate sides, wave and noise centered
        io.write(0x82, 1, 0xffff);
        io.write(0x62, 0x8280, 0xffff);
        io.write(0x68, 0x7280, 0xffff);
        // One 32-digit triangle in bank 1. Leave bank 0 accessible to the CPU.
        for (let i = 0; i < 16; i++) {
            const a = i < 8 ? i * 2 : 31 - i * 2;
            const b = i < 8 ? a + 1 : a - 1;
            io.write(0x90 + (i & ~1), ((a << 4) | b) << (8 * (i & 1)), 255 << (8 * (i & 1)));
        }
        io.write(0x70, 0xc0, 0xffff);
        io.write(0x72, 0x60c0, 0xffff);
        io.write(0x78, 0x2140, 0xffff);
    }
    if (frame % 15 === 0) {
        const note = (frame / 15) & 15;
        if (melody[note]) io.write(note & 1 ? 0x6a : 0x64, 0x8000 | pitch(melody[note]), 0xffff);
        if (!(note & 3)) io.write(0x74, 0xc000 | pitch(2 * bass[note >> 2]), 0xffff);
    }
    if (turning && frame % 4 === 0) io.write(0x7c, 0x8054, 0xffff);
}
