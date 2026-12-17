import { Arm7tdmi } from "../dist/cpu.js";
import { probe } from "../tests/fixture.mjs";

const hex = (value, width = 8) => value.toString(16).padStart(width, "0");
function logBus(event) {
    const time = String(event.cycle).padStart(3) + "+" + event.clocks;
    if (event.kind === "internal") return console.log("    ", time, "I");
    console.log("    ", time, event.sequential ? "S" : "N", event.kind + event.width,
        hex(event.address), hex(event.value, event.width / 4));
}

console.log("Direct Game Pak entry, WAITCNT=0000, pipeline fill");
const cpu = Arm7tdmi.directEntry(probe(), logBus);
for (let i = 1; i <= 10; i++) {
    console.log(i, "cycle", cpu.bus.cycles, cpu.thumb ? "Thumb" : "ARM",
        hex(cpu.address), hex(cpu.opcode, cpu.thumb ? 4 : 8));
    cpu.step();
}
console.log("After 10 instructions,", cpu.bus.cycles, "clocks, next", cpu.thumb ? "Thumb" : "ARM",
    hex(cpu.address), "IWRAM words", cpu.bus.peekIwramWord(0), cpu.bus.peekIwramWord(4));
