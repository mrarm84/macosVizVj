# VJ Saver — macOS VJ screen saver

A 3D object in the middle of the screen, an audio visualizer, webcam tracking (MediaPipe face, hands and pose) and a stack of FX. You play it live from the keyboard: every key does something, and multi-taps and key sequences fire combos. **ESC is the only way out.**

It brings together the FX from my OBS plugins:
- **[obsFxLens](https://github.com/mrarm84/obsFxLens)**: Beat Lens, the bokeh defocus with up to 4 lenses that pull focus to the beat (band-split onset detector, lens optics: magnification, fisheye, chromatic aberration, glass rim; bokeh shapes: round, blades, anamorphic, swirly, mirror donut, soft). Here the lenses **follow your face and hands**.
- **[obsFxMediaPipe](https://github.com/mrarm84/obsFxMediaPipe)**: 15 region FX applied inside a tracked region (face, skin, eyes, mouth, eye bar, body, hands…), 18 layer blend modes (bitwise XOR/AND/OR included), the dots, mesh, skeleton and HUD overlays, and the two tracked **layers**:
  - **Face grid**: the 468-point face mesh with canonical UVs, lit in 3D.
  - **3D hands**: a model per hand (tapered tubes per bone, joint spheres, palm slab).

  Each layer has 7 materials: UV grid, wireframe, hologram, chrome, toon, checker and dots. The UV grid has thin lines and a dot on every node holding a random **Wingdings** symbol, reshuffled on the beat. Each layer also has its own blend mode, and you can swap their order.

On top of those: VHS, digital glitch, chromatic aberration, kaleidoscope, mirror, feedback layering, datamosh, CRT, pixelate, posterize, palettes, edges, bloom, noise, invert and strobe. Everything is one WebGL2 pipeline: tracked layers → scene → bokeh at half resolution → post. There's no text on screen apart from the `?` help sheet. A text-free loader animation runs while the camera, mic and models start.

## Why an app plus a `.saver`

macOS screen savers run in a sandboxed host (`legacyScreenSaver`) that has no camera access and quits on **any** key. So the show runs in **VJSaver.app**, a borderless kiosk window above everything. It hides the menu bar and Dock and blocks ⌘Tab, ⌘Q and ⌘H. Only ESC exits. It starts in two ways:
1. **Idle timer** (recommended): the app sits in the menu bar and starts the show after N idle minutes (1/3/5/10/15/30/60, or never). It doesn't start while a video or call keeps the display awake.
2. **Screen saver**: pick *VJ Saver* in System Settings → Screen Saver. When macOS starts it, it opens `vjsaver://show` and the app covers the saver.

The page is served by a tiny file server on `127.0.0.1`, inside the app (localhost is a secure context, so `getUserMedia` works). Models and wasm are bundled, so it runs offline.

## Build / install

```bash
./build.sh            # → build/VJSaver.app + build/VJSaver.saver (universal, ad-hoc signed)
./install.sh          # ~/Applications, ~/Library/Screen Savers, login agent
./install.sh --uninstall
build/VJSaver.app/Contents/MacOS/VJSaver --show   # run the show right now
```
The first run asks for camera and microphone access. Without a camera you get a synthwave grid. Without a mic a synthetic 124 BPM beat drives everything.

Browser dev: `cd web && python3 -m http.server` → http://localhost:8000. Click to go fullscreen.

## Keys

**Every FX key:** tap = on/off · **2× = next variant** · **3× = burst** · **4+ = overdrive (random variant)** · hold = ramp up · ⇧ = level down · ⌥ = level up. The last key you touched is *selected*: ←→ change its variant, ↑↓ its level.

| key | FX | variants |
|---|---|---|
| Q | VHS (+ PLAY ▶ OSD) | tape / worn / destroyed |
| W | digital glitch | blocks / tear / corrupt / quantize |
| E | chromatic aberration | radial / split / wobble |
| R | **Beat Lens** | face focus / face + hands / tilt-shift / loupe / jump |
| T | bokeh shape | round / blades / anamorphic / swirly / mirror donut / soft |
| Y | pixelate | square / scanline / chunky |
| U | posterize | Bayer dither |
| I | invert | full / on beat / solar |
| O | mirror | L\|R / T/B / quad / diagonal |
| P | kaleidoscope | 3 / 4 / 6 / 8 / 12 segments |
| A | visualizer | bars / wave ring / bars + wave / EQ / orbit dots |
| S | object shape (blob, torus, cube, octahedron, gyroid, menger, twister, metaballs, urchin, links) | 2× random · 3× explode · 4× auto morph |
| D | displace | wobble / spikes / ripple / wireframe |
| F | feedback (layering) | trails / zoom / spin / echo hue |
| G | layer blend (object + viz over camera) | 18 modes |
| H | overlay | skeleton / mesh dots / tessellation / HUD brackets / everything |
| J | camera layer | color / mono / dim |
| K | hand warp | swirl / bulge / ripple |
| L | chrome object (reflects the camera) | mirror / glass / x-ray |
| Z | palette | game boy / CGA / thermal / sepia / neon duo / 1-bit / amber |
| X | edges | neon / white / ink |
| C | CRT | curved / flat / fishbowl |
| V | datamosh smear | horizontal / vertical / melt |
| B | bloom | glow / streak / haze |
| N | noise | grain / snow / dust |
| M | strobe | tap = flash · 2× = on beat · 3× = rapid |
| ⌥F | face grid layer | UV grid + symbols / wireframe / hologram / chrome / toon / checker / dots |
| ⌥H | 3D hands layer | same materials |

| key | action |
|---|---|
| ⌥B / ⌥N | face / hand layer blend mode (18 modes, ⇧ = back) |
| ⌥O | hands above / below face |
| ⌥G | grid density · ⌥S symbols on/off · ⌥S 2× = new random symbols |
| 1–9, 0 | region FX: blur, pixelate, RGB glitch, 1-bit dither, game boy, posterize, thermal, invert, neon edges, halftone (⇧1–5: CRT, solid, tint, VHS, soft glow) · 2× stronger · 3× invert region |
| , . | previous / next region (face, face skin, eyes, mouth, eyes + mouth, eye bar, body, face + body, hands, face + hands, whole) · `/` invert region |
| Space | beat hit · 2× invert flash · 3× **DROP** · 4 even taps = **BEAT LOCK** (tap tempo) |
| Enter | shuffle the scene · 2× chaos · 3× total chaos |
| Backspace | clean · 2× full reset |
| Tab | auto VJ on/off (on by default; pauses for 20 s after you play) |
| ⇧ + arrows | object spin / hue |
| − = | speed · `[ ]` object size · `; '` feedback zoom / rotate |
| F1–F12 | load preset · **2× = save** |
| \` | lens outlines · `\` render scale · ⇪ freeze |
| PgUp/PgDn | beat sensitivity · Home hue reset · End object on/off |
| anything else | random glitch hit · **pinch fingers** = hit |
| **ESC** | **exit** |

### Combos (fast sequences, < 0.55 s apart)

| sequence | combo |
|---|---|
| Q W E | SIGNAL LOSS |
| E W Q | REWIND (time runs backwards) |
| R T Y | FOCUS PULL |
| A S D F | THE DROP |
| Z X C | ARCADE MODE |
| Q A Z | TAPE DECK |
| F G H | ECHO CHAMBER |
| J K L | MIRROR WORLD |
| H J K L | HANDS UP |
| U I O P | ACID TRIP |
| P O I U | CLEAN CUT |
| V B N M | MELTDOWN |
| M N B V | COOL DOWN |
| W A S D | SPIN CYCLE |
| 1 2 3 | FACE ROULETTE (region FX changes every 2nd beat) |
| , . , . | REGION ROULETTE |
| ↑ ↑ ↓ ↓ | HYPERSPACE |

Combos are shown visually (flash, aberration and glitch hit), with no captions. Fast hits build a hit chain that raises glitch and aberration.

## Files

- `web/js/shaders.js`: scene (camera, region FX, raymarched object, visualizer, blend modes, feedback), bokeh gather, post FX
- `web/js/main.js`: state, keys, multi-tap, combos, auto VJ, lens layouts, render loop, HUD
- `web/js/audio.js`: mic FFT and band-split beat detector (port of obsFxLens)
- `web/js/tracker.js`: MediaPipe face, hands and pose, region masks, overlays
- `web/js/layers.js`, `web/js/meshdata.js`: the face grid and 3D hand layers, Wingdings glyph atlas, canonical face mesh
- `web/vendor/`: `@mediapipe/tasks-vision` bundle, wasm and models (Apache-2.0)
- `native/VJSaver/main.swift`: kiosk host app (menu bar agent, idle timer, local server, WKWebView)
- `native/Saver/VJSaverView.m`: the `.saver` launcher
