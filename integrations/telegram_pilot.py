"""Opt-in adapter for the owner's existing python-telegram-bot bridge."""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

_PROCESS_LOCK = asyncio.Lock()
_WANTED = re.compile(r"^https://www\.wanted\.co\.kr/wd/\d+$")


def summary(result):
    prefix = "[가상 공고 테스트] " if result.get("fixture") else ""
    status = result.get("status")
    if status == "busy":
        return prefix + "이미 분석 중이에요."
    if status in {"empty", "no_match"}:
        return prefix + "이번 실행에는 검토할 새 공고가 없어요. 이전 결과는 재전송하지 않았어요."
    if status != "complete":
        return prefix + "이번 실행에서 공고 수집 또는 분석을 완료하지 못했어요."
    rows = [prefix + "이번 공고 검토", "실행 ID: " + str(result.get("runId", ""))[:36]]
    labels = {"recommend": "검토 추천", "hold": "보류", "skip": "제외"}
    facts = {"closed": "마감", "unknown": "모집 상태 미확인", "open": "원티드 모집 상태 확인"}
    for item in result.get("candidates", [])[:3]:
        job = item.get("job", {})
        url = job.get("url", "")
        row = f'{labels.get(item.get("decision"), "보류")} | {job.get("company", "")} {job.get("title", "")}'
        rows.append(row.replace("\n", " ")[:170] + " (" + facts.get(item.get("verification"), "미확인") + ")")
        if _WANTED.fullmatch(url):
            rows.append(url)
    if result.get("draft"):
        rows.append("수정 초안 1개를 우상 PC의 실행별 결과 파일에 저장했어요. 원본과 지원서는 변경하지 않았어요.")
    if result.get("failures"):
        rows.append("일부 검토 또는 초안 작성이 실패했어요.")
    usage = result.get("usage", {})
    if usage and isinstance(usage.get("estimatedUsd"), (int, float)):
        rows.append(f'Gemini {usage["calls"]}회 · 예상 ${usage["estimatedUsd"]:.4f}')
    return "\n".join(rows)


def _execute(root, mode):
    node = shutil.which("node")
    if not node or mode not in {"fixture", "live"}:
        raise RuntimeError("Invalid pilot runtime")
    root = Path(root).resolve(strict=True)
    script = root / "pipeline" / "pilot" / "run.mjs"
    env = {k: v for k, v in os.environ.items() if k in {
        "PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "USERPROFILE", "HOME", "LOCALAPPDATA", "TEMP", "TMP",
        "PLAYWRIGHT_BROWSERS_PATH", "PILOT_ENABLE_PAID", "PILOT_GEMINI_API_KEY", "PILOT_PROFILE_PATH", "PILOT_RESULTS_DIR",
    }}
    args = [node, "--import", "tsx", str(script), "--live"] if mode == "live" else [node, str(script), "--fixture"]
    completed = subprocess.run(args, cwd=root, env=env, capture_output=True,
        text=True, encoding="utf-8", timeout=360, check=False)
    return json.loads(completed.stdout)


async def maybe_handle_pilot(update, prompt, is_search_bot):
    """Call after the existing owner guard and mention stripping, before model execution."""
    if not is_search_bot or prompt.strip() != "찾아줘":
        return False
    root = os.environ.get("PILOT_MATCHER_DIR")
    mode = os.environ.get("PILOT_TELEGRAM_MODE", "")
    chat_id = os.environ.get("PILOT_TELEGRAM_CHAT_ID")
    if not root or not chat_id or mode not in {"fixture", "live"}:
        return False
    if str(update.effective_chat.id) != chat_id:
        return False
    if _PROCESS_LOCK.locked():
        await update.message.reply_text("이미 공고를 분석하고 있어요.")
        return True
    async with _PROCESS_LOCK:
        progress = await update.message.reply_text("공고를 찾고 있어요.")
        try:
            output = await asyncio.to_thread(_execute, root, mode)
            message = summary(output)
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
            message = "공고 실행을 완료하지 못했어요. 이전 결과를 보내지는 않았어요."
        await progress.edit_text(message)
    return True
