import { readFile } from 'node:fs/promises';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc, where } from 'firebase/firestore';

const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
const env = await initializeTestEnvironment({ projectId: 'demo-bbang-map', firestore: { rules, host: '127.0.0.1', port: 9095 } });
const guest = env.unauthenticatedContext().firestore();
const staffA = env.authenticatedContext('staff-a').firestore();
const staffB = env.authenticatedContext('staff-b').firestore();
const outsider = env.authenticatedContext('outsider').firestore();

const ref = (db, store, collectionName, id) => doc(db, 'stores', store, collectionName, id);
const seed = async () => env.withSecurityRulesDisabled(async context => {
  const db = context.firestore();
  const at = Timestamp.now();
  for (const storeId of ['store-a', 'store-b']) {
    await setDoc(doc(db, 'stores', storeId), { name: storeId, address: '서울', published: true, staleMinutes: 30, nextBake: '', updatedAt: at });
    await setDoc(ref(db, storeId, 'publicBreads', 'salt'), { name: '소금빵', price: 2800, emoji: '🍞', photo: 1, availability: 'available', updatedAt: at });
    await setDoc(ref(db, storeId, 'inventory', 'salt'), { name: '소금빵', qty: 1, reservedQty: 0, securedQty: 0, status: 'selling', updatedAt: at, lastEventId: 'seed' });
  }
  await setDoc(ref(db, 'store-a', 'members', 'staff-a'), { uid: 'staff-a', role: 'staff' });
  await setDoc(ref(db, 'store-b', 'members', 'staff-b'), { uid: 'staff-b', role: 'admin' });
});

try {
  await seed();
  await assertSucceeds(getDocs(query(collection(guest, 'stores'), where('published', '==', true))));
  const publicBread = await assertSucceeds(getDoc(ref(guest, 'store-a', 'publicBreads', 'salt')));
  if ('qty' in publicBread.data()) throw new Error('Public bread leaked internal quantity');
  await assertFails(getDoc(ref(guest, 'store-a', 'inventory', 'salt')));
  await assertFails(getDoc(ref(staffB, 'store-a', 'inventory', 'salt')));
  await assertFails(getDoc(ref(outsider, 'store-a', 'members', 'staff-a')));
  await assertFails(updateDoc(ref(staffB, 'store-a', 'inventory', 'salt'), { qty: 5 }));
  await assertFails(updateDoc(ref(staffA, 'store-a', 'publicBreads', 'salt'), { availability: 'soldout', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref(staffA, 'store-a', 'inventory', 'salt'), { reservedQty: 8 }));
  await assertFails(setDoc(ref(staffA, 'store-a', 'members', 'outsider'), { uid: 'outsider', role: 'staff' }));

  const eventId = 'event-test-001';
  await assertSucceeds(runTransaction(staffA, async tx => {
    const inventoryRef = ref(staffA, 'store-a', 'inventory', 'salt');
    const publicRef = ref(staffA, 'store-a', 'publicBreads', 'salt');
    const logRef = ref(staffA, 'store-a', 'stockLogs', eventId);
    const current = await tx.get(inventoryRef);
    const existing = await tx.get(logRef);
    if (existing.exists()) return;
    tx.update(inventoryRef, { qty: 2, status: 'selling', updatedAt: serverTimestamp(), lastEventId: eventId });
    tx.update(publicRef, { availability: 'available', updatedAt: serverTimestamp() });
    tx.set(logRef, { eventId, breadId: 'salt', kind: 'produce', amount: 1, beforeQty: current.data().qty, afterQty: 2, actorUid: 'staff-a', at: serverTimestamp() });
  }));
  const changed = await assertSucceeds(getDoc(ref(staffA, 'store-a', 'inventory', 'salt')));
  if (changed.data().qty !== 2) throw new Error('Atomic stock change failed');
  await assertFails(setDoc(ref(staffA, 'store-a', 'stockLogs', eventId), { eventId, breadId: 'salt', kind: 'produce', amount: 1, beforeQty: 2, afterQty: 3, actorUid: 'staff-a', at: serverTimestamp() }));
  async function adjust(id, kind, undoOf = '') {
    return runTransaction(staffA, async tx => {
      const inventoryRef = ref(staffA, 'store-a', 'inventory', 'salt');
      const publicRef = ref(staffA, 'store-a', 'publicBreads', 'salt');
      const logRef = ref(staffA, 'store-a', 'stockLogs', id);
      const before = (await tx.get(inventoryRef)).data().qty;
      const after = before + (kind === 'produce' ? 1 : -1);
      tx.update(inventoryRef, { qty: after, status: after ? 'selling' : 'soldout', updatedAt: serverTimestamp(), lastEventId: id });
      tx.update(publicRef, { availability: after ? 'available' : 'soldout', updatedAt: serverTimestamp() });
      tx.set(logRef, { eventId: id, breadId: 'salt', kind, amount: 1, beforeQty: before, afterQty: after, actorUid: 'staff-a', at: serverTimestamp(), ...(undoOf ? { undoOf } : {}) });
    });
  }
  await assertSucceeds(adjust('event-sale-001', 'sale'));
  await assertFails(adjust('event-undo-old', 'waste', eventId));
  await assertSucceeds(adjust('event-produce-002', 'produce'));
  await assertSucceeds(adjust('event-undo-002', 'waste', 'event-produce-002'));
  if ((await getDoc(ref(staffA, 'store-a', 'inventory', 'salt'))).data().qty !== 1) throw new Error('Undo changed the wrong quantity');
  console.log('A-stage rules: public status, store isolation, atomic stock/log update passed');
} finally {
  await env.cleanup();
}
