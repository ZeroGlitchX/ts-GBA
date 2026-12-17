// The four legacy sound channels use the AGB master clock. Oscillator counters
// can advance by a whole span between DAC samples or sound register writes.
const pulse1 = 0, pulse2 = 1, wave = 2, noise = 3;
const duty = [1, 2, 4, 6];

class Voice {
    active = false;
    length = 0;
    config = 0;
    control = 0;
    phase = 0;
    volume = 0;
    private remaining = 0;
    private envelope = 0;
    private lfsr = 0;
    private high = false;
    private sweepClock = 0;
    private shadow = 0;
    private sweptDown = false;

    constructor(readonly kind: number) {}

    get frequency() { return this.control & 2047; }
    get period() {
        if (this.kind === noise) {
            const ratio = this.control & 7;
            return (ratio ? ratio * 64 : 32) << ((this.control >> 4) & 15);
        }
        return (2048 - this.frequency) * (this.kind === wave ? 8 : 16);
    }

    private get maxLength() { return this.kind === wave ? 256 : 64; }

    configure(value: number, mask: number) {
        this.config = (this.config & ~mask) | (value & mask);
        if (mask & 255) this.length = this.maxLength - (value & (this.maxLength - 1));
        if (this.kind !== wave && !(this.config & 0xf800)) this.active = false;
    }

    trigger(value: number, mask: number, sweep: number, waveControl: number) {
        this.control = ((this.control & ~mask) | (value & mask)) & (this.kind === noise ? 0x40ff : 0x47ff);
        if (!(value & mask & 0x8000)) return;
        this.active = this.kind === wave ? !!(waveControl & 128) : !!(this.config & 0xf800);
        if (!this.length) this.length = this.maxLength;
        this.phase = 0;
        this.remaining = this.period;
        this.volume = this.config >>> 12;
        this.envelope = (this.config >>> 8) & 7;
        if (this.kind === noise) {
            this.lfsr = this.control & 8 ? 0x40 : 0x4000;
            this.high = false;
        }
        if (this.kind === pulse1) {
            this.shadow = this.frequency;
            this.sweepClock = (sweep >>> 4) || 8;
            this.sweptDown = false;
            if (sweep & 7) this.sweepTarget(sweep);
        }
    }

    private sweepTarget(sweep: number) {
        const change = this.shadow >>> (sweep & 7);
        if (sweep & 8) this.sweptDown = true;
        const next = this.shadow + (sweep & 8 ? -change : change);
        if (next > 2047) this.active = false;
        return next;
    }

    setSweep(value: number) {
        if (this.sweptDown && !(value & 8)) this.active = false;
    }

    sequence(step: number, sweep: number) {
        if (!this.active) return;
        if (!(step & 1) && (this.control & 0x4000) && --this.length === 0) {
            this.active = false;
            return;
        }
        if (this.kind === pulse1 && (step & 3) === 2 && --this.sweepClock === 0) {
            this.sweepClock = (sweep >>> 4) || 8;
            if ((sweep >>> 4) && (sweep & 7)) {
                const next = this.sweepTarget(sweep);
                if (!this.active) return;
                this.shadow = next;
                this.control = (this.control & 0x4000) | next;
                this.sweepTarget(sweep); // Second overflow check after updating the frequency.
            }
        }
        if (step === 7 && this.kind !== wave && this.envelope && --this.envelope === 0) {
            this.envelope = (this.config >>> 8) & 7;
            this.volume = Math.max(0, Math.min(15, this.volume + (this.config & 0x800 ? 1 : -1)));
        }
    }

    advance(clocks: number) {
        if (!this.active) return;
        this.remaining -= clocks;
        if (this.remaining > 0) return;
        const period = this.period;
        const ticks = 1 + Math.floor(-this.remaining / period);
        this.remaining += ticks * period;
        if (this.kind === noise) {
            const taps = this.control & 8 ? 0x60 : 0x6000;
            for (let i = 0; i < ticks; i++) {
                this.high = !!(this.lfsr & 1);
                this.lfsr = (this.lfsr >>> 1) ^ (this.high ? taps : 0);
            }
        } else {
            this.phase = (this.phase + ticks) & (this.kind === wave ? 63 : 7);
        }
    }

    output(ram: Uint8Array, waveControl: number) {
        if (!this.active) return 0;
        if (this.kind === wave) {
            const index = (waveControl & 0x20 ? this.phase : this.phase & 31) ^ ((waveControl & 64) >> 1);
            const pair = ram[index >> 1];
            const level = (index & 1 ? pair & 15 : pair >> 4) * 2 - 15;
            if (this.config & 0x8000) return (level * 3) >> 2;
            const gain = (this.config >> 13) & 3;
            return gain ? level >> (gain - 1) : 0;
        }
        const positive = this.kind === noise ? this.high : this.phase < duty[(this.config >> 6) & 3];
        return positive ? this.volume : -this.volume;
    }
}

export class Psg {
    private readonly voices = [new Voice(pulse1), new Voice(pulse2), new Voice(wave), new Voice(noise)];
    readonly ram = new Uint8Array(32);
    private sweep = 0;
    private waveControl = 0;
    private step = 0;
    private elapsed = 0;
    routing = 0;
    left = 0;
    right = 0;

    get status() {
        let result = 0;
        for (let i = 0; i < 4; i++) if (this.voices[i].active) result |= 1 << i;
        return result;
    }

    // Software sees the bank opposite the selected playback bank.
    waveOffset(offset: number) {
        return offset - 0x90 + (this.waveControl & 64 ? 0 : 16);
    }

    advance(clocks: number) {
        while (clocks > 0) {
            const span = Math.min(clocks, 32768 - this.elapsed);
            for (const voice of this.voices) voice.advance(span);
            clocks -= span;
            this.elapsed += span;
            if (this.elapsed === 32768) {
                this.elapsed = 0;
                for (const voice of this.voices) voice.sequence(this.step, this.sweep);
                this.step = (this.step + 1) & 7;
            }
        }
    }

    mix(ratio: number) {
        let left = 0, right = 0;
        for (let i = 0; i < 4; i++) {
            const sample = this.voices[i].output(this.ram, this.waveControl);
            if (this.routing & (0x1000 << i)) left += sample;
            if (this.routing & (0x100 << i)) right += sample;
        }
        const shift = 2 - Math.min(ratio, 2);
        this.left = (left * (((this.routing >> 4) & 7) + 1)) >> shift;
        this.right = (right * ((this.routing & 7) + 1)) >> shift;
    }

    read(offset: number) {
        const [first, second, wav, hiss] = this.voices;
        switch (offset) {
            case 0x60: return this.sweep;
            case 0x62: return first.config & 0xffc0;
            case 0x64: return first.control & 0x4000;
            case 0x68: return second.config & 0xffc0;
            case 0x6a: return second.control & 0x4000;
            case 0x70: return this.waveControl;
            case 0x72: return wav.config & 0xe000;
            case 0x74: return wav.control & 0x4000;
            case 0x78: return hiss.config & 0xff00;
            case 0x7c: return hiss.control;
            case 0x80: return this.routing;
            default: return 0;
        }
    }

    write(offset: number, value: number, mask: number) {
        const [first, second, wav, hiss] = this.voices;
        switch (offset) {
            case 0x60:
                if (mask & 255) {
                    this.sweep = value & 0x7f;
                    first.setSweep(this.sweep);
                }
                break;
            case 0x62: first.configure(value, mask); break;
            case 0x64: first.trigger(value, mask, this.sweep, 0); break;
            case 0x68: second.configure(value, mask); break;
            case 0x6a: second.trigger(value, mask, 0, 0); break;
            case 0x70:
                if (mask & 255) {
                    this.waveControl = value & 0xe0;
                    if (!(this.waveControl & 128)) wav.active = false;
                }
                break;
            case 0x72: wav.configure(value, mask); break;
            case 0x74: wav.trigger(value, mask, 0, this.waveControl); break;
            case 0x78: hiss.configure(value, mask); break;
            case 0x7c: hiss.trigger(value, mask, 0, 0); break;
            case 0x80: this.routing = ((this.routing & ~mask) | (value & mask)) & 0xff77; break;
        }
    }
}
