import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from telegram_workflow_gate import classify, maybe_workflow


class WorkflowGateTest(IsolatedAsyncioTestCase):
    def test_commands_are_exact(self):
        self.assertEqual(classify("탐색이", "찾아줘"), "search")
        self.assertIsNone(classify("검증이", "찾아줘"))
        self.assertEqual(classify("검증이", "검토해줘 https://careers.daangn.com/jobs/role/6081125003/"), "link")
        self.assertEqual(classify("검증이", "검토해줘 https://www.wanted.co.kr.evil.example/wd/1"), "invalid_link")

    async def test_wrong_room_does_not_message_or_run(self):
        with TemporaryDirectory() as directory:
            root=Path(directory)
            receipt=root/"fixture.json"
            receipt.write_text(json.dumps({"fixture":True,"chat_id":-7}))
            update=NS(effective_chat=NS(id=-8),message=NS(reply_text=AsyncMock()))
            with patch("telegram_workflow_gate._launch") as run:
                self.assertTrue(await maybe_workflow(update,"찾아줘","탐색이",root,receipt))
                run.assert_not_called()
                update.message.reply_text.assert_not_called()

    async def test_authorized_room_is_gated_and_message_id_is_forwarded(self):
        with TemporaryDirectory() as directory:
            root=Path(directory)
            receipt=root/"fixture.json"
            receipt.write_text(json.dumps({"fixture":True,"chat_id":-7}))
            reply=NS(edit_text=AsyncMock())
            msg=NS(message_id=45,reply_text=AsyncMock(return_value=reply))
            update=NS(effective_chat=NS(id=-7),message=msg)
            with patch.dict("os.environ",{"PILOT_WORKFLOW_ENABLED":"0","PILOT_LIVE_CALLS_APPROVED":"no"}):
                with patch("telegram_workflow_gate._launch") as run:
                    self.assertTrue(await maybe_workflow(update,"찾아줘","탐색이",root,receipt))
                    run.assert_not_called()
            with patch.dict("os.environ",{"PILOT_WORKFLOW_ENABLED":"1","PILOT_LIVE_CALLS_APPROVED":"yes"}):
                with patch("telegram_workflow_gate._launch",return_value="안전한 요약") as run:
                    await maybe_workflow(update,"찾아줘","탐색이",root,receipt)
                    run.assert_called_once_with(root.resolve(),"탐색이","찾아줘","tg-45")
                    reply.edit_text.assert_awaited_once_with("안전한 요약",disable_web_page_preview=True)
