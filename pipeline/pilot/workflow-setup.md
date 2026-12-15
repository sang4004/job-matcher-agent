# Telegram → 공고 검색 → 검증·수정·최종 검증 → 노션

별도 브랜치 `pilot/job-workflow-integration`만 사용합니다. `main`, 운영 Neon, 기존 Actions는 수정하지 않습니다. Preview 자동 배포는 꺼져 있습니다. 무료 전체 모의 검증:

```sh
node --import tsx --test pipeline/pilot/*.test.mjs
python -m unittest discover -s integrations -p 'test_*.py'
npm run typecheck
```

## 실제 연결 전 체크

1. 수집 기준: 원티드·잡코리아·사람인·리멤버 각각 최대 10건입니다. 부족하면 허용된 기업 공식 공고와 검토한 그룹바이 공고로 보충하되 40건을 넘기지 않습니다. 직행은 발견 경로이고, 사람이 원문을 확인한 뒤 그 URL을 `reviewedListings`에 대표로 넣습니다. 원티드 403을 우회하거나 로그인 세션을 복사하지 않습니다. 사람인 키가 없어도 실행이 가능하나 공식 API는 호출하지 않습니다. 잡코리아·리멤버의 실제 공급 연결과 그룹바이 자동 수집은 승인된 경로가 생길 때까지 켜지지 않습니다. 제공형 Greenhouse 공개 Job Board GET과 승인된 사람인 API만 수집 어댑터가 있습니다. 공식 피드에서 발견만 한 건의 인원·업무 유형은 검증되기 전까지 순위에 넣지 않습니다.
2. Vercel의 이 테스트 브랜치만 **Preview**로 수동 배포합니다. 이 Preview는 모델 1차 선별만 처리하고, Notion과 DOCX/PDF 원본, DB에 접근하지 않습니다. 서버에 이미 있는 Gemini 키를 재사용하고, 이 브랜치에만 설치한 별도 무작위 64자리 hex 토큰 `PILOT_BRIDGE_TOKEN`으로 로컬 브리지를 인증합니다. 키나 토큰은 채팅, Git, 빌드 로그에 넣지 않습니다. `PILOT_GENERATION_ENABLED=1`을 설정하기 전에는 HTTP 503으로 거절합니다. Vercel 배포 보호가 적용되어 있다면 관리자에게 승인된 서비스 인증을 사용합니다. 없으면 보호를 해제하거나 우회하지 않고 외부 브리지 연결을 보류합니다.
3. 자동 저장은 개인 이직 공고 데이터 소스 한 곳만 공유한 별도 Notion Integration 토큰이 필요합니다. 토큰을 브리지의 비밀 환경 변수 `PILOT_NOTION_TOKEN`으로 설정합니다. Dot 대화의 Notion 연결 토큰이나 운영 DB 자격증명은 재사용하지 않습니다. Notion에 `보조 출처 URL` 속성이 있어야 합니다. 기존 행의 지원 상태와 지원일은 유지합니다. 공유한 직행 링크는 보조 출처에만 보존합니다.
4. 우상 PC 전용 개인 폴더에 설정 JSON을 만들고 `PILOT_WORKFLOW_CONFIG`에 경로를 넣습니다. `reviewedListings`에는 검증한 원문 URL과 우선순위 규칙 입력, `checkedAt` ISO 시간을 넣습니다. 72시간이 넘은 수동 모집 상태는 미확인으로 돌립니다. `companyBoards`에 조회에 동의한 공개 보드의 `{board,company,enabled:true}`를 넣을 수 있어요. 승인된 사람인 키가 생긴 후에만 `saramin:{approved:true,keyword:"프론트엔드"}`과 비밀 `PILOT_SARAMIN_ACCESS_KEY`를 추가합니다. `notionDataSourceId`는 해당 개인 DB의 데이터 소스 ID입니다. `previewScreenUrl`은 특정 Preview의 `/api/job-pilot-screen` 입니다. `codex`, `claude`는 설치 검증된 절대 실행 경로(`.exe` 또는 Node 배포 파일)입니다. `evidence`는 원본 경력기술서 대신 선별한 짧은 사실 `[{id,fact}]`만 사용합니다.
5. `PILOT_WORKFLOW_RESULTS`를 개인 폴더에 두고, 기존 브리지의 소유자 ID·봇 멘션 검사와 모의 테스트 경로 뒤에 `integrations/telegram_workflow_gate.py`의 `await maybe_workflow(update,prompt,bot_role,repo_path,fixture_receipt_path)`를 붙입니다. 현재 이직방 ID를 확인한 모의 테스트 영수증을 사용합니다. `PILOT_WORKFLOW_ENABLED=1`과 `PILOT_LIVE_CALLS_APPROVED=yes`는 실제 40/4 실행 비용과 자료 범위를 승인하기 전엔 설정하지 않습니다.
6. 동일한 텔레그램 요청 ID는 재실행하지 않습니다. 하나의 PC·프로세스 세대·비공개 결과 디렉터리로 운영합니다. 유료 단계 또는 노션 저장이 실패한 경우 새로운 요청부터 만들지 말고 결과 파일과 실제 저장 상태를 확인합니다. 논리 잠금 파일이 남았을 경우 활성 작업이 없는지 먼저 확인합니다. 초안은 최종 근거 검증을 통과한 것만 로컬 실행별 파일로 남고, 방에는 공고 링크·판정·노션 링크만 갑니다. 원본 수정과 실제 지원은 하지 않습니다.

## 두 경로

- `@탐색이 찾아줘`: 승인된 출처 → 중복과 기존 지원 제외 → 40건 이하 Gemini 1차(요청당 최대 20건, 최대 2회) → 상위 4건 이하 Codex 검증 → 추천만 Claude 초안 → 별도 Codex 최종 검증 → Notion 결과. Vercel은 Gemini 첫 단계만 실행합니다.
- `@검증이 검토해줘 [등록된 원문 링크]`: 검색과 Gemini 1차를 생략하고 Codex 검증부터 시작합니다. 아직 확인되지 않은 링크를 입력해도 새 사이트나 로그인에 자동으로 접근하지 않습니다.

## 두 시작점과 진행 표시

Windows 브리지에는 별도 `pilot/job-workflow-progress` 작업본을 사용할 수 있습니다. Vercel Preview의 Gemini 서버는 앞의 `pilot/job-workflow-integration`을 유지합니다.

- 이직방에서 탐색이에게 멘션하고 `진행 테스트`라고 보내면, 키가 없어도 진행만 재생합니다. 실제 분석·지원·노션 저장을 하지 않습니다.
- 다츠가 요청을 받아 실행할 때는 같은 브리지 실행기에 안정적인 ChatGPT 요청 ID로 연결합니다: `python -X utf8 integrations/dot_job_runner.py --repo . --request-id USER_MESSAGE_ID --demo`. `--demo`를 생략하면 라이브 플래그와 기존 설정이 필요한 검색 경로, `--link 원문URL`을 주면 링크 경로입니다. 재실행 중복 ID는 `dot-`으로 별도 추적하되, 실행 잠금과 노션 기록은 텔레그램과 공유합니다.
- 다츠 시작 요청에서 사용자가 이직방 표시를 원하면 `--telegram --bridge <기존 bridge.py 절대경로> --receipt <본인이 검증한 기존 방 영수증>`을 줍니다. 새 토큰 만들기 또는 복사는 필요 없습니다. 이 옵션이 없으면 이직방에 메시지를 보내지 않습니다.
- 진행은 이직방의 시작 메시지 한 개를 수정해 보여줍니다. 텍스트는 등록된 단계와 개수만 사용합니다. 사례 텍스트, 키, 프롬프트, 모델 원본 출력, 초안 본문은 진행에 표시하지 않습니다. 보류면 수정 단계를 건너뛰는 것도 표시됩니다.


## 후보 이력 필드 (기존 데이터 보존)

현재 비공개 공고 트래커에 정확히 다음 이름의 필드를 추가합니다. 지원 이력은 재분류하거나 초기화하지 않습니다. `추천 후보 스냅샷`은 기계용 데이터이므로 보통 뷰에서 숨깁니다.

- `추천 후보 스냅샷`: 텍스트(rich_text)
- `마지막 1차 분석일`: 날짜
- `마지막 추천 표시일`: 날짜

지원할 공고를 고르면 기존 `지원 상태`를 `지원 예정`으로 표시합니다. 목적에 맞지 않으면 `제외`, 접수한 뒤에는 `지원 완료`로 바꿉니다. 표시하지 않은 공고는 기본 상태인 `검토 중`으로 저장되며, 신선한 원문 상태를 가진 공고만 재비교 대상입니다. 기존 행 중 이력 데이터가 없는 공고는 반복 발송 방지를 위해 자동 추천하지 않습니다.

`--mark-shown <runId>`는 텔레그램의 최종 메시지 갱신 성공 뒤에만 수행합니다. 텔레그램 없이 다츠에서 실행하면 결과 발송이 성공한 뒤 동일한 확인을 호스트에서 호출합니다. 발송 또는 확인이 불확실하면 해당 실행의 후보는 재발송을 막기 위해 임시로 제외됩니다. 순서를 바꿔 임의로 `--mark-shown`을 호출하지 않습니다. 실제 발송을 확인한 뒤 해당 실행을 확정하거나, 미발송을 확인한 경우에만 임시 표시를 해소합니다.

모의 검증: `node --import tsx --test pipeline/pilot/*.test.mjs`, `PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s integrations -p 'test_*.py'`. 이 테스트는 유료 모델, 실제 채용 사이트, 텔레그램, 운영 노션에 연결하지 않습니다.

## One-message Preview activation (separate from regular operations)

This deployment accepts exactly one public job per request. The local Telegram worker uses an exclusive one-attempt permit in its private results folder, rejects non-search commands, and won't retry an uncertain response. Do not expose the API or disable project protection. Create a manual preview for `pilot/telegram-live-one`; pushing does not enable it and the build sends no Gemini request.

1. Keep `GEMINI_API_KEY` in Vercel. Set a **new**, random, 64-hex `PILOT_BRIDGE_TOKEN` as a sensitive, Preview-only environment variable scoped to this branch. Do not reuse the Telegram or Notion credentials. Set branch-scoped `PILOT_GENERATION_ENABLED=1` only when ready to validate. If standard Vercel authentication blocks the PC, use Vercel's authorized automation credential as a header; keep protection on. No URL-embedded tokens.
2. Give a dedicated **internal Notion integration** read/write access to the private job tracker only. Keep the key in the Windows user's private process environment. The existing Dot connector does not share credentials with a Telegram worker.
3. Use a private Windows config with `liveMode:"one-public-job"`, one previously verified public/unseen listing, a checklist of short resume excerpts, installed model executable entry points, the Notion data-source ID and the protected Preview endpoint. Point the installed bridge at this release and use a separate private results directory. Keep originally installed demo behavior for rollback.
4. Start with `node pipeline/pilot/workflow-runner.mjs --live-preflight`. This checks the Notion fields, read access, authenticated Preview readiness and candidate count without calling a model. If it does not report exactly one candidate, verify a new eligible, open source instead of proceeding.
5. In the allowed private Telegram room, send `@탐색이 찾아줘` once. Check Gemini's returned usage, Notion readback and delivered message. The cursor resets only by creating a new, separately approved test period; don't delete the existing one-attempt marker to retry.
