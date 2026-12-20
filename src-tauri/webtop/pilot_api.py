"""Authenticated, single-desktop control service for Parallax Pilot."""
import os
import secrets
import subprocess
import tempfile
from pathlib import Path
from threading import Lock
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field

TOKEN = os.environ.pop("PILOT_API_TOKEN", "")
if len(TOKEN) < 32 or not TOKEN.isascii():
    raise RuntimeError("A per-computer PILOT_API_TOKEN is required")

bearer = HTTPBearer(auto_error=False)


def authorize(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)):
    if not credentials or not secrets.compare_digest(credentials.credentials.encode(), TOKEN.encode()):
        raise HTTPException(401, "Invalid desktop credentials")


app = FastAPI(dependencies=[Depends(authorize)], docs_url=None, redoc_url=None, openapi_url=None)
desktop = Lock()
programs = {"editor": "mousepad", "browser": "chromium", "files": "thunar"}


def run(*args: str) -> bytes:
    try:
        return subprocess.run(args, check=True, capture_output=True, timeout=12).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise HTTPException(503, "XFCE desktop operation failed") from exc


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Point(Request):
    x: int = Field(ge=0, lt=1280)
    y: int = Field(ge=0, lt=720)


class Click(Point):
    button: int = Field(default=1, ge=1, le=3)
    double: bool = False


class Scroll(Point):
    direction: Literal["up", "down"]
    clicks: int = Field(default=3, ge=1, le=8)


class Text(Request):
    text: str = Field(min_length=1, max_length=2048)


class Key(Request):
    key: str = Field(pattern=r"^[a-zA-Z0-9_+]{1,47}$")


class Open(Request):
    app: Literal["editor", "browser", "files"]


@app.get("/health")
def health():
    if run("xdotool", "getdisplaygeometry").strip() != b"1280 720":
        raise HTTPException(503, "Waiting for the Webtop display")
    # Xvfb reaches its target resolution before XFCE can focus windows.
    run("xdotool", "search", "--onlyvisible", "--class", "xfdesktop")
    return {"ready": True}


@app.get("/screenshot")
def screenshot():
    with desktop, tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "screen.png"
        run("scrot", "-z", str(target))
        return Response(target.read_bytes(), media_type="image/png", headers={"Cache-Control": "no-store"})


def pointer(point: Point, button: int, count: int):
    with desktop:
        run("xdotool", "mousemove", str(point.x), str(point.y),
            "click", "--repeat", str(count), str(button))
    return {"ok": True}


@app.post("/click")
def click(req: Click):
    return pointer(req, req.button, 2 if req.double else 1)


@app.post("/scroll")
def scroll(req: Scroll):
    return pointer(req, 4 if req.direction == "up" else 5, req.clicks)


@app.post("/type")
def type_text(req: Text):
    if any(not c.isprintable() and c != "\n" for c in req.text):
        raise HTTPException(422, "Unsupported control character")
    with desktop:
        run("xdotool", "type", "--delay", "3", "--", req.text)
    return {"ok": True}


@app.post("/key")
def key(req: Key):
    with desktop:
        run("xdotool", "key", req.key)
    return {"ok": True}


@app.post("/open")
async def open_app(req: Open):
    import asyncio
    process = await asyncio.create_subprocess_exec(
        programs[req.app], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    try:
        code = await asyncio.wait_for(process.wait(), timeout=0.4)
    except asyncio.TimeoutError:
        return {"ok": True}
    if code:
        raise HTTPException(503, "XFCE could not open the application")
    return {"ok": True}
