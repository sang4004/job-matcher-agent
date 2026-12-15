"""Owner-only adapter; install after the existing Telegram owner and mention checks."""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

_RUN_LOCK = asyncio.Lock()
_ROOM_RECEIPT = "telegram-fixture-8246.json"
_SEARCH = "탐색이"
_VERIFY = "검증이"
_ALLOWED = re.compile(
    r"https://(?:www\.wanted\.co\.kr/wd/\d+|(?:www|m)\.jobkorea\.co\.kr/Recruit/GI_Read/\d+"
    r"|(?:www|m)\.saramin\.co\.kr/(?:zf_user/jobs/relay/view|job-search/view|recruit/view)\?rec_idx=\d+"
    r"|career\.rememberapp\.co\.kr/job/posting/\d+|(?:www\.)?groupby\.kr/positions/\d+"
    r"|careers\.daangn\.com/jobs/role/\d+)(?:/?)(?:[?&][^\s]*)?$", re.I
)

def classify(role, prompt):
    parts = prompt.strip().split()
    if role == _SEARCH and parts == ["진행", "테스트"]:
        return "demo"
    if role == _SEARCH and parts == ["찾아줘"]:
        return "search"
    if role == _VERIFY and parts and parts[0] == "검토해줘":
        return "link" if len(parts) == 2 and _ALLOWED.fullmatch(parts[1]) else "invalid_link"
    return None

_STAGES = {
    "history_started": "기존 지원 내역 확인 중",
    "collect_started": "탐색이 · 공고 수집 중",
    "lookup_started": "공고 원문 확인 중",
    "intake_ready": "중복과 지원 완료 제외 · 후보 {n}건",
    "screen_started": "탐색이 · 후보 {n}건 1차 분석 중",
    "screen_complete": "탐색이 · 심층 검증 대상 {n}건",
    "review_started": "검증이 · {n}번 공고 검토 중",
    "review_held": "검증이 · {n}번 보류, 초안 생략",
    "review_skipped": "검증이 · {n}번 제외",
    "review_recommended": "검증이 · {n}번 지원 추천",
    "draft_started": "수정이 · {n}번 초안 작성 중",
    "final_started": "검증이 · {n}번 초안 최종 검증 중",
    "draft_verified": "검증이 · {n}번 초안 검증 통과",
    "draft_blocked": "검증이 · {n}번 초안 보류",
    "item_error": "{n}번 처리 중단 · 자동 재시도 안 함",
    "notion_started": "노션 · 결과 {n}건 저장 중",
    "notion_partial": "노션 · {n}건 확인, 일부 저장 중단",
    "notion_complete": "노션 · 결과 {n}건 저장 완료",
}
_PREFIX = b"JOB_PROGRESS "


def stage_line(raw):
    if len(raw) > 180 or not raw.startswith(_PREFIX):
        return None
    try:
        event = json.loads(raw[len(_PREFIX):])
        if not isinstance(event, dict) or set(event) - {"stage", "count"}:
            return None
        label = _STAGES.get(event.get("stage"))
        count = event.get("count")
        if not label:
            return None
        if "{n}" in label:
            if type(count) is not int or not 0 <= count <= 40:
                return None
            return label.format(n=count)
        return label if count is None else None
    except (TypeError, UnicodeError, ValueError):
        return None


class Progress:
    def __init__(self, update, *, demo=False, clock=time.monotonic):
        self.update = update
        self.title = "[모의 진행 테스트]" if demo else "[이직 공고 진행]"
        self.clock = clock
        self.last = float("-inf")
        self.lines = []

    def render(self, final=None):
        history = "\n".join("· " + line for line in self.lines[-10:])
        return (self.title + ("\n" + history if history else "") +
                ("\n\n" + final if final else ""))[:3800]

    async def tick(self, label):
        if self.lines and self.lines[-1] == label:
            return
        self.lines.append(label)
        if self.clock() - self.last >= 1.5:
            self.last = self.clock()
            try:
                await asyncio.wait_for(self.update(self.render()), timeout=4)
            except Exception:
                # A Telegram rate limit or edit timeout never cancels or retries the worker.
                pass


class ResultText(str):
    pass


def _worker_env(demo):
    allow = {"PATH","SYSTEMROOT","WINDIR","USERPROFILE","HOME","LOCALAPPDATA","APPDATA","TEMP","TMP","COMSPEC","PATHEXT"}
    if not demo:
        allow |= {"PILOT_WORKFLOW_ENABLED","PILOT_LIVE_CALLS_APPROVED","PILOT_WORKFLOW_CONFIG","PILOT_WORKFLOW_RESULTS",
            "PILOT_NOTION_TOKEN","PILOT_SARAMIN_ACCESS_KEY","PILOT_BRIDGE_TOKEN","PILOT_PREVIEW_AUTOMATION_SECRET",
            "PILOT_JOB_MATCH_APPROVED","JOB_MATCH_READONLY_DATABASE_URL"}
    return {k:v for k,v in os.environ.items() if k.upper() in allow}


async def _mark_shown(repo,run_id):
    node=shutil.which("node")
    if not node:
        return False
    script=repo/"pipeline"/"pilot"/"workflow-runner.mjs"
    proc=await asyncio.create_subprocess_exec(node,str(script),"--mark-shown",run_id,cwd=repo,env=_worker_env(False),
        stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    try:
        out,_=await asyncio.wait_for(proc.communicate(),timeout=30)
        return proc.returncode==0 and json.loads(out).get("ok") is True
    except (OSError,ValueError,asyncio.TimeoutError):
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        return False


async def _launch(repo, role, prompt, run_id, progress, *, demo=False):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node missing")
    script = repo / "pipeline" / "pilot" / "workflow-runner.mjs"
    # Demo cannot inherit any service credentials or invoke the real workflow entry.
    env = _worker_env(demo)
    args = ["--progress-demo"] if demo else [role,prompt,run_id]
    proc = await asyncio.create_subprocess_exec(node,str(script),*args,cwd=repo,env=env,
        stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    async def stages():
        while raw := await proc.stderr.readline():
            label = stage_line(raw)
            if label:
                await progress.tick(label)
    try:
        result, _ = await asyncio.wait_for(asyncio.gather(proc.stdout.read(), stages()), timeout=1550)
        await proc.wait()
    except BaseException:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        raise
    if len(result) > 15_000:
        raise RuntimeError("invalid message length")
    payload = json.loads(result)
    if not isinstance(payload.get("message"),str):
        raise RuntimeError("message unavailable")
    message=ResultText(payload["message"][:3000])
    message.delivery_pending=payload.get("ok") is True and payload.get("deliveryPending") is True
    return message


def bound_room(receipt):
    try:
        data=json.loads(Path(receipt).read_text(encoding="utf-8"))
        cid=data.get("chat_id")
        return cid if data.get("fixture") is True and type(cid) is int and cid<0 else None
    except (OSError, ValueError, AttributeError):
        return None


async def maybe_workflow(update, prompt, role, repo, fixture_receipt=None):
    """The calling bridge has already checked the owner's user ID and the exact bot mention."""
    route = classify(role,prompt)
    if not route:
        return False
    root = Path(repo).resolve(strict=True)
    receipt = Path(fixture_receipt) if fixture_receipt else root / ".pilot-runs" / _ROOM_RECEIPT
    # The room was verified during the owner's earlier Telegram fixture run.
    cid = bound_room(receipt)
    if cid is None or update.effective_chat.id != cid:
        return True
    if route == "invalid_link":
        await update.message.reply_text("검토해줘 뒤에 지원되는 원문 링크 하나를 붙여주세요.")
        return True
    demo = route == "demo"
    if not demo and (os.environ.get("PILOT_WORKFLOW_ENABLED") != "1" or (os.environ.get("PILOT_LIVE_CALLS_APPROVED") != "yes" and os.environ.get("PILOT_JOB_MATCH_APPROVED") != "yes")):
        await update.message.reply_text("실공고 연결은 준비 중이에요. 유료 호출이나 노션 저장은 하지 않았어요.")
        return True
    if _RUN_LOCK.locked():
        await update.message.reply_text("이미 공고를 검토하고 있어요.")
        return True
    async with _RUN_LOCK:
        reply = await update.message.reply_text("진행 표시를 모의 테스트해요." if demo else "공고를 확인하고 있어요.")
        async def render(text):
            await reply.edit_text(text,disable_web_page_preview=True)
        progress = Progress(render,demo=demo)
        try:
            mid = update.message.message_id
            if not isinstance(mid, int) or mid<=0:
                raise ValueError("message id not verified")
            message = await _launch(root,role,prompt,f"tg-{mid}",progress,demo=demo)
        except (OSError,ValueError,RuntimeError,asyncio.TimeoutError):
            message = "실행을 완료하지 못했어요. 자동으로 재시도하지 않았어요."
        await render(progress.render(message))
        if not demo and getattr(message,"delivery_pending",False):
            try:
                await _mark_shown(root,f"tg-{mid}")
            except (OSError,ValueError,RuntimeError):
                # A reserved but uncertain delivery stays suppressed until reconciled.
                pass
    return True
