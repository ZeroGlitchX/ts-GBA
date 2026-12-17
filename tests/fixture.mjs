// Generated header and idle branch. No commercial data, logo, or firmware.
export function fixture(name = "LIGHTHOUSE") {
    const data = Buffer.alloc(256);
    data.writeUInt32LE(0xea00002e);
    data.write(name, 0xa0, 12, "ascii");
    data.write("TSTE", 0xac, "ascii");
    data[0xb2] = 0x96;
    data[0xbc] = 2;
    data[0xbd] = -data.subarray(0xa0, 0xbd).reduce((a, b) => a + b, 0x19);
    data.writeUInt32LE(0xeafffffe, 0xc0); // B .
    return data;
}

// Direct-entry program from docs/TECHNICAL.md. Padding allows speculative fetches.
export function probe() {
    const image = fixture("ARM TO THUMB");
    const arm = [
        0xe3a00403, // MOV r0, #0x03000000
        0xe3a0102a, // MOV r1, #42
        0xe5801000, // STR r1, [r0]
        0xe5902000, // LDR r2, [r0]
        0xe28f3001, // ADD r3, pc, #1
        0xe12fff13  // BX r3
    ];
    arm.forEach((word, i) => image.writeUInt32LE(word, 0xc0 + i * 4));
    image.writeUInt16LE(0x3201, 0xd8); // ADDS r2, #1
    image.writeUInt16LE(0x6042, 0xda); // STR r2, [r0, #4]
    image.writeUInt16LE(0xe7fe, 0xdc); // B .
    return image;
}

// An unsupported service after two VBlanks exercises a live execution fault.
export function lateTrap() {
    const image = fixture("LATE TRAP");
    [
        0xe3a00301, // MOV r0, #0x04000000
        0xe3a01008, 0xe5801004, // enable VBlank in DISPSTAT
        0xe3a01001, 0xe5801200, // IE = 1
        0xef020000, // Halt
        0xe3811801, 0xe5801200, // acknowledge IF alongside IE
        0xef020000, // Halt again
        0xefff0000
    ].forEach((word, i) => image.writeUInt32LE(word, 0xc0 + i * 4));
    return image;
}
