import { test } from "node:test";
import assert from "node:assert/strict";
import { withAudio } from "./audioHost.mjs";

// A deliberately stationary device clock lets the producer outrun playback.
test("host conversion averages high-rate input, bounds the lead and discards partial blocks on reset", async () => {
    await withAudio((output, sources) => {
        const emit = (value, rate = 32768) => output.sample(value, -value, rate, 0);
        emit(256, 65536);
        emit(0, 65536);
        for (let i = 0; i < 8; i++) emit(i * 32, 262144);
        emit(128, 65536);
        emit(256);
        emit(0, 65536);
        for (let i = 0; i < 8192; i++) emit(32);
        assert.equal(sources.length, 3);
        assert.ok(sources.at(-1).when + sources.at(-1).buffer.duration <= .080);
        assert.deepEqual([...sources[0].buffer[0].slice(0, 4)], [.25, .21875, .375, .25]);
        assert.deepEqual([...sources[0].buffer[1].slice(0, 4)], [-.25, -.21875, -.375, -.25]);
        output.clear();
        assert.ok(sources.every(s => s.stopped));
        for (let i = 0; i < 512; i++) emit(-16);
        assert.equal(sources.length, 4);
        assert.ok(sources.at(-1).buffer[0].every(sample => sample === -16 / 512));
    });
});
