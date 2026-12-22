"""Barge-in & visual-vs-spoken reply helpers for Mochi's local voice layer.

Zero cloud calls; integrates with VoiceDaemon and the server's /pc/speak/stop endpoint.
"""

from __future__ import annotations

import re
from typing import Callable


def should_barge_in(rms: float, is_speaking: bool, threshold: float = 0.025) -> bool:
    """Return True when user speech energy exceeds threshold while Mochi is speaking."""
    return bool(is_speaking and rms >= threshold)


def handle_barge_in(
    rms: float,
    is_speaking: bool,
    stop_tts_fn: Callable[[], None],
    threshold: float = 0.025,
) -> bool:
    """Immediately stop active TTS playback when the user starts speaking."""
    if should_barge_in(rms, is_speaking, threshold=threshold):
        stop_tts_fn()
        return True
    return False


_LOCATE_RE = re.compile(r"^(?:where(?:'s| is)|show me|point to|highlight)\b", re.IGNORECASE)
_SILENT_RE = re.compile(r"^(?:stop|wait|cancel|quiet|mute)\b", re.IGNORECASE)


def choose_reply_channel(prompt: str, has_overlay_highlight: bool = False) -> dict[str, object]:
    """Decide whether a reply should be spoken briefly, spoken in full, or visual-only."""
    text = (prompt or "").strip()
    if _SILENT_RE.match(text):
        return {"speak": False, "subtitle": text or "Stopped."}
    if has_overlay_highlight and _LOCATE_RE.match(text):
        return {"speak": True, "short_text": "Right here.", "subtitle": "Right here."}
    return {"speak": True, "short_text": None, "subtitle": text}
