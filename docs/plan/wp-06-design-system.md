# WP-06 · Design system core

- **Status:** done-with-followups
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

- **Brand board unreadable.**
  - The Artifact read of the brand board returned "artifact not found / not shared", so the logo and lockup are drawn from the §17 text.
  - Assets: `docs/brand/logo.svg`, `docs/brand/lockup.svg` and `docs/brand/notes.md` (geometry, palette, type, component cues).
  - **Follow-up:** reconcile them with the board once it is shared. `Logo.tsx` and `logo.svg` hold the same paths; change both together.
- **What exists:** `packages/ui` (`@yggdrasil/ui`). Like other packages it has no build step: `.` resolves to `src/index.ts` and `./styles.css` to `src/styles.css`.
  - `src/tokens.css` holds the raw `--ygg-*` variables.
    - Each colour is declared once with `light-dark(light, dark)`. `color-scheme` follows `prefers-color-scheme`, and `data-theme="light|dark"` overrides it on **any subtree** (the viewer can force dark).
    - Contents: ash and bark scales, the `bark-950` canvas, semantic aliases (`surface`, `canvas`, `subtle`, `line`, `line-strong`, `fg`, `fg-muted`, `on-fill`), `guide-amber` plus the `focus-core` ring core, status colours with text-safe `-fg` steps, `label-1`…`label-12`, radii, the overlay shadow, the type scale, and the density variables (`data-density="comfortable"`).
  - `src/styles.css` is **the CSS entry apps import**.
    - It contains `@import "tailwindcss"`, the tokens, the fonts, `@source "."`, and an `@theme inline` mapping.
    - The mapping **drops Tailwind's default colours, radii, shadows and text sizes**, so only token utilities exist: `bg-surface`, `text-fg-muted`, `border-line-strong`, `bg-ash-600`, `text-on-fill`, `bg-ok/10`, `text-error-fg`, `bg-label-3`, `rounded-control` and `rounded-panel`, `shadow-overlay`, `h-control`, `px-control-x`, `text-xs`…`text-2xl` (12…32 px) and `animate-indeterminate`.
    - The `focus-ring` utility is the amber ring around a dark core; components apply it with `data-focus-visible:focus-ring`.
  - `src/fonts.css` self-hosts IBM Plex Sans 400/500/600 and IBM Plex Mono 400 via `@fontsource`.
  - Components in `src/components/`:
    - `Button` (variants `primary`, `secondary`, `ghost`, `danger`) and `IconButton` (required `label`, a Lucide `icon`);
    - `TextField` (`label`, `description`, `errorMessage`, `mono`) and `Checkbox` (supports indeterminate);
    - `Modal` + `Dialog` (`title`, children may be `({close}) => …`) and `DialogTrigger`;
    - `MenuTrigger` / `Menu` / `MenuItem` (`danger`) and `Select` / `SelectItem`;
    - `Tabs` / `TabList` / `Tab` / `TabPanel`;
    - `ToastQueue` + `ToastRegion` (content `{title, description?, tone?}`);
    - `Badge` (tones `neutral`, `ash`, `ok`, `warn`, `error`, `info`), `Kbd`, `ProgressBar` (`label`, `showValue`, indeterminate);
    - `Logo` (`size`, optional `title`) and `Lockup` (`size` `sm`/`md`/`lg`).
  - Shared conventions:
    - Every component spreads `data-guide` onto its root (`GuideProps`).
    - `className` is merged last through `cn()`, which is tailwind-merge extended with the token scales.
    - Shared class strings live in `components/fields.ts`; `buttonClasses()` is exported from `Button.tsx`.
  - Tests in `packages/ui/tests/`:
    - `components.test.tsx`: render, behaviour, `data-guide` pass-through and axe on `document.body` (so portalled overlays are included; only `region` is disabled).
    - `keyboard.test.tsx`: Menu, Select and Dialog (open, arrow keys, Enter, Escape, Tab trap, focus restore).
    - `tokens.test.ts`: parses `tokens.css` and checks WCAG AA contrast for every text and boundary pair the components use, in both themes. jsdom cannot compute contrast, so this replaces axe's `color-contrast` rule.
- **Commands:**
  - `pnpm --filter @yggdrasil/ui dev` serves the gallery on http://127.0.0.1:5174 with light and dark side by side and a density toggle.
  - `pnpm --filter @yggdrasil/ui test` runs the tests.
- **Wiring into the web app (WP-07):**
  - Add `@tailwindcss/vite` to `apps/web/vite.config.ts` and import `@yggdrasil/ui/styles.css` once.
  - Set `data-theme` and `data-density` on `<html>` only if the user overrides them.
  - Use `ToastQueue` as one app-wide instance, with `<ToastRegion queue={…} />` in the shell.
- **Deviations and decisions:**
  - Status hues: the base hues from §17 fall below 4.5:1 as text on light surfaces. Badges, toasts and field errors therefore use darker `*-fg` steps (lighter steps in dark), and the danger button fills with `error-fg`. The base hues remain for borders, tints and icons.
  - Focus ring: amber alone is about 2:1 on light surfaces, so the ring is 2 px amber around a 1 px near-black core (≥3:1 on every surface, in both themes). It is still amber, as §17 requires.
  - `Kbd` is a plain `<kbd>`: RAC's `Keyboard` adds nothing and does not export its props type.
  - `Lockup` text is fixed ("Yggdrasil" / "by AImageLab"): it is a brand mark, not catalog copy. The other components contain no user-facing text; the Toast close button takes its accessible name from React Aria's own localized strings.
  - Dependency versions: `lucide-react` is pinned at 1.49.0 because 1.51.0 was younger than pnpm's minimum release age. pnpm would have added a `minimumReleaseAgeExclude` entry; I removed it rather than weaken the policy.
  - `biome.json` enables `css.parser.tailwindDirectives`.
- **Gotchas:**
  - Production builds (Lightning CSS) polyfill `light-dark()` with `--lightningcss-light/dark` variables that resolve **where a custom property is declared**. That is why `tokens.css` declares the tokens on `:root, [data-theme]` and the base layer re-applies `color` on `[data-theme]`.
    - Verified in headless Chromium against both `vite` dev and a `vite build` + preview: the dark half of the gallery resolves the dark values in both.
    - Don't move the tokens back to `:root` only.
  - React Aria restores focus on the next frame after an overlay closes. Use `waitFor` in tests.
  - `onAction` and similar callbacks receive extra trailing arguments; assert on `mock.calls[0][0]`.
  - Toast is `UNSTABLE_*` in react-aria-components 1.21; `Toast.tsx` is the only place that imports it.
  - Local headless Chrome needs `--no-sandbox` on this machine (AppArmor blocks user namespaces); Playwright passes it by default. The Claude-in-Chrome extension was not connected during this session.
- **Follow-ups:**
  - Reconcile `docs/brand/` with the brand board once it is shared.
  - The components listed as "added later" (Table, Tree, Slider, ToggleButtonGroup, Toolbar, ComboBox, Popover, Tooltip, Meter, EmptyState, GuideHighlight) are still to do, each in the first WP that needs it. Reuse `overlayClasses` and `buttonClasses`.
