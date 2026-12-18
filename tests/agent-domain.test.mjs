import assert from 'node:assert/strict';
import test from 'node:test';
import { inquiryCategory, parseOrderCommand, parseReplyDraft, parseStockCommand, pickupDate } from '../agent-domain.js';

const breads = [{ id: 'salt', name: '소금빵', aliases: ['시오빵'] }, { id: 'croissant', name: '크루아상', aliases: [] }];
const materials = [{ id: 'butter', name: '버터', unit: 'kg', vendors: '가상 상회, 시험 유통', active: true }];

test('재고 명령은 등록된 품목과 추가 수량만 허용한다', () => {
  assert.deepEqual(parseStockCommand('소금빵 12개 나왔어', breads), { ok: true, breadId: 'salt', breadName: '소금빵', amount: 12 });
  assert.equal(parseStockCommand('시오빵 2개 추가', breads).breadId, 'salt');
  for (const phrase of ['소금빵 열두 개 남았어', '소금빵 12개 남음', '소금빵 0개 추가', '바게트 12개 추가']) {
    assert.equal(parseStockCommand(phrase, breads).ok, false, phrase);
  }
});

test('답장은 내용만 초안으로 해석한다', () => {
  assert.deepEqual(parseReplyDraft('크루아상은 오늘 품절이라고 답장해'), { ok: true, text: '크루아상은 오늘 품절' });
  assert.equal(parseReplyDraft('예약 확정해').ok, false);
});

test('발주 초안은 단위와 거래처 등록을 요구한다', () => {
  const order = parseOrderCommand('버터 5kg 발주해줘', materials);
  assert.equal(order.ok, true);
  assert.deepEqual(order.vendors, ['가상 상회', '시험 유통']);
  for (const phrase of ['버터 한 박스 발주', '버터 5박스 발주', '버터 0kg 발주']) assert.equal(parseOrderCommand(phrase, materials).ok, false);
});

test('안전 및 변경 문의는 직원 확인으로 분류하고 잘못된 시간은 거부한다', () => {
  assert.equal(inquiryCategory('땅콩 알레르기 성분이 있나요?'), '성분·알레르기 확인 필요');
  assert.equal(inquiryCategory('픽업 시간 변경해 주세요'), '예약 변경 요청');
  assert.equal(pickupDate('2026-12-18', '25:00'), null);
});
