# AGENTS.md – SI-Stars Repository Guidelines (Project SIStars, sistars, SIS)

## Environment & Permissions
* You are running on a dedicated Ubuntu VM with full access to this project workspace.
* You may freely install local project dependencies (`cargo` crates, `wasm-pack`, `npm`/`pnpm` packages).
* **No `sudo` / `apt` privileges:** If a system package is missing (e.g., `pkg-config`, `libssl-dev`, `binaryen`), do not attempt workarounds. Explicitly inform the user with the exact `sudo apt install ...` command required.
* **Dev server networking:** Always bind dev/preview servers to the external network interface (`--host 0.0.0.0`), not `localhost` only, so the app is reachable remotely from outside the VM.

## Architecture & Scope
* Follow the simplest modular structure that meets current requirements—avoid speculative abstractions or premature indirection:
  * `crates/engine/` – Deterministic, headless simulation engine in Rust (compiled to native binary for fast AI simulations and to WASM for the browser).
  * `web/` – Visualization and UI layer (TypeScript + Vite + Canvas/WebGL/WebGPU).
  * `data/` – External static data files (JSON).
* Do not maintain monoliths; separate simulation logic, data definitions, and rendering cleanly.
* Do not preserve backward compatibility with the temporary `index.html` prototype. Once its mechanics are migrated, delete it completely.

## External Data & Attribution
* External assets imported from `sirgwain/craig-stars` (MIT License) must be stored in `data/craig-stars/` unmodified at this stage.
* Document the source repository, author, and MIT copyright notice clearly in `README.md`.

## Git Workflow
* After completing and verifying a logical batch of changes (feature, fix, refactor, or gallery update), **always commit and `git push` automatically without asking** so work and history are never lost.
* Group related edits into coherent commits (do not create a separate commit for every single tiny line edit), and verify builds/tests pass before committing.
