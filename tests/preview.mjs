import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { checkAudio } from "./audioBrowser.mjs";
import { scene } from "./scene.mjs";
import { fixture, lateTrap } from "./fixture.mjs";

const portrait = (await readFile("styles.css", "utf8")).includes('"./assets/shells/portrait.css"');
const browser = await chromium.launch({ channel: "chrome" });
const sizes = [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844], [320, 640]];

async function verify(file) {
    const page = await browser.newPage({ offline: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    const failures = [];
    page.on("pageerror", e => failures.push(e.message));
    page.on("request", r => {
        if (r.url().startsWith("http") || file.startsWith("dist/") && !r.isNavigationRequest()) failures.push(r.url());
    });
    await page.addInitScript(() => {
        window.pads = [];
        if (window.testBlockedPad) return;
        Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => window.pads });
    });
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    const wait = (selector, text) => page.waitForFunction(([s, t]) =>
        document.querySelector(s)?.textContent.includes(t), [selector, text]);
    const held = async (...names) => {
        const sorted = names.sort().join();
        await page.waitForFunction(expected => [...document.querySelectorAll("[data-pad].held")]
            .map(node => node.dataset.pad).sort().join() === expected, sorted);
        assert.equal(await page.locator("kbd.held").count(), names.length);
    };
    const pad = async (index, buttons = [], axes = []) => {
        await page.evaluate(([i, b, a]) => {
            const p = window.pads[i];
            p.buttons.forEach((button, j) => button.pressed = b.includes(j));
            p.axes = p.axes.map((_, j) => a[j] ?? 0);
        }, [index, buttons, axes]);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const connect = (index, id, mapping = "standard") => page.evaluate(([i, name, mapping]) => {
        window.pads[i] = name ? {
            index: i, id: name, mapping, connected: true, axes: Array(8).fill(0),
            buttons: Array.from({length: 17}, () => ({ pressed: false }))
        } : null;
        window.dispatchEvent(new Event(name ? "gamepadconnected" : "gamepaddisconnected"));
    }, [index, id, mapping]);
    const drop = (name, data) => page.evaluate(([name, bytes]) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(bytes)], name));
        window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, cancelable: true }));
    }, [name, Array.from(data)]);

    // Compare all pixels before presentation filters. A data URL keeps the canvas origin clean.
    const webp = await readFile("assets/standby.webp", "base64");
    assert.ok(await page.evaluate(async data => {
        const canvas = document.querySelector("canvas");
        const image = new Image();
        image.src = "data:image/webp;base64," + data;
        await image.decode();
        if (canvas.width !== 240 || canvas.height !== 160 || image.width !== 240 || image.height !== 160) return false;
        const source = new OffscreenCanvas(240, 160).getContext("2d");
        source.drawImage(image, 0, 0);
        // file: subresources can taint a development canvas. Compare the decoded asset there.
        const art = document.querySelector("#art");
        if (!art.complete || art.naturalWidth !== 240) return false;
        if (art.src.startsWith("file:")) return art.src.endsWith("/assets/standby.webp");
        if (art.src !== image.src) return false;
        const actual = canvas.getContext("2d").getImageData(0, 0, 240, 160).data;
        return source.getImageData(0, 0, 240, 160).data.every((v, i) => v === actual[i]);
    }, webp));
    assert.equal(await page.locator(".deck [data-pad]").count(), 10);
    assert.deepEqual(await page.locator(".bezel-legend span").allTextContents(), ["RGB DISPLAY", "240 × 160"]);
    assert.equal(await page.locator("[data-shape]").count(), 0);
    assert.equal(await page.locator("#pause-btn:disabled,#reset-btn:disabled,.state button:disabled,.state select:disabled").count(), 5);
    for (const mode of ["light", "dark"]) {
        if (mode === "dark") await page.click("#theme-toggle");
        assert.equal(await page.getAttribute("html", "data-theme"), mode);
        for (const [width, height] of sizes) {
            await page.setViewportSize({width, height});
            const screen = await page.locator("canvas").boundingBox();
            const shell = await page.locator(".handheld").boundingBox();
            const panel = await page.locator(".panel").boundingBox();
            const bezel = await page.locator(".bezel").boundingBox();
            const left = await page.locator("[data-pad=l]").boundingBox();
            const right = await page.locator("[data-pad=r]").boundingBox();
            const cross = await page.locator(".dpad").boundingBox();
            const face = await page.locator(".actions").boundingBox();
            assert.equal(shell.height > shell.width, portrait);
            if (portrait) {
                assert.ok(left.y > bezel.y + bezel.height && left.y + left.height < cross.y);
                assert.ok(right.y > bezel.y + bezel.height && right.y + right.height < face.y);
            } else {
                assert.ok(left.y < bezel.y && right.y < bezel.y);
                assert.ok(cross.x + cross.width < bezel.x && face.x > bezel.x + bezel.width);
            }
            assert.ok(Math.abs(screen.width - screen.height * 1.5) < .1);
            if (width === 1440) assert.deepEqual([screen.width, screen.height], [480, 320]);
            assert.ok(width >= 1000 ? panel.x > shell.x + shell.width : panel.y > shell.y + shell.height);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (width === 1440 && mode === "light" && file.startsWith("dist/") && process.argv.includes("--screenshot")) {
                await page.screenshot({ path: "docs/console.jpg", quality: 92 });
            }
        }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click("[data-mode=lcd]");
    await page.locator("#volume").fill("64");
    await page.click("#mute");
    await page.reload();
    assert.equal(await page.getAttribute("html", "data-theme"), "dark");
    assert.equal(await page.getAttribute(".screen", "data-display"), "lcd");
    assert.equal(await page.textContent("#volume-level"), "64%");
    assert.equal(await page.getAttribute("#mute", "aria-pressed"), "true");
    await page.click("#mute");
    await page.click("#sound-test");
    await wait("#sound-test", "♪");
    await wait("#sound-test", "Test");
    assert.ok(await page.isHidden("#error"));
    await page.click("[data-mode=smooth]");
    assert.equal(await page.getAttribute(".screen", "data-display"), "smooth");

    const lcd = page.locator("canvas");
    const frames = () => page.evaluate(async () => {
        for (let i = 0; i < 8; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    });
    assert.equal(await page.getByText("Try demo").count(), 0);
    await page.keyboard.press("Tab"); // force keyboard focus styling before a drop
    await drop("replace.gba", fixture("HARBOR"));
    await wait("#info-title", "HARBOR");
    assert.ok(await page.isEnabled("#reset-btn"));
    assert.ok(await page.isHidden("#open-screen"));
    await wait("#info-status", "Playing");
    await wait("#progress-warning", "unknown");
    assert.equal(await lcd.evaluate(c => getComputedStyle(c).outlineStyle), "none");
    await drop("password.gba", fixture("PASSWORD", "AAWP"));
    await wait("#device", "In-game passwords");
    assert.ok(await page.isHidden("#progress-warning"));
    assert.ok(await page.isHidden("#import-save"));
    assert.ok(await page.isHidden("#export-save"));
    await page.click("#save-state");
    await wait("#advisory", "Slot 1 saved");
    await page.click("#eject");
    await page.reload();
    await drop("renamed.gba", fixture("PASSWORD", "AAWP"));
    await page.click("#load-state");
    await wait("#advisory", "Slot 1 loaded");
    assert.ok(await page.isHidden("#progress-warning"));
    await page.click("#eject");
    const chooser = page.waitForEvent("filechooser");
    await page.click("#open-screen");
    await (await chooser).setFiles({name: "first.GBA", mimeType: "application/octet-stream", buffer: scene()});
    await wait("#info-title", "TWIN PEAKS");
    await wait("#device", "SRAM");
    assert.ok(await page.isVisible("#import-save"));
    assert.ok(await page.isVisible("#export-save"));
    assert.equal(await page.locator("#save-slot option").count(), 9);
    await frames();
    const day = await lcd.screenshot();
    await page.click("#save-state");
    await wait("#advisory", "Slot 1 saved");
    await page.keyboard.press("F5");
    await wait("#advisory", "Quick state saved");
    await page.keyboard.down("Enter");
    await held("start");
    await frames();
    await page.keyboard.up("Enter");
    await wait("#info-status", "Playing");
    const night = await lcd.screenshot();
    assert.ok(!day.equals(night), "Start flips the cartridge's bitmap page");
    await page.click("#pause-btn");
    await page.keyboard.down("z");
    await frames();
    await page.keyboard.up("z");
    await wait("#info-status", "Paused");
    assert.deepEqual(await lcd.screenshot(), night);
    await drop("wrong.gbc", fixture());
    await wait("#error", "uncompressed");
    const broken = fixture();
    broken[0xbc]++;
    await drop("broken.gba", broken);
    await wait("#error", "complement");
    const trap = fixture("TRAP");
    trap.writeUInt32LE(0xefff0000, 0xc0);
    await drop("trap.gba", trap);
    await wait("#error", "SWI 0xff");
    assert.equal(await page.textContent("#info-title"), "TWIN PEAKS");
    await wait("#info-status", "Paused");
    assert.deepEqual(await lcd.screenshot(), night);
    await page.click("#reset-btn");
    await frames();
    await wait("#info-status", "Playing");
    assert.deepEqual(await lcd.screenshot(), night, "Reset retains cartridge SRAM");
    await page.keyboard.down("z");
    await frames();
    await page.keyboard.up("z");
    assert.deepEqual(await lcd.screenshot(), day, "B returns to the day page");
    await connect(0, "Xbox Wireless Controller");
    await pad(0, [9]);
    await held("start");
    await frames();
    await pad(0);
    assert.deepEqual(await lcd.screenshot(), night, "Controller Start reaches the cartridge");
    await connect(0, null);
    await page.click("#pause-btn");
    await page.keyboard.press("Shift+9");
    await wait("#advisory", "Slot 9 saved");
    const saved = page.waitForEvent("download");
    await page.click("#export-save");
    const raw = await readFile(await (await saved).path());
    assert.equal(raw.length, 32768);
    assert.equal(raw[0], 16);
    await page.keyboard.press("F8");
    await wait("#advisory", "Quick state loaded");
    await wait("#progress-warning", "protected");
    await wait("#info-status", "Paused");
    assert.deepEqual(await lcd.screenshot(), day);
    await page.click("#eject");
    await page.reload();
    await drop("renamed.gba", scene());
    await wait("#info-title", "TWIN PEAKS");
    await frames();
    assert.deepEqual(await lcd.screenshot(), night, "Newer battery data survives older quick state, eject and reload");
    await page.keyboard.press("F8");
    await wait("#advisory", "Use F5");
    await page.click("#load-state");
    await wait("#advisory", "Slot 1 loaded");
    assert.deepEqual(await lcd.screenshot(), day);
    await wait("#info-status", "Playing");
    await page.keyboard.press("9");
    await wait("#advisory", "Slot 9 loaded");
    assert.deepEqual(await lcd.screenshot(), night);
    await page.setInputFiles("#save-file", {name: "wrong.sav", mimeType: "application/octet-stream", buffer: raw.subarray(4)});
    await wait("#advisory", "Incorrect");
    assert.deepEqual(await lcd.screenshot(), night);
    raw[0] = 0;
    page.once("dialog", d => d.accept());
    await page.setInputFiles("#save-file", {name: "ok.sav", mimeType: "application/octet-stream", buffer: raw});
    await wait("#advisory", "imported");
    await frames();
    assert.deepEqual(await lcd.screenshot(), day);
    // Simulate data changed by another tab while the current cartridge is open.
    await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open("ts-gba", 1);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("progress", "readwrite");
            const store = tx.objectStore("progress");
            const keys = store.getAllKeys();
            keys.onsuccess = () => store.put(new Uint8Array([9]), keys.result.find(k => k.endsWith("/battery")));
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = reject;
        };
        open.onerror = reject;
    }));
    await page.keyboard.down("Enter");
    await frames();
    await page.keyboard.up("Enter");
    await page.click("#pause-btn");
    await wait("#progress-warning", "another tab");
    await page.click("#eject");
    await drop("damaged.gba", scene());
    await wait("#progress-warning", "Invalid cartridge save");
    await wait("#info-status", "Playing");
    await drop("fault.gba", lateTrap());
    await wait("#info-title", "LATE TRAP");
    await wait("#info-status", "Stopped");
    await wait("#error", "SWI 0xff");
    assert.ok(await page.isDisabled("#pause-btn"));
    assert.ok(await page.isEnabled("#reset-btn"));
    await drop("second.gba", fixture("HARBOR"));
    await wait("#info-title", "HARBOR");
    assert.ok(await page.isHidden("#error"));
    // Simulate a slow file read that completes after eject.
    await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function () {
            File.prototype.arrayBuffer = read;
            return new Promise(resolve => { window.finishRead = () => resolve(read.call(this)); });
        };
    });
    await drop("pending.gba", fixture("PENDING"));
    await page.click("#eject");
    await page.evaluate(() => window.finishRead());
    await frames();
    await wait("#info-title", "No ROM loaded");

    await page.focus("[data-pad=a]");
    await page.keyboard.down("Space");
    await held("a");
    await page.keyboard.up("Space");
    await page.evaluate(() => document.activeElement.blur());
    for (const code of ["ArrowLeft", "z", "w", "Enter"]) await page.keyboard.down(code);
    await held("left", "b", "r", "start");
    assert.equal(await page.getAttribute(".deck", "data-keyinput"), "02d5");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await held();
    for (const code of ["ArrowLeft", "z", "w", "Enter"]) await page.keyboard.up(code);
    await page.keyboard.down("q");
    await page.click("#controls");
    await held();
    await page.keyboard.up("q");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#help", { state: "hidden" });

    const client = await page.context().newCDPSession(page);
    async function touch(selector, id, x = .5, y = .5) {
        const rect = await page.locator(selector).boundingBox();
        return { x: rect.x + rect.width * x, y: rect.y + rect.height * y, id };
    }
    const points = [await touch(".dpad", 1, .5, .15), await touch("[data-pad=b]", 2), await touch("[data-pad=l]", 3)];
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points });
    await held("up", "b", "l");
    points[0] = await touch(".dpad", 1, .79, .22);
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points });
    await held("up", "right", "b", "l");
    await client.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await held();
    await client.detach();

    await connect(0, "Xbox Wireless Controller");
    await connect(1, "8BitDo Pro 2", "");
    await pad(0, [0, 4, 9]);
    await held("b", "l", "start");
    await page.keyboard.down("z");
    await pad(0);
    await held("b");
    await page.keyboard.up("z");
    await held();
    await page.click("#pad-setup");
    await page.selectOption("#pad-layout", "labels");
    await page.click("#pad-cancel");
    await pad(0, [0]);
    await held("b");
    await pad(0);
    await page.click("#pad-setup");
    await page.selectOption("#pad-layout", "labels");
    await page.click("#pad-apply");
    await pad(0, [0]);
    await held("a");
    await pad(0);
    await page.click("#pad-setup");
    await page.selectOption("#pad-select", { index: 2 });
    await wait("#pad-name", "8BitDo");
    await page.click("[data-bind=a]");
    await pad(1, [7]);
    await wait("#pad-signal", "Button 7");
    await wait("[data-bind=a] small", "B7");
    await pad(1);
    await page.click("#pad-test");
    for (const button of [12, 13, 14, 15, 2, 3, 4, 5, 8, 9]) {
        await pad(1, [button]);
        await pad(1);
    }
    await page.click("#test-apply");
    await page.click("#pad-apply");
    await pad(1, [3], [0, 0, 0, 0, 0, 0, -1, 1]);
    await held("a", "left", "down");
    await connect(1, null);
    await held();
    await pad(0, [0]);
    await held();
    await connect(2, "8BitDo Pro 2", "");
    await pad(2, [2, 5]);
    await held("b", "r");
    await page.reload();
    await connect(0, "Xbox Wireless Controller");
    await pad(0, [0]);
    await held();
    await connect(1, "8BitDo Pro 2", "");
    await pad(1, [3]);
    await held("a");
    await pad(1);
    await page.click("#pad-setup");
    await page.click("#pad-defaults");
    await page.click("#pad-apply");
    await pad(1, [1]);
    await held("a");
    await pad(1);
    await held();
    // Restricted browsing contexts must keep keyboard and on-screen input available.
    await page.addInitScript(() => {
        window.testBlockedPad = true;
        Object.defineProperty(window, "indexedDB", { get() { throw new Error("DB blocked"); } });
        Object.defineProperty(window, "localStorage", { get() { throw new Error("Storage blocked"); } });
        Object.defineProperty(navigator, "getGamepads", { value: undefined });
    });
    await page.reload();
    await wait("#gamepad", "Unavailable");
    await page.click("#theme-toggle");
    assert.ok(await page.isVisible("#storage-warning"));
    await page.click("#pad-setup");
    await wait("#pad-help", "HTTPS");
    assert.ok(await page.isDisabled("#pad-test"));
    await page.keyboard.press("Escape");
    await page.waitForSelector("#pad-dialog", { state: "hidden" });
    await page.keyboard.down("x");
    await held("a");
    await page.keyboard.up("x");
    await held();
    await drop("private.gba", scene());
    await wait("#progress-warning", "storage unavailable");
    assert.ok(await page.isDisabled("#save-state"));
    await page.keyboard.press("F5");
    await wait("#advisory", "Quick state saved");
    await page.keyboard.press("F8");
    await wait("#advisory", "Quick state loaded");
    assert.deepEqual(failures, []);
    console.log(file, "passed offline layout, save recovery, cartridge playback, display, audio, media, keyboard, touch and gamepad tests");
    await page.close();
}

try {
    console.log("Chrome", browser.version());
    for (const file of ["index.html", "dist/ts-GBA.html"]) await verify(file);
    await checkAudio(browser);
    assert.deepEqual(await readFile("dist/ts-GBA.html"), await readFile("dist/app/index.html"));
} finally {
    await browser.close();
}
