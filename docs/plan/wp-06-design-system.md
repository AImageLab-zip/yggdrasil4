# WP-06 · Design system core

- **Status:** todo
- **Phase:** 0 — Foundations
- **Depends on:** WP-00
- **Spec:** §12 (accessibility and languages), §17 (brand and design system); `docs/architecture.md` §10

## Goal

`packages/ui` (`@yggdrasil/ui`): tokens, typography and a core set of accessible React Aria components that every screen builds on.

## Scope

- **Brand assets:**
  - Read the brand board with the Artifact tool (`action: read`, `https://claude.ai/artifact/2jktuitkV5ho3K2dz6FUUk`).
  - Commit `docs/brand/logo.svg`, `docs/brand/lockup.svg` and `docs/brand/notes.md` (palette, type, component cues).
  - If the artifact cannot be read, draw the logo from the §17 description (a node-graph tree on a 24-unit grid) and say so in the handoff notes.
- **Tokens** (`src/tokens.css`):
  - ash, the bark neutrals, the `bark-950` viewer surface, `guide-amber`, the status colours;
  - the 12-colour label palette;
  - spacing (4 px grid), radii (4 px controls, 8 px panels), the type scale (12/14/16/20/24/32).
  - Light and dark themes, using `prefers-color-scheme` plus a `data-theme` override.
- **Tailwind v4:** an `@theme` mapping onto the variables, exported as the CSS entry the web app imports.
- **Fonts:** IBM Plex Sans and IBM Plex Mono, self-hosted via `@fontsource`. No external font requests.
- **Components** (React Aria Components wrappers, styled with Tailwind):
  - Button, IconButton, TextField, Checkbox;
  - Dialog/Modal, Menu, Select, Tabs, Toast;
  - Badge, Kbd, ProgressBar;
  - Logo and Lockup ("Yggdrasil by AImageLab").
  - Table, Tree, Slider, ToggleButtonGroup, Toolbar, ComboBox, Popover, Tooltip, Meter, EmptyState and GuideHighlight are added later, by the first WP that needs each one.
- **Density:** compact by default, plus a comfortable mode via `data-density`.
- **Focus and guides:** the focus ring uses `guide-amber` (§17: focus ring and walkthrough highlight only). Components pass a `data-guide` prop through.
- **Gallery:** `pnpm --filter @yggdrasil/ui dev` serves a gallery of every component in both themes.
- **Tests:** render tests plus axe checks for every component, and keyboard tests for Menu, Select and Dialog.

## Out of scope

The app shell (WP-07), viewer components, and Storybook.

## Design notes

- **Layout:** logical CSS properties only (RTL-ready). 1 px borders. No shadows except on floating overlays.
- **Icons:** Lucide (`lucide-react`).
- **Variants** are exposed as props, not ad-hoc class strings. `className` is merged last.
- **Voice:** labels are short, literal and technical. The components themselves contain no hard-coded user-facing text.

## Acceptance

- `pnpm --filter @yggdrasil/ui test` passes, with zero axe violations.
- The gallery runs in both light and dark themes.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
