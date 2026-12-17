# AGB-001 hardware notebook

[Overview](../README.md) · [Milestones](PLAN.md) · [Architecture](../assets/gba-architecture.svg) · [Release candidate](RELEASE.md)

## Sources and scope

This project targets GBA mode on the original Game Boy Advance. The portrait case is a presentation choice. Hardware behavior and display timing are independent of shell orientation.

| Reference | Where to look | Use |
| --- | --- | --- |
| Nintendo of America, [AGB Programming Manual v1.22](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf), August 10, 2001, AGB-06-0001-002B6, archived copy | Sections 2.3–3.3, 4–9, 10–12, 14–18 | Access widths, wait control, LCD, rendering, sound, timers, DMA, keypad, interrupts, power, system calls and registration data. Chapter 13 covers link functions. |
| Arm, [ARM7TDMI Technical Reference Manual, DDI 0029G](https://documentation-service.arm.com/static/5e8e1323fd977155116a3129) | Sections 2.2–2.8, 3, 6.2–6.20 | Core state, register banking, exceptions, bus signals and instruction cycle sequences. Apply GBA bus costs to those transfers. |
| [GBATEK](https://mgba-emu.github.io/gbatek/) by Martin Korth, community reference | GBA Memory Map, LCD Timings, Keypad Input, Cartridge Header, Backup Media, BIOS Functions | Cross-check register details, edge cases, the header complement and cartridge protocols. |
| [mGBA timing constant](https://github.com/mgba-emu/mgba/blob/master/include/mgba/internal/gba/gba.h), [mGBA suite](https://github.com/mgba-emu/suite) and [jsmolka/gba-tests](https://github.com/jsmolka/gba-tests) | GBA_ARM7TDMI_FREQUENCY, timing and instruction tests | Independent comparisons. Pin revisions and record hardware results when using these. The [external results](#external-checks) list the pinned programs and pass criteria. |

Prefer a repeatable measurement on a named board when references disagree. Preserve the smallest input, initial state, expected and actual events with timestamps, and the first mismatch. Never treat agreement between two emulators alone as a hardware measurement.

## Machine clock and ownership

The headless machine uses strict TypeScript. One clock equals one ARM7TDMI cycle at nominal 16,777,216 Hz. Four clocks per dot × 308 dots = 1,232 clocks per line. A frame has 228 lines, of which 160 are visible. From line 0, line 160 begins at cycle 197,120 and the next frame at 280,896. Dividing the clock by the frame length gives **59.72750057 Hz** or **16.742706 ms**. Use the integer ratio even when a reference rounds the frame rate differently. Region letters do not select a TV refresh rate.

Do not infer the HBlank flag, IRQ or DMA trigger from the 240 visible pixels. Probe each edge and the final VBlank line separately. Advance to observable events with stable tie ordering. Trace competing events before fixing their priority. Browser animation frames present completed output. They never clock individual devices.

| Owner | Address or resource | State to preserve and test |
| --- | --- | --- |
| CPU | ARMv4T, little endian | Banked registers, CPSR/SPSRs, pipeline, exceptions, ARM and Thumb state. Use exact 64-bit intermediates where needed. |
| Firmware | `00000000`, 16 KiB | Reset path, protected reads and BIOS latch. A direct Game Pak entry is a separate profile from BIOS reset at zero. Never distribute firmware. |
| Bus | `02000000` EWRAM 256 KiB, `03000000` IWRAM 32 KiB | 16-bit external and 32-bit internal transfers, mirrors, alignment and data latch. Account for sequential and nonsequential cycles. |
| I/O and scheduler | `04000000` | Dispatch per register. Keep timer prescalers, cascade, DMA requests and priority, IE/IF/IME, HALT wake conditions and pending deadlines. |
| LCD | `05000000` palette 1 KiB, `06000000` VRAM 96 KiB, `07000000` OAM 1 KiB | BGR555 output, display state, affine accumulators, object limits, window and blending order. Test VRAM aliasing and byte writes per region. |
| Sound | `04000060–A7` | Four PSG voices, two 32-byte Direct Sound FIFOs, timer 0/1 selection, DMA 1/2 refill requests, panning and bias. Keep host audio buffers outside snapshots. |
| Game Pak | `08000000`, `0A000000`, `0C000000` | Three wait windows onto the same ROM. Track WAITCNT, prefetch and bus ownership. Serial EEPROM shares the ROM space. |
| Backup device | `0E000000` for SRAM or flash | 8-bit bus, flash commands and selected bank. EEPROM, GPIO and RTC require their own protocol state. |
| Keypad | `04000130` and `04000132` | KEYINPUT bits 0–9 in order A, B, Select, Start, Right, Left, Up, Down, R, L. Merge positive host masks, invert once for active-low reads. Evaluate KEYCNT interrupts separately. |

## First experiment

Generate a small byte array in Node. Enter ARM state at `08000000` directly, with no boot logo or BIOS call. Offsets and encodings below are hexadecimal. Words and halfwords are stored little endian. These encodings were checked with Clang targeting ARM7TDMI and llvm-objdump. Execution is a Milestone 1 test.

| Offset | Encoding | Expected operation |
| --- | --- | --- |
| 00 | EA00002E | Branch to C0 using PC = entry + 8 |
| C0 | E3A00403 | Set r0 to 03000000 |
| C4 | E3A0102A | Set r1 to 42 decimal |
| C8 | E5801000 | Store r1 at [r0] |
| CC | E5902000 | Load [r0] into r2 |
| D0 | E28F3001 | Set r3 to PC + 1 = 080000D9 |
| D4 | E12FFF13 | BX r3, refill in Thumb at D8 |
| D8 | 3201 | Add one to r2 and set flags |
| DA | 6042 | Store 43 decimal at [r0 + 4] |
| DC | E7FE | Branch to DC |

Stop after step ten and check the two values, state bit and next instruction address. Log fetches separately from execution addresses. A pipeline offset error skips the first write or enters Thumb at the wrong halfword.

## Reading the trace

Run `npm run trace`. The [driver](../scripts/trace.mjs) runs ten instructions from the [generated image](../tests/fixture.mjs) without a ROM directory or firmware. The entry branch and the 30 bytes at `C0–DD` matched a separate Clang ARM7TDMI assembly of the program. The checksum and registration data are synthetic.

[Arm7tdmi.directEntry](../src/cpu.ts) starts this probe in ARM System mode (CPSR `1F`) with cleared IWRAM and initialized stacks. The probe exercises a subset of the [CPU and bus](#cpu-and-bus) through both instruction sets.

Each numbered line describes execution. Indented rows give start cycle, duration, access type, address and value. `N` starts a nonsequential transfer, `S` continues a burst and `I` is an internal cycle. R15 addresses the concurrent fetch, eight bytes ahead in ARM and four in Thumb. A branch discards the fall-through fetch and fills the pipeline at the destination. BX selects the instruction set from target bit zero before alignment. See [Arm DDI 0029G](https://documentation-service.arm.com/static/5e8e1323fd977155116a3129#page=143), sections 6.2, 6.4–6.5 and 6.7–6.8.

The trace uses the first ROM window and 32 KiB of IWRAM. At WAITCNT zero with Game Pak prefetch disabled, each 16-bit ROM transfer costs five clocks for N or three for S. A word needs two transfers. A 128 KiB boundary restarts a burst. An aligned IWRAM word takes one cycle, and the load adds one internal cycle. Data access interrupts the fetch sequence. See [AGB Programming Manual](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf#page=22), section 3.3, and [GBATEK](https://mgba-emu.github.io/gbatek/) under GBA System Control.

| Cycle | Observation |
| --- | --- |
| 0–13 | Read two ARM words to fill the pipeline. |
| 14 | Execute the entry branch. The instruction at offset 8 is fetched and discarded. |
| 52, 61, 62 | Store 42, load it back, then complete the load in an internal cycle. |
| 71, 77, 85 | Execute BX, start the Thumb refill and execute the first halfword. |
| 91 | Write 43 at `03000004`. |
| 92–104 | Branch back to `080000DC`. The next step starts at 105. |

The 105 clocks are a model result pending physical measurement. The [regression tests](../tests/cpu.test.mjs) compare every instruction and bus transfer, exercise both state transitions and change `EA00002E` to `EA00002F`. The first encoded word then differs, and the branch lands at `080000C4` instead of `080000C0`. Debug reads leave the clock unchanged.

## CPU and bus

[Arm7tdmi](../src/cpu.ts) decodes ARM and Thumb into shared arithmetic, transfer and exception paths. [ArmState](../src/armState.ts) handles shifter carry, signed overflow, banked registers and saved status. Ordinary instructions use 32-bit operations and exact integer sums. Long multiplies use BigInt before splitting the high and low words. Instruction tests cover shifts at 0, 32 and past 32, a carry into bit 31, FIQ banking, user-bank transfers and Thumb calls. See [Arm DDI 0029G](https://documentation-service.arm.com/static/5e8e1323fd977155116a3129), chapters 2 and 6.

[Bus](../src/bus.ts) aligns physical transfers. Single word loads rotate right by eight bits per byte of displacement. An odd unsigned halfword load rotates the zero-extended halfword by eight. Its signed counterpart reads a signed byte. Multiple transfers align without rotating. Palette and background VRAM byte writes duplicate the byte while OBJ and OAM ignore them. The VRAM alias and OBJ boundary depend on address and display mode. The [local tests](../tests/armv4t.test.mjs) also distinguish instruction-derived open bus values from the protected BIOS latch. See [GBATEK](https://mgba-emu.github.io/gbatek/) under GBA Unpredictable Things.

Each Game Pak window selects its own first and subsequent waits. The optional eight-halfword prefetch queue fills during free bus clocks, retaining partial work. A branch, ROM data transfer, DMA or WAITCNT change invalidates it. [Io](../src/io.ts) advances timers and LCD status on the same integer clock during both CPU and DMA work. It samples KEYCNT against the held mask supplied through `bus.io.setKeys(mask)`. IE and IF determine HALT wake. IME and the CPU interrupt mask also gate IRQ entry. Timer overflows and cascades precede coincident LCD edges in this model. The scheduler uses 1,006 for the HBlank status edge and clears VBlank at line 227. See the [AGB manual](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf) on timers, DMA and interrupts and [GBATEK](https://mgba-emu.github.io/gbatek/) on DISPSTAT, WAITCNT and prefetch.

## Boot profiles

- `Arm7tdmi.directEntry(image, observe?, chip?)` starts at `08000000` with System, IRQ and Supervisor stack pointers at `03007F00`, `03007FA0` and `03007FE0`. The [direct services](../src/firmware.ts) implement Halt, IntrWait, VBlankIntrWait, Div, DivArm, Sqrt, CpuSet, CpuFastSet, LZ77, run-length expansion and MidiKey2Freq. Unknown calls stop with the service number, caller PC and clock. An original ARM stub at `18` saves registers and calls the cartridge handler through `03007FFC`. The handler must acknowledge IF. IntrWait also needs the handler to update `03007FF8`. Direct entry models firmware readback at boot and on service and IRQ returns using the [protected-read observations](https://github.com/jsmolka/gba-tests/blob/a7113b67e63f83a9b321696ddd7042ccfad6c881/bios/bios.asm).
- `Arm7tdmi.reset(image, bios, observe?, chip?)` requires a local 16 KiB byte array. It starts in ARM Supervisor mode at zero with CPSR `D3`. Firmware executes through the CPU, including SWI, IRQ and undefined instruction vectors. Reads from outside firmware see the last BIOS fetch. The [reset regression](../tests/armv4t.test.mjs) generates a tiny vector table, enters the cartridge and returns from two exceptions. A supplied file's size alone cannot establish its identity. No proprietary firmware was used or distributed.

## Interrupt and DMA traces

Run `npm run trace:timing`. The [generated timer program](../tests/timingFixture.mjs) installs its own handler and enables timer 0 with reload `FF80` and a one-clock prescaler. At clock 100 the write has completed. Two modeled start clocks and 128 increments put the overflow at clock 230.

| Clock | State before the next step |
| --- | --- |
| 108 | HALT holds execution at `08000028`. |
| 230 | IF bit 3 is set. The next step takes the interrupt. |
| 240 | IRQ mode is executing the vector at `00000018`. |
| 266 | The cartridge handler starts at `08000030`. |
| 305 | The handler has stopped the timer and written one to IF bit 3 to clear it. |
| 344 | System mode resumes at `08000028` with r4 incremented once. |
| 350 | r5 is 42. The next instruction is the idle branch. |

The second experiment arms DMA3 before a pending ARM fetch. Both runs copy `1234ABCD` from `0800000C` to `03000000`. The table gives the start clock and duration of each transfer.

| Bus owner and address | WAITCNT `0000` | WAITCNT `0008` |
| --- | --- | --- |
| DMA startup | 18 + 2 | 18 + 2 |
| DMA read `0800000C` | 20 + 5 | 20 + 3 |
| DMA write `03000000` | 25 + 1 | 23 + 1 |
| DMA read `0800000E` | 26 + 3 | 24 + 3 |
| DMA write `03000002` | 29 + 1 | 27 + 1 |
| CPU fetch `08000008` | 30 + 5 | 28 + 3 |
| CPU fetch `0800000A` | 35 + 3 | 31 + 3 |

The first difference is the nonsequential DMA read at clock 20. Bits 2–3 change the first WS0 wait from four to two plus one transfer clock. The CPU restarts its burst after DMA and saves another two clocks. The sequential halves still take three clocks each. The next instruction starts at 38 or 34. The [timing tests](../tests/timing.test.mjs) also exercise simultaneous requests, a higher priority HBlank request during a burst and a return from an ARM IRQ to a sleeping Thumb caller.

## External checks

Run against [jsmolka/gba-tests at a7113b6](https://github.com/jsmolka/gba-tests/tree/a7113b67e63f83a9b321696ddd7042ccfad6c881) outside this checkout. The test images are optional.

```sh
git clone https://github.com/jsmolka/gba-tests.git ../gba-tests
git -C ../gba-tests checkout --detach a7113b67e63f83a9b321696ddd7042ccfad6c881
npm run vectors -- ../gba-tests
```

The [runner](../scripts/vectors.mjs) verifies each SHA-256 digest and stops at the result comparison in the [upstream macro](https://github.com/jsmolka/gba-tests/blob/a7113b67e63f83a9b321696ddd7042ccfad6c881/lib/macros.inc). It checks ARM state, PC, opcode and a zero result register before any result text is drawn. A nonzero result reports the first failing test number. The deadline is one million clocks for short tests and 100 frames for flash programs that write and verify a full bank. A digest mismatch, trap, missed comparison or wrong output fails the run. The three graphics programs use separate pixel checks.

| Suite | Evaluation PC | Register | Milestone 2 clock | Milestone 3 clock | Result |
| --- | --- | --- | --- | --- | --- |
| ARM | `08001D74` | r12 | 197194 | 197197 | Pass |
| Thumb | `0800095C` | r7 | 197165 | 197168 | Pass |
| Memory | `08000378` | r12 | 197181 | 197166 | Pass |
| BIOS readback | `08000270` | r12 | 478095 | 478062 | Pass |

Node 22.22.1, direct entry. **All four original programs passed at Milestone 3.** The release candidate reproduced those comparison clocks. The first ARM run identified case 234. The [regression](../tests/armv4t.test.mjs) checks that a test instruction encoded with PC as the destination restores SPSR without refilling the pipeline.

Milestone 3 adds contention on video accesses. This shifts the phase of the VBlank polling loop, so a comparison can move earlier or later. After each successful register check the runner continues until four frame boundaries have passed and verifies the rendered mode 4 result. All four programs drew “All tests passed” with native SHA-256 `59ce42abae9825c2d2579c5cd838e47d88be917e37ea36ff162d46fc5d0991e3`. The hash records the visually checked local result for regression testing.

### Release candidate checks

All **11 selected programs** passed from direct entry. The BIOS readback program checks protected fetches. The [generated reset test](#generated-scene-replay) separately exercises execution from address zero.

| Additional program | Evaluation PC | Clock | Required result |
| --- | --- | ---: | --- |
| `save/none` | `08000158` | 197167 | r12 zero and passing screen |
| `save/sram` | `08000320` | 197171 | r12 zero and passing screen |
| `save/flash64` | `08000978` | 20702589 | r12 zero and passing screen |
| `save/flash128` | `08000AFC` | 20702593 | r12 zero and passing screen |
| `ppu/stripes` | — | 1123584 | Alternating eight-pixel bands of `560B` and `6290` |
| `ppu/shades` | — | 1123584 | Every pixel equals `(x >> 4) << 11` |
| `ppu/hello` | — | 1123584 | Inspected greeting frame, SHA-256 `56cd131fb3915fe7e410be228a8c09e99132064799f148583636ca75745bedf7` |

The [no-save probe](https://github.com/jsmolka/gba-tests/blob/a7113b67e63f83a9b321696ddd7042ccfad6c881/save/none.asm) initially failed case 1. A CPU read with no parallel chip returned instruction data. Both `0E000000` and `0F000000` now return `FF` for byte reads. A [local regression](../tests/machine.test.mjs) also checks wider accesses and EEPROM boards. The other save probes use placeholder library tags, so the harness supplies the specified chip directly. Production cartridge detection is unchanged.

The upstream [unsafe cases](https://github.com/jsmolka/gba-tests/tree/a7113b67e63f83a9b321696ddd7042ccfad6c881/unsafe) report disagreement over SRAM aliasing and unused ROM reads on a flash cartridge. They remain outside the pass count pending independent board measurements.

### Accuracy limits

These results establish a reproducible software baseline. Physical timing and commercial firmware boot remain unverified. See [local game observations](#local-game-observations) for playback results. IRQ entry and DMA grants occur at instruction boundaries, with DMA priority rechecked between units. Precise bus arbitration, prefetch stalls, timer enable phase, open bus after DMA and separate HBlank signal offsets still need board measurements. Direct service timing is approximate. STOP and video capture DMA remain outside this implementation.

## Native graphics

[Video](../src/video.ts) shares palette RAM, VRAM and OAM with the bus. Its output is 240 × 160 native 15-bit words. Each channel occupies five bits, with red at the low end. Only the [browser presenter](../src/main.ts) expands these channels to eight bits. Display filters and themes cannot affect the hashes.

The [Nintendo programming manual](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf) describes the display, backgrounds, objects, windows and effects. [Section 6.4](https://www.manualslib.com/manual/3342081/Nintendo-Game-Boy-Advance.html?page=80) specifies the tie rules for background and object priority. [GBATEK](https://mgba-emu.github.io/gbatek/) covers LCD VRAM layouts, affine reference updates, object cycle budgets and blending.

| Mode | Layers | Independent [test pattern](../tests/video.test.mjs) | SHA-256 prefix |
| --- | --- | --- | --- |
| 0 | Four text BGs | 4-bit tiled pattern | `376bcb0f3f9779f9` |
| 1 | Two text BGs and affine BG2 | Quarter-turn tiled pattern | `f52f1573d67bc5b4` |
| 2 | Affine BG2 and BG3 | BG3 shifted five dots and wrapped | `df9be5abe12ac311` |
| 3 | 240 × 160 direct color | Eight vertical bars | `ae416422fdf37f8a` |
| 4 | 240 × 160 indexed | Second page, four-pixel bands | `1b9e8985d9d6a0bd` |
| 5 | 160 × 128 direct color | Second page and exposed backdrop | `20fc4839a87d6a4b` |

Run `npm test` to compare every pixel against independently computed values. [Frame hashing](../scripts/frameHash.mjs) consumes the full little-endian image, including any exposed backdrop. Modes 4 and 5 switch between pages at offsets `0000` and `A000`. All bitmap modes use the BG2 transform. Outside the source image the backdrop or another visible layer shows through.

[Object rendering](../src/objects.ts) scans OAM in order and keeps the highest priority nontransparent OBJ pixel and a separate OBJ window mask. Equal priorities favor the lower entry. Affine transforms use signed matrix elements with eight fractional bits. The line budget is 1,210 cycles or 954 when HBlank is available to software. A normal OBJ costs its width. An affine OBJ costs ten clocks plus two per output dot. Background and OBJ mosaic sizes are independent.

Window 0 takes precedence over window 1, then the OBJ window, then the outside mask. The compositor selects the top two visible layers at each dot. A translucent OBJ can blend with the next eligible surface. An intervening visible layer blocks blending with deeper layers. Brightness and alpha weights clamp to 16.

### Raster timing

The clock advances in [Io](../src/io.ts). A bus write to visible video memory or display registers first finishes the elapsed dots at four clocks per dot. Horizontal blank finishes the row, increments the affine references and queues visible-line DMA. A reference write replaces the corresponding running coordinate. Frame start reloads both origins. Tests include a palette change at x=80, forced white at x=160, a VCOUNT interrupt at line 76 and a separate DMA-only scanline split.

The split test transfers one palette entry per HBlank. Entry 72 lights line 73 and the following transfer clears it. All 600 frames match the full expected image after 168,537,600 modeled clocks. IRQ requests stay clear throughout this DMA test.

**Timing limits** — The model adds one clock for a contested video transfer. Forced blank and VBlank remove that cost. During HBlank, OBJ VRAM and OAM retain it unless DISPCNT bit 5 releases the interval. Object selection is cached for the row. Per-fetch LCD stalls, exact OAM evaluation timing, mosaic phase changes and register-specific pipeline delays still need hardware comparisons.

### Orbit regression fixture

[Orbit](../src/orbit.ts) generates an original tile set, a 256 × 256 affine map and a 32 × 32 survey craft in OBJ memory. The L and R bits in KEYINPUT change the BG2 matrix around the screen center. Opposite inputs cancel. The test turns through 90 degrees, checks the fixed craft and rotated background, then reverses the turn and compares the original frame. The browser advances whole LCD frames and bounds catch-up after a tab change. This test programs LCD, keypad and audio registers directly. The browser no longer contains the demo.

## Timed sound

[Sound](../src/sound.ts) runs on the same 16,777,216 Hz clock as the CPU, LCD, DMA and timers. The [AGB manual on sound](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf#page=85) shows the mixing and routing paths. [GBATEK](https://mgba-emu.github.io/gbatek/) gives the channel registers, wave banks, polynomial counter and SOUNDBIAS rates.

The [four legacy channels](../src/psg.ts) advance between register writes and DAC ticks. A 512 Hz sequencer clocks length at 256 Hz, pulse 1 sweep at 128 Hz and envelopes at 64 Hz. Pulse steps take `16 × (2048 − frequency)` clocks. A wave digit takes `8 × (2048 − frequency)` clocks. Channel 3 consumes the high nibble first and supports 32 or 64 digits. Noise uses a 7-bit or 15-bit shift register. Powering down clears PSG registers and preserves wave memory, the Direct Sound control register and bias.

Each Direct Sound channel has a 32-byte signed FIFO. Timer 0 or 1 advances its output by one byte per overflow. Requests at 16 remaining bytes or below reach DMA1 or DMA2 by destination address. Each request transfers four words to the fixed FIFO port. The programmed DMA length and width do not determine the burst. See Nintendo’s [FIFO procedure](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf#page=87) and [DMA timing definition](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf#page=116).

The model processes coincident timer overflows and cascades before DAC sampling and LCD events. The [scheduler](../src/io.ts) reuses the existing DMA priorities. Left and right mix independently, add bias, clamp to ten bits and discard the low bits selected by SOUNDBIAS. The sink receives centered integer pairs with the native rate and absolute clock. Default output is 32,768 Hz at 9 bits. The other modes select 65,536, 131,072 or 262,144 Hz and 8, 7 or 6 bits respectively.

### Stereo and DMA measurements

Run `npm run trace:sound` for [generated byte ramps and competing DMA](../tests/soundFixture.mjs). The first sample precedes the first timer overflow. The next 64 come from FIFO A on the left and FIFO B on the right. [Tests](../tests/sound.test.mjs) compare every pair against independently calculated signed values. Digests use interleaved signed 16-bit little-endian left then right, before host conversion.

| Signal | Stereo frames | SHA-256 |
| --- | --- | --- |
| Direct Sound ramps | 65 | `5d4d6aff55a63d63509e61d384555be40dcdff823741c40e7f3858fd5770bf7e` |
| Two-pulse [sound check](../src/music.ts) | 21,396 | `9bb17d60e79f6b4bdd3f2e9798ef5738daf67f3fe9356c75fb2730aa6c6c662c` |

In both probes, the timer reduces FIFO A from 17 bytes to 16 at clock 1006. With HBlank enabled, DMA0 takes two startup clocks and copies two words from IWRAM into the palette. Each word costs one read clock and two write clocks. That delays DMA1 by eight clocks.

| Competing transfer | FIFO A word write start clocks | Bus free |
| --- | --- | --- |
| None | 1009, 1011, 1013, 1015 | 1016 |
| HBlank DMA0 | 1017, 1019, 1021, 1023 | 1024 |

### Browser playback

[AudioOutput](../src/audioOutput.ts) averages higher native rates into 32,768 Hz stereo and schedules 512-frame blocks. [Web Audio](https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode) handles conversion to the device rate. The host starts with a 25 ms lead and drops any block that would schedule audio more than 80 ms ahead. Volume and mute are host gain settings. The sound chip keeps its own phase when the sink is absent.

The [Chrome test](../tests/audioBrowser.mjs) opens a second tab without Playwright’s forced focus and measures outstanding sources during [visibility changes](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API). One Chrome 159 run measured 22 ms before switching, 0 ms hidden and 33 ms on return. Exact values vary with the host. The test requires zero hidden backlog and a bounded restart. It also checks audio context suspension, pause, reset, eject and cartridge replacement. A [stationary device clock test](../tests/audioOutput.test.mjs) checks rate conversion and partial block disposal.

**Accuracy limits** — The tests cover digital output. Mixer gain, oscillator trigger phase, sweep and envelope edge cases, FIFO starvation and simultaneous events still need hardware captures. The current model holds the previous byte on an empty FIFO. It does not reproduce the physical speaker, analog filters or the one-bit PWM waveform. Orbit uses pulse, wave and noise channels. The generated DMA tests exercise Direct Sound separately.

## Console preview

The [portrait layout](../assets/shells/portrait.css) uses a 240 × 160 display with L and R on the front. [Classic and Solid](../assets/shells/README.md) reuse the same HTML, switches and screen. The build inlines only the selected styles and keeps the archive screenshots separate.

The browser entry point is [main.ts](../src/main.ts). The [cartridge header reader](../src/cartridge.ts) and [gamepad mappings](../src/gamepads.ts) also type-check without DOM libraries. [input.ts](../src/input.ts) merges keyboard, captured pointers and one selected gamepad by source. Releasing one source leaves any others intact. The console's `data-keyinput` shows the ten active-low bits for inspection. Each cartridge frame samples that same held mask. Pause belongs to the host and never changes KEYINPUT.

[Gamepad setup](../src/padSetup.ts) retains the previous automatic choice while connected. A pinned device waits for its return. Profiles use browser ID, mapping, button and axis counts and an occurrence number. Two identical controllers may swap identity when both disconnect and reconnect in a different order. Raw devices can use different button numbers, so try the guided sequence before concluding a physical button is faulty.

[Browser checks](../tests/preview.mjs) run with `npm run test:browser` and no networking. Milestone 4 rechecked the default layout and Orbit on Chrome 159.0.8154.58 on Linux, including rotation, pause, reset, eject and replacement with a valid cartridge. Milestone 1 covered all three shells. The development page and inline HTML passed with Portrait, Classic and Solid in both themes at 1440 × 900, 1280 × 720, 1024 × 768, 768 × 1024, 390 × 844 and 320 × 640. The script checks the embedded art against the source PNG, keyboard focus and release, touch diagonals with B and L, cancellation, a simulated standard Xbox pad and a raw 8BitDo profile, guided setup, pinning, reconnect, reload, file replacement, eject, audio controls and fallback with storage and gamepad access blocked. The two standalone entry points were byte-identical for each layout. The sound check uses the emulated pulse channels. Physical controllers, speakers and mobile hardware still need hands-on testing.

## Cartridge playback

[Machine](../src/machine.ts) owns the inserted image, cartridge storage and a fresh CPU at power-on or Reset. Each step advances to the next cumulative multiple of 280,896 clocks. Excess cycles from an instruction or DMA transfer carry into the next frame. The browser can render just the last frame in a short catch-up batch. After a long stall it resets the host deadline. The emulated devices always advance together.

Insertion checks the extension, 32 MiB limit, actual byte count, registration complement and branch target. A new machine runs one frame before replacement. A failed read, bad header or first-frame trap preserves the previous machine, its pause state and SRAM. Later faults stop playback and report the failing call. The browser tests cover these paths, a pending read overtaken by Eject, keyboard and simulated gamepad Start, pause, reset and cartridge replacement. Format checks cannot establish the integrity of an entire payload.

### Cartridge storage and firmware

An unambiguous versioned `SRAM` or `SRAM_F` marker enables 32 KiB initialized to `FF`. The low 15 address bits select one byte across `0E000000–0FFFFFFF`. WAITCNT bits 0–1 select the wait. A wide load repeats the addressed byte and a wide store writes one lane. DMA cannot reach SRAM in this model. See the [AGB programming manual](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf) on Game Pak access and [GBATEK](https://mgba-emu.github.io/gbatek/) on SRAM access widths and DMA. A missing or conflicting marker leaves the backup device disconnected and shows an advisory.

[Direct firmware calls](../src/firmware.ts) implement LZ77 (`11`, `12`) and run-length expansion (`14`, `15`) through bus accesses. The VRAM variants pack halfwords. Direct entry bounds output to 256 KiB and rejects impossible back-references. The [GBATEK BIOS functions](https://mgba-emu.github.io/gbatek/) describe the stream formats. MidiKey2Freq (`1F`) uses the base word at wave offset 4 and the [pitch formula](https://docs.rs/m4a/latest/m4a/freq/fn.midi_key_to_freq.html). These services approximate firmware timing. Exact rounding, malformed input and overlapping VRAM edge cases still need hardware checks.

### Generated scene replay

Run `npm run scene` to create `dist/Twin-Peaks.gba`. The [ARM program](../tests/scene.mjs) uploads two indexed landscapes with DMA3, starts a pulse, waits for VBlank and reads the keypad. Start selects the night page and B returns to daylight. One byte of SRAM preserves the selected page across Reset.

`npm run replay` runs [three passes](../tests/replay.test.mjs) from fresh SRAM. The movie holds Start on frames 20–24 and B on frames 90–94, counting from 1. The changes appear on frames 21 and 91. One direct-entry pass converts every frame to RGBA and sends samples through the real audio adapter with a simulated device clock. The second collects native output only. The direct-entry passes matched at both transitions and frame 600, including the CPU pipeline, device state, memory and SRAM. The test fingerprints enumerable fields and binary views for comparisons within the same build. See [save verification](#save-verification) for serialized state checks.

The third pass starts at address zero in Supervisor mode with [generated 16 KiB test firmware](../tests/fixture.mjs), SHA-256 `95974eb0c382451649e23455fcd8657af68abcdb90d729814fbd72aec2411688`. It enters System mode, branches to the scene and handles Halt by writing HALTCNT. After frame 21 the test saves and restores the waiting machine inside the SWI handler at `00000014`. Returning through `MOVS pc, lr` resumes the cartridge. All three passes reproduced the following hashes.

| Output over 600 frames | SHA-256 |
| --- | --- |
| 600 little-endian BGR555 frames | `44b577c7d82606b6b8fbbaf273fa9626ddeb47252f0615073f25e718060e4f98` |
| 329,175 signed little-endian stereo pairs | `fae475fd19789ca54efe824ac177eaccf51279bae9fab684124d49d23233ab07` |

### Local game observations

[Optional input movies](../scripts/play.mjs) run with `npm run play -- /path/to/file.gba`. All three runs used revision 0 and direct entry. AFZE and AMTP started with fresh SRAM. AAWP ran without a detected save chip. The table shows the first 16 hexadecimal digits of each native frame hash. RC2 matched the full hashes of all nine inspected frames. The runner enforces those hashes on revision 0 and reports other revisions without treating them as reference runs. The ROM SHA-256 prefixes were `7292c8ad88c14163` for AAWP, `50c211f4299818f7` for AFZE and `a024ef6fa8ff1944` for AMTP.

| Game | Frame | Observation | SHA-256 prefix |
| --- | ---: | --- | --- |
| Contra Advance, AAWP | 480 | Title screen | `2486f74801bfdba8` |
| AAWP | 900 | Level 1 start | `5c95998c966210da` |
| AAWP | 1,050 | Moving right and firing | `2f8543db0317965d` |
| AAWP | 1,650 | Scrolling past the first obstacles | `3ae14ede19c40317` |
| F-Zero Maximum Velocity, AFZE | 2,277 | Bianca City start signal | `a7ec89c368c251e4` |
| AFZE | 2,377 | Accelerating on the track | `e6855a593d0c3fbb` |
| AFZE | 2,637 | Steering left | `e1db2b7b579ec19c` |
| Metroid Fusion, AMTP | 22,290 | Leaving the navigation room | `f354d7095c033427` |
| AMTP | 22,400 | Corridor after the transition | `5a6db486596302eb` |

For a separate 360-frame idle boot of AFZE or AMTP, run `npm run play -- --sram /path/to/file.gba`. Observed CPU activity in the backup region confirms that both programs accessed the device. This check covers startup traffic only. See [save verification](#save-verification) for later persistence checks. Full-game compatibility remains unverified.

| Code | CPU reads | CPU writes | First read clock | First write clock |
| --- | ---: | ---: | ---: | ---: |
| AFZE | 30,176 | 28,800 | 453,661 | 469,733 |
| AMTP | 33,072 | 60,832 | 585,511 | 583,418 |

### Nested interrupts

Contra Advance (AAWP revision 0) stalled on frame 6 in RC1. The VBlank handler re-enabled interrupts while copying graphics. An HBlank interrupt arrived during the copy. On return, the emulator checked the BIOS flag at `03007FF8` too early and halted at `0804C09A`. The VBlank handler had yet to set the flag. A short save-and-replay comparison reproduced the same black screen twice, so it missed the stall.

The [direct services](../src/firmware.ts) track how many IRQ handlers are running during IntrWait and VBlankIntrWait. Only the outermost return checks the pending flags. A [generated test](../tests/progress.test.mjs) exercises an HBlank interrupt during VBlank, restores inside the inner handler and verifies both returns. To check the game itself, use `npm run play -- /path/to/AAWP.gba`. The four checkpoints above include the title and active play.

### Browser frame budget

The [standalone benchmark](../scripts/benchmark.mjs) runs with `npm run benchmark` for Twin Peaks or `npm run benchmark -- /path/to/file.gba` for an optional local cartridge. Baseline host was Linux 7.0.0-48-generic x64, AMD Ryzen 7 260 with Radeon 780M Graphics, offline headless Chrome 159.0.8154.58. Each sample covers the animation callback including emulation, audio scheduling, conversion and canvas submission. GPU composition and physical speaker output are outside the measurement.

After 120 warm-up presentations, each run measured the next 600 with no input. The two local runs measure opening sequences. Gameplay observations above used longer, separate input movies. All three Milestone 5 runs stayed within the **16.743 ms** budget on this host.

| Workload | Median ms | p95 ms | Worst ms | Dropped presentations | Audio underruns |
| --- | ---: | ---: | ---: | ---: | ---: |
| Twin Peaks | 1.6 | 2.2 | 3.5 | 0 | 0 |
| F-Zero Maximum Velocity | 9.1 | 9.9 | 12.7 | 0 | 0 |
| Metroid Fusion | 2.4 | 3.4 | 4.9 | 0 | 0 |

A repeat of Twin Peaks after the final cartridge validation change measured 1.5 ms median, 2.1 ms p95 and 3.0 ms worst. Chrome presented one catch-up batch that skipped an intermediate frame. The audio queue recorded zero underruns.

The first release candidate (RC1) repeated the same workloads on the same host and Chrome version. No callback gap triggered a clock rebase.

| Candidate workload | Median ms | p95 ms | Worst ms | Dropped presentations | Audio underruns |
| --- | ---: | ---: | ---: | ---: | ---: |
| Twin Peaks | 1.5 | 2.0 | 2.9 | 0 | 0 |
| F-Zero Maximum Velocity | 9.4 | 10.7 | 14.1 | 0 | 0 |
| Metroid Fusion | 2.4 | 3.3 | 4.3 | 0 | 0 |

The benchmark replays animation timestamps through the same [frame clock](../src/display.ts) to count intermediate frames skipped in a catch-up batch. An underrun means a new Web Audio block was scheduled after the previous one had already ended. No callback gap exceeded four frame intervals during these measurements. Results depend on the browser and host load.

## Preserving progress

The browser now starts with an empty slot. The screen accepts game keystrokes after insertion, including a file drop, without a focus outline. Keyboard focus indicators remain on buttons, links and form controls. The sound check remains available.

### Cartridge devices

[BackupChip](../src/backup.ts) models the command and serial latches alongside cartridge data. The [GBATEK backup media chapters](https://mgba-emu.github.io/gbatek/) describe the protocols and the [AGB programming manual](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf) covers DMA3 and wait control.

| Marker | Model | Behavior |
| --- | --- | --- |
| SRAM, SRAM_F | 32 KiB | Mirrored byte access |
| FLASH, FLASH512 | 64 KiB | Macronix-compatible ID `1CC2`, unlock, program, 4 KiB sectors, chip erase |
| FLASH1M | 128 KiB | ID `09C2`, same commands with two selectable 64 KiB banks |
| EEPROM | 512 B or 8 KiB | 6 or 14 address bits, MSB-first 64-bit blocks and four leading read bits |

DMA3 request lengths 9/73 and 17/81 reveal the EEPROM size. A read response spans 68 halfwords. The serial port uses the upper ROM window at `0D000000`, narrowed to `0DFFFF00–0DFFFFFF` for images over 16 MiB. A normal halfword read polls readiness. EEPROM busy time is a model estimate. Flash operations complete immediately. Vendor-specific timing, Atmel page commands and analog wear are outside this model.

The local Drill Dozer image (V49E) wrote direction `0B` at `080000C6` and data `03` at `080000C4` during a 720-frame startup trace. The V49 board models the data, direction and read-enable ports. The [rumble notes](https://mgba-emu.github.io/gbatek/) identify the game and document bit 3 on another rumble board. Using output bit 3 here is an assumption. A generated test drives that bit and a compatible selected pad receives short vibration requests. Hardware pin behavior and physical feedback remain unverified. No RTC signature was present in this sample.

### Password games

Contra Advance and Contra Hard Spirits use [stage passwords](https://strategywiki.org/wiki/Contra_III%3A_The_Alien_Wars/Codes_and_passwords#Game_Boy_Advance). For the [AAWP, AAWE and AAWJ cartridge codes](https://gbhwdb.gekkio.fi/cartridges/gba.html), the loader recognizes password play when no save library marker is present. A detected chip takes priority. Conflicting markers and unrelated unidentified cartridges keep the unknown-device warning.

The AAWP revision 0 cartridge reached **1 Player → Continue Game → Password**. Offline Chrome restored identical pixels on that screen from a persistent slot after a page reload and from a quick save. No battery record was created. The slot format still records a zero device ID, so an RC2 slot for the same image loaded and serialized byte for byte. The other regions were checked with generated headers.

### State and storage boundaries

[Machine](../src/machine.ts) hashes the exact raw image view using SHA-256. No filename, parent buffer, path or file timestamp enters the key. The loader accepts raw `.gba` images, so bytes within that view, including padding, remain significant. A [versioned binary record](../src/state.ts) binds a checksum to the game, record kind, length, save device and capacity. A slot adds host byte order and a direct-service revision or the digest of the supplied firmware. The layout contains no ROM, BIOS, audio queue, browser callback or file-supplied object keys.

The decoder constructs separate hardware and validates the record, bounded fields and device relationships before the browser swaps sessions. CPU banks and pipeline, prefetch, interrupts, sleep, timers, DMA position and sequential ownership, LCD scanline and buffers, mixer phase, FIFO data and cartridge commands all participate. Keep the slot version synchronized with the layout. Cartridge records have independent compatibility requirements and contain just the save bytes and their envelope.

RC2 uses version 2 for direct-entry slots to store the IRQ nesting depth during a firmware wait. It accepts version 1 slots, which lack that depth. Reset the game if the saved machine was already stalled. Battery records and BIOS-reset slots remain version 1. A generated slot from RC1 commit `7523c97` checks backward compatibility.

[GameSaves](../src/storage.ts) uses IndexedDB database `ts-gba` and store `progress`, keyed by content digest plus `/battery` or `/slot/1` through `/slot/9`. The quick state stays in memory. The [progress panel](../src/progress.ts) checks for changed cartridge data every 500 ms and flushes on pause, reset, replacement, eject, tab hiding and page exit. An abrupt browser exit can interrupt pending writes. Export .sav copies the current raw bytes independently of storage availability. Raw imports check size and require explicit confirmation because they lack game identity.

Writes compare the previous record in the same transaction, preserving progress if another tab saved first. Loading a state whose working memory differs from the live cartridge protects the stored record from later automatic writes. Progress can continue in slots or a raw export. Reopen the game to resume the stored timeline. An explicit import can replace it. A damaged battery record is left intact.

### Save verification

The [generated tests](../tests/progress.test.mjs) cover device commands, DMA and EEPROM in flight, byte-for-byte recovery, firmware identity, corrupt data including a rechecksummed invalid clock, mismatched games and versions. The mode 4 upload stopped after 321 of 20,480 DMA units. The restored machine matched the uninterrupted machine over 600 native frames, the stereo sample stream and the final serialized state. Chrome checks exercise persistent slots, quick save, pause, storage denial, import, export, renamed media and rollback protection on the development and inline pages.

Advance Wars (AWRP) reproduced an unsupported `BgAffineSet` at `0807A17C` after selecting English. The [direct services](../src/firmware.ts) now cover background and object affine transforms, selected RAM and register resets, Huffman and differential decoding. See [GBATEK BIOS functions](https://mgba-emu.github.io/gbatek/) for record formats. Calls remain high-level approximations. A local playthrough reached the first Field Training map. In a separate offline Chrome run, the populated 65,536-byte flash export matched after eject and reload. A paused title-screen state restored identical canvas pixels.

Run `npm run check:saves` with private media in `roms/`, or supply `-- /path/to/folder`. This [local check](../scripts/check-saves.mjs) writes no game or save files. Of 81 images, 20 hit an unsupported firmware call in the first 120 frames before Milestone 6. All 81 completed 120 frames, a state round trip and a ten-frame replay after the changes. Battery records matched for all 67 devices with a known size at that point.

The candidate repeated the same checks on 80 revision 0 images and one revision 1 image with identical totals. Use `npm run check:saves -- --matrix /path/to/folder` to print game codes, revisions, SHA-256 prefixes, devices and outcomes locally. The candidate run included Advance Wars (AWRP revision 0, `9cc6db0832d7b725`) with 64 KiB flash.

| 120-frame sample | Images |
| --- | ---: |
| SRAM | 28 |
| Flash 64 / 128 KiB | 10 / 1 |
| EEPROM 512 B / 8 KiB | 17 / 11 |
| EEPROM awaiting a transfer | 5 |
| No marker / conflicting markers | 8 / 1 |

Four of the five undecided EEPROM games revealed a size during a separate 600-frame run with periodic input. These checks measure short execution and save consistency. They cannot establish full-game compatibility.

## Local cartridge survey

`npm run inspect` reads files locally and reports aggregate counts only. The initial sample had 60 distinct SHA-256 digests and 60 different game codes. All had an in-range ARM branch, the fixed byte `0x96` at offset `0xB2` and a matching header complement. These tests cannot certify the payload or establish playability.

| Observation | Count |
| --- | --- |
| Size in MiB | 4 × 18, 8 × 28, 16 × 12, 32 × 2 |
| Final game-code letter | P × 41, E × 17, X × 2 |
| Library markers | EEPROM × 22, SRAM × 19, SRAM_F × 5, FLASH × 6, FLASH512 × 3, FLASH1M × 1 |
| No recognized save marker | 4 |
| SIIRTC version marker | 0 |

Compute the complement by summing bytes `A0` through `BC` inclusive, adding `19` hexadecimal, then negating modulo 256. Compare with byte `BD`. Playback requires a valid complement and an in-range ARM branch. A nonstandard fixed byte produces an advisory. It does not require a manufacturer logo. Neither branch shape nor a matching header proves that hardware will boot the image.

[The survey script](../scripts/inspect.mjs) searches raw bytes for versioned library names. A marker can be unused and a custom driver can have none. Confirm backup hardware with observed transactions. Useful local follow-ups include AA2P for EEPROM, AMKP for flash, and AX4P for banked flash. Keep the four unknowns visible in future compatibility runs. Never infer that a game cannot save solely from a missing string.
