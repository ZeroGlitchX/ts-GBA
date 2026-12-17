import { fifoRace, pcmHash, stereoProbe } from "../tests/soundFixture.mjs";

const frames = stereoProbe();
console.log("Native 32768 Hz stereo frames", frames.length);
console.log("First five pairs", frames.slice(0, 5));
console.log("SHA-256", pcmHash(frames));
for (const video of [false, true]) {
    const trace = fifoRace(video);
    console.log(video ? "Concurrent HBlank DMA0" : "Sound DMA1 alone", "at clock", trace.request);
    for (const [cycle, address] of trace.events) console.log(cycle, "write32", address.toString(16).padStart(8, "0"));
    console.log("Bus free at", trace.done);
}
