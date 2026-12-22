# Mochi Local Voice Layer

100% local voice daemon for Mochi on Windows (zero cloud audio):

- **TTS:** Windows native SAPI (`System.Speech.Synthesis.SpeechSynthesizer`) via `platform_audio.py` (no extra packages required).
- **STT:** Offline `faster-whisper` (`base.en` by default).
- **Wake-word / Push-to-Talk:** Uses `openwakeword` when installed; automatically falls back to global push-to-talk (`Ctrl+Shift+Space` via `pynput`) or terminal Enter-to-talk.
- **Global Kill Switch (`Ctrl+Shift+K`):** Immediately stops mic capture, cancels local TTS, and sends `POST http://127.0.0.1:8787/pc/kill` with the Bearer token from `../server/.device-token`.

## Quick Start

1. **Check your environment** (works with Python stdlib only, no mic needed):
   ```powershell
   python voice/voice_daemon.py --check
   ```
2. **Test the server + local SAPI TTS path** (with the Mochi server running on `127.0.0.1:8787`):
   ```powershell
   python voice/voice_daemon.py --once "What time is it?"
   ```
   Add `--mute` to skip speaking the reply.
3. **Install optional local mic & STT packages** for live voice capture:
   ```powershell
   pip install -r voice/requirements.txt
   python voice/voice_daemon.py
   ```

## Windows Microphone Permission

If microphone capture is silent or blocked on Windows:

1. Open **Settings → Privacy & security → Microphone**.
2. Turn ON **Microphone access** and **Let desktop apps access your microphone**.
3. Ensure your preferred microphone is set as the default input device in **Settings → System → Sound**.

## Why Push-to-Talk Is Used on Python 3.14

`openwakeword` (and its ONNX/audio dependencies) may not ship prebuilt Windows wheels for Python 3.14 yet. Rather than failing to start or requiring a cloud wake-word service, `voice_daemon.py` checks for `openwakeword` at startup and cleanly falls back to:

- **Global Push-to-Talk (`Ctrl+Shift+Space`)** when `pynput` is installed, or
- **Terminal Enter-to-Talk** when running without `pynput`.

## Hotkeys & Controls

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Space` | Push-to-talk (records until silence) |
| `Ctrl+Shift+K` | **Global Kill Switch** (stops mic & TTS, calls `POST /pc/kill`) |
| `Ctrl+Shift+M` | Toggle local TTS mute |

## Tests

Runs with Python's built-in `unittest` (zero extra installs):

```powershell
python voice/test_voice.py
```
