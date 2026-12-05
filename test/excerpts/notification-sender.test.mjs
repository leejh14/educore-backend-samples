import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  RecipientSendError,
  SingleRecipientBatchSender,
} from '../../src/domains/notification/infrastructure/senders/single-recipient-batch-sender.ts';

const batch = (count = 3) => ({
  recipients: Array.from({ length: count }, (_, index) => ({ recipientId: `plan-recipient-${index}`, address: `address-${index}` })),
  subject: null,
  body: '수업 안내',
  templateCode: null,
});

test('복수 수신자 계약을 수신자별 단건 요청으로 바꾸고 개인화한 본문을 전달한다', async () => {
  const calls = [];
  // 합성 fixture: 실제 조립에서는 발송계획 수신자 행에서 회원·알림 정보를 조회합니다.
  const namesByPlanRecipient = new Map([
    ['plan-recipient-0', '학생 A'], ['plan-recipient-1', '학생 B'], ['plan-recipient-2', '학생 C'],
  ]);
  const sender = new SingleRecipientBatchSender({
    provider: 'TEST', channel: 'SMS',
    async send(params) { calls.push(params); return { providerMessageId: `sent-${calls.length}`, httpStatus: 202 }; },
  }, {
    concurrency: 2,
    resolveContent: async (recipient, content) => {
      const name = namesByPlanRecipient.get(recipient.recipientId);
      assert.ok(name);
      return { ...content, body: `${name}: ${content.body}` };
    },
  });
  const result = await sender.sendBatch(batch());
  assert.equal(calls.length, 3);
  for (let index = 0; index < 3; index++) {
    const name = namesByPlanRecipient.get(`plan-recipient-${index}`);
    assert.ok(calls.some((call) => call.recipientAddress === `address-${index}` && call.body === `${name}: 수업 안내`));
  }
  assert.ok(result.results.every((recipient) => recipient.success));
});

test('동시 호출 수를 제한하고 완료 순서와 무관하게 입력 순서의 결과를 돌려준다', async () => {
  let active = 0;
  let peak = 0;
  const sender = new SingleRecipientBatchSender({
    provider: 'TEST', channel: 'SMS',
    async send(params) {
      active++;
      peak = Math.max(peak, active);
      await setImmediate();
      if (params.recipientAddress === 'address-0') await setImmediate();
      active--;
      return { providerMessageId: params.recipientAddress, httpStatus: 202 };
    },
  }, { concurrency: 2 });
  const input = batch(7);
  const result = await sender.sendBatch(input);
  assert.equal(peak, 2);
  assert.equal(active, 0);
  assert.deepEqual(result.results.map((item) => item.recipientId), input.recipients.map((item) => item.recipientId));
  assert.deepEqual(result.results.map((item) => item.providerMessageId), input.recipients.map((item) => item.address));
});

test('일부 실패가 다른 수신자를 중단하지 않으며 분류된 일시 실패만 재시도 대상으로 남긴다', async () => {
  const calls = [];
  const sender = new SingleRecipientBatchSender({
    provider: 'TEST', channel: 'SMS',
    async send(params) {
      calls.push(params.recipientAddress);
      if (params.recipientAddress === 'address-1') throw new RecipientSendError('RATE_LIMITED', 'Provider rejected request', true);
      if (params.recipientAddress === 'address-2') throw new RecipientSendError('INVALID_DESTINATION', 'Invalid destination', false);
      if (params.recipientAddress === 'address-3') throw new Error('unknown outcome');
      return { providerMessageId: params.recipientAddress, httpStatus: 202 };
    },
  }, { concurrency: 2 });
  const input = batch(5);
  input.recipients[4].address = null;
  const result = await sender.sendBatch(input);
  assert.equal(calls.length, 4);
  assert.equal(result.httpStatus, 207);
  assert.deepEqual(result.results.map((item) => [item.success, item.isRetryable]), [
    [true, false], [false, true], [false, false], [false, false], [false, false],
  ]);
  assert.equal(result.results[3].errorCode, 'UNCLASSIFIED_SEND_FAILURE');
  assert.equal(result.results[4].errorCode, 'INVALID_ADDRESS');
  assert.deepEqual(result.results.filter((item) => item.isRetryable).map((item) => item.recipientId), ['plan-recipient-1']);
  // sender에서 재발송하지 않고 상위의 결과 기록·재예약 단계로 넘깁니다.
  assert.equal(new Set(calls).size, calls.length);
});

test('중복 recipientId는 외부 호출 전에 거부한다', async () => {
  let calls = 0;
  const sender = new SingleRecipientBatchSender({
    provider: 'TEST', channel: 'SMS',
    async send() { calls++; return { providerMessageId: 'sent', httpStatus: 202 }; },
  }, { concurrency: 1 });
  const input = batch(2);
  input.recipients[1].recipientId = input.recipients[0].recipientId;
  await assert.rejects(sender.sendBatch(input), /unique/);
  assert.equal(calls, 0);
});

test('빈 배치는 호출하지 않고 잘못된 concurrency는 생성 시 거부한다', async () => {
  const transport = { provider: 'TEST', channel: 'SMS', async send() { assert.fail('must not send'); } };
  const sender = new SingleRecipientBatchSender(transport, { concurrency: 1 });
  assert.deepEqual(await sender.sendBatch(batch(0)), { results: [], httpStatus: 200 });
  for (const concurrency of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => new SingleRecipientBatchSender(transport, { concurrency }), RangeError);
  }
});

test('HTTP 503을 정상 반환해도 성공으로 기록하지 않고 다음 수신자를 처리한다', async () => {
  const calls = [];
  const sender = new SingleRecipientBatchSender({
    provider: 'TEST', channel: 'SMS',
    async send(params) {
      calls.push(params.recipientAddress);
      return { providerMessageId: 'request-id', httpStatus: params.recipientAddress === 'address-0' ? 503 : 202 };
    },
  }, { concurrency: 1 });

  const result = await sender.sendBatch(batch(2));
  assert.equal(result.httpStatus, 207);
  assert.deepEqual(result.results[0], {
    recipientId: 'plan-recipient-0', success: false, providerMessageId: null,
    errorCode: 'UNCONFIRMED_SEND_RESULT', errorMessage: 'Transport did not confirm provider acceptance', isRetryable: false,
  });
  assert.equal(result.results[1].success, true);
  assert.equal(result.results[1].providerMessageId, 'request-id');
  assert.deepEqual(calls, ['address-0', 'address-1']);
});

test('단건 send도 비2xx 상태와 불완전한 응답을 거부하며 재시도 가능으로 추정하지 않는다', async () => {
  const invalidResults = [
    ...[199, 300, 400, 429, 503, 600, 202.5, NaN, Infinity, '202'].map((httpStatus) => ({ providerMessageId: 'request-id', httpStatus })),
    ...['', ' ', null, undefined, 42].map((providerMessageId) => ({ providerMessageId, httpStatus: 202 })),
    {}, null, undefined,
  ];
  for (const response of invalidResults) {
    let calls = 0;
    const sender = new SingleRecipientBatchSender({
      provider: 'TEST', channel: 'SMS',
      async send() { calls++; return response; },
    }, { concurrency: 1 });
    await assert.rejects(
      sender.send({ recipientAddress: 'address-0', subject: null, body: '수업 안내', templateCode: null }),
      (error) => error instanceof RecipientSendError && error.code === 'UNCONFIRMED_SEND_RESULT' && error.isRetryable === false,
    );
    assert.equal(calls, 1);
  }
});

test('메시지 식별자가 있는 2xx 접수 응답은 단건·배치 경로에서 보존한다', async () => {
  for (const httpStatus of [200, 202, 299]) {
    const accepted = { providerMessageId: `accepted-${httpStatus}`, httpStatus };
    const sender = new SingleRecipientBatchSender({
      provider: 'TEST', channel: 'SMS', async send() { return accepted; },
    }, { concurrency: 1 });
    assert.equal(
      await sender.send({ recipientAddress: 'address-0', subject: null, body: '수업 안내', templateCode: null }),
      accepted,
    );
    const result = await sender.sendBatch(batch(1));
    assert.equal(result.httpStatus, 200);
    assert.equal(result.results[0].success, true);
    assert.equal(result.results[0].providerMessageId, accepted.providerMessageId);
  }
});
