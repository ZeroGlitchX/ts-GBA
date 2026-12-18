# ts-GBA · Game Boy Advance

**[Download ts-GBA.html](https://github.com/ZeroGlitchX/ts-GBA/releases/latest/download/ts-GBA.html)** · [v1.0.0 release](https://github.com/ZeroGlitchX/ts-GBA/releases/tag/v1.0.0)

ts-GBA emulates the original Game Boy Advance (AGB-001) in strict TypeScript. It runs offline in a browser with stereo sound and keyboard, touch or controller input. Keep progress with automatic cartridge saves, portable `.sav` files, nine state slots and a session quick save.

[Controls](#try-the-controls) · [Save progress](#save-progress) · [Release notes](docs/RELEASE.md) · [Milestones](docs/PLAN.md) · [Hardware references and experiments](docs/TECHNICAL.md)

![The indigo ts-GBA handheld with lighthouse pixel art and the emulator controls alongside](docs/console.jpg)

The portrait console keeps the 3:2 screen and places L and R on the front. The [Classic and Solid landscape designs](assets/shells/README.md) include screenshots and reusable CSS. One import selects the layout at build time.

## Play offline

Download `ts-GBA.html` and open it in a modern browser. The single file contains the app, artwork, font and dependency notices. You can play directly from disk. For original Game Boy and Game Boy Color games, use [ts-GBC](https://github.com/ZeroGlitchX/ts-GBC).

Choose **Load ROM** or drop an uncompressed `.gba` file up to 32 MiB onto the page. The emulator reads the entire file locally, checks the header and entry point, then tries the first frame before replacing the current session. The browser uses direct cartridge entry. No BIOS or commercial game is included.

**Start** goes to the game. **Pause** freezes the machine and clears pending sound. **Reset** restarts the game with the same cartridge data. **Eject** returns to the lighthouse.

## Build from source

Use Node.js 22 and npm. The v1.0.0 build was verified with Node 22.22.1.

```sh
npm ci
npm run typecheck
npm test
```

Open `dist/ts-GBA.html` or the identical `dist/app/index.html`. To work on the source, run `npm run build:preview` and open `index.html`. Run `npm run build` to refresh both standalone files.

### Standby artwork

Edit the 240 × 160 [PNG master](assets/standby.png) and export [standby.webp](assets/standby.webp) at the same dimensions. You can choose your own compression in an image editor. For a lossless export, `npm run build:art` uses ImageMagick 7 with WebP support. It checks the dimensions and pixels before replacing the WebP.

Run `npm run build` to embed your WebP unchanged. For the original v1.0.0 download and its checksums, see the [release notes](docs/RELEASE.md#reproduce-the-package).

### Play the test cartridge

Run `npm run scene` and open `dist/Twin-Peaks.gba` in the emulator. Press **Start** for night, then **Reset** to see the night sky return from SRAM. Press **B** to bring back daylight. This short ARM program exercises the cartridge path without any external media.

## Save progress

Use the game's own save command as usual. SRAM, flash and EEPROM data persist in this browser's IndexedDB. The emulator identifies a game by the contents of the raw cartridge, so renaming it keeps its progress. Browser profiles and origins have separate storage. Export a backup before moving the page or clearing site data.

| Action | Control |
| --- | --- |
| Save a state | Select a slot and click **Save**, or press **Shift + 1–9** |
| Load a state | Select a filled slot and click **Load**, or press **1–9** |
| Quick save / load | **F5 / F8** until eject, replacement or reload |
| Back up or restore cartridge data | **Export .sav / Import .sav** beside the save device |

Loading a state restores working cartridge memory. If that differs from the current progress, automatic writes stop to protect the existing save. Keep playing in a state slot or export the restored .sav. Eject and reopen for your original progress. Importing a raw save asks for confirmation and restarts the cartridge. Raw files contain no game identity, so check the game and revision before importing.

Contra Advance uses [in-game passwords](docs/TECHNICAL.md#password-games). Choose **1 Player → Continue Game** to enter a password. You can also use the nine state slots or F5 and F8. This game has no `.sav` file to import or export.

Version 1.0.0 reads state slots from all three release candidates. New slots require RC2 or later. If you saved Contra Advance on a black screen in RC1, use **Reset** to start it again.

A missing or conflicting save marker leaves cartridge saving unavailable. An EEPROM cartridge can take time to reveal its size. State slots remain available for both. With browser storage blocked, quick saves and raw file transfers still work.

## Inside ts-GBA

![The ARM7TDMI, Game Pak and memory connect to the LCD, keypad and sound hardware through a timed bus. Browser adapters handle presentation, input and persistent storage.](assets/gba-architecture.svg)

The [machine clock](docs/TECHNICAL.md#machine-clock-and-ownership) advances in CPU cycles. The browser samples input, presents completed frames and schedules stereo audio. Host playback queues stay outside save states.

## Run the hardware probes

Run `npm run trace` after installing dependencies. It starts in ARM state at `08000000`, branches into the program, writes and reads internal RAM, then switches to Thumb. After ten steps the next address is `080000DC` and the first two words of RAM contain 42 and 43. The [trace notes](docs/TECHNICAL.md#reading-the-trace) explain the pipeline.

Run `npm run trace:timing` for the timer interrupt and DMA traces. Run `npm run vectors -- /path/to/gba-tests` for the optional [11 pinned CPU, memory, BIOS readback, save and graphics checks](docs/TECHNICAL.md#external-checks). The generated probes need no external data. The [two boot profiles](docs/TECHNICAL.md#boot-profiles) cover direct cartridge entry and reset with a caller-supplied 16 KiB BIOS.

Run `npm run trace:sound` to check the generated stereo sample order, native PCM digest and Direct Sound refill timing with and without HBlank DMA.

## Try the controls

| GBA | Keyboard | Standard gamepad, GBA positions |
| --- | --- | --- |
| D-pad | Arrows | D-pad or left stick |
| B / A | Z / X | Bottom / right |
| L / R | Q / W | Left / right bumper |
| Start / Select | Enter / either Shift | Start / back |

Press a button on the controller, then open **Gamepad → Set up**. Leave selection automatic or pin one controller. **Xbox labels** matches the printed A and B on a standard Xbox layout. For a raw controller, watch the live button and axis readout. Select one binding to change it, or choose **Test buttons** for a guided pass. **Use mapping** updates the draft. **Apply** saves it and **Cancel** discards it. If gamepad access is blocked, try HTTPS or localhost.

Slide around the D-pad for diagonals and hold other buttons at the same time. The shell and keyboard guide light up together. Use **Test** beside Volume for a four-note chime from the two emulated pulse channels. Headphones make the alternating sides easy to hear. Pixel, Smooth and LCD change presentation only. Themes, display, audio and controller settings stay in this browser when local storage is available.

## Tests and local media

- `npm run verify:release` checks the [build and SHA-256 digests](docs/RELEASE.md#reproduce-the-package) using an installed Google Chrome. No external media is required.
- `npm test` builds both pages and runs the Node tests using generated fixtures.
- `npm run replay` checks 600 frames of Twin Peaks with and without host presentation, then repeats the movie from reset through generated test firmware.
- `npm run check:saves` checks local cartridge and state round trips. Pass `-- --matrix /path/to/folder` to show game codes, revisions, digest prefixes and device sizes.
- `npm run benchmark` measures 600 presentations after warm-up in offline Chrome. Pass `-- /path/to/game.gba` for a local cartridge.
- `npm run play -- /path/to/game.gba` replays the [local AAWP, AFZE or AMTP input sequence](docs/TECHNICAL.md#local-game-observations) and checks revision 0 frame hashes. For SRAM games, add `--sram` before the path to trace a separate idle boot.
- `npm run test:browser` runs the offline playback and audio queue checks with an installed Google Chrome. Pass `-- --screenshot` to refresh the console screenshot.
- `npm run inspect` optionally summarizes local `roms/` files. Pass `-- /path/to/folder` for a different directory. The [survey notes](docs/TECHNICAL.md#local-cartridge-survey) explain what these results mean.

The offline build uses [fast-sha256](https://www.npmjs.com/package/fast-sha256) 1.3.0 for game identities and save checksums. The lighthouse is original 240 × 160 pixel art. [Press Start 2P](assets/press-start-2p-LICENSE.txt) is distributed under the SIL Open Font License 1.1. The console and input setup follow the ts-SNES interface conventions. This checkout builds independently.
