# PULSAR: 여러 에이전트가 같은 설계 기준으로 작업하기

PULSAR는 프로젝트의 설계 기준을 규칙으로 기록하고, AI 에이전트가 작업 중 같은 기준을 반복 확인하도록 하는 체계입니다. 에이전트나 모델이 달라도 명명, 계층, 의존 방향과 실패 처리 방식이 일관되게 이어지도록 하는 것이 목적입니다.

이 자료는 프로젝트에서 사용하는 방식과 **전체 규칙 스냅샷**을 소개합니다. 원본 revision 59의 규칙 410개를 포함했습니다. 내부 식별자는 일반화하며, 설치 패키지와 원장 전체 이력은 포함하지 않습니다.

읽는 순서는 이 문서의 운영 흐름 → [대표 규칙 7개](rules.excerpt.md) → [전체 규칙](rules.snapshot.md)입니다. 전체 규칙은 발췌 시점의 문서이며 이 공개 폴더에 적용할 실행 지침은 아닙니다.

## 어떤 문제를 다루는가

“DDD를 적용한다”는 설명만으로는 구체적인 코드 형태가 정해지지 않습니다. 저장소 인터페이스를 어디에 둘지, GraphQL 타입과 도메인 모델을 공유할지, 비동기 이벤트를 어느 트랜잭션에서 기록할지에 대해 작업마다 다른 선택이 나올 수 있습니다.

PULSAR에는 이러한 선택을 프로젝트의 구체적인 규칙으로 남깁니다. 규칙에는 지켜야 할 조건과 검증 방법을 함께 적습니다. 예를 들어 이벤트 기록 규칙은 “안정적으로 전달한다”에서 끝나지 않고, 상태 변경과 Outbox 저장이 함께 commit 또는 rollback되어야 한다고 명시합니다.

## 규칙이 저장되고 전달되는 구조

```text
원본 프로젝트
├── .pulsar/
│   ├── ledger.json       # 규칙 추가·교체 등의 변경을 기록하는 정본
│   ├── rules.md          # 원장에서 생성한 현재 규칙 문서(Projection)
│   └── review-agents/    # 전문 리뷰 에이전트의 담당 범위
└── AGENTS.md             # 활성화 조건과 작업 절차
```

`ledger.json`은 변경 연산을 트랜잭션 단위로 기록합니다. `rules.md`는 이 원장에서 생성하며, 에이전트가 읽는 형태로 현재 규칙을 제공합니다. 이 생성 문서를 **Projection**이라고 부릅니다. 원장과 생성 문서를 직접 손으로 고쳐 서로 다른 기준을 만들지 않습니다.

공개본에는 실제 `rule.add` 연산 하나를 [JSON 발췌](rule-add.excerpt.json)로 담았습니다. 이 파일은 원장의 데이터 형태를 보여 주는 예시이며 전체 원장이나 적용할 변경 요청이 아닙니다. [전체 규칙 문서](rules.snapshot.md)는 현재 유효한 규칙, 참조와 기존 Adoption 항목을 포함한 Projection 스냅샷입니다.

| 필드 | 담는 내용 |
| --- | --- |
| `id`, `title` | 규칙의 식별자와 주제 |
| `directive` | 적용할 구체적인 의무 또는 금지 |
| `rationale` | 선택 이유. 기록이 없으면 `null` |
| `verification` | 확인 방법과 통과 조건 |

## 작업과 규칙 변경의 흐름

프로젝트 개발 작업에서는 현재 Projection 전체를 읽습니다. 계획을 세우고, 변경을 만들고, 결과를 검토할 때 전체 규칙과 다시 대조합니다. 특정 주제의 규칙만 골라 적용하는 방식은 아닙니다. 대화가 압축되어 본문을 잃으면 다음 규칙 적용 판단 전에 다시 읽습니다.

규칙 자체를 바꿀 때는 별도의 절차를 사용합니다.

1. 기존 규칙과의 중복·충돌, 변경이 영향을 주는 자료를 확인합니다.
2. 추가·교체할 내용과 영향이 담긴 Prepared Change를 만듭니다.
3. 구조 검사와 의미 검토를 거쳐 사용자가 정확한 변경 내용을 승인합니다.
4. 승인된 변경을 원장에 반영하고 Projection을 다시 생성합니다.

전문 리뷰 에이전트는 책임별로 검토 범위를 나눕니다. 프로젝트의 기본 반복 검토와 별개이며, 명시적으로 요청한 경우에 실행합니다. 전문 리뷰가 항상 자동 실행되는 것으로 소개하지 않습니다.

## 공개 코드와 함께 읽기

먼저 [대표 규칙 발췌](rules.excerpt.md)를 읽고, 아래 코드에서 규칙이 다루는 설계 문제를 확인할 수 있습니다. 이 연결은 설계 배경 안내이며 공개 코드 전체의 규칙 준수 판정은 아닙니다.

| 설계 문제 | 규칙 | 관련 공개 코드 |
| --- | --- | --- |
| 도메인별 계층의 역할을 나누기 | R-0038 | [폴더 구조와 모듈 연결](../architecture.md) |
| 저장 계약을 상태 소유 단위에 두기 | R-0010 | [Attendance repository 계약](../../src/domains/course/domain/repositories/attendance.repository.interface.ts) |
| GraphQL 입력과 작업 입력을 구분하기 | R-0186 | [출석 resolver](../../src/domains/course/presentation/resolvers/mutations/mark-attendance.resolver.ts) |
| 상태 변경과 이벤트 저장을 함께 되돌리기 | R-0047 | [출석 잠금·롤백 통합 테스트](../../test/integration/domains/course/course-mutation-gate.integration.spec.ts) |

## 코드 한 건에 적용하는 예시

공개 자료에서 **출석 저장과 이벤트 기록의 원자성**을 따라가는 예시입니다. 아래의 특정 규칙 소개는 읽기 안내이며, 실제 작업에서 전체 Projection을 읽는 절차를 대체하지 않습니다.

1. **요구를 검증 조건으로 바꿉니다.** 출석 변경 후 이벤트 기록에서 실패했다면 출석만 저장되어서는 안 됩니다. 성공과 실패가 함께 commit 또는 rollback되어야 합니다.
2. **규칙의 근거를 확인합니다.** [실제 원장 연산 R-0047](rule-add.excerpt.json)은 이 조건과 `rollback·commit·publisher integration test`라는 확인 방법을 함께 기록합니다. [대표 규칙](rules.excerpt.md)에서 에이전트가 읽는 문장도 볼 수 있습니다.
3. **구현의 경계를 읽습니다.** [MarkAttendanceUseCase](../../src/domains/course/application/use-cases/commands/mark-attendance.use-case.ts)의 `execute`에서 출석 저장과 `eventPublisher.publish(ag.domainEvents)`의 순서를 확인합니다. [gate](../../src/domains/course/infrastructure/services/course-mutation-gate.service.ts)와 wrapper가 만드는 트랜잭션 경계도 함께 읽습니다.
4. **성공 주장 대신 실패 조건을 확인합니다.** [잠금 통합 테스트](../../test/integration/domains/course/course-mutation-gate.integration.spec.ts)의 handler 실패 사례는 Attendance와 Outbox가 모두 롤백되고 잠금이 풀리는지 확인합니다. 이 발췌만으로 R-0047의 commit·외부 publisher 검증까지 모두 실행했다고 판단하지 않습니다.

이렇게 규칙의 문장을 코드 위치와 실패 시나리오에 연결해 에이전트의 결과를 검토합니다. 공개본은 이 연결과 실제 원장 형식을 보여 줍니다. 과거 에이전트 대화나 실행 로그 전체를 재현한 자료는 아닙니다.

## 규칙과 검사의 한계

자연어 규칙은 에이전트의 준수를 기술적으로 강제하지 못합니다. 전체 규칙을 읽고 반복 확인하는 과정이 필요합니다. 정적으로 판정할 수 있는 조건은 lint·경계 검사·자동화 테스트 같은 결정적인 검사로 보완할 수 있습니다.

CLI가 원장의 구조나 변경 형식을 검증했다고 해서 규칙의 의미, 구현의 정확성, 전체 테스트 통과까지 증명되는 것은 아닙니다. 규칙, 코드, 실행 검증을 구분해서 확인합니다.

[전체 README로 돌아가기](../../README.md)
