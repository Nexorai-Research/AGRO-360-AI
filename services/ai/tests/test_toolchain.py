"""Environment smoke test: proves the Python AI-tier toolchain imports. No product code lives here yet."""
import fastapi
import httpx
import pydantic
import uvicorn


def test_toolchain_versions_import():
    assert fastapi.__version__
    assert pydantic.VERSION.startswith("2.")
    assert httpx.__version__
    assert uvicorn.__version__
