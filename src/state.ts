import { hash } from "fast-sha256";
import type { Machine } from "./machine.js";
import { frameClocks } from "./video.js";

// Versioned binary records. The schema comes from this build, never the file.
// The host clock, renderer, callbacks, ROM and firmware bytes stay outside.
const header = 80, digest = 32;
const maxClock = Number.MAX_SAFE_INTEGER - 2 ** 32;
const endian = new Uint8Array(new Uint16Array([1]).buffer)[0];
type Kind = "slot" | "battery";

function record(m: Machine, kind: Kind, length: number, input?: Uint8Array, version = 1) {
    const size = header + length + digest;
    const meta = new Uint8Array(header);
    const slot = kind === "slot";
    meta.set([0x41, 0x47, 0x42, 0x53, version, slot ? 1 : 2, slot ? endian : 0,
        // Slots identify the physical chip. Both password and unknown boards
        // retain the original no-chip ID, including slots saved before RC3.
        [undefined, "SRAM", "Flash", "EEPROM"].indexOf(m.backup?.kind)]);
    const view = new DataView(meta.buffer);
    view.setUint32(8, size, true);
    view.setUint32(12, m.info.capacity, true);
    for (let i = 0; i < 32; i++) meta[16 + i] = parseInt(m.identity.slice(i * 2, i * 2 + 2), 16);
    if (slot) meta.set(hash(Uint8Array.from(m.firmware, c => c.charCodeAt(0))), 48);
    if (input === undefined) {
        const result = new Uint8Array(size);
        result.set(meta);
        return result;
    }
    if (!(input instanceof Uint8Array) || input.length !== size) throw new Error("Incorrect save length.");
    if (input[4] !== meta[4]) throw new Error("Incompatible save version.");
    if (meta.subarray(16, 48).some((b, i) => b !== input[16 + i])) throw new Error("Save belongs to another game.");
    if (meta.some((b, i) => b !== input[i])) throw new Error("Incompatible save type, device or firmware.");
    const sum = hash(input.subarray(0, size - digest));
    if (sum.some((b, i) => b !== input[size - digest + i])) throw new Error("Save checksum failed.");
    return input;
}

function seal(data: Uint8Array) {
    const end = data.length - digest;
    data.set(hash(data.subarray(0, end)), end);
    return data;
}

export function saveBattery(m: Machine) {
    if (!m.backup) throw new Error("Unknown cartridge save device.");
    const raw = m.backup.export();
    const data = record(m, "battery", raw.length);
    data.set(raw, header);
    return seal(data);
}

export function loadBattery(m: Machine, data: Uint8Array) {
    if (!m.backup || !(data instanceof Uint8Array)) throw new Error("Invalid battery record.");
    const length = data.length - header - digest;
    if (length <= 0 || length > m.info.capacity) throw new Error("Incorrect battery length.");
    record(m, "battery", length, data);
    m.backup.import(data.subarray(header, header + length));
}

// Fixed ordering also covers private hardware latches. Bounds are checked on
// both paths. Every scalar is an exact integer, including multi-hour clocks.
function layout(m: Machine, version: number) {
    const fields: {owner: object, key: string, min: number, max: number, flag: boolean}[] = [];
    const views: Uint8Array[] = [];
    function add(owner: object, names: string, max = 0xffffffff, min = 0) {
        for (const key of names.split(" ")) {
            const value = Reflect.get(owner, key);
            if (ArrayBuffer.isView(value)) views.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            else if (typeof value === "boolean" || typeof value === "number") {
                const flag = typeof value === "boolean";
                fields.push({ owner, key, min: flag ? 0 : min, max: flag ? 1 : max, flag });
            } else throw new Error("Missing state field " + key);
        }
    }
    const cpu = m.cpu, bus = cpu.bus, io = bus.io, sound = io.sound, video = bus.video;
    add(m, "boundary", maxClock);
    add(cpu, "registers stacks high saved status execute decode sequential");
    add(cpu, "shiftCarry", 1);
    if (cpu["services"]) {
        add(cpu["services"], "mask", 0x3fff);
        // Direct-entry v1 slots stored only the pending wait mask.
        if (version >= 2) add(cpu["services"], "irqDepth");
    }
    add(bus, "ewram iwram open biosLatch inBios head readable");
    add(bus, "buffered", 8);
    add(bus, "progress pins direction", 15);
    add(bus, "lastDma", 3, -1);
    add(io, "cycles", maxClock);
    add(io, "line", 227);
    add(io, "lineClock", 1231);
    add(io, "dispstat keycnt", 65535);
    add(io, "held", 1023);
    add(io, "waitcnt", 0x5fff);
    add(io, "ie flags", 0x3fff);
    add(io, "hasTimers matched post ime halted", 1);
    for (const timer of io["timers"]) {
        add(timer, "counter reload", 65535);
        add(timer, "control", 199);
        add(timer, "phase", 1023, -2);
    }
    for (const channel of io["channels"]) {
        add(channel, "source destination", 0x0fffffff);
        add(channel, "length control", 65535);
        add(channel, "from to", 0xffffffff, -0x40000);
        add(channel, "remaining active started", 65536);
    }
    add(video, "palette oam vram frame regs ref objectsReady");
    add(video, "cursor", 240);
    add(video["objects"], "pixels window");
    add(sound, "control bias enabled", 65535);
    add(sound, "lastCycle", maxClock);
    for (const fifo of [sound["a"], sound["b"]]) {
        add(fifo, "data head", 31);
        add(fifo, "size", 32);
        add(fifo, "output", 127, -128);
    }
    const psg = sound["psg"];
    add(psg, "ram sweep waveControl routing", 65535);
    add(psg, "step", 7);
    add(psg, "elapsed", 32767);
    add(psg, "left right", 512, -512);
    for (const voice of psg["voices"]) {
        add(voice, "active config control lfsr high sweptDown", 65535);
        add(voice, "length", 256);
        add(voice, "phase", 63);
        add(voice, "volume envelope sweepClock", 15);
        add(voice, "remaining", 1 << 26);
        add(voice, "shadow", 2047);
    }
    const chip = m.backup;
    if (chip) {
        add(chip, "data bits size bank", chip.data.length);
        add(chip, "revision busyUntil", maxClock);
        add(chip, "identify command", 0xb0);
        add(chip, "count length", 81);
        add(chip, "readOffset", 8184, -1);
    }
    return { fields, views, length: fields.length * 8 + views.reduce((sum, v) => sum + v.length, 0) };
}

function transfer(m: Machine, input?: Uint8Array) {
    // Only direct-entry slots gained a field. Keep reset slots and battery
    // records byte-compatible and accept the previous direct-entry layout.
    const version = m.cpu["services"] && input?.[4] !== 1 ? 2 : 1;
    const { fields, views, length } = layout(m, version);
    const data = record(m, "slot", length, input, version);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let pos = header;
    for (const { owner, key, min, max, flag } of fields) {
        const value = input ? view.getFloat64(pos, true) : Number(Reflect.get(owner, key));
        if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error("Invalid state field " + key);
        if (input) Reflect.set(owner, key, flag ? !!value : value);
        else view.setFloat64(pos, value, true);
        pos += 8;
    }
    for (const bytes of views) {
        if (input) bytes.set(data.subarray(pos, pos + bytes.length));
        else data.set(bytes, pos);
        pos += bytes.length;
    }
    validate(m);
    return input ? data : seal(data);
}

function validate(m: Machine) {
    const bus = m.cpu.bus, io = bus.io, timers = io["timers"], chip = m.backup;
    const require = (valid: boolean) => { if (!valid) throw new Error("Invalid hardware state."); };
    const services = m.cpu["services"];
    if (services?.["irqDepth"]) require(!!services["mask"]);
    require(m["boundary"] % frameClocks === 0 && m["boundary"] <= io.cycles);
    require(io.cycles % frameClocks === io.line * 1232 + io["lineClock"]);
    require(io.sound["lastCycle"] <= io.cycles && (bus["head"] & 1) === 0);
    require(io["hasTimers"] === timers.some(t => t.running));
    for (const timer of timers) require(!timer.running || timer.phase < timer.period);
    for (const ch of io["channels"]) {
        require(!ch.active || (!!(ch.control & 0x8000) && ch.remaining > 0));
        require(!ch.started || ch.active);
    }
    if (chip) {
        require(chip.kind === "EEPROM" ? [0, 512, 8192].includes(chip.size) : chip.size === chip.data.length);
        require(!chip["bank"] || (chip.size === 131072 && chip["bank"] === 65536));
        require([0, 1, 2, 3, 4, 5, 0xa0, 0xb0].includes(chip["command"]));
        require([0, 9, 17, 68, 73, 81].includes(chip["length"]) && chip["count"] <= chip["length"]);
        const offset = chip["readOffset"];
        require(offset === -1 || (!(offset & 7) && offset < chip.size));
        require(chip["bits"].every(bit => bit <= 1));
    }
}

export function saveState(machine: Machine) { return transfer(machine); }

// Decode into new hardware. Callers swap sessions only after all checks pass.
export function loadState(machine: Machine, data: Uint8Array) {
    if (!(data instanceof Uint8Array)) throw new Error("Invalid state.");
    const fresh = machine.fresh();
    transfer(fresh, data);
    return fresh;
}
