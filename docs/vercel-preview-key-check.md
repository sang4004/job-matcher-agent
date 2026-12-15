# Vercel Preview Gemini 키 연결 확인

자동 배포는 이 브랜치에서 끕니다. 이 테스트를 운영 브랜치에 병합하거나 Production으로 승격하지 않습니다.

현재 프로젝트의 Deployments에서 Git ref `pilot/vercel-gemini-preview-check`를 별도 Preview로 수동 배포합니다. 빌드는 기존 Next.js 대시보드나 GitHub Actions를 실행하지 않습니다. 앱의 DB에도 연결하지 않습니다. 전용 Preview 브랜치 가드를 통과하면 기존 서버 환경변수 GEMINI_API_KEY를 읽어, Google 공식 Models API의 모델 메타데이터를 한 번 요청합니다. 실제 생성, 공고 조회, 이력서 전송, 자동 재시도는 없습니다. API 키, 응답 본문, 상태 상세는 출력하지 않습니다.

빌드 로그의 `[gemini-preview]` 줄만 확인합니다. `model metadata OK`는 해당 Preview가 API에 접근할 수 있다는 뜻이며, Gemini 크레딧 잔액이나 생성 과금 가능 여부를 확인하지는 않습니다. `refused`가 보이면 환경 또는 브랜치 표시를 확인합니다. 운영 설정을 바꿔 우회하지 않습니다.
