import { maxRomSize } from "./cartridge.js";

export const gamePakBase = 0x08000000;
const iwramBase = 0x03000000;

export type BusEvent =
    | { cycle: number; clocks: number; kind: "fetch" | "read" | "write"; address: number;
        width: 16 | 32; sequential: boolean; value: number }
    | { cycle: number; clocks: number; kind: "internal" };

export type BusObserver = (event: BusEvent) => void;

// Direct-entry profile. No BIOS, Game Pak prefetch, DMA or configurable WAITCNT yet.
export class Bus {
    private readonly rom: DataView;
    private readonly ram = new DataView(new ArrayBuffer(32 * 1024));
    cycles = 0;

    constructor(image: Uint8Array, private readonly observe?: BusObserver) {
        if (!image.length || image.length > maxRomSize) throw new RangeError("Invalid Game Pak size");
        this.rom = new DataView(image.buffer, image.byteOffset, image.byteLength);
    }

    private transfer(kind: "fetch" | "read" | "write", address: number, value: number,
                     width: 16 | 32, sequential: boolean, clocks: number) {
        this.observe?.({ cycle: this.cycles, clocks, kind, address, value, width, sequential });
        this.cycles += clocks;
        return value;
    }

    internalCycle() {
        this.observe?.({ cycle: this.cycles, clocks: 1, kind: "internal" });
        this.cycles++;
    }

    // WS0 uses 4/2 waits plus the transfer clock. The second half of a word is sequential.
    private romHalfword(address: number, sequential: boolean, kind: "fetch" | "read") {
        const value = this.rom.getUint16(address - gamePakBase, true);
        const burst = sequential && (address & 0x1ffff) !== 0;
        return this.transfer(kind, address, value, 16, burst, burst ? 3 : 5);
    }

    private read(address: number, width: 16 | 32, sequential: boolean, kind: "fetch" | "read") {
        if (address >= gamePakBase && address - gamePakBase <= this.rom.byteLength - width / 8) {
            const lo = this.romHalfword(address, sequential, kind);
            if (width === 16) return lo;
            const hi = this.romHalfword(address + 2, true, kind);
            return (lo | (hi << 16)) >>> 0;
        }
        if (address >= iwramBase && address < iwramBase + this.ram.byteLength) {
            const offset = address - iwramBase;
            const value = width === 16 ? this.ram.getUint16(offset, true) : this.ram.getUint32(offset, true);
            return this.transfer(kind, address, value, width, sequential, 1);
        }
        throw new RangeError("Unsupported " + kind + " at 0x" + address.toString(16) + " on cycle " + this.cycles);
    }

    fetch(address: number, thumb: boolean, sequential: boolean) {
        return this.read(address, thumb ? 16 : 32, sequential, "fetch");
    }

    loadWord(address: number) {
        if (address & 3) throw new RangeError("Unaligned load at 0x" + address.toString(16));
        return this.read(address, 32, false, "read");
    }

    storeWord(address: number, value: number) {
        if (address & 3) throw new RangeError("Unaligned store at 0x" + address.toString(16));
        if (address < iwramBase || address >= iwramBase + this.ram.byteLength) {
            throw new RangeError("Unsupported write at 0x" + address.toString(16) + " on cycle " + this.cycles);
        }
        this.ram.setUint32(address - iwramBase, value, true);
        this.transfer("write", address, value >>> 0, 32, false, 1);
    }

    // Debug inspection never drives the bus or advances time.
    peekIwramWord(offset: number) {
        return this.ram.getUint32(offset, true);
    }
}
