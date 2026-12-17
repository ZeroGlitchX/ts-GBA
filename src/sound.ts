import { Psg } from "./psg.js";

export const masterClock = 16777216;
export type SampleSink = (left: number, right: number, rate: number, cycle: number) => void;

class Fifo {
    private readonly data = new Int8Array(32);
    private head = 0;
    size = 0;
    output = 0;

    reset() { this.head = this.size = this.output = 0; }

    push(byte: number) {
        if (this.size === 32) return;
        this.data[(this.head + this.size) & 31] = byte;
        this.size++;
    }

    pop() {
        if (this.size) {
            this.output = this.data[this.head];
            this.head = (this.head + 1) & 31;
            this.size--;
        }
        return this.size <= 16;
    }
}

// Native signed, centered samples. No browser clock, resampling or playback queue.
export class Sound {
    private psg = new Psg();
    private readonly a = new Fifo();
    private readonly b = new Fifo();
    private control = 0;
    private bias = 0x200;
    private enabled = false;
    private lastCycle = 0;
    onSample?: SampleSink;

    clearWave() { this.psg.ram.fill(0); }

    private get period() { return 512 >>> (this.bias >>> 14); }

    deadline(cycle: number) {
        if (!this.enabled && !this.onSample) return Infinity;
        const period = this.period;
        return period - (cycle & (period - 1));
    }

    private sync(cycle: number) {
        if (this.enabled) this.psg.advance(cycle - this.lastCycle);
        this.lastCycle = cycle;
    }

    // Each FIFO has an independent timer selector. DMA requests are routed by
    // destination address, regardless of which of DMA1 and DMA2 owns that FIFO.
    timer(index: number) {
        if (!this.enabled) return 0;
        const c = this.control;
        let request = 0;
        if ((c & 0x0300) && ((c >>> 10) & 1) === index && this.a.pop()) request |= 1;
        if ((c & 0x3000) && ((c >>> 14) & 1) === index && this.b.pop()) request |= 2;
        return request;
    }

    private dac(value: number) {
        const level = Math.min(1023, Math.max(0, value + (this.bias & 0x3fe)));
        const bits = 1 + (this.bias >>> 14);
        return ((level >> bits) << bits) - 512;
    }

    clock(cycle: number) {
        if ((!this.enabled && !this.onSample) || (cycle & (this.period - 1))) return;
        this.sync(cycle);
        if (!this.onSample) return;
        let left = 0, right = 0;
        if (this.enabled) {
            const c = this.control;
            this.psg.mix(c & 3);
            const a = this.a.output * (c & 4 ? 4 : 2);
            const b = this.b.output * (c & 8 ? 4 : 2);
            left = this.psg.left + (c & 512 ? a : 0) + (c & 8192 ? b : 0);
            right = this.psg.right + (c & 256 ? a : 0) + (c & 4096 ? b : 0);
        }
        this.onSample(this.dac(left), this.dac(right), masterClock / this.period, cycle);
    }

    read(offset: number, open: number, cycle: number) {
        if (offset < 0x82) return this.psg.read(offset);
        if (offset === 0x82) return this.control;
        if (offset === 0x84) {
            this.sync(cycle);
            return this.enabled ? 0x80 | this.psg.status : 0;
        }
        if (offset === 0x88) return this.bias;
        if (offset >= 0x90 && offset < 0xa0) {
            const i = this.psg.waveOffset(offset);
            return this.psg.ram[i] | (this.psg.ram[i + 1] << 8);
        }
        return offset === 0x86 || offset === 0x8a ? 0 : open;
    }

    write(offset: number, value: number, mask: number, cycle: number) {
        if (offset >= 0xa0) {
            const fifo = offset < 0xa4 ? this.a : this.b;
            if (mask & 255) fifo.push(value);
            if (mask & 0xff00) fifo.push(value >>> 8);
            return;
        }
        this.sync(cycle);
        if (offset < 0x82) {
            if (this.enabled) this.psg.write(offset, value, mask);
        } else if (offset === 0x82) {
            this.control = ((this.control & ~mask) | (value & mask)) & 0x770f;
            if (value & mask & 0x0800) this.a.reset();
            if (value & mask & 0x8000) this.b.reset();
        } else if (offset === 0x84 && (mask & 255)) {
            if (this.enabled && !(value & 128)) {
                const previous = this.psg;
                this.psg = new Psg();
                this.psg.ram.set(previous.ram);
            }
            this.enabled = !!(value & 128);
        } else if (offset === 0x88) {
            this.bias = ((this.bias & ~mask) | (value & mask)) & 0xc3fe;
        } else if (offset >= 0x90 && offset < 0xa0) {
            const i = this.psg.waveOffset(offset);
            if (mask & 255) this.psg.ram[i] = value;
            if (mask & 0xff00) this.psg.ram[i + 1] = value >>> 8;
        }
    }
}
