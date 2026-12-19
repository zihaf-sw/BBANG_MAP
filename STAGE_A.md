# 매장 에이전트 A단계: 공유 재고 기반

## 범위와 기존 화면

기존 `index.html?store=<매장 ID>` 손님 URL, `owner.html` 시연 화면, 지도·서울 제과점 목록·샘플 매장 3곳의 디자인을 유지한다. 참여 매장은 손님 화면의 별도 카드에 표시하며, 직원은 `owner.html?live=1&store=<매장 ID>`에서 이메일과 비밀번호로 로그인한다. 시연 PIN과 브라우저 저장 데이터는 참여 매장 인증·재고에 사용하지 않는다.

이 단계의 공개 상태는 **있어요 / 품절 / 확인 필요**와 마지막 확인 시각이다. 내부 수량은 직원 화면에만 보인다. 매장별 `staleMinutes`가 지나거나 동기화 오류가 나면 확인 필요로 표시한다. 화면 조회만으로 확인 시각은 바뀌지 않는다. POS나 예약은 아직 연결되지 않는다.

## 변경한 파일과 데이터 이관

- `index.html`, `owner.html`: 기존 화면에 참여 매장 카드와 직원 로그인 영역 연결
- `live.js`, `live.css`: Firebase 인증, 실시간 공개 조회, 매장별 재고 거래와 직원 화면
- `firestore.rules`, `firebase.json`: 매장별 접근 권한 및 공개/내부 데이터 분리
- `tests/firestore.rules.test.mjs`: 권한·원자적 기록 검증
- `package.json`, `vite.config.js`, `.github/workflows/pages.yml`: 빌드와 기존 URL 배포 준비

기존 `localStorage` 시연 매장은 이관하지 않는다. 참여 매장 1곳을 새 Firestore 문서로 등록한다. 롤백은 이 브랜치의 배포를 중단하고 이전 `main` 빌드로 되돌리는 방식이다. 참여 매장 문서는 삭제하지 말고 운영자 접근을 끊어 조사할 수 있도록 보존한다. 이 브랜치를 배포하기 전까지 기존 공개 데모에 변화는 없다.

## 데이터와 권한

Firestore **Standard** 데이터베이스를 사용한다. 문서는 다음 구조다.

| 경로 | 용도 | 접근 |
| --- | --- | --- |
| `stores/{storeId}` | 이름·주소·공개 여부·오래된 정보 기준 | 공개 매장 조회, 직원 조회 |
| `stores/{storeId}/members/{uid}` | 직원 UID와 `staff`/`admin` 역할 | 본인 조회, 등록은 신뢰된 운영자만 |
| `stores/{storeId}/inventory/{breadId}` | 내부 수량·예약용·확보 수량·상태 | 해당 매장 직원만 |
| `stores/{storeId}/publicBreads/{breadId}` | 이름·가격·있음/품절 상태·확인 시각 | 공개 매장 조회 가능, 내부 수량 없음 |
| `stores/{storeId}/stockLogs/{eventId}` | 변경 전후 수량·작업자·시각 | 해당 매장 직원만, 수정·삭제 불가 |

직원 로그인은 Firebase Authentication 이메일/비밀번호를 사용한다. 직원 계정과 멤버 문서는 파일럿 운영자가 직접 만든다. 브라우저에서 임의로 다른 매장의 멤버를 만들 수 없다. `staff`와 `admin`은 재고 갱신을 할 수 있으며, 매장 설정 변경은 이 단계에서 열지 않았다.

재고 변경은 Firestore 거래에서 내부 수량, 공개 상태, 변경 기록을 함께 쓴다. 규칙은 세 문서의 시각·상태·변경 전후 수량을 대조한다. 판매·폐기 수량이 현재 수량을 넘으면 거절한다. 거래 재시도 동안 이벤트 ID를 유지하고, 같은 ID의 로그가 있으면 다시 적용하지 않는다. 이 규칙은 파일럿용 원형이므로 공개 확대 전에 다시 검토한다.

## 가짜 매장 설정과 배포 준비

1. Firebase Spark 프로젝트에서 Authentication의 이메일/비밀번호를 켜고 Firestore Standard 데이터베이스를 만든다. 결제 플랜 전환은 필요하지 않다.
2. `firestore.rules`를 배포한 다음, 가짜 직원 계정 1개를 만들고 UID를 확인한다.
3. 아래 구조로 가짜 매장 `pilot-a1`을 신뢰된 관리자 경로에서 등록한다. 타임스탬프는 Firestore Timestamp로 넣는다. 처음에는 `published: false`로 두고 테스트가 끝난 뒤에만 공개한다.
4. `.env.example`을 `.env`로 복사하고 Firebase 웹 앱 구성값을 입력한다. 웹 구성값은 공개 식별자이며 관리자 서비스 계정 키를 넣지 않는다.
5. `npm ci`, `npm run dev`, `npm run build`, `npm run test:rules`를 실행한다. 배포 도메인을 Firebase Auth Authorized domains에 등록한다.

예시 문서:

```text
stores/pilot-a1
  name: "가짜 파일럿 빵집"
  address: "서울 마포구 연남동"
  published: false
  staleMinutes: 30
  nextBake: ""
  updatedAt: Timestamp

stores/pilot-a1/members/<직원 UID>
  uid: <직원 UID>
  role: "staff"

stores/pilot-a1/inventory/salt
  name: "소금빵"
  qty: 1
  reservedQty: 0
  securedQty: 0
  status: "selling"
  updatedAt: Timestamp
  lastEventId: "seed"

stores/pilot-a1/publicBreads/salt
  name: "소금빵"
  price: 2800
  emoji: "🥐"
  photo: 1
  availability: "available"
  updatedAt: Timestamp
```

GitHub Pages 빌드는 `dist`를 올리도록 준비했다. Firebase 웹 앱의 공개 구성값은 `.env.production`에 기록했다. 서비스 계정 키는 포함하지 않는다. 현재 공개 데모는 이 브랜치가 합쳐지기 전까지 유지된다.

## 검증 상태

- T01: 기존 `index.html?store=hongdae`, `owner.html` 시연 PIN 화면, 모바일 직원 화면이 로컬에서 열림.
- T02: 에뮬레이터의 가짜 매장에서 직원이 1개를 판매 차감하자 손님 화면, 새로고침, 새 브라우저 세션에 품절이 표시됨.
- T07의 A단계 범위: 손님·다른 매장 직원의 내부 재고 접근/수정과 직원 권한 임의 등록이 거부됨.
- T14의 A단계 범위: 오래된 재고가 `확인 필요`로 표시되고 정확한 내부 수량이 공개되지 않음.
- Firebase 프로젝트 `bread-map-5d134`의 웹 앱 구성값으로 `npm run build` 통과. Firestore 규칙 테스트는 에뮬레이터에서 통과.

T03~T06, T08~T13의 예약·문의·음성·발주 항목은 B·C단계에서 구현하고 검증한다. 실제 Firebase의 Authentication·Firestore 활성화, 규칙 배포, 실기기 두 대 테스트, 운영 매장 데이터 등록과 공개는 아직 진행되지 않았다.
