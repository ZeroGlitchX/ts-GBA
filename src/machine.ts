import { hash } from "fast-sha256";
import { BackupChip } from "./backup.js";
import { inspectImage } from "./cartridge.js";
import { Arm7tdmi } from "./cpu.js";
import { frameClocks } from "./video.js";
import type { SampleSink } from "./sound.js";

// Cartridge storage lives across resets. CPU and peripheral state do not.
export class Machine {
    readonly info;
    readonly backup?: BackupChip;
    readonly identity: string;
    readonly firmware: string;
    get sram() { return this.backup?.kind === "SRAM" ? this.backup.data : undefined; }
    cpu: Arm7tdmi;
    private boundary = 0;

    constructor(private readonly image: Uint8Array, expectedSize = image.length, private readonly bios?: Uint8Array) {
        this.info = inspectImage(image, expectedSize);
        const digest = (data: Uint8Array) => Array.from(hash(data), b => b.toString(16).padStart(2, "0")).join("");
        this.identity = digest(image);
        this.firmware = bios ? digest(bios) : "direct-v1";
        const { backup, capacity } = this.info;
        if (backup !== "Unknown" && backup !== "Password") this.backup = new BackupChip(backup, capacity);
        this.cpu = this.boot();
    }

    fresh() { return new Machine(this.image, this.image.length, this.bios); }

    private boot() {
        return this.bios ? Arm7tdmi.reset(this.image, this.bios, undefined, this.backup)
            : Arm7tdmi.directEntry(this.image, undefined, this.backup);
    }

    set output(sink: SampleSink | undefined) {
        this.cpu.bus.io.sound.onSample = sink;
    }

    reset() {
        const sink = this.cpu.bus.io.sound.onSample;
        this.backup?.reset();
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
