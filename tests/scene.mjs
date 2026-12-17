import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixture } from "./fixture.mjs";

// A small, logo-free ARM cartridge. DMA3 copies two mode 4 landscapes from
// ROM. Start brings nightfall, B brings sunrise. The sky survives a reset.
export function scene() {
    const rom = Buffer.alloc(0x400 + 0x14000);
    fixture("TWIN PEAKS").copy(rom);
    rom.write("SRAM_V111", 0x300);
    const colors = [0x7f06, 0x7fee, 0x7fff, 0x51e6, 0x2542, 0x3a06, 0x32ff, 0x7ac4,
        0x2822, 0x4466, 0x735b, 0x34a4, 0x1421, 0x2062, 0x6bff, 0x2421];
    for (let night = 0; night < 2; night++) {
        for (let y = 0; y < 160; y++) {
            for (let x = 0; x < 240; x++) {
                let ink = y < 52 ? 0 : 1;
                if (night && (x * 79 + y * 157 + x * y * 3) % 467 === 5) ink = 2;
                if ((x - (night ? 44 : 190)) ** 2 + (y - 32) ** 2 < 196) ink = 6;
                const slope = Math.min(46 + Math.abs(x - 95), 61 + Math.abs(x - 150));
                if (y >= slope) ink = y < 72 - (x % 11) ? 2 : 3;
                if (y >= 90 + Math.floor(x / 16) % 4) ink = 5;
                if (y >= 113 - Math.floor(Math.abs(120 - x) / 4)) ink = 4;
                if (y > 124) ink = (x + y * 13) % 47 < 6 ? 1 : 7;
                rom[0x400 + night * 0xa000 + y * 240 + x] = ink + night * 8;
            }
        }
    }

    let pc = 0xc0, pool = 0x200;
    function emit(word) {
        rom.writeUInt32LE(word >>> 0, pc);
        pc += 4;
    }
    function literal(register, value) {
        emit(0xe59f0000 | register << 12 | (pool - pc - 8)); // LDR from literal pool
        rom.writeUInt32LE(value >>> 0, pool);
        pool += 4;
    }
    function write(offset, value) {
        literal(1, value);
        emit(0xe5801000 | offset); // STR r1, [r0, offset]
    }
    literal(0, 0x05000000);
    for (let i = 0; i < colors.length; i += 2) write(i * 2, colors[i] | colors[i + 1] << 16);
    literal(0, 0x04000000);
    write(0, 0x80);         // forced blank during upload
    write(0xd4, 0x08000400);
    write(0xd8, 0x06000000);
    write(0xdc, 0x84005000);
    write(0x84, 128);       // audio master, pulse 1 to both sides
    write(0x80, 0x00021177);
    write(0x60, 0x80800000);
    write(0x64, 0x86d6);
    write(4, 8);            // VBlank interrupt, IME remains clear
    write(0x200, 1);
    literal(5, 0x0e000000);
    literal(4, 0x404);
    emit(0xe5d52000);       // LDRB r2, [r5]
    emit(0xe3520010);       // CMP r2, #16
    emit(0x03844010);       // ORREQ r4, r4, #16
    const loop = pc;
    emit(0xef020000);       // SWI Halt
    write(0x200, 0x00010001); // acknowledge IF, keep IE
    emit(0xe5902130);       // LDR r2, [r0, #KEYINPUT]
    emit(0xe3120008);       // TST r2, #Start
    emit(0x03844010);       // ORREQ r4, r4, #16
    emit(0xe3120002);       // TST r2, #B
    emit(0x03c44010);       // BICEQ r4, r4, #16
    emit(0xe5804000);       // STR r4, [r0]
    emit(0xe2043010);       // AND r3, r4, #16
    emit(0xe5c53000);       // STRB r3, [r5]
    emit(0xea000000 | ((loop - pc - 8) >> 2 & 0xffffff));
    if (pc > 0x200 || pool > 0x300) throw new Error("Scene program overlaps its data");
    return rom;
}

export function input(frame) {
    if (frame >= 20 && frame < 25) return 8;
    if (frame >= 90 && frame < 95) return 2;
    return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    mkdirSync("dist", { recursive: true });
    writeFileSync("dist/Twin-Peaks.gba", scene());
    console.log("Load dist/Twin-Peaks.gba and press Start for night or B for day.");
}
