# ts-GBA console designs

The standard [portrait shell](portrait.css) keeps L and R on the front, above the D-pad and face buttons. See the [default console](../../docs/console.jpg).

## Use a landscape layout

Change the first import in [styles.css](../../styles.css) to one of the paths below. Keep one shell import at a time. Run `npm ci` on a fresh checkout, then `npm run build` and open `dist/ts-GBA.html`. The development page uses the same stylesheet. To return to portrait, restore `@import "./assets/shells/portrait.css";`.

| Layout | Classic | Solid |
| --- | --- | --- |
| Preview | ![Classic with a recessed strip](classic.jpg) | ![Solid with a plain indigo face](solid.jpg) |
| Source | [classic.css](classic.css) | [solid.css](solid.css) |
| Import | `@import "./assets/shells/classic.css";` | `@import "./assets/shells/solid.css";` |

[Solid](solid.css) imports Classic and changes the finish around the buttons. Both use the same [HTML](../../index.html), 240 × 160 canvas and [input bindings](../../src/input.ts). The stylesheet sizes each physical part in hundredths of the case width (`cqw`). The app bundles only the selected styles. The comparison photos stay out of the build.
