# 파일 목록

TypeScript 141개(원본 테스트 포함), 성능 하네스 JavaScript 22개, 조회 시나리오 JSON 2개와 실행 가능한 공개본 테스트 3개를 포함합니다. 핵심 읽기 순서는 [README](../README.md)에 있습니다.

“파일 단위”는 선택한 원본 파일 전체, “부분 발췌”는 등록이나 테스트 일부를 남긴 파일입니다. “공개용 재구성”은 설계 설명을 위해 동작이나 연결을 조정한 코드입니다. 내부 식별자와 테스트 데이터 일부는 일반화했습니다.

## 알림

| 파일 | 포함 방식 |
| --- | --- |
| [application/dto/inputs/create-batch-delivery-plan.input.dto.ts](../src/domains/notification/application/dto/inputs/create-batch-delivery-plan.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/create-notification.input.dto.ts](../src/domains/notification/application/dto/inputs/create-notification.input.dto.ts) | 공개용 재구성 |
| [application/dto/inputs/delivery-chunk-item.input.dto.ts](../src/domains/notification/application/dto/inputs/delivery-chunk-item.input.dto.ts) | 공개용 재구성 |
| [application/dto/inputs/delivery-context.input.dto.ts](../src/domains/notification/application/dto/inputs/delivery-context.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/dispatch-delivery-plan.input.dto.ts](../src/domains/notification/application/dto/inputs/dispatch-delivery-plan.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/finalize-delivery-completed.input.dto.ts](../src/domains/notification/application/dto/inputs/finalize-delivery-completed.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/finalize-delivery-failure.input.dto.ts](../src/domains/notification/application/dto/inputs/finalize-delivery-failure.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/mark-notification-as-read.input.dto.ts](../src/domains/notification/application/dto/inputs/mark-notification-as-read.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/prepare-delivery-dispatch.input.dto.ts](../src/domains/notification/application/dto/inputs/prepare-delivery-dispatch.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/process-delivery-chunk.input.dto.ts](../src/domains/notification/application/dto/inputs/process-delivery-chunk.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/process-notification-event.input.dto.ts](../src/domains/notification/application/dto/inputs/process-notification-event.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/record-attempt-outcome.input.dto.ts](../src/domains/notification/application/dto/inputs/record-attempt-outcome.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/record-delivery-plan-outcome.input.dto.ts](../src/domains/notification/application/dto/inputs/record-delivery-plan-outcome.input.dto.ts) | 파일 단위 |
| [application/dto/inputs/schedule-course-timetable-notification.input.dto.ts](../src/domains/notification/application/dto/inputs/schedule-course-timetable-notification.input.dto.ts) | 공개용 재구성 |
| [application/dto/internals/failure-context.ts](../src/domains/notification/application/dto/internals/failure-context.ts) | 파일 단위 |
| [application/dto/internals/resolved-routing.ts](../src/domains/notification/application/dto/internals/resolved-routing.ts) | 파일 단위 |
| [application/dto/outputs/create-batch-delivery-plan.output.dto.ts](../src/domains/notification/application/dto/outputs/create-batch-delivery-plan.output.dto.ts) | 파일 단위 |
| [application/dto/outputs/create-notification.output.dto.ts](../src/domains/notification/application/dto/outputs/create-notification.output.dto.ts) | 파일 단위 |
| [application/dto/outputs/notification-counts.output.dto.ts](../src/domains/notification/application/dto/outputs/notification-counts.output.dto.ts) | 파일 단위 |
| [application/dto/outputs/notification-detail.output.dto.ts](../src/domains/notification/application/dto/outputs/notification-detail.output.dto.ts) | 파일 단위 |
| [application/dto/outputs/prepare-delivery-dispatch.output.dto.ts](../src/domains/notification/application/dto/outputs/prepare-delivery-dispatch.output.dto.ts) | 파일 단위 |
| [application/mappers/delivery-chunk-item.mapper.ts](../src/domains/notification/application/mappers/delivery-chunk-item.mapper.ts) | 공개용 재구성 |
| [application/notification.application.module.ts](../src/domains/notification/application/notification.application.module.ts) | 부분 발췌 |
| [application/use-cases/commands/create-batch-delivery-plan.use-case.ts](../src/domains/notification/application/use-cases/commands/create-batch-delivery-plan.use-case.ts) | 파일 단위 |
| [application/use-cases/commands/create-notification.use-case.ts](../src/domains/notification/application/use-cases/commands/create-notification.use-case.ts) | 공개용 재구성 |
| [application/use-cases/commands/finalize-delivery-completed.use-case.ts](../src/domains/notification/application/use-cases/commands/finalize-delivery-completed.use-case.ts) | 파일 단위 |
| [application/use-cases/commands/finalize-delivery-failure.use-case.ts](../src/domains/notification/application/use-cases/commands/finalize-delivery-failure.use-case.ts) | 파일 단위 |
| [application/use-cases/commands/mark-notification-as-read.use-case.ts](../src/domains/notification/application/use-cases/commands/mark-notification-as-read.use-case.ts) | 파일 단위 |
| [application/use-cases/commands/prepare-delivery-dispatch.use-case.ts](../src/domains/notification/application/use-cases/commands/prepare-delivery-dispatch.use-case.ts) | 파일 단위 |
| [application/use-cases/commands/record-attempt-outcome.use-case.ts](../src/domains/notification/application/use-cases/commands/record-attempt-outcome.use-case.ts) | 파일 단위 |
| [application/use-cases/commands/schedule-course-timetable-notification.use-case.ts](../src/domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case.ts) | 공개용 재구성 |
| [application/use-cases/orchestrators/dispatch-delivery-plan.use-case.ts](../src/domains/notification/application/use-cases/orchestrators/dispatch-delivery-plan.use-case.ts) | 파일 단위 |
| [application/use-cases/orchestrators/process-delivery-chunk.use-case.ts](../src/domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.ts) | 공개용 재구성 |
| [domain/aggregates/delivery-plan.aggregate.ts](../src/domains/notification/domain/aggregates/delivery-plan.aggregate.ts) | 파일 단위 |
| [domain/aggregates/notification.aggregate.ts](../src/domains/notification/domain/aggregates/notification.aggregate.ts) | 파일 단위 |
| [domain/entities/delivery-plan-recipient.entity.ts](../src/domains/notification/domain/entities/delivery-plan-recipient.entity.ts) | 파일 단위 |
| [domain/enums/attempt-result.enum.ts](../src/domains/notification/domain/enums/attempt-result.enum.ts) | 파일 단위 |
| [domain/enums/channel-type.enum.ts](../src/domains/notification/domain/enums/channel-type.enum.ts) | 파일 단위 |
| [domain/enums/delivery-plan-recipient-status.enum.ts](../src/domains/notification/domain/enums/delivery-plan-recipient-status.enum.ts) | 파일 단위 |
| [domain/enums/delivery-plan-status.enum.ts](../src/domains/notification/domain/enums/delivery-plan-status.enum.ts) | 파일 단위 |
| [domain/enums/due-at-strategy.enum.ts](../src/domains/notification/domain/enums/due-at-strategy.enum.ts) | 파일 단위 |
| [domain/enums/notification-category.enum.ts](../src/domains/notification/domain/enums/notification-category.enum.ts) | 파일 단위 |
| [domain/enums/notification-event-type.enum.ts](../src/domains/notification/domain/enums/notification-event-type.enum.ts) | 파일 단위 |
| [domain/enums/notification-read-filter.enum.ts](../src/domains/notification/domain/enums/notification-read-filter.enum.ts) | 파일 단위 |
| [domain/enums/notification-status.enum.ts](../src/domains/notification/domain/enums/notification-status.enum.ts) | 파일 단위 |
| [domain/enums/provider-type.enum.ts](../src/domains/notification/domain/enums/provider-type.enum.ts) | 파일 단위 |
| [domain/enums/recipient-role.enum.ts](../src/domains/notification/domain/enums/recipient-role.enum.ts) | 파일 단위 |
| [domain/repositories/delivery-attempt.repository.interface.ts](../src/domains/notification/domain/repositories/delivery-attempt.repository.interface.ts) | 파일 단위 |
| [domain/repositories/delivery-plan-recipient.repository.interface.ts](../src/domains/notification/domain/repositories/delivery-plan-recipient.repository.interface.ts) | 파일 단위 |
| [domain/repositories/delivery-plan.repository.interface.ts](../src/domains/notification/domain/repositories/delivery-plan.repository.interface.ts) | 파일 단위 |
| [domain/repositories/notification.repository.interface.ts](../src/domains/notification/domain/repositories/notification.repository.interface.ts) | 파일 단위 |
| [domain/services/create-batch-delivery-plan.service.interface.ts](../src/domains/notification/domain/services/create-batch-delivery-plan.service.interface.ts) | 파일 단위 |
| [domain/services/delivery-job-scheduler.service.interface.ts](../src/domains/notification/domain/services/delivery-job-scheduler.service.interface.ts) | 파일 단위 |
| [domain/services/delivery-plan-transition.service.interface.ts](../src/domains/notification/domain/services/delivery-plan-transition.service.interface.ts) | 파일 단위 |
| [domain/services/dispatch-delivery-plan.service.interface.ts](../src/domains/notification/domain/services/dispatch-delivery-plan.service.interface.ts) | 파일 단위 |
| [domain/services/notification-fan-out-scheduler.service.interface.ts](../src/domains/notification/domain/services/notification-fan-out-scheduler.service.interface.ts) | 공개용 재구성 |
| [domain/services/notification-provider.service.interface.ts](../src/domains/notification/domain/services/notification-provider.service.interface.ts) | 파일 단위 |
| [domain/services/process-delivery-chunk.service.interface.ts](../src/domains/notification/domain/services/process-delivery-chunk.service.interface.ts) | 공개용 재구성 |
| [domain/value-objects/dedupe-key.vo.ts](../src/domains/notification/domain/value-objects/dedupe-key.vo.ts) | 공개용 재구성 |
| [domain/value-objects/notification-dedupe-key.ts](../src/domains/notification/domain/value-objects/notification-dedupe-key.ts) | 공개용 재구성 |
| [infrastructure/jobs/graphile-delivery-job-scheduler.ts](../src/domains/notification/infrastructure/jobs/graphile-delivery-job-scheduler.ts) | 파일 단위 |
| [infrastructure/jobs/graphile-fan-out-scheduler.ts](../src/domains/notification/infrastructure/jobs/graphile-fan-out-scheduler.ts) | 공개용 재구성 |
| [infrastructure/notification.infrastructure.module.ts](../src/domains/notification/infrastructure/notification.infrastructure.module.ts) | 부분 발췌 |
| [infrastructure/persistence/delivery-attempt.orm-entity.ts](../src/domains/notification/infrastructure/persistence/delivery-attempt.orm-entity.ts) | 파일 단위 |
| [infrastructure/persistence/delivery-plan-recipient.orm-entity.ts](../src/domains/notification/infrastructure/persistence/delivery-plan-recipient.orm-entity.ts) | 파일 단위 |
| [infrastructure/persistence/delivery-plan-transition.service.ts](../src/domains/notification/infrastructure/persistence/delivery-plan-transition.service.ts) | 파일 단위 |
| [infrastructure/persistence/delivery-plan.orm-entity.ts](../src/domains/notification/infrastructure/persistence/delivery-plan.orm-entity.ts) | 파일 단위 |
| [infrastructure/persistence/mikro-delivery-attempt.repository.ts](../src/domains/notification/infrastructure/persistence/mikro-delivery-attempt.repository.ts) | 파일 단위 |
| [infrastructure/persistence/mikro-delivery-plan-recipient.repository.ts](../src/domains/notification/infrastructure/persistence/mikro-delivery-plan-recipient.repository.ts) | 파일 단위 |
| [infrastructure/persistence/mikro-delivery-plan.repository.ts](../src/domains/notification/infrastructure/persistence/mikro-delivery-plan.repository.ts) | 파일 단위 |
| [infrastructure/persistence/mikro-notification.repository.ts](../src/domains/notification/infrastructure/persistence/mikro-notification.repository.ts) | 파일 단위 |
| [infrastructure/persistence/notification.orm-entity.ts](../src/domains/notification/infrastructure/persistence/notification.orm-entity.ts) | 파일 단위 |
| [infrastructure/provider/create-single-recipient-provider.ts](../src/domains/notification/infrastructure/provider/create-single-recipient-provider.ts) | 공개용 재구성 |
| [infrastructure/provider/notification-provider.service.ts](../src/domains/notification/infrastructure/provider/notification-provider.service.ts) | 파일 단위 |
| [infrastructure/senders/channel-sender.service.interface.ts](../src/domains/notification/infrastructure/senders/channel-sender.service.interface.ts) | 파일 단위 |
| [infrastructure/senders/single-recipient-batch-sender.ts](../src/domains/notification/infrastructure/senders/single-recipient-batch-sender.ts) | 공개용 재구성 |
| [infrastructure/workers/contracts/notification-worker-task-payload.contract.ts](../src/domains/notification/infrastructure/workers/contracts/notification-worker-task-payload.contract.ts) | 공개용 재구성 |
| [infrastructure/workers/contracts/schedule-delivery-chunk-payload.mapper.ts](../src/domains/notification/infrastructure/workers/contracts/schedule-delivery-chunk-payload.mapper.ts) | 공개용 재구성 |
| [infrastructure/workers/processors/dispatch-delivery-plan.processor.ts](../src/domains/notification/infrastructure/workers/processors/dispatch-delivery-plan.processor.ts) | 파일 단위 |
| [infrastructure/workers/processors/schedule-notification-delivery-chunk.processor.ts](../src/domains/notification/infrastructure/workers/processors/schedule-notification-delivery-chunk.processor.ts) | 공개용 재구성 |
| [notification.module.ts](../src/domains/notification/notification.module.ts) | 파일 단위 |
| [notification.worker.module.ts](../src/domains/notification/notification.worker.module.ts) | 파일 단위 |
| [policy/course-timetable-notification-input.mapper.ts](../src/domains/notification/policy/course-timetable-notification-input.mapper.ts) | 공개용 재구성 |
| [policy/notification.policy.module.ts](../src/domains/notification/policy/notification.policy.module.ts) | 부분 발췌 |
| [policy/notify-course-timetable-change.handler.ts](../src/domains/notification/policy/notify-course-timetable-change.handler.ts) | 공개용 재구성 |
| [presentation/graphql/inputs/mark-notification-as-read.input.gql.ts](../src/domains/notification/presentation/graphql/inputs/mark-notification-as-read.input.gql.ts) | 파일 단위 |
| [presentation/graphql/outputs/mark-notification-as-read.payload.gql.ts](../src/domains/notification/presentation/graphql/outputs/mark-notification-as-read.payload.gql.ts) | 파일 단위 |
| [presentation/mappers/notification.gql.mapper.ts](../src/domains/notification/presentation/mappers/notification.gql.mapper.ts) | 파일 단위 |
| [presentation/notification.presentation.module.ts](../src/domains/notification/presentation/notification.presentation.module.ts) | 부분 발췌 |
| [presentation/resolvers/mutations/mark-notification-as-read.resolver.ts](../src/domains/notification/presentation/resolvers/mutations/mark-notification-as-read.resolver.ts) | 파일 단위 |

## 출석

| 파일 | 포함 방식 |
| --- | --- |
| [application/course.application.module.ts](../src/domains/course/application/course.application.module.ts) | 부분 발췌 |
| [application/decorators/course-command.decorator.ts](../src/domains/course/application/decorators/course-command.decorator.ts) | 부분 발췌 |
| [application/dto/inputs/mark-attendance.input.dto.ts](../src/domains/course/application/dto/inputs/mark-attendance.input.dto.ts) | 파일 단위 |
| [application/dto/outputs/attendance.output.dto.ts](../src/domains/course/application/dto/outputs/attendance.output.dto.ts) | 파일 단위 |
| [application/dto/outputs/mark-attendance.output.dto.ts](../src/domains/course/application/dto/outputs/mark-attendance.output.dto.ts) | 파일 단위 |
| [application/mappers/attendance.mapper.ts](../src/domains/course/application/mappers/attendance.mapper.ts) | 파일 단위 |
| [application/services/course-command.service.interface.ts](../src/domains/course/application/services/course-command.service.interface.ts) | 파일 단위 |
| [application/services/course-mutation-gate.service.interface.ts](../src/domains/course/application/services/course-mutation-gate.service.interface.ts) | 파일 단위 |
| [application/use-cases/commands/mark-attendance.use-case.ts](../src/domains/course/application/use-cases/commands/mark-attendance.use-case.ts) | 파일 단위 |
| [course.module.ts](../src/domains/course/course.module.ts) | 파일 단위 |
| [domain/aggregates/attendance.aggregate.ts](../src/domains/course/domain/aggregates/attendance.aggregate.ts) | 파일 단위 |
| [domain/entities/attendance-mark.entity.ts](../src/domains/course/domain/entities/attendance-mark.entity.ts) | 파일 단위 |
| [domain/enums/approval-strategy.enum.ts](../src/domains/course/domain/enums/approval-strategy.enum.ts) | 파일 단위 |
| [domain/enums/attendance-identity-type.enum.ts](../src/domains/course/domain/enums/attendance-identity-type.enum.ts) | 파일 단위 |
| [domain/enums/attendance-status.enum.ts](../src/domains/course/domain/enums/attendance-status.enum.ts) | 파일 단위 |
| [domain/enums/attendance-target-ineligibility-reasons.enum.ts](../src/domains/course/domain/enums/attendance-target-ineligibility-reasons.enum.ts) | 파일 단위 |
| [domain/enums/class-session-status.enum.ts](../src/domains/course/domain/enums/class-session-status.enum.ts) | 파일 단위 |
| [domain/enums/completion-status.enum.ts](../src/domains/course/domain/enums/completion-status.enum.ts) | 파일 단위 |
| [domain/enums/course-instructor-role.enum.ts](../src/domains/course/domain/enums/course-instructor-role.enum.ts) | 파일 단위 |
| [domain/enums/course-status.enum.ts](../src/domains/course/domain/enums/course-status.enum.ts) | 파일 단위 |
| [domain/enums/course-type.enum.ts](../src/domains/course/domain/enums/course-type.enum.ts) | 파일 단위 |
| [domain/enums/enrollment-round-status.enum.ts](../src/domains/course/domain/enums/enrollment-round-status.enum.ts) | 파일 단위 |
| [domain/enums/enrollment-status.enum.ts](../src/domains/course/domain/enums/enrollment-status.enum.ts) | 파일 단위 |
| [domain/enums/enrollment-type.enum.ts](../src/domains/course/domain/enums/enrollment-type.enum.ts) | 파일 단위 |
| [domain/enums/lesson-status.enum.ts](../src/domains/course/domain/enums/lesson-status.enum.ts) | 파일 단위 |
| [domain/enums/platform-content-status.enum.ts](../src/domains/course/domain/enums/platform-content-status.enum.ts) | 파일 단위 |
| [domain/policies/attendance-target-eligibility.policy.ts](../src/domains/course/domain/policies/attendance-target-eligibility.policy.ts) | 파일 단위 |
| [domain/repositories/attendance.repository.interface.ts](../src/domains/course/domain/repositories/attendance.repository.interface.ts) | 파일 단위 |
| [infrastructure/course.infrastructure.module.ts](../src/domains/course/infrastructure/course.infrastructure.module.ts) | 부분 발췌 |
| [infrastructure/persistence/attendance-mark.orm-entity.ts](../src/domains/course/infrastructure/persistence/attendance-mark.orm-entity.ts) | 파일 단위 |
| [infrastructure/persistence/attendance.orm-entity.ts](../src/domains/course/infrastructure/persistence/attendance.orm-entity.ts) | 파일 단위 |
| [infrastructure/persistence/mikro-attendance.repository.ts](../src/domains/course/infrastructure/persistence/mikro-attendance.repository.ts) | 파일 단위 |
| [infrastructure/services/course-mutation-gate.service.ts](../src/domains/course/infrastructure/services/course-mutation-gate.service.ts) | 파일 단위 |
| [presentation/course.presentation.module.ts](../src/domains/course/presentation/course.presentation.module.ts) | 부분 발췌 |
| [presentation/graphql/inputs/mark-attendance.input.gql.ts](../src/domains/course/presentation/graphql/inputs/mark-attendance.input.gql.ts) | 파일 단위 |
| [presentation/graphql/outputs/mark-attendance.payload.gql.ts](../src/domains/course/presentation/graphql/outputs/mark-attendance.payload.gql.ts) | 파일 단위 |
| [presentation/resolvers/mutations/mark-attendance.resolver.ts](../src/domains/course/presentation/resolvers/mutations/mark-attendance.resolver.ts) | 파일 단위 |

## 공통 기반

| 파일 | 포함 방식 |
| --- | --- |
| [domain/aggregate-root.ts](../src/shared/domain/aggregate-root.ts) | 파일 단위 |
| [domain/base.entity.ts](../src/shared/domain/base.entity.ts) | 파일 단위 |
| [domain/interfaces/domain-event.interface.ts](../src/shared/domain/interfaces/domain-event.interface.ts) | 파일 단위 |
| [domain/services/domain-event-publisher.interface.ts](../src/shared/domain/services/domain-event-publisher.interface.ts) | 파일 단위 |
| [domain/value-object.ts](../src/shared/domain/value-object.ts) | 파일 단위 |
| [infrastructure/filters/tenant.filter.ts](../src/shared/infrastructure/filters/tenant.filter.ts) | 파일 단위 |
| [infrastructure/persistence/tenant-filter.util.ts](../src/shared/infrastructure/persistence/tenant-filter.util.ts) | 파일 단위 |

## 단위 테스트

| 파일 | 포함 방식 |
| --- | --- |
| [course/infrastructure/services/course-mutation-gate.service.spec.ts](../test/domains/course/infrastructure/services/course-mutation-gate.service.spec.ts) | 파일 단위 |
| [notification/application/use-cases/commands/schedule-course-timetable-notification.use-case.spec.ts](../test/domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case.spec.ts) | 공개용 재구성 |
| [notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.spec.ts](../test/domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.spec.ts) | 공개용 재구성 |
| [notification/policy/notify-course-timetable-change.handler.spec.ts](../test/domains/notification/policy/notify-course-timetable-change.handler.spec.ts) | 공개용 재구성 |

## 통합 테스트

| 파일 | 포함 방식 |
| --- | --- |
| [domains/course/attendance-optimistic-version.integration.spec.ts](../test/integration/domains/course/attendance-optimistic-version.integration.spec.ts) | 파일 단위 |
| [domains/course/course-mutation-gate.integration.spec.ts](../test/integration/domains/course/course-mutation-gate.integration.spec.ts) | 부분 발췌 |
| [domains/notification/notification-delivery-pipeline.integration.spec.ts](../test/integration/domains/notification/notification-delivery-pipeline.integration.spec.ts) | 파일 단위 |

## 공개본 실행 테스트

| 파일 | 포함 방식 |
| --- | --- |
| [notification-identity.test.mjs](../test/excerpts/notification-identity.test.mjs) | 공개본 테스트 |
| [notification-sender.test.mjs](../test/excerpts/notification-sender.test.mjs) | 공개본 테스트 |
| [performance.test.mjs](../test/excerpts/performance.test.mjs) | 공개본 테스트 |

[package.json](../package.json)은 공개본 테스트 명령만 제공합니다. 서버 기동이나 원본 통합 테스트 설정은 포함하지 않습니다.

## 성능 측정 하네스

[측정 범위와 읽는 순서](../scripts/performance/README.md)

| 파일 | 포함 방식 |
| --- | --- |
| [adapters.mjs](../scripts/performance/adapters.mjs) | 파일 단위 |
| [api-bootstrap.mjs](../scripts/performance/api-bootstrap.mjs) | 파일 단위 |
| [api-launcher.mjs](../scripts/performance/api-launcher.mjs) | 파일 단위 |
| [block-control.mjs](../scripts/performance/block-control.mjs) | 파일 단위 |
| [calibration.mjs](../scripts/performance/calibration.mjs) | 파일 단위 |
| [cli.mjs](../scripts/performance/cli.mjs) | 파일 단위 |
| [confidence.mjs](../scripts/performance/confidence.mjs) | 파일 단위 |
| [config.mjs](../scripts/performance/config.mjs) | 파일 단위 |
| [cpu-profile.mjs](../scripts/performance/cpu-profile.mjs) | 파일 단위 |
| [dataset.mjs](../scripts/performance/dataset.mjs) | 파일 단위 |
| [experiment.mjs](../scripts/performance/experiment.mjs) | 파일 단위 |
| [instrumentation.mjs](../scripts/performance/instrumentation.mjs) | 파일 단위 |
| [measurement-quality.mjs](../scripts/performance/measurement-quality.mjs) | 파일 단위 |
| [probe.mjs](../scripts/performance/probe.mjs) | 파일 단위 |
| [request-probe.mjs](../scripts/performance/request-probe.mjs) | 파일 단위 |
| [results.mjs](../scripts/performance/results.mjs) | 파일 단위 |
| [single-run.mjs](../scripts/performance/single-run.mjs) | 파일 단위 |
| [sql-diagnostics.mjs](../scripts/performance/sql-diagnostics.mjs) | 파일 단위 |
| [statistics.mjs](../scripts/performance/statistics.mjs) | 파일 단위 |
| [telemetry.mjs](../scripts/performance/telemetry.mjs) | 파일 단위 |
| [validation-control.mjs](../scripts/performance/validation-control.mjs) | 파일 단위 |
| [verification.mjs](../scripts/performance/verification.mjs) | 파일 단위 |
| [scenarios/student-search-usecase.json](../scripts/performance/scenarios/student-search-usecase.json) | 파일 단위 |
| [scenarios/student-search-graphql.json](../scripts/performance/scenarios/student-search-graphql.json) | 파일 단위 |

## PULSAR

| 자료 | 포함 방식 |
| --- | --- |
| [설계 배경과 운영 흐름](pulsar/README.md) | 공개본 안내 |
| [전체 규칙](pulsar/rules.snapshot.md) | revision 59 · 규칙 410개 |
| [대표 규칙](pulsar/rules.excerpt.md) | 읽기 안내용 7개 발췌 |
| [원장 연산 예시](pulsar/rule-add.excerpt.json) | 실제 rule.add 1건 |

[발췌 범위](excerpt-scope.md) · [README로 돌아가기](../README.md)
