import { collection, doc, getDoc, onSnapshot, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { AUTO_MESSAGE, RESERVATION_STATUS, STATUS_NEXT, breadNameMatches, breadPhotoForName, inquiryCategory, kstDay, kstTime, parseBreadRegistrationCommand, parseOrderCommand, parseReplyDraft, parseStockCommand, pickupDate } from './agent-domain.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const readableError = error => error?.code === 'permission-denied' ? '권한이나 예약 가능 조건을 확인해 주세요. 이미 마감됐을 수도 있어요.' : error?.message || '연결 상태를 확인해 주세요.';
const number = value => Number(value).toLocaleString('ko-KR');
const timeMillis = value => value?.toMillis?.() || 0;
const validNow = value => timeMillis(value) > Date.now();
const tokenId = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const eventId = prefix => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
const entries = data => Object.values(data?.messages || {}).sort((a, b) => timeMillis(a.at) - timeMillis(b.at));
const conversation = data => entries(data).map(message => `<div class="agent-bubble from-${esc(message.sender)}"><small>${message.sender === 'customer' ? '손님' : message.sender === 'staff' ? '매장' : '자동 안내'} · ${kstTime(message.at)}${message.category ? ` · ${esc(message.category)}` : ''}</small><p>${esc(message.text)}</p></div>`).join('');

async function shrinkBreadPhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) throw new Error('JPG·PNG·WebP 사진을 15MB 이하로 선택해 주세요.');
  const bitmap = await createImageBitmap(file);
  try {
    for (const maxSide of [720, 600, 480, 360]) {
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', 0.72);
      if (data.length <= 150000) return data;
    }
    throw new Error('사진을 충분히 줄이지 못했어요. 다른 사진을 선택해 주세요.');
  } finally { bitmap.close?.(); }
}

export function mountAgent({ db, auth, liveOwner, demo, getOwnerState, adjustStock }) {
  const state = {
    storeId: '', dayDocs: [], slots: [], pools: [], reservations: [], customerFeedback: [], materials: [], orderDrafts: [],
    selectedReservationId: '', currentReservation: null, reservationToken: new URLSearchParams(location.search).get('reservation') || '',
    pendingReservationToken: '', pendingMessageKeys: new Map(), replyDrafts: new Map(),
    commandText: '', commandPreview: null, voiceEnabled: false, listening: false, voiceTranscribing: false, busy: false,
    newBreadName: '', newBreadPrice: '', newBreadEmoji: '', newBreadPhoto: '', photoBusy: false, photoError: '',
    error: '', success: '', reservationError: '', agentTab: 'reservations', reservationFilter: 'active', inquiryFilter: 'unread',
    lastStockAction: null,
  };
  const stop = [];
  let stopReservation = () => {};
  const expiringReservations = new Set();
  const customerPanel = !liveOwner ? document.createElement('section') : null;
  const ownerPanel = liveOwner ? document.createElement('section') : null;
  if (customerPanel) {
    customerPanel.id = 'agentCustomerPanel';
    customerPanel.className = 'agent-panel';
    customerPanel.hidden = true;
    const selected = document.getElementById('selectedStore');
    selected.insertBefore(customerPanel, selected.querySelector('.fine-print'));
    customerPanel.addEventListener('submit', customerSubmit);
    customerPanel.addEventListener('click', customerClick);
  }
  if (ownerPanel) {
    ownerPanel.id = 'agentOwnerPanel';
    ownerPanel.className = 'agent-panel agent-owner-panel';
    ownerPanel.hidden = true;
    const stockPanel = document.getElementById('liveOwnerPanel');
    stockPanel.parentNode.insertBefore(ownerPanel, stockPanel);
    ownerPanel.addEventListener('submit', ownerSubmit);
    ownerPanel.addEventListener('click', ownerClick);
    ownerPanel.addEventListener('input', ownerInput);
    ownerPanel.addEventListener('change', ownerChange);
  }

  const sub = (ref, callback, failure) => stop.push(onSnapshot(ref, callback, error => { state.error = readableError(error); failure?.(error); render(); }));
  function unsubscribeAll() { stopReservation(); stopReservation = () => {}; while (stop.length) stop.pop()(); }
  function collectionRef(name) { return collection(db, 'stores', state.storeId, name); }
  function ref(name, id) { return doc(db, 'stores', state.storeId, name, id); }
  function render() { if (liveOwner) renderOwner(); else renderCustomer(); }
  if (liveOwner) setInterval(() => { if (state.storeId && getOwnerState().member) void expirePastReservations(); }, 60_000);

  function afterPublicRender(selected) {
    if (!customerPanel) return;
    const id = selected?.store?.live ? selected.store.id : '';
    customerPanel.hidden = !id;
    if (id === state.storeId) { renderCustomer(); return; }
    unsubscribeAll();
    state.storeId = id;
    state.dayDocs = []; state.slots = []; state.currentReservation = null; state.reservationError = '';
    if (!id) return;
    sub(collectionRef('reservationDays'), snapshot => { state.dayDocs = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderCustomer(); });
    sub(collectionRef('reservationSlots'), snapshot => { state.slots = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderCustomer(); });
    if (state.reservationToken) watchCustomerReservation();
    renderCustomer();
  }

  function watchCustomerReservation() {
    stopReservation();
    stopReservation = () => {};
    const token = state.reservationToken;
    if (!token || !state.storeId) return;
    stopReservation = onSnapshot(ref('reservations', token), snapshot => {
      state.currentReservation = snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
      state.reservationError = snapshot.exists() ? '' : '예약 링크를 찾지 못했어요.';
      renderCustomer();
    }, () => { state.currentReservation = null; state.reservationError = '예약 링크가 만료되었거나 접근이 중지됐어요.'; renderCustomer(); });
  }

  function eligibleSlots() {
    const store = demo.currentStore();
    if (!store?.store?.live) return [];
    const dayById = new Map(state.dayDocs.map(day => [day.id, day]));
    return state.slots.filter(slot => {
      const day = dayById.get(slot.dayId);
      return slot.enabled && day?.enabled && day.breadId === slot.breadId && slot.dayId === kstDay()
        && day.requestCount < day.maxRequests && validNow(slot.cutoffAt) && validNow(slot.pickupAt)
        && timeMillis(slot.pickupAt) - Date.now() <= 24 * 60 * 60 * 1000;
    }).sort((a, b) => timeMillis(a.pickupAt) - timeMillis(b.pickupAt));
  }

  function reservationLink(token) {
    const url = new URL('index.html', location.href);
    url.searchParams.set('store', state.storeId);
    url.searchParams.set('reservation', token);
    return url.href;
  }

  function renderCustomer() {
    if (!customerPanel || !state.storeId) return;
    const store = demo.currentStore();
    const breads = new Map((store?.breads || []).map(item => [item.id, item]));
    const slots = eligibleSlots();
    const detail = state.currentReservation;
    const note = state.error ? `<p class="agent-alert" role="alert">${esc(state.error)}</p>` : '';
    const success = state.success ? `<p class="agent-success" role="status">${esc(state.success)}</p>` : '';
    const options = slots.map(slot => `<option value="${esc(slot.id)}">${esc(breads.get(slot.breadId)?.name || '빵')} · ${kstTime(slot.pickupAt)} · ${number(state.dayDocs.find(day => day.id === slot.dayId)?.maxPerRequest || 1)}개까지</option>`).join('');
    customerPanel.innerHTML = `<div class="agent-section-head"><div><span class="agent-kicker">PICKUP</span><h2>오늘 빵 픽업 요청</h2><p>매장이 빵을 따로 확보하고 확정하면 이 화면에 표시돼요. 결제는 매장에서 해 주세요.</p></div></div>${note}${success}
      <div class="agent-two-col"><div class="agent-card"><h3>픽업 요청하기</h3>${slots.length ? `<form id="agentReserveForm" class="agent-form"><label>빵·픽업 시간<select name="slot" required>${options}</select></label><div class="agent-inline"><label>수량<input name="quantity" type="number" min="1" max="20" value="1" required></label><label>확인용 이름<input name="nickname" maxlength="20" placeholder="예: 소연" required></label></div><button class="agent-primary" type="submit" ${state.busy ? 'disabled' : ''}>확인 대기로 요청</button></form>` : '<p class="agent-muted">지금 요청 가능한 시간이 없어요. 매장이 픽업 시간을 열면 여기에 표시돼요.</p>'}<small>현장 판매 재고와 픽업 예약용 빵은 별도로 관리돼요. 외부 알림은 보내지 않아요.</small></div>
      <div class="agent-card"><h3>내 예약·문의</h3>${detail ? `<div class="agent-reservation-summary"><strong>${esc(RESERVATION_STATUS[detail.status] || detail.status)}</strong><span>${esc(detail.breadName)} ${number(detail.quantity)}개 · ${kstTime(detail.pickupAt)}</span><small>${esc(detail.nickname)} · ${detail.reason ? `사유: ${esc(detail.reason)}` : '매장 답장을 이 화면에서 확인할 수 있어요.'}</small></div>${detail.status === 'pending' && !validNow(detail.pickupAt) ? '<p class="agent-alert">픽업 시간이 지났어요. 매장의 만료 처리를 기다리거나 문의해 주세요.</p>' : ''}<div class="agent-conversation">${conversation(detail)}</div><form id="agentCustomerMessage" class="agent-form"><label>매장에 문의<textarea name="message" rows="2" maxlength="500" placeholder="시간·수량 변경, 취소 또는 성분 문의를 남겨주세요" required></textarea></label><button class="agent-secondary" type="submit" ${state.busy ? 'disabled' : ''}>문의 보내기</button></form><div class="agent-actions"><button type="button" data-customer-template="픽업 시간을 변경하고 싶어요.">시간 변경 요청</button><button type="button" data-customer-template="예약을 취소하고 싶어요.">취소 요청</button><button type="button" data-copy-reservation>예약 링크 복사</button></div><small>이 링크를 가진 사람은 예약을 볼 수 있어요. 다른 사람에게 공유하지 마세요.</small>` : `<p class="agent-muted">${esc(state.reservationError || '예약을 보내면 이 자리에서 상태와 매장 답장을 확인할 수 있어요.')}</p>`}</div></div>`;
  }

  async function createReservation(slotId, nickname, quantity) {
    const slot = state.slots.find(item => item.id === slotId);
    if (!slot || !Number.isInteger(quantity) || quantity < 1 || nickname.length < 1 || nickname.length > 20) throw new Error('픽업 시간·이름·수량을 확인해 주세요.');
    const token = state.pendingReservationToken || tokenId();
    state.pendingReservationToken = token;
    const dayRef = ref('reservationDays', slot.dayId);
    const slotRef = ref('reservationSlots', slotId);
    const breadRef = ref('publicBreads', slot.breadId);
    const reservationRef = ref('reservations', token);
    try {
      await runTransaction(db, async transaction => {
        const [day, liveSlot, bread] = await Promise.all([transaction.get(dayRef), transaction.get(slotRef), transaction.get(breadRef)]);
        if (!day.exists() || !liveSlot.exists() || !bread.exists()) throw new Error('예약 정보를 다시 확인해 주세요.');
        if (!day.data().enabled || !liveSlot.data().enabled || day.data().requestCount >= day.data().maxRequests || quantity > day.data().maxPerRequest || !validNow(liveSlot.data().cutoffAt)) throw new Error('마감됐거나 남은 예약 한도가 없어요.');
        transaction.update(dayRef, { requestCount: day.data().requestCount + 1, lastReservationId: token, updatedAt: serverTimestamp() });
        transaction.set(reservationRef, {
          breadId: slot.breadId, breadName: bread.data().name, unitPrice: bread.data().price,
          quantity, pickupAt: liveSlot.data().pickupAt, slotId, dayId: slot.dayId,
          nickname, status: 'pending', reason: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          accessActive: true, needsReply: false, restoreOnClose: false, lastMessageId: 'received',
          events: {},
          messages: { received: { sender: 'auto', text: AUTO_MESSAGE.received, at: serverTimestamp(), eventKey: 'received', category: '' } },
        });
      });
    } catch (error) {
      const existing = await getDoc(reservationRef).catch(() => null);
      if (!existing?.exists()) throw error;
    }
    state.pendingReservationToken = '';
    state.reservationToken = token;
    history.replaceState(null, '', reservationLink(token));
    watchCustomerReservation();
    state.success = '요청을 받았어요. 아직 매장 확정 전이에요. 예약 링크를 보관해 주세요.';
  }

  async function sendCustomerMessage(text) {
    const token = state.reservationToken;
    if (!token || !text || text.length > 500) throw new Error('문의 내용을 확인해 주세요.');
    const key = state.pendingMessageKeys.get(token) || eventId('customer');
    state.pendingMessageKeys.set(token, key);
    const reservationRef = ref('reservations', token);
    await runTransaction(db, async transaction => {
      const current = await transaction.get(reservationRef);
      if (!current.exists() || !current.data().accessActive) throw new Error('예약 링크가 유효하지 않아요.');
      if (current.data().messages[key]) return;
      transaction.update(reservationRef, {
        messages: { ...current.data().messages, [key]: { sender: 'customer', text, at: serverTimestamp(), eventKey: key, category: inquiryCategory(text) } },
        lastMessageId: key, needsReply: true, updatedAt: serverTimestamp(),
      });
    });
    state.pendingMessageKeys.delete(token);
    state.success = '문의가 매장 문의함에 등록됐어요. 답장은 이 예약 화면에서 확인해 주세요.';
  }

  async function customerSubmit(event) {
    if (!['agentReserveForm', 'agentCustomerMessage'].includes(event.target.id)) return;
    event.preventDefault();
    if (state.busy) return;
    const id = event.target.id;
    const form = new FormData(event.target);
    state.busy = true; state.error = ''; state.success = ''; renderCustomer();
    try {
      if (id === 'agentReserveForm') await createReservation(String(form.get('slot')), String(form.get('nickname') || '').trim(), Number(form.get('quantity')));
      else await sendCustomerMessage(String(form.get('message') || '').trim());
    } catch (error) { state.error = readableError(error); }
    finally { state.busy = false; renderCustomer(); }
  }

  async function customerClick(event) {
    const template = event.target.closest('[data-customer-template]');
    if (template) { const field = customerPanel.querySelector('textarea[name="message"]'); if (field) { field.value = template.dataset.customerTemplate; field.focus(); } return; }
    if (event.target.closest('[data-copy-reservation]')) {
      try { await navigator.clipboard.writeText(reservationLink(state.reservationToken)); state.success = '예약 링크를 복사했어요.'; }
      catch { state.error = '링크 복사에 실패했어요. 주소창의 예약 링크를 저장해 주세요.'; }
      renderCustomer();
    }
  }

  function afterOwnerRender() {
    if (!ownerPanel) return;
    const owner = getOwnerState();
    const id = owner.member && owner.user ? owner.storeId : '';
    ownerPanel.hidden = !id;
    if (id === state.storeId) { renderOwner(); return; }
    unsubscribeAll();
    state.storeId = id;
    state.dayDocs = []; state.slots = []; state.pools = []; state.reservations = []; state.customerFeedback = []; state.materials = []; state.orderDrafts = [];
    state.selectedReservationId = ''; state.commandPreview = null;
    if (!id) return;
    sub(collectionRef('reservations'), snapshot => {
      const hadWaitingInquiry = state.reservations.some(item => item.needsReply);
      state.reservations = snapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => timeMillis(b.createdAt) - timeMillis(a.createdAt));
      if (!hadWaitingInquiry && state.reservations.some(item => item.needsReply)) state.agentTab = 'inquiries';
      if (!state.selectedReservationId && state.reservations.length) state.selectedReservationId = state.reservations[0].id;
      renderOwner();
      void expirePastReservations();
    });
    sub(collectionRef('customerFeedback'), snapshot => {
      state.customerFeedback = snapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => timeMillis(b.createdAt) - timeMillis(a.createdAt));
      if (state.customerFeedback.some(item => item.status === 'new')) state.agentTab = 'inquiries';
      renderOwner();
    });
    sub(collectionRef('reservationDays'), snapshot => { state.dayDocs = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderOwner(); });
    sub(collectionRef('reservationSlots'), snapshot => { state.slots = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderOwner(); });
    sub(collectionRef('reservationPools'), snapshot => { state.pools = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderOwner(); });
    if (owner.member.role === 'admin') {
      sub(collectionRef('materials'), snapshot => { state.materials = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderOwner(); });
      sub(collectionRef('orderDrafts'), snapshot => { state.orderDrafts = snapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => timeMillis(b.createdAt) - timeMillis(a.createdAt)); renderOwner(); });
    }
    renderOwner();
  }

  function selectedReservation() { return state.reservations.find(item => item.id === state.selectedReservationId); }
  async function expirePastReservations() {
    for (const item of state.reservations.filter(reservation => reservation.status === 'pending' && !validNow(reservation.pickupAt))) {
      if (expiringReservations.has(item.id)) continue;
      expiringReservations.add(item.id);
      try { await changeStatus(item.id, 'expired', '', false, true); }
      catch { /* Offline or a second employee already changed this reservation. */ }
      finally { expiringReservations.delete(item.id); }
    }
  }
  function todayDay() { return state.dayDocs.find(item => item.id === kstDay()); }
  function ownerBanner() {
    const note = state.error ? `<p class="agent-alert" role="alert">${esc(state.error)}</p>` : '';
    const success = state.success ? `<p class="agent-success" role="status">${esc(state.success)}</p>` : '';
    return note + success;
  }
  function assistantMarkup() {
    const preview = state.commandPreview;
    const target = preview?.kind === 'stock' ? `${esc(preview.breadName)} +${preview.amount}개`
      : preview?.kind === 'bread' ? `${esc(preview.name)} · ${number(preview.price)}원 · 처음 재고 ${number(preview.initialQty)}개 · 사진은 이름에 맞춰 자동 선택`
      : preview?.kind === 'reply' ? `${esc(state.reservations.find(item => item.id === preview.reservationId)?.nickname || '예약 손님')}에게 보낼 답장 초안: ${esc(preview.text)}`
      : preview?.kind === 'order' ? `${esc(preview.materialName)} ${number(preview.quantity)}${esc(preview.unit)} · 발주 초안` : '';
    const vendors = preview?.kind === 'order' && preview.vendors.length > 1 ? `<label>거래처 선택<select data-command-vendor>${preview.vendors.map(name => `<option value="${esc(name)}" ${state.commandVendor === name ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>` : '';
    const button = preview?.kind === 'stock' ? '재고에 반영' : preview?.kind === 'bread' ? '빵 등록 확인' : preview?.kind === 'reply' ? '답장 초안으로 넣기' : '발주 초안 저장';
    return `<div class="agent-card"><span class="agent-kicker">VOICE ASSISTANT</span><h2>빵지도 도우미</h2><p class="agent-muted">빵을 새로 등록하거나 재고 추가·고객 답장·재료 발주를 말하거나 적어 주세요. 적용 전에 내용을 보여드려요.</p><form id="agentCommandForm" class="agent-command"><input name="command" aria-label="도우미에게 명령" value="${esc(state.commandText)}" placeholder="예: 뺑오쇼콜라 4,800원 5개 등록해줘"><button class="agent-secondary" type="button" data-agent-mic>${state.listening ? '말씀 끝' : state.voiceTranscribing ? '분석 중…' : '🎙️ 말하기'}</button><button class="agent-primary" type="submit">내용 확인</button></form><label class="agent-checkbox"><input type="checkbox" data-voice-feedback ${state.voiceEnabled ? 'checked' : ''}>음성으로 결과 듣기</label><div class="agent-voice-note">새 빵: “뺑 오 쇼콜라, 4천8백원, 5개 등록해줘”. 기존 빵: “소금빵 5개 추가”. 첫 사용 시 인식 모델을 내려받고, 음성은 이 기기에서 분석해요. 말을 마치면 자동으로 인식합니다. 녹음 내용은 외부로 전송하지 않아요.</div>${preview ? `<div class="agent-preview"><strong>${esc(preview.kind === 'stock' ? '재고 변경 확인' : preview.kind === 'bread' ? '새 빵 등록 확인' : preview.kind === 'reply' ? '고객 답장 확인' : '발주 초안 확인')}</strong><p>${target}</p>${vendors}<button class="agent-primary" type="button" data-apply-command ${state.busy ? 'disabled' : ''}>${button}</button></div>` : ''}${state.lastStockAction ? `<div class="agent-actions"><span>+${number(state.lastStockAction.amount)}개 반영됨</span><button type="button" data-undo-stock ${state.busy ? 'disabled' : ''}>방금 추가 되돌리기</button></div>` : ''}</div>`;
  }

  function reservationMarkup(inquiries = false) {
    const selected = selectedReservation();
    const historyHtml = selected ? Object.values(selected.events || {}).sort((a, b) => timeMillis(a.at) - timeMillis(b.at)).map(item => `<li>${kstTime(item.at)} · ${esc(RESERVATION_STATUS[item.from] || item.from)} → ${esc(RESERVATION_STATUS[item.to] || item.to)} · 직원 ${esc(item.actorUid.slice(0, 8))}</li>`).join('') : '';
    const list = state.reservations.filter(item => inquiries ? (state.inquiryFilter === 'unread' ? item.needsReply : !item.needsReply && entries(item).some(message => message.sender === 'customer')) : state.reservationFilter === 'active' ? ['pending', 'confirmed'].includes(item.status) : true);
    const listHtml = list.map(item => `<button type="button" data-select-reservation="${esc(item.id)}" class="${selected?.id === item.id ? 'selected' : ''}"><strong>${esc(item.nickname)} · ${esc(item.breadName)} ${number(item.quantity)}개</strong><span>${kstTime(item.pickupAt)} · <span class="agent-badge">${esc(RESERVATION_STATUS[item.status] || item.status)}</span></span>${item.needsReply ? '<small>● 답변 필요</small>' : ''}</button>`).join('') || `<p class="agent-muted">${inquiries ? '답변을 기다리는 문의가 없어요.' : '표시할 예약이 없어요.'}</p>`;
    const buttons = (STATUS_NEXT[selected?.status] || []).map(status => `<button type="button" data-agent-status="${status}" ${state.busy ? 'disabled' : ''}>${esc(RESERVATION_STATUS[status])}</button>`).join('');
    const detail = selected ? `<div class="agent-reservation-summary"><strong>${esc(RESERVATION_STATUS[selected.status])}</strong><span>${esc(selected.breadName)} ${number(selected.quantity)}개 · ${kstTime(selected.pickupAt)}</span><small>확인용 이름: ${esc(selected.nickname)}${selected.reason ? ` · 사유: ${esc(selected.reason)}` : ''}</small></div><div class="agent-conversation">${conversation(selected)}</div>${historyHtml ? `<details class="agent-history"><summary>상태 변경 기록</summary><ul>${historyHtml}</ul></details>` : ""}<form id="agentStaffReply" class="agent-reply"><input type="hidden" name="reservationId" value="${esc(selected.id)}"><label>직원 답장<textarea name="reply" maxlength="500" rows="3" placeholder="고객에게 보낼 내용을 확인해 주세요" required>${esc(state.replyDrafts.get(selected.id) || '')}</textarea></label><div class="agent-actions"><button class="agent-primary" type="submit" ${state.busy ? 'disabled' : ''}>답장 보내기</button><button type="button" data-agent-mic>🎙️ 답장 말하기</button></div></form>${buttons ? `<div class="agent-actions">${buttons}</div><label class="agent-form">거절·취소·미수령 사유<input data-status-reason maxlength="200" placeholder="예: 준비할 수 없어요"></label>${selected.status === 'confirmed' ? '<label class="agent-checkbox"><input type="checkbox" data-restore-pool>현물을 확인했고 예약용 재고로 다시 돌릴 수 있어요</label>' : ''}` : ''}${getOwnerState().member?.role === 'admin' && selected.accessActive ? '<div class="agent-actions"><button type="button" data-revoke-reservation>예약 링크 접근 중지</button></div>' : ''}` : '<p class="agent-muted">왼쪽 예약을 선택해 주세요.</p>';
    return `<div class="agent-owner-layout"><div class="agent-card"><h3>${inquiries ? '고객 문의' : '픽업 예약'}</h3>${inquiries ? `<div class="agent-filter"><button type="button" data-inquiry-filter="unread" class="${state.inquiryFilter === 'unread' ? 'active' : ''}">답변 필요</button><button type="button" data-inquiry-filter="done" class="${state.inquiryFilter === 'done' ? 'active' : ''}">처리 완료</button></div>` : `<div class="agent-filter"><button type="button" data-reservation-filter="active" class="${state.reservationFilter === 'active' ? 'active' : ''}">진행 중</button><button type="button" data-reservation-filter="all" class="${state.reservationFilter === 'all' ? 'active' : ''}">전체</button></div>`}<div class="agent-list">${listHtml}</div></div><div class="agent-card"><h3>예약과 대화</h3>${detail}</div></div>`;
  }

  function customerFeedbackMarkup() {
    const rows = state.customerFeedback.map(item => `<article class="agent-order"><strong>${item.status === 'new' ? '새 의견' : item.status === 'closed' ? '처리 완료' : '확인 중'} · ${kstTime(item.createdAt)}</strong><p>${esc(item.text)}</p>${item.status !== 'closed' ? `<button type="button" data-mark-feedback="${esc(item.id)}">${item.status === 'new' ? '확인했어요' : '처리 완료'}</button>` : ''}</article>`).join('');
    return `<div class="agent-card"><h3>손님 의견함</h3><p class="agent-muted">고객 화면 하단의 ‘찾는 빵이 있었나요?’에 남긴 내용이에요.</p>${rows || '<p class="agent-muted">새 의견이 없어요.</p>'}</div>`;
  }

  function settingsMarkup() {
    const inventory = getOwnerState().inventory;
    const day = todayDay();
    const pool = state.pools.find(item => item.id === day?.breadId);
    const slots = state.slots.filter(item => item.dayId === kstDay()).sort((a, b) => timeMillis(a.pickupAt) - timeMillis(b.pickupAt));
    const breadOptions = inventory.map(item => `<option value="${esc(item.id)}" ${item.id === day?.breadId ? 'selected' : ''}>${esc(item.name)}</option>`).join('');
    return `<div class="agent-two-col"><div class="agent-card"><h3>오늘 픽업 설정</h3><p class="agent-muted">예약은 하루 한 종류부터 시작해요. 현장 판매분과 예약용 빵을 따로 준비해 주세요.</p><form id="agentDayForm" class="agent-form"><label>예약할 빵<select name="breadId" required>${breadOptions}</select></label><div class="agent-inline"><label>픽업 시각<input type="time" name="time" value="17:00" required></label><label>마감 몇 분 전<input type="number" name="cutoffMinutes" min="5" max="240" value="30" required></label></div><div class="agent-inline"><label>하루 최대 요청<input type="number" name="maxRequests" min="1" max="30" value="${day?.maxRequests || 3}" required></label><label>한 건당 최대 수량<input type="number" name="maxPerRequest" min="1" max="20" value="${day?.maxPerRequest || 2}" required></label></div><label>첫 예약용 수량 (처음 설정할 때만)<input type="number" name="initialQty" min="0" max="10000" value="3"></label><button class="agent-primary" type="submit" ${state.busy ? 'disabled' : ''}>오늘 픽업 시간 열기</button></form><div class="agent-actions">${slots.map(slot => `<span class="agent-badge">${kstTime(slot.pickupAt)} · ${slot.enabled ? '접수 중' : '중지'}</span>`).join('')}</div>${day ? `<div class="agent-actions"><button type="button" data-toggle-day="${day.enabled ? "off" : "on"}">${day.enabled ? "오늘 예약 접수 중지" : "오늘 예약 접수 재개"}</button></div>` : ""}<small>오늘 접수 ${day?.requestCount || 0}/${day?.maxRequests || 0}건 · 마감 이후에는 요청을 받지 않아요.</small></div><div class="agent-card"><h3>예약용 빵</h3><p class="agent-muted">매대 수량과 별개예요. 확정할 때 실제 빵을 빼놓고 버튼을 눌러 주세요.</p><div class="agent-reservation-summary"><strong>${pool ? `${number(pool.availableQty)}개 요청 가능` : '예약용 재고 미설정'}</strong><span>확보 ${number(pool?.securedQty || 0)}개</span></div>${pool ? `<form id="agentPoolForm" class="agent-pool"><input type="hidden" name="breadId" value="${esc(pool.id)}"><select name="direction" aria-label="예약용 재고 변경"><option value="add">추가</option><option value="remove">차감</option></select><input name="amount" type="number" min="1" max="1000" value="1" aria-label="수량"><button class="agent-secondary" type="submit" ${state.busy ? 'disabled' : ''}>반영</button></form>` : '<p class="agent-muted">오늘 픽업 시간을 열면 예약용 수량이 생성돼요.</p>'}<small>이미 확보한 빵은 일반 재고로 자동 반환되지 않아요.</small></div></div>`;
  }

  function ordersMarkup() {
    const options = state.materials.map(item => `<option value="${esc(item.id)}">${esc(item.name)} · ${esc(item.unit)}</option>`).join('');
    const drafts = state.orderDrafts.map(item => `<div class="agent-order"><strong>${esc(item.materialName)} ${number(item.quantity)}${esc(item.unit)} · ${esc(item.vendor)}</strong><small>${item.status === 'draft' ? '초안 · 외부 발송 안 됨' : '외부 전송을 수동 기록함'} · ${kstTime(item.createdAt)}</small>${item.note ? `<small>${esc(item.note)}</small>` : ''}<div class="agent-actions"><button type="button" data-copy-order="${esc(item.id)}">복사용 문구</button>${item.status === 'draft' ? `<button type="button" data-mark-order-sent="${esc(item.id)}">외부 전송 기록</button>` : ''}</div></div>`).join('') || '<p class="agent-muted">발주 초안이 없어요.</p>';
    return `<div class="agent-two-col"><div class="agent-card"><h3>재료와 거래처</h3><p class="agent-muted">등록한 재료·단위만 도우미가 발주서 초안으로 만들 수 있어요.</p><form id="agentMaterialForm" class="agent-form"><label>재료 이름<input name="name" maxlength="40" placeholder="예: 버터" required></label><div class="agent-inline"><label>단위<select name="unit"><option>kg</option><option>g</option><option>개</option><option>L</option><option>박스</option></select></label><label>거래처<input name="vendors" maxlength="120" placeholder="여러 곳이면 쉼표로 구분" required></label></div><button class="agent-secondary" type="submit" ${state.busy ? 'disabled' : ''}>재료 등록</button></form><div class="agent-actions">${state.materials.map(item => `<span class="agent-badge">${esc(item.name)} · ${esc(item.unit)} · ${esc(item.vendors)}</span>`).join('')}</div><h3>발주 초안 직접 작성</h3><form id="agentOrderForm" class="agent-form"><label>재료<select name="materialId" required>${options}</select></label><div class="agent-inline"><label>수량<input name="quantity" type="number" min="0.01" max="10000" step="0.01" required></label><label>거래처<input name="vendor" maxlength="80" placeholder="등록된 거래처 이름" required></label></div><label>메모<input name="note" maxlength="300" placeholder="선택 입력"></label><button class="agent-primary" type="submit" ${state.busy ? 'disabled' : ''}>초안 저장</button></form></div><div class="agent-card"><h3>발주서 초안</h3><p class="agent-muted">복사만 해도 전송 완료로 바뀌지 않아요. 실제 전송은 매장 밖에서 직접 진행해 주세요.</p>${drafts}</div></div>`;
  }

  function aliasesMarkup() {
    const breads = getOwnerState().inventory;
    return `<div class="agent-card" style="margin-top:14px"><h3>음성 품목 별칭</h3><p class="agent-muted">등록한 이름만 재고 음성 명령에 연결돼요. 쉼표로 구분해 최대 5개까지 적어 주세요.</p><form id="agentAliasForm" class="agent-form"><label>빵<select name="breadId">${breads.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}</select></label><label>별칭<input name="aliases" maxlength="100" placeholder="예: 시오빵, 소금빵이"></label><button class="agent-secondary" type="submit">별칭 저장</button></form><div class="agent-actions">${breads.map(item => `<span class="agent-badge">${esc(item.name)}: ${esc((item.aliases || []).join(', ') || '없음')}</span>`).join('')}</div></div>`;
  }

  function menuMarkup() {
    return `<div class="agent-card" style="margin-top:14px"><h3>새 빵 등록</h3><p class="agent-muted">이름·가격·처음 수량을 입력하면 손님 화면에 표시돼요. 사진은 빵 이름으로 기본 사진을 자동 선택하고, 직접 찍은 사진을 올리면 그 사진을 우선 사용해요.</p><form id="agentBreadForm" class="agent-form"><div class="agent-inline"><label>빵 이름<input name="breadName" maxlength="24" value="${esc(state.newBreadName)}" required></label><label>가격 (원)<input name="breadPrice" type="number" min="0" max="1000000" step="1" value="${esc(state.newBreadPrice)}" required></label></div><label>처음 매대 수량<input name="initialQty" type="number" min="0" max="1000" step="1" value="0" required></label><label>아이콘<input name="breadEmoji" maxlength="8" value="${esc(state.newBreadEmoji)}" placeholder="예: 🥖"></label><label>직접 찍은 사진 (선택)<input type="file" data-bread-photo accept="image/jpeg,image/png,image/webp"></label>${state.photoBusy ? '<p class="agent-muted">사진을 줄이는 중이에요…</p>' : ''}${state.photoError ? `<p class="agent-alert">${esc(state.photoError)}</p>` : ''}${state.newBreadPhoto ? `<img class="agent-photo-preview" src="${state.newBreadPhoto}" alt="등록할 빵 사진 전체 미리보기">` : ''}<small>이름에 맞는 대표 사진을 자동 선택해요. JPG·PNG·WebP, 원본 15MB 이하 사진을 직접 올리면 자동 선택보다 우선해요.</small><button class="agent-primary" type="submit" ${state.busy || state.photoBusy ? 'disabled' : ''}>빵 등록</button></form></div>`;
  }

  function renderOwner() {
    if (!ownerPanel || !state.storeId || !getOwnerState().member) return;
    const admin = getOwnerState().member.role === 'admin';
    const waitingCount = state.reservations.filter(item => item.needsReply).length + state.customerFeedback.filter(item => item.status === 'new').length;
    ownerPanel.innerHTML = `${assistantMarkup()}${ownerBanner()}<div class="agent-tabs"><button type="button" data-agent-tab="reservations" class="${state.agentTab === 'reservations' ? 'active' : ''}">픽업 예약</button><button type="button" data-agent-tab="inquiries" class="${state.agentTab === 'inquiries' ? 'active' : ''}">고객 문의함 ${waitingCount ? `(${waitingCount})` : ''}</button>${admin ? `<button type="button" data-agent-tab="settings" class="${state.agentTab === 'settings' ? 'active' : ''}">픽업 설정</button><button type="button" data-agent-tab="orders" class="${state.agentTab === 'orders' ? 'active' : ''}">재료 발주</button>` : ''}</div>${state.agentTab === 'settings' && admin ? settingsMarkup() + aliasesMarkup() + menuMarkup() : state.agentTab === 'orders' && admin ? ordersMarkup() : `${state.agentTab === 'inquiries' ? customerFeedbackMarkup() : ''}${reservationMarkup(state.agentTab === 'inquiries')}`}`;
  }

  async function changeStatus(reservationId, status, reason, restoreOnClose, silent = false) {
    const reservationRef = ref('reservations', reservationId);
    await runTransaction(db, async transaction => {
      const currentSnapshot = await transaction.get(reservationRef);
      if (!currentSnapshot.exists()) throw new Error('예약을 찾지 못했어요.');
      const current = currentSnapshot.data();
      const key = `status_${status}`;
      if (current.status === status && current.messages[key]) return;
      if (!(STATUS_NEXT[current.status] || []).includes(status)) throw new Error('이 예약은 지금 선택한 상태로 변경할 수 없어요.');
      if (status === 'confirmed' && !validNow(current.pickupAt)) throw new Error('픽업 시간이 지나 확정할 수 없어요. 만료로 처리해 주세요.');
      if (['rejected', 'cancelled', 'no_show'].includes(status) && !reason.trim()) throw new Error('사유를 입력해 주세요.');
      const poolChange = status === 'confirmed' || (current.status === 'confirmed' && ['picked_up', 'cancelled', 'no_show'].includes(status));
      let poolSnapshot;
      if (poolChange) poolSnapshot = await transaction.get(ref('reservationPools', current.breadId));
      if (poolChange && !poolSnapshot.exists()) throw new Error('예약용 빵 수량을 먼저 설정해 주세요.');
      if (status === 'confirmed' && poolSnapshot.data().availableQty < current.quantity) throw new Error('예약용 빵이 부족해요. 실제 빵을 확인해 주세요.');
      if (poolChange && current.status === 'confirmed' && poolSnapshot.data().securedQty < current.quantity) throw new Error('확보된 빵 수량을 확인해 주세요.');
      if (poolChange) transaction.update(ref('reservationPools', current.breadId), {
        availableQty: poolSnapshot.data().availableQty - (status === 'confirmed' ? current.quantity : 0) + (restoreOnClose ? current.quantity : 0),
        securedQty: poolSnapshot.data().securedQty + (status === 'confirmed' ? current.quantity : -current.quantity),
        lastReservationId: reservationId, updatedAt: serverTimestamp(),
      });
      transaction.update(reservationRef, {
        status, reason: reason.trim(), restoreOnClose: Boolean(restoreOnClose), updatedAt: serverTimestamp(), lastMessageId: key,
        events: { ...current.events, [key]: { actorUid: auth.currentUser.uid, from: current.status, to: status, at: serverTimestamp() } },
        messages: { ...current.messages, [key]: { sender: 'auto', text: AUTO_MESSAGE[status], at: serverTimestamp(), eventKey: key, category: '' } },
      });
    });
    if (!silent) state.success = `예약을 ${RESERVATION_STATUS[status]} 상태로 변경하고 고객 화면에 안내했어요.`;
  }

  async function sendStaffReply(reservationId, text) {
    const key = state.pendingMessageKeys.get(reservationId) || eventId('staff');
    state.pendingMessageKeys.set(reservationId, key);
    const reservationRef = ref('reservations', reservationId);
    await runTransaction(db, async transaction => {
      const current = await transaction.get(reservationRef);
      if (!current.exists()) throw new Error('예약을 찾지 못했어요.');
      if (current.data().messages[key]) return;
      transaction.update(reservationRef, {
        messages: { ...current.data().messages, [key]: { sender: 'staff', text, at: serverTimestamp(), eventKey: key, category: '' } },
        lastMessageId: key, needsReply: false, updatedAt: serverTimestamp(),
      });
    });
    state.pendingMessageKeys.delete(reservationId);
    state.replyDrafts.delete(reservationId);
    state.success = '답장을 해당 예약 화면에 보냈어요. 외부 메시지는 발송하지 않았어요.';
  }

  async function saveDay(form) {
    const owner = getOwnerState();
    if (owner.member?.role !== 'admin') throw new Error('매장 관리자만 픽업 설정을 바꿀 수 있어요.');
    const dayId = kstDay();
    const breadId = String(form.get('breadId') || '');
    const time = String(form.get('time') || '');
    const pickup = pickupDate(dayId, time);
    const cutoffMinutes = Number(form.get('cutoffMinutes'));
    const maxRequests = Number(form.get('maxRequests'));
    const maxPerRequest = Number(form.get('maxPerRequest'));
    const initialQty = Number(form.get('initialQty'));
    if (!owner.inventory.some(item => item.id === breadId) || !pickup || !Number.isInteger(cutoffMinutes) || cutoffMinutes < 5 || cutoffMinutes > 240 || !Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 30 || !Number.isInteger(maxPerRequest) || maxPerRequest < 1 || maxPerRequest > 20 || !Number.isInteger(initialQty) || initialQty < 0 || initialQty > 10000) throw new Error('픽업 설정 값을 확인해 주세요.');
    const cutoff = new Date(pickup.getTime() - cutoffMinutes * 60000);
    if (cutoff.getTime() <= Date.now()) throw new Error('마감 시간이 이미 지났어요. 더 늦은 픽업 시간을 골라 주세요.');
    const dayRef = ref('reservationDays', dayId);
    const slotRef = ref('reservationSlots', `${dayId}-${time.replace(':', '')}`);
    const poolRef = ref('reservationPools', breadId);
    await runTransaction(db, async transaction => {
      const [day, pool] = await Promise.all([transaction.get(dayRef), transaction.get(poolRef)]);
      if (day.exists() && day.data().requestCount > 0 && day.data().breadId !== breadId) throw new Error('오늘 접수된 예약이 있어 예약 품목을 바꿀 수 없어요.');
      if (day.exists() && maxRequests < day.data().requestCount) throw new Error('최대 요청 수를 이미 받은 예약보다 적게 설정할 수 없어요.');
      transaction.set(dayRef, { enabled: true, breadId, maxRequests, maxPerRequest, requestCount: day.data()?.requestCount || 0, lastReservationId: day.data()?.lastReservationId || '', updatedAt: serverTimestamp() });
      transaction.set(slotRef, { dayId, breadId, pickupAt: Timestamp.fromDate(pickup), cutoffAt: Timestamp.fromDate(cutoff), enabled: true, label: `${time} 픽업`, updatedAt: serverTimestamp() });
      if (!pool.exists()) transaction.set(poolRef, { availableQty: initialQty, securedQty: 0, lastReservationId: '', updatedAt: serverTimestamp() });
    });
    state.success = '오늘 픽업 시간을 열었어요. 손님 화면에도 표시돼요.';
  }

  async function adjustPool(breadId, delta) {
    if (getOwnerState().member?.role !== 'admin') throw new Error('관리자만 예약용 수량을 바꿀 수 있어요.');
    const poolRef = ref('reservationPools', breadId);
    await runTransaction(db, async transaction => {
      const pool = await transaction.get(poolRef);
      if (!pool.exists()) throw new Error('예약용 수량을 먼저 설정해 주세요.');
      const next = pool.data().availableQty + delta;
      if (next < 0 || next > 10000) throw new Error('예약용 수량은 0~10000개여야 해요.');
      transaction.update(poolRef, { availableQty: next, updatedAt: serverTimestamp() });
    });
    state.success = '예약용 빵 수량을 반영했어요.';
  }

  async function saveMaterial(form) {
    if (getOwnerState().member?.role !== 'admin') throw new Error('관리자만 재료를 등록할 수 있어요.');
    const name = String(form.get('name') || '').trim();
    const unit = String(form.get('unit') || '');
    const vendors = String(form.get('vendors') || '').trim();
    if (!name || name.length > 40 || !['kg', 'g', '개', 'L', '박스'].includes(unit) || !vendors || vendors.length > 120) throw new Error('재료·단위·거래처를 확인해 주세요.');
    if (state.materials.some(item => item.name === name && item.active !== false)) throw new Error('같은 이름의 재료가 이미 있어요.');
    await setDoc(ref('materials', crypto.randomUUID()), { name, unit, vendors, active: true, updatedAt: serverTimestamp() });
    state.success = `${name} 재료를 등록했어요.`;
  }

  async function createBread({ name, price, emoji = '🍞', initialQty = 0 }) {
    if (getOwnerState().member?.role !== 'admin') throw new Error('관리자만 빵을 등록할 수 있어요.');
    name = String(name || '').trim();
    if (!name || name.length > 24 || !Number.isInteger(price) || price < 0 || price > 1000000 || String(emoji).length > 8 || !Number.isInteger(initialQty) || initialQty < 0 || initialQty > 1000 || state.photoBusy) throw new Error('빵 이름·가격·처음 수량·사진 처리를 확인해 주세요.');
    if (getOwnerState().inventory.some(item => breadNameMatches(item, name))) throw new Error('같은 이름의 빵이 이미 있어요.');
    const id = `bread-${crypto.randomUUID()}`;
    const inventoryRef = ref('inventory', id);
    const publicRef = ref('publicBreads', id);
    await runTransaction(db, async transaction => {
      const [inventory, publicBread] = await Promise.all([transaction.get(inventoryRef), transaction.get(publicRef)]);
      if (inventory.exists() || publicBread.exists()) throw new Error('빵 ID가 겹쳤어요. 다시 시도해 주세요.');
      transaction.set(inventoryRef, { name, qty: 0, reservedQty: 0, securedQty: 0, status: 'soldout', lastEventId: 'seed', updatedAt: serverTimestamp() });
      transaction.set(publicRef, { name, price, emoji: String(emoji || '🍞'), photo: breadPhotoForName(name), availability: 'soldout', updatedAt: serverTimestamp(), ...(state.newBreadPhoto ? { photoData: state.newBreadPhoto } : {}) });
    });
    if (initialQty > 0) await adjustStock(id, 'produce', initialQty);
    return id;
  }

  async function saveBread(form) {
    const name = String(form.get('breadName') || '').trim();
    const price = Number(form.get('breadPrice'));
    const emoji = String(form.get('breadEmoji') || '').trim() || '🍞';
    const initialQty = Number(form.get('initialQty') || 0);
    if (state.photoBusy) throw new Error('사진 처리가 끝난 뒤 등록해 주세요.');
    await createBread({ name, price, emoji, initialQty });
    state.newBreadName = ''; state.newBreadPrice = ''; state.newBreadEmoji = ''; state.newBreadPhoto = '';
    state.success = `${name} ${number(initialQty)}개를 등록했어요. ${initialQty ? '손님 화면에도 사진과 재고가 반영됐어요.' : '사진과 메뉴가 손님 화면에 반영됐어요.'}`;
  }

  async function saveOrderDraft({ materialId, quantity, vendor, note = '' }) {
    if (getOwnerState().member?.role !== 'admin') throw new Error('관리자만 발주 초안을 만들 수 있어요.');
    const material = state.materials.find(item => item.id === materialId && item.active !== false);
    const vendors = material?.vendors.split(',').map(item => item.trim()).filter(Boolean) || [];
    if (!material || !vendors.includes(vendor) || !Number.isFinite(quantity) || quantity <= 0 || quantity > 10000 || note.length > 300) throw new Error('등록된 재료·단위·거래처와 수량을 확인해 주세요.');
    const id = state.commandPreview?.draftId || crypto.randomUUID();
    await setDoc(ref('orderDrafts', id), {
      materialId, materialName: material.name, unit: material.unit, quantity, vendor, desiredDate: '', note,
      status: 'draft', createdBy: auth.currentUser.uid, createdAt: serverTimestamp(), sentRecordedAt: null,
    });
    state.success = '발주서 초안을 저장했어요. 거래처에는 보내지 않았어요.';
  }

  function prepareCommand(text, replyTargetId = state.selectedReservationId) {
    const value = String(text || '').trim();
    state.commandText = value; state.commandPreview = null; state.error = ''; state.success = '';
    if (/^(?:오늘\s*)?예약\s*(?:상황|현황|몇\s*건)(?:\s*알려줘|\s*보여줘|\?)?$/.test(value)) {
      const pending = state.reservations.filter(item => item.status === 'pending').length;
      const confirmed = state.reservations.filter(item => item.status === 'confirmed').length;
      state.success = `예약은 확인 대기 ${pending}건, 확정 ${confirmed}건이에요.`;
      speak(state.success); return;
    }
    if (/^(?:답변\s*필요한\s*)?문의\s*(?:몇\s*건|상황|현황)?\s*(?:알려줘|보여줘|\?)$/.test(value)) {
      const count = state.reservations.filter(item => item.needsReply).length;
      state.success = `답변이 필요한 문의는 ${count}건이에요. 고객 문의함에서 확인해 주세요.`;
      speak(state.success); return;
    }
    const stockQuery = value.match(/^(.+?)\s*재고\s*(?:알려줘|보여줘|\?)$/);
    if (stockQuery) {
      const name = stockQuery[1].trim();
      const matches = getOwnerState().inventory.filter(item => breadNameMatches(item, name));
      if (matches.length !== 1) { state.error = '등록된 빵 이름을 정확히 말해 주세요.'; return; }
      state.success = `${matches[0].name} 매대 수량은 ${number(matches[0].qty)}개예요. 예약용 빵은 픽업 설정에서 별도로 확인해 주세요.`;
      speak(state.success); return;
    }
    if (/발주/.test(value)) {
      if (getOwnerState().member?.role !== 'admin') { state.error = '발주 초안은 관리자만 만들 수 있어요.'; return; }
      const parsed = parseOrderCommand(value, state.materials);
      if (!parsed.ok) { state.error = parsed.error; return; }
      state.commandPreview = { kind: 'order', ...parsed, draftId: crypto.randomUUID() };
      state.commandVendor = parsed.vendors[0];
    } else if (/답장/.test(value)) {
      const parsed = parseReplyDraft(value);
      if (!parsed.ok) { state.error = parsed.error; return; }
      if (!state.reservations.some(item => item.id === replyTargetId)) { state.error = '먼저 답장할 예약을 선택해 주세요.'; return; }
      state.commandPreview = { kind: 'reply', text: parsed.text, reservationId: replyTargetId };
    } else if (/등록/.test(value)) {
      if (getOwnerState().member?.role !== 'admin') { state.error = '새 빵 등록은 관리자만 할 수 있어요.'; return; }
      const parsed = parseBreadRegistrationCommand(value, getOwnerState().inventory);
      if (!parsed.ok) { state.error = parsed.error; return; }
      state.commandPreview = { kind: 'bread', ...parsed };
    } else {
      const parsed = parseStockCommand(value, getOwnerState().inventory);
      if (!parsed.ok) { state.error = parsed.error; return; }
      state.commandPreview = { kind: 'stock', ...parsed };
    }
    speak('내용을 확인해 주세요.');
  }

  function speak(text) {
    if (!state.voiceEnabled || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = 'ko-KR'; speech.rate = 1;
    speechSynthesis.speak(speech);
  }

  let voiceRecorder = null;
  let voiceStream = null;
  let voiceContext = null;
  let voiceTimer = null;
  let voiceChunks = [];
  let voiceTarget = { reply: false, reservationId: '' };
  let voiceAbortReason = '';

  function stopVoiceCapture() {
    clearInterval(voiceTimer); voiceTimer = null;
    if (voiceRecorder?.state === 'recording') voiceRecorder.stop();
    else {
      voiceStream?.getTracks().forEach(track => track.stop()); voiceStream = null;
      void voiceContext?.close?.(); voiceContext = null;
      state.listening = false;
      renderOwner();
    }
  }

  async function transcribeVoiceRecording(blob, target) {
    state.error = ''; state.voiceTranscribing = true; state.success = '음성을 기기 안에서 분석하고 있어요. 첫 사용은 모델 준비로 시간이 더 걸릴 수 있어요.'; renderOwner();
    try {
      const { transcribeKorean } = await import('./voice-local.js');
      const transcript = await transcribeKorean(blob, progress => {
        if (progress?.status === 'progress' && Number.isFinite(progress.progress)) {
          state.success = `한국어 음성 모델 준비 중… ${Math.round(progress.progress)}%`;
          renderOwner();
        }
      });
      if (target.reply) {
        state.replyDrafts.set(target.reservationId, transcript);
        state.success = '답장 내용을 음성으로 입력했어요. 확인하고 보내 주세요.';
      } else {
        state.commandText = transcript;
        prepareCommand(transcript, target.reservationId);
      }
    } catch (error) {
      state.error = error?.message || '기기 내 음성 분석을 시작하지 못했어요. 다시 시도해 주세요.';
      state.success = '';
    } finally {
      state.voiceTranscribing = false;
      renderOwner();
    }
  }

  function startVoice(reply = false) {
    if (state.listening) { stopVoiceCapture(); return; }
    if (state.voiceTranscribing) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      state.error = '이 브라우저는 음성 입력 녹음을 지원하지 않아요. Chrome을 사용하거나 직접 입력해 주세요.'; renderOwner(); return;
    }
    state.listening = true; state.error = ''; state.success = '말씀해 주세요. 말을 마치면 잠시 뒤 자동으로 인식해요.';
    voiceTarget = { reply, reservationId: state.selectedReservationId };
    voiceChunks = [];
    voiceAbortReason = '';
    renderOwner();
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(async stream => {
      if (!state.listening) { stream.getTracks().forEach(track => track.stop()); return; }
      voiceStream = stream;
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported?.(type));
      voiceRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      voiceRecorder.ondataavailable = event => { if (event.data?.size) voiceChunks.push(event.data); };
      voiceRecorder.onerror = () => { state.error = '마이크 녹음에 문제가 생겼어요. 마이크 권한을 확인하고 다시 눌러 주세요.'; state.success = ''; state.listening = false; stopVoiceCapture(); };
      voiceRecorder.onstop = () => {
        const blob = new Blob(voiceChunks, { type: voiceRecorder?.mimeType || 'audio/webm' });
        voiceRecorder = null;
        voiceStream?.getTracks().forEach(track => track.stop()); voiceStream = null;
        void voiceContext?.close?.(); voiceContext = null;
        state.listening = false;
        if (voiceAbortReason) { state.error = voiceAbortReason; state.success = ''; renderOwner(); return; }
        if (!blob.size) { state.error = '녹음된 소리가 없어요. 다시 눌러 말해 주세요.'; state.success = ''; renderOwner(); return; }
        void transcribeVoiceRecording(blob, voiceTarget);
      };
      voiceRecorder.start(250);
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        voiceContext = new AudioContextClass();
        const analyser = voiceContext.createAnalyser(); analyser.fftSize = 1024;
        voiceContext.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let heardVoice = false; let lastSoundAt = Date.now(); const startedAt = Date.now();
        voiceTimer = setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
          if (rms > 0.018) { heardVoice = true; lastSoundAt = Date.now(); }
          if ((heardVoice && Date.now() - lastSoundAt > 1300) || Date.now() - startedAt > 15000) stopVoiceCapture();
          else if (!heardVoice && Date.now() - startedAt > 7000) { voiceAbortReason = '말소리가 감지되지 않았어요. 마이크를 확인하고 다시 말해 주세요.'; stopVoiceCapture(); }
        }, 120);
      }
      state.success = '듣고 있어요. 말씀을 마치면 자동으로 인식합니다.'; renderOwner();
    }).catch(error => {
      state.listening = false; state.success = '';
      state.error = error?.name === 'NotAllowedError' ? '이 사이트의 마이크 권한을 허용해 주세요.' : error?.name === 'NotFoundError' ? '사용할 마이크를 찾지 못했어요.' : '마이크를 열지 못했어요. 사이트 권한과 연결 상태를 확인해 주세요.';
      renderOwner();
    });
  }

  async function applyCommand() {
    const preview = state.commandPreview;
    if (!preview) return;
    if (preview.kind === 'stock') {
      const id = await adjustStock(preview.breadId, 'produce', preview.amount);
      state.lastStockAction = { breadId: preview.breadId, amount: preview.amount, eventId: id };
      state.success = `${preview.breadName} ${preview.amount}개를 재고에 반영했어요.`;
    } else if (preview.kind === 'bread') {
      await createBread(preview);
      state.success = `${preview.name}을 ${number(preview.initialQty)}개 등록했어요. 손님 화면에 자동 선택 사진과 가격이 표시돼요.`;
    } else if (preview.kind === 'reply') {
      if (state.selectedReservationId !== preview.reservationId) throw new Error('초안을 만든 예약과 지금 선택한 예약이 달라요. 원래 예약으로 돌아가 주세요.');
      state.replyDrafts.set(preview.reservationId, preview.text);
      state.agentTab = 'inquiries';
      state.success = '답장 초안을 넣었어요. 내용을 확인한 뒤 보내기 버튼을 눌러 주세요.';
    } else {
      await saveOrderDraft({ materialId: preview.materialId, quantity: preview.quantity, vendor: state.commandVendor || preview.vendors[0] });
      state.agentTab = 'orders';
    }
    speak(state.success);
    state.commandPreview = null; state.commandText = '';
  }

  async function undoStock() {
    const last = state.lastStockAction;
    if (!last) return;
    await adjustStock(last.breadId, 'waste', last.amount, { expectedLastEventId: last.eventId, undoOf: last.eventId });
    state.lastStockAction = null;
    state.success = '반대 방향의 재고 기록을 추가해 되돌렸어요.';
    speak(state.success);
  }

  async function ownerSubmit(event) {
    const id = event.target.id;
    if (!['agentCommandForm', 'agentStaffReply', 'agentDayForm', 'agentPoolForm', 'agentAliasForm', 'agentBreadForm', 'agentMaterialForm', 'agentOrderForm'].includes(id)) return;
    event.preventDefault();
    const form = new FormData(event.target);
    if (id === 'agentCommandForm') { prepareCommand(String(form.get('command') || '')); renderOwner(); return; }
    if (state.busy) return;
    state.busy = true; state.error = ''; state.success = ''; renderOwner();
    try {
      if (id === 'agentStaffReply') {
        const reservationId = String(form.get('reservationId') || '');
        const text = String(form.get('reply') || '').trim();
        if (!text || text.length > 500) throw new Error('답장 내용을 확인해 주세요.');
        await sendStaffReply(reservationId, text);
      } else if (id === 'agentDayForm') await saveDay(form);
      else if (id === 'agentBreadForm') await saveBread(form);
      else if (id === 'agentAliasForm') {
        if (getOwnerState().member?.role !== 'admin') throw new Error('관리자만 별칭을 바꿀 수 있어요.');
        const breadId = String(form.get('breadId') || '');
        const aliases = String(form.get('aliases') || '').split(',').map(item => item.trim()).filter(Boolean);
        if (!getOwnerState().inventory.some(item => item.id === breadId) || aliases.length > 5 || aliases.some(item => item.length > 24)) throw new Error('별칭은 5개 이하, 각각 24자 이하로 입력해 주세요.');
        await updateDoc(ref('inventory', breadId), { aliases });
        state.success = '음성 품목 별칭을 저장했어요.';
      }
      else if (id === 'agentPoolForm') {
        const amount = Number(form.get('amount'));
        if (!Number.isInteger(amount) || amount < 1 || amount > 1000) throw new Error('수량은 1~1000개로 입력해 주세요.');
        await adjustPool(String(form.get('breadId')), form.get('direction') === 'remove' ? -amount : amount);
      } else if (id === 'agentMaterialForm') await saveMaterial(form);
      else if (id === 'agentOrderForm') await saveOrderDraft({ materialId: String(form.get('materialId')), quantity: Number(form.get('quantity')), vendor: String(form.get('vendor') || '').trim(), note: String(form.get('note') || '').trim() });
    } catch (error) { state.error = readableError(error); }
    finally { state.busy = false; renderOwner(); }
  }

  async function ownerClick(event) {
    const tab = event.target.closest('[data-agent-tab]');
    if (tab) { state.agentTab = tab.dataset.agentTab; state.error = ''; renderOwner(); return; }
    const filter = event.target.closest('[data-reservation-filter]');
    if (filter) { state.reservationFilter = filter.dataset.reservationFilter; renderOwner(); return; }
    const inquiryFilter = event.target.closest('[data-inquiry-filter]');
    if (inquiryFilter) { state.inquiryFilter = inquiryFilter.dataset.inquiryFilter; renderOwner(); return; }
    const markFeedback = event.target.closest('[data-mark-feedback]');
    if (markFeedback) {
      if (state.busy) return;
      const item = state.customerFeedback.find(entry => entry.id === markFeedback.dataset.markFeedback);
      if (!item) return;
      state.busy = true; state.error = ''; state.success = ''; renderOwner();
      try {
        const nextStatus = item.status === 'new' ? 'seen' : 'closed';
        await updateDoc(ref('customerFeedback', item.id), { status: nextStatus, updatedAt: serverTimestamp() });
        state.success = nextStatus === 'seen' ? '의견을 확인했어요.' : '의견을 처리 완료로 바꿨어요.';
      } catch (error) { state.error = readableError(error); }
      finally { state.busy = false; renderOwner(); }
      return;
    }
    const select = event.target.closest('[data-select-reservation]');
    if (select) { state.selectedReservationId = select.dataset.selectReservation; renderOwner(); return; }
    if (event.target.closest('[data-agent-mic]')) { startVoice(Boolean(event.target.closest('#agentStaffReply'))); return; }
    const copyOrder = event.target.closest('[data-copy-order]');
    if (copyOrder) {
      const order = state.orderDrafts.find(item => item.id === copyOrder.dataset.copyOrder);
      if (!order) return;
      try { await navigator.clipboard.writeText(`${order.vendor}님, ${order.materialName} ${order.quantity}${order.unit} 발주 부탁드립니다.${order.desiredDate ? ` 희망 납품일: ${order.desiredDate}.` : ''}${order.note ? ` 메모: ${order.note}` : ''}`); state.success = '발주 문구를 복사했어요. 외부 전송은 직접 해 주세요.'; }
      catch { state.error = '문구 복사에 실패했어요. 브라우저 복사 권한을 확인해 주세요.'; }
      renderOwner(); return;
    }
    if (state.busy) return;
    const statusButton = event.target.closest('[data-agent-status]');
    const toggleDay = event.target.closest('[data-toggle-day]');
    const markSent = event.target.closest('[data-mark-order-sent]');
    const revoke = event.target.closest('[data-revoke-reservation]');
    const apply = event.target.closest('[data-apply-command]');
    const undo = event.target.closest('[data-undo-stock]');
    if (!statusButton && !toggleDay && !markSent && !revoke && !apply && !undo) return;
    state.busy = true; state.error = ''; state.success = '';
    const reason = ownerPanel.querySelector('[data-status-reason]')?.value || '';
    const restore = Boolean(ownerPanel.querySelector('[data-restore-pool]')?.checked);
    renderOwner();
    try {
      if (toggleDay) {
        if (getOwnerState().member?.role !== 'admin' || !todayDay()) throw new Error('관리자만 오늘 예약 접수를 바꿀 수 있어요.');
        await updateDoc(ref('reservationDays', kstDay()), { enabled: toggleDay.dataset.toggleDay === 'on', updatedAt: serverTimestamp() });
        state.success = toggleDay.dataset.toggleDay === 'on' ? '오늘 예약 접수를 다시 열었어요.' : '오늘 예약 접수를 중지했어요.';
      } else if (statusButton) await changeStatus(state.selectedReservationId, statusButton.dataset.agentStatus, reason, restore && ['cancelled', 'no_show'].includes(statusButton.dataset.agentStatus));
      else if (markSent) {
        await updateDoc(ref('orderDrafts', markSent.dataset.markOrderSent), { status: 'sent_recorded', sentRecordedAt: serverTimestamp() });
        state.success = '외부에서 전송한 것으로 기록했어요. 빵지도는 거래처에 아무것도 보내지 않았어요.';
      } else if (revoke) {
        await updateDoc(ref('reservations', state.selectedReservationId), { accessActive: false, updatedAt: serverTimestamp() });
        state.success = '이 예약 링크의 손님 접근을 중지했어요.';
      } else if (apply) await applyCommand();
      else await undoStock();
    } catch (error) { state.error = readableError(error); }
    finally { state.busy = false; renderOwner(); }
  }

  function ownerInput(event) {
    if (event.target.name === 'command') state.commandText = event.target.value;
    if (event.target.name === 'reply') state.replyDrafts.set(state.selectedReservationId, event.target.value);
    if (event.target.name === 'breadName') state.newBreadName = event.target.value;
    if (event.target.name === 'breadPrice') state.newBreadPrice = event.target.value;
    if (event.target.name === 'breadEmoji') state.newBreadEmoji = event.target.value;
  }
  async function ownerChange(event) {
    if (event.target.matches('[data-voice-feedback]')) state.voiceEnabled = event.target.checked;
    if (event.target.matches('[data-command-vendor]')) state.commandVendor = event.target.value;
    if (event.target.matches('[data-bread-photo]')) {
      const file = event.target.files?.[0];
      state.newBreadPhoto = ''; state.photoError = '';
      if (!file) { renderOwner(); return; }
      state.photoBusy = true; renderOwner();
      try { state.newBreadPhoto = await shrinkBreadPhoto(file); }
      catch (error) { state.photoError = readableError(error); }
      finally { state.photoBusy = false; renderOwner(); }
    }
  }
  return { afterPublicRender, afterOwnerRender, openBreadSettings() { state.agentTab = 'settings'; renderOwner(); ownerPanel?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } };
}
