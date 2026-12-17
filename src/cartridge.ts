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

export type Backup = "SRAM" | "EEPROM" | "Flash";

// Scan the complete image for versioned library signatures without converting a
// 32 MiB ROM to a string. Conflicting signatures cannot identify a save device.
function backupType(image: Uint8Array) {
    let found: string | undefined;
    for (let i = image.indexOf(0x56); i >= 0 && i + 3 < image.length; i = image.indexOf(0x56, i + 1)) {
        if (image[i - 1] !== 0x5f) continue;
        const name = String.fromCharCode(...image.subarray(Math.max(0, i - 9), i + 4));
        const tag = /(SRAM(?:_F)?|EEPROM|FLASH(?:512|1M)?)_V[0-9]{3}$/.exec(name)?.[1];
        if (!tag) continue;
        const current = tag.startsWith("SRAM") ? "SRAM" : tag === "FLASH512" ? "FLASH" : tag;
        if (found && found !== current) return "Unknown";
        found = current;
    }
    return found;
}

export function inspectImage(bytes: Uint8Array, expectedSize = bytes.length) {
    if (bytes.length !== expectedSize) throw new Error("Incomplete cartridge read.");
    const info = previewHeader(bytes, bytes.length);
    if (bytes.length < headerSize + 4) throw new Error("Incomplete cartridge payload.");
    if (!info.branch) throw new Error("Cartridge entry must branch into the supplied ROM.");
    if (!info.complement) throw new Error("Header complement mismatch. Check the cartridge file.");
    const tag = backupType(bytes);
    // Contra Advance / Contra Hard Spirits uses passwords. Only apply this
    // fallback without a marker. Real or conflicting tags take precedence.
    const passwords = tag === undefined && /^AAW[EPJ]$/.test(info.code);
    const backup: Backup | "Password" | "Unknown" = tag?.startsWith("FLASH") ? "Flash"
        : tag === "SRAM" || tag === "EEPROM" ? tag : passwords ? "Password" : "Unknown";
    const capacity = tag === "FLASH1M" ? 131072 : backup === "Flash" ? 65536
        : backup === "SRAM" ? 32768 : backup === "EEPROM" ? 8192 : 0;
    return { ...info, backup, capacity };
}
