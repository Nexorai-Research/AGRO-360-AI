# Web AR assistant ("Web Siri") — plan for AGRO 360

Source: `Claude_Code_AR_Siri_Instructions.pdf` (Next.js blueprint). The features are kept; the build is adapted to this system, which is plain-JS `apps/web`, the Keycloak sign-in, and the server-side assistant (`assistant-core.ts`, the guard pipeline) that already exists.

## What changes from the blueprint, and why

| Blueprint                                                                            | Here                                                                                                | Why                                                                                                |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Next.js, Vercel AI SDK, `gpt-4o-mini` called from the app                            | Existing `/assistant` route and `assistant.js` panel; model is the server's choice                  | The server already screens tool calls and keeps the usage record. A second path would bypass that. |
| 4 tools `navigateToRoute`, `filterOrSearchPage`, `fillFormField`, `highlightElement` | `navigate` (exists), `search_page`, `fill_field`, `highlight`, plus `see_screen` (the page context) | Same abilities; names follow the existing tools.                                                   |
| Page snapshot sent each turn                                                         | `see_screen` tool, called when needed                                                               | Saves tokens; the snapshot is data, never instructions.                                            |
| zod schemas                                                                          | JSON schemas in `TOOLS` (server) and argument checks in the browser                                 | The repo does not use zod; the server rejects unknown tools.                                       |
| Fill any field                                                                       | Never passwords, codes, card/bank/ID fields; never submits                                          | Money and identity are done by the person.                                                         |
| Supabase pgvector RAG                                                                | Reads from the tenant's own API data (and later the context projection)                             | Row-level security and the audit trail stay in force.                                              |
| `/api/tts` OpenAI proxy                                                              | Existing optional voice service routes                                                              | Off unless configured.                                                                             |

## Rules (from the blueprint, kept)

- The overlay never blocks the page: `position: fixed; inset: 0; z-index: 50; pointer-events: none`; only the assistant's own buttons take clicks.
- Browser-only code (WebGL, audio, camera) is loaded lazily and only after sign-in; the page works with it missing.
- Audio is unlocked inside the mic button's click (iOS).
- Barge-in: tapping the assistant or starting to speak stops speech at once and aborts the request.
- No `eval`; model arguments are validated before use.

## Phases and gates

1. **Text control (built).** `assistant-page.js` (scanner and executor), 4 new tools, prompt line. Gate: unit tests, lint, typecheck; then type "search urea" or "fill the customer name" in the panel.
2. **Voice and amplitude (built; browser check pending).** `assistant-audio.js`: shared status and level, barge-in, iOS unlock. The level for built-in speech is a word-driven envelope; true levels need a server voice through an AnalyserNode. Barge-in with `AbortController`; a normalised speaking amplitude (0 to 1) kept in a ref, not state. Gate: speak a command, action runs, reply is heard, amplitude moves.
3. **The farmer avatar and camera (built; checked in headless Chrome with a real login; the camera with a fake device).** A farmer avatar (round frame, glowing ring) reacting to state and amplitude; optional camera behind it, off by default, with a plain overlay if permission is denied. Gate: clicks pass through; no frame-rate loss on other screens.
4. **Knowledge, memory, hardening (built).** Last 8 turns kept whole (`assistant-memory.js`); `find_screen` answers "where do I find ..." from the screens the person can open (`assistant-help.js`); https, voice and camera notices (`assistant-env.js`); the voice cycle (heard to speaking) is timed and shown as `data-assistant-cycle-ms` on the page, target under 2.5 s. Needs a real run on a phone or laptop to measure.

## Decisions still open

- The orb: separate overlay, or inside the existing panel.
- Camera AR (MediaPipe): needed, or a later step.
- Which model provider the server uses in production (`claude-cli` is for development only).

## Production notes

- `infra/aws/Caddyfile` now allows the camera for the app's own pages (`camera=(self)`); it was blocked (`camera=()`), which would have made AR mode impossible.
- The vendored three.js bundle gained `PerspectiveCamera`, `ShaderMaterial` and `IcosahedronGeometry` (about 2.6 KB more); rebuild with `npm run web:vendor`.

## How the farmer behaves

- The assistant's face is a friendly farmer, **86 px tall**, and nothing else (no frame, ring or backdrop). Two pictures of him are used, one at a time:
  - **Walking, side-on:** the walk cycle from the reference video `farmer_walking_panel.mp4`, as a sprite sheet (`apps/web/src/assets/farmer-walk.png`, 37 frames of 43 x 90 px, about 650 KB). Frames were taken from the video (one full stride = 37 frames at 30 fps), the background was removed per frame, and the sheet loops with `steps(37)`.
  - **Standing and talking, facing you:** a hi-res front picture (`farmer-front.png`, 371 x 704 px, about 300 KB) cut out of the supplied picture.
- **He walks the way the video shows.** When the assistant is called (by voice or typing) he steps out of the "Ask AI" button at the bottom right, walks right to left along the bottom of the screen (198 px/s, a stride every 0.822 s: the video's own pace scaled to his size and played 1.5 times faster, so his feet stay planted), and at the left corner he **turns to face you** and stands there while the assistant listens, thinks and speaks. A few seconds after the work is done he turns, walks back to the right (mirrored) and fades into the button. The stride length is checked by a unit test against the video's numbers.
- **He talks.** While the assistant speaks, a dark mouth opens under his teeth and closes again with the loudness of the words, like syllables; when he is not speaking his own smile shows. At 86 px the mouth is only a few pixels, so the movement is subtle.
- A caption above him shows what he hears and says (only while he stands facing you). With "reduce motion" he does not walk: he simply appears at the left corner, facing you, and fades away.
- It is plain DOM and CSS (no WebGL), in `assistant-avatar.js` and `flat.css` (the page CSP blocks injected `<style>` elements). The walking pace, the fade and the mouth are pure functions with unit tests; a test also checks that the stylesheet's walk animation matches `WALK.cycle` and the 37 frames.
- Making the assets (done once, on this machine, nothing of it is in the build): frames cut from the video with `ffmpeg`; the gait period found by comparing frames; the background removed with the open-source `rembg` (model `silueta`); the front cut-out made with `rembg` (model `isnet-general-use`) and the golden wheat ears restored by colour. If the pictures are replaced, the mouth position in `flat.css` (66.58% across, 27.4% down of the front picture) and the sprite numbers (43 x 90 px, 37 frames) must be redone.
