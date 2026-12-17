import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// A normal Playwright Page forces focus, making even background tabs appear
// visible. Use a separate browser context over the same local Chrome pipe.
export async function checkAudio(browser) {
    const chrome = await browser.newBrowserCDPSession();
    const context = await chrome.send("Target.createBrowserContext", { disposeOnDetach: true });
    try {
        const tab = await chrome.send("Target.createTarget", { ...context, url: pathToFileURL("dist/ts-GBA.html").href });
        const { sessionId } = await chrome.send("Target.attachToTarget", tab);
        let seq = 0;
        async function evaluate(expression) {
            const id = ++seq;
            const reply = new Promise((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error("No response from audio tab")), 5000);
                const receive = event => {
                    if (event.sessionId !== sessionId) return;
                    const message = JSON.parse(event.message);
                    if (message.id !== id) return;
                    clearTimeout(timeout);
                    chrome.off("Target.receivedMessageFromTarget", receive);
                    if (message.error || message.result.exceptionDetails) reject(new Error(event.message));
                    else resolve(message.result.result.value);
                };
                chrome.on("Target.receivedMessageFromTarget", receive);
            });
            await chrome.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({
                id, method: "Runtime.evaluate", params: { expression, userGesture: true, returnByValue: true }
            }) });
            return reply;
        }
        async function until(expression) {
            for (let i = 0; i < 100; i++) {
                if (await evaluate(expression)) return;
                await sleep(30);
            }
            throw new Error("Timed out waiting for " + expression);
        }
        await until('document.readyState === "complete" && !!document.querySelector("#demo")');
        await evaluate("(" + monitor.toString() + ")()");
        await evaluate('document.querySelector("#demo").click()');
        await until("stats().started > 6 && stats().queued > 0");
        const before = await evaluate("stats()");
        assert.ok(before.queued > 0 && before.queued <= 80);
        const other = await chrome.send("Target.createTarget", { ...context, url: "about:blank", newWindow: false });
        await chrome.send("Target.activateTarget", other);
        await until("document.hidden");
        const hidden = await evaluate("stats()");
        await sleep(200);
        assert.equal(hidden.queued, 0);
        assert.equal((await evaluate("stats()")).started, hidden.started);
        await chrome.send("Target.activateTarget", tab);
        await until("!document.hidden && stats().started > " + (hidden.started + 4) + " && stats().queued > 0");
        const after = await evaluate("stats()");
        assert.ok(after.queued > 0 && after.queued <= 80);
        console.log("Orbit queue in ms before / hidden / returned", before.queued, hidden.queued, after.queued);
        assert.ok(after.maximum <= 80 && after.stereo);
        await evaluate("ctx.suspend(); void 0");
        await until('ctx.state === "suspended" && stats().queued === 0');
        await evaluate("ctx.resume(); void 0");
        await until("stats().queued > 0");
        await evaluate('document.querySelector("#pause-btn").click()');
        assert.equal((await evaluate("stats()")).queued, 0);
        await evaluate('document.querySelector("#reset-btn").click()');
        await until("stats().queued > 0");
        const resets = (await evaluate("stats()")).stopped;
        await evaluate('document.querySelector("#reset-btn").click()');
        assert.ok((await evaluate("stats()")).stopped > resets);
        await until("stats().queued > 0");
        await evaluate('document.querySelector("#eject").click()');
        assert.equal((await evaluate("stats()")).queued, 0);
        await evaluate('document.querySelector("#demo").click()');
        await until("stats().queued > 0");
        const replaced = (await evaluate("stats()")).stopped;
        await evaluate(`(() => {
            const transfer = new DataTransfer();
            const bytes = new Uint8Array([` + fixture().join(",") + `]);
            transfer.items.add(new File([bytes], "replacement.gba"));
            window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer }));
        })()`);
        await until('document.body.dataset.state === "selected"');
        assert.ok((await evaluate("stats()")).stopped > replaced);
        await until("stats().queued > 0");
        console.log("Audio suspend, pause, reset, eject and cartridge replacement cleared queued sources");
    } finally {
        await chrome.send("Target.disposeBrowserContext", context);
        await chrome.detach();
    }
}

function monitor() {
    const active = new Map();
    let started = 0, stopped = 0, maximum = 0, stereo = false;
    const create = AudioContext.prototype.createBufferSource;
    window.stats = () => {
        const now = window.ctx?.currentTime ?? 0;
        const queued = Math.round((Math.max(now, ...active.values()) - now) * 1000);
        return { started, stopped, maximum, stereo, queued };
    };
    AudioContext.prototype.createBufferSource = function () {
        window.ctx = this;
        const source = create.call(this);
        const start = source.start.bind(source), stop = source.stop.bind(source);
        source.start = (when, ...args) => {
            start(when, ...args);
            started++;
            active.set(source, when + source.buffer.duration);
            maximum = Math.max(maximum, window.stats().queued);
            const left = source.buffer.getChannelData(0), right = source.buffer.getChannelData(1);
            stereo ||= left.some((value, i) => value !== right[i]);
        };
        source.stop = (...args) => {
            active.delete(source);
            stopped++;
            stop(...args);
        };
        source.addEventListener("ended", () => active.delete(source));
        return source;
    };
}
