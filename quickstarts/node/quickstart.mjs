// Node.js 20+, no packages. Quote each job; start only after the user's yes.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, open, readFile, stat, unlink } from "node:fs/promises";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

const API = (process.env.VLOGME_API_URL ?? "https://vlogme.ai").replace(/\/+$/, "");
const KEY = process.env.VLOGME_API_KEY;
const TYPES = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg",
};
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CODES = new Set(`invalid_input auth_required scope_missing insufficient_credits rate_limited
  idempotency_required idempotency_conflict price_changed not_found gone
  conflict provider_unavailable provider_status_unknown provider_rejected rights_required
  input_face_not_allowed input_face_required input_content_refused prompt_refused output_content_refused
  copyright_refused content_refused input_media_unsupported input_too_large prompt_too_long request_invalid
  provider_timeout provider_failed provider_busy internal_error`.split(/\s+/));
const terminal = createInterface({ input: process.stdin });
const replies = terminal[Symbol.asyncIterator]();

class ExampleError extends Error {}
const safeCode = value => CODES.has(value) ? value : "request_failed";
const resumeHint = key => `Check the existing request with --resume-key ${key}. Do not start another job.`;
function validId(value) {
  if (typeof value !== "string" || !ID.test(value)) throw new ExampleError("Expected a valid VlogMe UUID.");
  return value;
}
function safeUrl(value) {
  const parsed = new URL(value);
  if (parsed.username || parsed.password || !parsed.hostname ||
      (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && parsed.hostname === "127.0.0.1"))) {
    throw new ExampleError("Expected a direct HTTPS URL.");
  }
  return value;
}

function retryDelay(header, payload, attempt) {
  for (const value of [header, payload?.retry_after_s]) {
    if ((Number.isInteger(value) && value >= 0) || (typeof value === "string" && /^[0-9]+$/.test(value))) {
      const seconds = Number(value);
      if (seconds > 60) throw new ExampleError("Requested delay is longer than this example waits. Try later.");
      return seconds;
    }
  }
  return 2 ** attempt;
}

// Only our API gets the key. Retry the same command, never a changed quote.
async function call(method, path, body, requestId) {
  const headers = { Authorization: `Bearer ${KEY}` };
  if (body) headers["Content-Type"] = "application/json";
  if (requestId) headers["Idempotency-Key"] = requestId;
  const starting = method === "POST" && path === "/api/jobs";
  for (let attempt = 0; attempt < 5; attempt++) {
    let answer;
    try {
      answer = await fetch(API + path, {
        method, headers, redirect: "manual", body: body && JSON.stringify(body), signal: AbortSignal.timeout(90_000),
      });
    } catch {
      if (attempt === 4) throw new ExampleError("No API response. " + (starting ? resumeHint(requestId) : "Try later."));
      await sleep(2 ** attempt * 1000);
      continue;
    }
    const data = await answer.json().catch(() => null);
    const object = data && typeof data === "object" && !Array.isArray(data) ? data : null;
    if (answer.ok) {
      if (!object) throw new ExampleError("Unexpected API response. " + (starting ? resumeHint(requestId) : "Try later."));
      return object;
    }
    const status = answer.status;
    const code = safeCode(object?.code);
    const retryable = [429, 500, 502, 503, 504].includes(status);
    if (!retryable || attempt === 4) {
      let advice = {
        401: "Check your API key.", 403: "Check the key scopes.",
        402: "If you want more credits, visit https://vlogme.ai/pricing yourself.",
        409: "Check the existing request and review any changed quote before further action.",
        410: "Read the current catalogue.", 429: "Try later.",
      }[status] ?? "";
      if (starting) {
        if (status === 429) advice = "Wait for the service, then check the existing request.";
        advice += " " + resumeHint(requestId);
      }
      throw new ExampleError(`HTTP ${status} (${code}). ${advice}`.trim());
    }
    let delay;
    try { delay = retryDelay(answer.headers.get("Retry-After"), object, attempt); }
    catch (error) { throw new ExampleError(error.message + (starting ? " " + resumeHint(requestId) : "")); }
    await sleep(delay * 1000);
  }
}

async function preflight(write) {
  if (!KEY) throw new ExampleError("Set VLOGME_API_KEY first.");
  safeUrl(API);
  const scopes = (await call("GET", "/api/me")).token?.scopes;
  if (!Array.isArray(scopes) || !scopes.includes("read") || (write && !scopes.includes("write"))) {
    throw new ExampleError(write ? "Use an API key with read and write access to start jobs."
      : "Use an API key with read access to resume.");
  }
  console.log("API key verified.");
}

async function ask(question) {
  process.stdout.write(question);
  const { value = "" } = await replies.next();
  return value.trim().toLowerCase() === "y";
}

async function prepareFile(value, kind) {
  if (ID.test(value)) return value;
  const mime = TYPES[extname(value).toLowerCase()] ?? "";
  const limit = kind === "image" ? 10 * 1024 * 1024 : 5_000_000;
  const info = await stat(value).catch(() => null);
  if (!mime.startsWith(kind + "/") || !info?.isFile() || info.size < 1 || info.size > limit) {
    throw new ExampleError(`Choose a supported, nonempty ${kind} file within the size limit, or a Lab ID.`);
  }
  const data = await readFile(value);
  if (!data.length || data.length > limit) throw new ExampleError("File size is outside the allowed limit.");
  return { title: basename(value), mime, data };
}

async function upload(source, kind) {
  if (typeof source === "string") {
    const asset = await call("GET", `/api/assets/${source}`);
    if (asset.kind !== kind || asset.status !== "ready") throw new ExampleError(`Choose a ready ${kind} from your Lab.`);
    return source;
  }
  const { title, mime, data } = source;
  const intent = await call("POST", "/api/assets/intent", {
    title, mime_type: mime, bytes: data.length,
    content_sha256: createHash("sha256").update(data).digest("hex"),
  }, randomUUID());
  const assetId = validId(intent.asset.id);
  if (intent.asset.status === "ready") return assetId;
  // A signed URL is already the permission. No key or redirect follows it.
  const put = await fetch(safeUrl(intent.upload.put_url), {
    method: "PUT", body: data, headers: { "Content-Type": mime },
    redirect: "manual", signal: AbortSignal.timeout(90_000),
  }).catch(() => { throw new ExampleError("Upload did not complete."); });
  if (!put.ok) throw new ExampleError(`Upload refused (HTTP ${put.status}).`);
  const ready = await call("POST", `/api/assets/${assetId}/complete`);
  if (ready.status !== "ready") throw new ExampleError("Upload is not ready.");
  return assetId;
}

async function waitFor(jobId) {
  validId(jobId);
  const deadline = Date.now() + 30 * 60_000;
  console.log(`Job: ${jobId}. Resume with --resume ${jobId}.`);
  while (Date.now() < deadline) {
    const job = await call("GET", `/api/jobs/${jobId}?wait=30`);
    const status = job.status;
    if (status === "succeeded") { validId(job.result_asset_id); return job; }
    if (status === "needs_review") throw new ExampleError(`Job needs review; credits stay reserved. Resume ${jobId} later; do not start it again.`);
    if (status === "failed") throw new ExampleError(`Job failed (${safeCode(job.error_code)}); eligible credits are returned. Review before any new job.`);
    if (status === "partial") throw new ExampleError(`Job ended partial; some results may be available and eligible missing-part credits returned. Read job ${jobId}; do not start it again.`);
    if (!["queued", "running", "waiting_provider"].includes(status)) throw new ExampleError(`Unexpected job state. Resume ${jobId} later; do not start it again.`);
    await sleep(retryDelay(null, job, 2) * 1000);
  }
  throw new ExampleError(`Job still running. Resume ${jobId} later; do not start it again.`);
}

async function run(label, kind, input, webhook) {
  const quote = await call("POST", "/api/jobs/quote", { kind, input });
  if (!Number.isInteger(quote.credits) || quote.credits < 0 || typeof quote.quote_fingerprint !== "string" || !quote.quote_fingerprint) {
    throw new ExampleError("Unexpected quote. Nothing was started.");
  }
  if (!await ask(`${label}: ${quote.credits} credits. Start this job? [y/N] `)) {
    throw new ExampleError("Not started. This job was not charged; any earlier approved job is unchanged.");
  }
  const requestId = randomUUID();
  console.log(`Idempotency-Key: ${requestId}. Save it to resume if needed.`);
  const job = await call("POST", "/api/jobs", {
    kind, input, quoted_credits: quote.credits, quote_fingerprint: quote.quote_fingerprint,
    ...(webhook ? { webhook_url: webhook } : {}),
  }, requestId);
  if (typeof job.id !== "string" || !ID.test(job.id)) throw new ExampleError("Unexpected job response. " + resumeHint(requestId));
  return waitFor(job.id);
}

async function download(job) {
  const assetId = validId(job.result_asset_id);
  const result = await call("GET", `/api/assets/${assetId}/download?purpose=download`);
  const extensions = new Map([["audio/mpeg", ".mp3"], ["audio/mp4", ".m4a"], ["audio/wav", ".wav"],
    ["audio/ogg", ".ogg"], ["video/mp4", ".mp4"]]);
  const extension = extensions.get(result.asset?.mime_type) ?? (job.kind === "audio" ? ".mp3" : ".mp4");
  // Never turn a remote file name into a local path or replace a user's existing file.
  const prefix = job.kind === "video" ? "talking-photo" : "vlogme-result";
  const file = `${prefix}-${assetId.slice(0, 8)}${extension}`;
  if (existsSync(file)) throw new ExampleError("Result file already exists; nothing was overwritten.");
  const temporary = file + "." + randomUUID() + ".part";
  let output;
  try {
    const answer = await fetch(safeUrl(result.download_url), {
      redirect: "manual", signal: AbortSignal.timeout(90_000),
    });
    if (!answer.ok) throw new ExampleError(`Download refused (HTTP ${answer.status}).`);
    output = await open(temporary, "wx");
    await pipeline(Readable.fromWeb(answer.body), output.createWriteStream());
    await link(temporary, file);
  } catch (error) {
    if (error instanceof ExampleError) throw error;
    if (error.code === "EEXIST") throw new ExampleError("Result file already exists; nothing was overwritten.");
    throw new ExampleError("Download did not complete. Resume the existing job to try later.");
  } finally {
    if (output) {
      await output.close().catch(() => {});
      await unlink(temporary).catch(() => {});
    }
  }
  console.log("Result saved as", file);
}

async function main() {
  const args = process.argv.slice(2);
  if (["--resume", "--resume-key"].includes(args[0])) {
    if (args.length !== 2) throw new ExampleError("Use --resume JOB_ID or --resume-key IDEMPOTENCY_KEY.");
    let identity = validId(args[1]);
    await preflight(false);
    if (args[0] === "--resume-key") {
      const { jobs } = await call("GET", `/api/jobs?idempotency_key=${identity}&limit=2`);
      if (!Array.isArray(jobs) || jobs.length !== 1) throw new ExampleError("No unique existing job found. Check later; nothing new was started.");
      identity = validId(jobs[0].id);
    }
    return download(await waitFor(identity));
  }
  if (args.length > 3 || args[0]?.startsWith("--")) {
    throw new ExampleError("Use PHOTO [TEXT_OR_AUDIO] [VOICE_ID], or --resume JOB_ID / --resume-key IDEMPOTENCY_KEY.");
  }
  await preflight(true);
  const [photo = "photo.webp", speech = "Hi! This photo talks.", voice] = args;
  const recorded = ID.test(speech) || !!TYPES[extname(speech).toLowerCase()] || existsSync(speech);
  if (!await ask("Do you have permission to use the adult photo and voice, with no public figure or impersonation? [y/N] ")) {
    throw new ExampleError("Stopped. No files were sent and no job was started.");
  }
  const portrait = await prepareFile(photo, "image");
  const audio = recorded ? await prepareFile(speech, "audio") : null;
  if (!recorded && (!speech.trim() || speech.trim().length > 5000)) throw new ExampleError("Choose some speech text (at most 5000 characters).");
  const portraitId = await upload(portrait, "image");
  let audioId;
  if (recorded) audioId = await upload(audio, "audio");
  else {
    console.log("Speech and video are separate jobs. Review and approve each quote; the video is quoted after speech is ready.");
    const voiceId = voice ?? (await call("GET", "/api/voices")).voices[0]?.voice_id;
    if (typeof voiceId !== "string") throw new ExampleError("No voice available; choose a recording.");
    const speechJob = await run("Speech", "audio", { workflow: "voice", model_id: "eleven_v3", voice_id: voiceId, text: speech });
    audioId = speechJob.result_asset_id;
  }
  const videoJob = await run("Talking photo", "video", {
    workflow: "talking_avatar", model_id: "portrait_avatar", asset_id: portraitId,
    audio_asset_id: audioId, rights_confirmed: true,
  }, process.env.VLOGME_WEBHOOK_URL);
  await download(videoJob);
}

try { await main(); }
catch (error) {
  console.error(error instanceof ExampleError ? error.message : "Input, network or response could not be read. Keep any displayed request ID to resume.");
  process.exitCode = 1;
} finally { terminal.close(); }
