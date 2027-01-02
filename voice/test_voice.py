"""Unit tests for Mochi's 100% local voice layer (stdlib unittest, zero extra deps)."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

_VOICE_DIR = Path(__file__).resolve().parent
if str(_VOICE_DIR) not in sys.path:
    sys.path.insert(0, str(_VOICE_DIR))

import barge_in  # noqa: E402
import platform_audio  # noqa: E402
import transcribe_once  # noqa: E402
import voice_daemon  # noqa: E402


class FakeAudioPlatform(platform_audio.AudioPlatform):
    name = "fake"

    def __init__(self) -> None:
        self.spoken: list[str] = []
        self.stop_calls: int = 0

    def is_tts_available(self) -> bool:
        return True

    def speak(self, text: str, blocking: bool = True) -> bool:
        self.spoken.append(text)
        return True

    def stop_speaking(self) -> None:
        self.stop_calls += 1


class FakeHttpResponse:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._body = body
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> "FakeHttpResponse":
        return self

    def __exit__(self, *args: object) -> None:
        return None


class TestSilenceDetection(unittest.TestCase):
    def test_compute_rms_and_is_silent(self) -> None:
        self.assertEqual(voice_daemon.compute_rms([]), 0.0)
        self.assertAlmostEqual(voice_daemon.compute_rms([0.0, 0.0, 0.0]), 0.0)
        self.assertAlmostEqual(voice_daemon.compute_rms([0.5, -0.5, 0.5, -0.5]), 0.5)
        self.assertTrue(voice_daemon.is_silent([0.001, -0.002, 0.0], threshold=0.015))
        self.assertFalse(voice_daemon.is_silent([0.1, -0.1, 0.1], threshold=0.015))

    def test_silence_detector_stops_after_trailing_silence(self) -> None:
        detector = voice_daemon.SilenceDetector(
            rms_threshold=0.02,
            trailing_silence_sec=0.2,
            frame_duration_sec=0.1,
            max_record_sec=5.0,
            initial_silence_timeout_sec=1.0,
        )
        # Initial silence before speech
        self.assertFalse(detector.feed(0.005))
        # Speech frames
        self.assertFalse(detector.feed(0.08))
        self.assertTrue(detector.speech_detected)
        self.assertFalse(detector.feed(0.06))
        # First trailing silence frame (0.1s < 0.2s)
        self.assertFalse(detector.feed(0.003))
        # Second trailing silence frame (0.2s >= 0.2s) -> stop!
        self.assertTrue(detector.feed(0.002))

    def test_silence_detector_times_out_without_speech(self) -> None:
        detector = voice_daemon.SilenceDetector(
            rms_threshold=0.02,
            trailing_silence_sec=0.5,
            frame_duration_sec=0.25,
            max_record_sec=5.0,
            initial_silence_timeout_sec=0.5,
        )
        self.assertFalse(detector.feed(0.001))
        self.assertTrue(detector.feed(0.001))
        self.assertFalse(detector.speech_detected)

    def test_silence_detector_caps_at_max_record_sec(self) -> None:
        detector = voice_daemon.SilenceDetector(
            rms_threshold=0.02,
            trailing_silence_sec=1.0,
            frame_duration_sec=0.5,
            max_record_sec=1.0,
        )
        self.assertFalse(detector.feed(0.2))
        self.assertTrue(detector.feed(0.2))


class TestWakeWordStripping(unittest.TestCase):
    def test_strips_common_prefixes_case_insensitively(self) -> None:
        self.assertEqual(voice_daemon.strip_wake_word("Hey Mochi, what time is it?"), "what time is it?")
        self.assertEqual(voice_daemon.strip_wake_word("HEY MOCHI! open notepad"), "open notepad")
        self.assertEqual(voice_daemon.strip_wake_word("mochi: play music"), "play music")
        self.assertEqual(voice_daemon.strip_wake_word("Ok Mochi - set a timer"), "set a timer")
        self.assertEqual(voice_daemon.strip_wake_word("  Hey Mochi  "), "")

    def test_preserves_text_without_wake_word(self) -> None:
        self.assertEqual(voice_daemon.strip_wake_word("What is the weather today?"), "What is the weather today?")
        self.assertEqual(voice_daemon.strip_wake_word("mochizuki report"), "mochizuki report")


class TestServerRequestsAndAuth(unittest.TestCase):
    def test_headers_and_payload(self) -> None:
        headers = voice_daemon.build_auth_headers("secret-token-123")
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["Authorization"], "Bearer secret-token-123")

        payload = voice_daemon.build_chat_payload("what time is it?", thread_id="t-1")
        self.assertEqual(payload, {"text": "what time is it?", "source": "voice", "threadId": "t-1"})

    def test_send_chat_request_sends_auth_payload_and_parses_sse(self) -> None:
        captured: dict[str, object] = {}

        def fake_urlopen(req: object, timeout: float = 0) -> FakeHttpResponse:
            captured["url"] = req.full_url  # type: ignore[attr-defined]
            captured["method"] = req.get_method()  # type: ignore[attr-defined]
            captured["headers"] = {k.lower(): v for k, v in req.header_items()}  # type: ignore[attr-defined]
            captured["body"] = json.loads(req.data.decode("utf-8"))  # type: ignore[attr-defined]
            sse = (
                'event: say\ndata: {"text": "It is 3:15 PM."}\n\n'
                'event: done\ndata: {"threadId": "thr-42", "status": "complete"}\n\n'
            ).encode("utf-8")
            return FakeHttpResponse(sse, status=200)

        res = voice_daemon.send_chat_request(
            "http://127.0.0.1:8787",
            "tok-abc",
            "what time is it?",
            urlopen_fn=fake_urlopen,
        )
        self.assertEqual(captured["url"], "http://127.0.0.1:8787/chat")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["headers"]["authorization"], "Bearer tok-abc")  # type: ignore[index]
        self.assertEqual(captured["headers"]["content-type"], "application/json")  # type: ignore[index]
        self.assertEqual(captured["body"], {"text": "what time is it?", "source": "voice"})
        self.assertEqual(res["say"], "It is 3:15 PM.")
        self.assertEqual(res["thread_id"], "thr-42")
        self.assertIsNone(res["error"])

    def test_send_kill_request_uses_bearer_token(self) -> None:
        captured: dict[str, object] = {}

        def fake_urlopen(req: object, timeout: float = 0) -> FakeHttpResponse:
            captured["url"] = req.full_url  # type: ignore[attr-defined]
            captured["method"] = req.get_method()  # type: ignore[attr-defined]
            captured["headers"] = {k.lower(): v for k, v in req.header_items()}  # type: ignore[attr-defined]
            return FakeHttpResponse(b'{"ok":true,"killed":true}', status=200)

        ok = voice_daemon.send_kill_request("http://127.0.0.1:8787", "tok-kill", urlopen_fn=fake_urlopen)
        self.assertTrue(ok)
        self.assertEqual(captured["url"], "http://127.0.0.1:8787/pc/kill")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["headers"]["authorization"], "Bearer tok-kill")  # type: ignore[index]


class TestMuteAndKillSwitch(unittest.TestCase):
    def test_mute_toggle_suppresses_tts_and_cancels_speech(self) -> None:
        plat = FakeAudioPlatform()
        daemon = voice_daemon.VoiceDaemon(
            server_url="http://127.0.0.1:8787",
            token="tok-1",
            platform=plat,
            muted=False,
        )
        self.assertTrue(daemon.speak_reply("Hello there"))
        self.assertEqual(plat.spoken, ["Hello there"])

        self.assertTrue(daemon.toggle_mute())
        self.assertEqual(plat.stop_calls, 1)
        self.assertFalse(daemon.speak_reply("Should not be spoken"))
        self.assertEqual(plat.spoken, ["Hello there"])

        self.assertFalse(daemon.toggle_mute())
        self.assertTrue(daemon.speak_reply("Back on"))
        self.assertEqual(plat.spoken, ["Hello there", "Back on"])

    def test_kill_switch_stops_listening_cancels_tts_and_calls_server(self) -> None:
        plat = FakeAudioPlatform()
        kill_calls: list[tuple[str, str | None]] = []

        def fake_kill(url: str, token: str | None) -> bool:
            kill_calls.append((url, token))
            return True

        daemon = voice_daemon.VoiceDaemon(
            server_url="http://127.0.0.1:8787",
            token="tok-secret",
            platform=plat,
            kill_fn=fake_kill,
        )
        daemon.listening = True
        ok = daemon.trigger_kill_switch()

        self.assertTrue(ok)
        self.assertTrue(daemon.killed)
        self.assertFalse(daemon.listening)
        self.assertEqual(plat.stop_calls, 1)
        self.assertEqual(kill_calls, [("http://127.0.0.1:8787", "tok-secret")])
        self.assertFalse(daemon.speak_reply("Ignored after kill"))
        self.assertIsNone(daemon.handle_transcript("Hey Mochi, hello"))


class TestWindowsAudioPlatformSafety(unittest.TestCase):
    def test_speak_passes_text_via_env_var_not_command_interpolation(self) -> None:
        plat = platform_audio.WindowsAudioPlatform(powershell_exe="powershell.exe")
        fake_proc = mock.MagicMock()
        fake_proc.poll.return_value = 0

        with mock.patch("platform_audio.os.name", "nt"), mock.patch(
            "platform_audio.subprocess.Popen", return_value=fake_proc
        ) as popen_mock:
            dangerous_text = 'Hello $(Start-Process calc) "world"'
            started = plat.speak(dangerous_text, blocking=True)

        self.assertTrue(started)
        popen_mock.assert_called_once()
        cmd_args = popen_mock.call_args.args[0]
        env_passed = popen_mock.call_args.kwargs["env"]
        self.assertEqual(env_passed["MOCHI_TTS_TEXT"], dangerous_text)
        # Ensure the untrusted text is NOT present in the PowerShell command line itself.
        self.assertNotIn("Start-Process", " ".join(cmd_args))


class TestTranscribeOnce(unittest.TestCase):
    def test_a_cancelled_recording_is_thrown_away(self) -> None:
        import contextlib
        import io
        import time
        import types
        from unittest import mock

        import transcribe_once

        heard: list[object] = []

        class Frame:
            def reshape(self, _shape: int) -> "Frame":
                return self

            def copy(self) -> "Frame":
                return self

        class Stream:
            def __enter__(self) -> "Stream":
                return self

            def __exit__(self, *_exc: object) -> None:
                pass

            def close(self) -> None:
                pass

            def read(self, _frames: int) -> tuple[Frame, bool]:
                time.sleep(0.01)
                return Frame(), False

        class Model:
            def __init__(self, *_args: object, **_kwargs: object) -> None:
                pass

            def transcribe(self, audio: object, **_kwargs: object) -> None:
                heard.append(audio)

        def commands():
            yield "start\n"
            time.sleep(0.1)
            yield "cancel\n"
            yield "stop\n"

        modules = {
            "numpy": types.SimpleNamespace(),
            "sounddevice": types.SimpleNamespace(InputStream=lambda **_kwargs: Stream()),
            "faster_whisper": types.SimpleNamespace(WhisperModel=Model),
        }
        out = io.StringIO()
        with mock.patch.dict(sys.modules, modules), mock.patch.object(sys, "stdin", commands()), contextlib.redirect_stdout(out):
            self.assertEqual(transcribe_once.run_worker(), 0)
        self.assertEqual(heard, [])
        self.assertEqual(out.getvalue().count("MOCHI_JSON:"), 1)
        self.assertIn("Nothing recorded", out.getvalue())

    def test_transcribe_audio_strips_wake_word_and_uses_vad_false(self) -> None:
        calls: list[dict[str, object]] = []

        class FakeSeg:
            def __init__(self, text: str) -> None:
                self.text = text

        class FakeModel:
            def transcribe(self, audio: object, **kwargs: object):
                calls.append(kwargs)
                return [FakeSeg("Hey Mochi, what time is it?")], None

        fake_audio = [0.1] * 8000
        res = transcribe_once.transcribe_audio(fake_audio, model_factory=lambda _name: FakeModel())
        self.assertEqual(res, {"ok": True, "text": "what time is it?"})
        self.assertEqual(calls[0]["vad_filter"], False)

    def test_transcribe_audio_rejects_silence_hallucinations_and_low_confidence(self) -> None:
        class Seg:
            def __init__(self, text: str, no_speech_prob: float = 0.0, avg_logprob: float = -0.2) -> None:
                self.text = text
                self.no_speech_prob = no_speech_prob
                self.avg_logprob = avg_logprob

        class FakeModel:
            def __init__(self, segs) -> None:
                self._segs = segs

            def transcribe(self, audio: object, **kwargs: object):
                return self._segs, None

        fake_audio = [0.1] * 8000
        res_hall = transcribe_once.transcribe_audio(
            fake_audio, model_factory=lambda _n: FakeModel([Seg("Thank you.")])
        )
        self.assertFalse(res_hall["ok"])

        res_low = transcribe_once.transcribe_audio(
            fake_audio,
            model_factory=lambda _n: FakeModel([Seg("Open notepad", no_speech_prob=0.8)]),
        )
        self.assertFalse(res_low["ok"])

        res_logprob = transcribe_once.transcribe_audio(
            fake_audio,
            model_factory=lambda _n: FakeModel([Seg("Random noise", avg_logprob=-1.5)]),
        )
        self.assertFalse(res_logprob["ok"])

    def test_transcribe_audio_short_clip_returns_error(self) -> None:
        res = transcribe_once.transcribe_audio([0.0] * 100)
        self.assertFalse(res["ok"])
        self.assertIn("No speech detected", res["error"])


class TestBargeInAndReplyChannel(unittest.TestCase):
    def test_barge_in_stops_tts_immediately(self) -> None:
        stopped = []
        self.assertFalse(barge_in.handle_barge_in(0.05, is_speaking=False, stop_tts_fn=lambda: stopped.append(True)))
        self.assertFalse(barge_in.handle_barge_in(0.01, is_speaking=True, stop_tts_fn=lambda: stopped.append(True)))
        self.assertTrue(barge_in.handle_barge_in(0.06, is_speaking=True, stop_tts_fn=lambda: stopped.append(True)))
        self.assertEqual(stopped, [True])

    def test_reply_channel_chooses_short_spoken_for_locate(self) -> None:
        ch = barge_in.choose_reply_channel("Where's export?", has_overlay_highlight=True)
        self.assertTrue(ch["speak"])
        self.assertEqual(ch["short_text"], "Right here.")
        silent = barge_in.choose_reply_channel("stop", has_overlay_highlight=False)
        self.assertFalse(silent["speak"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
