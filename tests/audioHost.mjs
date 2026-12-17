import assert from "node:assert/strict";
import { AudioOutput } from "../dist/audioOutput.js";

// Substitute only the browser device. Exercise the actual resampler and queue.
export async function withAudio(run) {
    const sources = [];
    let device;
    const previous = globalThis.AudioContext;
    globalThis.AudioContext = class {
        constructor() { device = this; }
        currentTime = 0;
        state = "running";
        resume() {}
        createGain() { return { gain: {}, connect() {} }; }
        createBuffer(channels, length, rate) {
            assert.deepEqual([channels, length, rate], [2, 512, 32768]);
            return {
                duration: length / rate,
                copyToChannel(samples, side) { this[side] = samples.slice(); }
            };
        }
        createBufferSource() {
            return {
                connect() {}, disconnect() {},
                start(when) { this.when = when; sources.push(this); },
                stop() { this.stopped = true; }
            };
        }
    };
    try {
        const output = new AudioOutput();
        await output.enable();

        await run(output, sources, device);
    } finally {
        if (previous === undefined) delete globalThis.AudioContext;
        else globalThis.AudioContext = previous;
    }
}
