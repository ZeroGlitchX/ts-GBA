# ts-GBA v1.0.0-rc.3

Local release candidate for the original Game Boy Advance (AGB-001). [Controls](../README.md#try-the-controls) · [Save guide](../README.md#save-progress) · [Architecture diagram](../assets/gba-architecture.svg)

## Contra Advance passwords

RC3 recognizes [Contra Advance's password system](TECHNICAL.md#password-games) and shows **In-game passwords · Save states**. Use **1 Player → Continue Game** for passwords. The nine slots and quick save still work. The save format is unchanged from RC2.

## RC2 startup fix

A nested interrupt could put the CPU to sleep before the interrupted handler finished. This blocked Contra Advance on a black screen. The [direct-entry fix](TECHNICAL.md#nested-interrupts) lets the handler finish before checking the pending BIOS wait. The title, Level 1, movement and firing were verified in the standalone page with AAWP revision 0.

Direct-entry slots now preserve interrupt nesting. RC2 reads RC1 slots. RC1 cannot read new direct-entry slots. Cartridge saves and firmware-reset slots retain their original format. If a previous slot already contains the stalled screen, use **Reset**.

## What to try

Open `ts-GBA.html` offline and load an uncompressed `.gba` cartridge up to 32 MiB. The portrait console supports keyboard, touch and configurable controllers. It plays stereo sound and displays the native 240 × 160 image in Pixel, Smooth or LCD mode.

The browser stores SRAM, flash and EEPROM progress separately from nine state slots. F5 and F8 use one in-memory quick save. Restoring a state with different cartridge data suspends automatic writes to protect your existing progress. Export a `.sav` before clearing browser data or changing origins.

RC1 fixed reads from the two parallel save address ranges on boards without a parallel chip. They now return `FF` per byte. The [no-save test](TECHNICAL.md#external-checks) exposed the issue.

## Reproduce the package

The checked environment used Node.js 22.22.1, npm 9.2.0 and Google Chrome 159.0.8154.58 on Linux x64. Install Chrome separately for the offline browser tests. Start in a clean checkout with no local cartridges or firmware.

```sh
npm ci
npm run verify:release
(cd dist && sha256sum -c SHA256SUMS)
```

The command type-checks the core and app, builds the emulator, runs Node and offline browser checks, generates the fixture, verifies the notices and compares the artifacts with the SHA-256 values below. In a Git checkout it also flags unexpected tracked or unignored paths for review. A successful run writes `dist/SHA256SUMS`. For ordinary development use `npm test` without the release digest check.

| File in `dist/` | Bytes | Purpose |
| --- | ---: | --- |
| `ts-GBA.html` | 145,533 | Standalone emulator. `app/index.html` is byte-identical. |
| `Twin-Peaks.gba` | 82,944 | Optional [generated cartridge](../tests/scene.mjs). Start selects night, Reset recalls it and B returns to day. |

```text
558f915b3189639b15e287bc52949fd20b617aeffe9e41f1253b03558ea7037c  ts-GBA.html
63a9d0f7b3b9e79d08c69a047500db0439cd1df53443ee857fc52408bac69ec4  Twin-Peaks.gba
```

## Verification

| Check | Result |
| --- | --- |
| Clean install | 108 tests passed. The development and standalone pages passed offline Chrome checks. The clean build reproduced both files above. |
| [Boot profiles](TECHNICAL.md#generated-scene-replay) | Direct entry and reset through generated test firmware produced matching native video and stereo PCM for 600 frames. The reset run restored a state inside the Halt handler. |
| [Optional public tests](TECHNICAL.md#external-checks) | All 11 selected images passed from jsmolka/gba-tests revision `a7113b67e63f83a9b321696ddd7042ccfad6c881` using direct entry. |
| [Optional local games](TECHNICAL.md#save-verification) | 81/81 short startup and state replays passed. Cartridge data matched for all 67 devices with known sizes. The [AAWP replay](TECHNICAL.md#local-game-observations) matched all four checkpoints. The password screen matched after saving, ejecting, reloading and restoring in offline Chrome. |
| [RC1 timing baseline](TECHNICAL.md#browser-frame-budget) | Three runs of 600 presentations on the reference host recorded no dropped presentations or audio underruns. |

## Known limits

The browser uses direct cartridge entry. Firmware calls and some timing are approximate. The reset tests use original test code. Commercial BIOS boot, board timing, physical rumble and full-game compatibility remain unverified. [Timing limits](TECHNICAL.md#accuracy-limits) and [cartridge details](TECHNICAL.md#cartridge-devices) describe the remaining differences. Link play, e-Reader, RTC and specialized sensors are outside this profile.

The standalone page contains no game, BIOS or external test binaries. The fixture is optional. Keep private media, saves and local test logs out of distributions.

## Credits

- The ts-GBA project supplies the console, lighthouse art, diagram, Twin Peaks and reset fixture. The shell and controls follow the ts-SNES design.
- The Press Start 2P Project Authors provide [Press Start 2P](../assets/press-start-2p-LICENSE.txt) under the SIL Open Font License 1.1. Dmitry Chestnykh's [fast-sha256](https://github.com/dchest/fast-sha256-js) 1.3.0 provides cartridge identities and save checksums. Both notices are embedded in the standalone HTML.
- The [hardware notebook](TECHNICAL.md#sources-and-scope) credits the Nintendo and Arm manuals, Martin Korth's GBATEK and independent emulator research. [jsmolka/gba-tests](https://github.com/jsmolka/gba-tests/tree/a7113b67e63f83a9b321696ddd7042ccfad6c881) supplies the optional external programs.
