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

function resetRam(bus: Bus, mask: number) {
    const io = 0x04000000;
    bus.storeHalf(io, 0x80); // forced blank even if no other flags are set
    function clear(base: number, size: number) {
        for (let i = 0; i < size; i += 4) bus.storeWord(base + i, 0);
    }
    if (mask & 1) clear(0x02000000, 0x40000);
    if (mask & 2) clear(0x03000000, 0x7e00); // preserve BIOS work area and stacks
    if (mask & 4) clear(0x05000000, 0x400);
    if (mask & 8) clear(0x06000000, 0x18000);
    if (mask & 16) clear(0x07000000, 0x400);
    // Serial I/O (bit 5) has no attached link device.
    if (mask & 64) {
        bus.storeHalf(io + 0x84, 0);
        bus.storeHalf(io + 0x82, 0x8800);
        bus.storeHalf(io + 0x88, 0x200);
        bus.io.sound.clearWave();
    }
    if (mask & 128) {
        clear(io + 4, 0x54);
        for (const offset of [0x20, 0x26, 0x30, 0x36]) bus.storeHalf(io + offset, 256);
        clear(io + 0xb0, 0x30);
        clear(io + 0x100, 16);
        bus.storeHalf(io + 0x132, 0);
        bus.storeWord(io + 0x200, 0x3fff0000);
        bus.storeHalf(io + 0x208, 0);
    }
}

// High angle byte selects a signed 1.14 coefficient. The matrix is 8.8.
const sine = Int16Array.from({ length: 256 }, (_, i) => Math.sin(i * Math.PI / 128) * 16384);
function affine(bus: Bus, r: Uint32Array, object: boolean) {
    let src = r[0], dst = r[1];
    const stride = object ? r[3] : 2;
    if (r[2] > 0x10000) throw new Error("Invalid affine count.");
    for (let i = 0; i < r[2]; i++) {
        const param = src + (object ? 0 : 12);
        const sx = bus.loadSignedHalf(param), sy = bus.loadSignedHalf(param + 2);
        const angle = bus.loadHalf(param + 4) >> 8;
        const sin = sine[angle], cos = sine[(angle + 64) & 255];
        const a = sx * cos >> 14, b = -(sx * sin >> 14);
        const c = sy * sin >> 14, d = sy * cos >> 14;
        for (const term of [a, b, c, d]) {
            bus.storeHalf(dst, term);
            dst += stride;
        }
        if (!object) {
            const x = bus.loadSignedHalf(src + 8), y = bus.loadSignedHalf(src + 10);
            bus.storeWord(dst, bus.loadWord(src) - a * x - b * y);
            bus.storeWord(dst + 4, bus.loadWord(src + 4) - c * x - d * y);
            dst += 8;
        }
        src += object ? 8 : 20;
    }
}

function huffman(bus: Bus, src: number, dst: number) {
    const header = bus.loadWord(src), width = header & 15, size = header >>> 8;
    if ((header & 240) !== 0x20 || (width !== 4 && width !== 8) || size > 0x40000) {
        throw new Error("Invalid Huffman header.");
    }
    const root = src + 5;
    const end = src + 4 + 2 * (bus.loadByte(src + 4) + 1);
    src = end;
    let input = 0, left = 0;
    for (let pos = 0; pos < size; pos += 4) {
        let output = 0;
        for (let shift = 0; shift < 32; shift += width) {
            let node = root;
            while (true) {
                if (!left) {
                    input = bus.loadWord(src);
                    src += 4;
                    left = 32;
                }
                const branch = (input >>> --left) & 1;
                const flags = bus.loadByte(node);
                node = (node & ~1) + 2 * ((flags & 63) + 1) + branch;
                if (node >= end || node < root) throw new Error("Invalid Huffman tree.");
                if (flags & (128 >> branch)) break;
            }
            output |= (bus.loadByte(node) & ((1 << width) - 1)) << shift;
        }
        bus.storeWord(dst + pos, output);
    }
}

function unfilter(bus: Bus, src: number, dst: number, id: number) {
    const header = bus.loadWord(src), size = header >>> 8;
    const half = id === 0x18;
    if ((header & 255) !== (half ? 0x82 : 0x81) || size > 0x40000) throw new Error("Invalid differential data.");
    let sum = 0, low = 0;
    for (let i = 0; i < size; i += half ? 2 : 1) {
        if (half) bus.storeHalf(dst + i, sum += bus.loadHalf(src + 4 + i));
        else {
            sum = (sum + bus.loadByte(src + 4 + i)) & 255;
            if (id === 0x16) bus.storeByte(dst + i, sum);
            else if (i & 1) bus.storeHalf(dst + i - 1, low | (sum << 8));
            else low = sum;
        }
    }
}

const interruptCheck = 0x03007ff8;

export class DirectServices {
    private mask = 0;
    private irqDepth = 0;

    // Cartridge handlers can re-enable IRQs while a BIOS wait is suspended.
    // A nested return resumes the interrupted handler, which may still need
    // to set the BIOS flag before the waiting caller can continue.
    enterIrq() {
        if (this.mask) this.irqDepth++;
    }

    leaveIrq(bus: Bus) {
        if (!this.mask) return;
        if (this.irqDepth) this.irqDepth--;
        if (!this.irqDepth) this.resume(bus);
    }

    // IntrWait uses the BIOS work area updated by cartridge IRQ handlers, not IF.
    private resume(bus: Bus) {
        if (!this.mask) return;
        const flags = bus.loadHalf(interruptCheck);
        if (flags & this.mask) {
            bus.storeHalf(interruptCheck, flags & ~this.mask);
            this.mask = 0;
        } else bus.io.halted = true;
    }

    invoke(id: number, r: Uint32Array, bus: Bus, pc: number) {
        switch (id) {
            case 1: // RegisterRamReset
                resetRam(bus, r[0]);
                break;
            case 2: // Halt
                bus.io.halted = true;
                break;
            case 4: // IntrWait
            case 5: // VBlankIntrWait
                this.irqDepth = 0;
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
            case 0x0e: case 0x0f: // BgAffineSet, ObjAffineSet
                affine(bus, r, id === 0x0f);
                break;
            case 0x13: // HuffUnComp
                huffman(bus, r[0], r[1]);
                break;
            case 0x11: case 0x12: // LZ77
            case 0x14: case 0x15: // Run-length
                unpack(bus, r[0], r[1], id >= 0x14, id === 0x12 || id === 0x15);
                break;
            case 0x16: case 0x17: case 0x18:
                unfilter(bus, r[0], r[1], id);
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
