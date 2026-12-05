# 출석: 요청 순서와 저장 버전을 함께 다루기

실시간 강좌의 출석 요청에서 잠금 범위를 테넌트·강좌·학생 단위로 좁힌 사례입니다. 같은 강좌의 모든 출석 요청이 서로 기다릴 필요는 없습니다. 같은 학생의 요청과 강좌 구조를 바꾸는 요청은 충돌 여부를 따로 다룹니다.

## 요청이 실행되는 순서

```mermaid
flowchart LR
    R[GraphQL resolver] --> W[DI provider wrapper]
    W --> G[CourseMutationGate]
    G --> U[MarkAttendanceUseCase]
    U --> A[Attendance 상태 변경]
    A --> S[버전 검사와 저장]
    S --> E[Domain Event 발행 요청]
```

[Resolver](../src/domains/course/presentation/resolvers/mutations/mark-attendance.resolver.ts)는 ID와 입력을 변환해 UseCase를 호출합니다. 이 UseCase 토큰에는 [Application 모듈](../src/domains/course/application/course.application.module.ts)이 구성한 [wrapper provider](../src/domains/course/application/decorators/course-command.decorator.ts)가 연결됩니다. wrapper가 gate를 통과한 뒤 실제 UseCase를 실행합니다.

[MarkAttendanceUseCase](../src/domains/course/application/use-cases/commands/mark-attendance.use-case.ts)는 강좌, 수강 등록, 수업 상태, lesson 배정, 학생 자격을 확인합니다. 출석을 조회하거나 새로 만든 뒤 mark를 변경하고 저장합니다. 그다음 도메인 이벤트 발행을 요청합니다. 이벤트의 공통 저장·전달 런타임 전체는 발췌하지 않았습니다.

## 세 가지 보호 장치

| 장치 | 범위 | 해결하려는 충돌 |
| --- | --- | --- |
| 강좌 행의 공유 잠금 | 실시간 강좌의 출석 경로 | 같은 gate의 배타 잠금을 사용하는 강좌 변경과 출석이 겹치는 상황 |
| transaction advisory lock | 테넌트 + 강좌 + 학생 | 같은 학생의 출석 조회·최초 생성·변경이 동시에 진행되는 상황 |
| 낙관적 버전 검사 | 저장할 Attendance | 먼저 읽은 뒤 오래된 상태로 덮어쓰려는 상황 |

공유 잠금은 다른 공유 잠금과 함께 유지할 수 있습니다. 배타 잠금과는 함께 유지할 수 없습니다. advisory lock은 애플리케이션이 정한 키에 DB 잠금을 걸어 요청 순서를 조정하는 방식입니다. 같은 경로를 사용하는 요청끼리의 약속이므로, 이 gate를 거치지 않는 모든 쓰기까지 자동으로 직렬화한다고 설명할 수는 없습니다.

[CourseMutationGateService](../src/domains/course/infrastructure/services/course-mutation-gate.service.ts)의 `run`과 `getLockedCourse`를 읽으면 적용 조건이 보입니다. `CourseType.LIVE`를 대상으로 하며, `attendanceMembershipId`가 있는 요청은 공유 잠금과 학생별 advisory lock을 사용합니다. 해당 값이 없는 일반 변경 경로는 배타 잠금을 사용합니다. 여러 강좌를 잠글 때는 강좌 ID를 정렬합니다.

advisory key에는 테넌트 ID, 강좌 ID, 소문자로 정규화한 학생 membership ID가 들어갑니다. 출석 행이 아직 없는 최초 생성 요청에도 사용할 수 있다는 점이 행 잠금과 다릅니다. 잠금은 요청의 트랜잭션이 끝날 때 해제됩니다.

## 두 요청으로 보는 차이

다음은 설명용 예제입니다. 테넌트 T의 실시간 강좌 C에 학생 A와 B가 있다고 가정합니다.

- **A와 B가 동시에 요청:** 두 요청은 강좌 C의 공유 잠금을 함께 잡을 수 있습니다. advisory key의 학생 ID가 다르므로 이 잠금 때문에 서로 대기하지 않습니다.
- **A의 요청 두 개가 동시에 도착:** 두 요청의 advisory key가 같습니다. 잠금을 얻지 못한 요청은 먼저 잠금을 획득한 트랜잭션의 잠금 해제를 기다린 뒤 출석을 조회합니다. 최초 생성 경쟁도 이 순서로 다룹니다.
- **강좌 C의 배타 변경과 A의 출석이 겹침:** 공유 잠금과 배타 잠금이 서로 대기합니다. 강좌 구조를 바꾸는 동안 같은 gate의 출석 변경이 겹치지 않도록 합니다.

gate는 PostgreSQL `lock_timeout`을 5초로 설정하므로, 잠금 대기가 5초를 넘으면 요청이 실패할 수 있습니다. 이는 잠금 범위에 관한 설명입니다. 전체 API 처리량을 재현한 부하 시험은 이 발췌본에 포함하지 않습니다.

## 운영에서 관측한 변화

이력서에는 Datadog으로 같은 강좌의 배타 잠금 대기를 찾고, 잠금 범위를 바꾼 뒤 아래 변화를 관측한 것으로 기록했습니다.

| 구분 | 이력서에 기록한 내용 |
| --- | --- |
| 비교 조건 | 개선 전후 같은 시간대 |
| 관측 대상 | 서비스 응답 지연 |
| 변화 | P95 약 68% 감소 · P99 약 34% 감소 |

출석 API만의 수치로 범위를 좁히거나 단일 변경의 효과를 통제 실험으로 입증한 값으로 확대하지 않습니다. 정확한 측정 날짜·전후 절대 지연·트래픽 구성·원본 대시보드는 공개본에 포함하지 않았습니다. 코드와 PostgreSQL 테스트는 잠금 방식의 근거이며, 운영 수치의 재현 자료는 아닙니다.

[조회 성능 하네스](../scripts/performance/README.md)는 조건을 맞춰 코드 변경을 비교하기 위한 별도 도구입니다. 위 수치를 이 하네스로 생성하지 않았습니다.

## 버전을 보존해야 하는 이유

[Attendance aggregate](../src/domains/course/domain/aggregates/attendance.aggregate.ts)는 조회 시의 버전을 유지합니다. [Repository](../src/domains/course/infrastructure/persistence/mikro-attendance.repository.ts)는 기존 출석 저장 시 `LockMode.OPTIMISTIC`으로 그 버전을 검사합니다. ORM의 버전 필드는 [Attendance ORM entity](../src/domains/course/infrastructure/persistence/attendance.orm-entity.ts)에서 확인할 수 있습니다.

설명용으로 두 작업이 버전 3을 읽었다고 가정합니다. 한 작업이 저장해 버전이 증가하면, 다른 작업의 버전 3 저장은 충돌로 판정해야 합니다. 저장 직전에 읽은 최신 버전으로 원래 버전을 덮으면 이 충돌 근거를 잃습니다. [낙관적 잠금 통합 테스트](../test/integration/domains/course/attendance-optimistic-version.integration.spec.ts)는 오래된 상태의 저장이 충돌하는 사례를 담습니다.

provider의 낙관적 충돌 재시도는 옵션입니다. wrapper에 관련 코드가 있다고 해서 모든 출석 호출이 자동 재시도된다고 해석하면 안 됩니다. 실제 등록 옵션은 Application 모듈에서 확인해야 합니다.

## 테스트에서 확인할 경계

[잠금 통합 테스트 발췌](../test/integration/domains/course/course-mutation-gate.integration.spec.ts)에는 다음 네 사례를 남겼습니다.

1. 서로 다른 학생의 출석 handler가 함께 진입하고 각각 저장하는가.
2. 같은 학생의 요청이 기다린 뒤 기존 출석 행을 재사용하는가.
3. 배타 변경과 공유 출석 요청이 서로 기다리고 최신 상태를 읽는가.
4. 출석 handler 실패 시 Attendance와 Outbox가 롤백되고 잠금이 풀리는가.

[Gate 단위 테스트](../test/domains/course/infrastructure/services/course-mutation-gate.service.spec.ts)에는 다른 강좌 변경 경로도 포함되어 있습니다. 위 네 사례는 실제 PostgreSQL fixture를 사용하는 원본 통합 테스트에서 발췌했습니다. 이 공개 폴더에는 전체 실행 의존성을 넣지 않았으므로 테스트 실행 결과를 새로 주장하지 않습니다.

[README로 돌아가기](../README.md)
