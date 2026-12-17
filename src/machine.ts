import { inspectImage } from "./cartridge.js";
import { Arm7tdmi } from "./cpu.js";
import { frameClocks } from "./video.js";
import type { SampleSink } from "./sound.js";

// One cartridge session owns the volatile hardware and the inserted Game Pak.
// Reset replaces only the hardware, preserving this cartridge's session SRAM.
export class Machine {
    readonly info;
    readonly sram?: Uint8Array;
    cpu: Arm7tdmi;
    private boundary = 0;

    constructor(private readonly image: Uint8Array, expectedSize = image.length, private readonly bios?: Uint8Array) {
        this.info = inspectImage(image, expectedSize);
        if (this.info.backup === "SRAM") this.sram = new Uint8Array(32768).fill(255);
        this.cpu = this.boot();
    }

    private boot() {
        return this.bios ? Arm7tdmi.reset(this.image, this.bios, undefined, this.sram)
            : Arm7tdmi.directEntry(this.image, undefined, this.sram);
    }

    set output(sink: SampleSink | undefined) {
        this.cpu.bus.io.sound.onSample = sink;
    }

    reset() {
        const sink = this.cpu.bus.io.sound.onSample;
        this.cpu = this.boot();
        this.output = sink;
        this.boundary = 0;
    }

    step(held: number) {
        const { cpu } = this;
        cpu.bus.io.setKeys(held);
        // Preserve overshoot from the last instruction or DMA on the next frame.
        this.boundary += frameClocks;
        while (cpu.bus.cycles < this.boundary) cpu.step();
        return cpu.bus.video.frame;
    }
}
