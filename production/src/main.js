import './style.css';
import { createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc, onSnapshot, query, runTransaction, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore';
import { auth, configured, db } from './firebase.js';
import { sampleStores } from './sample.js';

const root = document.getElementById('app');
const isOwner = document.body.dataset.page === 'owner';
const params = new URLSearchParams(location.search);
const state = {
  user: null, liveStores: [], selectedId: params.get('store') || sampleStores[0].id,
  breads: [], ownerStore: null, ownerBreads: [], feedback: [], filter: 'all',
  authMode: 'login', notice: '', noticeType: '', loading: false,
  directory: [], directoryOpen: false, directoryQuery: '', directoryDistrict: '', directoryLimit: 30,
};
let stopBreads = () => {};
let stopOwnerStore = () => {};
let stopOwnerBreads = () => {};
let stopFeedback = () => {};
let ownerChildrenListening = false;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function money(value) { return `${Number(value || 0).toLocaleString('ko-KR')}원`; }
function currentStore() { return [...state.liveStores, ...sampleStores].find(x => x.id === state.selectedId) || sampleStores[0]; }
function storeBreads(store) { return store.sample ? store.breads : state.breads; }
function dateValue(value) { return value?.toDate?.() || (value ? new Date(value) : null); }
function updated(value) {
  const date = dateValue(value);
  return date && !Number.isNaN(date.getTime()) ? `마지막 확인 ${date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}` : '업데이트 확인 전';
}
function stockText(bread, store) {
  if (bread.status === 'baking') return bread.nextBake ? `${bread.nextBake} 예정` : '굽는 중';
  if (bread.status === 'closed') return '오늘 판매 종료';
  if (bread.status === 'soldout' || Number(bread.qty) <= 0) return '품절';
  return store.showExact === false ? (Number(bread.qty) <= 3 ? '얼마 안 남음' : '여유') : `${Number(bread.qty)}개 남음`;
}
function statusText(bread) {
  if (bread.status === 'baking') return '굽는 중';
  if (bread.status === 'closed') return '판매 종료';
  return bread.status === 'soldout' || Number(bread.qty) <= 0 ? '품절' : '판매 중';
}
function photoHtml(bread) {
  if (bread.photoKey) return `<img src="/api/photos?key=${encodeURIComponent(bread.photoKey)}" alt="${esc(bread.name)} 사진" loading="lazy">`;
  const positions = [['0%', '0%'], ['50%', '0%'], ['100%', '0%'], ['0%', '100%'], ['50%', '100%'], ['100%', '100%']];
  const [x, y] = positions[Number(bread.photo) || 0] || positions[0];
  return `<div class="sheet" role="img" aria-label="${esc(bread.name)} 예시 사진" style="--x:${x};--y:${y}"></div>`;
}
function note(message, type = '') { state.notice = message; state.noticeType = type; render(); }
function errorMessage(error) {
  const code = error?.code || '';
  if (code.includes('email-already-in-use')) return '이미 가입된 이메일이에요.';
  if (code.includes('invalid-email')) return '이메일 주소를 확인해 주세요.';
  if (code.includes('weak-password')) return '비밀번호를 6자 이상 입력해 주세요.';
  if (code.includes('invalid-credential') || code.includes('wrong-password')) return '이메일 또는 비밀번호를 확인해 주세요.';
  if (code.includes('permission-denied')) return '이 매장을 변경할 권한이 없어요.';
  return error?.message || '요청을 처리하지 못했어요. 다시 시도해 주세요.';
}

function header() {
  return `<header class="site-header"><div class="shell header-inner"><a class="brand" href="/"><img src="/assets/brand-pin.png" alt=""><span>빵지도</span></a><nav class="nav" aria-label="주요 메뉴"><a href="/">손님 화면</a><a class="dark" href="/owner.html">점주 화면</a>${state.user ? '<button type="button" data-action="logout">로그아웃</button>' : ''}</nav></div></header>`;
}
function footer() {
  return `<section class="inquiry-card"><div><h3>입점 문의</h3><p>동네 빵집의 오늘 나온 빵을 함께 알려주세요.</p></div><a href="https://pf.kakao.com/_xhxihxmX" target="_blank" rel="noopener noreferrer">카카오 채널 방문하기 ↗</a></section><footer class="footer"><div class="shell">© 빵지도 · 샘플 매장의 메뉴·가격·재고는 시연용 예시입니다.</div></footer>`;
}
function noticeHtml() { return state.notice ? `<div class="notice ${esc(state.noticeType)}" role="status">${esc(state.notice)}</div>` : ''; }
function authForm(owner = false) {
  const signup = state.authMode === 'signup';
  return `<div class="auth-card" id="account"><h2>${owner ? '점주 계정' : '고객 계정'}</h2><p>${owner ? '이메일로 가입하면 본인 매장만 관리할 수 있어요.' : '빵은 로그인 없이 볼 수 있어요. 의견을 남기려면 가입해 주세요.'}</p><div class="tabs"><button type="button" data-auth-mode="login" class="${signup ? '' : 'active'}">로그인</button><button type="button" data-auth-mode="signup" class="${signup ? 'active' : ''}">회원가입</button></div><form data-form="auth"><div class="field"><label for="email">이메일</label><input id="email" name="email" type="email" autocomplete="email" required></div><div class="field"><label for="password">비밀번호</label><input id="password" name="password" type="password" minlength="6" autocomplete="${signup ? 'new-password' : 'current-password'}" required></div>${owner && signup ? '<div class="field"><label for="shopName">매장 이름</label><input id="shopName" name="shopName" maxlength="32" placeholder="예: 우리 동네 빵집" required></div>' : ''}<button class="primary" type="submit" ${!configured || state.loading ? 'disabled' : ''}>${state.loading ? '처리 중…' : signup ? '가입하고 시작하기' : '로그인'}</button></form>${!configured ? '<p class="notice">Firebase 연결 전입니다. 샘플 매장은 손님 화면에서 볼 수 있어요.</p>' : ''}</div>`;
}
function customerPage() {
  const store = currentStore();
  const breads = storeBreads(store);
  const shown = breads.filter(b => state.filter === 'all' || (state.filter === 'available' ? (b.status === 'selling' && Number(b.qty) > 0) : (b.status === 'soldout' || Number(b.qty) <= 0)));
  const stores = [...state.liveStores, ...sampleStores];
  const storeCards = stores.map(s => `<button class="store-card ${s.id === store.id ? 'active' : ''}" type="button" data-store="${esc(s.id)}"><span class="tag">${s.sample ? '시연용 샘플' : '참여 매장'}</span><h3>${esc(s.name)}</h3><p>${esc(s.address)} · ${esc(s.hours || '')}</p><span class="count">${s.sample ? `${s.breads.length}종 빵 예시` : '오늘의 빵 보기 →'}</span></button>`).join('');
  const cards = shown.length ? shown.map(b => { const status = statusText(b); return `<article class="bread-card"><div class="bread-image">${photoHtml(b)}<span class="state-label ${status === '품절' || status === '판매 종료' ? 'sold' : status === '굽는 중' ? 'baking' : ''}">${status}</span></div><div class="bread-body"><h4>${esc(b.name)}</h4><div class="row"><span>${money(b.price)}</span><span>${esc(stockText(b, store))}</span></div>${b.nextBake ? `<small>다음 생산 ${esc(b.nextBake)}</small>` : ''}<small>${store.sample ? '시연용 정보' : updated(b.qtyUpdatedAt)}</small></div></article>`; }).join('') : '<div class="empty">해당하는 빵이 아직 없어요.</div>';
  return `${header()}<main class="shell page-main"><section class="hero"><div class="hero-copy"><span class="eyebrow">BBANG JIDO</span><h1>오늘 그 빵,<br>가기 전에 확인하세요.</h1><p>동네 빵집의 빵·가격·재고를 한눈에 살펴보세요.</p></div><div class="hero-art"><img src="/assets/hero-basket.webp" alt="갓 구운 빵이 담긴 바구니"></div></section>${noticeHtml()}<div class="section-title"><div><h2>제과점 찾아보기</h2><p>서울의 제과점 참고 목록과 참여 매장을 살펴보세요.</p></div><span class="badge">서울부터 시작해요</span></div>${directoryHtml()}<div class="section-title"><div><h2>참여 매장과 샘플 3곳</h2><p>샘플 메뉴·가격·재고는 시연용 예시예요.</p></div></div><div class="store-grid">${storeCards}</div><div class="section-title"><div><h2>오늘 나온 빵</h2><p>가격과 마지막 재고 확인 시간을 보고 골라보세요.</p></div><span class="badge">${breads.filter(b => b.status === 'selling' && Number(b.qty) > 0).length}종 판매 중</span></div><section class="store-panel"><div class="store-top"><div><h3>${esc(store.name)}</h3><p>${esc(store.address)} · ${esc(store.hours || '')}</p></div><a href="https://map.naver.com/p/search/${encodeURIComponent(store.address)}" target="_blank" rel="noopener noreferrer">네이버 지도에서 보기 ↗</a></div><div class="store-meta"><strong>${store.sample ? '시연용 샘플' : '점주가 직접 등록한 매장'}</strong><span>${store.sample ? '실제 판매 정보가 아닙니다.' : updated(store.updatedAt)}</span></div><div class="filters"><button type="button" class="${state.filter === 'all' ? 'active' : ''}" data-filter="all">전체</button><button type="button" class="${state.filter === 'available' ? 'active' : ''}" data-filter="available">남은 빵</button><button type="button" class="${state.filter === 'sold' ? 'active' : ''}" data-filter="sold">품절</button></div><div class="bread-grid">${cards}</div></section>${feedbackCard(store)}${footer()}</main>`;
}
function directoryResults() {
  const queryText = state.directoryQuery.toLocaleLowerCase('ko-KR');
  return state.directory.filter(shop => (!state.directoryDistrict || shop.district === state.directoryDistrict)
    && (!queryText || `${shop.name} ${shop.address}`.toLocaleLowerCase('ko-KR').includes(queryText)));
}
function directoryListHtml() {
  if (!state.directory.length) return '<p class="muted">목록을 불러오는 중이에요.</p>';
  const shops = directoryResults();
  return `<p class="muted">${shops.length.toLocaleString('ko-KR')}곳 · 메뉴·가격·재고 정보는 포함되지 않아요.</p><div class="directory-list">${shops.slice(0, state.directoryLimit).map(shop => `<div class="directory-item"><div><strong>${esc(shop.name)}</strong><small>${esc(shop.address)}</small></div><a href="https://map.naver.com/p/search/${encodeURIComponent(shop.address)}" target="_blank" rel="noopener noreferrer">지도 검색 ↗</a></div>`).join('') || '<p class="muted">검색 결과가 없어요.</p>'}</div>${shops.length > state.directoryLimit ? '<button class="secondary" type="button" data-action="directory-more">더 보기</button>' : ''}`;
}
function directoryHtml() {
  const districts = [...new Set(state.directory.map(shop => shop.district))].sort((a, b) => a.localeCompare(b, 'ko-KR'));
  return `<details class="directory" ${state.directoryOpen ? 'open' : ''}><summary>서울 제과점 인허가 참고 목록 <small>체인점 포함 · 입점 매장 아님</small></summary><div class="directory-content"><p>서울시 인허가 자료의 영업 상태 스냅샷이에요. 현재 영업·판매 여부는 방문 전 확인해 주세요. <a href="https://data.seoul.go.kr/dataList/OA-16084/S/1/datasetView.do" target="_blank" rel="noopener noreferrer">자료 출처 ↗</a></p><div class="directory-controls"><input id="directoryQuery" type="search" placeholder="빵집 이름·주소 검색" value="${esc(state.directoryQuery)}" aria-label="빵집 이름 또는 주소 검색"><select id="directoryDistrict" aria-label="자치구 선택"><option value="">서울 전체</option>${districts.map(d => `<option value="${esc(d)}" ${state.directoryDistrict === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div><div id="directoryResults">${directoryListHtml()}</div></div></details>`;
}
function feedbackCard(store) {
  if (store.sample) return `<section class="feedback-card"><div><h3>찾는 빵이 있었나요?</h3><p>시연용 매장은 의견을 받지 않아요. 참여 매장을 선택해 주세요.</p></div></section>${!state.user ? authForm(false) : ''}`;
  if (!state.user) return `<section class="feedback-card"><div><h3>찾는 빵이 있었나요?</h3><p>고객 의견은 로그인 후 남길 수 있어요.</p></div><a class="secondary" href="#account">로그인·가입하기</a></section>${authForm(false)}`;
  return `<section class="feedback-card"><div><h3>찾는 빵이 있었나요?</h3><p>점주에게 필요한 빵을 알려주세요.</p></div><form data-form="feedback"><input name="text" maxlength="120" placeholder="예: 치아바타도 있으면 좋겠어요" aria-label="고객 의견" required><button type="submit">의견 보내기</button></form></section>`;
}

function ownerPage() {
  if (!configured || !state.user) return `${header()}<main class="shell page-main"><div class="owner-heading"><span class="eyebrow">STORE DASHBOARD</span><h1>점주 관리</h1><p>매장과 빵 정보를 직접 등록하고 갱신하세요.</p></div>${noticeHtml()}${authForm(true)}${footer()}</main>`;
  if (!state.ownerStore) return `${header()}<main class="shell page-main"><div class="owner-heading"><h1>매장 등록</h1><p>계정은 준비됐어요. 매장 정보를 입력해 주세요.</p></div>${noticeHtml()}<div class="auth-card"><form data-form="create-store"><div class="field"><label for="newStoreName">매장 이름</label><input id="newStoreName" name="name" maxlength="32" required></div><div class="field"><label for="newStoreAddress">주소</label><input id="newStoreAddress" name="address" maxlength="80" required></div><div class="field"><label for="newStoreHours">영업시간</label><input id="newStoreHours" name="hours" maxlength="60" placeholder="예: 매일 09:00–18:00" required></div><button class="primary" type="submit">매장 등록</button></form></div>${footer()}</main>`;
  const store = state.ownerStore;
  const breads = state.ownerBreads.map(b => `<div class="bread-admin" data-bread-id="${esc(b.id)}"><div class="bread-admin-head"><div><strong>${esc(b.name)} · ${money(b.price)}</strong><br><small>${esc(statusText(b))} · 현재 ${Number(b.qty)}개 · ${updated(b.qtyUpdatedAt)}</small></div><button class="secondary" data-action="edit-bread" data-id="${esc(b.id)}">수정</button></div><div class="actions"><button class="secondary" data-action="produce" data-id="${esc(b.id)}">+1 생산</button><button class="secondary" data-action="sale" data-id="${esc(b.id)}">−1 판매</button><button class="secondary" data-action="baking" data-id="${esc(b.id)}">굽는 중</button><button class="secondary" data-action="soldout" data-id="${esc(b.id)}">품절</button><button class="secondary" data-action="confirm" data-id="${esc(b.id)}">재고 확인</button><button class="secondary" data-action="delete-bread" data-id="${esc(b.id)}">삭제</button></div></div>`).join('') || '<p class="muted">등록된 빵이 없어요. 첫 빵을 등록해 주세요.</p>';
  return `${header()}<main class="shell page-main"><div class="owner-heading"><span class="eyebrow">STORE DASHBOARD</span><h1>${esc(store.name)}</h1><p>빵이 나왔거나 품절되면 아래 버튼으로 바로 알려주세요.</p></div>${noticeHtml()}<div class="owner-grid"><section class="panel"><h2>내 매장 정보</h2><form data-form="store"><div class="field"><label for="storeName">매장 이름</label><input id="storeName" name="name" maxlength="32" value="${esc(store.name)}" required></div><div class="field"><label for="storeAddress">주소</label><input id="storeAddress" name="address" maxlength="80" value="${esc(store.address)}" required></div><div class="field"><label for="storeHours">영업시간</label><input id="storeHours" name="hours" maxlength="60" value="${esc(store.hours || '')}" required></div><div class="field"><span class="field-title">손님 화면 재고 표시</span><div class="radio-row"><label><input type="radio" name="showExact" value="true" ${store.showExact !== false ? 'checked' : ''}>정확한 수량</label><label><input type="radio" name="showExact" value="false" ${store.showExact === false ? 'checked' : ''}>여유·얼마 안 남음</label></div></div><button class="primary" type="submit">매장 정보 저장</button></form><hr class="divider"><h3>매장 페이지 공유</h3><p class="muted">손님이 바로 이 매장의 빵을 볼 수 있어요.</p><button class="secondary" type="button" data-action="copy-link">매장 링크 복사</button><p class="owner-meta">${updated(store.updatedAt)}</p></section><section class="panel"><h2>빵과 재고</h2>${breads}<hr class="divider"><h3>새 빵 등록</h3><form data-form="bread"><div class="field"><label for="breadName">빵 이름</label><input id="breadName" name="name" maxlength="24" placeholder="예: 바게트" required></div><div class="field"><label for="breadPrice">가격 (원)</label><input id="breadPrice" name="price" type="number" min="0" max="1000000" step="100" required></div><div class="field"><label for="breadQty">현재 수량</label><input id="breadQty" name="qty" type="number" min="0" max="10000" step="1" required></div><div class="field"><label for="breadNextBake">다음 나오는 시간</label><input id="breadNextBake" name="nextBake" type="time"></div><div class="field"><label for="breadPhoto">빵 사진 (선택)</label><input id="breadPhoto" name="photo" type="file" accept="image/jpeg,image/png,image/webp"><img class="photo-preview" id="photoPreview" alt="등록할 빵 사진 미리보기" hidden><small class="photo-note">JPG·PNG·WebP, 원본 15MB 이하. 사진 전체가 보이게 줄여 올려요. Cloudflare R2 연결이 필요해요.</small></div><button class="primary" type="submit" ${state.loading ? 'disabled' : ''}>${state.loading ? '등록 중…' : '빵 등록'}</button></form><hr class="divider"><h3>받은 의견</h3><div class="stack">${state.feedback.length ? state.feedback.map(f => `<div class="bread-admin"><strong>${esc(f.text)}</strong><br><small>${updated(f.createdAt)}</small></div>`).join('') : '<p class="muted">아직 받은 의견이 없어요.</p>'}</div></section></div>${footer()}</main>`;
}
function render() { root.innerHTML = isOwner ? ownerPage() : customerPage(); }

function subscribeSelectedStore() {
  stopBreads();
  state.breads = [];
  const store = currentStore();
  if (store.sample || !configured) { render(); return; }
  stopBreads = onSnapshot(collection(db, 'stores', store.id, 'breads'), snapshot => {
    state.breads = snapshot.docs.map(x => ({ id: x.id, ...x.data() })); render();
  }, error => note(errorMessage(error), 'error'));
  render();
}
function subscribeOwner(user) {
  stopOwnerStore(); stopOwnerBreads(); stopFeedback();
  ownerChildrenListening = false;
  state.ownerStore = null; state.ownerBreads = []; state.feedback = [];
  if (!user) { render(); return; }
  stopOwnerStore = onSnapshot(doc(db, 'stores', user.uid), snapshot => {
    state.ownerStore = snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
    render();
    if (snapshot.exists() && !ownerChildrenListening) {
      ownerChildrenListening = true;
      stopOwnerBreads = onSnapshot(collection(db, 'stores', user.uid, 'breads'), data => {
        state.ownerBreads = data.docs.map(x => ({ id: x.id, ...x.data() })); render();
      }, error => note(errorMessage(error), 'error'));
      stopFeedback = onSnapshot(collection(db, 'stores', user.uid, 'feedback'), data => {
        state.feedback = data.docs.map(x => ({ id: x.id, ...x.data() })).sort((a, b) => (dateValue(b.createdAt)?.getTime() || 0) - (dateValue(a.createdAt)?.getTime() || 0)).slice(0, 10); render();
      }, error => note(errorMessage(error), 'error'));
    }
  }, error => note(errorMessage(error), 'error'));
}

render();
if (configured) {
  onAuthStateChanged(auth, user => {
    state.user = user;
    if (isOwner) subscribeOwner(user);
    else render();
  });
  if (!isOwner) {
    onSnapshot(query(collection(db, 'stores'), where('published', '==', true)), snapshot => {
      state.liveStores = snapshot.docs.map(x => ({ id: x.id, ...x.data(), sample: false }));
      subscribeSelectedStore();
    }, error => note(errorMessage(error), 'error'));
  }
}

root.addEventListener('click', async event => {
  const mode = event.target.closest('[data-auth-mode]');
  if (mode) { state.authMode = mode.dataset.authMode; state.notice = ''; render(); return; }
  const storeButton = event.target.closest('[data-store]');
  if (storeButton) {
    state.selectedId = storeButton.dataset.store;
    state.filter = 'all';
    history.replaceState(null, '', `/?store=${encodeURIComponent(state.selectedId)}`);
    subscribeSelectedStore();
    document.querySelector('.store-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const filter = event.target.closest('[data-filter]');
  if (filter) { state.filter = filter.dataset.filter; render(); return; }
  const action = event.target.closest('[data-action]');
  if (!action) return;
  try {
    if (action.dataset.action === 'logout') { await signOut(auth); note('로그아웃했어요.', 'success'); return; }
    if (action.dataset.action === 'copy-link') {
      await navigator.clipboard.writeText(`${location.origin}/?store=${encodeURIComponent(state.user.uid)}`);
      note('매장 링크를 복사했어요.', 'success'); return;
    }
    if (action.dataset.action === 'directory-more') {
      state.directoryLimit += 30;
      const target = root.querySelector('#directoryResults');
      if (target) target.innerHTML = directoryListHtml();
      return;
    }
    if (!state.user || !state.ownerStore) return;
    const breadId = action.dataset.id;
    const breadRef = breadId ? doc(db, 'stores', state.user.uid, 'breads', breadId) : null;
    const kind = action.dataset.action;
    if (kind === 'delete-bread') {
      if (!confirm('이 빵을 삭제할까요?')) return;
      await deleteDoc(breadRef); note('빵을 삭제했어요.', 'success'); return;
    }
    if (kind === 'edit-bread') {
      const old = state.ownerBreads.find(b => b.id === breadId);
      const name = prompt('빵 이름', old.name); if (name === null) return;
      const price = prompt('가격 (원)', old.price); if (price === null) return;
      if (!name.trim() || !Number.isFinite(Number(price)) || Number(price) < 0) throw new Error('이름과 가격을 확인해 주세요.');
      await updateDoc(breadRef, { name: name.trim().slice(0, 24), price: Number(price), updatedAt: serverTimestamp() });
      note('빵 정보를 수정했어요.', 'success'); return;
    }
    if (kind === 'confirm') { await updateDoc(breadRef, { qtyUpdatedAt: serverTimestamp() }); note('재고 확인 시간을 갱신했어요.', 'success'); return; }
    if (kind === 'baking' || kind === 'soldout') {
      await updateDoc(breadRef, { status: kind, ...(kind === 'soldout' ? { qty: 0 } : {}), qtyUpdatedAt: serverTimestamp() });
      note(kind === 'baking' ? '굽는 중으로 표시했어요.' : '품절로 표시했어요.', 'success'); return;
    }
    if (kind === 'produce' || kind === 'sale') {
      await runTransaction(db, async transaction => {
        const snap = await transaction.get(breadRef);
        if (!snap.exists()) throw new Error('빵을 찾지 못했어요.');
        const qty = Number(snap.data().qty) || 0;
        if (kind === 'sale' && qty < 1) throw new Error('차감할 재고가 없어요.');
        const next = kind === 'produce' ? qty + 1 : qty - 1;
        transaction.update(breadRef, { qty: next, status: next > 0 ? 'selling' : 'soldout', qtyUpdatedAt: serverTimestamp() });
      });
      note(kind === 'produce' ? '생산 1개를 반영했어요.' : '판매 1개를 반영했어요.', 'success');
    }
  } catch (error) { note(errorMessage(error), 'error'); }
});

root.addEventListener('toggle', async event => {
  if (!event.target.matches('.directory')) return;
  state.directoryOpen = event.target.open;
  if (state.directoryOpen && !state.directory.length) {
    try {
      const response = await fetch('/seoul-bakeries.json');
      if (!response.ok) throw new Error('목록을 불러오지 못했어요.');
      state.directory = (await response.json()).shops || [];
      render();
    } catch (error) { note(errorMessage(error), 'error'); }
  }
}, true);
root.addEventListener('input', event => {
  if (event.target.id !== 'directoryQuery') return;
  state.directoryQuery = event.target.value;
  state.directoryLimit = 30;
  const target = root.querySelector('#directoryResults');
  if (target) target.innerHTML = directoryListHtml();
});
root.addEventListener('change', event => {
  if (event.target.id !== 'directoryDistrict') return;
  state.directoryDistrict = event.target.value;
  state.directoryLimit = 30;
  const target = root.querySelector('#directoryResults');
  if (target) target.innerHTML = directoryListHtml();
});

root.addEventListener('submit', async event => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const values = new FormData(form);
  const kind = form.dataset.form;
  state.loading = true;
  try {
    if (kind === 'auth') {
      const email = String(values.get('email') || '').trim();
      const password = String(values.get('password') || '');
      if (state.authMode === 'signup') {
        const result = await createUserWithEmailAndPassword(auth, email, password);
        if (isOwner) {
          const name = String(values.get('shopName') || '').trim();
          if (name) await setDoc(doc(db, 'stores', result.user.uid), { ownerUid: result.user.uid, name, address: '', hours: '', showExact: true, published: false, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        }
        note('가입했어요. 환영합니다!', 'success');
      } else {
        await signInWithEmailAndPassword(auth, email, password);
        note('로그인했어요.', 'success');
      }
    } else if (kind === 'create-store') {
      await setDoc(doc(db, 'stores', state.user.uid), { ownerUid: state.user.uid, name: String(values.get('name')).trim(), address: String(values.get('address')).trim(), hours: String(values.get('hours')).trim(), showExact: true, published: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      note('매장을 등록했어요.', 'success');
    } else if (kind === 'store') {
      const name = String(values.get('name') || '').trim();
      const address = String(values.get('address') || '').trim();
      const hours = String(values.get('hours') || '').trim();
      if (!name || !address || !hours) throw new Error('매장 이름·주소·영업시간을 입력해 주세요.');
      await updateDoc(doc(db, 'stores', state.user.uid), { name, address, hours, showExact: values.get('showExact') === 'true', published: true, updatedAt: serverTimestamp() });
      note('매장 정보가 저장됐어요.', 'success');
    } else if (kind === 'bread') {
      const name = String(values.get('name') || '').trim();
      const price = Number(values.get('price'));
      const qty = Number(values.get('qty'));
      if (!name || !Number.isFinite(price) || price < 0 || !Number.isInteger(qty) || qty < 0) throw new Error('빵 이름·가격·수량을 확인해 주세요.');
      const file = values.get('photo');
      const photoKey = file instanceof File && file.size ? await uploadPhoto(file) : '';
      await addDoc(collection(db, 'stores', state.user.uid, 'breads'), { name, price, qty, status: qty ? 'selling' : 'soldout', nextBake: String(values.get('nextBake') || ''), ...(photoKey ? { photoKey } : {}), qtyUpdatedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      form.reset(); note('빵이 등록됐어요. 손님 화면에도 반영됩니다.', 'success');
    } else if (kind === 'feedback') {
      if (!state.user) throw new Error('로그인 후 의견을 남겨주세요.');
      const text = String(values.get('text') || '').trim();
      if (!text || text.length > 120) throw new Error('의견을 120자 이내로 적어 주세요.');
      await addDoc(collection(db, 'stores', state.selectedId, 'feedback'), { text, authorUid: state.user.uid, createdAt: serverTimestamp() });
      form.reset(); note('의견을 보냈어요.', 'success');
    }
  } catch (error) { note(errorMessage(error), 'error'); }
  finally { state.loading = false; render(); }
});

let previewUrl = '';
root.addEventListener('change', event => {
  if (event.target.id !== 'breadPhoto') return;
  const preview = root.querySelector('#photoPreview');
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = '';
  const file = event.target.files?.[0];
  if (!file) { preview.hidden = true; preview.removeAttribute('src'); return; }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) {
    event.target.value = ''; preview.hidden = true; note('JPG·PNG·WebP 사진을 15MB 이하로 선택해 주세요.', 'error'); return;
  }
  previewUrl = URL.createObjectURL(file);
  preview.src = previewUrl;
  preview.hidden = false;
});

async function uploadPhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) throw new Error('JPG·PNG·WebP 사진을 15MB 이하로 선택해 주세요.');
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 960 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .78));
  if (!blob || blob.size > 2 * 1024 * 1024) throw new Error('사진이 너무 커요. 다른 사진을 선택해 주세요.');
  const token = await state.user.getIdToken();
  const response = await fetch('/api/photos', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' }, body: blob });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || '사진을 올리지 못했어요. 사진 저장소 연결을 확인해 주세요.');
  return result.key;
}
