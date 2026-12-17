import type { Machine } from "./machine.js";
import { loadBattery, loadState, saveBattery, saveState } from "./state.js";

const storeName = "progress";
function same(a?: Uint8Array, b?: Uint8Array) {
    return a === b || (a instanceof Uint8Array && b instanceof Uint8Array &&
        a.length === b.length && a.every((v,i) => b[i] === v));
}

function openDatabase() {
    return new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("ts-gba", 1);
        let expired = false;
        const fail = () => {
            expired = true;
            clearTimeout(timer);
            reject(new Error("Browser storage unavailable"));
        };
        const timer = setTimeout(fail, 3000);
        request.onblocked = request.onerror = fail;
        request.onupgradeneeded = () => request.result.createObjectStore(storeName);
        request.onsuccess = () => {
            clearTimeout(timer);
            const db = request.result;
            if (expired) return db.close();
            db.onversionchange = () => db.close();
            resolve(db);
        };
    });
}

// Resolve on transaction completion, including durable writes. Battery writes
// compare against the last record read in this tab inside the same transaction.
function transaction<T>(db: IDBDatabase, mode: IDBTransactionMode,
    start: (store: IDBObjectStore) => IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName,mode);
        const request = start(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error ?? new Error("Save changed in another tab"));
    });
}

const unavailable = "Browser storage unavailable. F5 and F8 still work for this session.";
const protectedSave = "Cartridge save protected. Use a slot or export .sav to keep this timeline.";

export class GameSaves {
    readonly slots = new Set<number>();
    private db?: IDBDatabase;
    private quick?: Uint8Array;
    private stored?: Uint8Array;
    private revision = -1;
    private pending = Promise.resolve();
    private locked = false;
    private timelineProtected = false;
    warning = "";

    constructor(readonly id: string) {}

    get persistent() { return !!this.db; }
    private get key() { return this.id + "/battery"; }

    async open(machine: Machine) {
        try {
            const db = this.db = await openDatabase();
            const prefix = this.id + "/slot/";
            const keys = await transaction(db, "readonly", store =>
                store.getAllKeys(IDBKeyRange.bound(prefix + "1", prefix + "9")));
            for (const key of keys) this.slots.add(Number(String(key).slice(prefix.length)));
            if (!machine.backup) return;
            this.stored = await transaction(db, "readonly", store => store.get(this.key));
            if (this.stored !== undefined) {
                try { loadBattery(machine, this.stored); }
                catch {
                    this.locked = true;
                    this.warning = "Invalid cartridge save. Original protected. State slots are still available.";
                }
            }
            this.revision = machine.backup.revision;
        } catch {
            this.close();
            this.warning = unavailable;
        }
    }

    close() {
        const db = this.db;
        this.db = undefined;
        this.quick = undefined;
        void this.pending.then(() => db?.close());
    }

    flush(machine: Machine) {
        const db = this.db, chip = machine.backup;
        if (!db || this.locked || this.timelineProtected || !chip?.size || chip.revision === this.revision) return this.pending;
        this.revision = chip.revision;
        const data = saveBattery(machine);
        this.pending = this.pending.then(async () => {
            if (this.locked || same(this.stored, data)) return;
            try {
                await transaction(db, "readwrite", store => {
                    const check = store.get(this.key);
                    check.onsuccess = () => {
                        if (!same(check.result, this.stored)) store.transaction.abort();
                        else store.put(data, this.key);
                    };
                    return check;
                });
                this.stored = data;
            } catch {
                this.locked = true;
                this.warning = "Cartridge write failed or another tab saved first. Use a slot or export .sav.";
            }
        });
        return this.pending;
    }

    // The restored chip stays usable, but a different timeline may never
    // automatically replace the last battery record, including on pagehide.
    protect(current: Machine, restored: Machine) {
        const a = current.backup, b = restored.backup;
        if (!a || !b) return;
        if (a.size !== b.size || !same(a.data, b.data)) {
            if (!this.locked) this.warning = protectedSave;
            this.timelineProtected = true;
        }
        this.revision = b.revision;
    }

    // Called only for an explicitly confirmed raw save import.
    replace(machine: Machine) {
        if (this.timelineProtected && !this.locked) this.warning = "";
        this.timelineProtected = false;
        this.revision = -1;
        return this.flush(machine);
    }

    private slotKey(slot: number) {
        if (!Number.isInteger(slot) || slot < 1 || slot > 9) throw new Error("Invalid save slot.");
        return this.id + "/slot/" + slot;
    }

    async save(machine: Machine, slot: number) {
        if (slot === 0) {
            this.quick = saveState(machine);
            return;
        }
        if (!this.db) throw new Error(unavailable);
        const key = this.slotKey(slot), data = saveState(machine);
        await transaction(this.db, "readwrite", store => store.put(data, key));
        this.slots.add(slot);
    }

    async load(machine: Machine, slot: number) {
        let data = this.quick;
        if (slot !== 0) {
            if (!this.db) throw new Error(unavailable);
            const key = this.slotKey(slot);
            data = await transaction(this.db, "readonly", store => store.get(key));
        }
        if (!data) throw new Error(slot ? "This slot is empty." : "Use F5 to save a quick state first.");
        return loadState(machine, data);
    }
}
