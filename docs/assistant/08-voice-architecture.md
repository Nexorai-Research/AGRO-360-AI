> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 08 Voice Architecture

## 1. Verified today

| Stage                   | Implementation                                                                                                                                 | Evidence                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Capture and STT         | Browser Web Speech API (`SpeechRecognition`), language tags from `SPEECH_TAG`; only the recognised **text** is used; no audio recorded or sent | `voice-capture.js`, `assistant.js`    |
| Understanding           | same text turn as typing; separate pure parser for billing speech (Hindi/Marathi/English/Hinglish number words, Latin and Devanagari)          | `voice.ts`, `POST /ai/voice/parse`    |
| TTS                     | Browser `speechSynthesis`, `₹` read as "rupees"                                                                                                | `assistant.js:139`                    |
| Level for avatar        | word-driven envelope, because built-in speech cannot be tapped for real levels                                                                 | `assistant-audio.js`                  |
| Barge-in                | tap or speech stops TTS and aborts the request via `AbortController`                                                                           | `web-ar-assistant.md`                 |
| iOS                     | audio unlocked inside the mic button's tap                                                                                                     | `assistant-audio.js`                  |
| Environment checks      | https, mic/camera notices                                                                                                                      | `assistant-env.js`                    |
| Latency instrumentation | `data-assistant-cycle-ms` (heard to speaking), target < 2.5 s, **no recorded measurement**                                                     | `web-ar-assistant.md`                 |
| Fallback                | no speech support: type; no key: rule-based NLU                                                                                                | `speechSupported`, `assistant-nlu.js` |

## 2. Limits of the current design

1. Web Speech recognition in Chrome sends audio to the browser vendor's service, so "no audio leaves the device" is true for **this server**, not for the user. Needs disclosure in the privacy text **[U]**.
2. Accuracy for Marathi/Hinglish business vocabulary (product names, quantities) is unmeasured; Firefox lacks `SpeechRecognition`; iOS Safari support varies.
3. Voice quality and available Indian-language voices depend on the device.
4. The reply is spoken only after the whole text arrives, unless sentence-level speaking is implemented in `assistant.js` **[U]** (not checked).
5. No wake word; capture is tap-to-talk.

## 3. Target pipeline **[P]**

```
mic -> (VAD) -> STT port -> transcript (+confidence)
   -> low confidence or money/quantity/name present? -> read back and confirm before any tool
   -> text turn (same path as typing) -> streamed text
   -> sentence splitter -> TTS port -> audio queue -> speaker  (barge-in clears queue and aborts request)
```

Ports (browser side), each with a null/mock implementation:

| Port  | Default           | Optional upgrade                                                                                                |
| ----- | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `Stt` | Web Speech API    | server `POST /assistant/voice/transcribe` to a vendor model                                                     |
| `Tts` | `speechSynthesis` | server `POST /assistant/voice/speak` returning audio, which also gives true amplitude through an `AnalyserNode` |
| `Vad` | none (tap)        | simple energy VAD for hands-free                                                                                |

## 4. Rules

1. **Voice never lowers a safety bar.** Any write goes through the same confirm card/approval token; the card is shown and read aloud, and **a spoken "yes" is not accepted for T2/T3** actions in the first release; a tap is required **[P, owner decision R-09]**.
2. Numbers, names and amounts heard are echoed back before use; `qtyAssumed` style flags (existing in `voice.ts`) generalise to all voice-derived arguments.
3. Voice text is treated like typed text for injection purposes: untrusted.
4. No audio is stored by the server. If a server voice port is adopted, only duration, size, language and outcome are logged; the vendor's retention terms must be zero-retention or accepted by the owner (R-04).
5. Latency budget (proposal, to be validated): endpointing 300 ms, STT final 400 ms, model first token 800 ms, first TTS audio 500 ms, total < 2.5 s at p50 on a 4G device.
6. Accessibility: captions of both sides (exists for the avatar), reduce-motion respected (exists), keyboard operation of the mic button **[U]**.
7. Offline: STT and TTS unavailable offline; show typed fallback and the rule-based mode.

## 5. Tests

Unit: pure functions (`voice.ts`, envelope, walk pace) exist **[V]**. New: port contract tests with a scripted fake STT/TTS, barge-in sequence test (abort called, queue cleared), confirm-before-write test for voice-sourced arguments. Manual device matrix (Android Chrome, iOS Safari, desktop Chrome/Edge) with recorded cycle times is required before the voice phase is accepted; it cannot be automated meaningfully.
