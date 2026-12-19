import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { addDoc, collection, doc, getDoc, onSnapshot, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { getFirestore } from 'firebase/firestore';
import { mountAgent } from './agent.js';

const env = import.meta.env || {};
const config = {
  // Firebase web-app configuration is public by design; Firestore rules protect data.
  // Keep Vite overrides for local/staging projects, with the bread-map app as default.
  apiKey: env.VITE_FIREBASE_API_KEY || 'AIzaSyDmTYOhnbxClq9RrGBykGj_OGvKp6FF_e0',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || 'bread-map-5d134.firebaseapp.com',
  projectId: env.VITE_FIREBASE_PROJECT_ID || 'bread-map-5d134',
  appId: env.VITE_FIREBASE_APP_ID || '1:440291031103:web:30855fb864ca8d86c3a08a',
};
const configured = Object.values(config).every(Boolean);
const demo = window.BbangDemo;
const isOwner = document.body.dataset.page === 'owner';
const params = new URLSearchParams(location.search);
const liveOwner = isOwner && params.has('live');
const state = { stores: new Map(), publicBreads: new Map(), user: null, storeId: params.get('store') || '', member: null, store: null, inventory: [], logs: [], busy: false, message: '' };
let selectedPublicId = '';
let stopSelectedPublic = () => {};
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const iso = value => value?.toDate?.()?.toISOString?.() || null;
const errorText = error => {
  if (error?.code === 'auth/invalid-credential') return '이메일 또는 비밀번호를 확인해 주세요.';
  if (error?.code === 'permission-denied') return '이 매장에 접근할 권한이 없어요.';
  return error?.message || '연결을 확인한 뒤 다시 시도해 주세요.';
};

function publicStoreCards() {
  return [...state.stores].map(([id, store]) => ({
    store: { id, name: store.name, address: store.address, nextBake: store.nextBake || '', live: true },
    updatedAt: (state.publicBreads.get(id) || []).map(bread => iso(bread.updatedAt)).filter(Boolean).sort().at(-1) || iso(store.updatedAt),
    breads: (state.publicBreads.get(id) || []).map(bread => ({
      id: bread.id, name: bread.name, price: bread.price, emoji: bread.emoji || '🍞', photo: bread.photo || 2, photoData: bread.photoData || '',
      live: true, availability: bread.availability, staleMinutes: store.staleMinutes || 30,
      qtyUpdatedAt: iso(bread.updatedAt), syncError: Boolean(bread.syncError),
    })),
  }));
}

function refreshPublic() {
  demo.setLiveStores(publicStoreCards());
}

window.BbangLiveAfterRender = () => {
  const cards = document.getElementById('liveStoreMarkers');
  if (cards) {
    const live = [...state.stores];
    document.getElementById('liveStoresSection').hidden = live.length === 0;
    cards.innerHTML = live.map(([id, store]) => `<button class="sample-store ${demo.currentStore()?.store.id === id ? 'active' : ''}" type="button" data-live-store="${escapeHtml(id)}"><span class="sample-store-top"><strong>${escapeHtml(store.name)}</strong><span>매장 갱신</span></span><small>${escapeHtml(store.address)}</small><em>오늘 빵 보기 →</em></button>`).join('');
  }
  const selected = demo.currentStore();
  if (selected?.store.live) {
    const heading = document.querySelector('#selectedStore .demo-heading');
    heading.querySelector('strong').textContent = '참여 매장 재고';
    heading.querySelector('span').textContent = '마지막 확인 시간을 참고해 주세요.';
    document.getElementById('locationNote').textContent = '매장이 직접 갱신한 정보예요. 현장 판매로 달라질 수 있어요.';
    document.getElementById('feedbackForm').hidden = true;
    document.getElementById('modeButton').href = `owner.html?store=${encodeURIComponent(selected.store.id)}&live=1`;
  } else {
    const heading = document.querySelector('#selectedStore .demo-heading');
    heading.querySelector('strong').textContent = '빵 재고 화면 예시';
    heading.querySelector('span').textContent = '실제 운영은 참여를 동의한 개인 빵집부터 시작해요.';
    document.getElementById('locationNote').textContent = '현재 매장·메뉴·가격·재고는 시연용 예시예요.';
    document.getElementById('feedbackForm').hidden = false;
    document.getElementById('modeButton').href = 'owner.html';
  }
  if (configured && !isOwner) subscribeSelectedPublic(selected?.store.live ? selected.store.id : '');
  window.BbangAgentAfterRender?.(selected);
};

function subscribeSelectedPublic(id) {
  if (id === selectedPublicId) return;
  stopSelectedPublic();
  if (selectedPublicId) state.publicBreads.delete(selectedPublicId);
  selectedPublicId = id;
  if (!id) return;
  stopSelectedPublic = onSnapshot(collection(db, 'stores', id, 'publicBreads'), data => {
    state.publicBreads.set(id, data.docs.map(item => ({ id: item.id, ...item.data(), syncError: data.metadata.fromCache })));
    refreshPublic();
  }, () => {
    state.publicBreads.set(id, (state.publicBreads.get(id) || []).map(bread => ({ ...bread, syncError: true })));
    refreshPublic();
  });
}

document.getElementById('liveStoreMarkers')?.addEventListener('click', event => {
  const card = event.target.closest('[data-live-store]');
  if (!card) return;
  demo.selectStore(card.dataset.liveStore);
  document.getElementById('selectedStore').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

if (liveOwner) {
  document.body.classList.add('live-owner');
  document.getElementById('customerView').classList.add('hidden');
  document.getElementById('adminView').classList.add('active');
  const panel = document.getElementById('liveOwnerPanel');
  panel.hidden = false;
  document.getElementById('adminStoreLabel').textContent = '로그인한 직원만 자기 매장의 재고를 바꿀 수 있어요.';
  if (document.getElementById('loginDialog').open) document.getElementById('loginDialog').close();
  panel.addEventListener('submit', async event => {
    if (event.target.id !== 'liveLogin') return;
    event.preventDefault();
    if (!configured) return;
    const values = new FormData(event.target);
    state.storeId = String(values.get('storeId') || '').trim();
    if (!/^[A-Za-z0-9_-]{6,128}$/.test(state.storeId)) { state.message = '매장 ID를 확인해 주세요.'; renderOwner(); return; }
    sessionStorage.setItem('bbang-live-store-id', state.storeId);
    state.busy = true; renderOwner();
    try { await signInWithEmailAndPassword(auth, String(values.get('email')), String(values.get('password'))); await openOwnerStore(); }
    catch (error) { state.message = errorText(error); renderOwner(); }
    finally { state.busy = false; renderOwner(); }
  });
  panel.addEventListener('click', async event => {
    if (event.target.closest('[data-open-bread-settings]')) { window.BbangAgentOpenSettings?.(); return; }
    if (event.target.id === 'liveLogout') { await signOut(auth); clearOwner(); renderOwner(); return; }
    const button = event.target.closest('[data-stock-action]');
    if (!button || state.busy) return;
    const input = button.closest('[data-live-bread]')?.querySelector('input[type=number]');
    const amount = button.dataset.stockAction === 'confirm' ? 0 : Number(input?.value || 1);
    if (amount && (!Number.isInteger(amount) || amount < 1 || amount > 1000)) { state.message = '수량은 1~1000개로 입력해 주세요.'; renderOwner(); return; }
    state.busy = true; button.disabled = true;
    try { await adjustStock(button.dataset.breadId, button.dataset.stockAction, amount); state.message = '재고와 확인 시각을 갱신했어요.'; }
    catch (error) { state.message = errorText(error); }
    finally { state.busy = false; renderOwner(); }
  });
  renderOwner();
}

let auth;
let db;
let stopInventory = () => {};
let stopLogs = () => {};
if (configured) {
  const app = initializeApp(config);
  auth = getAuth(app);
  db = getFirestore(app);
  if (env.VITE_FIREBASE_EMULATORS === '1') {
    const { connectAuthEmulator } = await import('firebase/auth');
    const { connectFirestoreEmulator } = await import('firebase/firestore');
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 9095);
  }
  if (liveOwner) {
    onAuthStateChanged(auth, async user => {
      state.user = user;
      if (user) {
        state.storeId ||= sessionStorage.getItem('bbang-live-store-id') || '';
        try { await openOwnerStore(); } catch (error) { state.message = errorText(error); }
      } else {
        clearOwner();
        // Keep text already being entered while the initial auth check finishes.
        if (document.getElementById('liveLogin')) return;
      }
      renderOwner();
    });
  } else {
    onSnapshot(query(collection(db, 'stores'), where('published', '==', true)), snapshot => {
      state.stores = new Map(snapshot.docs.map(item => [item.id, item.data()]));
      refreshPublic();
    }, () => {
      for (const [id, breads] of state.publicBreads) state.publicBreads.set(id, breads.map(bread => ({ ...bread, syncError: true })));
      refreshPublic();
    });
  }
  const agent = mountAgent({ db, auth, liveOwner, demo, getOwnerState: () => state, adjustStock });
  window.BbangAgentAfterRender = agent.afterPublicRender;
  window.BbangAgentOwnerRender = agent.afterOwnerRender;
  window.BbangAgentOpenSettings = agent.openBreadSettings;
  window.BbangLiveSendInquiry = async (storeId, text) => {
    const cleanText = String(text || '').trim();
    if (!storeId || cleanText.length < 2 || cleanText.length > 120) throw new Error('매장과 문의 내용을 확인해 주세요.');
    await addDoc(collection(db, 'stores', storeId, 'customerFeedback'), {
      text: cleanText, status: 'new', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
  };
  if (liveOwner) agent.afterOwnerRender();
  else agent.afterPublicRender(demo.currentStore());
}

function clearOwner() {
  stopInventory(); stopLogs();
  state.member = null; state.store = null; state.inventory = []; state.logs = [];
}

async function openOwnerStore() {
  if (!state.user || !state.storeId) return;
  clearOwner();
  const member = await getDoc(doc(db, 'stores', state.storeId, 'members', state.user.uid));
  if (!member.exists() || !['staff', 'admin'].includes(member.data().role)) throw new Error('이 매장의 직원 권한이 없어요. 매장 관리자에게 확인해 주세요.');
  const store = await getDoc(doc(db, 'stores', state.storeId));
  if (!store.exists()) throw new Error('매장을 찾지 못했어요.');
  state.member = member.data(); state.store = store.data(); state.message = '';
  document.getElementById('backButton').href = demo.storeLink(state.storeId);
  stopInventory = onSnapshot(collection(db, 'stores', state.storeId, 'inventory'), snapshot => {
    state.inventory = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); renderOwner();
  }, error => { state.message = errorText(error); renderOwner(); });
  stopLogs = onSnapshot(collection(db, 'stores', state.storeId, 'stockLogs'), snapshot => {
    state.logs = snapshot.docs.map(item => item.data()).sort((a, b) => (b.at?.toMillis?.() || 0) - (a.at?.toMillis?.() || 0)).slice(0, 5);
    renderOwner();
  }, error => { state.message = errorText(error); renderOwner(); });
  renderOwner();
}

async function adjustStock(breadId, kind, amount, options = {}) {
  if (!state.member || !state.user) throw new Error('직원 로그인이 필요해요.');
  if (!['produce', 'sale', 'waste', 'confirm'].includes(kind)) throw new Error('지원하지 않는 동작이에요.');
  const storeId = state.storeId;
  const eventId = crypto.randomUUID();
  const inventoryRef = doc(db, 'stores', storeId, 'inventory', breadId);
  const publicRef = doc(db, 'stores', storeId, 'publicBreads', breadId);
  const logRef = doc(db, 'stores', storeId, 'stockLogs', eventId);
  await runTransaction(db, async transaction => {
    const [inventory, publicBread, existing] = await Promise.all([transaction.get(inventoryRef), transaction.get(publicRef), transaction.get(logRef)]);
    if (existing.exists()) return;
    if (!inventory.exists() || !publicBread.exists()) throw new Error('등록된 빵을 찾지 못했어요.');
    const before = inventory.data().qty;
    if (options.expectedLastEventId && inventory.data().lastEventId !== options.expectedLastEventId) throw new Error('그사이 재고가 변경됐어요. 현재 수량을 확인해 주세요.');
    if (!Number.isInteger(before) || before < 0) throw new Error('현재 수량을 확인해 주세요.');
    if (kind !== 'produce' && kind !== 'confirm' && before < amount) throw new Error('재고가 부족해요. 판매·폐기 수량을 확인해 주세요.');
    const after = kind === 'produce' ? before + amount : kind === 'confirm' ? before : before - amount;
    if (after > 10000) throw new Error('수량 한도를 넘었어요.');
    const status = after === 0 ? 'soldout' : kind === 'produce' ? 'selling' : inventory.data().status;
    const availability = status === 'selling' && after > 0 ? 'available' : status === 'soldout' ? 'soldout' : 'check';
    transaction.update(inventoryRef, { qty: after, status, updatedAt: serverTimestamp(), lastEventId: eventId });
    transaction.update(publicRef, { availability, updatedAt: serverTimestamp() });
    transaction.set(logRef, { eventId, breadId, kind, amount, beforeQty: before, afterQty: after, actorUid: state.user.uid, at: serverTimestamp(), ...(options.undoOf ? { undoOf: options.undoOf } : {}) });
  });
  return eventId;
}

function renderOwner() {
  if (!liveOwner) return;
  const panel = document.getElementById('liveOwnerPanel');
  const message = state.message ? `<p class="live-message" role="status">${escapeHtml(state.message)}</p>` : '';
  if (!configured) {
    panel.innerHTML = `<div class="panel"><h2>직원 로그인 준비 중</h2><p>Firebase 연결값을 넣으면 참여 매장 로그인과 재고 동기화가 열려요.</p>${message}<a class="secondary" href="owner.html">시연 매장 보기</a></div>`;
    window.BbangAgentOwnerRender?.();
    return;
  }
  if (!state.member) {
    panel.innerHTML = `<div class="panel live-login"><h2>직원 로그인</h2><p>매장 관리자가 등록한 계정과 매장 ID로 로그인해 주세요. 시연 PIN은 참여 매장에 사용할 수 없어요.</p>${message}<form id="liveLogin"><label>매장 ID<input name="storeId" value="${escapeHtml(state.storeId)}" required autocomplete="off"></label><label>이메일<input name="email" type="email" required autocomplete="email"></label><label>비밀번호<input name="password" type="password" required autocomplete="current-password"></label><button class="primary" type="submit" ${state.busy ? 'disabled' : ''}>${state.busy ? '확인 중…' : '로그인'}</button></form><a class="secondary" href="owner.html">시연 매장 보기</a></div>`;
    window.BbangAgentOwnerRender?.();
    return;
  }
  const breads = state.inventory.map(item => {
    const at = iso(item.updatedAt);
    return `<div class="admin-item live-bread" data-live-bread="${escapeHtml(item.id)}"><strong>${escapeHtml(item.name || item.id)} · 매대 ${Number(item.qty)}개</strong><small>마지막 확인 ${at ? new Date(at).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul' }) : '전'} · 예약용 수량은 위 ‘픽업 설정’에서 관리</small><div class="live-actions"><input type="number" min="1" max="1000" value="1" aria-label="${escapeHtml(item.name || item.id)} 변경 수량"><button type="button" data-stock-action="produce" data-bread-id="${escapeHtml(item.id)}">생산 추가</button><button type="button" data-stock-action="sale" data-bread-id="${escapeHtml(item.id)}">판매 차감</button><button type="button" data-stock-action="waste" data-bread-id="${escapeHtml(item.id)}">폐기</button><button type="button" data-stock-action="confirm" data-bread-id="${escapeHtml(item.id)}">재고 확인</button></div></div>`;
  }).join('') || '<div class="live-empty-breads"><p>등록된 빵이 없어요. 직접 등록하거나 아래 음성 도우미로 추가할 수 있어요.</p><button type="button" class="secondary" data-open-bread-settings>빵 직접 등록</button></div>';
  const logs = state.logs.map(log => `<li>${escapeHtml(log.kind)} · ${escapeHtml(log.breadId)} ${Number(log.amount)}개 · ${escapeHtml(log.actorUid?.slice(0, 8))}</li>`).join('');
  panel.innerHTML = `<div class="panel"><div class="live-owner-head"><div><h2>${escapeHtml(state.store?.name || '내 매장')} · 오늘 빵</h2><p>${state.member.role === 'admin' ? '관리자' : '직원'} 권한 · 재고는 다른 기기에 바로 반영돼요.</p></div><div class="live-owner-actions"><button type="button" class="primary" data-open-bread-settings>＋ 빵 등록</button><button id="liveLogout" type="button" class="secondary">로그아웃</button></div></div>${message}<div class="admin-list">${breads}</div><h3>최근 변경</h3><ul>${logs || '<li>아직 변경 기록이 없어요.</li>'}</ul><p class="admin-tip">현장 판매는 POS와 자동 연결되지 않아요. 판매 후 수량을 직접 차감해 주세요.</p></div>`;
  window.BbangAgentOwnerRender?.();
}
