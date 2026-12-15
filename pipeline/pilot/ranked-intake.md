# 취업 공고 검색 우선순위

무과금 드라이런입니다. 운영 대시보드·Neon·노션·텔레그램과 별도로 동작하며 네트워크 요청이나 모델 호출을 하지 않습니다.

1. 공고별 검증된 회사 규모와 역할을 넣습니다. 회사 인원이 50명 이상인 자사 제품·솔루션 운영은 1순위, 50명 이상 고객사 구축 중심 FDE는 2순위, 30~49명 자사 제품·솔루션 운영은 3순위입니다. 역할 이름이 아니라 업무와 근거 링크로 분류합니다. 경계에 걸치는 인원 범위나 확인되지 않은 정보는 자동으로 승격하지 않습니다.
2. 노션에서 본인 이직 공고 트래커의 읽을 수 있는 기록을 `history`로 넘깁니다. 플랫폼 IDs와 주소를 먼저 맞추고, 이름이 같더라도 회사·연차·근무지가 일치할 때만 서로 다른 사이트 공고를 하나로 봅니다. 지원 완료한 것과 제목이 같은데 원문 ID가 다르면 검토 대기로 둡니다. 자동 삭제나 재지원은 없습니다.
3. 원티드·잡코리아·사람인·리멤버 각각 최대 5건만 남겨 최대 20건을 1차 평가에 전달합니다. 부족한 출처는 숫자가 작게 표시됩니다. 첫 평가가 완료된 공고 중 필수 조건을 충족한 것만 최대 5건 심화 대상으로 분류합니다. 같은 순위 안에서는 적합도 점수로 정렬합니다.

입력 JSON: `{ jobs: [], history: [], firstPassScores?: [{key, score, mandatoryFit}] }`. 각 공고는 `{url, company, title, location, seniority, role: "product" | "fde", roleVerified, roleSourceUrl, size:{min,max,verified,sourceUrl}, status:"open"|"closed"|"unknown", aliases?:[], mandatoryFit?: "yes"|"no"|"unknown"}`를 사용합니다. 인원의 상한이 정말 열린 경우 `max: null`입니다. 노션 기록의 상태는 `history`의 `status`에 둡니다.

```sh
node --test pipeline/pilot/ranked-intake.test.mjs
node pipeline/pilot/rank-dry-run.mjs /path/to/private-intake.json
```

아직 연결하지 않은 것: 각 채용 플랫폼의 승인된 수집 어댑터, 노션 서비스 자격증명을 이용한 자동 쓰기, 텔레그램의 실제 분석 실행. 원티드의 거부 응답을 우회하는 기능은 넣지 않았습니다. 입력 JSON이나 키를 Git에 올리지 않습니다.

사람인: [공식 채용정보 API](https://oapi.saramin.co.kr/guide/job-search) 읽기 어댑터를 추가했습니다. `collectSaramin({approved:true,key,keyword})`는 승인된 키가 있을 때만 고정된 공식 목적지에 단일 요청을 합니다. 키나 요청 URL을 로그로 남기지 않으며, 차단되면 다른 주소로 재시도하지 않습니다. API 응답에 없는 직원 수·역할 증거는 별도로 확인해야 합니다. 실제 승인·라이브 호출은 확인하지 않았습니다.
