# AGB-001 hardware notebook

[Overview](../README.md) · [Milestones](PLAN.md)

## Sources and scope

This project targets GBA mode on the original Game Boy Advance. The portrait case is a presentation choice. Hardware behavior and display timing are independent of shell orientation.

| Reference | Where to look | Use |
| --- | --- | --- |
| Nintendo of America, [AGB Programming Manual v1.22](https://mutantstargoat.com/~nuclear/tmp/gba_prog_manual.pdf), August 10, 2001, AGB-06-0001-002B6, archived copy | Sections 2.3–3.3, 4–9, 10–12, 14–18 | Access widths, wait control, LCD, rendering, sound, timers, DMA, keypad, interrupts, power, system calls and registration data. Chapter 13 covers link functions. |
| Arm, [ARM7TDMI Technical Reference Manual, DDI 0029G](https://documentation-service.arm.com/static/5e8e1323fd977155116a3129) | Sections 2.2–2.8, 3, 6.2–6.20 | Core state, register banking, exceptions, bus signals and instruction cycle sequences. Apply GBA bus costs to those transfers. |
| [GBATEK](https://mgba-emu.github.io/gbatek/) by Martin Korth, community reference | GBA Memory Map, LCD Timings, Keypad Input, Cartridge Header, Backup Media, BIOS Functions | Cross-check register details, edge cases, the header complement and cartridge protocols. |
| [mGBA timing constant](https://github.com/mgba-emu/mgba/blob/master/include/mgba/internal/gba/gba.h), [mGBA suite](https://github.com/mgba-emu/suite) and [jsmolka/gba-tests](https://github.com/jsmolka/gba-tests) | GBA_ARM7TDMI_FREQUENCY, timing and instruction tests | Independent comparisons. Pin revisions and record hardware results when using these. The [Milestone 2 results](#external-checks) list the pinned programs and pass criteria. |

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

- `Arm7tdmi.directEntry(image, observe?)` starts at `08000000` with System, IRQ and Supervisor stack pointers at `03007F00`, `03007FA0` and `03007FE0`. The [direct services](../src/firmware.ts) implement Halt, IntrWait, VBlankIntrWait, Div, DivArm, Sqrt, CpuSet and CpuFastSet. Unknown calls stop with the service number, caller PC and clock. An original ARM stub at `18` saves registers and calls the cartridge handler through `03007FFC`. The handler must acknowledge IF. IntrWait also needs the handler to update `03007FF8`. Direct entry models firmware readback at boot and on service and IRQ returns using the [protected-read observations](https://github.com/jsmolka/gba-tests/blob/a7113b67e63f83a9b321696ddd7042ccfad6c881/bios/bios.asm).
- `Arm7tdmi.reset(image, bios, observe?)` requires a local 16 KiB byte array. It starts in ARM Supervisor mode at zero with CPSR `D3`. Firmware executes through the CPU, including SWI, IRQ and undefined instruction vectors. Reads from outside firmware see the last BIOS fetch. The [reset regression](../tests/armv4t.test.mjs) generates a tiny vector table, enters the cartridge and returns from two exceptions. A supplied file's size alone cannot establish its identity. No proprietary firmware was used or distributed.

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

The [runner](../scripts/vectors.mjs) verifies each SHA-256 digest and stops at the result comparison in the [upstream macro](https://github.com/jsmolka/gba-tests/blob/a7113b67e63f83a9b321696ddd7042ccfad6c881/lib/macros.inc). It checks ARM state, PC, opcode and a zero result register before any result text is drawn. A nonzero result reports the first failing test number. A digest mismatch, trap or missed comparison within one million clocks fails the run.

| Suite | Evaluation PC | Register | Milestone 2 clock | Milestone 3 clock | Result |
| --- | --- | --- | --- | --- | --- |
| ARM | `08001D74` | r12 | 197194 | 197197 | Pass |
| Thumb | `0800095C` | r7 | 197165 | 197168 | Pass |
| Memory | `08000378` | r12 | 197181 | 197166 | Pass |
| BIOS readback | `08000270` | r12 | 478095 | 478062 | Pass |

Node 22.22.1, direct entry. **Two CPU suites passed, zero failed. Four suites passed overall, zero failed.** Counts are by image. The first ARM run identified case 234. The [regression](../tests/armv4t.test.mjs) checks that a test instruction encoded with PC as the destination restores SPSR without refilling the pipeline.

Milestone 3 adds contention on video accesses. This shifts the phase of the VBlank polling loop, so a comparison can move earlier or later. After each successful register check the runner continues to the end of the fourth frame and verifies the rendered mode 4 result. All four programs drew “All tests passed” with native SHA-256 `59ce42abae9825c2d2579c5cd838e47d88be917e37ea36ff162d46fc5d0991e3`. The hash records the visually checked local result for regression testing.

### Accuracy limits

These results establish a reproducible software baseline. Physical timing, commercial firmware boot and gameplay remain unverified. IRQ entry and DMA grants occur at instruction boundaries, with DMA priority rechecked between units. Precise bus arbitration, prefetch stalls, timer enable phase, open bus after DMA and separate HBlank signal offsets still need board measurements. Direct service timing is approximate. STOP, video capture DMA and backup devices remain outside this implementation.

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

### Orbit

[Orbit](../src/orbit.ts) generates an original tile set, a 256 × 256 affine map and a 32 × 32 survey craft in OBJ memory. The L and R bits in KEYINPUT change the BG2 matrix around the screen center. Opposite inputs cancel. The test turns through 90 degrees, checks the fixed craft and rotated background, then reverses the turn and compares the original frame. The browser advances whole LCD frames and bounds catch-up after a tab change. This exhibit programs LCD, keypad and audio registers without executing a cartridge.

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

The browser entry point is [main.ts](../src/main.ts). The [cartridge header reader](../src/cartridge.ts) and [gamepad mappings](../src/gamepads.ts) also type-check without DOM libraries. [input.ts](../src/input.ts) merges keyboard, captured pointers and one selected gamepad by source. Releasing one source leaves any others intact. The console's `data-keyinput` shows the ten active-low bits for inspection. Milestone 5 will connect these inputs to the headless machine.

[Gamepad setup](../src/padSetup.ts) retains the previous automatic choice while connected. A pinned device waits for its return. Profiles use browser ID, mapping, button and axis counts and an occurrence number. Two identical controllers may swap identity when both disconnect and reconnect in a different order. Raw devices can use different button numbers, so try the guided sequence before concluding a physical button is faulty.

[Browser checks](../tests/preview.mjs) run with `npm run test:browser` and no networking. Milestone 4 rechecked the default layout and Orbit on Chrome 159.0.8154.58 on Linux, including rotation, pause, reset, eject and replacement with a valid cartridge. Milestone 1 covered all three shells. The development page and inline HTML passed with Portrait, Classic and Solid in both themes at 1440 × 900, 1280 × 720, 1024 × 768, 768 × 1024, 390 × 844 and 320 × 640. The script checks the embedded art against the source PNG, keyboard focus and release, touch diagonals with B and L, cancellation, a simulated standard Xbox pad and a raw 8BitDo profile, guided setup, pinning, reconnect, reload, file replacement, eject, audio controls and fallback with storage and gamepad access blocked. The two standalone entry points were byte-identical for each layout. The sound check uses the emulated pulse channels. Physical controllers, speakers and mobile hardware still need hands-on testing.

## Local cartridge survey

`npm run inspect` reads files locally and reports aggregate counts only. The initial sample had 60 distinct SHA-256 digests and 60 different game codes. All had an in-range ARM branch, the fixed byte `0x96` at offset `0xB2` and a matching header complement. These tests cannot certify the payload or establish playability.

| Observation | Count |
| --- | --- |
| Size in MiB | 4 × 18, 8 × 28, 16 × 12, 32 × 2 |
| Final game-code letter | P × 41, E × 17, X × 2 |
| Library markers | EEPROM × 22, SRAM × 19, SRAM_F × 5, FLASH × 6, FLASH512 × 3, FLASH1M × 1 |
| No recognized save marker | 4 |
| SIIRTC version marker | 0 |

Compute the complement by summing bytes `A0` through `BC` inclusive, adding `19` hexadecimal, then negating modulo 256. Compare with byte `BD`. The preview accepts a nonstandard fixed byte when a plausible ARM branch enters the supplied file and flags this case. It does not require a manufacturer logo. Neither branch shape nor a matching header proves that hardware will boot the image.

[The survey script](../scripts/inspect.mjs) searches raw bytes for versioned library names. A marker can be unused and a custom driver can have none. Confirm backup hardware with observed transactions. Useful local follow-ups include AA2P for EEPROM, AMKP for flash, and AX4P for banked flash. Keep the four unknowns visible in future compatibility runs. Never infer that a game cannot save solely from a missing string.
