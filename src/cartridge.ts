export const headerSize = 0xc0;
export const maxRomSize = 32 * 1024 * 1024;

function field(data: Uint8Array, start: number, end: number) {
    const bytes = data.subarray(start, end);
    const zero = bytes.indexOf(0);
    return String.fromCharCode(...(zero < 0 ? bytes : bytes.subarray(0, zero)))
        .replace(/[^ -~]/g, "?").trim();
}

// AGB manual ch. 18. The complement covers the registration data, never the game payload.
export function inspectHeader(data: Uint8Array, size = data.length) {
    if (size < headerSize || data.length < headerSize) throw new Error("Incomplete Game Pak header.");
    if (size > maxRomSize) throw new Error("Choose a raw .gba file up to 32 MiB.");
    let check = 0x19;
    for (let i = 0xa0; i <= 0xbd; i++) check += data[i];
    const fixed = data[0xb2] === 0x96;
    const complement = (check & 0xff) === 0;
    // A conventional ARM B entry is also useful for identifying logo-free homebrew.
    const displacement = new DataView(data.buffer, data.byteOffset).getInt32(0, true) << 8 >> 6;
    const target = 8 + displacement;
    const branch = data[3] === 0xea && target >= 0 && target + 4 <= size;
    return {
        title: field(data, 0xa0, 0xac), code: field(data, 0xac, 0xb0),
        version: data[0xbc], complement, fixed, branch
    };
}

export function previewHeader(data: Uint8Array, size: number) {
    const info = inspectHeader(data, size);
    if (!info.fixed && !info.branch) throw new Error("Unrecognized GBA header. Check the cartridge file.");
    if (!info.complement && info.fixed) throw new Error("Header complement mismatch. Check the cartridge file.");
    return info;
}
