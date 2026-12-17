import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Machine } from "../dist/machine.js";
import { convertFrame, FrameClock, interval } from "../dist/display.js";
import { masterClock } from "../dist/sound.js";
import { scene, input } from "./scene.mjs";
import { resetFixture } from "./fixture.mjs";
import { saveState, loadState } from "../dist/state.js";
import { withAudio } from "./audioHost.mjs";

// Test fingerprint only. Include CPU pipeline and device latches as well as
// the actual bytes behind DataViews. Host callbacks are outside the machine.
function fingerprint(machine) {
    const json = JSON.stringify(machine, (_, value) => {
        if (!ArrayBuffer.isView(value)) return value;
        const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        return [value.constructor.name, createHash("sha256").update(bytes).digest("hex")];
    });
    return createHash("sha256").update(json).digest("hex");
}

function replay(output, device, bios) {
    const cart = new Uint8Array(scene());
    let machine = new Machine(cart, cart.length, bios);
    assert.equal(machine.cpu.address, bios ? 0 : 0x08000000);
    assert.equal(machine.cpu.cpsr, bios ? 0xd3 : 0x1f);
    const video = createHash("sha256"), audio = createHash("sha256");
    const rgba = new Uint8ClampedArray(240 * 160 * 4);
    const native = Buffer.alloc(240 * 160 * 2);
    const pcm = Buffer.alloc(4);
    const states = {};
    let samples = 0;
    const sink = (left, right, rate, cycle) => {
        samples++;
        pcm.writeInt16LE(left, 0);
        pcm.writeInt16LE(right, 2);
        audio.update(pcm);
        if (output) {
            device.currentTime = cycle / masterClock;
            output.sample(left, right, rate, cycle);
        }
    };
    machine.output = sink;
    for (let frame = 1; frame <= 600; frame++) {
        if (bios && frame === 22) {
            // Restore in the SWI handler while waiting for VBlank. The saved
            // LR, SPSR and pending instruction must return to the cartridge.
            assert.equal(machine.cpu.address, 0x14);
            assert.ok(machine.cpu.bus.io.halted);
            machine = loadState(machine, saveState(machine));
            machine.output = sink;
        }
        const pixels = machine.step(input(frame));
        if (output) convertFrame(pixels, rgba);
        for (let i = 0; i < pixels.length; i++) native.writeUInt16LE(pixels[i], i * 2);
        video.update(native);
        if ([21, 91, 600].includes(frame)) states[frame] = fingerprint(machine);
    }
    if (output) assert.deepEqual([...rgba.slice(0, 4)], [49, 197, 255, 255]);
    return { video: video.digest("hex"), audio: audio.digest("hex"), samples, states };
}

test("600 frames with and without host presentation agree across two page transitions", async () => {
    const suppressed = replay();
    await withAudio((output, sources, device) => {
        assert.deepEqual(replay(output, device), suppressed);
        assert.ok(sources.length > 600);
    });
    assert.equal(suppressed.samples, 329175);
    assert.equal(suppressed.video, "44b577c7d82606b6b8fbbaf273fa9626ddeb47252f0615073f25e718060e4f98");
    assert.equal(suppressed.audio, "fae475fd19789ca54efe824ac177eaccf51279bae9fab684124d49d23233ab07");
    console.log(suppressed);
});

test("reset through generated firmware replays the scene and resumes inside the Halt handler", () => {
    const reset = replay(undefined, undefined, resetFixture());
    assert.equal(reset.samples, 329175);
    assert.equal(reset.video, "44b577c7d82606b6b8fbbaf273fa9626ddeb47252f0615073f25e718060e4f98");
    assert.equal(reset.audio, "fae475fd19789ca54efe824ac177eaccf51279bae9fab684124d49d23233ab07");
});

test("presentation clock skips early callbacks, batches short delays and rebases after stalls", () => {
    const clock = new FrameClock();
    assert.equal(clock.due(0), 1);
    assert.equal(clock.due(1), 0);
    assert.equal(clock.due(interval * 2.5), 2);
    assert.equal(clock.due(1000), 1);
    clock.reset();
    assert.equal(clock.due(1001), 1);
});
