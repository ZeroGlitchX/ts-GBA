import { traceDma, traceInterrupt } from "../tests/timingFixture.mjs";

const hex = n => n.toString(16).padStart(8, "0");
console.log("Timer 0 and IRQ return. State before each step");
console.log("clock    pc       mode  halt  IF  result");
for (const s of traceInterrupt()) {
    console.log(String(s.cycle).padStart(5), "  " + hex(s.pc), " " + s.mode.toString(16),
        "   " + Number(s.halt), "  " + s.flags, " " + s.result);
}
for (const control of [0, 8]) {
    const trace = traceDma(control);
    console.log("\nDMA3 and ARM fetch with WAITCNT", hex(control));
    for (const e of trace.events) {
        const details = "address" in e ? (e.sequential ? "S " : "N ") + hex(e.address) : "";
        console.log(e.cycle + "+" + e.clocks, e.kind, details);
    }
    console.log("IWRAM", hex(trace.word), "next instruction at clock", trace.cycles);
}
