import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';

const projectId = 'demo-bbang-map';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:9095';
const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'staff@example.test', password: 'Passw0rd!', returnSecureToken: true }),
});
const account = await response.json();
if (!response.ok && account.error?.message !== 'EMAIL_EXISTS') throw new Error(JSON.stringify(account));
let uid = account.localId;
if (!uid) {
  const signIn = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'staff@example.test', password: 'Passw0rd!', returnSecureToken: true }),
  });
  const existing = await signIn.json();
  if (!signIn.ok) throw new Error(JSON.stringify(existing));
  uid = existing.localId;
}
const [host, port] = firestoreHost.split(':');
const env = await initializeTestEnvironment({ projectId, firestore: { host, port: Number(port) } });
try {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const now = Timestamp.now();
    const base = ['stores', 'pilot-a1'];
    await setDoc(doc(db, ...base), { name: '파일럿 빵집', address: '서울 마포구 연남동', published: true, staleMinutes: 30, nextBake: '', updatedAt: now });
    await setDoc(doc(db, ...base, 'members', uid), { uid, role: 'admin' });
    for (const [id, name, price, photo] of [['salt', '소금빵', 2800, 1], ['croissant', '크루아상', 3500, 2], ['baguette', '바게트', 3800, 3]]) {
      await setDoc(doc(db, ...base, 'inventory', id), { name, qty: 2, reservedQty: 0, securedQty: 0, status: 'selling', updatedAt: now, lastEventId: 'seed' });
      await setDoc(doc(db, ...base, 'publicBreads', id), { name, price, emoji: '🥐', photo, availability: 'available', updatedAt: now });
    }
  });
  console.log('에뮬레이터 가짜 매장: pilot-a1 · staff@example.test / Passw0rd!');
} finally { await env.cleanup(); }
