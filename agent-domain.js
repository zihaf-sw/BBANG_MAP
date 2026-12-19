export const RESERVATION_STATUS = {
  pending: '확인 대기', confirmed: '확정', rejected: '거절', cancelled: '취소',
  expired: '만료', picked_up: '수령 완료', no_show: '미수령',
};

export const AUTO_MESSAGE = {
  received: '픽업 요청을 받았어요. 아직 매장 확정 전이에요.',
  confirmed: '매장에서 픽업을 확정했어요. 예약 내역의 시간과 수량을 확인해 주세요.',
  rejected: '매장에서 픽업 요청을 거절했어요. 사유는 예약 상태에서 확인해 주세요.',
  cancelled: '픽업 예약이 취소됐어요. 사유는 예약 상태에서 확인해 주세요.',
  expired: '픽업 요청 시간이 지나 예약이 만료됐어요.',
  picked_up: '픽업 수령이 완료됐어요.',
  no_show: '픽업 시간에 방문하지 않은 것으로 기록됐어요.',
};

export const STATUS_NEXT = {
  pending: ['confirmed', 'rejected', 'cancelled', 'expired'],
  confirmed: ['picked_up', 'cancelled', 'no_show'],
};

const PAIN_AU_CHOCOLAT = new Set([
  '뺑오쇼콜라', '빵오쇼콜라', '뺑오쇼콜렛', '빵오쇼콜렛',
  '뺑오초콜라', '빵오초콜라', '뺑오초콜렛', '빵오초콜렛',
]);

function normalizedBreadName(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/[\s·._-]/g, '');
}

export function breadNameMatches(item, requestedName) {
  const requested = normalizedBreadName(requestedName);
  if (!requested) return false;
  const names = [item?.name, ...(Array.isArray(item?.aliases) ? item.aliases : [])].map(normalizedBreadName);
  if (names.includes(requested)) return true;
  return PAIN_AU_CHOCOLAT.has(requested)
    && names.some(name => PAIN_AU_CHOCOLAT.has(name));
}

export function breadPhotoForName(name) {
  const value = normalizedBreadName(name);
  if (/뺑오쇼콜라|빵오쇼콜라|뺑오쇼콜렛|빵오쇼콜렛|뺑오초콜라|빵오초콜라|크루아상|크로와상|데니시|페이스트리/.test(value)) return 0;
  if (/소금빵|시오빵|롤빵/.test(value)) return 1;
  if (/단팥|팥빵|앙금|모카빵/.test(value)) return 3;
  if (/스콘|쿠키|마들렌|휘낭시에/.test(value)) return 4;
  if (/바게트|치아바타|깜빠뉴/.test(value)) return 5;
  return 2;
}

export function kstDay(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function kstTime(value) {
  const date = value?.toDate?.() || new Date(value);
  return Number.isNaN(date.getTime()) ? '시간 확인 필요' : new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

export function pickupDate(dayId, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayId) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const date = new Date(`${dayId}T${time}:00+09:00`);
  return Number.isNaN(date.getTime()) || kstDay(date) !== dayId ? null : date;
}

export function parseStockCommand(text, items) {
  const match = String(text || '').trim().match(/^(.+?)\s*(\d{1,4})\s*개\s*(?:나왔어|추가(?:해|했어|해줘)?)\s*[.!]?$/);
  if (!match) return { ok: false, error: '“소금빵 12개 추가”처럼 빵 이름과 숫자를 말해 주세요. “남았어”는 수량 설정으로 혼동될 수 있어 적용하지 않아요.' };
  const name = match[1].trim();
  const amount = Number(match[2]);
  const found = items.filter(item => breadNameMatches(item, name));
  if (found.length !== 1 || amount < 1 || amount > 1000) return { ok: false, error: '등록된 빵 하나와 1~1000개 수량을 정확히 말해 주세요.' };
  return { ok: true, breadId: found[0].id, breadName: found[0].name, amount };
}

export function parseBreadRegistrationCommand(text, items = []) {
  const value = String(text || '').trim().replace(/(\d),(?=\d)/g, '$1').replace(/[,.!?。]/g, ' ').replace(/\s+/g, ' ');
  // Keep the command structured so dictated words are not mistaken for a price or quantity.
  const match = value.match(/^(.+?)\s+([0-9천백십만영공일이삼사오육칠팔구]+)\s*원\s+(?:(?:재고\s*)?(\d{1,3})\s*개\s*)?(?:등록|추가\s*등록)(?:해|해줘|해주세요)?$/);
  if (!match) return { ok: false, error: '“뺑오쇼콜라 4,800원 5개 등록해줘”처럼 빵 이름·가격·초기 수량을 말해 주세요.' };
  const name = match[1].trim().replace(/^(?:새\s*)/, '');
  const price = parseSpokenPrice(match[2]);
  const initialQty = Number(match[3] || 0);
  if (!name || name.length > 24 || !match[2] || !Number.isInteger(price) || price < 0 || price > 1000000 || initialQty > 1000) {
    return { ok: false, error: '빵 이름, 0~1,000,000원 가격, 0~1,000개 초기 수량을 확인해 주세요.' };
  }
  if (items.some(item => breadNameMatches(item, name))) return { ok: false, error: '같은 이름의 빵이 이미 있어요. 등록된 빵은 “빵 이름 5개 추가”로 재고를 늘려 주세요.' };
  return { ok: true, name, price, initialQty, emoji: '🥐' };
}

function parseSpokenPrice(raw) {
  const token = String(raw || '').replaceAll(',', '');
  if (/^\d+$/.test(token)) return Number(token);
  const digit = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
  let total = 0; let section = 0; let current = 0;
  for (const char of token) {
    if (char in digit) current = digit[char];
    else if (char === '십') { section += (current || 1) * 10; current = 0; }
    else if (char === '백') { section += (current || 1) * 100; current = 0; }
    else if (char === '천') { section += (current || 1) * 1000; current = 0; }
    else if (char === '만') { total += (section + current || 1) * 10000; section = 0; current = 0; }
    else return NaN;
  }
  return total + section + current;
}

export function parseReplyDraft(text) {
  const match = String(text || '').trim().match(/^(.+?)\s*(?:이라고|라고)\s*답장(?:해|해줘)?\s*[.!]?$/);
  const body = match?.[1]?.trim() || '';
  return body.length >= 2 && body.length <= 500 ? { ok: true, text: body } : { ok: false, error: '“오늘 품절이라고 답장해”처럼 보낼 문구를 말해 주세요.' };
}

export function parseOrderCommand(text, materials) {
  const match = String(text || '').trim().match(/^(.+?)\s*(\d+(?:\.\d{1,2})?)\s*(kg|g|개|L|박스)\s*발주(?:해|해줘)?\s*[.!]?$/);
  if (!match) return { ok: false, error: '“버터 5kg 발주해줘”처럼 정확한 숫자와 단위를 말해 주세요. 박스 수량은 임의로 환산하지 않아요.' };
  const name = match[1].trim();
  const quantity = Number(match[2]);
  const found = materials.filter(item => item.name === name && item.active !== false);
  if (found.length !== 1 || found[0].unit !== match[3] || quantity <= 0 || quantity > 10000) return { ok: false, error: '등록된 재료·단위와 0보다 큰 수량을 확인해 주세요.' };
  const vendors = found[0].vendors.split(',').map(item => item.trim()).filter(Boolean);
  if (!vendors.length) return { ok: false, error: '재료의 거래처를 먼저 등록해 주세요.' };
  return { ok: true, materialId: found[0].id, materialName: name, unit: match[3], quantity, vendors };
}

export function inquiryCategory(text) {
  const value = String(text || '');
  if (/알레르|알러지|성분|원재료/.test(value)) return '성분·알레르기 확인 필요';
  if (/시간|수량|변경|취소/.test(value)) return '예약 변경 요청';
  if (/재고|없어요|품절/.test(value)) return '재고 확인 필요';
  if (/불만|환불|문제|화상/.test(value)) return '매장 확인 필요';
  return '답변 필요';
}
