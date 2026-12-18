# ts-GBA v1.0.0

First stable release for the original Game Boy Advance (AGB-001). [Controls](../README.md#try-the-controls) · [Save guide](../README.md#save-progress) · [Architecture diagram](../assets/gba-architecture.svg)

## What to try

Open `ts-GBA.html` offline and load an uncompressed `.gba` cartridge up to 32 MiB. The portrait console supports keyboard, touch and configurable controllers. It plays stereo sound and displays the native 240 × 160 image in Pixel, Smooth or LCD mode.

The browser stores SRAM, flash and EEPROM progress separately from nine state slots. F5 and F8 use one in-memory quick save. Restoring a state with different cartridge data suspends automatic writes to protect your existing progress. Export a `.sav` before clearing browser data or changing origins.

## Compatibility and upgrades

- Contra Advance uses [passwords](TECHNICAL.md#password-games). Choose **1 Player → Continue Game** to enter one or use a state slot. The [nested interrupt fix](TECHNICAL.md#nested-interrupts) lets the game finish its graphics setup. AAWP revision 0 reached the title and Level 1 in the standalone page.
- Version 1.0.0 reads RC1, RC2 and RC3 slots. New direct-entry slots preserve interrupt nesting and require RC2 or later. Cartridge saves and firmware-reset slots keep their original formats. If an old slot already contains a stalled screen, use **Reset**.
- Boards without a parallel save chip return `FF` per byte on both parallel save address ranges. The [no-save probe](TECHNICAL.md#external-checks) covers this behavior.

## Reproduce the package

Check out the `v1.0.0` tag to reproduce the published PNG-based package. The checked environment used Node.js 22.22.1, npm 9.2.0 and Google Chrome 159.0.8154.58 on Linux x64. Install Chrome separately for the offline browser tests. Start in a clean checkout with no local cartridges or firmware.

```sh
npm ci
npm run verify:release
(cd dist && sha256sum -c SHA256SUMS)
```

The command type-checks the core and app, builds the emulator, runs Node and offline browser checks, generates the fixture, verifies the notices and compares the artifacts with the SHA-256 values below. In a Git checkout it also flags unexpected tracked or unignored paths for review. A successful run writes `dist/SHA256SUMS`. For ordinary development use `npm test` without the release digest check.

| File in `dist/` | Bytes | Purpose |
| --- | ---: | --- |
| `ts-GBA.html` | 145,528 | Standalone emulator. `app/index.html` is byte-identical. |
| `Twin-Peaks.gba` | 82,944 | Optional [generated cartridge](../tests/scene.mjs). Start selects night, Reset recalls it and B returns to day. |

```text
74b6264228932adc05f2325321240bfef7d3916d2a09f86ae3c3fd7bc3c3450d  ts-GBA.html
63a9d0f7b3b9e79d08c69a047500db0439cd1df53443ee857fc52408bac69ec4  Twin-Peaks.gba
```

### Unreleased WebP build

The source branch embeds [standby.webp](../assets/standby.webp) and produces a 144,401-byte HTML file. The cartridge stays identical. These checksums let `npm run verify:release` validate this source build separately from the published files above. For custom artwork, use `npm test` and `npm run test:browser` instead of the fixed checksum check.

```text
2864ac66f4b883daac52cd3c7338d88277781d922b9c6e3ae1f695ff58a4b799  ts-GBA.html
63a9d0f7b3b9e79d08c69a047500db0439cd1df53443ee857fc52408bac69ec4  Twin-Peaks.gba
```

## Verification

| Check | Result |
| --- | --- |
| Clean install | 108 tests passed. The development and standalone pages passed offline Chrome checks. The clean build reproduced both files above. |
| [Boot profiles](TECHNICAL.md#generated-scene-replay) | Direct entry and reset through generated test firmware produced matching native video and stereo PCM for 600 frames. The reset run restored a state inside the Halt handler. |
| [Optional public tests](TECHNICAL.md#external-checks) | All 11 selected images passed from jsmolka/gba-tests revision `a7113b67e63f83a9b321696ddd7042ccfad6c881` using direct entry. |
| [Optional local games](TECHNICAL.md#save-verification) | RC3 passed 81/81 short startup and state replays. Cartridge data matched for all 67 devices with known sizes. Offline Chrome restored the password screen after eject and reload. The v1.0.0 HTML differs from RC3 only in its version label and the [AAWP replay](TECHNICAL.md#local-game-observations) matched all four checkpoints. |
| [RC1 timing baseline](TECHNICAL.md#browser-frame-budget) | Three runs of 600 presentations on the reference host recorded no dropped presentations or audio underruns. |

## Known limits

The browser uses direct cartridge entry. Firmware calls and some timing are approximate. The reset tests use original test code. Commercial BIOS boot, board timing, physical rumble and full-game compatibility remain unverified. [Timing limits](TECHNICAL.md#accuracy-limits) and [cartridge details](TECHNICAL.md#cartridge-devices) describe the remaining differences. Link play, e-Reader, RTC and specialized sensors are outside this profile.

The standalone page contains no game, BIOS or external test binaries. The fixture is optional. Keep private media, saves and local test logs out of distributions.

## Credits

- The ts-GBA project supplies the console, lighthouse art, diagram, Twin Peaks and reset fixture. The shell and controls follow the ts-SNES design.
- The Press Start 2P Project Authors provide [Press Start 2P](../assets/press-start-2p-LICENSE.txt) under the SIL Open Font License 1.1. Dmitry Chestnykh's [fast-sha256](https://github.com/dchest/fast-sha256-js) 1.3.0 provides cartridge identities and save checksums. Both notices are embedded in the standalone HTML.
- The [hardware notebook](TECHNICAL.md#sources-and-scope) credits the Nintendo and Arm manuals, Martin Korth's GBATEK and independent emulator research. [jsmolka/gba-tests](https://github.com/jsmolka/gba-tests/tree/a7113b67e63f83a9b321696ddd7042ccfad6c881) supplies the optional external programs.
