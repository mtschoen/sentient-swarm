# Agent instructions

## Global constraints (binding)

- Plain JavaScript ES modules and WGSL. No TypeScript. No runtime dependencies. Vite and Playwright are dev dependencies only.
- Shaders are loaded with `fetch(new URL('./shaders/<name>.wgsl', import.meta.url))` so the page also runs from any static server without Vite.
- Full-word identifiers (`maximum`, not `max`; `position`, not `pos`) in JavaScript. WGSL may use `vec2f` style built-in names but user identifiers follow the same rule.
- No em-dashes (U+2014) anywhere, including comments and docs.
- Every source file under about 500 lines, or carrying a one-line note at the top saying why.
- No hard-coded machine paths. No wall-clock assertions in tests; inject time.
- Mobile WebGPU limits are designed for: at most 8 storage buffers bound per shader stage; agent data interleaved in 16-byte aligned structs with no `vec3` in storage layouts; `@workgroup_size` at most 256; workgroup memory at most 16 KB; timestamp queries optional.
- Neighbor contributions are averaged, never summed. Per-agent fine-pass neighbor sampling is capped at `MAXIMUM_NEIGHBOR_SAMPLES = 32`.
- The world is 32 by 18 world units, two views wide and high (`WORLD_WIDTH`, `WORLD_HEIGHT` in `src/sim/world.js`), with 5 species and a 128 by 72 coarse field. The simulation never reads the camera or view; the playable bounds are the whole world at every aspect. Camera, zoom and species details: `docs/world-and-camera.md`.
- Commit after every task with a message in the imperative.

## Reference docs

Read the one that matches the task; each describes the current behavior and its constants.

- `docs/world-and-camera.md` - world size, view, follow camera, solo zoom, species shares, coarse field.
- `docs/player-swarm.md` - player swarm, contact, fire log, bee motion, rail gunners.
- `docs/coop.md` - two-seat co-op (stage 1).
- `docs/versus-and-hives.md` - versus (stage 2) and hives (stage 3).
- `docs/online.md` - WebRTC split-authority online play (stage 4).
- `docs/frame-order.md` - GPU pass order, `Game.update` step order, pause, loading, watch mode, capacity swaps.
- `docs/file-map.md` - what lives in each `src/` and `tests/` directory.
- `docs/web-game-pipeline.md` - the CI and Pages pipeline shared with the other web game repositories: this repository holds the canonical copy, so edit the shared files here, configure through `.github/web-game.json`, and run `node --test ".github/tests/*.node-test.mjs"` for its tests.

## Commands

- `npm run dev`: dev server on 127.0.0.1:5174 (strictPort).
- `npm run build`: static build into `dist/`, base taken from `PAGES_BASE` (default `/`).
- `npm test`: CPU logic tests via node:test.
- `npm run smoke`: Playwright browser smoke test.
- `npm run coverage`: `node --test` with Node's built-in coverage over `src/**/*.js` (no dependency), failing under the line and function floors in `package.json` (92 and 86); `src/sim/grid.js` and `src/render/render-shaders.js` are excluded by exact path (GPU-only modules; `tests/coverage.test.js` rejects wildcards and stale paths).
- `npm run check:gpu`: `tests/browser/gpu-checks.mjs` runs the small GPU page checks in sequence (`webgpu-probe`, `grid`, `player`, `simulation`, `projectiles`, `bloom`); exit 2 means the probe found no adapter. `WEBGPU_ADAPTER=fallback` forces the software adapter (test side only, never the default). CI: the shared `.github/workflows/web-game.yml` runs `npm test`, `npm run coverage`, `npm run build`, the pipeline tests and the template drift check on every push and pull request; `check.yml` runs the blocking software-GPU `npm run check:gpu` job; `browser.yml` runs the browser suite on a self-hosted GPU runner (main pushes and manual dispatch only); `tests/workflows.test.js` checks this repository's own workflow files by fixed spelling. Gitea, where pull requests are merged, runs only `.gitea/workflows/`: copies of `web-game.yml` and `check.yml` whose jobs must stay byte-identical to the GitHub ones (tests enforce it, so edit both), and `github-sync.yml`, which fast-forwards GitHub main daily.

## Audio and probe rules

- Audio: notes are scheduled at least 100 ms ahead against `AudioContext.currentTime` through `StepSequencer` (lookahead 0.1 s, a timer only advances the schedule); never `setTimeout`-driven notes. The gesture that starts the run is the single unlock (`audio.unlock()` inside the event handler; a gamepad press is not an activation). Music tempo is 124 to 134 bpm, changed on bar starts only. Tests fake the audio context and inject time.
- Probe contract: the frame-time probe (`FrameTimeProbe` through `QualityController`) runs during Playing only and never during beam time or the `BEAM_TIME_PROBE_GRACE_SECONDS` (4, game time, `Game.probeGraceSeconds`, cleared by `cancelBeamTime`) after it (`Game.acceptsProbeFrames`, so the surge and its surplus crowd cannot step a preset down), target 10 ms, at most one step per 3 s; it steps down particles, then bloom, then capacity (a preset down). `?probe=off` or `?capacity=` disables it; every browser check passes `probe=off`. Presets change counts and budgets only, never gameplay.
