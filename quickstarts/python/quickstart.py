#!/usr/bin/env python3
# Python 3.9+ with requests. Quote each job; start only after the user's yes.
import hashlib
import os
import re
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import requests

API = os.getenv("VLOGME_API_URL", "https://vlogme.ai").rstrip("/")
KEY = os.getenv("VLOGME_API_KEY", "")
TYPES = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg",
}
ID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)
CODES = set("""invalid_input auth_required scope_missing insufficient_credits rate_limited
    idempotency_required idempotency_conflict price_changed not_found gone
    conflict provider_unavailable provider_status_unknown provider_rejected rights_required
    input_face_not_allowed input_face_required input_content_refused prompt_refused output_content_refused
    copyright_refused content_refused input_media_unsupported input_too_large prompt_too_long request_invalid
    provider_timeout provider_failed provider_busy internal_error""".split())


class ExampleError(Exception):
    pass


def safe_code(value):
    return value if isinstance(value, str) and value in CODES else "request_failed"


def valid_id(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ExampleError("Expected a valid VlogMe UUID.")
    return value


def safe_url(value):
    parsed = urlsplit(value)
    if parsed.username or parsed.password or not parsed.hostname or (
        parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname == "127.0.0.1")
    ):
        raise ExampleError("Expected a direct HTTPS URL.")
    return value


def retry_delay(header, payload, attempt):
    # Do not wait indefinitely or retry earlier than an explicit long limit.
    for value in (header, payload.get("retry_after_s")):
        if (type(value) is int and value >= 0) or (isinstance(value, str) and re.fullmatch(r"[0-9]+", value)):
            seconds = 61 if isinstance(value, str) and len(value) > 8 else int(value)
            if seconds > 60:
                raise ExampleError("Requested delay is longer than this example waits. Try later.")
            return seconds
    return 2 ** attempt


def resume_hint(key):
    return f"Check the existing request with --resume-key {key}. Do not start another job."


def call(method, path, body=None, request_id=None):
    """Only our API gets the key. Retry the same command, never a changed quote."""
    headers = {"Authorization": f"Bearer {KEY}"}
    if request_id:
        headers["Idempotency-Key"] = request_id
    starting = method == "POST" and path == "/api/jobs"
    for attempt in range(5):
        try:
            answer = requests.request(method, API + path, json=body, headers=headers,
                                      timeout=90, allow_redirects=False)
        except (requests.ConnectionError, requests.Timeout):
            if attempt == 4:
                raise ExampleError("No API response. " + (resume_hint(request_id) if starting else "Try later.")) from None
            delay = 2 ** attempt
        else:
            try:
                data = answer.json()
                if not isinstance(data, dict):
                    data = None
            except ValueError:
                data = None
            if 200 <= answer.status_code < 300:
                if data is None:
                    raise ExampleError("Unexpected API response. " + (resume_hint(request_id) if starting else "Try later."))
                return data
            status = answer.status_code
            code = safe_code((data or {}).get("code"))
            retryable = status in (429, 500, 502, 503, 504)
            if not retryable or attempt == 4:
                advice = {
                    401: "Check your API key.", 403: "Check the key scopes.",
                    402: "If you want more credits, visit https://vlogme.ai/pricing yourself.",
                    409: "Check the existing request and review any changed quote before further action.",
                    410: "Read the current catalogue.", 429: "Try later.",
                }.get(status, "")
                if starting:
                    if status == 429:
                        advice = "Wait for the service, then check the existing request."
                    advice += " " + resume_hint(request_id)
                raise ExampleError(f"HTTP {status} ({code}). {advice}".strip())
            try:
                delay = retry_delay(answer.headers.get("Retry-After"), data or {}, attempt)
            except ExampleError as error:
                raise ExampleError(str(error) + (" " + resume_hint(request_id) if starting else "")) from None
        time.sleep(delay)


def preflight(write):
    if not KEY:
        raise ExampleError("Set VLOGME_API_KEY first.")
    safe_url(API)
    token = call("GET", "/api/me").get("token") or {}
    scopes = token.get("scopes", [])
    if not isinstance(scopes, list) or "read" not in scopes or (write and "write" not in scopes):
        raise ExampleError("Use an API key with read and write access to start jobs." if write
                           else "Use an API key with read access to resume.")
    print("API key verified.")


def ask(question):
    try:
        return input(question).strip().lower() == "y"
    except EOFError:
        return False


def prepare_file(value, kind):
    if ID.fullmatch(value):
        return value
    path = Path(value)
    mime = TYPES.get(path.suffix.lower(), "")
    limit = 10 * 1024 * 1024 if kind == "image" else 5_000_000
    if not mime.startswith(kind + "/") or not path.is_file() or not 0 < path.stat().st_size <= limit:
        raise ExampleError(f"Choose a supported, nonempty {kind} file within the size limit, or a Lab ID.")
    data = path.read_bytes()
    if not 0 < len(data) <= limit:
        raise ExampleError("File size is outside the allowed limit.")
    return (path.name, mime, data)


def upload(source, kind):
    if isinstance(source, str):
        asset = call("GET", f"/api/assets/{source}")
        if asset.get("kind") != kind or asset.get("status") != "ready":
            raise ExampleError(f"Choose a ready {kind} from your Lab.")
        return source
    title, mime, data = source
    intent = call("POST", "/api/assets/intent", {
        "title": title, "mime_type": mime, "bytes": len(data),
        "content_sha256": hashlib.sha256(data).hexdigest(),
    }, str(uuid.uuid4()))
    asset_id = valid_id(intent["asset"]["id"])
    if intent["asset"]["status"] == "ready":
        return asset_id
    # A signed URL is already the permission. No key or redirect follows it.
    try:
        with requests.put(safe_url(intent["upload"]["put_url"]), data=data,
                          headers={"Content-Type": mime},
                          timeout=90, allow_redirects=False) as reply:
            if not 200 <= reply.status_code < 300:
                raise ExampleError(f"Upload refused (HTTP {reply.status_code}).")
    except requests.RequestException:
        raise ExampleError("Upload did not complete.") from None
    ready = call("POST", f"/api/assets/{asset_id}/complete")
    if ready.get("status") != "ready":
        raise ExampleError("Upload is not ready.")
    return asset_id


def wait_for(job_id):
    job_id = valid_id(job_id)
    deadline = time.monotonic() + 30 * 60
    print(f"Job: {job_id}. Resume with --resume {job_id}.", flush=True)
    while time.monotonic() < deadline:
        job = call("GET", f"/api/jobs/{job_id}?wait=30")
        status = job.get("status")
        if status == "succeeded":
            valid_id(job.get("result_asset_id"))
            return job
        if status == "needs_review":
            raise ExampleError(f"Job needs review; credits stay reserved. Resume {job_id} later; do not start it again.")
        if status == "failed":
            raise ExampleError(f"Job failed ({safe_code(job.get('error_code'))}); eligible credits are returned. Review before any new job.")
        if status == "partial":
            raise ExampleError(f"Job ended partial; some results may be available and eligible missing-part credits returned. Read job {job_id}; do not start it again.")
        if status not in ("queued", "running", "waiting_provider"):
            raise ExampleError(f"Unexpected job state. Resume {job_id} later; do not start it again.")
        delay = retry_delay(None, job, 2)
        time.sleep(delay)
    raise ExampleError(f"Job still running. Resume {job_id} later; do not start it again.")


def run(label, kind, job_input, webhook=None):
    quote = call("POST", "/api/jobs/quote", {"kind": kind, "input": job_input})
    if type(quote.get("credits")) is not int or quote["credits"] < 0 or not isinstance(quote.get("quote_fingerprint"), str) or not quote["quote_fingerprint"]:
        raise ExampleError("Unexpected quote. Nothing was started.")
    if not ask(f"{label}: {quote['credits']} credits. Start this job? [y/N] "):
        raise ExampleError("Not started. This job was not charged; any earlier approved job is unchanged.")
    request_id = str(uuid.uuid4())
    print(f"Idempotency-Key: {request_id}. Save it to resume if needed.", flush=True)
    payload = {"kind": kind, "input": job_input, "quoted_credits": quote["credits"],
               "quote_fingerprint": quote["quote_fingerprint"]}
    if webhook:
        payload["webhook_url"] = webhook
    job = call("POST", "/api/jobs", payload, request_id)
    try:
        job_id = valid_id(job.get("id"))
    except ExampleError:
        raise ExampleError("Unexpected job response. " + resume_hint(request_id)) from None
    return wait_for(job_id)


def download(job):
    asset_id = valid_id(job["result_asset_id"])
    link = call("GET", f"/api/assets/{asset_id}/download?purpose=download")
    # Choose an extension from known media types, never a remote file name.
    mime = (link.get("asset") or {}).get("mime_type")
    extension = {"audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/wav": ".wav",
                 "audio/ogg": ".ogg", "video/mp4": ".mp4"}.get(mime)
    if not extension:
        extension = ".mp3" if job.get("kind") == "audio" else ".mp4"
    prefix = "talking-photo" if job.get("kind") == "video" else "vlogme-result"
    file = Path(f"{prefix}-{asset_id[:8]}{extension}")
    if file.exists():
        raise ExampleError("Result file already exists; nothing was overwritten.")
    temporary = None
    try:
        with requests.get(safe_url(link["download_url"]),                           stream=True, timeout=90, allow_redirects=False) as answer:
            if not 200 <= answer.status_code < 300:
                raise ExampleError(f"Download refused (HTTP {answer.status_code}).")
            with tempfile.NamedTemporaryFile(dir=file.parent, prefix=".vlogme-", delete=False) as out:
                temporary = Path(out.name)
                for chunk in answer.iter_content(1 << 20):
                    out.write(chunk)
        os.link(temporary, file)  # Atomic: even a file created meanwhile is never overwritten.
    except FileExistsError:
        raise ExampleError("Result file already exists; nothing was overwritten.") from None
    except (OSError, requests.RequestException):
        raise ExampleError("Download did not complete. Resume the existing job to try later.") from None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    print("Result saved as", file)


def main():
    args = sys.argv[1:]
    if args and args[0] in ("--resume", "--resume-key"):
        if len(args) != 2:
            raise ExampleError("Use --resume JOB_ID or --resume-key IDEMPOTENCY_KEY.")
        identity = valid_id(args[1])
        preflight(write=False)
        if args[0] == "--resume-key":
            matches = call("GET", f"/api/jobs?idempotency_key={identity}&limit=2").get("jobs")
            if not isinstance(matches, list) or len(matches) != 1:
                raise ExampleError("No unique existing job found. Check later; nothing new was started.")
            identity = valid_id(matches[0].get("id"))
        return download(wait_for(identity))
    if len(args) > 3 or (args and args[0].startswith("--")):
        raise ExampleError("Use PHOTO [TEXT_OR_AUDIO] [VOICE_ID], or --resume JOB_ID / --resume-key IDEMPOTENCY_KEY.")
    preflight(write=True)
    photo = args[0] if args else "photo.webp"
    speech = args[1] if len(args) > 1 else "Hi! This photo talks."
    try:
        local_recording = Path(speech).is_file()
    except OSError:
        local_recording = False
    recorded = bool(ID.fullmatch(speech) or Path(speech).suffix.lower() in TYPES or local_recording)
    if not ask("Do you have permission to use the adult photo and voice, with no public figure or impersonation? [y/N] "):
        raise ExampleError("Stopped. No files were sent and no job was started.")
    portrait = prepare_file(photo, "image")
    audio = prepare_file(speech, "audio") if recorded else None
    if not recorded and not 1 <= len(speech.strip()) <= 5000:
        raise ExampleError("Choose some speech text (at most 5000 characters).")
    portrait_id = upload(portrait, "image")
    if recorded:
        audio_id = upload(audio, "audio")
    else:
        print("Speech and video are separate jobs. Review and approve each quote; the video is quoted after speech is ready.")
        voices = call("GET", "/api/voices")["voices"] if len(args) < 3 else [{"voice_id": args[2]}]
        if not voices or not isinstance(voices[0].get("voice_id"), str):
            raise ExampleError("No voice available; choose a recording.")
        speech_job = run("Speech", "audio", {
            "workflow": "voice", "model_id": "eleven_v3", "voice_id": voices[0]["voice_id"], "text": speech,
        })
        audio_id = speech_job["result_asset_id"]
    video_job = run("Talking photo", "video", {
        "workflow": "talking_avatar", "model_id": "portrait_avatar",
        "asset_id": portrait_id, "audio_asset_id": audio_id, "rights_confirmed": True,
    }, webhook=os.getenv("VLOGME_WEBHOOK_URL"))
    download(video_job)


if __name__ == "__main__":
    try:
        main()
    except ExampleError as error:
        sys.exit(str(error))
    except (KeyboardInterrupt, EOFError):
        sys.exit("Stopped. Keep any displayed job or request ID to resume; do not start it again.")
    except (KeyError, TypeError, ValueError, OSError, requests.RequestException):
        sys.exit("Input, network or response could not be read. Keep any displayed request ID to resume.")
