import type { BackupChip } from "./backup.js";
import { Bus, gamePakBase, type BusObserver } from "./bus.js";
import { ArmState, I, T, C, N, Z, V, irq, supervisor, undef, multiplyCycles, ror } from "./armState.js";
import { DirectServices, directVectors } from "./firmware.js";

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

// Transfer codes follow Thumb format 8. Both instruction sets share the bus paths.
const STR = 0, STRH = 1, STRB = 2, LDRSB = 3, LDR = 4, LDRH = 5, LDRB = 6, LDRSH = 7;

export class Arm7tdmi extends ArmState {
    private execute = 0;
    private decode = 0;
    private sequential = false;

    private constructor(readonly bus: Bus, private readonly services?: DirectServices) {
        super();
        if (services) {
            this.seedStacks();
            bus.setBiosLatch(0xe129f000);
            this.refill(gamePakBase);
        } else {
            this.setStatus(0xd3);
            this.refill(0);
        }
    }

    static directEntry(image: Uint8Array, observe?: BusObserver, chip?: Uint8Array | BackupChip) {
        if (image.length < 8) throw new RangeError("Direct entry needs two ARM words");
        return new Arm7tdmi(new Bus(image, observe, directVectors(), chip), new DirectServices());
    }

    static reset(image: Uint8Array, bios: Uint8Array, observe?: BusObserver, chip?: Uint8Array | BackupChip) {
        if (!bios) throw new RangeError("Reset requires a local BIOS");
        return new Arm7tdmi(new Bus(image, observe, bios, chip));
    }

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

    // One instruction, exception entry, or bounded sleep until the next device edge.
    step() {
        const io = this.bus.io;
        if (this.bus.serviceDma()) {
            this.sequential = false;
            if (io.nextDma()) return;
        }
        if (io.halted && !io.wake) {
            this.bus.idle();
            return;
        }
        io.halted = false;
        if (io.irq && !(this.status & I)) {
            this.services?.enterIrq();
            this.bus.fetch(this.registers[15], this.thumb, this.sequential);
            this.refill(this.exception(irq, 0x18, this.address + 4));
            return;
        }
        // R15 addresses the concurrent fetch, including the discarded fetch on branches.
        const pc = this.registers[15];
        const next = this.bus.fetch(pc, this.thumb, this.sequential || this.bus.hasStream(pc));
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

    private restore() {
        const returning = this.mode === irq;
        this.setStatus(this.spsr);
        if (returning && this.services) {
            this.bus.setBiosLatch(0xe55ec002);
            this.services.leaveIrq(this.bus);
        }
    }

    private softwareInterrupt(id: number) {
        if (!this.services) return this.exception(supervisor, 8, this.address + (this.thumb ? 2 : 4));
        this.services.invoke(id, this.registers, this.bus, this.address);
        this.bus.setBiosLatch(0xe3a02004);
        this.sequential = false;
        return undefined;
    }

    private undefinedInstruction() {
        if (!this.services) return this.exception(undef, 4, this.address + (this.thumb ? 2 : 4));
        const addr = this.address.toString(16).padStart(8, "0");
        const code = this.opcode.toString(16).padStart(this.thumb ? 4 : 8, "0");
        throw new Error("Undefined " + (this.thumb ? "Thumb" : "ARM") + " opcode 0x" + code
            + " at 0x" + addr + " on cycle " + this.bus.cycles);
    }

    private transfer(kind: number, rd: number, address: number) {
        this.sequential = false;
        const r = this.registers, bus = this.bus;
        const source = r[rd] + (rd === 15 ? 4 : 0);
        switch (kind) {
            case STR: bus.storeWord(address, source); return undefined;
            case STRH: bus.storeHalf(address, source); return undefined;
            case STRB: bus.storeByte(address, source); return undefined;
            case LDRSB: r[rd] = (bus.loadByte(address) << 24) >> 24; break;
            case LDR: r[rd] = bus.loadWord(address); break;
            case LDRH: r[rd] = bus.loadHalf(address); break;
            case LDRB: r[rd] = bus.loadByte(address); break;
            case LDRSH: r[rd] = bus.loadSignedHalf(address); break;
        }
        bus.internalCycle();
        return rd === 15 ? r[15] : undefined;
    }

    private single(op: number, half: boolean) {
        const rd = (op >>> 12) & 15, rn = (op >>> 16) & 15;
        const load = !!(op & 0x100000), pre = !!(op & 0x1000000);
        const r = this.registers;
        let kind, offset;
        if (half) {
            const type = (op >>> 5) & 3;
            if (!type || (!load && type !== 1)) return this.undefinedInstruction();
            kind = !load ? STRH : type === 1 ? LDRH : type === 2 ? LDRSB : LDRSH;
            offset = op & 0x400000 ? ((op >>> 4) & 0xf0) | (op & 15) : r[op & 15];
        } else {
            if ((op & 0x2000010) === 0x2000010) return this.undefinedInstruction();
            kind = (load ? LDR : STR) | ((op & 0x400000) ? 2 : 0);
            offset = op & 0x2000000 ? this.shift(r[op & 15], (op >>> 5) & 3, (op >>> 7) & 31, false) : op & 0xfff;
        }
        const adjusted = r[rn] + (op & 0x800000 ? offset : -offset);
        const target = this.transfer(kind, rd, pre ? adjusted : r[rn]);
        if ((!pre || (op & 0x200000)) && !(load && rn === rd)) r[rn] = adjusted;
        return target;
    }

    private block(list: number, rn: number, load: boolean, up: boolean, pre: boolean, writeback: boolean, s: boolean) {
        const r = this.registers, base = r[rn];
        let count = 0;
        for (let bits = list; bits; bits &= bits - 1) count++;
        // Empty list transfers PC alone but adjusts the base as if all 16 were present.
        if (!list) list = 0x8000;
        const end = base + (up ? 4 : -4) * (count || 16);
        const returns = load && !!(list & 0x8000);
        const userBank = s && !returns;
        let address = (up ? base : end) + (pre === up ? 4 : 0);
        let sequential = false;
        for (let i = 0; i < 16; i++) {
            if (!(list & (1 << i))) continue;
            if (load) {
                const value = this.bus.loadMultiple(address, sequential);
                if (userBank) this.writeUser(i, value);
                else r[i] = value;
            } else {
                let value = userBank ? this.readUser(i) : r[i];
                if (i === 15) value = r[15] + (this.thumb ? 2 : 4);
                else if (i === rn && writeback && sequential) value = end;
                this.bus.storeWord(address, value, sequential);
            }
            sequential = true;
            address += 4;
        }
        if (writeback && !(load && (list & (1 << rn)))) r[rn] = end;
        if (load) this.bus.internalCycle();
        this.sequential = false;
        if (returns && s) this.restore();
        return returns ? r[15] : undefined;
    }

    private swap(op: number) {
        const r = this.registers, rd = (op >>> 12) & 15;
        const address = r[(op >>> 16) & 15], source = r[op & 15];
        if (op & 0x400000) {
            r[rd] = this.bus.loadByte(address);
            this.bus.storeByte(address, source);
        } else {
            r[rd] = this.bus.loadWord(address);
            this.bus.storeWord(address, source);
        }
        this.bus.internalCycle();
        this.sequential = false;
    }

    private multiply(op: number, long: boolean) {
        const r = this.registers, hi = (op >>> 16) & 15, lo = (op >>> 12) & 15;
        const a = r[op & 15], b = r[(op >>> 8) & 15];
        const accumulate = !!(op & 0x200000), signed = !!(op & 0x400000);
        this.bus.internalCycle(multiplyCycles(b, !long || signed) + Number(long) + Number(accumulate));
        if (long) {
            let result = BigInt(signed ? a | 0 : a) * BigInt(signed ? b | 0 : b);
            if (accumulate) result += (BigInt(r[hi]) << 32n) | BigInt(r[lo]);
            r[hi] = Number(result >> 32n);
            r[lo] = Number(result & 0xffffffffn);
        } else r[hi] = Math.imul(a, b) + (accumulate ? r[lo] : 0);
        if (op & 0x100000) this.nz(r[hi], !r[hi] && (!long || !r[lo]));
    }

    private dataProcessing(op: number) {
        const r = this.registers, rd = (op >>> 12) & 15, rn = (op >>> 16) & 15;
        const code = (op >>> 21) & 15, test = code >= 8 && code <= 11;
        const flags = !!(op & 0x100000) && (test || rd !== 15);
        let a = r[rn], b;
        if (op & 0x2000000) {
            const rotation = (op >>> 7) & 30;
            b = ror(op & 0xff, rotation);
            this.shiftCarry = rotation ? b >>> 31 : this.carry;
        } else {
            const rm = op & 15, byRegister = !!(op & 16);
            const amount = byRegister ? r[(op >>> 8) & 15] & 255 : (op >>> 7) & 31;
            let source = r[rm];
            if (byRegister) {
                this.bus.internalCycle();
                if (rm === 15) source = (source + 4) >>> 0;
                if (rn === 15) a = (a + 4) >>> 0;
            }
            b = this.shift(source, (op >>> 5) & 3, amount, byRegister);
        }
        let value: number;
        switch (code) {
            case 0: case 8: value = a & b; break; // AND / TST
            case 1: case 9: value = a ^ b; break; // EOR / TEQ
            case 2: case 10: value = this.add(a, ~b, 1, flags); break; // SUB / CMP
            case 3: value = this.add(b, ~a, 1, flags); break;
            case 4: case 11: value = this.add(a, b, 0, flags); break; // ADD / CMN
            case 5: value = this.add(a, b, this.carry, flags); break;
            case 6: value = this.add(a, ~b, this.carry, flags); break;
            case 7: value = this.add(b, ~a, this.carry, flags); break;
            case 12: value = a | b; break;
            case 13: value = b; break;
            case 14: value = a & ~b; break;
            default: value = ~b;
        }
        if (flags && (code < 2 || code === 8 || code === 9 || code >= 12)) this.logical(value, this.shiftCarry);
        if (test) {
            // ARM7 test encodings with Rd=PC transfer SPSR without branching.
            if (rd === 15) this.restore();
            return undefined;
        }
        if (rd === 15) {
            if (op & 0x100000) this.restore();
            return value;
        }
        r[rd] = value;
        return undefined;
    }

    private executeArm(op: number): number | undefined {
        if (!passes(op >>> 28, this.status)) return;
        const r = this.registers;
        switch ((op >>> 25) & 7) {
            case 0: case 1: {
                if ((op & 0x0ffffff0) === 0x012fff10) return this.exchange(op & 15);
                if ((op & 0x0fbf0fff) === 0x010f0000) {
                    r[(op >>> 12) & 15] = op & 0x400000 ? this.spsr : this.status;
                    return;
                }
                if ((op & 0x0fb0fff0) === 0x0120f000 || (op & 0x0fb0f000) === 0x0320f000) {
                    const value = op & 0x2000000 ? ror(op & 255, (op >>> 7) & 30) : r[op & 15];
                    this.writePsr(!!(op & 0x400000), (op >>> 16) & 15, value);
                    return;
                }
                if ((op & 0x0fc000f0) === 0x00000090) { this.multiply(op, false); return; }
                if ((op & 0x0f8000f0) === 0x00800090) { this.multiply(op, true); return; }
                if ((op & 0x0fb00ff0) === 0x01000090) { this.swap(op); return; }
                if ((op & 0x02000090) === 0x90) return this.single(op, true);
                if ((op & 0x01900000) === 0x01000000) return this.undefinedInstruction();
                return this.dataProcessing(op);
            }
            case 2: case 3: return this.single(op, false);
            case 4:
                return this.block(op & 0xffff, (op >>> 16) & 15, !!(op & 0x100000), !!(op & 0x800000),
                    !!(op & 0x1000000), !!(op & 0x200000), !!(op & 0x400000));
            case 5:
                if (op & 0x1000000) r[14] = r[15] - 4;
                return r[15] + ((op << 8) >> 6);
            case 7:
                if (op & 0x1000000) return this.softwareInterrupt((op >>> 16) & 255);
                return this.undefinedInstruction();
            default: return this.undefinedInstruction();
        }
    }

    private thumbAlu(op: number) {
        const r = this.registers, rd = op & 7;
        const a = r[rd], b = r[(op >>> 3) & 7], code = (op >>> 6) & 15;
        switch (code) {
            case 0: r[rd] = this.nz(a & b); break;
            case 1: r[rd] = this.nz(a ^ b); break;
            case 2: case 3: case 4: case 7: {
                this.bus.internalCycle();
                const value = this.shift(a, code === 7 ? 3 : code - 2, b & 255, true);
                r[rd] = this.logical(value, this.shiftCarry);
                break;
            }
            case 5: r[rd] = this.add(a, b, this.carry); break;
            case 6: r[rd] = this.add(a, ~b, this.carry); break;
            case 8: this.nz(a & b); break;
            case 9: r[rd] = this.add(0, ~b, 1); break;
            case 10: this.add(a, ~b, 1); break;
            case 11: this.add(a, b); break;
            case 12: r[rd] = this.nz(a | b); break;
            case 13:
                this.bus.internalCycle(multiplyCycles(a));
                r[rd] = this.nz(Math.imul(a, b));
                break;
            case 14: r[rd] = this.nz(a & ~b); break;
            case 15: r[rd] = this.nz(~b); break;
        }
    }

    private executeThumb(op: number): number | undefined {
        const r = this.registers, rd = op & 7, rs = (op >>> 3) & 7, rn = (op >>> 8) & 7;
        const imm = op & 255, offset = (op >>> 6) & 31;
        switch (op >>> 12) {
            case 0: case 1:
                if (op < 0x1800) {
                    const result = this.shift(r[rs], op >>> 11, offset, false);
                    r[rd] = this.logical(result, this.shiftCarry);
                } else {
                    const value = op & 0x400 ? offset & 7 : r[offset & 7];
                    r[rd] = op & 0x200 ? this.add(r[rs], ~value, 1) : this.add(r[rs], value);
                }
                return;
            case 2:
                if (op & 0x800) this.add(r[rn], ~imm, 1);
                else r[rn] = this.nz(imm);
                return;
            case 3:
                r[rn] = op & 0x800 ? this.add(r[rn], ~imm, 1) : this.add(r[rn], imm);
                return;
            case 4: {
                if (op & 0x800) return this.transfer(LDR, rn, (r[15] & ~3) + imm * 4);
                if (!(op & 0x400)) { this.thumbAlu(op); return; }
                const dst = rd | ((op >>> 4) & 8), src = (op >>> 3) & 15;
                switch ((op >>> 8) & 3) {
                    case 0: r[dst] += r[src]; break;
                    case 1: this.add(r[dst], ~r[src], 1); return;
                    case 2: r[dst] = r[src]; break;
                    case 3: return op & 0x80 ? this.undefinedInstruction() : this.exchange(src);
                }
                return dst === 15 ? r[15] : undefined;
            }
            case 5: return this.transfer((op >>> 9) & 7, rd, r[rs] + r[offset & 7]);
            case 6: case 7:
                return this.transfer(((op >>> 9) & 4) | ((op >>> 11) & 2), rd, r[rs] + offset * (op & 0x1000 ? 1 : 4));
            case 8: return this.transfer(op & 0x800 ? LDRH : STRH, rd, r[rs] + offset * 2);
            case 9: return this.transfer(op & 0x800 ? LDR : STR, rn, r[13] + imm * 4);
            case 10:
                r[rn] = (op & 0x800 ? r[13] : r[15] & ~3) + imm * 4;
                return;
            case 11: {
                if ((op & 0xff00) === 0xb000) {
                    r[13] += (op & 0x7f) * (op & 0x80 ? -4 : 4);
                    return;
                }
                if ((op & 0xf600) !== 0xb400) return this.undefinedInstruction();
                const pop = !!(op & 0x800);
                const extra = op & 0x100 ? (pop ? 0x8000 : 0x4000) : 0;
                return this.block(imm | extra, 13, pop, pop, !pop, true, false);
            }
            case 12: return this.block(imm, rn, !!(op & 0x800), true, false, true, false);
            case 13: {
                const cond = (op >>> 8) & 15;
                if (cond === 15) return this.softwareInterrupt(imm);
                if (cond === 14) return this.undefinedInstruction();
                return passes(cond, this.status) ? r[15] + ((imm << 24) >> 23) : undefined;
            }
            case 14:
                if (op & 0x800) return this.undefinedInstruction();
                return r[15] + ((op << 21) >> 20);
            default: // BL prefix and suffix are separate instructions.
                if (!(op & 0x800)) {
                    r[14] = r[15] + ((op << 21) >> 9);
                    return;
                }
                const target = r[14] + (op & 0x7ff) * 2;
                r[14] = (r[15] - 2) | 1;
                return target;
        }
    }
}
