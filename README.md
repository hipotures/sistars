# SI-Stars (Super Intelligence Stars!)

**SI-Stars** is a continuous-time 4X space strategy game (with active pause and variable speed `1x–20x`), inspired by *Stars!* (1995). It is designed both for browser-based gameplay (Rust → WebAssembly + TypeScript/Vite + WebGPU), high-throughput headless AI-vs-AI policy simulation, and an HTTP/WebSocket + MCP Arena Server where LLM agents compete against each other and built-in AI Governors.

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-01-spiral-10k-hubble.webp"><img src="docs/screenshots/shot-01-spiral-10k-hubble.webp" alt="Colossal Spiral Galaxy 10k" width="100%"/></a><br/>
      <sub><b>Colossal Spiral Galaxy (10,000 Stars)</b> — WebGPU logarithmic arms, H-II nurseries, rusty dust lanes &amp; globular clusters</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-02-elliptical-10k.webp"><img src="docs/screenshots/shot-02-elliptical-10k.webp" alt="Colossal Elliptical Galaxy 10k" width="100%"/></a><br/>
      <sub><b>Colossal Elliptical Galaxy (10,000 Stars)</b> — de Vaucouleurs luminous nucleus, tilted stellar halo &amp; orbiting globular clusters</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-03-lategame-war.webp"><img src="docs/screenshots/shot-03-lategame-war.webp" alt="Late-Game Galactic War" width="100%"/></a><br/>
      <sub><b>Late-Game Galactic War</b> — Sprawling multi-empire territories, Stargate networks, fleets &amp; contested fronts</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-04-empire-lens.webp"><img src="docs/screenshots/shot-04-empire-lens.webp" alt="Interactive Empire Lens" width="100%"/></a><br/>
      <sub><b>Interactive Empire Lens</b> — Click any empire pill to isolate its scanner fields, stars &amp; fleet logistics</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-05-tactical-frontline.webp"><img src="docs/screenshots/shot-05-tactical-frontline.webp" alt="Tactical Frontier Close-Up" width="100%"/></a><br/>
      <sub><b>Tactical Frontier Close-Up</b> — Contested border with zoom-LOD ownership rings, Stargate hubs, fleets &amp; system IDs</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-06-theme-tactical-reports.webp"><img src="docs/screenshots/shot-06-theme-tactical-reports.webp" alt="Tactical CIC Theme and Reports" width="100%"/></a><br/>
      <sub><b>Tactical CIC + Galactic Reports</b> — Command-center HUD with live empire tables, production &amp; fleet analytics</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-07-theme-atlas-tech.webp"><img src="docs/screenshots/shot-07-theme-atlas-tech.webp" alt="Celestial Atlas Theme and Tech Tree" width="100%"/></a><br/>
      <sub><b>Celestial Atlas + Tech Tree (239)</b> — Warm gold-and-ivory observatory theme with full 6-field research catalog</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-08-theme-glass-arena.webp"><img src="docs/screenshots/shot-08-theme-glass-arena.webp" alt="Astro Glass Theme and AI Arena" width="100%"/></a><br/>
      <sub><b>Astro Glass + AI Arena Lobby</b> — Frosted-sapphire HUD with remote AI Arena match configurator &amp; MCP seats</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-09-orrery-3d-comet.webp"><img src="docs/screenshots/shot-09-orrery-3d-comet.webp" alt="3D Star System Orrery with Comet" width="100%"/></a><br/>
      <sub><b>3D Star System Orrery</b> — Interactive Three.js system with dual-tail comet, procedural planets, moons &amp; 3D belts</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-10-orrery-3d-orbit.webp"><img src="docs/screenshots/shot-10-orrery-3d-orbit.webp" alt="3D Low-Orbit View" width="100%"/></a><br/>
      <sub><b>Low-Orbit 3D View</b> — Colonized primary world with night-side city lights, Starbase, moons &amp; asteroid belt</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-11-ship-3d-solid.webp"><img src="docs/screenshots/shot-11-ship-3d-solid.webp" alt="3D Spaceship Solid Hull" width="100%"/></a><br/>
      <sub><b>3D Spaceship (Solid &amp; Shields)</b> — Interactive Three.js combat hull with engine glow &amp; energy shield FX</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-12-ship-3d-blueprint.webp"><img src="docs/screenshots/shot-12-ship-3d-blueprint.webp" alt="3D Spaceship Blueprint Mode" width="100%"/></a><br/>
      <sub><b>3D Spaceship (Blueprint Mode)</b> — Tactical hologram wireframe hull projection</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-13-system-modal-3d.webp"><img src="docs/screenshots/shot-13-system-modal-3d.webp" alt="System View and 3D Planet" width="100%"/></a><br/>
      <sub><b>System View &amp; Procedural 3D World</b> — WebGL2 raymarched planet with atmosphere, moons &amp; full orbital catalog</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/shot-14-fleet-modal-3d.webp"><img src="docs/screenshots/shot-14-fleet-modal-3d.webp" alt="3D Fleet Inspector and Tech Loadout" width="100%"/></a><br/>
      <sub><b>3D Fleet Inspector</b> — Live mission telemetry, 3D hangar preview &amp; full empire tech loadout</sub>
    </td>
  </tr>
</table>

## Prerequisites

- **Rust toolchain:** `rustc`, `cargo`, `rustup` with target `wasm32-unknown-unknown`
- **WASM build tool:** `wasm-pack` (`cargo install wasm-pack --locked`) and `binaryen` (`wasm-opt`)
- **Frontend toolchain:** `node` (v20+) and `npm`

On Ubuntu:
```bash
sudo apt install -y pkg-config libssl-dev npm binaryen
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked
```

## Running & Building

### 1. Native Rust Engine (Tests & Headless Benchmark)
```bash
cargo test
cargo run --release --bin headless
```

### 2. WebAssembly + Frontend (Browser)
```bash
# Build WASM package into web/src/wasm
wasm-pack build crates/engine --target web --out-dir ../../web/src/wasm

# Install frontend dependencies and start Vite dev server
cd web
npm install
npm run dev
```

Or build the full production bundle:
```bash
cd web
npm run build
```

### 3. Arena Match Replays
The arena server records every match as a replay: the initial state (seed, config, races, engine commit), every action (agent orders and notes, agent join/leave, governor decisions) and a state hash every 100 ticks. Positions or per-tick state are not stored; the deterministic engine reproduces them.

- Written once when the match ends (victory, admin abort, `DELETE`, or server Ctrl+C / SIGTERM) to `$SISTARS_REPLAYS_DIR` (default `$SISTARS_LOGS_DIR/replays`, i.e. `logs/replays`) as `match_<id>.replay.jsonl.gz` (gzip JSONL, ~40–50 KB per full match).
- Download: `GET /api/v1/matches/{id}/replay` (also after the match was deleted).
- Verify / analyse with the current engine:
  ```bash
  cargo run --release --bin headless -- --replay logs/replays/match_<id>.replay.jsonl.gz \
      [--until-tick N] [--audit] [--dump-state state.json]
  ```
  It reports `OK` or the first divergence (tick, empire, recorded vs replayed governor action, or state hash). Replays always run on the current code; for a bit-exact rerun of an old match, check out the `engineCommit` from its header.

**Watching a replay:** open **🎬 Replays** in the web UI, pick a recorded match and press **▶ Play**. The server re-simulates it with the current code as a playback match (`POST /api/v1/replays/{id}/play`, admin-gated like `control`; `GET /api/v1/replays` lists recordings) and the browser watches it like an arena match. Controls: play/pause, step, speed 0.1x / 1x / 10x or custom 0.1–100x, jump forward to a tick, stop (deletes the playback). Playbacks accept no agent orders and are never re-recorded. If the current code diverges from the recording, the panel and feed show a warning, the details go to `logs/match_<playbackId>_anomalies.jsonl`, and playback continues as a what-if run.

**Live REC (video):** the **⏺ REC** button in the top bar (options in 🎬 Replays → Live REC) records what you see, in real time, with the browser's MediaRecorder and downloads an `.mp4` (or `.webm`, depending on the browser) when you stop. Source *Map only* records the galaxy map with a year/match caption at 720p/1080p/native; *Whole tab* records the full UI via screen sharing (the browser asks which tab). It works for live, replay and local matches; at 10x the video also runs at 10x. The video is kept in memory until Stop (about 1 MB per second at the High setting).

An admin can end a stuck match with `POST /api/v1/matches/{id}/control {"abort": true}` (or the **⏹ Abort** button in the arena bar): status becomes `Aborted` with no winner. Abort and `DELETE` require `SISTARS_ADMIN_TOKEN` when it is set; agents cannot trigger them.

## External Data & Attribution

### 1. Game Data (`data/craig-stars/`)
Static game data files stored unmodified under `data/craig-stars/` (`techs.json`, `rules.json`, and `LICENSE`) are imported from the **[craig-stars](https://github.com/sirgwain/craig-stars)** project:

- **Source Repository:** <https://github.com/sirgwain/craig-stars>
- **Upstream Files:** `frontend/src/lib/ssr/techs.json`, `frontend/src/lib/ssr/rules.json` (commit `943ffaea1dd2455180e0054efd420f4c4ff00b85`)
- **Author:** `sirgwain`
- **License:** MIT License

### 2. 3D Spaceship Models (`web/public/models/ships/`)
The low-poly 3D ship hulls (`battleship.glb`, `cruiser.glb`, `bomber.glb`, `freighter.glb`, `colony.glb`) are derived from the **Ultimate Spaceship Pack** by **Quaternius**:

- **Author:** Quaternius (<https://quaternius.com>)
- **License:** CC0 1.0 Universal (Public Domain Dedication) — see `web/public/models/ships/LICENSE-Quaternius-CC0.txt`

### 3. Procedural Planet & World Generator (`web/public/vendor/worldsmith/`)
Procedural WebGL2 planet rendering, equirectangular surface texture baking, thumbnails, and the 101-world taxonomy are powered by **[Worldsmith](https://github.com/ovidiuvio/worldsmith)** (built via our headless engine bundle in [hipotures/worldsmith](https://github.com/hipotures/worldsmith); audio/soundtrack assets are excluded):

- **Upstream Repository:** <https://github.com/ovidiuvio/worldsmith>
- **Fork Repository:** <https://github.com/hipotures/worldsmith>
- **Author:** Ovidiu Ionescu (`ovidiuvio`)
- **License:** MIT License (`Copyright (c) 2026 Ovidiu Ionescu`) — see `web/public/vendor/worldsmith/LICENSE.txt`
- **Derived Palette Data Note:** Worldsmith includes derived colour values from modified Copernicus Sentinel data 2016 & 2017 (EOxCloudless by EOX IT Services GmbH, CC BY 4.0).

```text
MIT License

Copyright (c) 2026 Ovidiu Ionescu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

```text
MIT License

Copyright (c) 2022 sirgwain

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## License

SI-Stars is licensed under the MIT License. See [LICENSE](LICENSE) for details.
