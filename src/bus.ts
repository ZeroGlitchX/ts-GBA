import { maxRomSize } from "./cartridge.js";
import { BackupChip } from "./backup.js";
import { Io } from "./io.js";

export const gamePakBase = 0x08000000;
type Width = 8 | 16 | 32;
type Access = "fetch" | "read" | "write" | "dma-read" | "dma-write";
export type BusEvent =
    | { cycle: number; clocks: number; kind: Access; address: number;
        width: Width; sequential: boolean; value: number }
    | { cycle: number; clocks: number; kind: "internal" | "halt" | "dma-start" };
export type BusObserver = (event: BusEvent) => void;

const firstWait = [5, 4, 3, 9];
const secondWait = [3, 5, 9];
const memory = (size: number) => new DataView(new ArrayBuffer(size));

function readView(view: DataView, offset: number, width: Width) {
    if (width === 32) return view.getUint32(offset, true);
    return width === 16 ? view.getUint16(offset, true) : view.getUint8(offset);
}

function writeView(view: DataView, offset: number, width: Width, value: number) {
    if (width === 32) view.setUint32(offset, value, true);
    else if (width === 16) view.setUint16(offset, value, true);
    else view.setUint8(offset, value);
}

function vramOffset(address: number) {
    const offset = address & 0x1ffff;
    return offset < 0x18000 ? offset : offset - 0x8000;
}

function lane(value: number, address: number, width: Width) {
    if (width === 32) return value >>> 0;
    return (value >>> ((address & 3) * 8)) & (width === 16 ? 0xffff : 0xff);
}

function rotate(value: number, address: number) {
    const bits = (address & 3) * 8;
    return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

export class Bus {
    readonly io = new Io();
    private readonly rom: DataView;
    private readonly bios: DataView;
    private readonly ewram = memory(0x40000);
    private readonly iwram = memory(0x8000);
    readonly video = this.io.video;
    private open = 0;
    private biosLatch = 0;
    private inBios = false;
    // ROM is immutable. The FIFO only needs its head address, fill and partial wait.
    private head = 0;
    private buffered = 0;
    private progress = 0;

    readonly backup?: BackupChip;
    private readonly serialBase: number;
    private lastDma = -1;
    private readonly motor: boolean;
    private pins = 0;
    private direction = 0;
    private readable = false;

    get rumble() { return !!(this.direction & this.pins & 8); }

    constructor(image: Uint8Array, private readonly observe?: BusObserver, bios: Uint8Array = new Uint8Array(0x4000),
                chip?: Uint8Array | BackupChip) {
        if (chip instanceof Uint8Array && chip.length !== 0x8000) throw new RangeError("SRAM must be 32 KiB");
        this.backup = chip instanceof Uint8Array ? new BackupChip("SRAM", 32768, chip) : chip;
        this.serialBase = this.backup?.kind !== "EEPROM" ? 0x10000000
            : image.length > 0x1000000 ? 0x0dffff00 : 0x0d000000;
        // V49 is the Drill Dozer cartridge. Other ROMs retain ordinary data here.
        this.motor = image[0xac] === 0x56 && image[0xad] === 0x34 && image[0xae] === 0x39;
        if (!image.length || image.length > maxRomSize) throw new RangeError("Invalid Game Pak size");
        if (bios.length !== 0x4000) throw new RangeError("BIOS must be exactly 16 KiB");
        this.rom = new DataView(image.buffer, image.byteOffset, image.byteLength);
        this.bios = new DataView(bios.buffer, bios.byteOffset, bios.byteLength);
    }

    get cycles() { return this.io.cycles; }

    // Direct services have no instruction stream to drive the firmware readback latch.
    setBiosLatch(value: number) { this.biosLatch = value >>> 0; }

    hasStream(address: number) { return this.head !== 0 && this.head === address; }

    private wait(address: number, sequential: boolean) {
        const region = (address - gamePakBase) >>> 25;
        const control = this.io.waitcnt >>> (2 + region * 3);
        if (!sequential || !(address & 0x1ffff)) return firstWait[control & 3];
        return control & 4 ? 2 : secondWait[region];
    }

    private advance(clocks: number) {
        this.io.advance(clocks);
        if (!this.head || this.buffered === 8) return;
        this.progress += clocks;
        while (this.buffered < 8) {
            const next = this.head + 2 * this.buffered;
            if (next >= 0x0e000000) break;
            const cost = this.wait(next, true);
            if (this.progress < cost) return;
            this.progress -= cost;
            this.buffered++;
        }
        this.progress = 0;
    }

    private flush() {
        this.head = this.buffered = this.progress = 0;
    }

    internalCycle(clocks = 1) {
        this.observe?.({ cycle: this.cycles, clocks, kind: "internal" });
        this.advance(clocks);
    }

    idle() {
        const clocks = this.io.deadline;
        this.observe?.({ cycle: this.cycles, clocks, kind: "halt" });
        this.io.advance(clocks);
    }

    private romHalf(address: number, sequential: boolean, kind: Access, write?: number) {
        const offset = address & 0x1ffffff;
        let value = write ?? (offset + 1 < this.rom.byteLength ? this.rom.getUint16(offset, true)
            : (address >>> 1) & 0xffff);
        if (address >= this.serialBase) {
            if (write === undefined) value = this.backup!.serialOut(this.cycles, kind === "dma-read" && this.lastDma === 3);
            else if (kind === "dma-write" && this.lastDma === 3) this.backup!.serialIn(write, this.cycles);
        } else if (this.motor && offset >= 0xc4 && offset <= 0xc8) {
            if (write !== undefined) {
                if (offset === 0xc4) this.pins = write & this.direction;
                if (offset === 0xc6) this.direction = write & 15;
                if (offset === 0xc8) this.readable = !!(write & 1);
            } else if (this.readable) {
                value = offset === 0xc4 ? this.pins & this.direction : offset === 0xc6 ? this.direction : 1;
            }
        }
        const burst = sequential && !!(address & 0x1ffff);
        const prefetch = kind === "fetch" && !!(this.io.waitcnt & 0x4000);
        if (!prefetch || address !== this.head || !sequential) this.flush();
        const hit = this.buffered > 0;
        const clocks = hit ? 1 : Math.max(1, this.wait(address, burst) - this.progress);
        this.observe?.({ cycle: this.cycles, clocks, kind, address, value, width: 16, sequential: burst });
        if (prefetch) this.head = address + 2;
        if (hit) {
            this.buffered--;
            this.advance(clocks);
        } else {
            this.progress = 0;
            this.io.advance(clocks);
        }
        return value;
    }

    private readIo(address: number, width: Width) {
        const offset = (address - 0x04000000) & ~1;
        const lo = this.io.read(offset, lane(this.open, offset, 16));
        if (width === 8) return (lo >>> ((address & 1) * 8)) & 0xff;
        if (width === 16) return lo;
        return (lo | (this.io.read(offset + 2, this.open >>> 16) << 16)) >>> 0;
    }

    private writeIo(address: number, width: Width, value: number) {
        const offset = (address - 0x04000000) & ~1;
        const shift = (address & 1) * 8;
        if (offset === 0x300 && !this.inBios) return;
        if (offset === 0x204) this.flush();
        if (width === 8) this.io.write(offset, value << shift, 0xff << shift);
        else this.io.write(offset, value, 0xffff);
        if (width === 32) this.io.write(offset + 2, value >>> 16, 0xffff);
    }

    // Address is aligned before the physical access. ARM rotates only single loads.
    private access(address: number, width: Width, sequential: boolean, kind: Access, write?: number) {
        // Game Pak SRAM is an 8-bit bus. Even a wide transfer drives only one byte.
        // DMA cannot access SRAM. Those transfers follow the open bus path below.
        if ((address >>> 25) === 7 && this.backup && this.backup.kind !== "EEPROM" && kind !== "dma-read" && kind !== "dma-write") {
            const clocks = firstWait[this.io.waitcnt & 3];
            this.flush();
            const value = write === undefined ? this.backup.read(address) : lane(write, address & (width / 8 - 1), 8);
            if (write !== undefined) this.backup.write(address, value);
            this.observe?.({ cycle: this.cycles, clocks, kind, address: address >>> 0, value, width: 8, sequential: false });
            this.io.advance(clocks);
            return value * (width === 32 ? 0x01010101 : width === 16 ? 0x0101 : 1);
        }
        address = (address & -(width / 8)) >>> 0;
        const region = address >>> 24;
        if (region >= 8 && region <= 13) {
            const half = this.romHalf(address & ~1, sequential, kind, write === undefined ? undefined : write & 0xffff);
            if (width === 8) return (half >>> (8 * (address & 1))) & 0xff;
            if (width === 16) return half;
            const high = this.romHalf(address + 2, true, kind, write === undefined ? undefined : write >>> 16);
            return (half | (high << 16)) >>> 0;
        }

        const cycle = this.cycles;
        const halves = width === 32 ? 2 : 1;
        const save = region === 14 || region === 15;
        let clocks = region === 2 ? 3 * halves : region === 5 || region === 6 ? halves
            : save ? firstWait[this.io.waitcnt & 3] : 1;
        const objBase = (this.io.dispcnt & 7) >= 3 ? 0x14000 : 0x10000;
        if (region >= 5 && region <= 7) {
            clocks += this.io.videoWait(region === 7 || (region === 6 && vramOffset(address) >= objBase));
        }
        if (save) this.flush();
        this.advance(clocks);
        let value = write ?? lane(this.open, address, width);
        let view: DataView | undefined;
        let offset = 0;
        switch (region) {
            case 0:
                if (address < 0x4000 && write === undefined) {
                    value = this.inBios && kind !== "dma-read" ? readView(this.bios, address, width)
                        : lane(this.biosLatch, address, width);
                }
                break;
            case 2: view = this.ewram; offset = address & 0x3ffff; break;
            case 3: view = this.iwram; offset = address & 0x7fff; break;
            case 4:
                if (write === undefined) value = this.readIo(address, width);
                else this.writeIo(address, width, write);
                break;
            case 5: view = this.video.palette; offset = address & 0x3ff; break;
            case 6: view = this.video.vram; offset = vramOffset(address); break;
            case 7: view = this.video.oam; offset = address & 0x3ff; break;
        }
        if (view) {
            if (write !== undefined && region >= 5) this.io.flushVideo();
            if (write === undefined) value = readView(view, offset, width);
            else if (width === 8 && region >= 5) {
                if (region === 5 || (region === 6 && offset < objBase)) view.setUint16(offset & ~1, write * 0x101, true);
            } else writeView(view, offset, width, write);
        }
        this.observe?.({ cycle, clocks, kind, address, value, width, sequential });
        return value;
    }

    fetch(address: number, thumb: boolean, sequential: boolean) {
        address >>>= 0;
        this.inBios = address < 0x4000;
        if (this.inBios) this.biosLatch = this.bios.getUint32(address & ~3, true);
        if (!sequential) this.flush();
        const value = this.access(address, thumb ? 16 : 32, sequential, "fetch");
        if (!thumb) this.open = value;
        else if (this.inBios) this.open = this.biosLatch;
        else if (address >>> 24 === 7) this.open = this.video.oam.getUint32(address & 0x3fc, true);
        else if (address >>> 24 === 3) {
            this.open = address & 2 ? (this.open & 0xffff) | (value << 16) : (this.open & 0xffff0000) | value;
        } else this.open = value * 0x10001;
        return value;
    }

    loadWord(address: number) { return rotate(this.access(address, 32, false, "read"), address); }
    loadHalf(address: number) {
        const data = this.access(address, 16, false, "read");
        return (address >>> 25) === 7 && this.backup && this.backup.kind !== "EEPROM" ? data : rotate(data, address & 1);
    }
    loadByte(address: number) { return this.access(address, 8, false, "read"); }
    loadSignedHalf(address: number) {
        return address & 1 ? (this.loadByte(address) << 24) >> 24 : (this.loadHalf(address) << 16) >> 16;
    }
    loadMultiple(address: number, sequential: boolean) { return this.access(address, 32, sequential, "read"); }
    storeWord(address: number, value: number, sequential = false) {
        this.access(address, 32, sequential, "write", value >>> 0);
    }
    storeHalf(address: number, value: number) { this.access(address, 16, false, "write", value & 0xffff); }
    storeByte(address: number, value: number) { this.access(address, 8, false, "write", value & 0xff); }

    // Re-arbitrate after each unit so a higher priority LCD request can interrupt a burst.
    serviceDma(units = 0x10000) {
        let channel = this.io.nextDma();
        if (!channel) return false;
        this.flush();
        // Self-rearming channels can keep each other busy. Yield after a full
        // hardware count range and let the next step continue before CPU fetch.
        while (channel && units-- > 0) {
            if (!channel.started) {
                channel.started = true;
                this.lastDma = -1;
                if (channel.index === 3 && (channel.from >= this.serialBase || channel.to >= this.serialBase)) {
                    this.backup!.beginSerial(channel.width === 2 ? channel.remaining : 0, channel.from >= this.serialBase);
                }
                this.observe?.({ cycle: this.cycles, clocks: 2, kind: "dma-start" });
                this.io.advance(2);
            }
            const width = channel.width === 4 ? 32 : 16;
            const sequential = channel.index === this.lastDma;
            this.lastDma = channel.index;
            const data = this.access(channel.from, width, sequential, "dma-read");
            this.access(channel.to, width, sequential, "dma-write", data);
            this.io.flags |= channel.finishUnit();
            if (!channel.active) this.lastDma = -1;
            channel = this.io.nextDma();
        }
        return true;
    }

    // Debug inspection never drives the bus or advances time.
    peekIwramWord(offset: number) { return this.iwram.getUint32(offset, true); }
}
