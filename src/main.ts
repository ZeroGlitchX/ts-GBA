import { element, load, save } from "./dom.js";
import { setupInput } from "./input.js";
import { AudioOutput } from "./audioOutput.js";
import { SoundCheck } from "./music.js";
import { GameSaves } from "./storage.js";
import { setupProgress } from "./progress.js";
import { keyInput } from "./gamepads.js";
import { Machine } from "./machine.js";
import { convertFrame, FrameClock } from "./display.js";
import { maxRomSize } from "./cartridge.js";

const screen = document.querySelector(".screen")!;
const canvas = document.querySelector("canvas")!;
const art = element<HTMLImageElement>("art");
const standbyLabel = canvas.getAttribute("aria-label")!;
let active: Machine | undefined;
function drawStandby() {
    if (active || !art.naturalWidth) return;
    canvas.getContext("2d")!.drawImage(art, 0, 0);
}
if (art.complete && art.naturalWidth) drawStandby();
else art.addEventListener("load", drawStandby, { once: true });

const theme = element("theme-toggle");
function setTheme(dark: boolean) {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')!.setAttribute("content", dark ? "#202128" : "#e7e8eb");
    theme.setAttribute("aria-pressed", String(dark));
    theme.title = dark ? "Switch to light mode" : "Switch to dark mode";
}
setTheme(load("theme") === "dark");
theme.onclick = () => {
    setTheme(document.documentElement.dataset.theme !== "dark");
    save("theme", document.documentElement.dataset.theme!);
};

const modes = document.querySelectorAll<HTMLButtonElement>("[data-mode]");
function setMode(mode: string) {
    screen.setAttribute("data-display", mode);
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
}
for (const button of modes) {
    const mode = button.dataset.mode!;
    if (load("display") === mode) setMode(mode);
    button.onclick = () => { setMode(mode); save("display", mode); };
}

const error = element("error");
const volume = element<HTMLInputElement>("volume");
const mute = element("mute");
const soundTest = element<HTMLButtonElement>("sound-test");
const audio = new AudioOutput();
let muted = load("mute") === "true";
volume.value = load("volume") || "50";
function audioControls() {
    audio.volume = muted ? 0 : volume.valueAsNumber / 100;
    const level = volume.value + "%";
    volume.style.setProperty("--level", level);
    element("volume-level").textContent = level;
    mute.setAttribute("aria-pressed", String(muted));
    mute.title = mute.ariaLabel = muted ? "Unmute" : "Mute";
}
volume.oninput = () => {
    muted = false;
    save("mute", "false");
    save("volume", volume.value);
    audioControls();
};
mute.onclick = () => {
    muted = !muted;
    save("mute", String(muted));
    audioControls();
};
audioControls();

function report(message = "") {
    error.textContent = message;
    error.hidden = !message;
}

let check: SoundCheck | undefined;
let audioSession = 0;

function clearAudio() {
    audioSession++;
    check = undefined;
    audio.clear();
    soundTest.disabled = false;
    soundTest.textContent = "Test";
}

async function enableAudio(test = false) {
    const id = audioSession;
    try {
        await audio.enable();
        if (id !== audioSession || document.hidden) return;
        if (test) {
            check = new SoundCheck(audio.sample);
            soundTest.textContent = "♪";
            schedule();
        }
    } catch {
        if (id !== audioSession) return;
        clearAudio();
        report("Audio unavailable. Check the browser’s sound permissions.");
    }
}

soundTest.onclick = () => {
    report();
    clearAudio();
    soundTest.disabled = true;
    void enableAudio(true);
};

const picker = element<HTMLInputElement>("rom-file");
const eject = element("eject");
const title = element("info-title");
const metadata = element("metadata");
const pause = element<HTMLButtonElement>("pause-btn");
const reset = element<HTMLButtonElement>("reset-btn");
const openScreen = element("open-screen");
const status = element("info-status");
let selection = 0;
let held = 0;
let animation = 0;
const clock = new FrameClock();
let paused = false;
const context2d = canvas.getContext("2d")!;
const pixels = context2d.createImageData(240, 160);

function focusGame() { canvas.focus({ preventScroll: true }); }
const progress = setupProgress(machine => {
    selection++;
    begin(machine, machine.cpu.bus.video.frame, paused && !pause.disabled);
}, focusGame);

function present(frame: Uint16Array) {
    convertFrame(frame, pixels.data);
    context2d.putImageData(pixels, 0, 0);
}

function schedule() {
    cancelAnimationFrame(animation);
    clock.reset();
    if (!document.hidden && (check || (active && !paused))) animation = requestAnimationFrame(tick);
}

function tick(now: number) {
    if (document.hidden) return;
    let frame;
    for (let due = clock.due(now); due > 0; due--) {
        if (active && !paused) {
            try {
                frame = active.step(held);
            } catch (error) {
                stopOnError(error);
                return;
            }
        }
        if (check && !check.step()) {
            check = undefined;
            soundTest.disabled = false;
            soundTest.textContent = "Test";
        }
    }
    if (frame) {
        present(frame);
        progress.tick(now);
    }
    if (check || (active && !paused)) animation = requestAnimationFrame(tick);
}

document.addEventListener("visibilitychange", () => {
    if (document.hidden) void progress.flush();
    clearAudio();
    if (!document.hidden && active && !paused) void enableAudio();
    schedule();
});

function setPaused(value: boolean) {
    paused = value;
    clearAudio();
    if (active && !paused && !document.hidden) void enableAudio();
    if (paused) void progress.flush();
    if (active) document.body.dataset.state = paused ? "paused" : "selected";
    status.textContent = paused ? "Paused" : "Playing";
    pause.querySelector("span")!.textContent = paused ? "Resume" : "Pause";
    pause.querySelector("path")!.setAttribute("d", paused ? "M7 5l11 7-11 7Z" : "M8 5v14M16 5v14");
    schedule();
}

function stopOnError(error: unknown) {
    setPaused(true);
    progress.reset(true);
    pause.disabled = true;
    document.body.dataset.state = "stopped";
    status.textContent = "Stopped";
    report(error instanceof Error ? error.message : "Cartridge execution stopped.");
}

function playSample(left: number, right: number, rate: number, cycle: number) {
    if (!check) audio.sample(left, right, rate, cycle);
}

function begin(session: Machine, firstFrame: Uint16Array, frozen = false) {
    active = session;
    active.output = playSample;
    openScreen.hidden = true;
    status.hidden = eject.hidden = pause.disabled = reset.disabled = false;
    report();
    setPaused(frozen);
    present(firstFrame);
    focusGame();
}

pause.onclick = () => {
    setPaused(!paused);
    focusGame();
};
reset.onclick = () => {
    if (!active) return;
    selection++;
    void progress.flush();
    progress.reset();
    try {
        active.reset();
        begin(active, active.step(0));
    } catch (error) {
        stopOnError(error);
    }
};

async function insert(file: File) {
    const id = ++selection;
    let next: GameSaves | undefined;
    try {
        if (!/\.gba$/i.test(file.name)) throw new Error("Choose an uncompressed .gba file.");
        if (file.size > maxRomSize) throw new Error("Choose a raw .gba file up to 32 MiB.");
        const bytes = await file.arrayBuffer();
        if (id !== selection) return;
        // Boot in isolation. A failed read, invalid image or first-frame trap
        // leaves the old machine, SRAM, screen and audio queue untouched.
        const candidate = new Machine(new Uint8Array(bytes), file.size);
        next = new GameSaves(candidate.identity);
        await progress.flush();
        await next.open(candidate);
        if (id !== selection) return;
        const firstFrame = candidate.step(0);
        const info = candidate.info;
        title.textContent = info.title || file.name;
        title.title = file.name;
        const size = file.size / 1048576;
        metadata.textContent = [info.code, size < 1 ? Math.ceil(file.size / 1024) + " KiB" : +size.toFixed(2) + " MiB",
            "Rev " + info.version].filter(Boolean).join(" · ");
        progress.attach(candidate, next);
        next = undefined;
        canvas.setAttribute("aria-label", title.textContent);
        begin(candidate, firstFrame);
    } catch (e) {
        if (id === selection) report(e instanceof Error ? e.message : "Could not read the file.");
    } finally {
        next?.close();
    }
}
eject.onclick = () => {
    selection++;
    progress.close();
    active = undefined;
    setPaused(false);
    pause.disabled = reset.disabled = true;
    canvas.setAttribute("aria-label", standbyLabel);
    openScreen.hidden = false;
    drawStandby();
    status.hidden = true;
    title.textContent = "No ROM loaded";
    title.title = "";
    metadata.textContent = "Drop a .gba file";
    eject.hidden = true;
    delete document.body.dataset.state;
    report();
    element("load-rom").focus();
};
element("load-rom").onclick = element("open-screen").onclick = () => picker.click();
picker.onchange = () => {
    const file = picker.files?.[0];
    if (file) void insert(file);
    picker.value = "";
};
window.ondragover = event => {
    event.preventDefault();
    if (event.dataTransfer?.types.includes("Files")) document.body.classList.add("dragging");
};
window.ondragleave = event => {
    if (!event.relatedTarget) document.body.classList.remove("dragging");
};
window.ondrop = event => {
    event.preventDefault();
    document.body.classList.remove("dragging");
    if (document.querySelector("dialog[open]")) return;
    const file = event.dataTransfer?.files[0];
    if (file) void insert(file);
};

const help = element<HTMLDialogElement>("help");
element("key-guide").append(...Array.from(document.querySelectorAll(".keyboard dl > div"), row => row.cloneNode(true)));
element("controls").onclick = () => help.showModal();

const deck = document.querySelector<HTMLElement>(".deck")!;
function showKeys(mask: number) {
    held = mask;
    deck.dataset.keyinput = keyInput(mask).toString(16).padStart(4, "0");
}
showKeys(0);
setupInput(showKeys, () => !paused && !!active?.cpu.bus.rumble);
