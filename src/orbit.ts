import { bits } from "./gamepads.js";
import { orbitMusic } from "./music.js";
import type { SampleSink } from "./sound.js";
import { Io } from "./io.js";
import { frameClocks, type Video } from "./video.js";

// Orbit drives the native mode 1 display, keypad and sound registers.
function color(rgb: number) {
    return ((rgb >>> 19) & 31) | ((rgb >>> 6) & 992) | ((rgb << 7) & 31744);
}

function sky(video: Video) {
    const palette = [
        0x100e28, 0x110f2e, 0x191641, 0x242060, 0x39307d, 0x57429b, 0x7956b3, 0xb674ce,
        0x7771d5, 0x77caff, 0xfce9b4, 0xfffaff,
        0x241842, 0x472355, 0x753361, 0xb64362, 0xe96059, 0xff915c, 0xffbc70, 0xffe7ab,
        0x3e2b62, 0x734486, 0xae73a5, 0xf1acc2, 0xffdfba,
        0x15315b, 0x21528a, 0x287eb0, 0x4ac4da, 0xaff9e9
    ];
    palette.forEach((rgb, i) => video.palette.setUint16(i * 2, color(rgb), true));
    const tiles = new Uint8Array(video.vram.buffer, 0, 0x4000);
    const map = new Uint8Array(video.vram.buffer, 0x4000, 1024);
    let seed = 12345;
    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    }
    // A drifting band of stardust made from 48 reusable 8x8 tiles.
    for (let t = 0; t < 48; t++) {
        const shade = 1 + (t >> 3);
        for (let i = 0; i < 64; i++) {
            const dust = random();
            tiles[t * 64 + i] = dust < .018 ? 8 + Math.floor(4 * random())
                : shade + Number(dust < .22) - Number(shade > 1 && dust > .91);
        }
    }
    for (let i = 0; i < map.length; i++) {
        const x = i & 31, y = i >> 5;
        const wave = Math.sin(x * .39 + y * .17) + Math.cos(y * .785 + x * .59);
        const distance = Math.abs(y - 23 + x * .48 + wave * 1.3);
        const level = Math.min(5, Math.max(0, Math.floor(5 - distance * .53 + random() * 1.6)));
        map[i] = level * 8 + Math.floor(random() * 8);
    }

    // Allocate a tile only when a planet, ring or bright star needs unique pixels.
    let next = 48;
    function plot(x: number, y: number, value: number) {
        const cell = (y >> 3) * 32 + (x >> 3);
        if (map[cell] < 48) {
            if (next === 256) throw new Error("Orbit exceeds the affine tile budget");
            tiles.copyWithin(next * 64, map[cell] * 64, map[cell] * 64 + 64);
            map[cell] = next++;
        }
        tiles[map[cell] * 64 + (y & 7) * 8 + (x & 7)] = value;
    }
    for (const [sx, sy] of [[30, 68], [72, 95], [94, 174], [39, 190], [201, 172], [163, 193], [108, 59]]) {
        for (let i = -2; i <= 2; i++) {
            plot(sx + i, sy, 11 - Math.abs(i));
            plot(sx, sy + i, 11 - Math.abs(i));
        }
    }
    for (let y = -40; y <= 40; y++) for (let x = -58; x <= 58; x++) {
        const u = .954 * x - .3 * y, v = .3 * x + .954 * y;
        const ring = Math.hypot(u, v * 4.2);
        const z = Math.sqrt(34 * 34 - x * x - y * y);
        const dither = ((x ^ y) & 1) * .45;
        let ink = 0;
        if (z >= 0) {
            const light = (-.75 * x - .51 * y + .3 * z) / 34;
            const latitude = v + z * .22 + 1.3 * Math.sin(u * .16);
            const bands = Math.sin(latitude * .63) + .5 * Math.sin(latitude * 2.2);
            const shadow = v > 6 && v < 11 && x > 0 ? 1 : 0;
            ink = 12 + Math.min(7, Math.max(0, Math.floor(2.15 + light * 5 + bands * .7 + dither - shadow)));
            if (z < 8) ink = light > 0 ? 19 : 15;
        }
        if ((v > 0 || !ink) && ring >= 40 && ring < 59 && (ring < 51 || ring >= 53)) {
            const band = ring < 42 || ring >= 57 ? 4 : ring < 49 ? 3 : ring < 55 ? 1 : 2;
            ink = 20 + Math.max(0, band - (x > 15 && v > 0 ? 2 : 0));
        }
        if (ink) plot(186 + x, 89 + y, ink);
    }
    for (let y = -15; y <= 15; y++) for (let x = -15; x <= 15; x++) {
        const z = Math.sqrt(225 - x * x - y * y);
        if (z >= 0) {
            const light = (.63 * x - .66 * y + .22 * z) / 15;
            const crater = (x - 4) ** 2 + (y + 6) ** 2 < 10 || (x - 8) ** 2 + (y - 1) ** 2 < 5;
            plot(52 + x, 163 + y, 25 + Math.max(0, Math.min(4, Math.floor(1 + light * 3.6 - Number(crater)))));
        }
    }
}

// The two halves of the survey craft share a mirrored silhouette.
function craft(video: Video) {
    const palette = [0, 0x0c0925, 0x2a2758, 0x574985, 0x898cba, 0xc6cfeb, 0xfff7dc,
        0xad2444, 0xfc5442, 0xffb750, 0x176796, 0x32cef4, 0xd7ffff, 0x7977ff];
    palette.forEach((rgb, i) => video.palette.setUint16(512 + 2 * i, color(rgb), true));
    const rows = [
        "               1", "              16", "              16", "             165",
        "             165", "             164", "            16cc", "            16cb",
        "       1    15ba", "       1   165aa", "       6   15422", "      161 165544",
        "      1811656554", "      1715567654", "     16555687654", "    165456887654",
        "   1654568877544", "  16545688745433", " 165456772245423", "1654542121615422",
        "1543221 18512233", "13211   1721bccc", "111     1bc1dbbc", "        1bd1 dbb",
        "         d   bbd", "              db", "              dd", "               d"
    ];
    for (let i = 0; i < 128; i++) video.oam.setUint16(i * 8, 0x200, true);
    video.oam.setUint16(0, 66 | 0x2000, true);
    video.oam.setUint16(2, 104 | 0x8000, true);
    const data = new Uint8Array(video.vram.buffer, 0x10000, 1024);
    rows.forEach((row, y) => {
        for (let x = 0; x < 32; x++) {
            const index = Number.parseInt(row[x < 16 ? x : 31 - x], 16);
            data[((y >> 3) * 4 + (x >> 3)) * 64 + (y & 7) * 8 + (x & 7)] = index || 0;
        }
    });
}

export class Orbit {
    private readonly io = new Io();
    private angle = 0;

    constructor(output?: SampleSink) {
        this.io.sound.onSample = output;
        sky(this.io.video);
        craft(this.io.video);
        this.io.write(12, 0x6801, 0xffff); // BG2, 256x256, wrap, map at 4000
        this.io.write(0, 0x1441, 0xffff);  // mode 1, linear OBJ, BG2 and OBJ
    }

    step(held: number) {
        const { io } = this;
        io.setKeys(held);
        const keys = ~io.read(0x130, 0);
        const turn = Number(!!(keys & bits.r)) - Number(!!(keys & bits.l));
        this.angle = (this.angle + turn) & 255;
        const a = this.angle * Math.PI / 128;
        const cos = Math.round(Math.cos(a) * 256), sin = Math.round(Math.sin(a) * 256);
        const x = 128 * 256 - cos * 120 - sin * 80;
        const y = 128 * 256 + sin * 120 - cos * 80;
        const matrix = [cos, sin, -sin, cos, x, x >> 16, y, y >> 16];
        for (let i = 0; i < 8; i++) io.write(0x20 + 2 * i, matrix[i], 0xffff);
        const bright = Math.floor(io.cycles / frameClocks) & 4;
        io.video.palette.setUint16(0x21a, color(bright ? 0x7977ff : 0x4750ce), true);
        orbitMusic(io, turn !== 0);
        io.advance(frameClocks);
        return io.video.frame;
    }
}
