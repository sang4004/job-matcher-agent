import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from telegram_pilot import maybe_handle_pilot

ROOT = Path(__file__).resolve().parents[1]


def event(chat_id=-123):
    progress = SimpleNamespace(edit_text=AsyncMock())
    message = SimpleNamespace(reply_text=AsyncMock(return_value=progress))
    return SimpleNamespace(effective_chat=SimpleNamespace(id=chat_id), message=message), progress


class PilotTest(IsolatedAsyncioTestCase):
    async def test_bridge_to_real_node_fixture_exposes_summary_not_draft(self):
        update, progress = event()
        with TemporaryDirectory() as directory, patch.dict(os.environ, {
            "PILOT_MATCHER_DIR": str(ROOT), "PILOT_RESULTS_DIR": directory,
            "PILOT_TELEGRAM_CHAT_ID": "-123", "PILOT_TELEGRAM_MODE": "fixture",
        }):
            self.assertTrue(await maybe_handle_pilot(update, "찾아줘", True))
            [path] = Path(directory).glob("*.json")
            run = json.loads(path.read_text(encoding="utf8"))
            message = progress.edit_text.await_args.args[0]
            self.assertIn(run["runId"], message)
            self.assertIn("가상 공고 테스트", message)
            self.assertIn("초안 1개", message)
            self.assertNotIn(run["draft"]["text"], message)
            self.assertEqual(run["usage"]["estimatedUsd"], 0)

    async def test_does_not_run_outside_designated_chat_or_bot(self):
        update, _ = event(chat_id=-999)
        other, _ = event()
        with patch.dict(os.environ, {"PILOT_MATCHER_DIR": str(ROOT),
            "PILOT_TELEGRAM_CHAT_ID": "-123", "PILOT_TELEGRAM_MODE": "fixture"}):
            self.assertFalse(await maybe_handle_pilot(update, "찾아줘", True))
            self.assertFalse(await maybe_handle_pilot(other, "찾아줘", False))
            self.assertFalse(await maybe_handle_pilot(other, "다른 요청", True))
        update.message.reply_text.assert_not_called()
        other.message.reply_text.assert_not_called()
