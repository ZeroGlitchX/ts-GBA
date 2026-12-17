import { cpus, platform, arch, release } from "node:os";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { FrameClock, interval } from "../dist/display.js";
import { scene } from "../tests/scene.mjs";

// Time the actual standalone app. Keep instrumentation out of the emulator.
function monitor() {
    let drawing = false, end = 0, underruns = 0, blocks = 0;
    const put = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
        drawing = true;
        return put.apply(this, args);
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, ...args) {
        if (end && this.context.currentTime > end) underruns++;
        end = when + this.buffer.duration;
        blocks++;
        return start.call(this, when, ...args);
    };
    const raf = window.requestAnimationFrame.bind(window);
    window.samples = [];
    window.requestAnimationFrame = callback => raf(now => {
        drawing = false;
        const begin = performance.now();
        callback(now);
        if (drawing) window.samples.push({ now, ms: performance.now() - begin, underruns, blocks });
    });
}

const browser = await chromium.launch({ channel: "chrome" });
try {
    const page = await browser.newPage({ offline: true });
    await page.addInitScript(monitor);
    await page.goto(pathToFileURL("dist/ts-GBA.html").href);
    const picker = page.waitForEvent("filechooser");
    await page.click("#open-screen");
    await (await picker).setFiles(process.argv[2] ??
        { name: "scene.gba", mimeType: "application/octet-stream", buffer: scene() });
    const warmup = 120, frames = 600;
    await page.waitForFunction(n => samples.length >= n || !document.querySelector("#error").hidden, warmup + frames);
    const error = await page.textContent("#error");
    if (error) throw new Error(error);
    const all = await page.evaluate(n => samples.slice(0, n), warmup + frames);
    const before = all[warmup - 1], after = all.at(-1);
    if (after.blocks <= before.blocks) throw new Error("No active audio playback");
    // Reconstruct catch-up from the same animation timestamps. Callbacks that
    // draw nothing do not advance the deadline. Long stalls rebase separately.
    const clock = new FrameClock();
    let dropped = 0, stalls = 0;
    for (const [i, sample] of all.entries()) {
        const due = clock.due(sample.now);
        if (!due) throw new Error("Unexpected early presentation");
        if (i < warmup) continue;
        dropped += due - 1;
        if (sample.now - all[i - 1].now > 4 * interval) stalls++;
    }
    const times = all.slice(warmup).map(sample => sample.ms).sort((a, b) => a - b);
    const ms = n => +n.toFixed(3);
    console.log({
        host: [platform(), release(), arch(), cpus()[0].model].join(" "), chrome: browser.version(),
        scene: await page.textContent("#info-title"), warmup, frames, budget: ms(interval),
        median: ms((times[frames / 2 - 1] + times[frames / 2]) / 2),
        p95: ms(times[Math.ceil(.95 * frames) - 1]), worst: ms(times.at(-1)),
        dropped, stalls, underruns: after.underruns - before.underruns, blocks: after.blocks - before.blocks
    });
} finally {
    await browser.close();
}
