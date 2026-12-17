import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectHeader, previewHeader, maxRomSize } from "../dist/cartridge.js";
import { fixture } from "./fixture.mjs";

test("nonzero-offset byte view needs only the first 192 bytes of a full file", () => {
    const bytes = Buffer.concat([Buffer.alloc(3), fixture()]).subarray(3, 195);
    assert.deepEqual(previewHeader(bytes, maxRomSize), {
        title: "LIGHTHOUSE", code: "TSTE", version: 2, fixed: true, complement: true, branch: true
    });
});
test("truncated, unrecognized and oversized images fail", () => {
    assert.throws(() => inspectHeader(new Uint8Array(191)), /Incomplete/);
    assert.throws(() => previewHeader(new Uint8Array(256), 256), /Unrecognized/);
    assert.throws(() => inspectHeader(fixture(), maxRomSize + 1), /32 MiB/);
});
test("changing registration data invalidates the complement, payload changes do not", () => {
    const data = fixture();
    data[0xc8] = 0xf3;
    assert.ok(previewHeader(data, data.length).complement);
    data[0xbc] ^= 1;
    assert.throws(() => previewHeader(data, data.length), /complement/);
});
test("nonstandard header needs a plausible branch and is flagged separately", () => {
    const data = fixture();
    data[0xb2] = 0;
    assert.equal(previewHeader(data, data.length).fixed, false);
    data.writeUInt32LE(0xeafffff0);
    assert.throws(() => previewHeader(data, data.length), /Unrecognized/);
    data.writeUInt32LE(0xea00003e);
    assert.equal(inspectHeader(data).branch, false);
});
