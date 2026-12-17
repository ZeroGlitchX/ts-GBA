import type { Bus } from "./bus.js";

// Original ARM stub for direct entry. Run the cartridge's handler through the
// ordinary pipeline, banked IRQ stack and SPSR return path.
export function directVectors() {
    const bytes = new Uint8Array(0x4000);
    const view = new DataView(bytes.buffer);
    [
        0xe92d500f, // STMDB sp!, {r0-r3,r12,lr}
        0xe3a00301, // MOV r0, #0x04000000
        0xe28fe000, // ADD lr, pc, #0
        0xe510f004, // LDR pc, [r0, #-4] (mirror of 03007FFC)
        0xe8bd500f, // LDMIA sp!, {r0-r3,r12,lr}
        0xe25ef004  // SUBS pc, lr, #4
    ].forEach((word, i) => view.setUint32(0x18 + 4 * i, word, true));
    return bytes;
}

function copy(bus: Bus, r: Uint32Array, fast: boolean) {
    const fill = !!(r[2] & 0x1000000);
    const word = fast || !!(r[2] & 0x4000000);
    const width = word ? 4 : 2;
    let src = r[0] & -width, dst = r[1] & -width;
    let count = r[2] & 0x1fffff;
    if (fast) count = (count + 7) & ~7;
    let value = 0;
    for (let i = 0; i < count; i++) {
        if (!fill || i === 0) value = word ? bus.loadWord(src) : bus.loadHalf(src);
        if (word) bus.storeWord(dst, value);
        else bus.storeHalf(dst, value);
        src += width;
        dst += width;
    }
}

// The VRAM variants pack bytes into halfwords. A back-reference may point
// at the pending low byte, including overlapping copies with distance one.
function unpack(bus: Bus, src: number, dst: number, rle: boolean, half: boolean) {
    const header = bus.loadWord(src);
    const size = header >>> 8;
    if ((header & 0xf0) !== (rle ? 0x30 : 0x10) || size > 0x40000) {
        throw new Error("Invalid compressed data at 0x" + src.toString(16));
    }
    src += 4;
    let written = 0, low = 0;
    function emit(byte: number) {
        if (!half) bus.storeByte(dst + written, byte);
        else if (written & 1) bus.storeHalf(dst + written - 1, low | (byte << 8));
        else low = byte;
        written++;
    }
    while (written < size) {
        const flag = bus.loadByte(src++);
        if (rle) {
            const repeat = flag & 128;
            const count = (flag & 127) + (repeat ? 3 : 1);
            const byte = repeat ? bus.loadByte(src++) : 0;
            for (let i = 0; i < count && written < size; i++) emit(repeat ? byte : bus.loadByte(src++));
            continue;
        }
        for (let bit = 128; bit && written < size; bit >>= 1) {
            const block = bus.loadByte(src++);
            if (!(flag & bit)) {
                emit(block);
                continue;
            }
            const distance = ((block & 15) << 8) + bus.loadByte(src++) + 1;
            if (distance > written) throw new Error("Invalid LZ77 distance at 0x" + (src - 2).toString(16));
            for (let n = (block >>> 4) + 3; n && written < size; n--) {
                emit(half && (written & 1) && distance === 1 ? low : bus.loadByte(dst + written - distance));
            }
        }
    }
    if (half && (written & 1)) bus.storeHalf(dst + written - 1, low);
}

const interruptCheck = 0x03007ff8;

export class DirectServices {
    private mask = 0;

    // IntrWait uses the BIOS work area updated by cartridge IRQ handlers, not IF.
    resume(bus: Bus) {
        if (!this.mask) return;
        const flags = bus.loadHalf(interruptCheck);
        if (flags & this.mask) {
            bus.storeHalf(interruptCheck, flags & ~this.mask);
            this.mask = 0;
        } else bus.io.halted = true;
    }

    invoke(id: number, r: Uint32Array, bus: Bus, pc: number) {
        switch (id) {
            case 2: // Halt
                bus.io.halted = true;
                break;
            case 4: // IntrWait
            case 5: // VBlankIntrWait
                this.mask = id === 5 ? 1 : r[1] & 0x3fff;
                bus.io.ime = 1;
                if (id === 5 || r[0]) bus.storeHalf(interruptCheck, bus.loadHalf(interruptCheck) & ~this.mask);
                this.resume(bus);
                break;
            case 6: // Div
            case 7: { // DivArm
                const a = r[id === 6 ? 0 : 1] | 0, b = r[id === 6 ? 1 : 0] | 0;
                const quotient = b ? Math.trunc(a / b) : a < 0 ? -1 : 1;
                r[0] = quotient;
                r[1] = b ? a % b : a;
                r[3] = Math.abs(quotient);
                break;
            }
            case 8: // Sqrt
                r[0] = Math.floor(Math.sqrt(r[0]));
                break;
            case 0x0b: // CpuSet
            case 0x0c: // CpuFastSet
                copy(bus, r, id === 0x0c);
                break;
            case 0x11: case 0x12: // LZ77
            case 0x14: case 0x15: // Run-length
                unpack(bus, r[0], r[1], id >= 0x14, id === 0x12 || id === 0x15);
                break;
            case 0x1f: { // MidiKey2Freq, fine pitch is in 1/256 semitones
                const key = (r[1] & 255) + (r[2] & 255) / 256;
                r[0] = bus.loadWord(r[0] + 4) * 2 ** ((key - 180) / 12);
                break;
            }
            default:
                throw new Error("Unsupported direct-entry SWI 0x" + id.toString(16).padStart(2, "0")
                    + " at 0x" + pc.toString(16).padStart(8, "0") + " on cycle " + bus.cycles);
        }
    }
}
