"""Owner-only adapter; install after the existing Telegram owner and mention checks."""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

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
    if role == _SEARCH and parts == ["찾아줘"]:
        return "search"
    if role == _VERIFY and parts and parts[0] == "검토해줘":
        return "link" if len(parts) == 2 and _ALLOWED.fullmatch(parts[1]) else "invalid_link"
    return None

def _launch(repo, role, prompt, run_id):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node missing")
    script = repo / "pipeline" / "pilot" / "workflow-runner.mjs"
    # Do not inherit the Gemini key or unrelated application credentials.
    allow = {"PATH","SYSTEMROOT","WINDIR","USERPROFILE","HOME","LOCALAPPDATA","APPDATA","TEMP","TMP","COMSPEC","PATHEXT",
        "PILOT_WORKFLOW_ENABLED","PILOT_LIVE_CALLS_APPROVED","PILOT_WORKFLOW_CONFIG","PILOT_WORKFLOW_RESULTS",
        "PILOT_NOTION_TOKEN","PILOT_SARAMIN_ACCESS_KEY","PILOT_BRIDGE_TOKEN","PILOT_PREVIEW_AUTOMATION_SECRET"}
    env = {k:v for k,v in os.environ.items() if k.upper() in allow}
    proc = subprocess.run([node,str(script),role,prompt,run_id],cwd=repo,capture_output=True,encoding="utf-8",
        timeout=1550,check=False,shell=False,env=env,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    payload = json.loads(proc.stdout)
    if not isinstance(payload.get("message"),str):
        raise RuntimeError("message unavailable")
    return payload["message"][:3750]

async def maybe_workflow(update, prompt, role, repo, fixture_receipt=None):
    """The calling bridge has already checked the owner's user ID and the exact bot mention."""
    route = classify(role,prompt)
    if not route:
        return False
    root = Path(repo).resolve(strict=True)
    receipt = Path(fixture_receipt) if fixture_receipt else root / ".pilot-runs" / _ROOM_RECEIPT
    # Never fall through to the general agent for structured commands when this room is unbound.
    try:
        data = json.loads(receipt.read_text(encoding="utf-8"))
        if data.get("fixture") is not True or update.effective_chat.id != data.get("chat_id"):
            return True
    except (OSError, ValueError, AttributeError):
        return True
    if route == "invalid_link":
        await update.message.reply_text("검토해줘 뒤에 지원되는 원문 링크 하나를 붙여주세요.")
        return True
    if os.environ.get("PILOT_WORKFLOW_ENABLED") != "1" or os.environ.get("PILOT_LIVE_CALLS_APPROVED") != "yes":
        await update.message.reply_text("실공고 연결은 준비 중이에요. 유료 호출이나 노션 저장은 하지 않았어요.")
        return True
    if _RUN_LOCK.locked():
        await update.message.reply_text("이미 공고를 검토하고 있어요.")
        return True
    async with _RUN_LOCK:
        reply = await update.message.reply_text("공고를 확인하고 있어요.")
        try:
            mid = update.message.message_id
            if not isinstance(mid, int) or mid<=0:
                raise ValueError("message id not verified")
            message = await asyncio.to_thread(_launch,root,role,prompt, f"tg-{mid}")
        except (OSError,ValueError,RuntimeError,subprocess.TimeoutExpired):
            message = "실행을 완료하지 못했어요. 자동으로 재시도하지 않았어요."
        await reply.edit_text(message,disable_web_page_preview=True)
    return True
