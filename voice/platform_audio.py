"""OS platform abstraction for 100% local text-to-speech (zero cloud audio)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
from abc import ABC, abstractmethod


class AudioPlatform(ABC):
    """Minimal platform abstraction for local TTS playback."""

    name: str = "unknown"

    @abstractmethod
    def is_tts_available(self) -> bool:
        """Return True if local native TTS can be invoked on this machine."""

    @abstractmethod
    def speak(self, text: str, blocking: bool = True) -> bool:
        """Speak text locally. Returns True if playback started/completed."""

    @abstractmethod
    def stop_speaking(self) -> None:
        """Immediately cancel any in-progress local TTS playback."""


class WindowsAudioPlatform(AudioPlatform):
    """Windows native SAPI TTS via PowerShell System.Speech (100% local)."""

    name = "windows"

    _SAPI_SCRIPT = (
        "Add-Type -AssemblyName System.Speech; "
        "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        "$synth.Speak($env:MOCHI_TTS_TEXT)"
    )

    def __init__(self, powershell_exe: str | None = None) -> None:
        self._powershell = powershell_exe or shutil.which("powershell.exe") or shutil.which("powershell")
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None

    def is_tts_available(self) -> bool:
        return os.name == "nt" and bool(self._powershell)

    def probe_sapi(self, timeout: float = 5.0) -> tuple[bool, str]:
        """Verify System.Speech loads cleanly without speaking audio."""
        if not self.is_tts_available():
            return False, "Windows PowerShell SAPI unavailable on this platform"
        try:
            res = subprocess.run(
                [
                    self._powershell,
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Add-Type -AssemblyName System.Speech; "
                    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                    "Write-Output $s.Voice.Name",
                ],
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            if res.returncode == 0:
                voice_name = (res.stdout or "").strip() or "default SAPI voice"
                return True, f"Windows SAPI ready ({voice_name})"
            err = (res.stderr or res.stdout or "").strip()
            return False, f"Windows SAPI probe failed: {err or res.returncode}"
        except Exception as exc:
            return False, f"Windows SAPI probe error: {exc}"

    def speak(self, text: str, blocking: bool = True) -> bool:
        clean = (text or "").strip()
        if not clean or not self.is_tts_available():
            return False

        self.stop_speaking()

        # Pass text strictly through environment variable (never interpolated into shell command).
        env = os.environ.copy()
        env["MOCHI_TTS_TEXT"] = clean

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            [
                self._powershell,
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                self._SAPI_SCRIPT,
            ],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            text=True,
            creationflags=creationflags,
        )
        with self._lock:
            self._proc = proc

        if blocking:
            try:
                proc.wait()
            finally:
                with self._lock:
                    if self._proc is proc:
                        self._proc = None
        return True

    def stop_speaking(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=1.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


class MacAudioPlatform(AudioPlatform):
    """macOS local TTS stub (placeholder for native `/usr/bin/say`)."""

    name = "macos"

    def __init__(self) -> None:
        self._say_bin = shutil.which("say") if sys.platform == "darwin" else None
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None

    def is_tts_available(self) -> bool:
        return sys.platform == "darwin" and bool(self._say_bin)

    def speak(self, text: str, blocking: bool = True) -> bool:
        clean = (text or "").strip()
        if not clean or not self.is_tts_available():
            return False
        self.stop_speaking()
        proc = subprocess.Popen(
            [self._say_bin, "--", clean],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        with self._lock:
            self._proc = proc
        if blocking:
            try:
                proc.wait()
            finally:
                with self._lock:
                    if self._proc is proc:
                        self._proc = None
        return True

    def stop_speaking(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass


def get_audio_platform() -> AudioPlatform:
    """Return the local AudioPlatform for the current OS."""
    if os.name == "nt" or sys.platform == "win32":
        return WindowsAudioPlatform()
    return MacAudioPlatform()
