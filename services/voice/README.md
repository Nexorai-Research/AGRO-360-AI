# services/voice

Optional self-hosted speech service for the AI assistant. **Off by default**: the API only uses it when `VOICE_SERVICE_URL` is set. Without it nothing changes and the web app keeps using the browser's own voice.

| Endpoint                        | In                                                                                   | Out                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `POST /stt?lang=hi\|mr\|en\|ja` | 16 kHz mono 16-bit WAV (`audio/wav`) or raw PCM (`audio/pcm`), at most 30 s and 2 MB | `{ "text", "lang", "engine", "audioSeconds" }`           |
| `POST /tts`                     | `{ "text" (at most 600 characters), "lang" }`                                        | `audio/wav`                                              |
| `GET /health`                   | -                                                                                    | which languages are installed (no model is loaded by it) |

Errors are JSON `{ "error": { "code", "message" } }`: `501 MODEL_NOT_INSTALLED` (engine, package or voice missing), `503 MODEL_NOT_AUTHORISED` (gated model, no Hugging Face login), `503 MODEL_LOAD_FAILED`, `503 BUSY`, `400/413/415` for a bad request. Models load lazily on first use. One inference runs at a time (small CPU).

## Engines and licences

| Job          | Engine                                                                   | Licence                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| STT en, ja   | faster-whisper (`small`, int8; `VOICE_WHISPER_MODEL` to change)          | MIT (code); Whisper weights MIT                                                                                                                    |
| STT hi, mr   | AI4Bharat IndicConformer (`ai4bharat/indic-conformer-600m-multilingual`) | MIT, but the files are **gated** on Hugging Face (needs the owner's login). Not installed here.                                                    |
| TTS          | Piper (`piper-tts` 1.x)                                                  | **GPL-3.0-or-later** (embeds espeak-ng). It runs as this separate process behind HTTP and is never linked into the API; keep it that way.          |
| TTS voice en | `en_US-lessac-medium`                                                    | Lessac Blizzard 2013 licence (check its terms for your use)                                                                                        |
| TTS voice hi | `hi_IN-pratham-medium`                                                   | CC BY-NC-SA 4.0 (**non-commercial**): fine for a trial, not for a paid product. Check the other Hindi voices (`priyamvada`, `rohan`) the same way. |
| TTS ja, mr   | `ja_JP-hi_fi_captain`, `mr_IN-google` exist in `rhasspy/piper-voices`    | Not installed: check each MODEL_CARD licence first. Marathi falls back to the browser voice (the service answers 501).                             |

Always read the `MODEL_CARD` next to a voice before shipping it.

## Install (Windows, everything on D:, nothing on C:)

```powershell
$env:PIP_CACHE_DIR = "D:\Dev\pip-cache"; $env:TMP = "D:\Dev\tmp"; $env:TEMP = "D:\Dev\tmp"; $env:HF_HOME = "D:\Dev\models\hf"
python -m venv D:\Dev\voice-venv
D:\Dev\voice-venv\Scripts\python.exe -m pip install -r services/voice/requirements.txt -r services/voice/requirements-engines.txt

# Piper voices (no login needed), one folder: <stem>.onnx and <stem>.onnx.json
New-Item -ItemType Directory -Force D:\Dev\models\piper | Out-Null
cd D:\Dev\models\piper
$b = "https://huggingface.co/rhasspy/piper-voices/resolve/main"
foreach ($v in "en/en_US/lessac/medium/en_US-lessac-medium", "hi/hi_IN/pratham/medium/hi_IN-pratham-medium") { foreach ($e in "onnx", "onnx.json") { curl.exe -L -O "$b/$v.$e" } }
```

The Whisper weights (about 480 MB for `small`) download into `HF_HOME` on the first `/stt` call, so the first request is slow.

## Run

```powershell
$env:HF_HOME = "D:\Dev\models\hf"
$env:VOICE_MODELS_DIR = "D:\Dev\models"                 # Piper voices are read from <this>\piper
$env:VOICE_PIPER_EN = "en_US-lessac-medium"             # file stem per language (default: the language code)
$env:VOICE_PIPER_HI = "hi_IN-pratham-medium"
$env:VOICE_STT_HI = "whisper"                           # until IndicConformer is installed (default: indic). Hindi with Whisper small is poor.
$env:VOICE_SERVICE_TOKEN = "choose-a-long-random-value" # optional shared secret; the API sends it as a bearer token
cd services/voice
D:\Dev\voice-venv\Scripts\python.exe -m uvicorn voice_service.main:app --host 127.0.0.1 --port 8765
```

Then start the API with `VOICE_SERVICE_URL=http://127.0.0.1:8765` (and the same `VOICE_SERVICE_TOKEN`). The API only accepts localhost and private-network addresses; a host name must be listed in `VOICE_SERVICE_ALLOW_HOSTS`. Keep the service bound to `127.0.0.1` or a private network: it has no user sign-in of its own, the API in front of it does that.

## Hindi and Marathi with IndicConformer (owner steps)

1. Sign in at huggingface.co, open `ai4bharat/indic-conformer-600m-multilingual` and accept the terms.
2. `D:\Dev\voice-venv\Scripts\python.exe -m pip install torch transformers` (large; keep the pip cache on D:), then `D:\Dev\voice-venv\Scripts\hf.exe auth login` (or set `HF_TOKEN` on the server).
3. Remove `VOICE_STT_HI` / `VOICE_STT_MR` so the default (`indic`) applies, and pin `VOICE_INDIC_REVISION` to a reviewed commit: the model ships its own Python code (`trust_remote_code`).

The IndicConformer code path follows the model card but has **not been run on this machine** (no login, no torch).

## Tests

```powershell
D:\Dev\voice-venv\Scripts\python.exe -m pip install -r services/voice/requirements-dev.txt
D:\Dev\voice-venv\Scripts\python.exe -m pytest services/voice/tests -q
D:\Dev\voice-venv\Scripts\python.exe -m ruff check services/voice
```

The tests use a fake router: no model, no network. Nothing is written to disk and no audio or text is logged by the service.
