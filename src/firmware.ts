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
            default:
                throw new Error("Unsupported direct-entry SWI 0x" + id.toString(16).padStart(2, "0")
                    + " at 0x" + pc.toString(16).padStart(8, "0") + " on cycle " + bus.cycles);
        }
    }
}
