"""The speech engines. Each is loaded lazily on first use, so the service starts instantly and a language whose model is missing does not stop the others.

Speech to text:  faster-whisper (MIT) for en and ja; AI4Bharat IndicConformer (MIT, gated on Hugging Face) for hi and mr.
Text to speech:  Piper voices from a local folder. The service never downloads a voice: the operator puts them there (see README).
"""

from __future__ import annotations

import io
import os
import threading
import wave
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from .audio import Pcm
from .errors import NotInstalled, Unavailable, VoiceError

STT_LANGS = ("hi", "mr", "en", "ja")
TTS_LANGS = ("hi", "mr", "en", "ja")
MAX_TTS_CHARS = 600

# Which engine answers which language. Defaults follow the research verdict; VOICE_STT_<LANG> overrides (VOICE_STT_HI=whisper on a machine without IndicConformer).
DEFAULT_STT = {"hi": "indic", "mr": "indic", "en": "whisper", "ja": "whisper"}


def stt_engine_name(lang: str, env: dict[str, str] | None = None) -> str:
    env = dict(os.environ) if env is None else env
    choice = env.get(f"VOICE_STT_{lang.upper()}", DEFAULT_STT[lang]).strip().lower()
    if choice not in ("indic", "whisper"):
        raise VoiceError(500, "BAD_CONFIG", f"VOICE_STT_{lang.upper()} must be indic or whisper")
    if choice == "indic" and lang not in ("hi", "mr"):
        raise VoiceError(500, "BAD_CONFIG", "the IndicConformer engine only serves hi and mr")
    return choice


class Stt(Protocol):
    def transcribe(self, pcm: Pcm, lang: str) -> str: ...


class WhisperStt:
    """faster-whisper on CPU with int8 weights. Size from VOICE_WHISPER_MODEL (default small). Weights come from the Hugging Face cache (HF_HOME) on first use."""

    def __init__(self) -> None:
        self._model: Any = None

    def _load(self) -> Any:
        if self._model is None:
            try:
                from faster_whisper import WhisperModel
            except ImportError as e:
                raise NotInstalled("faster-whisper is not installed (pip install -r requirements-engines.txt)") from e
            name = os.environ.get("VOICE_WHISPER_MODEL", "small")
            try:
                self._model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=int(os.environ.get("VOICE_THREADS", "4")))
            except Exception as e:  # download blocked, disk full, bad name: never sent to the caller
                raise Unavailable("MODEL_LOAD_FAILED", "the Whisper model could not be loaded") from e
        return self._model

    def transcribe(self, pcm: Pcm, lang: str) -> str:
        import numpy as np

        model = self._load()
        audio = np.frombuffer(pcm.samples.tobytes(), dtype=np.int16).astype(np.float32) / 32768.0
        segments, _info = model.transcribe(audio, language=lang, beam_size=1, vad_filter=True, condition_on_previous_text=False)
        return " ".join(s.text.strip() for s in segments).strip()


class IndicConformerStt:
    """AI4Bharat IndicConformer (hi, mr). The weights are gated on Hugging Face: the operator accepts the licence and logs in; this code never tries to get around that."""

    MODEL = "ai4bharat/indic-conformer-600m-multilingual"

    def __init__(self) -> None:
        self._model: Any = None

    def _load(self) -> Any:
        if self._model is None:
            try:
                import torch  # noqa: F401
                from transformers import AutoModel
            except ImportError as e:
                raise NotInstalled("IndicConformer needs torch and transformers (see README, Hindi and Marathi)") from e
            try:
                kwargs: dict[str, Any] = {"trust_remote_code": True}
                if os.environ.get("VOICE_INDIC_REVISION"):  # pin a reviewed commit: the model ships its own code
                    kwargs["revision"] = os.environ["VOICE_INDIC_REVISION"]
                self._model = AutoModel.from_pretrained(self.MODEL, **kwargs)
            except Exception as e:
                text = str(e).lower()
                if any(w in text for w in ("401", "403", "gated", "restricted", "log in", "token")):
                    raise Unavailable(
                        "MODEL_NOT_AUTHORISED",
                        "IndicConformer is gated: accept its licence on Hugging Face and log in on the server (see README)",
                    ) from e
                raise Unavailable("MODEL_LOAD_FAILED", "the IndicConformer model could not be loaded") from e
        return self._model

    def transcribe(self, pcm: Pcm, lang: str) -> str:
        import torch

        model = self._load()
        wav = torch.tensor(pcm.floats(), dtype=torch.float32).unsqueeze(0)
        return str(model(wav, lang, "rnnt")).strip()


class Piper:
    """Piper voices (ONNX) from VOICE_MODELS_DIR/piper: <stem>.onnx plus <stem>.onnx.json; the stem is the language code or VOICE_PIPER_<LANG>."""

    def __init__(self) -> None:
        self._voices: dict[str, Any] = {}

    @staticmethod
    def voice_path(lang: str, env: dict[str, str] | None = None) -> Path | None:
        env = dict(os.environ) if env is None else env
        folder = Path(env.get("VOICE_MODELS_DIR", "models")) / "piper"
        p = folder / f"{env.get(f'VOICE_PIPER_{lang.upper()}', lang)}.onnx"
        return p if p.is_file() and Path(str(p) + ".json").is_file() else None

    def synthesize(self, text: str, lang: str) -> bytes:
        path = self.voice_path(lang)
        if path is None:
            raise NotInstalled(f"no text-to-speech voice is installed for '{lang}'; the browser voice is used instead")
        voice = self._voices.get(lang)
        if voice is None:
            try:
                from piper import PiperVoice
            except ImportError as e:
                raise NotInstalled("piper-tts is not installed (pip install -r requirements-engines.txt)") from e
            try:
                voice = self._voices[lang] = PiperVoice.load(path)
            except Exception as e:
                raise Unavailable("MODEL_LOAD_FAILED", "the voice could not be loaded") from e
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            voice.synthesize_wav(text, w)
        return buf.getvalue()


class Router:
    """Picks the engine for a language and keeps one instance of each (a model is loaded once)."""

    def __init__(self) -> None:
        self.whisper = WhisperStt()
        self.indic = IndicConformerStt()
        self.piper = Piper()
        self._busy = threading.BoundedSemaphore(1)  # one inference at a time on a small CPU; others wait briefly, then get 503

    def transcribe(self, pcm: Pcm, lang: str) -> tuple[str, str]:
        engine = stt_engine_name(lang)
        impl: Stt = self.indic if engine == "indic" else self.whisper
        return self._guarded(lambda: impl.transcribe(pcm, lang)), engine

    def synthesize(self, text: str, lang: str) -> bytes:
        return self._guarded(lambda: self.piper.synthesize(text, lang))

    def _guarded(self, fn: Callable[[], Any]) -> Any:
        if not self._busy.acquire(timeout=float(os.environ.get("VOICE_QUEUE_SECONDS", "8"))):
            raise Unavailable("BUSY", "the speech service is busy; try again")
        try:
            return fn()
        finally:
            self._busy.release()
