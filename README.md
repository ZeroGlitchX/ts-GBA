# ts-GBA

A Game Boy Advance emulator project in strict TypeScript targeting the original AGB-001 hardware. [Milestones](docs/PLAN.md) · [Hardware references and experiments](docs/TECHNICAL.md)

**Milestone 5** runs local GBA cartridges with video, stereo sound and keyboard, touch or controller input. The first tested games are F-Zero Maximum Velocity and Metroid Fusion. [Playback results and limits](docs/TECHNICAL.md#cartridge-playback) cover the exact sequences tested. GB and GBC software remains with ts-GBC.

![The indigo ts-GBA handheld with lighthouse pixel art and the emulator controls alongside](docs/console.jpg)

The portrait console keeps the 3:2 screen and places L and R on the front. The [Classic and Solid landscape designs](assets/shells/README.md) include screenshots and reusable CSS. One import selects the layout at build time.

## Open the emulator

Use Node.js 22 and npm. The initial build was checked with Node 22.22.1.

```sh
npm ci
npm run typecheck
npm test
```

Open `dist/ts-GBA.html` in a browser. This single offline file includes the app, standby art, font and font notice. `dist/app/index.html` contains the same page. To work on the source, run `npm run build:preview` and open `index.html`. Run `npm run build` to refresh both standalone files.

Choose **Load ROM** or drop an uncompressed `.gba` file up to 32 MiB onto the page. The emulator reads the entire file locally, checks the header and entry point, then tries the first frame before replacing the current session. The browser uses direct cartridge entry. No BIOS or commercial game is included.

**Start** goes to the game. **Pause** freezes the machine and clears pending sound. **Reset** restarts the cartridge and keeps its session SRAM. **Eject**, loading another cartridge or reloading the page clears SRAM. Flash, EEPROM, persistent saves and save states are planned for Milestone 6.

### Play the test cartridge

Run `npm run scene` and open `dist/Twin-Peaks.gba` in the emulator. Press **Start** for night, then **Reset** to see the night sky return from SRAM. Press **B** to bring back daylight. This short ARM program exercises the cartridge path without any external media.

## Try Orbit

![Native frame from Orbit with a survey craft, a blue moon and a ringed planet](docs/orbit.png)

When the cartridge slot is empty, choose **Try demo**. Hold **L** or **R** on the console or controller, or **Q** or **W** on a keyboard, to rotate the starfield. Listen for the alternating stereo melody, wave bass and a soft thruster effect while turning. Pause stops the scene and audio, Reset restarts both and Eject restores the lighthouse. Opening a valid cartridge starts the game in place of Orbit.

The [graphics notes](docs/TECHNICAL.md#native-graphics) cover the affine background, object layer, scanline timing and frame tests. The demo drives the emulated LCD, keypad and [sound registers](docs/TECHNICAL.md#timed-sound) directly. It needs no game file or BIOS.

## Run the hardware probes

Run `npm run trace` after installing dependencies. It starts in ARM state at `08000000`, branches into the program, writes and reads internal RAM, then switches to Thumb. After ten steps the next address is `080000DC` and the first two words of RAM contain 42 and 43. The [trace notes](docs/TECHNICAL.md#reading-the-trace) explain the pipeline.

Run `npm run trace:timing` for the timer interrupt and DMA traces. Run `npm run vectors -- /path/to/gba-tests` for the optional [pinned ARM, Thumb, memory and BIOS readback checks](docs/TECHNICAL.md#external-checks). The generated probes need no external data. The [two boot profiles](docs/TECHNICAL.md#boot-profiles) cover direct cartridge entry and reset with a caller-supplied 16 KiB BIOS.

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

- `npm test` builds both pages and runs the Node tests using generated fixtures.
- `npm run replay` checks 600 frames of Twin Peaks with and without host presentation.
- `npm run benchmark` measures 600 presentations after warm-up in offline Chrome. Pass `-- /path/to/game.gba` for a local cartridge.
- `npm run play -- /path/to/game.gba` replays the [local AFZE or AMTP input sequence](docs/TECHNICAL.md#local-game-observations). Add `--sram` before the path to trace a separate idle boot.
- `npm run test:browser` runs the offline playback and audio queue checks with an installed Google Chrome. Pass `-- --screenshot` to refresh the console and Orbit screenshots.
- `npm run inspect` optionally summarizes local `roms/` files. Pass `-- /path/to/folder` for a different directory. The [survey notes](docs/TECHNICAL.md#local-cartridge-survey) explain what these results mean.

The lighthouse is original 240 × 160 pixel art. [Press Start 2P](assets/press-start-2p-LICENSE.txt) is distributed under the SIL Open Font License 1.1. The console and input setup follow the ts-SNES interface conventions. This checkout builds independently.
