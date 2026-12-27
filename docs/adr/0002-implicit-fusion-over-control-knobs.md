# Implicit feature fusion over new UI control knobs

New expressive sound and visual capabilities in `vj-003-scyphozoa` are fused implicitly into existing **Species**, **Reading**, gesture, and input paths rather than exposed as independent switches or sliders. We willingly trade away per-parameter independence to preserve the instrument's restrained scientific-plate aesthetic and minimal bare-hand control surface.

## Concrete Commitments

- **Species** defines both visual morphology and sonic character (no separate sound-preset selector).
- `Positive` print mode applies subtle, **Species**-bound dark-field tinting while `Negative` stays pure monochrome (no palette picker).
- `Load track` and `Line in` route external audio through the shared dub-FX bus automatically when active (no separate FX toggle).
- Unused single-hand axes (`x`, `y`, proximity, flick velocity) add subtle stereo pan, room depth, resonance, accents, parallax tilt, and Metal ripples without adding a `Spatial` mode toggle.
- The only new mode button permitted in this milestone is the eighth **Reading** (`Polar`).
- Multi-track DJ workflows (dual decks, auto-BPM sync, left/right deck hand-height gestures) are explicitly excluded from `vj-003-scyphozoa` and belong to a separate study (e.g., `vj-005`).

## Considered Options

- **Expose modular controls (voice selector, color palette, Spatial toggle, external FX toggle)**: maximizes user configurability, but bloats the two-row panel (especially on narrow viewports) and turns a focused physical instrument into a generic effects rack.
- **Implicit fusion into existing modes (chosen)**: keeps muscle memory and visual minimalism intact while making every **Species** and gesture noticeably richer.
