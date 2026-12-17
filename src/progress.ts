import { element } from "./dom.js";
import type { Machine } from "./machine.js";
import type { GameSaves } from "./storage.js";

export function setupProgress(restore: (machine: Machine) => void, focus: () => void) {
    const slots = element<HTMLSelectElement>("save-slot");
    const save = element<HTMLButtonElement>("save-state");
    const load = element<HTMLButtonElement>("load-state");
    const note = element("advisory");
    const warning = element("progress-warning");
    const file = element<HTMLInputElement>("save-file");
    const download = element<HTMLButtonElement>("export-save");
    const upload = element<HTMLButtonElement>("import-save");
    const label = element("device");
    let machine: Machine | undefined, saves: GameSaves | undefined;
    let busy = false, stopped = false, generation = 0, deadline = 0;
    let closing = Promise.resolve();
    for (let i = 1; i <= 9; i++) slots.add(new Option("Slot " + i, String(i)));

    function message(text = "") {
        note.textContent = text;
        note.hidden = !text;
    }

    function refresh() {
        const chip = machine?.backup;
        slots.disabled = busy || !saves?.persistent;
        save.disabled = slots.disabled || stopped;
        load.disabled = slots.disabled || !saves?.slots.has(Number(slots.value));
        for (const item of slots.options) {
            item.textContent = "Slot " + item.value + (saves?.slots.has(Number(item.value)) ? " ✓" : "");
        }
        const passwords = machine?.info.backup === "Password";
        element("battery").hidden = !chip && !passwords;
        download.hidden = upload.hidden = !chip;
        download.disabled = busy || !chip?.size;
        upload.disabled = busy || !chip;
        label.textContent = passwords ? "In-game passwords · Save states" : chip ? chip.kind + (chip.size ? " · " +
            (chip.size < 1024 ? chip.size + " B" : (chip.size >> 10) + " KiB") : "") : "";
        const notices = [machine && !machine.info.fixed ? "Nonstandard header." : "",
            machine?.info.backup === "Unknown" ? "Save device unknown. Cartridge saves are unavailable." : "", saves?.warning];
        warning.textContent = notices.filter(Boolean).join(" ");
        warning.hidden = !warning.textContent;
    }

    function flush() {
        if (!saves || !machine) return closing;
        const current = saves;
        return current.flush(machine).then(() => {
            if (current === saves && current.warning) refresh();
        });
    }

    function close() {
        if (saves) {
            closing = flush();
            saves.close();
        }
        generation++;
        saves = machine = undefined;
        busy = stopped = false;
        message();
        refresh();
    }

    async function operation(write: boolean, slot: number) {
        if (!machine || !saves || busy || (write && stopped)) return;
        const id = generation;
        busy = true;
        if (slot) slots.value = String(slot);
        refresh();
        try {
            if (write) await saves.save(machine, slot);
            else {
                const next = await saves.load(machine, slot);
                if (id !== generation) return;
                void flush();
                saves.protect(machine, next);
                machine = next;
                stopped = false;
                restore(next);
            }
            if (id === generation) message((slot ? "Slot " + slot : "Quick state") + (write ? " saved." : " loaded."));
        } catch (e) {
            if (id === generation) message(e instanceof Error ? e.message : "State operation failed.");
        } finally {
            if (id === generation) {
                busy = false;
                refresh();
                focus();
            }
        }
    }

    slots.onchange = refresh;
    save.onclick = () => void operation(true, Number(slots.value));
    load.onclick = () => void operation(false, Number(slots.value));
    window.addEventListener("keydown", event => {
        if (!machine || event.altKey || event.ctrlKey || event.metaKey || document.querySelector("dialog[open]")) return;
        const digit = /^Digit([1-9])$/.exec(event.code);
        if (!digit && event.code !== "F5" && event.code !== "F8") return;
        event.preventDefault();
        if (!event.repeat) void operation(digit ? event.shiftKey : event.code === "F5", digit ? +digit[1] : 0);
    });

    download.onclick = () => {
        if (!machine?.backup?.size) return;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([machine.backup.export()]));
        link.download = (machine.info.code || machine.identity.slice(0, 12)) + ".sav";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        focus();
    };
    upload.onclick = () => file.click();
    file.onchange = async () => {
        const input = file.files?.[0];
        file.value = "";
        if (!input || !machine?.backup || !saves || busy) return;
        const id = generation;
        busy = true;
        refresh();
        try {
            if (input.size > machine.info.capacity || (machine.backup.size && input.size !== machine.backup.size)) {
                throw new Error("Incorrect cartridge save size.");
            }
            const raw = new Uint8Array(await input.arrayBuffer());
            if (id !== generation) return;
            const next = machine.fresh();
            next.backup!.import(raw);
            next.step(0);
            if (!confirm("Replace the current cartridge save and restart? A raw .sav file cannot verify the game.")) return;
            machine = next;
            stopped = false;
            restore(next);
            await saves.replace(next);
            if (id === generation) message("Cartridge save imported.");
        } catch (e) {
            if (id === generation) message(e instanceof Error ? e.message : "Save import failed.");
        } finally {
            if (id === generation) {
                busy = false;
                refresh();
                focus();
            }
        }
    };

    refresh();
    window.addEventListener("pagehide", () => void flush());
    return {
        close, flush,
        attach(next: Machine, session: GameSaves) {
            close();
            machine = next;
            saves = session;
            slots.value = "1";
            deadline = 0;
            refresh();
        },
        reset(fault = false) {
            generation++;
            busy = false;
            stopped = fault;
            message();
            refresh();
        },
        tick(now: number) {
            if (now < deadline) return;
            deadline = now + 500;
            if (download.disabled && machine?.backup?.size && !busy) refresh();
            void flush();
        }
    };
}
