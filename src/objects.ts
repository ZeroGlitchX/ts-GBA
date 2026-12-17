// Widths and heights indexed by shape * 4 + size (AGB manual, OBJ attributes).
const widths =  [8, 16, 32, 64, 16, 32, 32, 64, 8,  8, 16, 32];
const heights = [8, 16, 32, 64,  8,  8, 16, 32, 16, 32, 32, 64];

// Isolate one visible OBJ and a separate OBJ-window bit per dot before blending.
// Palette indices stay live across palette changes during the scanline.
export class Objects {
    readonly pixels = new Uint16Array(240);
    readonly window = new Uint8Array(240);

    scan(y: number, display: number, mosaic: number, oam: DataView, vram: Uint8Array) {
        this.pixels.fill(0);
        this.window.fill(0);
        if (!(display & 0x1000)) return;
        const linear = !!(display & 0x40);
        const bitmap = (display & 7) >= 3;
        let budget = display & 0x20 ? 954 : 1210;
        for (let offset = 0; offset < 1024 && budget > 0; offset += 8) {
            const a = oam.getUint16(offset, true);
            const shape = a >>> 14, mode = (a >>> 10) & 3;
            const affine = !!(a & 0x100);
            if ((!affine && (a & 0x200)) || shape === 3 || mode === 3) continue;
            const b = oam.getUint16(offset + 2, true);
            const size = shape * 4 + (b >>> 14);
            const w = widths[size], h = heights[size];
            const scale = a & 0x200 ? 2 : 1;
            const row = (y - a) & 255;
            if (row >= h * scale) continue;
            const c = oam.getUint16(offset + 4, true);
            const left = (b << 23) >> 23;
            const color = !!(a & 0x2000);
            const tile = c & (color && !linear ? 0x3fe : 0x3ff);
            const stride = linear ? (w >> 3) * (color ? 2 : 1) : 32;
            const priority = (c >>> 10) & 3;
            const mx = (a & 0x1000) ? ((mosaic >>> 8) & 15) + 1 : 1;
            const my = (a & 0x1000) ? (mosaic >>> 12) + 1 : 1;
            const sy = row - y % my;
            let pa = 0, pb = 0, pc = 0, pd = 0;
            if (affine) {
                const matrix = b & 0x3e00;
                const base = (matrix >>> 4) + 6;
                pa = oam.getInt16(base, true);
                pb = oam.getInt16(base + 8, true);
                pc = oam.getInt16(base + 16, true);
                pd = oam.getInt16(base + 24, true);
                budget -= 10;
            }
            const available = Math.min(w * scale, affine ? budget >> 1 : budget);
            budget -= w * scale * (affine ? 2 : 1);
            if (bitmap && tile < 512) continue;
            const stop = Math.min(240, left + available);
            for (let x = Math.max(0, left); x < stop; x++) {
                let u = x - left - x % mx, v = sy;
                if (affine) {
                    const dx = u - w * scale / 2, dy = v - h * scale / 2;
                    u = ((pa * dx + pb * dy) >> 8) + w / 2;
                    v = ((pc * dx + pd * dy) >> 8) + h / 2;
                } else {
                    if (b & 0x1000) u = w - 1 - u;
                    if (b & 0x2000) v = h - 1 - v;
                }
                if (u < 0 || v < 0 || u >= w || v >= h) continue;
                const block = tile + (v >> 3) * stride + (u >> 3) * (color ? 2 : 1);
                if (bitmap && !(block & 512)) continue;
                const base = 0x10000 + (block & 1023) * 32;
                const dot = (v & 7) * 8 + (u & 7);
                const index = color ? vram[base + dot] : (vram[base + (dot >> 1)] >> ((u & 1) * 4)) & 15;
                if (!index) continue;
                if (mode === 2) {
                    this.window[x] = 1;
                    continue;
                }
                // Scan in OAM order so the lower entry wins a priority tie.
                if (this.pixels[x] && (this.pixels[x] >>> 9) <= priority) continue;
                this.pixels[x] = (priority << 9) | (mode << 8) | (color ? 0 : (c >>> 8) & 0xf0) | index;
            }
        }
    }
}
