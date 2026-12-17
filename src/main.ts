import { element, load, save } from "./dom.js";
import { setupInput } from "./input.js";
import { AudioOutput } from "./audioOutput.js";
import { SoundCheck } from "./music.js";
import { masterClock } from "./sound.js";
import { Orbit } from "./orbit.js";
import { frameClocks } from "./video.js";
import { keyInput } from "./gamepads.js";
import { headerSize, previewHeader } from "./cartridge.js";

const screen = document.querySelector(".screen")!;
const canvas = document.querySelector("canvas")!;
const art = element<HTMLImageElement>("art");
const standbyLabel = canvas.getAttribute("aria-label")!;
let orbit: Orbit | undefined;
function drawStandby() {
    if (orbit || !art.naturalWidth) return;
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
const note = element("advisory");
const demo = element<HTMLButtonElement>("demo");
const pause = element<HTMLButtonElement>("pause-btn");
const reset = element<HTMLButtonElement>("reset-btn");
const openScreen = element("open-screen");
const previewStatus = element("info-status");
let selection = 0;
let held = 0;
let animation = 0;
let deadline = 0;
let paused = false;
const interval = frameClocks * 1000 / masterClock;
const context2d = canvas.getContext("2d")!;
const pixels = context2d.createImageData(240, 160);

function present(frame: Uint16Array) {
    const data = pixels.data;
    for (let i = 0; i < frame.length; i++) {
        const p = frame[i];
        data[i * 4] = (p & 31) * 255 / 31;
        data[i * 4 + 1] = ((p >> 5) & 31) * 255 / 31;
        data[i * 4 + 2] = (p >> 10) * 255 / 31;
        data[i * 4 + 3] = 255;
    }
    context2d.putImageData(pixels, 0, 0);
}

function schedule() {
    cancelAnimationFrame(animation);
    deadline = 0;
    if (!document.hidden && (check || (orbit && !paused))) animation = requestAnimationFrame(tick);
}

function tick(now: number) {
    if (document.hidden) return;
    if (!deadline || now - deadline > 3 * interval) deadline = now;
    let frame;
    while (now >= deadline) {
        if (orbit && !paused) frame = orbit.step(held);
        if (check && !check.step()) {
            check = undefined;
            soundTest.disabled = false;
            soundTest.textContent = "Test";
        }
        deadline += interval;
    }
    if (frame) present(frame);
    if (check || (orbit && !paused)) animation = requestAnimationFrame(tick);
}

document.addEventListener("visibilitychange", () => {
    clearAudio();
    if (!document.hidden && orbit && !paused) void enableAudio();
    schedule();
});

function pauseDemo(value: boolean) {
    paused = value;
    clearAudio();
    if (orbit && !paused) void enableAudio();
    pause.querySelector("span")!.textContent = paused ? "Resume" : "Pause";
    pause.querySelector("path")!.setAttribute("d", paused ? "M7 5l11 7-11 7Z" : "M8 5v14M16 5v14");
    schedule();
}

function stopDemo() {
    if (!orbit) {
        clearAudio();
        schedule();
        return;
    }
    orbit = undefined;
    pauseDemo(false);
    pause.disabled = reset.disabled = true;
    reset.title = "Restart cartridge";
    eject.title = eject.ariaLabel = "Eject cartridge";
    canvas.setAttribute("aria-label", standbyLabel);
    openScreen.hidden = false;
    drawStandby();
}

function startDemo() {
    selection++;
    orbit = new Orbit((left, right, rate, cycle) => {
        if (!check) audio.sample(left, right, rate, cycle);
    });
    demo.hidden = previewStatus.hidden = note.hidden = openScreen.hidden = true;
    title.textContent = "Orbit";
    title.title = "Built-in graphics demo";
    metadata.textContent = "L/R or Q/W to rotate";
    canvas.setAttribute("aria-label", "Orbit. A survey ship flies between a ringed planet and a blue moon.");
    eject.hidden = pause.disabled = reset.disabled = false;
    eject.title = eject.ariaLabel = "Exit demo";
    reset.title = "Restart demo";
    document.body.dataset.state = "demo";
    report();
    pauseDemo(false);
    present(orbit.step(0));
}
demo.onclick = () => { startDemo(); pause.focus(); };
pause.onclick = () => pauseDemo(!paused);
reset.onclick = startDemo;

async function preview(file: File) {
    const id = ++selection;
    try {
        if (!/\.gba$/i.test(file.name)) throw new Error("Choose an uncompressed .gba file.");
        const bytes = await file.slice(0, headerSize).arrayBuffer();
        if (id !== selection) return;
        const info = previewHeader(new Uint8Array(bytes), file.size);
        stopDemo();
        demo.hidden = true;
        previewStatus.hidden = false;
        title.textContent = info.title || file.name;
        title.title = file.name;
        const size = file.size / 1048576;
        metadata.textContent = [info.code, size < 1 ? Math.ceil(file.size / 1024) + " KiB" : +size.toFixed(2) + " MiB",
            "Rev " + info.version].filter(Boolean).join(" · ");
        note.textContent = (info.fixed ? "" : "Nonstandard header. ") +
            "Cartridge preview only. Game execution is still in development.";
        eject.hidden = note.hidden = false;
        element("prompt").textContent = "Cartridge ready";
        element("hint").textContent = "Preview only · Click to replace";
        document.body.dataset.state = "selected";
        report();
    } catch (e) {
        if (id === selection) report(e instanceof Error ? e.message : "Could not read the file.");
    }
}
eject.onclick = () => {
    selection++;
    stopDemo();
    demo.hidden = false;
    previewStatus.hidden = true;
    title.textContent = "No ROM loaded";
    title.title = "";
    metadata.textContent = "Drop a .gba file";
    element("prompt").textContent = "Insert cartridge";
    element("hint").textContent = "Click or drop a .gba file";
    eject.hidden = note.hidden = true;
    delete document.body.dataset.state;
    report();
    element("load-rom").focus();
};
element("load-rom").onclick = element("open-screen").onclick = () => picker.click();
picker.onchange = () => {
    const file = picker.files?.[0];
    if (file) void preview(file);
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
    if (file) void preview(file);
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
setupInput(showKeys);
