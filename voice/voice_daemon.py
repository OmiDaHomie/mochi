"""100% local voice daemon for Mochi (zero cloud audio).

Features:
- Local wake-word (`openwakeword`) when installed, with clean fallback to
  global push-to-talk (`Ctrl+Shift+Space` via `pynput`) or terminal Enter-to-talk.
- Global Kill Switch (`Ctrl+Shift+K`) that immediately stops listening, cancels
  local TTS, and sends `POST /pc/kill` with the server Bearer token.
- Local microphone capture with RMS silence detection (`sounddevice` + `numpy`)
  and 100% offline transcription (`faster-whisper`).
- Local Windows SAPI TTS (`System.Speech.Synthesis.SpeechSynthesizer`) via
  `platform_audio.py`, with `--mute` and runtime mute toggle (`Ctrl+Shift+M`).
- `--check` self-test and `--once "text"` end-to-end test mode (zero extra deps).
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Sequence

# Support running as `python voice/voice_daemon.py` or importing as `voice.voice_daemon`.
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from platform_audio import AudioPlatform, WindowsAudioPlatform, get_audio_platform  # noqa: E402

DEFAULT_SERVER_URL = "http://127.0.0.1:8787"
DEFAULT_TOKEN_PATH = _THIS_DIR.parent / "server" / ".device-token"
DEFAULT_WAKE_WORDS = ("hey mochi", "ok mochi", "okay mochi", "mochi")
DEFAULT_SAMPLE_RATE = 16000
DEFAULT_FRAME_SEC = 0.05  # 50 ms frames
DEFAULT_RMS_THRESHOLD = 0.015
DEFAULT_TRAILING_SILENCE_SEC = 1.2
DEFAULT_MAX_RECORD_SEC = 15.0

OPTIONAL_VOICE_LIBS: tuple[tuple[str, str], ...] = (
    ("openwakeword", "local wake-word detection"),
    ("faster_whisper", "offline speech-to-text"),
    ("sounddevice", "local microphone capture"),
    ("numpy", "audio frame processing"),
    ("pynput", "global push-to-talk & kill-switch hotkeys"),
)


def load_device_token(token_path: Path | str | None = None) -> str | None:
    """Read the Bearer token from `../server/.device-token` (or MOCHI_DEVICE_TOKEN)."""
    env_token = os.environ.get("MOCHI_DEVICE_TOKEN", "").strip()
    if env_token:
        return env_token
    path = Path(token_path) if token_path is not None else DEFAULT_TOKEN_PATH
    try:
        if path.is_file():
            token = path.read_text(encoding="utf-8").strip()
            return token or None
    except OSError:
        return None
    return None


def strip_wake_word(text: str, wake_words: Sequence[str] = DEFAULT_WAKE_WORDS) -> str:
    """Strip a leading wake-word prefix (case-insensitive) and following punctuation."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    # Match longest wake phrases first so "hey mochi" wins over "mochi".
    ordered = sorted((w.strip() for w in wake_words if w.strip()), key=len, reverse=True)
    for phrase in ordered:
        pattern = r"^\s*" + re.escape(phrase) + r"(?:[\s,:;!?\-]+|$)"
        match = re.match(pattern, cleaned, flags=re.IGNORECASE)
        if match:
            return cleaned[match.end() :].strip()
    return cleaned


def compute_rms(samples: Sequence[float] | Any) -> float:
    """Compute Root Mean Square energy of audio samples (works with list or numpy array)."""
    if samples is None:
        return 0.0
    # Flatten numpy arrays if passed without requiring numpy at import time.
    if hasattr(samples, "size"):
        if int(samples.size) == 0:
            return 0.0
        flat = samples.reshape(-1)
        total = float((flat.astype("float64") ** 2).mean())
        return math.sqrt(max(0.0, total))

    n = len(samples)
    if n == 0:
        return 0.0
    acc = 0.0
    for s in samples:
        v = float(s)
        acc += v * v
    return math.sqrt(acc / n)


def is_silent(samples: Sequence[float] | Any, threshold: float = DEFAULT_RMS_THRESHOLD) -> bool:
    """Return True if the frame's RMS energy is below `threshold`."""
    return compute_rms(samples) < threshold


class SilenceDetector:
    """Tracks speech onset and trailing silence to decide when to stop recording."""

    def __init__(
        self,
        rms_threshold: float = DEFAULT_RMS_THRESHOLD,
        trailing_silence_sec: float = DEFAULT_TRAILING_SILENCE_SEC,
        frame_duration_sec: float = DEFAULT_FRAME_SEC,
        max_record_sec: float = DEFAULT_MAX_RECORD_SEC,
        initial_silence_timeout_sec: float = 5.0,
    ) -> None:
        self.rms_threshold = rms_threshold
        self.trailing_silence_sec = trailing_silence_sec
        self.frame_duration_sec = frame_duration_sec
        self.max_record_sec = max_record_sec
        self.initial_silence_timeout_sec = initial_silence_timeout_sec
        self.reset()

    def reset(self) -> None:
        self.speech_detected = False
        self.elapsed_sec = 0.0
        self.trailing_silence = 0.0

    def feed(self, rms: float) -> bool:
        """Feed one frame's RMS value. Returns True when recording should stop."""
        self.elapsed_sec += self.frame_duration_sec
        if rms >= self.rms_threshold:
            self.speech_detected = True
            self.trailing_silence = 0.0
        else:
            self.trailing_silence += self.frame_duration_sec

        if self.elapsed_sec >= self.max_record_sec:
            return True
        if self.speech_detected and self.trailing_silence >= self.trailing_silence_sec:
            return True
        if not self.speech_detected and self.elapsed_sec >= self.initial_silence_timeout_sec:
            return True
        return False


def build_auth_headers(token: str | None, json_body: bool = True) -> dict[str, str]:
    """Build HTTP headers for Mochi server requests."""
    headers: dict[str, str] = {}
    if json_body:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def build_chat_payload(text: str, thread_id: str | None = None) -> dict[str, Any]:
    """Build JSON payload for `POST /chat`."""
    payload: dict[str, Any] = {"text": text, "source": "voice"}
    if thread_id:
        payload["threadId"] = thread_id
    return payload


def parse_sse_events(raw_text: str) -> list[dict[str, Any]]:
    """Parse text/event-stream blocks into `[{'event': str, 'data': Any}, ...]`."""
    events: list[dict[str, Any]] = []
    event_name = "message"
    data_lines: list[str] = []

    for line in raw_text.replace("\r\n", "\n").split("\n"):
        if line == "":
            if data_lines:
                raw_data = "\n".join(data_lines)
                try:
                    parsed: Any = json.loads(raw_data)
                except json.JSONDecodeError:
                    parsed = raw_data
                events.append({"event": event_name, "data": parsed})
                event_name = "message"
                data_lines = []
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event_name = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].strip())

    if data_lines:
        raw_data = "\n".join(data_lines)
        try:
            parsed = json.loads(raw_data)
        except json.JSONDecodeError:
            parsed = raw_data
        events.append({"event": event_name, "data": parsed})
    return events


def extract_say_from_response(raw_text: str) -> tuple[str, str | None, str | None]:
    """Extract `(say_text, thread_id, error_message)` from SSE or JSON response."""
    stripped = (raw_text or "").strip()
    if not stripped:
        return "", None, None

    # Handle plain JSON response if returned instead of SSE.
    if stripped.startswith("{"):
        try:
            obj = json.loads(stripped)
            if isinstance(obj, dict):
                say = str(obj.get("say") or obj.get("text") or "").strip()
                thread_id = obj.get("threadId") if isinstance(obj.get("threadId"), str) else None
                error = obj.get("error") if isinstance(obj.get("error"), str) else None
                return say, thread_id, error
        except json.JSONDecodeError:
            pass

    say_parts: list[str] = []
    thread_id: str | None = None
    error_msg: str | None = None
    for ev in parse_sse_events(raw_text):
        etype = ev.get("event")
        data = ev.get("data")
        if etype == "say":
            if isinstance(data, dict) and isinstance(data.get("text"), str):
                say_parts.append(data["text"].strip())
            elif isinstance(data, str):
                say_parts.append(data.strip())
        elif etype == "done" and isinstance(data, dict):
            if isinstance(data.get("threadId"), str):
                thread_id = data["threadId"]
        elif etype == "error":
            if isinstance(data, dict) and isinstance(data.get("message"), str):
                error_msg = data["message"]
            elif isinstance(data, str):
                error_msg = data

    return " ".join(p for p in say_parts if p), thread_id, error_msg


def send_chat_request(
    server_url: str,
    token: str | None,
    text: str,
    thread_id: str | None = None,
    timeout: float = 60.0,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    """Send `{ text, source: 'voice' }` to `POST /chat` and return parsed reply + timing."""
    url = f"{server_url.rstrip('/')}/chat"
    payload = build_chat_payload(text, thread_id=thread_id)
    body = json.dumps(payload).encode("utf-8")
    headers = build_auth_headers(token, json_body=True)
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")

    started = time.perf_counter()
    with urlopen_fn(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    elapsed_ms = int(round((time.perf_counter() - started) * 1000))

    say, new_thread_id, error_msg = extract_say_from_response(raw)
    return {
        "say": say,
        "thread_id": new_thread_id or thread_id,
        "elapsed_ms": elapsed_ms,
        "error": error_msg,
    }


def send_kill_request(
    server_url: str,
    token: str | None,
    timeout: float = 5.0,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> bool:
    """Send `POST /pc/kill` with Bearer token. Returns True on HTTP 2xx."""
    url = f"{server_url.rstrip('/')}/pc/kill"
    headers = build_auth_headers(token, json_body=True)
    req = urllib.request.Request(url, data=b"{}", headers=headers, method="POST")
    try:
        with urlopen_fn(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            return 200 <= int(status) < 300
    except Exception:
        return False


def check_server_health(
    server_url: str,
    token: str | None,
    timeout: float = 3.0,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> tuple[bool, Any]:
    """Check `GET /health` with Bearer token."""
    url = f"{server_url.rstrip('/')}/health"
    headers = build_auth_headers(token, json_body=False)
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urlopen_fn(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return True, json.loads(raw)
    except urllib.error.HTTPError as exc:
        return False, f"HTTP {exc.code} ({exc.reason})"
    except Exception as exc:
        return False, str(exc)


def check_optional_libs() -> dict[str, bool]:
    """Check which optional local voice libraries are installed."""
    return {name: (importlib.util.find_spec(name) is not None) for name, _ in OPTIONAL_VOICE_LIBS}


class VoiceDaemon:
    """Local wake-word / push-to-talk voice loop for Mochi."""

    def __init__(
        self,
        server_url: str = DEFAULT_SERVER_URL,
        token: str | None = None,
        platform: AudioPlatform | None = None,
        muted: bool = False,
        whisper_model_name: str = "base.en",
        rms_threshold: float = DEFAULT_RMS_THRESHOLD,
        trailing_silence_sec: float = DEFAULT_TRAILING_SILENCE_SEC,
        chat_fn: Callable[..., dict[str, Any]] = send_chat_request,
        kill_fn: Callable[..., bool] = send_kill_request,
    ) -> None:
        self.server_url = server_url.rstrip("/")
        self.token = token
        self.platform = platform or get_audio_platform()
        self.muted = muted
        self.whisper_model_name = whisper_model_name
        self.rms_threshold = rms_threshold
        self.trailing_silence_sec = trailing_silence_sec
        self._chat_fn = chat_fn
        self._kill_fn = kill_fn

        self.killed = False
        self.listening = False
        self.thread_id: str | None = None
        self._stop_event = threading.Event()
        self._busy_lock = threading.Lock()
        self._whisper_model: Any = None

    def toggle_mute(self) -> bool:
        """Toggle runtime TTS mute state; cancels active speech when muting."""
        self.muted = not self.muted
        if self.muted:
            self.platform.stop_speaking()
        state = "MUTED" if self.muted else "UNMUTED"
        print(f"[voice] TTS {state}")
        return self.muted

    def trigger_kill_switch(self) -> bool:
        """Immediately stop listening, cancel local TTS, and call `POST /pc/kill`."""
        self.killed = True
        self.listening = False
        self._stop_event.set()
        self.platform.stop_speaking()
        ok = self._kill_fn(self.server_url, self.token)
        status = "acknowledged by server" if ok else "local stop complete (server unreachable)"
        print(f"[voice] KILL SWITCH ACTIVATED (Ctrl+Shift+K) - {status}")
        return ok

    def speak_reply(self, text: str) -> bool:
        """Speak Mochi's reply via local SAPI TTS unless muted or killed."""
        clean = (text or "").strip()
        if not clean or self.muted or self.killed:
            return False
        return self.platform.speak(clean, blocking=True)

    def handle_transcript(self, raw_text: str, strip_wake: bool = True) -> dict[str, Any] | None:
        """Send a transcribed utterance to `/chat`, print reply + timing, and speak it."""
        if self.killed:
            return None
        cleaned = strip_wake_word(raw_text) if strip_wake else (raw_text or "").strip()
        if not cleaned:
            print("[voice] Empty transcript after wake-word strip; ignoring.")
            return None

        print(f"[you]   {cleaned}")
        try:
            result = self._chat_fn(
                self.server_url,
                self.token,
                cleaned,
                thread_id=self.thread_id,
            )
        except Exception as exc:
            print(f"[voice] Server request failed: {exc}")
            return None

        if result.get("thread_id"):
            self.thread_id = result["thread_id"]
        say = (result.get("say") or "").strip()
        elapsed_ms = result.get("elapsed_ms", 0)
        if result.get("error"):
            print(f"[mochi] Error: {result['error']} ({elapsed_ms}ms)")
            return result

        print(f"[mochi] {say or '(no spoken reply)'} ({elapsed_ms}ms)")
        if say and not self.killed:
            self.speak_reply(say)
        return result

    def _get_whisper_model(self) -> Any:
        if self._whisper_model is None:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]

            print(f"[voice] Loading local faster-whisper model '{self.whisper_model_name}'...")
            self._whisper_model = WhisperModel(self.whisper_model_name, device="cpu", compute_type="int8")
        return self._whisper_model

    def record_until_silence(self) -> Any:
        """Record 16kHz mono float32 audio from local mic until trailing silence."""
        import numpy as np  # type: ignore[import-not-found]
        import sounddevice as sd  # type: ignore[import-not-found]

        frame_samples = int(DEFAULT_SAMPLE_RATE * DEFAULT_FRAME_SEC)
        detector = SilenceDetector(
            rms_threshold=self.rms_threshold,
            trailing_silence_sec=self.trailing_silence_sec,
            frame_duration_sec=DEFAULT_FRAME_SEC,
            max_record_sec=DEFAULT_MAX_RECORD_SEC,
        )
        chunks: list[Any] = []
        self.listening = True
        print("[voice] Listening... (speak now)")
        try:
            with sd.InputStream(
                samplerate=DEFAULT_SAMPLE_RATE,
                channels=1,
                dtype="float32",
                blocksize=frame_samples,
            ) as stream:
                while not self.killed and not self._stop_event.is_set():
                    data, _ = stream.read(frame_samples)
                    frame = data.copy()
                    chunks.append(frame)
                    if detector.feed(compute_rms(frame)):
                        break
        finally:
            self.listening = False

        if not chunks or not detector.speech_detected:
            return None
        return np.concatenate(chunks, axis=0).reshape(-1)

    def transcribe_audio(self, audio: Any) -> str:
        """Transcribe recorded float32 16kHz audio 100% locally with faster-whisper."""
        model = self._get_whisper_model()
        segments, _ = model.transcribe(audio, language="en", vad_filter=True)
        return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()

    def capture_and_process_once(self) -> None:
        """Record one utterance, transcribe locally, query server, and speak reply."""
        if self.killed or not self._busy_lock.acquire(blocking=False):
            return
        try:
            audio = self.record_until_silence()
            if audio is None or self.killed:
                print("[voice] No speech detected.")
                return
            text = self.transcribe_audio(audio)
            if text:
                self.handle_transcript(text, strip_wake=True)
            else:
                print("[voice] Could not transcribe speech.")
        except Exception as exc:
            print(f"[voice] Voice capture error: {exc}")
        finally:
            self._busy_lock.release()

    def run(self) -> int:
        """Start the interactive local voice daemon (wake-word -> hotkey -> Enter fallback)."""
        libs = check_optional_libs()
        missing_audio = [k for k in ("sounddevice", "numpy", "faster_whisper") if not libs.get(k)]
        if missing_audio:
            print(
                f"[voice] Missing local mic/STT libraries: {', '.join(missing_audio)}.\n"
                f"        Install with: pip install -r voice/requirements.txt\n"
                f"        Or test text->server->TTS now with: python voice/voice_daemon.py --once \"What time is it?\""
            )
            return 1

        # Attempt local wake-word if installed; otherwise explain fallback clearly.
        if libs.get("openwakeword"):
            print("[voice] openwakeword is installed; wake-word detection enabled (plus push-to-talk).")
        else:
            py_ver = f"{sys.version_info.major}.{sys.version_info.minor}"
            print(
                f"[voice] openwakeword not installed (Python {py_ver} may lack prebuilt wheels); "
                "falling back to push-to-talk."
            )

        if libs.get("pynput"):
            return self._run_with_global_hotkeys()

        print(
            "[voice] pynput not installed; falling back to terminal Enter-to-talk "
            "(install pynput for global Ctrl+Shift+Space & Ctrl+Shift+K hotkeys)."
        )
        return self._run_terminal_loop()

    def _run_with_global_hotkeys(self) -> int:
        from pynput import keyboard  # type: ignore[import-not-found]

        print("[voice] Global hotkeys active:")
        print("        Ctrl+Shift+Space : Push-to-talk")
        print("        Ctrl+Shift+K     : Global Kill Switch (stop mic/TTS + POST /pc/kill)")
        print("        Ctrl+Shift+M     : Toggle local TTS mute")
        print("        Press Ctrl+C in this terminal to exit.")

        def on_ptt() -> None:
            threading.Thread(target=self.capture_and_process_once, daemon=True).start()

        def on_kill() -> None:
            self.trigger_kill_switch()

        def on_mute() -> None:
            self.toggle_mute()

        hotkeys = keyboard.GlobalHotKeys(
            {
                "<ctrl>+<shift>+<space>": on_ptt,
                "<ctrl>+<shift>+k": on_kill,
                "<ctrl>+<shift>+m": on_mute,
            }
        )
        hotkeys.start()
        try:
            while not self._stop_event.is_set():
                time.sleep(0.2)
        except KeyboardInterrupt:
            print("\n[voice] Exiting.")
        finally:
            hotkeys.stop()
            self.platform.stop_speaking()
        return 0

    def _run_terminal_loop(self) -> int:
        print("[voice] Terminal Push-to-Talk ready:")
        print("        Press [Enter] to talk | 'm' + Enter to mute/unmute | 'k' + Enter for Kill Switch | 'q' to quit")
        try:
            while not self.killed and not self._stop_event.is_set():
                cmd = input("[voice]> ").strip().lower()
                if cmd == "q":
                    break
                if cmd == "m":
                    self.toggle_mute()
                elif cmd == "k":
                    self.trigger_kill_switch()
                    break
                else:
                    self.capture_and_process_once()
        except (KeyboardInterrupt, EOFError):
            print("\n[voice] Exiting.")
        finally:
            self.platform.stop_speaking()
        return 0


def run_check(server_url: str, token_path: Path) -> int:
    """Verify Python version, optional voice libs, server token & /health, and local TTS."""
    print("=== Mochi Local Voice Check ===")
    print(f"Python:   {sys.version.split()[0]} ({sys.executable})")

    libs = check_optional_libs()
    print("Optional local voice libraries:")
    for name, desc in OPTIONAL_VOICE_LIBS:
        status = "installed" if libs[name] else "missing"
        extra = ""
        if name == "openwakeword" and not libs[name]:
            extra = " (push-to-talk fallback active)"
        print(f"  - {name:15s}: {status} ({desc}){extra}")

    token = load_device_token(token_path)
    if token:
        print(f"Token:    found at {token_path} ({len(token)} chars)")
    else:
        print(f"Token:    missing ({token_path} not found; start server once to generate)")

    healthy, health_info = check_server_health(server_url, token)
    if healthy and isinstance(health_info, dict):
        model = health_info.get("model", "unknown")
        kill_active = health_info.get("killSwitchActive", False)
        print(f"Server:   healthy at {server_url} (model={model}, killSwitchActive={kill_active})")
    else:
        print(f"Server:   unreachable/unhealthy at {server_url} ({health_info})")

    platform = get_audio_platform()
    if isinstance(platform, WindowsAudioPlatform):
        tts_ok, tts_msg = platform.probe_sapi()
        print(f"LocalTTS: {'OK' if tts_ok else 'UNAVAILABLE'} - {tts_msg}")
    else:
        tts_ok = platform.is_tts_available()
        print(f"LocalTTS: {'OK' if tts_ok else 'UNAVAILABLE'} ({platform.name})")

    print("Mode:     100% local (zero cloud audio)")
    return 0 if tts_ok else 1


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Mochi 100% local voice daemon (zero cloud audio).")
    parser.add_argument("--server", default=os.environ.get("MOCHI_SERVER_URL", DEFAULT_SERVER_URL), help="Mochi server URL")
    parser.add_argument(
        "--token-file",
        default=os.environ.get("MOCHI_TOKEN_FILE", str(DEFAULT_TOKEN_PATH)),
        help="Path to server .device-token file",
    )
    parser.add_argument("--check", action="store_true", help="Verify environment, token, server /health, and local TTS")
    parser.add_argument("--once", metavar="TEXT", help="Send one text utterance through /chat + local TTS and exit")
    parser.add_argument("--mute", action="store_true", help="Start with local TTS muted")
    parser.add_argument("--whisper-model", default="base.en", help="Local faster-whisper model name (default: base.en)")
    parser.add_argument("--rms-threshold", type=float, default=DEFAULT_RMS_THRESHOLD, help="Mic RMS speech threshold")
    parser.add_argument(
        "--silence-sec", type=float, default=DEFAULT_TRAILING_SILENCE_SEC, help="Trailing silence seconds to end capture"
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    token_path = Path(args.token_file)

    if args.check:
        return run_check(args.server, token_path)

    token = load_device_token(token_path)
    daemon = VoiceDaemon(
        server_url=args.server,
        token=token,
        muted=args.mute,
        whisper_model_name=args.whisper_model,
        rms_threshold=args.rms_threshold,
        trailing_silence_sec=args.silence_sec,
    )

    if args.once is not None:
        result = daemon.handle_transcript(args.once, strip_wake=False)
        return 0 if result is not None and not result.get("error") else 1

    return daemon.run()


if __name__ == "__main__":
    raise SystemExit(main())
