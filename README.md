# 백엔드 설계와 검증 코드 발췌

비공개 교육 플랫폼의 **알림 전달·출석 동시성 개선** 코드와 **PULSAR 설계 규칙·성능 측정 하네스**를 담았습니다.

TypeScript · NestJS · PostgreSQL · MikroORM · GraphQL · Graphile Worker

[알림](#1-알림-전달) · [출석](#2-출석-동시성) · [PULSAR](#3-pulsar) · [성능 측정](#4-성능-측정-하네스) · [폴더 구조](#폴더-구조) · [발췌 범위](#발췌-범위)

## 1. 알림 전달

같은 이벤트의 재전달은 중복으로 처리하되, 같은 대상에 발생한 새 이벤트는 알림을 만들어야 합니다. 최초 이벤트 ID를 유지하고, 수신자별 실패를 격리하며, 외부 발송을 DB 트랜잭션 밖에서 수행하도록 구성했습니다.

| 순서 | 코드 | 확인할 내용 |
| --- | --- | --- |
| 1 | [이벤트 핸들러](src/domains/notification/policy/notify-course-timetable-change.handler.ts) → [알림 예약](src/domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case.ts) | `sourceEventId` → `eventId` 전달과 업무 변경 건인 `changeId`의 구분 |
| 2 | [큐 등록](src/domains/notification/infrastructure/jobs/graphile-fan-out-scheduler.ts) → [worker 입력 변환](src/domains/notification/infrastructure/workers/processors/schedule-notification-delivery-chunk.processor.ts) | 최초 이벤트 ID의 JSON 직렬화·복원과 재예약 |
| 3 | [청크 처리](src/domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.ts) → [알림 생성](src/domains/notification/application/use-cases/commands/create-notification.use-case.ts) · [중복 제거 키](src/domains/notification/domain/value-objects/dedupe-key.vo.ts) | 수신자별 저장 실패 격리, 중복 판단과 발송 계획 생성 |
| 4 | [발송 실행](src/domains/notification/application/use-cases/orchestrators/dispatch-delivery-plan.use-case.ts) → [단건 발송 adapter](src/domains/notification/infrastructure/senders/single-recipient-batch-sender.ts) | DB 준비 → 외부 호출 → 결과 기록, 복수 수신자 계약 아래의 개별 발송 |
| 5 | [청크 테스트](test/domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.spec.ts) · [통합 테스트](test/integration/domains/notification/notification-delivery-pipeline.integration.spec.ts) | 청크의 부분 실패와 PostgreSQL 정상·중복 처리. worker·발송은 테스트 대역 |

시간표 알림은 `IN_APP` 경로입니다. 외부 단건 adapter는 설계를 설명하는 재구성 예시이며, 현재 원본 SMS 구현은 배치 API를 사용합니다. 알림 생성의 중복 방지가 외부 전달의 exactly-once를 보장하지는 않습니다.

→ [트랜잭션 경계·재시도·재구성 범위](docs/notification-delivery.md)

## 2. 출석 동시성

실시간 강좌에서 서로 다른 학생의 출석 요청까지 직렬화되던 대기를 줄이기 위해 **강좌 공유 잠금과 학생별 잠금**을 조합했습니다. 같은 학생의 최초 출석 생성 경쟁을 막고, 저장 시에는 처음 읽은 버전을 검사합니다.

| 순서 | 코드 | 확인할 내용 |
| --- | --- | --- |
| 1 | [GraphQL mutation](src/domains/course/presentation/resolvers/mutations/mark-attendance.resolver.ts) | 요청 입력과 UseCase 호출 |
| 2 | [Application 모듈](src/domains/course/application/course.application.module.ts) → [wrapper provider](src/domains/course/application/decorators/course-command.decorator.ts) | UseCase 실행 전에 강좌·학생 범위로 잠금 적용 |
| 3 | [강좌 변경 gate](src/domains/course/infrastructure/services/course-mutation-gate.service.ts) | 공유·배타 잠금의 대기 관계와 테넌트·강좌·학생별 잠금 |
| 4 | [출석 UseCase](src/domains/course/application/use-cases/commands/mark-attendance.use-case.ts) | 자격·수업 상태 검증과 출석 변경 |
| 5 | [Attendance](src/domains/course/domain/aggregates/attendance.aggregate.ts) → [Repository](src/domains/course/infrastructure/persistence/mikro-attendance.repository.ts) | 조회한 버전을 유지하고 오래된 상태의 저장을 감지 |
| 6 | [잠금 테스트](test/integration/domains/course/course-mutation-gate.integration.spec.ts) · [버전 충돌 테스트](test/integration/domains/course/attendance-optimistic-version.integration.spec.ts) | 학생별 병렬성·직렬화와 버전 충돌 |

→ [잠금 선택의 배경·요청 예제](docs/attendance-concurrency.md) · [Datadog 관측 결과와 측정 범위](docs/attendance-concurrency.md#운영에서-관측한-변화)

## 3. PULSAR

여러 AI 에이전트가 작업할 때 설계 기준이 달라지지 않도록, 규칙에 **지켜야 할 조건·이유·검증 방법**을 기록합니다. 변경 원장에서 현재 규칙 문서를 생성하고, 계획·구현·검토 때 전체 규칙을 다시 대조합니다.

[운영 흐름과 코드 적용 예시](docs/pulsar/README.md) → [대표 규칙](docs/pulsar/rules.excerpt.md) → [전체 410개 규칙](docs/pulsar/rules.snapshot.md) 순서로 읽을 수 있습니다. 자연어 규칙의 준수를 자동으로 보장하는 방식은 아닙니다.

## 4. 성능 측정 하네스

조회 변경을 같은 조건에서 비교하기 위해 측정 환경과 응답 검증 결과를 함께 기록합니다. 공개 시나리오는 결과 존재와 기본 설정의 반복·전후 해시 일치를 확인합니다. 지연의 표본 부족 판정과 오류율·SQL 횟수의 관측값 판정은 구분합니다.

[시나리오](scripts/performance/scenarios/student-search-graphql.json) → [통계 집계](scripts/performance/statistics.mjs) → [전후 비교](scripts/performance/results.mjs) → [반복 실험 판정](scripts/performance/confidence.mjs) 순서로 읽으면 측정에서 판단까지 이어집니다.

학생 검색 시나리오를 담았으며 알림·출석의 측정 결과는 포함하지 않습니다. 고정 동시성 방식이므로 운영 최대 처리량을 입증하는 시험과도 구분합니다.

→ [전체 코드 읽는 순서와 측정 범위](scripts/performance/README.md)

## 폴더 구조

원본의 **도메인 → 계층** 구조와 테스트 경로를 유지했습니다. 출석 코드는 원래 위치인 `course`에 있습니다.

아래는 공개본에 포함한 주요 디렉터리입니다. 도메인별로 펼쳐 같은 계층의 역할과 도메인마다 다른 구성을 함께 볼 수 있도록 정리했습니다.

### 알림 · `src/domains/notification`

```text
notification/
├── notification.module.ts
├── notification.worker.module.ts
├── application/                 # 알림 생성·발송의 작업 순서
│   ├── dto/
│   ├── mappers/                # 청크 입력 → 알림 생성 DTO
│   └── use-cases/
│       ├── commands/            # 개별 상태 변경과 트랜잭션
│       └── orchestrators/       # 청크 처리와 발송 단계 조합
├── domain/                      # 알림 상태와 외부 기능에 대한 계약
│   ├── aggregates/
│   ├── entities/
│   ├── enums/
│   ├── repositories/            # 저장소 인터페이스
│   ├── services/                # 발송·예약 등의 인터페이스
│   └── value-objects/           # 중복 제거 키
├── infrastructure/              # DB·작업 큐·발송 구현
│   ├── jobs/
│   ├── persistence/
│   ├── provider/               # 채널 선택과 단건 전략의 조립
│   ├── senders/                # 채널 계약·수신자별 단건 발송
│   └── workers/
│       ├── contracts/
│       └── processors/
├── policy/                      # 이벤트 검증·입력 변환·알림 작업 시작
└── presentation/                # GraphQL 입출력
    ├── graphql/
    │   ├── inputs/
    │   └── outputs/
    ├── mappers/
    └── resolvers/
```

### 출석 · `src/domains/course`

```text
course/
├── course.module.ts
├── application/                 # 출석 요청의 검증·변경·저장 순서
│   ├── decorators/              # UseCase 앞에 gate를 연결하는 provider
│   ├── dto/
│   ├── mappers/
│   ├── services/                # command·gate 인터페이스
│   └── use-cases/
│       └── commands/
├── domain/                      # 출석 상태와 자격 판단
│   ├── aggregates/
│   ├── entities/
│   ├── enums/
│   ├── policies/
│   └── repositories/            # 저장소 인터페이스
├── infrastructure/              # 저장과 동시성 제어 구현
│   ├── persistence/
│   └── services/                # CourseMutationGate
└── presentation/                # GraphQL 입출력
    ├── graphql/
    │   ├── inputs/
    │   └── outputs/
    └── resolvers/
```

알림의 `policy`는 **이벤트를 받아 작업을 시작하는 핸들러**입니다. 출석의 `domain/policies`는 **도메인 조건을 판단하는 정책**입니다. 두 폴더의 역할을 구분합니다.

각 계층의 `*.module.ts`에는 provider 등록과 모듈 연결이 있습니다. 위 트리에서는 도메인 최상위 모듈만 표시했습니다.

### 공통 기반과 테스트

```text
src/shared/
├── domain/                      # AggregateRoot·기본 타입·공통 계약
└── infrastructure/              # 테넌트 필터·영속성 유틸리티

test/
├── excerpts/                    # 의존성 없이 실행하는 공개본 회귀 테스트
├── domains/                     # 도메인별 단위 테스트
│   ├── notification/
│   └── course/
└── integration/domains/         # PostgreSQL을 포함한 통합 테스트
    ├── notification/
    └── course/
```

→ [계층과 모듈 연결](docs/architecture.md) · [전체 파일 목록](docs/file-index.md)

### 설계 규칙과 성능 검증 자료

```text
docs/pulsar/
├── README.md                    # 설계 배경·규칙 운영 흐름
├── rules.snapshot.md            # 전체 410개 규칙 스냅샷
├── rules.excerpt.md             # 대표 규칙과 검증 방법
└── rule-add.excerpt.json        # 실제 원장 연산 발췌

scripts/performance/            # 원본 하네스의 상대 경로 유지
├── README.md                    # 측정 범위와 코드 읽는 순서
├── cli.mjs                      # 측정·비교 명령 진입점
├── single-run.mjs               # 단일 실행 결과의 판정
├── statistics.mjs               # 지연·오류·처리량 집계
├── confidence.mjs               # 반복 실험의 통계적 판정
├── measurement-quality.mjs      # 측정 품질 확인
└── scenarios/                   # 조회 시나리오 예시
```

PULSAR 자료는 소개용 `docs/pulsar`에 두었습니다. 전체 규칙은 발췌 시점의 스냅샷이며, 실제 프로젝트의 `.pulsar` 설치를 대신하지 않습니다. 하네스의 나머지 구성은 [전용 README](scripts/performance/README.md)에서 설명합니다.

## 발췌 범위

원본 발췌와 공개용 재구성을 포함하며, 내부 식별자는 일반화했습니다. 이벤트 ID 전달·단건 발송의 재구성 부분은 파일 첫 줄에 표시했습니다.

`npm test`는 공개본 회귀 테스트만 실행합니다. 원본 Jest·PostgreSQL 통합 테스트는 열람용 사례이며, 전체 앱·통합 테스트·실제 성능 측정에 필요한 의존성은 포함하지 않았습니다.

→ [원본과의 차이·생략한 의존성·검증 범위](docs/excerpt-scope.md)
