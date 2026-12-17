import { Objects } from "./objects.js";

export const width = 240, height = 160, frameClocks = 1232 * 228;
const textLayers = [15, 3, 0, 0, 0, 0, 0, 0];
const affineLayers = [0, 4, 12, 4, 4, 4, 0, 0];

function inside(range: number, pos: number) {
    const start = range >>> 8, end = range & 255;
    return start <= end ? pos >= start && pos < end : pos >= start || pos < end;
}

function signed28(n: number) { return (n << 4) >> 4; }
function signed16(n: number) { return (n << 16) >> 16; }

// Ordered pixel keys. At equal priority OBJ precedes BG0..3. Bit 15 marks
// translucent OBJ, bits 16..18 identify the layer for BLDCNT.
function pixel(rank: number, layer: number, color: number) {
    return (rank << 20) | (layer << 16) | (color & 0x7fff);
}

function blend(a: number, b: number, wa: number, wb: number) {
    const r = Math.min(31, ((a & 31) * wa + (b & 31) * wb) >> 4);
    const g = Math.min(31, ((a & 992) * wa + (b & 992) * wb) >> 9);
    const blue = Math.min(31, ((a & 31744) * wa + (b & 31744) * wb) >> 14);
    return r | (g << 5) | (blue << 10);
}

function brightness(a: number, amount: number, lighter: boolean) {
    const delta = lighter ? 0x7fff - a : a;
    const change = (((delta & 31) * amount) >> 4)
        | ((((delta & 992) * amount) >> 4) & 992)
        | ((((delta & 31744) * amount) >> 4) & 31744);
    return lighter ? a + change : a - change;
}

export class Video {
    readonly palette = new DataView(new ArrayBuffer(1024));
    readonly oam = new DataView(new ArrayBuffer(1024));
    readonly vram = new DataView(new ArrayBuffer(0x18000));
    readonly frame = new Uint16Array(width * height);
    private readonly bytes = new Uint8Array(this.vram.buffer);
    private readonly regs = new Uint16Array(0x56 / 2);
    private readonly ref = new Int32Array(4); // BG2X, BG2Y, BG3X, BG3Y, signed 20.8
    private readonly objects = new Objects();
    private cursor = 0;
    private objectsReady = false;

    constructor() {
        this.regs[0] = 0x80;
        // Identity transform in the direct-entry profile.
        this.regs[16] = this.regs[19] = this.regs[24] = this.regs[27] = 256;
    }

    get display() { return this.regs[0]; }

    read(offset: number, open: number) {
        if (offset === 0 || (offset >= 8 && offset <= 14) || offset === 0x48 || offset === 0x4a
            || offset === 0x50 || offset === 0x52) return this.regs[offset >> 1];
        return open;
    }

    write(offset: number, value: number, mask = 0xffff) {
        const i = offset >>> 1;
        let next = (this.regs[i] & ~mask) | (value & mask);
        if (offset === 0) next &= 0xfff7;
        else if (offset < 8 || offset === 0x4e || offset > 0x54) return;
        else if (offset < 16) next &= offset < 12 ? 0xdfcf : 0xffcf;
        else if (offset < 32) next &= 511;
        else if (offset === 0x48 || offset === 0x4a) next &= 0x3f3f;
        else if (offset === 0x50) next &= 0x3fff;
        else if (offset === 0x52) next &= 0x1f1f;
        else if (offset === 0x54) next &= 31;
        this.regs[i] = next;
        if (offset >= 0x20 && offset < 0x40 && (offset & 8)) {
            const index = ((offset & 16) >> 3) | ((offset & 4) >> 2);
            this.reload(index);
        }
    }

    private reload(index: number) {
        const low = 20 + (index >> 1) * 8 + (index & 1) * 2;
        this.ref[index] = signed28(this.regs[low] | (this.regs[low + 1] << 16));
    }

    beginFrame() {
        for (let index = 0; index < 4; index++) this.reload(index);
    }

    endLine(y: number) {
        this.drawTo(y, width);
        for (let i = 0; i < 4; i++) {
            const param = 17 + (i >> 1) * 8 + (i & 1) * 2;
            this.ref[i] = signed28(this.ref[i] + signed16(this.regs[param]));
        }
        this.cursor = 0;
        this.objectsReady = false;
    }

    private background(index: number) {
        return index ? this.palette.getUint16(index * 2, true) & 0x7fff : -1;
    }

    private text(bg: number, control: number, x: number, y: number) {
        const wide = !!(control & 0x4000), tall = !!(control & 0x8000);
        const u = (x + this.regs[8 + bg * 2]) & (wide ? 511 : 255);
        const v = (y + this.regs[9 + bg * 2]) & (tall ? 511 : 255);
        const block = (u >> 8) + (v >> 8) * (wide ? 2 : 1);
        const map = (((control >>> 8) & 31) + block) * 2048;
        const entry = this.vram.getUint16((map + ((v & 248) << 3) + ((u & 248) >> 2)) & 0xffff, true);
        const dot = ((entry & 0x800 ? ~v : v) & 7) * 8 + ((entry & 0x400 ? ~u : u) & 7);
        const tile = entry & 1023, base = (control & 12) << 12;
        if (control & 128) return this.background(this.bytes[(base + tile * 64 + dot) & 0xffff]);
        const pair = this.bytes[(base + tile * 32 + (dot >> 1)) & 0xffff];
        const index = (pair >> ((dot & 1) * 4)) & 15;
        return index ? this.background(index + ((entry >>> 8) & 0xf0)) : -1;
    }

    private affine(bg: number, control: number, x: number, rewind: number, mode: number) {
        const i = (bg - 2) * 2, matrix = 16 + i * 4;
        const r = this.regs;
        let u = signed28(this.ref[i] + signed16(r[matrix]) * x - signed16(r[matrix + 1]) * rewind) >> 8;
        let v = signed28(this.ref[i + 1] + signed16(r[matrix + 2]) * x - signed16(r[matrix + 3]) * rewind) >> 8;
        if (mode >= 3) {
            const stride = mode === 5 ? 160 : 240;
            if (u < 0 || v < 0 || u >= stride || v >= (mode === 5 ? 128 : 160)) return -1;
            const page = mode !== 3 && (this.display & 16) ? 0xa000 : 0;
            const dot = v * stride + u;
            return mode === 4 ? this.background(this.bytes[page + dot])
                : this.vram.getUint16(page + dot * 2, true) & 0x7fff;
        }
        const size = 128 << (control >>> 14);
        if (!(control & 0x2000) && (u < 0 || v < 0 || u >= size || v >= size)) return -1;
        u &= size - 1;
        v &= size - 1;
        const map = (control & 0x1f00) << 3;
        const tile = this.bytes[(map + (v >> 3) * (size >> 3) + (u >> 3)) & 0xffff];
        const address = ((control & 12) << 12) + tile * 64 + (v & 7) * 8 + (u & 7);
        return this.background(this.bytes[address & 0xffff]);
    }

    private windowMask(x: number, y: number) {
        const r = this.regs;
        if ((r[0] & 0x2000) && inside(r[32], x) && inside(r[34], y)) return r[36] & 63;
        if ((r[0] & 0x4000) && inside(r[33], x) && inside(r[35], y)) return r[36] >>> 8;
        if ((r[0] & 0x9000) === 0x9000 && this.objects.window[x]) return r[37] >>> 8;
        return r[37] & 63;
    }

    private effects(top: number, below: number) {
        const color = top & 0x7fff, control = this.regs[40];
        const effect = (control >> 6) & 3;
        const selected = !!(control & (1 << ((top >> 16) & 7)));
        const trans = !!(top & 0x8000);
        if ((trans || (selected && effect === 1)) && below && (control & (0x100 << ((below >> 16) & 7)))) {
            const weights = this.regs[41];
            return blend(color, below, Math.min(16, weights & 31), Math.min(16, weights >> 8));
        }
        if (selected && effect >= 2) return brightness(color, Math.min(16, this.regs[42]), effect === 2);
        return color;
    }

    // Flush only completed dots before a raster write. Never redraw an earlier span.
    drawTo(y: number, end: number) {
        if (end <= this.cursor) return;
        const row = y * width, start = this.cursor;
        this.cursor = end;
        const display = this.display, mode = display & 7;
        if (display & 0x80) {
            this.frame.fill(0x7fff, row + start, row + end);
            return;
        }
        if ((display & 0x1000) && !this.objectsReady) {
            this.objects.scan(y, display, this.regs[38], this.oam, this.bytes);
            this.objectsReady = true;
        }
        const backdrop = pixel(32, 5, this.palette.getUint16(0, true));
        const enabled = (display >> 8) & (textLayers[mode] | affineLayers[mode] | 16);
        const mx = (this.regs[38] & 15) + 1, my = ((this.regs[38] >> 4) & 15) + 1;
        for (let x = start; x < end; x++) {
            const mask = display & 0xe000 ? this.windowMask(x, y) : 63;
            const layers = enabled & mask;
            let top = backdrop, below = 0;
            const obj = this.objects.pixels[x];
            if ((layers & 16) && obj) {
                below = top;
                top = pixel((obj >>> 9) * 8, 4, this.palette.getUint16(512 + (obj & 255) * 2, true))
                    | ((obj & 256) << 7);
            }
            for (let bits = layers & 15; bits; bits &= bits - 1) {
                const bg = 31 - Math.clz32(bits & -bits);
                const control = this.regs[4 + bg];
                const sx = control & 64 ? x - x % mx : x;
                const dy = control & 64 ? y % my : 0;
                const color = textLayers[mode] & (1 << bg) ? this.text(bg, control, sx, y - dy)
                    : this.affine(bg, control, sx, dy, mode);
                if (color < 0) continue;
                const p = pixel((control & 3) * 8 + bg + 1, bg, color);
                if (p < top) {
                    below = top;
                    top = p;
                } else if (!below || p < below) below = p;
            }
            this.frame[row + x] = (mask & 32) && (this.regs[40] || (top & 0x8000))
                ? this.effects(top, below) : top & 0x7fff;
        }
    }
}
