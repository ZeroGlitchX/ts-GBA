import { element, load, save } from "./dom.js";
import { setupInput } from "./input.js";
import { keyInput } from "./gamepads.js";
import { headerSize, previewHeader } from "./cartridge.js";

const screen = document.querySelector(".screen")!;
const canvas = document.querySelector("canvas")!;
const art = element<HTMLImageElement>("art");
function drawStandby() {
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
let context: AudioContext | undefined;
let gain: GainNode | undefined;
let muted = load("mute") === "true";
volume.value = load("volume") || "50";
function audioControls() {
    if (gain) gain.gain.value = muted ? 0 : volume.valueAsNumber / 100;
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

// Short host-only chime. No emulated sound devices are connected yet.
soundTest.onclick = async () => {
    soundTest.disabled = true;
    report();
    try {
        context ??= new AudioContext();
        await context.resume();
        if (!gain) {
            gain = context.createGain();
            gain.connect(context.destination);
        }
        audioControls();
        const audio = context;
        const output = gain;
        const start = audio.currentTime;
        [523.25, 659.25, 783.99, 1046.5].forEach((hz, i) => {
            const tone = audio.createOscillator();
            const envelope = audio.createGain();
            const time = start + i * .1;
            tone.type = "triangle";
            tone.frequency.value = hz;
            envelope.gain.setValueAtTime(0, time);
            envelope.gain.linearRampToValueAtTime(.24, time + .012);
            envelope.gain.exponentialRampToValueAtTime(.0001, time + .34);
            tone.connect(envelope).connect(output);
            tone.start(time);
            tone.stop(time + .35);
        });
        soundTest.textContent = "♪";
        setTimeout(() => {
            soundTest.disabled = false;
            soundTest.textContent = "Test";
        }, 660);
    } catch {
        report("Audio unavailable. Check the browser’s sound permissions.");
        soundTest.disabled = false;
    }
};

const picker = element<HTMLInputElement>("rom-file");
const eject = element("eject");
const title = element("info-title");
const metadata = element("metadata");
const note = element("advisory");
let selection = 0;
async function preview(file: File) {
    const id = ++selection;
    try {
        if (!/\.gba$/i.test(file.name)) throw new Error("Choose an uncompressed .gba file.");
        const bytes = await file.slice(0, headerSize).arrayBuffer();
        if (id !== selection) return;
        const info = previewHeader(new Uint8Array(bytes), file.size);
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
    deck.dataset.keyinput = keyInput(mask).toString(16).padStart(4, "0");
}
showKeys(0);
setupInput(showKeys);
