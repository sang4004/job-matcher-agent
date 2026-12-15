"""Trusted local entry point. No HTTP listener, webhook or new remote execution service."""
import argparse
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
from telegram_workflow_gate import Progress, _launch, _mark_shown, bound_room, classify


def _dot_id(message_id):
    if not message_id.strip() or len(message_id)>240:
        raise ValueError("stable ChatGPT request ID required")
    return "dot-"+hashlib.sha256(message_id.encode("utf8")).hexdigest()[:24]


async def invoke(args):
    role="검증이" if args.link else "탐색이"
    prompt="검토해줘 "+args.link if args.link else ("진행 테스트" if args.demo else "찾아줘")
    if classify(role,prompt) in {None,"invalid_link"} or (args.link and args.demo):
        raise ValueError("unsupported workflow command")
    if not args.demo and (os.environ.get("PILOT_WORKFLOW_ENABLED")!="1" or
                          os.environ.get("PILOT_LIVE_CALLS_APPROVED")!="yes"):
        raise RuntimeError("live workflow disabled")
    root=Path(args.repo).resolve(strict=True)

    async def chat_only(text):
        print(json.dumps({"stage_summary":text},ensure_ascii=False),flush=True)

    if not args.telegram:
        progress=Progress(chat_only,demo=args.demo)
        final=await _launch(root,role,prompt,_dot_id(args.request_id),progress,demo=args.demo)
        print(json.dumps({"summary":final,"deliveryPending":getattr(final,"delivery_pending",False),"runId":_dot_id(args.request_id)},ensure_ascii=False),flush=True)
        return
    room=bound_room(args.receipt)
    bridge_path=Path(args.bridge).resolve(strict=True)
    if not room or bridge_path.name!="bridge.py":
        raise RuntimeError("an owner-verified Telegram room and existing bridge are required")
    spec=importlib.util.spec_from_file_location("_existing_private_bridge",bridge_path)
    if not spec or not spec.loader:
        raise RuntimeError("bridge module unavailable")
    sys.path.insert(0,str(bridge_path.parent))
    bridge=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    # Pass the existing credential directly to the established bot library; no display, export or new token.
    from telegram import Bot
    async with Bot(token=bridge.BOTS[role]["token"]) as bot:
        reply=await bot.send_message(chat_id=room,text="다츠 요청 · "+("모의 진행 확인" if args.demo else "공고 검토 시작"))
        async def render(text):
            await chat_only(text)
            await reply.edit_text(text,disable_web_page_preview=True)
        progress=Progress(render,demo=args.demo)
        final=await _launch(root,role,prompt,_dot_id(args.request_id),progress,demo=args.demo)
        transferred=True
        try:
            await reply.edit_text(progress.render(final),disable_web_page_preview=True)
        except Exception:
            transferred=False
        marked=None
        if transferred and not args.demo and getattr(final,"delivery_pending",False):
            try:
                marked=await _mark_shown(root,_dot_id(args.request_id))
            except (OSError,ValueError,RuntimeError):
                marked=False
        print(json.dumps({"summary":final,"telegramFinalDelivered":transferred,"recommendationRecorded":marked},ensure_ascii=False),flush=True)


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--repo",required=True);p.add_argument("--request-id",required=True)
    p.add_argument("--link");p.add_argument("--demo",action="store_true")
    p.add_argument("--telegram",action="store_true");p.add_argument("--bridge");p.add_argument("--receipt")
    args=p.parse_args()
    if args.telegram and (not args.bridge or not args.receipt):
        p.error("--telegram requires the existing bridge and verified room receipt")
    try:
        asyncio.run(invoke(args))
    except Exception:
        # No user credentials, raw subprocess logs, URLs or resume excerpts in failure messages.
        print(json.dumps({"error":"연결이 준비되지 않았거나 작업이 중단됐어요. 자동 재시도하지 않았어요."},ensure_ascii=False))
        raise SystemExit(1)


if __name__=="__main__":
    main()
