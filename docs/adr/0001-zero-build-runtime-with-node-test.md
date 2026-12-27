# Zero-build browser runtime with zero-dependency Node test harness

`vj-003-scyphozoa` stays a zero-build browser application (plain JS/GLSL scripts loaded directly from `index.html`, runnable via a static server or GitHub Pages without bundling or transpilation) while adding a dev-only, zero-dependency `node --test` harness for pure logic modules (`hands.js`, `ride.js`, `lesson.js`, audio scheduling, and state transitions).

## Considered Options

- **Introduce Vite / TypeScript bundler**: stronger static typing and native ESM test tooling, but adds a build step, `node_modules`, and breaks direct static serving from source.
- **No automated tests (manual browser verification only)**: preserves simplicity, but makes gesture conditioning, hysteresis, and audio-state bug fixes fragile to regressions.
- **Zero-build runtime + zero-dependency `node --test` (chosen)**: preserves direct static/GitHub Pages deployment while enabling fast, deterministic `/tdd` regression tests at clean module seams (e.g., UMD/global dual-export or pure helper exports).

## Consequences

- Runtime scripts in `vj-003-scyphozoa/` must remain valid plain browser JS without bundler-only syntax; modules tested under Node expose their pure APIs via a minimal `module.exports` guard alongside `window.*`.
- WebGL shaders and live MediaPipe/Web Audio integration continue to require browser verification alongside Node unit tests.
