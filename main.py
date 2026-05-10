import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import zipfile
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi import Request
from pydantic import BaseModel

app = FastAPI(title="YT Downloader")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).parent
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))

jobs: dict[str, dict] = {}


# ── Models ────────────────────────────────────────────────────────

class AnalyzeRequest(BaseModel):
    url: str

class DownloadRequest(BaseModel):
    url: str
    format: str = "mp4"
    quality: str = "720p"
    is_playlist: bool = False
    trim_start: Optional[str] = None   # e.g. "01:30"
    trim_end: Optional[str] = None     # e.g. "03:00"


# ── Helpers ───────────────────────────────────────────────────────

def run_ytdlp(args: list[str]) -> tuple[str, str, int]:
    cmd = ["yt-dlp"] + args
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    return result.stdout, result.stderr, result.returncode


def quality_to_format_string(quality: str, fmt: str) -> str:
    if fmt == "mp3":
        return "bestaudio/best"
    quality_map = {
        "360p":  "bestvideo[height<=360]+bestaudio/best[height<=360]",
        "480p":  "bestvideo[height<=480]+bestaudio/best[height<=480]",
        "720p":  "bestvideo[height<=720]+bestaudio/best[height<=720]",
        "1080p": "bestvideo[height<=1080]+bestaudio/best[height<=1080]",
        "1440p": "bestvideo[height<=1440]+bestaudio/best[height<=1440]",
        "2160p": "bestvideo[height<=2160]+bestaudio/best[height<=2160]",
        "best":  "bestvideo+bestaudio/best",
    }
    return quality_map.get(quality, "bestvideo[height<=720]+bestaudio/best[height<=720]")


def parse_time_to_seconds(t: str) -> Optional[float]:
    """Parse HH:MM:SS or MM:SS to seconds."""
    if not t:
        return None
    t = t.strip()
    parts = t.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        elif len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        else:
            return float(parts[0])
    except Exception:
        return None


def parse_progress_line(text: str) -> dict:
    """Parse yt-dlp progress line for pct, speed, eta."""
    result = {}

    # percentage
    pct_match = re.search(r'(\d+\.?\d*)\s*%', text)
    if pct_match:
        result["progress"] = float(pct_match.group(1))

    # speed: e.g. "1.23MiB/s" or "456KiB/s"
    speed_match = re.search(r'([\d.]+)\s*(GiB|MiB|KiB|B)/s', text)
    if speed_match:
        val = float(speed_match.group(1))
        unit = speed_match.group(2)
        multipliers = {"GiB": 1024**3, "MiB": 1024**2, "KiB": 1024, "B": 1}
        bytes_per_sec = val * multipliers.get(unit, 1)
        if bytes_per_sec >= 1024**3:
            result["speed"] = f"{bytes_per_sec/1024**3:.1f} GB/s"
        elif bytes_per_sec >= 1024**2:
            result["speed"] = f"{bytes_per_sec/1024**2:.1f} MB/s"
        elif bytes_per_sec >= 1024:
            result["speed"] = f"{bytes_per_sec/1024:.1f} KB/s"
        else:
            result["speed"] = f"{bytes_per_sec:.0f} B/s"

    # ETA: e.g. "ETA 00:45" or "ETA 01:23:45"
    eta_match = re.search(r'ETA\s+([\d:]+)', text)
    if eta_match:
        result["eta"] = eta_match.group(1)

    return result


# ── Routes ────────────────────────────────────────────────────────

@app.get("/")
async def index(request: Request):
    return templates.TemplateResponse(request=request, name="index.html")


@app.post("/analyze")
async def analyze(req: AnalyzeRequest):
    try:
        stdout, stderr, code = run_ytdlp([
            "--dump-json", "--flat-playlist", "--no-warnings",
            "--no-playlist" if "list=" not in req.url else "--yes-playlist",
            req.url,
        ])
        if code != 0:
            raise HTTPException(status_code=400, detail=stderr.strip() or "Invalid URL or unavailable video.")

        lines = [l.strip() for l in stdout.strip().splitlines() if l.strip()]
        if not lines:
            raise HTTPException(status_code=400, detail="No metadata returned.")

        entries = []
        for line in lines:
            try:
                entries.append(json.loads(line))
            except json.JSONDecodeError:
                continue

        if not entries:
            raise HTTPException(status_code=400, detail="Could not parse metadata.")

        is_playlist = len(entries) > 1

        if is_playlist:
            return {
                "is_playlist": True,
                "title": entries[0].get("playlist_title") or entries[0].get("title", "Playlist"),
                "count": len(entries),
                "entries": [
                    {"title": e.get("title", "Unknown"), "thumbnail": e.get("thumbnail", ""), "duration": e.get("duration", 0)}
                    for e in entries
                ],
                "thumbnail": entries[0].get("thumbnail", ""),
            }
        else:
            entry = entries[0]
            return {
                "is_playlist": False,
                "title":       entry.get("title", "Unknown"),
                "thumbnail":   entry.get("thumbnail", ""),
                "duration":    entry.get("duration", 0),
                "uploader":    entry.get("uploader") or entry.get("channel", ""),
                "view_count":  entry.get("view_count", 0),
                "available_qualities": ["360p", "480p", "720p", "1080p", "1440p", "2160p", "best"],
            }

    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=408, detail="Request timed out.")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/download")
async def download(req: DownloadRequest, background_tasks: BackgroundTasks):
    job_id = str(uuid.uuid4())
    jobs[job_id] = {
        "status":     "queued",
        "progress":   0,
        "message":    "Queued...",
        "speed":      None,
        "eta":        None,
        "filename":   None,
        "error":      None,
        "created_at": time.time(),
        "tmp_dir":    None,
    }
    background_tasks.add_task(run_download, job_id, req)
    return {"job_id": job_id}


async def run_download(job_id: str, req: DownloadRequest):
    tmp_dir = tempfile.mkdtemp()
    jobs[job_id]["tmp_dir"] = tmp_dir

    try:
        jobs[job_id]["status"]  = "downloading"
        jobs[job_id]["message"] = "Starting download..."

        fmt_string = quality_to_format_string(req.quality, req.format)
        cmd = ["yt-dlp"]

        if req.format == "mp3":
            cmd += ["-x", "--audio-format", "mp3", "--audio-quality", "0"]
        else:
            cmd += ["-f", fmt_string, "--merge-output-format", "mp4"]

        # Trim/clip using postprocessor args passed to ffmpeg
        trim_start = parse_time_to_seconds(req.trim_start)
        trim_end   = parse_time_to_seconds(req.trim_end)

        if trim_start is not None or trim_end is not None:
            ss_part  = f"-ss {trim_start}" if trim_start is not None else ""
            to_part  = f"-to {trim_end}"   if trim_end   is not None else ""
            ffmpeg_args = f"{ss_part} {to_part}".strip()
            cmd += ["--postprocessor-args", f"ffmpeg:{ffmpeg_args}"]
            # Force re-encode so trim is applied
            if req.format != "mp3":
                cmd += ["--recode-video", "mp4"]

        cmd += ["--yes-playlist"] if req.is_playlist else ["--no-playlist"]
        output_template = str(Path(tmp_dir) / "%(title)s.%(ext)s")
        cmd += ["-o", output_template, "--no-warnings", "--newline", req.url]

        process = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        jobs[job_id]["pid"] = process.pid

        async for line in process.stdout:
            if jobs[job_id].get("status") == "cancelled":
                process.kill()
                await process.wait()
                shutil.rmtree(tmp_dir, ignore_errors=True)
                return

            text = line.decode("utf-8", errors="replace").strip()

            if "[download]" in text and "%" in text:
                parsed = parse_progress_line(text)
                if "progress" in parsed:
                    jobs[job_id]["progress"] = round(parsed["progress"], 1)
                    jobs[job_id]["speed"]    = parsed.get("speed")
                    jobs[job_id]["eta"]      = parsed.get("eta")
                    jobs[job_id]["message"]  = f"Downloading... {parsed['progress']:.1f}%"
            elif "[Merger]" in text or "[ffmpeg]" in text:
                jobs[job_id]["message"] = "Processing video..."
                jobs[job_id]["speed"]   = None
                jobs[job_id]["eta"]     = None
            elif "[ExtractAudio]" in text:
                jobs[job_id]["message"] = "Extracting audio..."
            elif "[VideoConvertor]" in text or "[VideoRemuxer]" in text or "ecoding" in text:
                jobs[job_id]["message"] = "Trimming & encoding..."

        await process.wait()

        if process.returncode != 0:
            jobs[job_id]["status"] = "error"
            jobs[job_id]["error"]  = "Download failed. Check the URL or try a different quality."
            shutil.rmtree(tmp_dir, ignore_errors=True)
            return

        FINAL_EXTS = {".mp4", ".mp3", ".webm", ".mkv", ".m4a", ".opus", ".ogg", ".flac", ".wav"}
        files = [f for f in Path(tmp_dir).glob("*") if f.is_file() and f.suffix.lower() in FINAL_EXTS]
        if not files:
            jobs[job_id]["status"] = "error"
            jobs[job_id]["error"]  = "No files were downloaded."
            shutil.rmtree(tmp_dir, ignore_errors=True)
            return

        if req.is_playlist and len(files) > 1:
            jobs[job_id]["message"] = "Creating ZIP archive..."
            zip_path = Path(tmp_dir) / "playlist.zip"
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
                for f in files:
                    zf.write(f, f.name)
            jobs[job_id]["filename"] = "playlist.zip"
        else:
            jobs[job_id]["filename"] = files[0].name

        jobs[job_id]["status"]   = "done"
        jobs[job_id]["progress"] = 100
        jobs[job_id]["speed"]    = None
        jobs[job_id]["eta"]      = None
        jobs[job_id]["message"]  = "Done!"

    except Exception as e:
        jobs[job_id]["status"] = "error"
        jobs[job_id]["error"]  = str(e)
        shutil.rmtree(tmp_dir, ignore_errors=True)


@app.get("/progress/{job_id}")
async def progress(job_id: str):
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job


@app.post("/cancel/{job_id}")
async def cancel_job(job_id: str):
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    if job.get("status") not in ("queued", "downloading"):
        raise HTTPException(status_code=400, detail="Cannot cancel.")

    jobs[job_id]["status"]  = "cancelled"
    jobs[job_id]["message"] = "Cancelled."

    pid = job.get("pid")
    if pid:
        try:
            import signal as _signal, os as _os
            if _os.name == "nt":
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True)
            else:
                _os.killpg(_os.getpgid(pid), _signal.SIGTERM)
        except Exception:
            pass

    tmp_dir = job.get("tmp_dir")
    if tmp_dir:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    return {"status": "cancelled"}


@app.get("/file/{job_id}")
async def get_file(job_id: str):
    job = jobs.get(job_id)
    if not job or job["status"] != "done":
        raise HTTPException(status_code=404, detail="File not ready.")

    filename = job["filename"]
    tmp_dir  = job.get("tmp_dir")
    filepath = Path(tmp_dir) / filename

    if not filepath.exists():
        raise HTTPException(status_code=404, detail="File not found.")

    file_size = filepath.stat().st_size

    def file_stream():
        try:
            with open(filepath, "rb") as f:
                while chunk := f.read(1024 * 1024):
                    yield chunk
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            jobs.pop(job_id, None)

    return StreamingResponse(
        file_stream(),
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Length": str(file_size),
        }
    )


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 7860))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)
