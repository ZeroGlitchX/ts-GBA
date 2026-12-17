import { Bus, gamePakBase, type BusObserver } from "./bus.js";

const N = 0x80000000, Z = 0x40000000, C = 0x20000000, V = 0x10000000, T = 0x20;

function passes(condition: number, status: number) {
    if (condition === 14) return true; // AL
    const negative = !!(status & N), zero = !!(status & Z);
    const carry = !!(status & C), overflow = !!(status & V);
    let pass: boolean;
    switch (condition >>> 1) {
        case 0: pass = zero; break;                         // EQ / NE
        case 1: pass = carry; break;                        // CS / CC
        case 2: pass = negative; break;                     // MI / PL
        case 3: pass = overflow; break;                     // VS / VC
        case 4: pass = carry && !zero; break;               // HI / LS
        case 5: pass = negative === overflow; break;        // GE / LT
        case 6: pass = !zero && negative === overflow; break; // GT / LE
        default: return false;                              // NV on ARMv4T
    }
    return condition & 1 ? !pass : pass;
}

export class Arm7tdmi {
    readonly registers = new Uint32Array(16);
    private status = 0x1f; // Synthetic direct entry in ARM System mode
    private execute = 0;
    private decode = 0;
    private sequential = false;

    private constructor(readonly bus: Bus) {
        this.refill(gamePakBase);
    }

    static directEntry(image: Uint8Array, observe?: BusObserver) {
        return new Arm7tdmi(new Bus(image, observe));
    }

    get cpsr() { return this.status; }
    get thumb() { return (this.status & T) !== 0; }
    get opcode() { return this.execute; }
    get address() { return (this.registers[15] - (this.thumb ? 4 : 8)) >>> 0; }

    private refill(address: number) {
        const width = this.thumb ? 2 : 4;
        const target = (address & -width) >>> 0;
        this.execute = this.bus.fetch(target, this.thumb, false);
        this.decode = this.bus.fetch(target + width, this.thumb, true);
        this.registers[15] = target + 2 * width;
        this.sequential = true;
    }

    // R15 points to fetch while two earlier instructions occupy decode and execute.
    // Even a taken branch fetches the fall-through instruction before refilling.
    step() {
        const next = this.bus.fetch(this.registers[15], this.thumb, this.sequential);
        this.sequential = true;
        const target = this.thumb ? this.executeThumb(this.execute) : this.executeArm(this.execute);
        if (target !== undefined) {
            this.refill(target);
            return;
        }
        this.execute = this.decode;
        this.decode = next;
        this.registers[15] += this.thumb ? 2 : 4;
    }

    private exchange(source: number) {
        const target = this.registers[source];
        this.status = ((this.status & ~T) | ((target & 1) << 5)) >>> 0;
        return target;
    }

    private add(left: number, right: number, flags: boolean) {
        const sum = left + right;
        const result = sum >>> 0;
        if (flags) {
            const overflow = ((left ^ result) & (right ^ result) & N) !== 0;
            this.status = ((this.status & ~(N | Z | C | V)) | (result & N) | (result === 0 ? Z : 0)
                | (sum > 0xffffffff ? C : 0) | (overflow ? V : 0)) >>> 0;
        }
        return result;
    }

    private transfer(load: boolean, rd: number, address: number) {
        if (load) {
            this.registers[rd] = this.bus.loadWord(address);
            this.bus.internalCycle();
        } else {
            this.bus.storeWord(address, this.registers[rd]);
        }
        this.sequential = false;
    }

    private executeArm(op: number): number | undefined {
        if (!passes(op >>> 28, this.status)) return;
        const r = this.registers;
        if ((op & 0x0f000000) === 0x0a000000) return r[15] + ((op << 8) >> 6); // B
        if ((op & 0x0ffffff0) === 0x012fff10) return this.exchange(op & 15); // BX

        const rd = (op >>> 12) & 15;
        const rn = (op >>> 16) & 15;
        if (rd === 15) this.unsupported();
        // Word LDR/STR, pre-indexed immediate offset without writeback.
        if ((op & 0x0f600000) === 0x05000000) {
            const offset = op & 0xfff;
            const address = (r[rn] + (op & 0x800000 ? offset : -offset)) >>> 0;
            this.transfer(!!(op & 0x100000), rd, address);
            return;
        }

        const shift = ((op >>> 8) & 15) * 2;
        const imm = op & 0xff;
        const operand = ((imm >>> shift) | (imm << (32 - shift))) >>> 0;
        const flags = !!(op & 0x100000);
        if ((op & 0x0fef0000) === 0x03a00000) { // MOV(S) immediate
            r[rd] = operand;
            if (flags) {
                const carry = shift ? (operand >>> 2) & C : this.status & C;
                this.status = ((this.status & ~(N | Z | C)) | (operand & N) | (operand === 0 ? Z : 0) | carry) >>> 0;
            }
            return;
        }
        if ((op & 0x0fe00000) === 0x02800000) { // ADD(S) immediate
            r[rd] = this.add(r[rn], operand, flags);
            return;
        }
        this.unsupported();
    }

    private executeThumb(op: number): number | undefined {
        const r = this.registers;
        if ((op & 0xf800) === 0xe000) return r[15] + ((op << 21) >> 20); // B
        if ((op & 0xff87) === 0x4700) return this.exchange((op >>> 3) & 15); // BX
        if ((op & 0xf800) === 0x3000) { // ADDS imm8
            const rd = (op >>> 8) & 7;
            r[rd] = this.add(r[rd], op & 0xff, true);
            return;
        }
        if ((op & 0xf800) === 0x6000) { // STR imm5 scaled to words
            const base = r[(op >>> 3) & 7];
            this.transfer(false, op & 7, (base + (((op >>> 6) & 31) << 2)) >>> 0);
            return;
        }
        this.unsupported();
    }

    private unsupported(): never {
        const addr = this.address.toString(16).padStart(8, "0");
        const code = this.opcode.toString(16).padStart(this.thumb ? 4 : 8, "0");
        throw new Error("Unsupported " + (this.thumb ? "Thumb" : "ARM") + " opcode 0x" + code +
            " at 0x" + addr + " on cycle " + this.bus.cycles);
    }
}
