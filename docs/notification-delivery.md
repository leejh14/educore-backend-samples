# 알림: 이벤트에서 발송 결과까지

이 문서는 시간표 변경 알림을 진입점으로 삼습니다. 이 진입점은 `IN_APP` 채널을 선택합니다. 공통 전달 파이프라인에는 외부 채널 발송과 재시도도 포함되어 있습니다. 이벤트 ID 전파와 외부 단건 adapter는 이력서의 설계 의도를 설명하기 위해 공개본에서 재구성했습니다.

## 이벤트와 중복 제거

[이벤트 handler](../src/domains/notification/policy/notify-course-timetable-change.handler.ts)는 `courseId`, `changeId`와 전달 컨텍스트의 `sourceEventId`를 검증합니다. Outbox가 전달한 최초 행 ID를 입력의 `eventId`에 넣어 [예약 UseCase](../src/domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case.ts)를 호출합니다. 입력을 다시 처리할 때 새 ID를 생성하지 않습니다.

`changeId`는 시간표 업무 변경 건, `sourceEventId`는 Outbox 전달 컨텍스트의 ID, `eventId`는 이를 보존하는 알림 입력 필드입니다. `sourceEntityId`에는 기존처럼 `changeId`를 담습니다. 두 ID를 같은 값으로 취급하지 않습니다.

| 경계 | 유지하는 정보 |
| --- | --- |
| Policy → 예약 UseCase | `context.sourceEventId` → `input.eventId` |
| 예약 → fan-out scheduler | 수신자 요청마다 최초 `eventId` 유지 |
| scheduler → 큐 JSON → worker | `eventId`를 별도 필드로 직렬화·복원 |
| worker → 청크 처리 → 생성 | `CreateNotificationInputDto.eventId`까지 전달 |
| 생성 → 중복 제거 | 수신자·알림 종류·대상·예약 구분에 최초 이벤트 ID 추가 |
| 일부 실패 → 청크 재예약 | 실패 항목의 최초 ID 유지 |

[DedupeKey](../src/domains/notification/domain/value-objects/dedupe-key.vo.ts)는 이벤트 ID가 있으면 필드 경계를 구분하는 키를 만듭니다. 과거 payload처럼 ID가 없는 입력은 기존 키 형식을 유지합니다. 새 시간표 알림의 진입점에서는 ID 누락을 거부합니다. 아래는 같은 강좌·알림 종류·예약 구분에 대한 설명용 예제입니다.

기존 키와 새 키는 서로 다른 값입니다. 운영 데이터에 적용할 때 필요한 키 이행이나 전환기 중복 조회는 이 공개용 재구성에 포함하지 않았습니다. ID 없는 과거 작업과 ID 있는 새 작업을 섞어도 같은 이벤트가 자동으로 중복 제거된다는 뜻은 아닙니다.

| 수신자 | 업무 변경 건 | 최초 이벤트 ID | 결과 |
| --- | --- | --- | --- |
| 학생 A | 변경 1 | E1 | 알림 생성 |
| 학생 A | 변경 1 | E1 재전달 | 같은 키이므로 중복 생성 방지 |
| 학생 A | 변경 1 | E2 | 같은 대상이어도 새 이벤트이므로 새 키 |
| 학생 B | 변경 1 | E1 | 다른 수신자이므로 별도 키 |

수신자와 대상만으로 키를 만들면 E2도 중복으로 취급할 수 있습니다. 최초 이벤트 ID를 보존하면 재전달과 새 이벤트를 구분할 수 있습니다. 같은 업무 이벤트를 재발행하면서 Outbox 행도 새로 만든다면 이 예시에서는 새 이벤트로 판단합니다. 생산자가 동일 이벤트의 ID를 유지하는 것이 전제입니다.

[CreateNotificationUseCase](../src/domains/notification/application/use-cases/commands/create-notification.use-case.ts)는 저장 전에 키를 조회합니다. 동시에 같은 키가 들어오는 경우를 위해 unique 제약 위반도 처리합니다. DB 제약은 [Notification ORM entity](../src/domains/notification/infrastructure/persistence/notification.orm-entity.ts), 조회와 저장은 [repository](../src/domains/notification/infrastructure/persistence/mikro-notification.repository.ts)에서 확인할 수 있습니다. savepoint를 끝낼 때 발생하는 충돌은 상위 청크 처리에서도 흡수합니다.

## 많은 수신자를 처리하는 경계

```mermaid
flowchart TD
    E[시간표 변경 이벤트] --> H[Policy handler]
    H --> S[수신자 조회와 알림 예약]
    S --> Q[Graphile 청크 작업]
    Q --> C[ProcessDeliveryChunk]
    C --> N[수신자별 Notification 생성]
    N --> P[DeliveryPlan과 수신자 저장]
    P --> J[dispatch job 예약]
    J --> D[DispatchDeliveryPlan]
```

[Fan-out scheduler](../src/domains/notification/infrastructure/jobs/graphile-fan-out-scheduler.ts)는 수신자 요청을 청크 작업으로 등록합니다. [청크 processor](../src/domains/notification/infrastructure/workers/processors/schedule-notification-delivery-chunk.processor.ts)가 작업 payload를 Application 입력으로 바꿉니다. 인프라 작업 payload에는 테넌트 정보도 포함됩니다. 테넌트 실행 컨텍스트를 복원하는 공통 worker 런타임은 발췌 범위 밖입니다.

[ProcessDeliveryChunkUseCase](../src/domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.ts)는 새 트랜잭션을 시작합니다. 각 수신자의 알림 생성은 savepoint로 감쌉니다. savepoint는 해당 수신자의 실패만 되돌리고 나머지 처리를 이어 가기 위한 DB 경계입니다.

성공한 생성 결과를 모은 뒤 [CreateBatchDeliveryPlanUseCase](../src/domains/notification/application/use-cases/commands/create-batch-delivery-plan.use-case.ts)가 발송 계획과 수신자를 저장합니다. [작업 scheduler](../src/domains/notification/infrastructure/jobs/graphile-delivery-job-scheduler.ts)는 같은 트랜잭션 컨텍스트로 dispatch job을 등록합니다. DB에 알림을 만들었지만 발송 작업은 등록되지 않는 간극을 줄이려는 구조입니다.

실패 항목이 없으면 재예약하지 않습니다. 실패 항목과 새 알림 생성에 성공한 항목이 함께 있으면 실패 항목만 재예약합니다. 실패 항목이 있는데 새로 생성한 알림이 하나도 없으면 예외를 던져 청크 전체를 worker 재시도 대상으로 만듭니다. 중복·건너뛴 항목과 실패 항목만 있는 경우도 여기에 포함됩니다. 실패 항목의 재예약 자체가 실패해도 예외가 전파되어 청크 트랜잭션이 롤백됩니다.

## 발송 준비와 외부 호출을 분리하기

[DispatchDeliveryPlanUseCase](../src/domains/notification/application/use-cases/orchestrators/dispatch-delivery-plan.use-case.ts)의 일반 발송 경로를 다음 순서로 읽을 수 있습니다.

1. [PrepareDeliveryDispatchUseCase](../src/domains/notification/application/use-cases/commands/prepare-delivery-dispatch.use-case.ts)가 계획을 claim하고 `SENDING` 상태와 발송 시도를 기록합니다. 이 작업은 별도 DB 트랜잭션입니다.
2. 준비 작업이 반환된 뒤 콘텐츠를 구하고 `sendBatch`를 호출합니다. 발송 계약과 채널 선택은 [provider interface](../src/domains/notification/domain/services/notification-provider.service.interface.ts)와 [provider 구현](../src/domains/notification/infrastructure/provider/notification-provider.service.ts)에 있습니다.
3. 결과 배열을 받으면 [RecordAttemptOutcomeUseCase](../src/domains/notification/application/use-cases/commands/record-attempt-outcome.use-case.ts)로 발송 시도의 결과를 기록하고 수신자별 상태 갱신을 별도로 시도합니다. 현재 `updateRecipientStatuses`는 저장 예외를 로그로 남긴 뒤 다음 단계를 진행합니다.
4. 결과 배열을 받은 경로는 [계획 완료 처리](../src/domains/notification/application/use-cases/commands/finalize-delivery-completed.use-case.ts)를 수행합니다. 수신자 전원이 실패한 결과도 이 경로에 들어오므로 계획 완료는 전원 발송 성공이나 수신자 상태 저장 성공을 뜻하지 않습니다. 콘텐츠 생성·발송 호출 자체가 예외를 던진 경우에는 [계획 실패 처리](../src/domains/notification/application/use-cases/commands/finalize-delivery-failure.use-case.ts)를 수행합니다.
5. 수신자별 결과 중 재시도할 수 있는 실패를 골라 후속 계획 생성을 시도합니다. 일반 알림의 수신자별 retry generation과 계획 자체의 `maxAttempts`는 서로 다른 제한입니다. 현재 발췌는 원 계획 완료 후 후속 계획을 별도로 만들고, 생성 실패 시 로그를 남깁니다. 모든 재시도 가능한 실패가 반드시 재예약된다는 보장은 이 코드만으로 성립하지 않습니다.

상태를 조건부로 갱신하는 SQL은 [DeliveryPlanTransitionService](../src/domains/notification/infrastructure/persistence/delivery-plan-transition.service.ts)에 있습니다. 발송 결과 기록과 수신자 상태 갱신, 완료 처리를 전부 하나의 트랜잭션이라고 해석하면 안 됩니다. 각 메서드의 경계를 확인해야 합니다.

외부 발송이 성공한 직후 프로세스가 종료되면 DB에 결과가 남지 않을 수 있습니다. 알림 생성 키와 job key는 이 외부 시스템의 불확실성까지 없애지는 않습니다. 이 발췌본은 외부 전달의 exactly-once를 주장하지 않습니다. 실제 채널 SDK와 외부 서비스의 멱등성 지원도 포함하지 않습니다.

## 복수 수신자 계약과 단건 발송

강좌 최대 인원 50명, 수신자별 콘텐츠와 실패 처리를 고려해 단건 발송을 선택했다는 이력서의 판단을 [SingleRecipientBatchSender](../src/domains/notification/infrastructure/senders/single-recipient-batch-sender.ts)로 표현했습니다. **현재 원본의 SENS SMS sender는 배치 API를 사용합니다.** 따라서 이 파일은 과거 구현의 복사본이나 현재 운영 SMS 경로라고 소개하지 않습니다.

아래는 [조립 함수](../src/domains/notification/infrastructure/provider/create-single-recipient-provider.ts)를 사용했을 때의 예시입니다. 공개 NestJS 모듈에 실제 transport를 등록해 서버로 기동하는 구성은 생략했습니다.

```text
DispatchDeliveryPlanUseCase
  → NotificationProviderService.sendBatch(수신자 목록)
    → SingleRecipientBatchSender.sendBatch(수신자 목록)
      → resolveContent(수신자별 본문)
      → transport.send(한 수신자의 주소와 본문)
    ← 수신자별 성공·실패·재시도 가능 여부
  → 시도 결과 기록·수신자 상태 갱신·후속 계획
```

[조립 함수](../src/domains/notification/infrastructure/provider/create-single-recipient-provider.ts)는 기존 Provider에 이 전략을 넣는 연결점입니다. 실제 외부 연결을 수행하는 `transport.send`와 개인화에 필요한 콘텐츠 조회는 호출자가 주입합니다. `DispatchDeliveryPlanUseCase`가 넘기는 `recipientId`는 **회원 ID가 아니라 발송계획 수신자 행 ID**입니다. 콘텐츠 조회 함수는 이 행에서 회원·알림 정보를 찾아야 하며, 후속 계획에서는 새 행 ID를 받습니다. 테스트에서도 행 ID와 회원 이름을 별도로 둡니다.

여러 수신자를 받는 상위 계약은 유지하므로, 채널의 요구가 달라지면 이 자리를 배치 API 구현으로 바꿀 수 있습니다.

### transport의 성공·실패 계약

`transport.send`는 provider가 요청을 접수한 경우에만 정수 2xx `httpStatus`와 비어 있지 않은 `providerMessageId`를 반환합니다. 이는 최종 전달 완료를 뜻하지 않습니다. HTTP 2xx 본문에 포함된 업무 오류는 provider별 transport가 해석해 예외로 전달해야 합니다.

| transport의 결과 | 단건·배치 adapter의 처리 |
| --- | --- |
| 2xx와 메시지 식별자 | 단건은 응답을 반환하고 배치는 해당 수신자를 성공으로 기록 |
| 비2xx 또는 필수 값이 없는 응답 | `UNCONFIRMED_SEND_RESULT` 예외. 배치에서는 해당 수신자 실패, 자동 재시도 대상에서 제외 |
| `RecipientSendError` 예외 | 오류 코드와 명시된 `isRetryable`을 배치 결과에 보존 |
| 그 밖의 예외 | 배치에서 `UNCLASSIFIED_SEND_FAILURE`로 기록, 자동 재시도 대상에서 제외 |

단건 `send`도 응답을 검증하므로 HTTP 503을 정상 반환하는 transport를 연결해도 성공으로 통과시키지 않습니다. `isRetryable: true`는 **provider 미접수가 확인되어 재요청이 안전한 실패**에만 사용합니다. 429·503 같은 상태 코드나 timeout만으로 그 여부를 추정하지 않습니다.

- 외부 호출은 **한 `sendBatch` 호출 안에서** 설정한 동시성 한도를 지킵니다. 여러 배치·worker를 합한 전역 상한은 별도입니다. 테스트에서는 한 배치의 최대 2개 호출을 검증하며, 운영 최적값을 주장하지 않습니다.
- 한 수신자의 실패가 다른 수신자의 호출을 취소하지 않습니다. 반환 배열은 입력 수신자 순서를 유지합니다.
- 잘못된 주소와 분류된 영구 실패는 재시도하지 않습니다. 외부 adapter가 재시도 가능한 실패로 분류한 항목만 `isRetryable: true`를 반환합니다.
- 미분류 오류는 `UNCLASSIFIED_SEND_FAILURE`로 남깁니다. 이미 발송됐을 수 있는 timeout을 미발송으로 단정해 자동 재발송하지 않습니다. 운영에서는 조회·조사 등 별도 해소 절차가 필요합니다.
- 이 adapter 자체는 재시도하거나 DB 상태를 갱신하지 않습니다. 결과를 상위 발송 오케스트레이터로 돌려줍니다.

공개본의 제한된 worker pool은 외부 라이브러리 없이 실행하기 위한 구성입니다. 원본 공통 동시성 유틸리티와 실제 채널 설정·서명·오류 분류 adapter는 포함하지 않았습니다.

## 함께 읽을 테스트

- [실행 가능한 ID 전파 테스트](../test/excerpts/notification-identity.test.mjs): 최초 ID의 큐 직렬화·복원, 재시도 키 유지, 새 이벤트·다른 수신자 구분.
- [실행 가능한 발송 테스트](../test/excerpts/notification-sender.test.mjs): 개인화·동시성 상한·부분 실패와 함께 HTTP 503 정상 반환, 비2xx·불완전 응답 거부, 2xx 접수 응답 보존을 검증합니다. 외부 서비스는 테스트용 transport를 사용합니다.

- [예약 UseCase 테스트](../test/domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case.spec.ts): 수신자와 변경 건을 생성 요청에 전달하는 방식.
- [청크 처리 테스트](../test/domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case.spec.ts): 그룹 구성, 중복, 부분 실패 처리.
- [Policy handler 테스트](../test/domains/notification/policy/notify-course-timetable-change.handler.spec.ts): 이벤트 입력과 호출 연결.
- [전달 파이프라인 통합 테스트](../test/integration/domains/notification/notification-delivery-pipeline.integration.spec.ts): 실제 PostgreSQL을 사용한 정상·중복 처리 사례입니다. Graphile Worker·스케줄러·발송 Provider는 테스트 대역이며 worker의 요청 컨텍스트만 모사합니다. 가입 이벤트의 기존 중복 키 경로를 다루며, 재구성한 시간표 `eventId` 경로는 위 공개본 테스트에서 확인합니다.

별도 API 예시로 [알림 읽음 처리 resolver](../src/domains/notification/presentation/resolvers/mutations/mark-notification-as-read.resolver.ts)와 [UseCase](../src/domains/notification/application/use-cases/commands/mark-notification-as-read.use-case.ts)도 담았습니다. 이 요청은 위 백그라운드 전달 흐름과 별개의 진입점입니다.

[README로 돌아가기](../README.md)
