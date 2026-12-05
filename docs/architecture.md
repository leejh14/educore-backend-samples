# 원본 구조를 읽는 방법

이 발췌본은 기능별 도메인 아래에 계층을 두는 원본 경로를 유지합니다. 알림은 `notification`, 출석은 `course` 도메인에 있습니다. 출석을 별도의 새 도메인으로 옮기지 않았습니다.

## 각 폴더가 답하는 질문

| 폴더 | 확인할 내용 | 대표 파일 |
| --- | --- | --- |
| `presentation` | GraphQL 입력을 어떤 작업으로 연결하는가 | [출석 resolver](../src/domains/course/presentation/resolvers/mutations/mark-attendance.resolver.ts) |
| `application/use-cases` | 검증·조회·상태 변경·저장을 어떤 순서로 수행하는가 | [MarkAttendanceUseCase](../src/domains/course/application/use-cases/commands/mark-attendance.use-case.ts) |
| `application/decorators` | 작업 앞뒤에 어떤 실행 경계를 붙이는가 | [course command provider](../src/domains/course/application/decorators/course-command.decorator.ts) |
| `domain/aggregates`, `entities` | 어떤 상태를 묶어 변경하고 어떤 조건을 지키는가 | [Attendance](../src/domains/course/domain/aggregates/attendance.aggregate.ts), [Notification](../src/domains/notification/domain/aggregates/notification.aggregate.ts) |
| `domain/repositories`, `services` | 저장·외부 작업에 어떤 계약을 요구하는가 | [알림 repository 계약](../src/domains/notification/domain/repositories/notification.repository.interface.ts), [발송 provider 계약](../src/domains/notification/domain/services/notification-provider.service.interface.ts) |
| `infrastructure` | 그 계약을 DB·잠금·큐로 어떻게 구현하는가 | [출석 repository](../src/domains/course/infrastructure/persistence/mikro-attendance.repository.ts), [fan-out scheduler](../src/domains/notification/infrastructure/jobs/graphile-fan-out-scheduler.ts) |
| `policy` | 이벤트가 어떤 후속 작업을 시작하는가 | [시간표 변경 알림 handler](../src/domains/notification/policy/notify-course-timetable-change.handler.ts) |
| `shared` | 여러 도메인이 공유하는 최소 기반은 무엇인가 | [AggregateRoot](../src/shared/domain/aggregate-root.ts), [tenant filter](../src/shared/infrastructure/filters/tenant.filter.ts) |

`domain/services`에는 외부 기능에 요구하는 인터페이스도 들어 있습니다. 폴더 이름만 보고 모든 파일을 순수한 계산 로직으로 해석하기보다, 인터페이스의 구현이 어디에 있는지 함께 확인하면 됩니다.

## 모듈에서 실제 연결 확인하기

NestJS 모듈은 주입 토큰과 구현 클래스를 연결합니다. 공개본의 일부 모듈은 관련 등록만 남긴 발췌입니다. 파일 첫 줄과 [파일 목록](file-index.md)에 이 사실을 표시했습니다.

출석은 [Application 모듈](../src/domains/course/application/course.application.module.ts)에서 `MarkAttendanceUseCase`를 `createCourseCommandProviders`에 전달합니다. 이 provider가 만든 wrapper는 [gate 계약](../src/domains/course/application/services/course-mutation-gate.service.interface.ts)을 호출한 뒤 원래 UseCase를 실행합니다. [Infrastructure 모듈](../src/domains/course/infrastructure/course.infrastructure.module.ts)은 해당 계약을 실제 잠금 구현에 연결합니다.

따라서 `MarkAttendanceUseCase.execute`만 읽으면 요청 앞에 적용되는 잠금을 놓칠 수 있습니다. 모듈 → provider → gate → UseCase 순서로 보면 실제 실행 경계가 드러납니다.

알림에서는 [Policy 모듈](../src/domains/notification/policy/notification.policy.module.ts)이 이벤트 handler를 등록합니다. [Worker 모듈](../src/domains/notification/notification.worker.module.ts)과 [processor](../src/domains/notification/infrastructure/workers/processors/dispatch-delivery-plan.processor.ts)는 큐 작업을 Application 작업으로 연결합니다.

## 도메인 사이의 경계

알림 예약 코드에는 강좌·수강생 정보 조회 계약이 등장합니다. 출석 코드에도 회원 정보 조회 계약이 등장합니다. 이 계약을 제공하는 다른 도메인의 전체 구현은 생략했습니다. 현재 파일에서 필요한 입력과 결과를 확인한 뒤, 호출받는 도메인의 내부로 계속 내려가지 않고 알림·출석 흐름을 따라 읽는 범위입니다.

`@domains/*`와 `@shared/*`는 원본 경로 별칭을 유지합니다. 내부 공통 패키지 이름은 `@sample/*`로 일반화했습니다. 이 이름은 공개 패키지 설치 안내가 아닙니다.

[README로 돌아가기](../README.md)
