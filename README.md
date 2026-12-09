# VJ Saver — macOS VJ screen saver

Your face as a 3D MediaPipe mesh, your hands as 3D models, geometric forms and fractals that react to the music, thick magnifier lenses you drop with the mouse, and a stack of FX. Tracking is MediaPipe face and hands. The camera image itself (the room) is hidden by default: you see only the models. You play it live from the keyboard: every key does something, and multi-taps and key sequences fire combos. **ESC is the only way out.**

It brings together the FX from my OBS plugins:
- **[obsFxLens](https://github.com/mrarm84/obsFxLens)**: Beat Lens, up to 4 lenses with bokeh, optics (magnification, fisheye, chromatic aberration, glass rim) and a band-split beat detector. Here they're **thick glass magnifiers you click onto the screen**. Each one pulses to its own band (bass, mids, highs, full). The auto layouts that follow your face and hands are still there as variants.
- **[obsFxMediaPipe](https://github.com/mrarm84/obsFxMediaPipe)**: 15 region FX applied inside a tracked region (face, skin, eyes, mouth, eye bar, hands…), 18 layer blend modes (bitwise XOR/AND/OR included), the dots, mesh, skeleton and HUD overlays, and the two tracked **layers**:
  - **Face mesh**: the 468-point MediaPipe tessellation (thin triangle edges) over an opaque lit surface, so your real face never shows through. A dot with a random **Wingdings** symbol sits on the mesh nodes, reshuffled on the beat.
  - **3D hands**: a model per hand (tapered tubes, joint spheres, palm slab), with real depth from MediaPipe's world landmarks, plus a drop shadow.

  Each layer has 9 materials: MediaPipe mesh, UV grid (thin lines, a symbol dot on every node), wireframe, hologram, chrome, toon, checker, dots and **tron grid** (neon grid lines on a dark glossy body, rim glow, a scan pulse on the beat). Face and hands can each be **stacked up to 3 copies**, each with its own material, merged with XOR, difference, add, multiply, screen, exclusion, subtract, overlay or dodge, and optionally spread apart. Each layer also has its own blend mode, and you can swap their order.

On top of those: VHS, digital glitch, chromatic aberration, kaleidoscope, mirror, feedback layering, datamosh, CRT, pixelate, posterize, palettes, bloom, noise, invert and strobe. Everything is one WebGL2 pipeline: tracked layers → scene → bokeh at half resolution → post. There's no text on screen apart from the `?` help sheet. A quiet loader (hairline rose curves, a thin progress line, tiny text) runs while the camera, mic and models start.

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
The first run asks for camera and microphone access. Without a camera you get a dark starfield. Without a mic a synthetic 124 BPM beat drives everything.

Browser dev: `cd web && python3 -m http.server` → http://localhost:8000. Click to go fullscreen.

## Keys

**Every FX key:** tap = on/off · **2× = next variant** · **3× = burst** · **4+ = overdrive (random variant)** · hold = ramp up · ⇧ = level down · ⌥ = level up. The last key you touched is *selected*: ←→ change its variant, ↑↓ its level.

| key | FX | variants |
|---|---|---|
| Q | VHS (+ PLAY ▶ OSD) | tape / worn / destroyed |
| W | digital glitch | blocks / tear / corrupt / quantize |
| E | chromatic aberration | radial / split / wobble |
| R | **lens** (off by default) | click lenses / face focus / face + hands / tilt-shift / loupe / jump |
| T | bokeh (off by default) | round / blades / anamorphic / swirly / mirror donut / soft |
| Y | pixelate | square / scanline / chunky |
| U | posterize | Bayer dither |
| I | invert | full / on beat / solar |
| O | mirror | L\|R / T/B / quad / diagonal |
| P | kaleidoscope | 3 / 4 / 6 / 8 / 12 segments |
| A | **forms** (default): a big hero shape plus a few small ones drifting around it (circles, rings, triangles, squares, hexagons, stars, crosses, bars, rotating wireframe cubes and octahedra), as neon outlines, fills or concentric echoes, each pulsing to bass / mids / highs; new set every 16 beats, 3× = new set now. Fractals are still there as variants | forms / forms + fractal / fractal mix / julia / kali / apollonian / burning ship |
| D | **face mesh** | MediaPipe mesh / UV grid / wireframe / hologram / chrome / toon / checker / dots / tron grid |
| F | feedback (layering) | trails / zoom / spin / echo hue |
| G | forms / fractal blend mode | 18 modes |
| H | overlay | skeleton / mesh dots / tessellation / HUD brackets / everything |
| J | camera image (off by default) | color / mono / dim |
| K | hand warp | swirl / bulge / ripple |
| L | **3D hands** | same 9 materials |
| Z | palette | game boy / CGA / thermal / sepia / neon duo / 1-bit / amber |
| C | CRT | curved / flat / fishbowl |
| V | datamosh smear | horizontal / vertical / melt |
| B | bloom | glow / streak / haze |
| N | noise | grain / snow / dust |
| M | strobe | tap = flash · 2× = on beat · 3× = rapid |

| key | action |
|---|---|
| S | symbols on/off · 2× = new random symbols |
| X | face layer blend mode (18, ⇧ = back, 3× = random) · ⌥N = hands blend mode |
| ⌥O | hands above / below face · ⌥G = grid density |
| ⌥R | **FX mix modes**: every FX you switch on is layered over the picture before it with a random mix mode (add, screen, difference, exclusion, XOR, overlay, soft/hard light, lighten, OR, dodge, or plain), so the same keys look different each time. ⌥R rolls new modes for all, ⇧⌥R makes them all plain. Auto VJ rerolls one now and then. |
| ⌥F / ⌥H | face / hand stack: 1 → 2 → 3 copies (⇧ removes one · 2× = random materials and merges) |
| ⌥M | merge mode of the copies (⇧ = back) · ⌥T = material of the copies · ⌥E = spread between copies (none / small / big) |
| ⌥D / ⌥L / ⌥K | **lock** face / hands / both: the model freezes in its current pose, stops following the camera and slowly floats in space (drift, tilt, turn). Press again to go back to live tracking. |
| 1–9, 0 | region FX: blur, pixelate, RGB glitch, 1-bit dither, game boy, posterize, thermal, invert, neon edges, halftone (⇧1–5: CRT, solid, tint, VHS, soft glow) · 2× stronger · 3× invert region |
| , . | previous / next region (face, face skin, eyes, mouth, eyes + mouth, eye bar, hands, face + hands, whole) · `/` invert region |
| Space | beat hit · 2× invert flash · 3× **DROP** · 4 even taps = **BEAT LOCK** (tap tempo) |
| Enter | shuffle the scene · 2× chaos · 3× total chaos |
| Backspace | clean · 2× full reset |
| Tab | auto VJ on/off (on by default; pauses for 20 s after you play) |
| ⇧ + arrows | spin / hue |
| − = | speed · `[ ]` forms / fractal zoom · `; '` feedback zoom / rotate |
| F1–F12 | load preset · **2× = save** |
| \` | lens outlines · `\` render scale · ⇪ freeze |
| PgUp/PgDn | beat sensitivity · Home hue reset · End removes all lenses |
| anything else | random glitch hit · **pinch fingers** = hit |
| **ESC** | **exit** |

### Mouse: thick magnifier lenses

The cursor shows while you move the mouse and hides after 2.5 s.
- **Click** an empty spot to drop a lens (max 4; the oldest goes). Drag to move it.
- **Wheel** = magnification (1–6×) · **⇧/⌃ wheel** = size · **⌥ wheel** = fisheye / thickness · **⌘ wheel** = how much it pulses to the music.
- **Double-click** or **right-click** removes a lens. With R selected, ↑↓ change magnification and ←→ change size.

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

- `web/js/shaders.js`: scene (camera, region FX, 3D layers, fractals, blend modes, feedback), bokeh gather, post FX
- `web/js/main.js`: state, keys, multi-tap, combos, auto VJ, lens layouts, render loop, HUD
- `web/js/audio.js`: mic FFT and band-split beat detector (port of obsFxLens)
- `web/js/tracker.js`: MediaPipe face and hands (with world landmarks), region masks, overlays
- `web/js/layers.js`, `web/js/meshdata.js`: the face grid and 3D hand layers, Wingdings glyph atlas, canonical face mesh
- `web/vendor/`: `@mediapipe/tasks-vision` bundle, wasm and models (Apache-2.0)
- `native/VJSaver/main.swift`: kiosk host app (menu bar agent, idle timer, local server, WKWebView)
- `native/Saver/VJSaverView.m`: the `.saver` launcher
