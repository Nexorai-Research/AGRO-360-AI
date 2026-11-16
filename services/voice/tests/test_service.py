"""Service tests with a fake router: no model, no network. They cover the limits, the language routing and the 501 / 503 answers."""

from __future__ import annotations

import io
import wave
from array import array

import pytest
from fastapi.testclient import TestClient

from voice_service.audio import AudioError, decode
from voice_service.engines import Router, stt_engine_name
from voice_service.errors import NotInstalled, Unavailable, VoiceError
from voice_service.main import create_app


def wav(seconds: float = 1.0, rate: int = 16_000, channels: int = 1) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(array("h", [100] * int(rate * seconds * channels)).tobytes())
    return buf.getvalue()


class Fake(Router):
    def __init__(self, err: Exception | None = None) -> None:
        super().__init__()
        self.err = err
        self.calls: list[tuple[str, str]] = []

    def transcribe(self, pcm, lang):  # type: ignore[no-untyped-def]
        if self.err:
            raise self.err
        self.calls.append(("stt", lang))
        return "namaste", "whisper"

    def synthesize(self, text, lang):  # type: ignore[no-untyped-def]
        if self.err:
            raise self.err
        self.calls.append(("tts", lang))
        return wav(0.2)


def client(router: Router | None = None) -> TestClient:
    return TestClient(create_app(router or Fake()), raise_server_exceptions=False)


def test_decode_accepts_16k_mono_and_rejects_everything_else() -> None:
    assert decode(wav(1.0)).seconds == pytest.approx(1.0)
    for bad, code in [(wav(1.0, rate=44_100), "BAD_AUDIO"), (wav(1.0, channels=2), "BAD_AUDIO"), (b"nope", "BAD_AUDIO"), (b"", "EMPTY_AUDIO")]:
        with pytest.raises(AudioError) as e:
            decode(bad)
        assert e.value.code == code
    with pytest.raises(AudioError) as e:
        decode(wav(31.0))
    assert e.value.code == "AUDIO_TOO_LONG" and e.value.status == 413
    with pytest.raises(AudioError) as e:
        decode(wav(0.01))
    assert e.value.code == "AUDIO_TOO_SHORT"
    with pytest.raises(AudioError) as e:
        decode(b"x", "text/plain")
    assert e.value.status == 415


def test_raw_pcm_is_accepted() -> None:
    assert decode(array("h", [1] * 16_000).tobytes(), "audio/pcm").seconds == pytest.approx(1.0)


def test_stt_ok_and_language_is_checked() -> None:
    c = client()
    r = c.post("/stt?lang=hi", content=wav(), headers={"content-type": "audio/wav"})
    assert r.status_code == 200 and r.json()["text"] == "namaste" and r.json()["audioSeconds"] == 1.0
    assert c.post("/stt?lang=fr", content=wav(), headers={"content-type": "audio/wav"}).status_code == 400
    assert c.post("/stt", content=wav(), headers={"content-type": "audio/wav"}).json()["error"]["code"] == "BAD_LANG"


def test_stt_size_cap() -> None:
    r = client().post("/stt?lang=en", content=b"\0" * 2_100_000, headers={"content-type": "audio/pcm"})
    assert r.status_code == 413 and r.json()["error"]["code"] == "AUDIO_TOO_LARGE"


def test_missing_model_is_501_and_unusable_model_is_503_with_json() -> None:
    r = client(Fake(NotInstalled("not here"))).post("/stt?lang=mr", content=wav(), headers={"content-type": "audio/wav"})
    assert r.status_code == 501 and r.json() == {"error": {"code": "MODEL_NOT_INSTALLED", "message": "not here"}}
    r = client(Fake(Unavailable("MODEL_NOT_AUTHORISED", "gated"))).post("/stt?lang=mr", content=wav(), headers={"content-type": "audio/wav"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "MODEL_NOT_AUTHORISED"
    assert client(Fake(NotInstalled("x"))).post("/tts", json={"text": "hi", "lang": "mr"}).status_code == 501


def test_unexpected_error_hides_its_text() -> None:
    r = client(Fake(RuntimeError("C:/secret/path token=abc"))).post("/stt?lang=en", content=wav(), headers={"content-type": "audio/wav"})
    assert r.status_code == 500 and "secret" not in r.text


def test_tts_limits_and_wav_out() -> None:
    c = client()
    r = c.post("/tts", json={"text": "hello", "lang": "en"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav" and r.content[:4] == b"RIFF"
    assert c.post("/tts", json={"text": "x" * 601, "lang": "en"}).status_code == 413
    assert c.post("/tts", json={"text": "  ", "lang": "en"}).status_code == 400
    assert c.post("/tts", json={"text": "a", "lang": "zz"}).status_code == 400


def test_token_is_required_when_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VOICE_SERVICE_TOKEN", "s3cret")
    c = client()
    assert c.get("/health").status_code == 200
    assert c.post("/tts", json={"text": "a", "lang": "en"}).status_code == 401
    assert c.post("/tts", json={"text": "a", "lang": "en"}, headers={"authorization": "Bearer s3cret"}).status_code == 200


def test_language_router_defaults_and_overrides() -> None:
    assert [stt_engine_name(x, {}) for x in ("hi", "mr", "en", "ja")] == ["indic", "indic", "whisper", "whisper"]
    assert stt_engine_name("hi", {"VOICE_STT_HI": "whisper"}) == "whisper"
    with pytest.raises(VoiceError):
        stt_engine_name("en", {"VOICE_STT_EN": "indic"})


def test_health_reports_without_loading_models() -> None:
    body = client().get("/health").json()
    assert body["status"] == "ok" and set(body["stt"]) == {"hi", "mr", "en", "ja"} and body["limits"]["maxTtsChars"] == 600
