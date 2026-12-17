# ts-GBA milestones

[Overview](../README.md) · [Hardware references and experiments](TECHNICAL.md)

**First playable profile** — One AGB-001, one keypad, a plain parallel Game Pak with SRAM, no link partner. Start with original generated tests. Try Metroid Fusion (AMTP) locally for a room transition and F-Zero Maximum Velocity (AFZE) for a race. Their SRAM markers make them useful candidates. Record actual bus traffic before declaring the save hardware verified.

## 0. Console and controls

- [x] Initialize an independent repository. Check private media, saves, secrets and build exclusions.
- [x] Fit a 240 × 160 display into an indigo portrait console with recessed glass, tactile controls and front L/R buttons. Show 480 × 320 at full desktop size. Keep settings beside it or below when narrow.
- [x] Preview a local cartridge by selection or drop. Check invalid replacement, eject, sound test, display settings, light and dark themes and disabled machine actions.
- [x] Exercise keyboard, simultaneous touches and one automatic or pinned gamepad. Test positional and Xbox layouts, raw input, remapping, Apply, Cancel, reconnect and focus loss.

**Verified** — The [default portrait shell](console.jpg) and both [archived landscape designs](../assets/shells/README.md) passed the [offline browser checks](TECHNICAL.md#console-preview) with the same source HTML and control bindings. Each reached 480 × 320 at 1440 × 900. Physical controller and speaker tests remain outstanding.

## 1. Follow the first ARM branch into Thumb

- [x] Generate the [ten-instruction cartridge](TECHNICAL.md#first-experiment) directly in tests. Use an explicit direct-entry profile and implement only the required pipeline, memory transfers, conditions and opcodes first.
- [x] Trace instruction address, encoding, execution state, bus accesses and cycle. Stop with a bounded diagnostic on an unsupported operation.

**Exit** — Node reaches the Thumb self-loop in ten steps. The two IWRAM words are 42 and 43. Changing the branch displacement must fail the trace. Keep the preview and DOM-free checks green.

**Verified** — Node 22.22.1, local Milestone 1, direct Game Pak entry with WAITCNT zero. `npm run trace` reported 105 modeled clocks including pipeline fill, next Thumb instruction `E7FE` at `080000DC`, IWRAM words 42 and 43. Changing the branch by one word failed the regression and moved the next address to `080000C4`. `npm run typecheck` passed with and without DOM types. `npm test` passed all 25 tests and `npm run test:browser` passed both offline entry points.

The [original trace](TECHNICAL.md#reading-the-trace) remains a regression test for the expanded CPU.

## 2. Complete the CPU and establish bus timing

- [x] Add ARMv4T arithmetic, shifter carry, multiply, transfers, banked registers, PSRs, exceptions and remaining Thumb groups. Check aligned, rotated and odd accesses independently.
- [x] Implement wait regions, prefetch, internal cycles, open bus and BIOS visibility. Schedule LCD edges, timers, keypad, DMA and interrupts in CPU clocks.
- [x] Distinguish direct entry with explicit firmware service implementations from reset via an optional local BIOS. Trap unknown services with the calling PC.

**Exit** — A generated program sets a timer, halts, services its interrupt, clears IF and resumes. Record a competing DMA and Game Pak fetch, repeat with a different WAITCNT and explain the first timing change. Record the pass and failure counts for pinned external CPU tests.

**Verified** — On Node 22.22.1, the [timer program](TECHNICAL.md#interrupt-and-dma-traces) resumed at clock 344 and produced 42 at clock 350. Changing WAITCNT from `0000` to `0008` shortened the DMA and fetch sequence by four clocks. The [pinned external checks](TECHNICAL.md#external-checks) passed all four suites, including both CPU suites. Type checks, 48 local tests and both offline Chrome entry points passed.

**Limits** — Reset was exercised with generated firmware. Direct entry implements a subset of services. The cycle counts are model results pending hardware measurements. The browser still runs the console preview.

## 3. Render native pixels

- [x] Start with mode 3 color bars. Add indexed and page-flipped bitmaps, text and affine backgrounds, sprites, priorities, mosaic, windows and color effects. Share layer composition across modes.
- [x] Track scanline state, register write visibility and restricted video memory accesses. Exercise HBlank DMA and VCOUNT IRQ independently.

**Exit** — Match expected 15-bit pixels and framebuffer hashes in all six modes. Use an original L/R-controlled affine scene as the first interactive exhibit. A one-line split must stay on the same row over 600 frames.

**Verified** — The [graphics tests](TECHNICAL.md#native-graphics) matched 38,400 pixel values and a separate expected frame hash for each mode. HBlank DMA held a single bright row at 73 through 600 frames. A separate VCOUNT interrupt test changed the backdrop at row 76. The four pinned programs each drew the expected mode 4 result screen. Type checks, 68 local tests and both offline Chrome entry points passed.

**Regression coverage** — The original [Orbit](orbit.png) scene remains a headless video, keypad and sound test. Milestone 6 removed its browser launcher. Exact hardware contention and register latch delays remain open.

## 4. Produce timed sound

- [x] Implement both pulse voices, wave RAM, noise, Direct Sound A/B, routing, bias and timer-driven FIFO refills. Separate machine mixing from host resampling.
- [x] Keep audio bounded across suspend, reset, cartridge replacement and tab changes.

**Exit** — A generated stereo sequence produces the expected sample order and hashes. Check FIFO DMA timestamps while video DMA competes. Compare audio backlog before and after a tab switch.

**Verified** — The [sound probes](TECHNICAL.md#timed-sound) matched 65 stereo frames and a separate four-note pulse sequence. DMA0 delayed all four sound writes by eight clocks. The Chrome queue dropped to zero while hidden and stayed within 80 ms after return. Pause, reset, audio suspension, eject and valid replacement cleared playback. All 82 local tests, four pinned external programs and both offline Chrome pages passed.

**Try it** — Press **Test** beside Volume for alternating stereo notes. Speaker output and exact analog behavior remain unverified.

## 5. Play a complete scene

- [x] Wire the machine to the console. Keep Start separate from Pause. Validate full images before replacing the active session. Support the first profile's SRAM.
- [x] Record a reproducible input movie with a transition. Compare native video, audio and machine state with presentation enabled and suppressed.

**Exit** — Run the generated scene and record the local game observations separately. Benchmark 600 frames after warm-up with host, browser, median, p95, worst frame, dropped presentations and audio underruns. Compare against 16.743 ms per frame and keep a baseline before optimizing.

**Verified** — The [generated ARM cartridge](TECHNICAL.md#cartridge-playback) switched between two landscapes and remembered its page on Reset. A 600-frame replay matched native video, stereo PCM and machine fingerprints with host output enabled and suppressed. Both offline pages passed. All 92 local tests and four pinned external programs passed.

**Local observations** — The [two recorded sequences](TECHNICAL.md#local-game-observations) reached a race in F-Zero Maximum Velocity and a room transition in Metroid Fusion. Both exercised SRAM. The [Chrome baseline](TECHNICAL.md#browser-frame-budget) records the cost of the generated scene and two separate opening sequences.

**Limits** — SRAM lasts for the current cartridge session. Compatibility outside the tested scenes remains open. Direct firmware services are approximate.

## 6. Preserve progress and extend Game Paks

- [x] Identify the game by normalized content. Implement flash IDs, programming, erase and bank selection plus serial EEPROM sizes and DMA transfers. Keep unknown devices explicit. Add GPIO, RTC and rumble as evidence warrants.
- [x] Persist cartridge saves separately from nine versioned slots and a session quick save. Include pipeline, peripheral latches, pending events and firmware identity. Validate the entire snapshot before mutation. Surface storage errors.

**Exit** — Export and recover a save for each supported type. Restore mid-DMA and match a 600-frame replay. Refuse corrupt, wrong-game and incompatible states without changing live data. An older state cannot silently overwrite newer battery progress.

**Verified** — [Save and restore tests](TECHNICAL.md#save-verification) cover SRAM, two flash capacities, both EEPROM sizes, GPIO, mid-DMA replay, damaged records, firmware mismatch, storage failure and rollback protection. All 81 local cartridges completed the 120-frame startup and state check. The browser retained the 64 KiB Advance Wars save after eject and reload and restored the exact paused frame.

**Scope** — The V49 cartridge provides evidence for GPIO rumble. Physical feedback is unverified. No local image had an RTC library marker, so RTC remains deferred. Unidentified save devices stay explicit.

## 7. Verify and package

- [x] Run pinned public hardware tests and an optional local matrix. Keep unresolved differences, limitations and revision identifiers visible. Cover both boot profiles independently.
- [x] Include an original architecture diagram, controls, credits, release notes and reproducible fixture in the repository. Check a clean install with no private media, offline HTML, notices and artifact digest.

**Exit** — Reproduce the baseline in the release candidate, inspect the tracked file list and verify distribution separately when authorized. Link cable, e-Reader and specialized sensors remain outside the first playable profile.

**Verified** — The v1.0.0-rc.1 package reproduced the standalone page and fixture from a clean install. The [architecture diagram](../assets/gba-architecture.svg), [controls](../README.md#try-the-controls), [credits](RELEASE.md#credits) and digests accompany the candidate. The [two boot profiles](TECHNICAL.md#generated-scene-replay) matched for 600 frames. All 11 pinned programs, 81 short local replays and five gameplay checkpoints passed.

**Follow-up** — v1.0.0-rc.2 fixes a [nested interrupt stall](TECHNICAL.md#nested-interrupts) during Contra Advance startup. Four additional checkpoints cover its title and first level. [RC3](RELEASE.md) recognizes the password system and preserves existing state slots.

**Distribution** — The [v1.0.0 release](https://github.com/ZeroGlitchX/ts-GBA/releases/tag/v1.0.0) provides the standalone `ts-GBA.html`. Compare its SHA-256 with the [build record](RELEASE.md#reproduce-the-package). The optional Twin Peaks test cartridge can be generated locally.
