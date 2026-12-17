import { Sound } from "./sound.js";
import { Video, width, height } from "./video.js";
import { keyInput } from "./gamepads.js";

const prescale = [1, 64, 256, 1024];
const hblank = 1006, lineClocks = 1232;

class Timer {
    reload = 0;
    counter = 0;
    control = 0;
    phase = 0;

    get running() { return (this.control & 0x84) === 0x80; }
    get period() { return prescale[this.control & 3]; }

    configure(value: number) {
        if ((value & 0x80) && !(this.control & 0x80)) {
            this.counter = this.reload;
            this.phase = -2; // Enable delay before counting starts.
        } else if ((value ^ this.control) & 7) {
            this.phase = 0;
        }
        this.control = value;
    }
}

class Dma {
    source = 0;
    destination = 0;
    length = 0;
    control = 0;
    // Live addresses are latched on enable, separately from the write-only registers.
    from = 0;
    to = 0;
    remaining = 0;
    active = false;
    started = false;

    constructor(readonly index: number) {}

    private get sound() { return this.timing === 3 && (this.index === 1 || this.index === 2); }
    get width() { return this.sound || (this.control & 0x400) ? 4 : 2; }
    get timing() { return (this.control >>> 12) & 3; }

    configure(value: number) {
        const enable = !(this.control & 0x8000) && (value & 0x8000);
        this.control = value & (this.index === 3 ? 0xffe0 : 0xf7e0);
        if (!(value & 0x8000)) this.active = this.started = false;
        if (enable) {
            this.from = this.source & -this.width;
            this.to = this.destination & -this.width;
            this.trigger(0);
        }
    }

    requestSound(mask: number) {
        if (!this.sound) return;
        if ((this.to === 0x040000a0 && (mask & 1)) || (this.to === 0x040000a4 && (mask & 2))) {
            this.trigger(3);
        }
    }

    trigger(timing: number) {
        if (this.active || !(this.control & 0x8000) || timing !== this.timing) return;
        this.active = true;
        this.started = false;
        this.remaining = this.sound ? 4 : this.length || (this.index === 3 ? 0x10000 : 0x4000);
    }

    finishUnit() {
        const src = (this.control >>> 7) & 3, dst = this.sound ? 2 : (this.control >>> 5) & 3;
        const rom = this.from >= 0x08000000 && this.from < 0x0e000000;
        this.from += this.width * (rom || src === 0 ? 1 : src === 1 ? -1 : 0);
        this.to += this.width * (dst === 2 ? 0 : dst === 1 ? -1 : 1);
        if (--this.remaining) return 0;
        this.active = this.started = false;
        if (this.timing && (this.control & 0x200)) {
            if (dst === 3) this.to = this.destination & -this.width;
        } else {
            this.control &= ~0x8000;
        }
        return this.control & 0x4000 ? 0x100 << this.index : 0;
    }
}

function merge(old: number, value: number, mask: number) {
    return (old & ~mask) | (value & mask);
}

// All deadlines share the bus clock. A halted CPU can skip directly to the next edge.
export class Io {
    private readonly timers = [new Timer(), new Timer(), new Timer(), new Timer()];
    private readonly channels = [new Dma(0), new Dma(1), new Dma(2), new Dma(3)];
    private hasTimers = false;
    private lineClock = 0;
    private dispstat = 4;
    private held = 0;
    private keycnt = 0;
    private matched = false;
    private post = 0;
    cycles = 0;
    line = 0;
    readonly sound = new Sound();
    readonly video = new Video();
    get dispcnt() { return this.video.display; }
    waitcnt = 0;
    ie = 0;
    flags = 0;
    ime = 0;
    halted = false;

    get wake() { return !!(this.ie & this.flags); }
    get irq() { return !!this.ime && this.wake; }

    setKeys(held: number) {
        this.held = held & 0x3ff;
        const mask = this.keycnt & 0x3ff;
        const down = this.held & mask;
        const match = !!(this.keycnt & 0x4000) && (this.keycnt & 0x8000 ? down === mask : !!down);
        if (match && !this.matched) this.flags |= 0x1000;
        this.matched = match;
    }

    nextDma() {
        for (const channel of this.channels) if (channel.active) return channel;
        return undefined;
    }

    private compareLine() {
        if (this.line === this.dispstat >>> 8) {
            if ((this.dispstat & 0x24) === 0x20) this.flags |= 4;
            this.dispstat |= 4;
        } else {
            this.dispstat &= ~4;
        }
    }

    // Charge one contention clock for an occupied video bus. The precise
    // subcycle pattern depends on the layers fetched by the LCD controller.
    videoWait(object: boolean) {
        if (this.line >= height || (this.dispcnt & 0x80)) return 0;
        return this.lineClock < hblank || (object && !(this.dispcnt & 0x20)) ? 1 : 0;
    }

    flushVideo() {
        if (this.line < height && this.lineClock < hblank) {
            this.video.drawTo(this.line, Math.min(width, this.lineClock >>> 2));
        }
    }

    private lcdEdge() {
        if (this.lineClock === hblank) {
            if (this.line < height) this.video.endLine(this.line);
            this.dispstat |= 2;
            if (this.dispstat & 16) this.flags |= 2;
            if (this.line < 160) for (const channel of this.channels) channel.trigger(2);
        } else if (this.lineClock === lineClocks) {
            this.lineClock = 0;
            this.line = (this.line + 1) % 228;
            this.dispstat &= ~2;
            if (this.line === 0) this.video.beginFrame();
            if (this.line === 160) {
                this.dispstat |= 1;
                if (this.dispstat & 8) this.flags |= 1;
                for (const channel of this.channels) channel.trigger(1);
            }
            if (this.line === 227) this.dispstat &= ~1;
            this.compareLine();
        }
    }

    private overflow(index: number) {
        const timer = this.timers[index];
        timer.counter = timer.reload;
        if (index < 2) {
            const request = this.sound.timer(index);
            if (request) {
                this.channels[1].requestSound(request);
                this.channels[2].requestSound(request);
            }
        }
        if (timer.control & 0x40) this.flags |= 8 << index;
        const next = this.timers[index + 1];
        if (next && (next.control & 0x84) === 0x84 && ++next.counter === 0x10000) {
            this.overflow(index + 1);
        }
    }

    private get lcdDeadline() {
        return (this.lineClock < hblank ? hblank : lineClocks) - this.lineClock;
    }

    get deadline() {
        let clocks = Math.min(this.lcdDeadline, this.sound.deadline(this.cycles));
        if (!this.hasTimers) return clocks;
        for (const t of this.timers) {
            if (t.running) clocks = Math.min(clocks, (0x10000 - t.counter) * t.period - t.phase);
        }
        return clocks;
    }

    advance(clocks: number) {
        if (!this.hasTimers && clocks < this.lcdDeadline && clocks < this.sound.deadline(this.cycles)) {
            this.lineClock += clocks;
            this.cycles += clocks;
            return;
        }
        while (clocks > 0) {
            const delta = Math.min(clocks, this.deadline);
            clocks -= delta;
            this.cycles += delta;
            this.lineClock += delta;
            for (let i = 0; i < 4; i++) {
                const timer = this.timers[i];
                if (!timer.running) continue;
                timer.phase += delta;
                if (timer.phase < timer.period) continue;
                timer.counter += Math.floor(timer.phase / timer.period);
                timer.phase %= timer.period;
                if (timer.counter === 0x10000) this.overflow(i);
            }
            // On coincident edges, latch timer data before sampling the stereo DAC.
            this.sound.clock(this.cycles);
            this.lcdEdge();
        }
    }

    read(offset: number, open: number) {
        if (offset >= 0x60 && offset < 0xa8) return this.sound.read(offset, open, this.cycles);
        if (offset >= 0x100 && offset < 0x110) {
            const timer = this.timers[(offset - 0x100) >> 2];
            return offset & 2 ? timer.control : timer.counter;
        }
        if (offset >= 0xb0 && offset < 0xe0) {
            const reg = (offset - 0xb0) % 12;
            if (reg === 10) return this.channels[Math.floor((offset - 0xb0) / 12)].control;
            if (reg === 8) return 0;
        }
        switch (offset) {
            case 0x004: return this.dispstat;
            case 0x006: return this.line;
            case 0x130: return keyInput(this.held);
            case 0x132: return this.keycnt;
            case 0x200: return this.ie;
            case 0x202: return this.flags;
            case 0x204: return this.waitcnt;
            case 0x206: case 0x20a: return 0;
            case 0x208: return this.ime;
            case 0x300: return this.post;
            default: return offset <= 0x54 ? this.video.read(offset, open) : open;
        }
    }

    write(offset: number, value: number, mask: number) {
        if (offset >= 0x60 && offset < 0xa8) {
            this.sound.write(offset, value, mask, this.cycles);
            return;
        }
        if (offset >= 0x100 && offset < 0x110) {
            const timer = this.timers[(offset - 0x100) >> 2];
            if (offset & 2) {
                timer.configure(merge(timer.control, value, mask) & (offset === 0x102 ? 0xc3 : 0xc7));
                this.hasTimers = this.timers.some(t => t.running);
            } else timer.reload = merge(timer.reload, value, mask);
            return;
        }
        if (offset >= 0xb0 && offset < 0xe0) {
            const channel = this.channels[Math.floor((offset - 0xb0) / 12)];
            const reg = (offset - 0xb0) % 12;
            const shift = (reg & 2) * 8;
            if (reg < 4) {
                channel.source = merge(channel.source, value << shift, mask << shift)
                    & (channel.index === 0 ? 0x07ffffff : 0x0fffffff);
            } else if (reg < 8) {
                channel.destination = merge(channel.destination, value << shift, mask << shift)
                    & (channel.index === 3 ? 0x0fffffff : 0x07ffffff);
            } else if (reg === 8) {
                channel.length = merge(channel.length, value, mask) & (channel.index === 3 ? 0xffff : 0x3fff);
            } else {
                channel.configure(merge(channel.control, value, mask));
            }
            return;
        }
        const update = (old: number) => merge(old, value, mask);
        switch (offset) {
            default:
                if (offset === 0 || (offset >= 8 && offset <= 0x54)) {
                    this.flushVideo();
                    this.video.write(offset, value, mask);
                }
                break;
            case 0x004:
                this.dispstat = (update(this.dispstat) & 0xff38) | (this.dispstat & 7);
                this.compareLine();
                break;
            case 0x132:
                this.keycnt = update(this.keycnt) & 0xc3ff;
                this.setKeys(this.held);
                break;
            case 0x200: this.ie = update(this.ie) & 0x3fff; break;
            case 0x202: this.flags &= ~(value & mask); break;
            case 0x204: this.waitcnt = update(this.waitcnt) & 0x5fff; break;
            case 0x208: this.ime = update(this.ime) & 1; break;
            case 0x300:
                this.post |= value & mask & 1;
                if (mask & value & 0x8000) throw new Error("STOP power mode is not implemented");
                if (mask & 0xff00) this.halted = true;
                break;
        }
    }
}
