# ts-GBA

A Game Boy Advance emulator project in strict TypeScript targeting the original AGB-001 hardware. [Milestones](docs/PLAN.md) · [Hardware references and experiments](docs/TECHNICAL.md)

**Milestone 2** runs ARM and Thumb code in Node with a timed memory bus, DMA, timers, LCD events and interrupts. [The hardware notebook](docs/TECHNICAL.md#interrupt-and-dma-traces) shows how a generated cartridge wakes from HALT and how cartridge wait settings affect a competing transfer. The browser still previews cartridge headers, controls and sound. It cannot play games yet. Pause, Reset and save states stay disabled. GB and GBC software remains with ts-GBC.

![The indigo ts-GBA handheld with lighthouse pixel art and the emulator controls alongside](docs/console.jpg)

The portrait console keeps the 3:2 screen and places L and R on the front. The [Classic and Solid landscape designs](assets/shells/README.md) include screenshots and reusable CSS. One import selects the layout at build time.

## Open the preview

Use Node.js 22 and npm. The initial build was checked with Node 22.22.1.

```sh
npm ci
npm run typecheck
npm test
```

Open `dist/ts-GBA.html` in a browser. This single offline file includes the app, standby art, font and font notice. `dist/app/index.html` contains the same page. To work on the source, run `npm run build:preview` and open `index.html`. Run `npm run build` to refresh both standalone files.

**Load ROM** or drop an uncompressed `.gba` file onto the page. The browser reads only the first 192 bytes and displays the title, game code, size and revision. A rejected file leaves the previous selection in place. Eject clears the selection. No game or firmware files are included or required.

## Run the CPU probes

Run `npm run trace` after installing dependencies. It starts in ARM state at `08000000`, branches into the program, writes and reads internal RAM, then switches to Thumb. After ten steps the next address is `080000DC` and the first two words of RAM contain 42 and 43. The [trace notes](docs/TECHNICAL.md#reading-the-trace) explain the pipeline.

Run `npm run trace:timing` for the timer interrupt and DMA traces. Run `npm run vectors -- /path/to/gba-tests` for the optional [pinned ARM, Thumb, memory and BIOS readback checks](docs/TECHNICAL.md#external-checks). The generated probes need no external data. The [two boot profiles](docs/TECHNICAL.md#boot-profiles) cover direct cartridge entry and reset with a caller-supplied 16 KiB BIOS.

## Try the controls

| GBA | Keyboard | Standard gamepad, GBA positions |
| --- | --- | --- |
| D-pad | Arrows | D-pad or left stick |
| B / A | Z / X | Bottom / right |
| L / R | Q / W | Left / right bumper |
| Start / Select | Enter / either Shift | Start / back |

Press a button on the controller, then open **Gamepad → Set up**. Leave selection automatic or pin one controller. **Xbox labels** matches the printed A and B on a standard Xbox layout. For a raw controller, watch the live button and axis readout. Select one binding to change it, or choose **Test buttons** for a guided pass. **Use mapping** updates the draft. **Apply** saves it and **Cancel** discards it. If gamepad access is blocked, try HTTPS or localhost.

Slide around the D-pad for diagonals and hold other buttons at the same time. The shell and keyboard guide light up together. Use **Test** beside Volume for a short browser-generated chime. Pixel, Smooth and LCD change presentation only. Themes, display, audio and controller settings stay in this browser when local storage is available.

## Tests and local media

- `npm test` builds both pages and runs the Node tests using generated fixtures.
- `npm run test:browser` runs the offline preview checks with an installed Google Chrome. Pass `-- --screenshot` to refresh the README screenshot.
- `npm run inspect` optionally summarizes local `roms/` files. Pass `-- /path/to/folder` for a different directory. The [survey notes](docs/TECHNICAL.md#local-cartridge-survey) explain what these results mean.

The lighthouse is original 240 × 160 pixel art. [Press Start 2P](assets/press-start-2p-LICENSE.txt) is distributed under the SIL Open Font License 1.1. The console and input setup follow the ts-SNES interface conventions. This checkout builds independently.
