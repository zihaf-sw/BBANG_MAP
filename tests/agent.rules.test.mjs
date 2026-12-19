import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { AUTO_MESSAGE, kstDay } from '../agent-domain.js';

const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
const env = await initializeTestEnvironment({ projectId: 'demo-bbang-map', firestore: { rules, host: '127.0.0.1', port: 9095 } });
const guest = env.unauthenticatedContext().firestore();
const staff = env.authenticatedContext('staff-a').firestore();
const other = env.authenticatedContext('staff-b').firestore();
const admin = env.authenticatedContext('admin-a').firestore();
const path = (db, collectionName, id) => doc(db, 'stores', 'store-a', collectionName, id);
const token = 'a'.repeat(43);
const token2 = 'b'.repeat(43);
const token3 = 'c'.repeat(43);
const pickupAt = Timestamp.fromDate(new Date(Date.now() + 2 * 60 * 60 * 1000));
const cutoffAt = Timestamp.fromDate(new Date(Date.now() + 60 * 60 * 1000));
const dayId = kstDay(pickupAt.toDate());

async function seed() {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const now = Timestamp.now();
    for (const id of ['store-a', 'store-b']) await setDoc(doc(db, 'stores', id), { name: id, address: '서울', published: true, staleMinutes: 30, nextBake: '', updatedAt: now });
    await setDoc(path(db, 'members', 'staff-a'), { uid: 'staff-a', role: 'staff' });
    await setDoc(path(db, 'members', 'admin-a'), { uid: 'admin-a', role: 'admin' });
    await setDoc(doc(db, 'stores', 'store-b', 'members', 'staff-b'), { uid: 'staff-b', role: 'staff' });
    await setDoc(path(db, 'publicBreads', 'salt'), { name: '소금빵', price: 2800, emoji: '🍞', photo: 1, availability: 'available', updatedAt: now });
    await setDoc(path(db, 'reservationDays', dayId), { enabled: true, breadId: 'salt', maxRequests: 2, maxPerRequest: 1, requestCount: 0, lastReservationId: '', updatedAt: now });
    await setDoc(path(db, 'reservationSlots', 'slot-a1'), { dayId, breadId: 'salt', pickupAt, cutoffAt, enabled: true, label: '오늘 픽업', updatedAt: now });
    await setDoc(path(db, 'reservationPools', 'salt'), { availableQty: 1, securedQty: 0, lastReservationId: '', updatedAt: now });
  });
}

async function reserve(id, quantity = 1) {
  const dayRef = path(guest, 'reservationDays', dayId);
  const reservationRef = path(guest, 'reservations', id);
  return runTransaction(guest, async tx => {
    const day = await tx.get(dayRef);
    tx.update(dayRef, { requestCount: day.data().requestCount + 1, lastReservationId: id, updatedAt: serverTimestamp() });
    tx.set(reservationRef, {
      breadId: 'salt', breadName: '소금빵', unitPrice: 2800, quantity, pickupAt, slotId: 'slot-a1', dayId,
      nickname: '시연 손님', status: 'pending', reason: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      accessActive: true, needsReply: false, restoreOnClose: false, lastMessageId: 'received',
      events: {},
      messages: { received: { sender: 'auto', text: AUTO_MESSAGE.received, at: serverTimestamp(), eventKey: 'received', category: '' } },
    });
  });
}

async function changeStatus(id, status, reason = '', restoreOnClose = false) {
  const reservationRef = path(staff, 'reservations', id);
  const poolRef = path(staff, 'reservationPools', 'salt');
  return runTransaction(staff, async tx => {
    const [reservation, pool] = await Promise.all([tx.get(reservationRef), tx.get(poolRef)]);
    const current = reservation.data();
    if (status === 'confirmed' && pool.data().availableQty < current.quantity) throw new Error('예약용 수량 부족');
    if (['confirmed', 'picked_up', 'cancelled', 'no_show'].includes(status) && (status === 'confirmed' || current.status === 'confirmed')) {
      tx.update(poolRef, {
        availableQty: pool.data().availableQty - (status === 'confirmed' ? current.quantity : 0) + (restoreOnClose ? current.quantity : 0),
        securedQty: pool.data().securedQty + (status === 'confirmed' ? current.quantity : -current.quantity),
        lastReservationId: id, updatedAt: serverTimestamp(),
      });
    }
    const key = `status_${status}`;
    tx.update(reservationRef, {
      status, reason, restoreOnClose, updatedAt: serverTimestamp(), lastMessageId: key,
      events: { ...current.events, [key]: { actorUid: 'staff-a', from: current.status, to: status, at: serverTimestamp() } },
      messages: { ...current.messages, [key]: { sender: 'auto', text: AUTO_MESSAGE[status], at: serverTimestamp(), eventKey: key, category: '' } },
    });
  });
}

try {
  await seed();
  const newBreadId = 'baguette';
  const initialBread = { name: '바게트', qty: 0, reservedQty: 0, securedQty: 0, status: 'soldout', lastEventId: 'seed', updatedAt: serverTimestamp() };
  const publicNewBread = { name: '바게트', price: 3800, emoji: '🥖', photo: 2, availability: 'soldout', updatedAt: serverTimestamp(), photoData: 'data:image/jpeg;base64,AAAA' };
  await assertFails(setDoc(path(guest, 'inventory', newBreadId), initialBread));
  await assertSucceeds(runTransaction(admin, async tx => {
    tx.set(path(admin, 'inventory', newBreadId), initialBread);
    tx.set(path(admin, 'publicBreads', newBreadId), publicNewBread);
  }));
  assert.equal((await getDoc(path(guest, 'publicBreads', newBreadId))).data().price, 3800);
  await assertFails(runTransaction(admin, async tx => {
    tx.set(path(admin, 'inventory', 'bad-photo'), { ...initialBread, name: '사진 오류' });
    tx.set(path(admin, 'publicBreads', 'bad-photo'), { ...publicNewBread, name: '사진 오류', photoData: 'javascript:alert(1)' });
  }));
  await assertSucceeds(getDocs(collection(guest, 'stores', 'store-a', 'reservationSlots')));
  await assertFails(getDocs(collection(guest, 'stores', 'store-a', 'reservations')));
  await assertSucceeds(reserve(token));
  const created = await assertSucceeds(getDoc(path(guest, 'reservations', token)));
  assert.equal(created.data().status, 'pending');
  assert.deepEqual(Object.keys(created.data().messages), ['received']);
  await assertFails(reserve(token));
  assert.equal((await getDoc(path(guest, 'reservationDays', dayId))).data().requestCount, 1, 'retry cannot add a second request');
  await assertFails(getDocs(collection(other, 'stores', 'store-a', 'reservations')));
  await assertFails(getDoc(path(guest, 'reservations', 'not-a-real-token')));
  await assertFails(reserve(token3, 2));
  await assertSucceeds(reserve(token2));
  await assertFails(reserve(token3));
  await assertFails(changeStatus(token2, 'expired'));

  const two = await Promise.allSettled([changeStatus(token, 'confirmed'), changeStatus(token2, 'confirmed')]);
  assert.equal(two.filter(result => result.status === 'fulfilled').length, 1, 'only one confirmation can use the last reservation bread');
  const confirmedId = (await getDoc(path(staff, 'reservations', token))).data().status === 'confirmed' ? token : token2;
  const unconfirmedId = confirmedId === token ? token2 : token;
  assert.equal((await getDoc(path(staff, 'reservations', unconfirmedId))).data().messages.status_confirmed, undefined, 'failed confirmation sends no announcement');
  const pool = await getDoc(path(staff, 'reservationPools', 'salt'));
  assert.equal(pool.data().availableQty, 0);
  assert.equal(pool.data().securedQty, 1);
  await assert.rejects(changeStatus(confirmedId, 'confirmed'));
  await assertSucceeds(changeStatus(confirmedId, 'picked_up'));
  const afterPickup = await getDoc(path(staff, 'reservationPools', 'salt'));
  assert.equal(afterPickup.data().availableQty, 0, 'pickup does not deduct available stock again');
  assert.equal(afterPickup.data().securedQty, 0);

  const otherId = confirmedId === token ? token2 : token;
  await assertSucceeds(updateDoc(path(guest, 'reservations', otherId), {
    updatedAt: serverTimestamp(), lastMessageId: 'customer_001', needsReply: true,
    messages: { ...(await getDoc(path(guest, 'reservations', otherId))).data().messages, customer_001: { sender: 'customer', text: '알레르기 성분이 있나요?', at: serverTimestamp(), eventKey: 'customer_001', category: '성분·알레르기 확인 필요' } },
  }));
  await assertFails(updateDoc(path(other, 'reservations', otherId), { status: 'confirmed' }));
  await assertFails(updateDoc(path(guest, 'reservations', otherId), { needsReply: false }));
  const beforeReply = (await getDoc(path(staff, 'reservations', otherId))).data();
  await assertSucceeds(updateDoc(path(staff, 'reservations', otherId), {
    updatedAt: serverTimestamp(), lastMessageId: 'staff_001', needsReply: false,
    messages: { ...beforeReply.messages, staff_001: { sender: 'staff', text: '성분은 매장에 확인해 주세요.', at: serverTimestamp(), eventKey: 'staff_001', category: '' } },
  }));
  assert.equal((await getDoc(path(guest, 'reservations', otherId))).data().needsReply, false);
  await assertFails(updateDoc(path(admin, 'reservationPools', 'salt'), { securedQty: 100, updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(path(admin, 'reservations', otherId), { accessActive: false, updatedAt: serverTimestamp() }));
  await assertFails(getDoc(path(guest, 'reservations', otherId)));
  await env.withSecurityRulesDisabled(async context => {
    await updateDoc(path(context.firestore(), 'reservations', otherId), { pickupAt: Timestamp.fromDate(new Date(Date.now() - 60_000)) });
  });
  await assertSucceeds(changeStatus(otherId, 'expired'));

  await assertSucceeds(setDoc(path(admin, 'materials', 'butter'), { name: '버터', unit: 'kg', vendors: '가상 거래처', active: true, updatedAt: serverTimestamp() }));
  await assertFails(getDoc(path(staff, 'materials', 'butter')));
  await assertSucceeds(setDoc(path(admin, 'orderDrafts', 'draft-1'), { materialId: 'butter', materialName: '버터', unit: 'kg', quantity: 5, vendor: '가상 거래처', desiredDate: '', note: '', status: 'draft', createdBy: 'admin-a', createdAt: serverTimestamp(), sentRecordedAt: null }));
  await assertFails(getDoc(path(guest, 'orderDrafts', 'draft-1')));
  console.log('B/C rules: capped requests, private reservations, one-stock confirmation, messages, and draft-only orders passed');
} finally {
  await env.cleanup();
}
