import { createRemoteJWKSet, jwtVerify } from 'jose';

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const photoKeyPattern = /^[A-Za-z0-9_-]+\/[0-9a-f-]{36}\.jpg$/;

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function onRequestGet({ request, env }) {
  if (!env.BREAD_PHOTOS) return json({ error: '사진 저장소가 연결되지 않았어요.' }, 503);
  const key = new URL(request.url).searchParams.get('key') || '';
  if (!photoKeyPattern.test(key)) return json({ error: '올바르지 않은 사진 주소예요.' }, 400);
  const object = await env.BREAD_PHOTOS.get(key);
  if (!object) return json({ error: '사진을 찾지 못했어요.' }, 404);
  return new Response(object.body, {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=86400, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.BREAD_PHOTOS || !env.FIREBASE_PROJECT_ID) return json({ error: '사진 저장소 설정이 아직 끝나지 않았어요.' }, 503);
  const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return json({ error: '점주 로그인이 필요해요.' }, 401);
  let uid;
  try {
    const verified = await jwtVerify(token, keys, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
      algorithms: ['RS256'],
    });
    uid = verified.payload.sub;
    if (!uid || typeof uid !== 'string') throw new Error('Invalid user ID');
  } catch {
    return json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' }, 401);
  }
  const storeResponse = await fetch(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/stores/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!storeResponse.ok) return json({ error: '본인 매장을 확인하지 못했어요.' }, 403);
  const store = await storeResponse.json();
  if (store.fields?.ownerUid?.stringValue !== uid) return json({ error: '본인 매장 사진만 올릴 수 있어요.' }, 403);
  if (request.headers.get('Content-Type') !== 'image/jpeg') return json({ error: 'JPEG 사진만 올릴 수 있어요.' }, 415);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > 2 * 1024 * 1024) return json({ error: '사진은 2MB 이하로 줄여 올려주세요.' }, 413);
  const signature = new Uint8Array(bytes.slice(0, 3));
  if (signature[0] !== 0xff || signature[1] !== 0xd8 || signature[2] !== 0xff) return json({ error: 'JPEG 형식이 아닌 사진이에요.' }, 415);
  const key = `${uid}/${crypto.randomUUID()}.jpg`;
  await env.BREAD_PHOTOS.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  return json({ key }, 201);
}
