"""One-shot 100% local microphone capture + faster-whisper transcription.

Records mono audio until trailing silence (after speech) and prints one
prefixed JSON line to stdout:
  MOCHI_JSON:{"ok": true, "text": "..."} or MOCHI_JSON:{"ok": false, "error": "..."}
Zero cloud audio.
"""

from __future__ import annotations

import json
import os
import sys
import warnings
from pathlib import Path
from typing import Any, Callable

# Keep library/HF warnings off stdout so JSON output is never corrupted.
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
warnings.filterwarnings("ignore")

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from voice_daemon import DEFAULT_SAMPLE_RATE, SilenceDetector, compute_rms, strip_wake_word  # noqa: E402

JSON_PREFIX = "MOCHI_JSON:"


def resample_to_16k(audio: Any, src_rate: int, target_rate: int = DEFAULT_SAMPLE_RATE) -> Any:
    import numpy as np

    if src_rate == target_rate or len(audio) == 0:
        return audio.astype("float32", copy=False)
    duration = len(audio) / float(src_rate)
    target_len = max(1, int(round(duration * target_rate)))
    x_old = np.linspace(0.0, 1.0, num=len(audio), endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
    return np.interp(x_new, x_old, audio).astype("float32")


def _open_stream(sd: Any, samplerate: int, blocksize: int):
    return sd.InputStream(samplerate=samplerate, channels=1, dtype="float32", blocksize=blocksize)


DEFAULT_WHISPER_MODEL = "base.en"
SILENCE_HALLUCINATIONS = {
    "thank you",
    "thanks for watching",
    "thank you for watching",
    "you",
    "bye",
    "say",
    "okay",
    "oh",
    "uh",
    "um",
    "hmm",
}


def record_once(
    max_sec: float = 12.0,
    no_speech_timeout_sec: float = 6.0,
    rms_threshold: float = 0.0032,
    trailing_silence_sec: float = 0.85,
    min_voiced_frames: int = 4,
) -> tuple[Any | None, float]:
    import numpy as np
    import sounddevice as sd

    frame_sec = 0.05
    capture_rate = DEFAULT_SAMPLE_RATE
    try:
        probe = _open_stream(sd, capture_rate, int(capture_rate * frame_sec))
        probe.close()
    except Exception:
        dev = sd.query_devices(kind="input")
        capture_rate = int(dev.get("default_samplerate") or 44100)

    frame_samples = max(160, int(capture_rate * frame_sec))
    detector = SilenceDetector(
        rms_threshold=rms_threshold,
        trailing_silence_sec=trailing_silence_sec,
        frame_duration_sec=frame_sec,
        max_record_sec=max_sec,
        initial_silence_timeout_sec=no_speech_timeout_sec,
    )
    chunks = []
    peak_seen = 0.0
    voiced_frames = 0

    with _open_stream(sd, capture_rate, frame_samples) as stream:
        while True:
            data, _overflowed = stream.read(frame_samples)
            mono = data.reshape(-1).copy()
            chunks.append(mono)
            rms = compute_rms(mono)
            if rms >= rms_threshold:
                voiced_frames += 1
            if rms > peak_seen:
                peak_seen = rms
            if detector.feed(rms):
                break

    if not detector.speech_detected or voiced_frames < min_voiced_frames or not chunks:
        return None, peak_seen

    audio = np.concatenate(chunks)
    if capture_rate != DEFAULT_SAMPLE_RATE:
        audio = resample_to_16k(audio, capture_rate, DEFAULT_SAMPLE_RATE)
    peak = float(np.max(np.abs(audio)))
    if peak > 0.003:
        audio = (audio / peak * 0.6).astype("float32")
    return audio, peak_seen


def is_hallucinated_phrase(text: str) -> bool:
    import re

    cleaned = re.sub(r"[^\w\s]", "", text).strip().lower()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return not cleaned or cleaned in SILENCE_HALLUCINATIONS


def transcribe_audio(
    audio: Any,
    model_name: str = DEFAULT_WHISPER_MODEL,
    model_factory: Callable[[str], Any] | None = None,
) -> dict[str, Any]:
    if audio is None or len(audio) < int(DEFAULT_SAMPLE_RATE * 0.25):
        return {"ok": False, "error": "No speech detected. Try speaking right after clicking the mic."}

    if model_factory is None:
        from faster_whisper import WhisperModel

        model = WhisperModel(model_name, device="cpu", compute_type="int8")
    else:
        model = model_factory(model_name)

    # vad_filter=False prevents Silero VAD from clipping soft speech on low-gain headsets;
    # voiced_frames + no_speech_prob + hallucination filtering handle clicks/noise.
    segments, _info = model.transcribe(
        audio,
        language="en",
        vad_filter=False,
        beam_size=2,
        best_of=1,
        condition_on_previous_text=False,
    )
    seg_list = list(segments)

    kept: list[str] = []
    for seg in seg_list:
        if getattr(seg, "no_speech_prob", 0.0) > 0.65:
            continue
        if getattr(seg, "avg_logprob", 0.0) < -1.05:
            continue
        txt = (getattr(seg, "text", "") or "").strip()
        if txt:
            kept.append(txt)

    raw = " ".join(kept).strip()
    text = strip_wake_word(raw) or raw
    if not text or is_hallucinated_phrase(text):
        return {"ok": False, "error": "Could not make out any words."}
    return {"ok": True, "text": text}


def emit_json(payload: dict[str, Any]) -> None:
    print(f"{JSON_PREFIX}{json.dumps(payload)}", flush=True)


def run_worker(model_name: str = DEFAULT_WHISPER_MODEL) -> int:
    """Persistent warm worker: loads Whisper once and serves `listen`, `start`, and `stop` over stdin."""
    import threading

    import numpy as np
    import sounddevice as sd
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8")

    rec_thread: threading.Thread | None = None
    rec_stop = threading.Event()
    rec_chunks: list[Any] = []
    rec_rate = DEFAULT_SAMPLE_RATE
    rec_error: str | None = None

    def _record_loop() -> None:
        nonlocal rec_rate, rec_error
        frame_sec = 0.05
        capture_rate = DEFAULT_SAMPLE_RATE
        try:
            probe = _open_stream(sd, capture_rate, int(capture_rate * frame_sec))
            probe.close()
        except Exception:
            dev = sd.query_devices(kind="input")
            capture_rate = int(dev.get("default_samplerate") or 44100)
        rec_rate = capture_rate
        frame_samples = max(160, int(capture_rate * frame_sec))
        max_frames = int(60.0 / frame_sec)
        count = 0
        try:
            with _open_stream(sd, capture_rate, frame_samples) as stream:
                while not rec_stop.is_set() and count < max_frames:
                    data, _overflowed = stream.read(frame_samples)
                    rec_chunks.append(data.reshape(-1).copy())
                    count += 1
        except Exception as exc:
            rec_error = str(exc)

    print("MOCHI_READY", flush=True)
    for raw_line in sys.stdin:
        cmd = raw_line.strip().lower()
        if not cmd:
            continue
        if cmd == "quit":
            rec_stop.set()
            if rec_thread and rec_thread.is_alive():
                rec_thread.join(timeout=1.0)
            break
        if cmd == "start":
            if rec_thread and rec_thread.is_alive():
                print("MOCHI_RECORDING", flush=True)
                continue
            rec_chunks = []
            rec_error = None
            rec_stop = threading.Event()
            rec_thread = threading.Thread(target=_record_loop, daemon=True)
            rec_thread.start()
            print("MOCHI_RECORDING", flush=True)
            continue
        if cmd == "stop":
            if rec_thread and rec_thread.is_alive():
                rec_stop.set()
                rec_thread.join(timeout=2.0)
            rec_thread = None
            if rec_error:
                emit_json({"ok": False, "error": rec_error})
                if "portaudio" in rec_error.lower() or "stream" in rec_error.lower() or "device" in rec_error.lower():
                    return 1
                continue
            if not rec_chunks:
                emit_json({"ok": False, "error": "Nothing recorded — try again."})
                continue
            try:
                audio = np.concatenate(rec_chunks)
                rec_chunks = []
                if rec_rate != DEFAULT_SAMPLE_RATE:
                    audio = resample_to_16k(audio, rec_rate, DEFAULT_SAMPLE_RATE)
                peak = float(np.max(np.abs(audio)))
                if peak > 0.002:
                    audio = (audio / peak * 0.6).astype("float32")
                emit_json(transcribe_audio(audio, model_name=model_name, model_factory=lambda _: model))
            except Exception as exc:
                print(f"transcribe_once stop error: {exc}", file=sys.stderr, flush=True)
                emit_json({"ok": False, "error": str(exc)})
            continue
        if cmd == "listen":
            try:
                audio, peak_rms = record_once()
                if audio is None or len(audio) < int(DEFAULT_SAMPLE_RATE * 0.25):
                    emit_json({"ok": False, "error": f"No speech detected (peak={peak_rms:.3f})."})
                else:
                    emit_json(transcribe_audio(audio, model_name=model_name, model_factory=lambda _: model))
            except Exception as exc:
                print(f"transcribe_once worker error: {exc}", file=sys.stderr, flush=True)
                emit_json({"ok": False, "error": str(exc)})
                # Exit on audio/PortAudio errors so server respawns a fresh device session next call.
                if "portaudio" in type(exc).__name__.lower() or "stream" in str(exc).lower() or "device" in str(exc).lower():
                    return 1
    return 0


def main() -> int:
    if "--worker" in sys.argv:
        args = [a for a in sys.argv[1:] if a != "--worker"]
        return run_worker(args[0] if args else DEFAULT_WHISPER_MODEL)
    try:
        audio, peak_rms = record_once()
        if audio is None or len(audio) < int(DEFAULT_SAMPLE_RATE * 0.25):
            emit_json({"ok": False, "error": f"No speech detected (peak={peak_rms:.3f})."})
            return 0

        model_name = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_WHISPER_MODEL
        emit_json(transcribe_audio(audio, model_name=model_name))
        return 0
    except Exception as exc:
        print(f"transcribe_once error: {exc}", file=sys.stderr, flush=True)
        emit_json({"ok": False, "error": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
