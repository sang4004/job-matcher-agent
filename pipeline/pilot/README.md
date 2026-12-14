# 텔레그램 이직방 시범 실행

운영 대시보드, 기존 `pipeline.yml`, Neon DB, Chrome 로그인 세션과 독립적입니다.
별도 테스트 DB를 만들 필요가 없도록 검토 결과는 실행 ID별 로컬 JSON으로 저장합니다.
`feat/telegram-job-pilot` 브랜치에는 자동 Vercel 배포 제외를 설정했습니다. 이 작업을 확인하기 위해 운영 브랜치에 합칠 필요가 없습니다.

## 무과금 확인

Node.js 22.12 이상, Python 3.10 이상. 아래 경로의 fixture에는 가상 공고와 경력만 들어갑니다.

```sh
node --test pipeline/pilot/core.test.mjs
python -m unittest discover -s integrations -p 'test_*.py'
node pipeline/pilot/run.mjs --fixture
node pipeline/pilot/run.mjs --fixture empty
node pipeline/pilot/run.mjs --fixture hold
```

## 로컬 브리지 연결

1. `integrations/telegram_pilot.py`를 브리지의 `bridge.py` 옆에 복사합니다. 기존 소유자 ID 검사와 그룹 멘션 검사는 유지합니다.
2. `from telegram_pilot import maybe_handle_pilot`을 추가합니다. 멘션을 제거해 `prompt`로 만든 뒤, 일반 모델 호출 직전에 `if await maybe_handle_pilot(update, prompt, bot_role == "탐색이"): return`을 추가합니다. 역할 이름이 설정에서 다른 경우 그 이름을 사용합니다.
3. 사용자만 읽을 수 있는 로컬 설정에 `PILOT_MATCHER_DIR`(이 체크아웃의 절대 경로), `PILOT_TELEGRAM_CHAT_ID`(확인한 이직방 ID), `PILOT_TELEGRAM_MODE=fixture`를 지정합니다. 기존 봇 토큰을 이동하거나 저장소에 복사하지 않습니다.
4. 방에서 실제 봇 이름을 멘션해 `@봇이름 찾아줘`를 보냅니다. 초안 본문은 방에 보내지 않고 `.pilot-runs/<실행 ID>.json`에만 저장합니다. Windows에서는 브리지 전용 사용자 폴더의 접근 권한으로 이 디렉터리를 보호합니다. `PILOT_RESULTS_DIR`로 별도 경로를 지정할 수 있습니다.

## 실제 검색 전 확인

- 자동충전과 잔액을 확인하고, 별도로 승인한 뒤에만 `PILOT_TELEGRAM_MODE=live`와 `PILOT_ENABLE_PAID=1`을 설정합니다. 이 모드는 대시보드의 `.env`를 읽지 않습니다. 미리 설정한 키를 프로세스 환경 `PILOT_GEMINI_API_KEY`에 연결할 수 있으며 키 값을 채팅·실행로그·Git에 넣지 않습니다.
- 사용자 전용 프로필 파일을 `PILOT_PROFILE_PATH`로 지정합니다. 형식은 `{profile, search, education, evidence: [{id, body}], seenIds?: ["wanted_123"]}`입니다. `profile`과 `search`는 기존 `lib/types.ts`의 스키마를 따릅니다. 원본 문서 전체 대신 선별한 경력 근거만 넣습니다. 첫 버전은 운영 DB나 Notion과 자동 동기화하지 않습니다.
- `npm ci && npx playwright install chromium` 이후 `node --import tsx pipeline/pilot/run.mjs --live`로 한 건을 확인합니다. 한 실행에서 새 공개 원티드 목록 최대 20건, 상세 페이지 확인 및 심층 분석 최대 3건, 초안 최대 1건입니다. API 호출은 최대 5회이며 실행 결과에 제공된 실제 과금 토큰과 예상 비용을 기록합니다. 비용은 청구 금액 보장이 아닙니다.
- 명시된 마감일/상시채용과 지원 버튼이 확인되지 않으면 보류합니다. 사이트 접근이 거부되면 로그인 우회 없이 중단합니다. 원본 파일 편집과 입사지원은 하지 않습니다. 별도 Codex·Claude 교차 검증은 이 단계에서 켜지지 않습니다.
- 한 실행만 동시에 돌립니다. 강제 종료로 `live.lock`이 남은 경우 실제로 실행 중인 프로세스가 없음을 확인한 뒤 잠금 파일을 정리합니다. `PILOT_TELEGRAM_MODE`를 제거하면 새 경로가 비활성화됩니다.
