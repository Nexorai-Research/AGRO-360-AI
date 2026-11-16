"""Errors that become a clear JSON answer: 501 when an engine is not installed, 503 when it is installed but cannot be used right now."""

from __future__ import annotations


class VoiceError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class NotInstalled(VoiceError):
    def __init__(self, message: str) -> None:
        super().__init__(501, "MODEL_NOT_INSTALLED", message)


class Unavailable(VoiceError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(503, code, message)
