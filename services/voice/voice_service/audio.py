"""Reading the audio that arrives: 16 kHz, mono, 16-bit PCM, as a WAV file or as raw samples. Pure standard library, so it is unit-tested without any model."""

from __future__ import annotations

import io
import sys
import wave
from array import array
from dataclasses import dataclass

SAMPLE_RATE = 16_000
MAX_BYTES = 2_000_000  # about 62 s of 16 kHz mono PCM; the duration cap below is the real limit
MAX_SECONDS = 30.0


class AudioError(Exception):
    """A request the caller must fix (HTTP 400, 413 or 415)."""

    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


@dataclass(frozen=True)
class Pcm:
    samples: array  # signed 16-bit
    seconds: float

    def floats(self) -> list[float]:
        return [s / 32768.0 for s in self.samples]


def _le(pcm: array) -> array:
    if sys.byteorder == "big":
        pcm.byteswap()
    return pcm


def decode(body: bytes, content_type: str = "audio/wav") -> Pcm:
    if not body:
        raise AudioError("EMPTY_AUDIO", "no audio was sent")
    if len(body) > MAX_BYTES:
        raise AudioError("AUDIO_TOO_LARGE", f"audio is larger than {MAX_BYTES} bytes", 413)
    kind = content_type.split(";")[0].strip().lower()
    if kind in ("audio/pcm", "audio/l16", "application/octet-stream"):
        if len(body) % 2:
            raise AudioError("BAD_AUDIO", "raw PCM must be whole 16-bit samples")
        pcm = array("h")
        pcm.frombytes(body)
        _le(pcm)
    elif kind in ("audio/wav", "audio/x-wav", "audio/wave"):
        pcm = _from_wav(body)
    else:
        raise AudioError("UNSUPPORTED_TYPE", "send audio/wav or audio/pcm (16 kHz, mono, 16-bit)", 415)
    seconds = len(pcm) / SAMPLE_RATE
    if seconds > MAX_SECONDS:
        raise AudioError("AUDIO_TOO_LONG", f"audio is longer than {MAX_SECONDS:.0f} seconds", 413)
    if seconds < 0.1:
        raise AudioError("AUDIO_TOO_SHORT", "audio is shorter than 0.1 seconds")
    return Pcm(pcm, seconds)


def _from_wav(body: bytes) -> array:
    try:
        with wave.open(io.BytesIO(body), "rb") as w:
            if (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (SAMPLE_RATE, 1, 2):
                raise AudioError("BAD_AUDIO", "audio must be 16 kHz, mono, 16-bit PCM")
            frames = w.readframes(w.getnframes())
    except (wave.Error, EOFError) as e:
        raise AudioError("BAD_AUDIO", "not a readable PCM WAV file") from e
    pcm = array("h")
    pcm.frombytes(frames)
    return _le(pcm)
