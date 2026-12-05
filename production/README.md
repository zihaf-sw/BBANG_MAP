# 빵지도 실제 계정 버전

이 폴더는 기존 PIN·브라우저 저장 방식의 시연 페이지와 분리한 배포 준비본입니다. 고객은 샘플 3곳을 가입 없이 볼 수 있고, 실제 참여 매장의 빵은 Firebase에서 읽습니다. 점주는 이메일·비밀번호로 가입해 본인 매장과 빵·가격·재고를 관리합니다. 고객도 이메일로 가입해 실제 매장에 의견을 남길 수 있습니다.

## 비용과 서비스

- Cloudflare Pages: `index.html`, `owner.html` 및 정적 이미지 배포
- Firebase Spark: Authentication(이메일·비밀번호), Firestore(매장·빵·고객 의견)
- Cloudflare R2: 점주가 직접 올리는 빵 사진. R2는 별도 활성화와 결제 수단 등록을 요구할 수 있고, 무료 한도 초과 사용료가 생길 수 있습니다. **비용 확인 전에는 R2를 활성화하지 마세요.** R2가 연결되지 않은 상태에서도 사진 없는 빵은 등록할 수 있습니다.

Firebase Storage는 Spark에서 사용하지 않습니다. 네이버 지도를 페이지 안에 표시하려면 네이버 지도 API 키가 별도로 필요합니다. 현재는 주소 검색 링크를 제공합니다. 샘플 매장과 서울시 인허가 참고 목록은 실제 제휴·실시간 판매 정보가 아닙니다.

## 로컬 실행

```bash
cd production
npm ci
cp .env.example .env
npm run dev
```

`.env`가 비어 있으면 샘플 3곳과 서울 제과점 참고 목록은 볼 수 있지만 회원가입·로그인 버튼은 비활성화됩니다. `.env`에는 Firebase 콘솔의 **웹 앱 구성값**을 넣습니다. Firebase 웹 API 키는 공개 구성값이며, 매장 접근 권한은 `firestore.rules`가 검사합니다. 관리자 서비스 계정 키나 Cloudflare 토큰은 이 폴더 또는 Git에 넣지 않습니다.

## Firebase 설정

1. 새 Firebase 프로젝트를 **Spark(무료)** 로 만들고 결제 계정을 연결하지 않습니다.
2. 웹 앱을 등록한 뒤 앱 구성값을 `.env` 또는 Cloudflare Pages 빌드 환경 변수에 입력합니다.
3. Authentication → Sign-in method에서 **이메일/비밀번호**를 켭니다.
4. Firestore 데이터베이스를 만들고 `firestore.rules`를 배포합니다. 데이터베이스를 테스트 모드로 공개해 두지 않습니다.
5. Authentication → Settings → Authorized domains에 배포된 Pages 도메인을 추가합니다.

점주 매장 문서 ID는 Firebase 계정 UID와 같습니다. Firestore 규칙은 본인 UID의 매장만 변경하도록 제한합니다. 손님은 `published: true`인 매장과 빵만 볼 수 있습니다. 새 점주는 주소와 영업시간을 저장하기 전까지 비공개 상태입니다.

## Cloudflare Pages 배포

GitHub 저장소 `zihaf-sw/BBANG_MAP`을 연결할 때 설정:

| 항목 | 값 |
| --- | --- |
| Root directory | `production` |
| Build command | `npm run build` |
| Build output directory | `dist` |

Cloudflare Pages 빌드 환경 변수: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`.

사진 업로드를 활성화할 때만 Cloudflare R2 버킷을 만들고 Pages Functions에 `BREAD_PHOTOS`라는 R2 binding을 연결합니다. Pages Functions 환경 변수 `FIREBASE_PROJECT_ID`에도 같은 Firebase 프로젝트 ID를 넣습니다. 업로드 함수는 Firebase ID 토큰과 매장 소유권을 확인하고, 브라우저에서 긴 변 960px 이하 JPEG로 줄인 사진만 2MB까지 받습니다. 화면은 `object-fit: contain`을 사용해 사진이 잘리지 않게 표시합니다.

## 확인

`npm run build`로 고객·점주 페이지 번들을 확인합니다. 실제 가입, 타 기기 간 재고 반영, 사진 업로드는 Firebase 프로젝트와 R2 연결 후 각각 통합 확인해야 합니다. 기존 공개 시연 링크를 이 버전으로 교체하기 전까지 이전 PIN 데모는 그대로 유지됩니다.
