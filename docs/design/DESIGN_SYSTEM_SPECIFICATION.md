# Design system specification

Describes the design system as it exists in the repository plus the additions made on 2026-11-24. Nothing here replaces the existing layers: `styles.css` (tokens and components), `flat.css` (flat-design rules, loaded last), `landing.css` (public page).

## 1. Principles

1. **Flat.** Solid fills, 1 px outlines, no blur, no shadow, no gradient as decoration (enforced by `flat.css`, which also removes `box-shadow`, `text-shadow` and `backdrop-filter` everywhere with `!important`). Photographs are the only rich surface; words over photographs sit on a solid panel or a uniform tint.
2. **One set of tokens.** Colour, radius, spacing, type, motion come from `:root` in `styles.css`; the dark theme redefines the same names under `:root[data-theme='dark']`.
3. **Motion has a purpose.** Entrance fades, press / hover feedback, progress. Everything stops under `prefers-reduced-motion: reduce`.
4. **Words stay one text node.** The 23-language layer translates by exact text, so a sentence is never split across child elements.
5. **Strict CSP.** No inline style or script, no CDN, no web fonts from another origin. Dynamic values go through `element.style.setProperty` or the `translate` / `transform` properties.

## 2. Tokens (existing, `styles.css :root`)

- Palette: `--brand #1b7a45`, `--brand-2 #0e8f7a`, `--brand-ink`, `--brand-soft`, `--ink`, `--muted`, `--danger`, `--warn`, `--ok`, `--info`.
- Surfaces: `--bg`, `--glass`, `--glass-strong`, `--glass-solid`, `--glass-border`, `--line`, `--line-strong`, `--hover`, `--field`, `--panel`. `--shadow`, `--shadow-lg`, `--inner`, `--blur` exist but `flat.css` sets them to `none`.
- Shape and rhythm: `--radius 12px` (flat layer 10 px), `--radius-lg 18px` (flat layer 14 px), `--radius-pill`, `--space 16px`.
- Type: `--font` = system UI stack (Segoe UI Variable, Roboto, ...). No custom font file is loaded (CSP and offline use). Hierarchy by size, weight and tracking.
- Motion: `--ease: cubic-bezier(0.2, 0.7, 0.2, 1)`; **added** `--dur-fast 0.12s`, `--dur-base 0.2s`, `--dur-slow 0.35s`.

## 3. Landing page rules (`landing.css`)

The landing page has its own palette because it is a marketing surface that must look right in both themes.

| Token             | Dark                    | Light                                      |
| ----------------- | ----------------------- | ------------------------------------------ |
| `--bg`            | `#06130c`               | `#f3f7ef`                                  |
| `--bg-2`          | `#0b2016`               | `#e7efe1`                                  |
| `--ink`           | `#eaf3ec`               | `#11281b`                                  |
| `--ink-2`         | `#9db4a4`               | `#4a6254`                                  |
| `--line`          | `rgba(190,255,210,.12)` | `rgba(17,60,36,.16)`                       |
| `--lime` (accent) | `#d9f26b`               | `#d9f26b` (text accent `#35630f` on light) |

Photographic bands (hero, module cards, "a day in your shop", closing section, tour frame) keep a dark base and light words in **both** themes so text over pictures stays clear (`.sc, .lp-mod, .lp-daysec, .lp-final, .lp-frame` re-declare `--ink`, `--ink-2`, `--line`, and the hero and day bands pin `--bg` dark).

- Section rhythm: 110 px vertical padding on every section; one heading size (`clamp(2rem, 4.6vw, 3.4rem)`, weight 700); tags 0.72 rem mono, tracked 0.12 em.
- Cards: radius 22 px, 1 px outline, solid fill. Module card = photograph + solid text panel + hard-edged colour reveal.
- Header controls: all 42 px high.
- Focus: `2px solid var(--lime)` outline, 3 px offset (dark green on light surfaces).
- Press / hover: pills lift 2 px and press to 0.97; the arrow in a pill nudges 4 px; nav links underline; cards and chips take a lime border.

## 4. Motion language

| Use                     | Duration                         | Easing            |
| ----------------------- | -------------------------------- | ----------------- |
| Hover, press, colour    | `--dur-fast` to `--dur-base`     | `ease` / `--ease` |
| Reveal on scroll        | 0.6 to 0.8 s                     | `--ease`          |
| Page entrance (landing) | 0.7 s opacity                    | `ease`            |
| Scroll glide            | exponential, rate 7.5 per second | n/a               |

Properties animated: `transform`, `opacity`, `translate`, one `mask-image` radius through `@property --r`. Nothing animates layout.

Parallax (`apps/web/src/parallax.js`): elements opt in with `data-px="k"` (drift of k x screen height around the middle of the screen, k from 0.03 to 0.15, positive = slower than the page), `data-px-top="k"` (k x distance scrolled; with `data-px-fade` the element also fades over the first 80 % of a screen) or by being the shared `.page-head`. Only `translate` and `opacity` are written. Rules: never on data tables, forms or inputs; module cards share one k so neighbouring rows keep their gap; phones get half the distance; nothing runs under reduced motion.

## 5. Responsive rules

- Containers: `.lp-wrap` = `min(1200px, 100% - 40px)`.
- Landing breakpoints in use: 980 px (hero grid and module grid collapse), 700 px (hero copy size), plus fluid `clamp()` type. **Recommended set for the whole app: 760 / 1100 px** (the two most used values of the nine now in `styles.css`); migration is per screen and not done.
- Touch: wheel interception and pointer-lean are off for `(pointer: coarse)`; card colour reveal runs on touch.

## 6. Dark mode

Designed, not inverted: separate palettes above; photographs keep their own brightness; light mode darkens only accent text. Verified on the landing page only (`DESIGN_QA_REPORT.md`). App screens inherit `styles.css` dark tokens and have not been re-validated.

## 7. Media

- Hero film: 1280 px wide MP4 (a rice-field clip, 12 MB, re-encoded from a 51 MB 2560 px original with the Windows media transcoder), muted, looping, plays only while on screen and is paused under reduced motion (the first frame shows; there is no separate poster image).
- Closing film: loads and plays only near the viewport.
- Card film (customers): plays on hover / touch only.
- Photographs: 3840 px wide JPEG (2400 px for the two portrait shots), lazy-loaded below the fold.
- Service worker: images, scripts and styles stale-while-revalidate; video bypasses the cache (range requests).
