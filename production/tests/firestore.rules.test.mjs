import { readFile } from 'node:fs/promises';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';

const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
const env = await initializeTestEnvironment({
  projectId: 'demo-bbangjido',
  firestore: { rules, host: '127.0.0.1', port: 9095 },
});

const owner = env.authenticatedContext('owner1').firestore();
const other = env.authenticatedContext('other1').firestore();
const guest = env.unauthenticatedContext().firestore();

try {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, 'stores', 'owner1'), {
      ownerUid: 'owner1', name: '테스트 빵집', address: '서울', hours: '09:00–18:00',
      showExact: true, published: true,
    });
    await setDoc(doc(db, 'stores', 'draft1'), {
      ownerUid: 'draft1', name: '비공개 매장', address: '서울', hours: '09:00–18:00',
      showExact: true, published: false,
    });
    await setDoc(doc(db, 'stores', 'owner1', 'breads', 'salt'), {
      name: '소금빵', price: 2800, qty: 7, status: 'selling',
    });
  });

  await assertSucceeds(getDoc(doc(guest, 'stores', 'owner1')));
  await assertFails(getDoc(doc(guest, 'stores', 'draft1')));
  await assertSucceeds(getDocs(query(collection(guest, 'stores'), where('published', '==', true))));
  await assertSucceeds(getDoc(doc(guest, 'stores', 'owner1', 'breads', 'salt')));
  await assertFails(updateDoc(doc(other, 'stores', 'owner1'), { name: '남의 매장' }));
  await assertFails(updateDoc(doc(other, 'stores', 'owner1', 'breads', 'salt'), { qty: 0 }));
  await assertSucceeds(updateDoc(doc(owner, 'stores', 'owner1', 'breads', 'salt'), { qty: 6 }));
  await assertFails(updateDoc(doc(owner, 'stores', 'owner1'), { ownerUid: 'other1' }));
  await assertFails(setDoc(doc(other, 'stores', 'owner1', 'feedback', 'forged'), { text: '가짜', authorUid: 'owner1' }));
  await assertSucceeds(setDoc(doc(other, 'stores', 'owner1', 'feedback', 'real'), { text: '바게트도 있나요?', authorUid: 'other1' }));
  await assertSucceeds(getDocs(collection(owner, 'stores', 'owner1', 'feedback')));
  console.log('Firestore rules: public read, owner write, feedback ownership checks passed');
} finally {
  await env.cleanup();
}
