import type { Backup } from "./cartridge.js";

// Capacity is fixed by the board. EEPROM reveals its address width on the
// first valid DMA request, so keep the full 8 KiB allocation until then.
export class BackupChip {
    readonly data: Uint8Array;
    size: number;
    revision = 0;
    private command = 0;
    private identify = false;
    private bank = 0;
    private readonly bits = new Uint8Array(81);
    private count = 0;
    private length = 0;
    private readOffset = -1;
    private busyUntil = 0;

    constructor(readonly kind: Backup, capacity: number, existing?: Uint8Array) {
        this.data = existing ?? new Uint8Array(capacity).fill(255);
        this.size = kind === "EEPROM" ? 0 : capacity;
    }

    reset() {
        this.command = this.bank = this.count = this.length = this.busyUntil = 0;
        this.identify = false;
        this.readOffset = -1;
        this.bits.fill(0);
    }

    export() {
        if (!this.size) throw new Error("The cartridge save size is still unknown.");
        return this.data.slice(0, this.size);
    }

    import(bytes: Uint8Array) {
        if (!(bytes instanceof Uint8Array) || !bytes.length ||
            (this.size ? bytes.length !== this.size : this.kind !== "EEPROM" || ![512, 8192].includes(bytes.length))) {
            throw new Error("Incorrect cartridge save size.");
        }
        this.reset();
        this.size = bytes.length;
        this.data.set(bytes);
        this.revision++;
    }

    read(address: number) {
        if (this.kind === "SRAM") return this.data[address & 0x7fff];
        const offset = address & 0xffff;
        if (this.identify && offset < 2) {
            // Macronix MX29L512 / MX29L010 identification, manufacturer first.
            return offset === 0 ? 0xc2 : this.size === 65536 ? 0x1c : 0x09;
        }
        return this.data[this.bank + offset];
    }

    private program(offset: number, value: number) {
        if (value !== this.data[offset]) {
            this.data[offset] = value;
            this.revision++;
        }
    }

    // Flash command prefixes are byte transactions at 5555, 2AAA. A program
    // can clear bits. Only an erase can set them back to one.
    write(address: number, value: number) {
        if (this.kind === "SRAM") return this.program(address & 0x7fff, value);
        const offset = address & 0xffff;
        const stage = this.command;
        this.command = 0;
        if (stage === 0xa0) {
            const i = this.bank + offset;
            this.program(i, this.data[i] & value);
        } else if (stage === 0xb0) {
            if (!offset && value < 2 && this.size === 131072) this.bank = value << 16;
        } else if (value === 0xf0) {
            this.identify = false;
        } else if (stage === 0 || stage === 3) {
            if (offset === 0x5555 && value === 0xaa) this.command = stage + 1;
        } else if (stage === 1 || stage === 4) {
            if (offset === 0x2aaa && value === 0x55) this.command = stage + 1;
        } else if (stage === 2 && offset === 0x5555) {
            if (value === 0x90) this.identify = true;
            if (value === 0x80) this.command = 3;
            if (value === 0xa0 || value === 0xb0) this.command = value;
        } else if (stage === 5) {
            const sector = this.bank + (offset & 0xf000);
            if (value === 0x10 && offset === 0x5555) this.data.fill(255);
            else if (value === 0x30) this.data.fill(255, sector, sector + 4096);
            else return;
            this.revision++;
        }
    }

    // DMA3 transfers one bit per halfword. The count distinguishes a read
    // request, a write request, and the response (4 dummy bits + 64 data).
    beginSerial(length: number, read: boolean) {
        this.count = 0;
        this.length = (read ? length === 68 && this.readOffset >= 0 :
            length === 9 || length === 17 || length === 73 || length === 81) ? length : 0;
        if (!read) this.readOffset = -1;
    }

    serialOut(cycle: number, dma: boolean) {
        if (!dma || this.length !== 68 || this.count >= 68) return +(cycle >= this.busyUntil);
        const bit = this.count++ - 4;
        if (bit < 0) return 0;
        const value = this.data[this.readOffset + (bit >> 3)] >> (7 - (bit & 7));
        if (bit === 63) this.readOffset = -1;
        return value & 1;
    }

    serialIn(value: number, cycle: number) {
        const n = this.length;
        if (!n || n === 68 || this.count >= n || cycle < this.busyUntil) return;
        this.bits[this.count++] = value & 1;
        if (this.count < n) return;
        const read = n < 68;
        const width = n - (read ? 3 : 67);
        const size = width === 6 ? 512 : 8192;
        if (!this.bits[0] || !!this.bits[1] !== read || (this.size && size !== this.size)) return;
        let index = 2;
        function take(bits: Uint8Array, count: number) {
            let result = 0;
            while (count--) result = result * 2 + bits[index++];
            return result;
        }
        const offset = (take(this.bits, width) << 3) & (size - 1);
        this.size = size;
        if (read) this.readOffset = offset;
        else {
            for (let j = 0; j < 8; j++) this.program(offset + j, take(this.bits, 8));
            this.busyUntil = cycle + 108368; // modeled write delay, about 6.46 ms
        }
    }
}
