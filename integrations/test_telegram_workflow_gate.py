import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from telegram_workflow_gate import Progress, ResultText, classify, maybe_workflow, stage_line
from dot_job_runner import _dot_id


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
                with patch("telegram_workflow_gate._launch",new_callable=AsyncMock,return_value="안전한 요약") as run:
                    await maybe_workflow(update,"찾아줘","탐색이",root,receipt)
                    run.assert_awaited_once()
                    self.assertEqual(run.await_args.args[:4],(root.resolve(),"탐색이","찾아줘","tg-45"))
                    self.assertFalse(run.await_args.kwargs["demo"])
                    reply.edit_text.assert_awaited_once_with("[이직 공고 진행]\n\n안전한 요약",disable_web_page_preview=True)

    async def test_only_structured_frames_and_buffered_timeline(self):
        self.assertIsNone(stage_line(b"secret stderr message"))
        self.assertIsNone(stage_line(b'JOB_PROGRESS {"stage":"review_started","count":3,"prompt":"private"}'))
        self.assertIsNone(stage_line(b'JOB_PROGRESS {"stage":"review_started","count":900}'))
        self.assertIsNone(stage_line(b'JOB_PROGRESS {"stage":"review_started","count":true}'))
        label=stage_line(b'JOB_PROGRESS {"stage":"review_started","count":3}')
        self.assertEqual(label,"검증이 · 3번 공고 검토 중")
        sender=AsyncMock()
        clock=[0]
        p=Progress(sender,clock=lambda:clock[0])
        await p.tick(label)
        await p.tick("수정이 · 3번 초안 작성 중")
        sender.assert_awaited_once()
        clock[0]=2
        await p.tick("검증이 · 3번 초안 최종 검증 중")
        self.assertEqual(sender.await_count,2)
        self.assertIn("수정이",sender.await_args.args[0])
        self.assertIn("완료",p.render("완료"))

    async def test_demo_routes_to_same_worker_without_live_approval(self):
        with TemporaryDirectory() as directory:
            root=Path(directory)
            receipt=root/"fixture.json"
            receipt.write_text(json.dumps({"fixture":True,"chat_id":-7}))
            reply=NS(edit_text=AsyncMock())
            msg=NS(message_id=23,reply_text=AsyncMock(return_value=reply))
            update=NS(effective_chat=NS(id=-7),message=msg)
            with patch.dict("os.environ",{"PILOT_WORKFLOW_ENABLED":"0","PILOT_LIVE_CALLS_APPROVED":"no"}):
                with patch("telegram_workflow_gate._launch",new_callable=AsyncMock,return_value="모의 완료") as run:
                    await maybe_workflow(update,"진행 테스트","탐색이",root,receipt)
                    self.assertTrue(run.await_args.kwargs["demo"])
                    self.assertIn("모의 진행 테스트",reply.edit_text.await_args.args[0])

    async def test_acknowledges_only_after_final_message_is_confirmed(self):
        with TemporaryDirectory() as directory:
            root=Path(directory)
            receipt=root/"fixture.json"
            receipt.write_text(json.dumps({"fixture":True,"chat_id":-7}))
            reply=NS(edit_text=AsyncMock(side_effect=TimeoutError("network")))
            msg=NS(message_id=45,reply_text=AsyncMock(return_value=reply))
            update=NS(effective_chat=NS(id=-7),message=msg)
            result=ResultText("final")
            result.delivery_pending=True
            with patch.dict("os.environ",{"PILOT_WORKFLOW_ENABLED":"1","PILOT_LIVE_CALLS_APPROVED":"yes"}):
                with patch("telegram_workflow_gate._launch",new_callable=AsyncMock,return_value=result):
                    with patch("telegram_workflow_gate._mark_shown",new_callable=AsyncMock) as ack:
                        with self.assertRaises(TimeoutError):
                            await maybe_workflow(update,"찾아줘","탐색이",root,receipt)
                        ack.assert_not_awaited()
                        reply.edit_text.side_effect=None
                        await maybe_workflow(update,"찾아줘","탐색이",root,receipt)
                        ack.assert_awaited_once_with(root.resolve(),"tg-45")

    def test_dot_request_ids_stable_and_separate_from_telegram(self):
        self.assertEqual(_dot_id("Sentinel_demo"),_dot_id("Sentinel_demo"))
        self.assertTrue(_dot_id("Sentinel_demo").startswith("dot-"))
        self.assertNotEqual(_dot_id("Sentinel_demo"),"tg-45")
