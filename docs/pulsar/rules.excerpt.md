# 대표 규칙 발췌

PULSAR 규칙의 구체성과 검증 방식을 보여 주는 자료입니다. 원본 Projection의 revision 59에서 아래 규칙 본문을 그대로 발췌했습니다.

이 문서는 [전체 규칙 스냅샷](rules.snapshot.md)의 읽기 입문용 발췌이며, 이 공개 폴더에 적용할 실행 지침이 아닙니다. PULSAR를 실제로 적용할 때는 전체 현재 Projection을 읽습니다.

| 읽을 관점 | 규칙 |
| --- | --- |
| 상태를 소유하는 단위 | R-0010 |
| 도메인별 계층의 책임 | R-0038 |
| DB 변경과 이벤트 저장의 경계 | R-0047 |
| 비동기 작업의 테넌트 복원 | R-0128 |
| 계층 간 데이터 모델 | R-0186 |
| 상태 변경과 조회의 구분 | R-0327 |
| 입력 크기에 따른 동시성 제한 | R-0729 |

## R-0010 Aggregate Repository 소유권

```text
RULE: Repository Port는 Aggregate Root마다 하나만 두고 Aggregate 내부 Entity용 Repository를 만들지 않는다.
VERIFY[STATIC]: Aggregate Root와 Repository Port 목록을 대조한다.; PASS: Root별 Repository가 하나이고 내부 Entity Repository가 없다.
```

## R-0038 DDD 계층별 책임

```text
RULE: Domain은 순수 비즈니스 모델, Application은 CQRS UseCase 조율, Infrastructure는 Domain Repository·Service Port와 Application ACL Port의 기술 구현 및 영속성·외부 API·messaging, Presentation은 client interaction과 요청·응답 mapping을 담당하고 Application UseCase만 호출한다.
VERIFY[STATIC]: 파일 위치, import와 class 책임을 계층별 책임표에 대조한다.; PASS: 각 구성요소의 state·side effect·dependency가 지정 계층 책임에 속한다.
```

## R-0047 Domain Event Outbox 원자성

```text
RULE: Aggregate state 변경과 `domain_event_outbox` 저장은 같은 transaction에서 commit 또는 rollback되고 broker 외부 발행은 commit 이후에만 수행한다.
VERIFY[TEST]: rollback·commit·publisher integration test를 실행한다.; PASS: rollback에는 state와 outbox가 없고 commit된 record만 외부 발행된다.
```

## R-0128 Outbox Consumer Tenant 복원

```text
RULE: `DomainEventOutboxProcessor`는 각 outbox record의 tenantId로 처리 EntityManager의 tenant filter를 복원한 뒤 Handler를 실행한다.
VERIFY[TEST]: 서로 다른 tenant record를 연속 처리한다.; PASS: 각 Handler query가 record tenant의 row만 본다.
```

## R-0186 계층별 데이터 모델 독립성

```text
RULE: Domain은 Entity와 Value Object, Application은 DTO, Presentation은 GraphQL 타입을 독립적으로 정의하며 GraphQL 타입이나 DTO가 Domain Entity를 상속하거나 `PickType`·`OmitType`으로 파생하지 않는다.
VERIFY[STATIC]: 계층별 타입 선언의 상속과 utility-type 사용을 검사한다.; PASS: 각 경계 타입이 자기 계층에 독립 정의되고 Domain Entity에서 파생되지 않는다.
```

## R-0327 Command와 Query 동작 분리

```text
RULE: Command UseCase만 자기 BC 상태 변경과 Domain Event 발행을 수행하고 최소 정보인 ID 중심 DTO를 반환하며 Query UseCase는 상태 변경과 Event 발행 없이 조회 결과 DTO만 반환한다.
VERIFY[STATIC]: Command와 Query의 write·publish 및 return type을 검사한다.; PASS: CQS side effect와 return contract가 분리된다.
```

## R-0729 비동기 동시성 선택과 상한

```text
RULE: 신규·변경 production code에서 서로 data dependency가 없고 transaction·failure·resource semantics가 안전한 고정 개수 비동기 작업은 Promise.all로 실행하며, runtime 입력에 따라 작업 수가 증가하는 database 조회는 batch query 또는 DataLoader를 우선하고 batch가 불가능한 가변 fan-out은 @shared/application/utils/concurrency.util의 computeConcurrently와 workload별 UPPER_SNAKE_CASE concurrency 상수를 사용한다; 부분 성공에서 모든 결과를 관측해야 하면 같은 module의 computeConcurrentlySettled를 사용하고 Array.prototype.map이 만든 가변 iterable을 raw Promise.all에 전달하지 않는다.
WHY: 입력 크기만큼 동시 작업이 시작되어 connection pool과 외부 dependency를 고갈시키는 것을 막고 전체 성공과 부분 성공 semantics를 명시한다.
VERIFY[TEST]: pnpm run test test/shared/application/utils/concurrency.util.spec.ts --runInBand를 실행하고 신규·변경 production의 Promise.all argument source를 검사한다.; PASS: test가 exit code 0이고 가변 fan-out은 batch·DataLoader 또는 named limit의 공통 utility를 사용한다.
```

[PULSAR 소개로 돌아가기](README.md)
