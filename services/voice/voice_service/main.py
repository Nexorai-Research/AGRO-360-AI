"""FastAPI app. POST /stt (audio in, text out), POST /tts (text in, WAV out), GET /health. No audio or text is written to disk or logged."""

from __future__ import annotations

import hmac
import importlib.util
import os
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .audio import MAX_BYTES, MAX_SECONDS, AudioError, decode
from .engines import MAX_TTS_CHARS, STT_LANGS, TTS_LANGS, Piper, Router, stt_engine_name
from .errors import VoiceError


class TtsBody(BaseModel):
    text: str
    lang: str


def problem(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def create_app(router: Router | None = None) -> FastAPI:
    app = FastAPI(title="AGRO 360 voice service", docs_url=None, redoc_url=None, openapi_url=None)
    engines = router or Router()

    @app.exception_handler(VoiceError)
    async def _voice(_r: Request, e: VoiceError) -> JSONResponse:
        return problem(e.status, e.code, e.message)

    @app.exception_handler(AudioError)
    async def _audio(_r: Request, e: AudioError) -> JSONResponse:
        return problem(e.status, e.code, e.message)

    @app.exception_handler(Exception)
    async def _other(_r: Request, _e: Exception) -> JSONResponse:  # never the exception text: it can hold a path or a token
        return problem(500, "INTERNAL", "the speech service failed")

    @app.middleware("http")
    async def _token(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        want = os.environ.get("VOICE_SERVICE_TOKEN", "")
        if want and request.url.path != "/health":
            got = request.headers.get("authorization", "")
            if not hmac.compare_digest(got.encode(), f"Bearer {want}".encode()):
                return problem(401, "UNAUTHORIZED", "missing or wrong service token")
        return await call_next(request)

    @app.get("/health")
    async def health() -> dict:
        """Which languages could be served right now (a package and file check only: no model is loaded by this call)."""
        has = lambda m: importlib.util.find_spec(m) is not None
        whisper = has("faster_whisper")
        indic = has("torch") and has("transformers")
        piper_pkg = has("piper")
        stt: dict[str, dict] = {}
        for lang in STT_LANGS:
            try:
                eng = stt_engine_name(lang)
            except VoiceError:
                stt[lang] = {"engine": None, "installed": False}
                continue
            stt[lang] = {"engine": eng, "installed": whisper if eng == "whisper" else indic}
        tts = {lang: {"engine": "piper", "installed": piper_pkg and Piper.voice_path(lang) is not None} for lang in TTS_LANGS}
        limits = {"maxAudioSeconds": MAX_SECONDS, "maxAudioBytes": MAX_BYTES, "maxTtsChars": MAX_TTS_CHARS}
        return {"status": "ok", "stt": stt, "tts": tts, "limits": limits}

    @app.post("/stt")
    async def stt(request: Request, lang: str = "") -> dict:
        if lang not in STT_LANGS:
            raise VoiceError(400, "BAD_LANG", f"lang must be one of {', '.join(STT_LANGS)}")
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > MAX_BYTES:
            raise AudioError("AUDIO_TOO_LARGE", f"audio is larger than {MAX_BYTES} bytes", 413)
        chunks: list[bytes] = []
        size = 0
        async for c in request.stream():  # stop reading as soon as the cap is passed
            size += len(c)
            if size > MAX_BYTES:
                raise AudioError("AUDIO_TOO_LARGE", f"audio is larger than {MAX_BYTES} bytes", 413)
            chunks.append(c)
        pcm = decode(b"".join(chunks), request.headers.get("content-type", "audio/wav"))
        text, engine = await run_in_threadpool(engines.transcribe, pcm, lang)
        return {"text": text, "lang": lang, "engine": engine, "audioSeconds": round(pcm.seconds, 2)}

    @app.post("/tts")
    async def tts(body: TtsBody) -> Response:
        if body.lang not in TTS_LANGS:
            raise VoiceError(400, "BAD_LANG", f"lang must be one of {', '.join(TTS_LANGS)}")
        text = body.text.strip()
        if not text:
            raise VoiceError(400, "EMPTY_TEXT", "no text was sent")
        if len(text) > MAX_TTS_CHARS:
            raise VoiceError(413, "TEXT_TOO_LONG", f"text is longer than {MAX_TTS_CHARS} characters")
        wav = await run_in_threadpool(engines.synthesize, text, body.lang)
        return Response(wav, media_type="audio/wav", headers={"cache-control": "no-store"})

    return app


app = create_app()
