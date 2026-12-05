# 성능 측정 하네스

로컬 GraphQL HTTP 요청과 Query UseCase를 반복 측정하고, 코드 변경 전후의 결과를 비교하는 하네스입니다. 원본의 `scripts/performance` 경로와 측정·판정 코드를 유지했습니다. 학생 검색 시나리오 2개를 함께 담았습니다.

**코드 검토용 발췌본입니다.** 백엔드 빌드, 공통 라이브러리, 로컬 DB·관측 환경은 포함하지 않습니다. 실제 측정 결과나 운영 수치도 포함하지 않습니다.

## 코드 읽는 순서

| 순서 | 코드 | 확인할 내용 |
| --- | --- | --- |
| 1 | [HTTP 시나리오](scenarios/student-search-graphql.json) · [UseCase 시나리오](scenarios/student-search-usecase.json) | 측정 경계, 입력, 준비 실행·반복 횟수·동시성 |
| 2 | [config.mjs](config.mjs) | 로컬 환경 제한, 시나리오 검증, 소스·하네스 식별 |
| 3 | [cli.mjs](cli.mjs) → [adapters.mjs](adapters.mjs) | 실행 명령에서 실제 요청·UseCase 호출까지의 연결 |
| 4 | [statistics.mjs](statistics.mjs) | 성공 지연과 전체 지연, 오류율·처리량의 분리 집계 |
| 5 | [single-run.mjs](single-run.mjs) · [verification.mjs](verification.mjs) · [results.mjs](results.mjs) | 단일 실행 판정, 비교 조건, 회귀 기준 |
| 6 | [experiment.mjs](experiment.mjs) → [confidence.mjs](confidence.mjs) | 반복 실행 순서와 신뢰구간에 따른 판정 |
| 7 | [measurement-quality.mjs](measurement-quality.mjs) · [calibration.mjs](calibration.mjs) | 측정 구간의 변화와 교란, 판정 품질 확인 |

`${PERF_*}`는 실행 환경에서 주입하는 값입니다. 실제 쿠키와 식별자를 예제에 넣지 않았습니다.

## 측정 경계를 분리한 이유

HTTP 측정은 요청 전송부터 응답 본문 수신과 JSON 해석까지 포함합니다. 서버의 GraphQL 처리, 인증·조회 경로도 이 시간에 영향을 줍니다. UseCase 측정은 빌드된 애플리케이션의 `execute` 호출을 계측합니다.

학생 검색이라는 목적이 같아도 두 방식의 작업 범위는 다릅니다. HTTP 결과와 UseCase 결과를 코드 변경 전후의 동일 조건 비교로 취급하지 않습니다. 비교기는 mode와 시나리오, 데이터셋, workload, 실행 환경을 확인합니다.

## 한 번의 숫자보다 비교 조건을 먼저 확인하기

준비 실행(warmup)은 본 측정 집계에서 제외합니다. 동시성은 `scenario.workload.concurrency`에서 설정하며, 반복 실험 CLI에서는 `--warmup`과 `--iterations`로 준비·측정 요청 수를 재지정할 수 있습니다. 요청이 끝나면 다음 요청을 보내는 고정 동시성 방식이므로, 일정한 초당 요청을 계속 주입하는 용량 시험과는 다릅니다.

응답 오류와 검증 실패도 측정 결과에 남깁니다. 성공한 요청의 지연만 빨라졌다고 오류가 늘어난 실행을 좋은 결과로 판단하지 않도록, 지연과 오류율을 함께 봅니다. 수집하지 못한 SQL·메모리 지표를 0으로 바꾸지도 않습니다.

공개 학생 검색 시나리오는 결과가 1건 이상인지 확인합니다. 기본 설정에서는 반복 측정과 변경 전후의 결과 해시 일치도 검사합니다. 기대 학생 목록을 정답으로 대조하는 검증은 포함하지 않습니다.

단일 실행의 지연 비교는 기본적으로 `inconclusive`입니다. 반복 실험은 기준·후보 실행의 순서를 바꾸고, 독립 반복을 재표집한 신뢰구간으로 변동성을 확인합니다. 독립 반복이 부족하면 지연 판정은 `inconclusive`이며, 관측값 기준 오류율·SQL 횟수는 별도 기준으로 `pass`일 수 있습니다. `measurement-quality.mjs`는 측정 구간의 앞뒤 변화와 실행 블록 간 변화 등 품질 조건을 확인합니다. 특정 구간 모드는 추가 조건을 요구하며, `fixed-window`는 짝지은 직렬 UseCase 블록 실험에 제한됩니다.

판정은 `pass`, `fail`, `inconclusive`, `incomparable`, `insufficient_data`로 나눕니다. 비교 조건 불일치, 신뢰구간 지표의 반복 부족, 필요한 관측값 누락을 구분합니다. 관측값 기준의 `pass`가 통계적 불확실성까지 해소했다는 뜻은 아닙니다.

## 구성

```text
scripts/performance/
├── cli.mjs                      # 명령 진입점
├── config.mjs                   # 설정·입력·실행 식별
├── adapters.mjs                 # HTTP·UseCase 실행 경계
├── statistics.mjs               # 통계 집계와 결과 형식 검증
├── single-run.mjs               # 단일 실행 판정
├── results.mjs                  # 결과 비교
├── verification.mjs             # 절대·회귀 기준 판정
├── experiment.mjs               # 반복 실험 실행
├── confidence.mjs               # 신뢰구간과 실험 판정
├── measurement-quality.mjs      # 측정 품질
├── calibration.mjs              # 판정 보정 실험
├── block-control.mjs            # 블록 실행 제어
├── api-bootstrap.mjs            # 로컬 API 부트스트랩
├── api-launcher.mjs              # API 프로세스 실행
├── dataset.mjs                  # 데이터셋 사전 검사
├── instrumentation.mjs          # 계측 설정
├── probe.mjs                    # 프로세스 표본
├── request-probe.mjs            # 요청별 관측
├── telemetry.mjs                # trace·메트릭·로그 조회
├── sql-diagnostics.mjs          # SQL 실행 계획 진단
├── cpu-profile.mjs              # CPU 프로파일
├── validation-control.mjs       # 검증 실험의 지연 제어
└── scenarios/
    ├── student-search-graphql.json
    └── student-search-usecase.json
```

## 실행과 해석 범위

원본은 백엔드 빌드와 로컬 PostgreSQL·Redis, 필요한 관측 환경을 사용합니다. 이 공개본은 해당 런타임을 조립하지 않습니다. `run`, `api`, `build` 등의 명령을 실행할 수 있는 완성 패키지로 제공하지 않습니다.

통계·단일 결과 판정처럼 외부 의존성이 없는 함수는 [공개본 회귀 테스트](../../test/excerpts/performance.test.mjs)로 실행할 수 있습니다. 저장소 루트에서 `npm test`를 실행하면 성공·실패 응답의 분리, 비교 조건 불일치, 응답 검증 실패, 독립 반복 부족, SQL 관측 누락을 확인합니다. 합성 표본으로 판정 로직을 테스트하며, 실제 부하 측정을 실행하지 않습니다.

실제 측정 시에는 데이터·캐시 상태와 실행 환경을 맞춰야 합니다. 데이터셋 이름이 같다고 DB 내용까지 같다는 뜻은 아닙니다. 로컬 지연·heap 표본은 운영 최대 처리량이나 메모리 누수를 입증하지 않습니다. 알림·출석을 측정한 전용 시나리오나 결과도 이 발췌본에는 없습니다.

[전체 README로 돌아가기](../../README.md)
