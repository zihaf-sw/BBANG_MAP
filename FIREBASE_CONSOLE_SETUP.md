# Firebase 콘솔에서 첫 가짜 매장 연결

프로젝트 ID: `bread-map-5d134`. 웹 앱 설정값은 이미 빌드에 들어 있다. **비밀번호·서비스 계정 키는 Git이나 채팅에 넣지 않는다.** 현재 작업 환경의 Firebase CLI에는 로그인 계정이 없어, 아래 콘솔 작업은 프로젝트 소유자만 할 수 있다.

1. Firebase 콘솔 → **Authentication → 시작하기 → 로그인 방법**에서 **이메일/비밀번호**를 사용 설정한다. 2026-12-18 확인 시 웹 인증 API는 `CONFIGURATION_NOT_FOUND`를 반환했다.
2. **Firestore Database → 데이터베이스 만들기**에서 Standard 데이터베이스를 무료 Spark 플랜으로 만든다. 결제 플랜 전환을 요구하는 선택지는 진행하지 않는다. **규칙** 탭에 이 브랜치의 `firestore.rules` 전체를 붙여 넣고 게시한다.
3. Authentication → **사용자**에서 테스트 직원 이메일/비밀번호 계정을 만들고 생성된 **UID**를 복사한다. Firestore → 데이터에 아래 문서 2개를 만든다. `updatedAt`은 문자열이 아닌 **timestamp** 유형의 현재 시각이다.

| 문서 경로 | 필드와 유형 |
| --- | --- |
| `stores/pilot-a1` | `name` string = `빵지도 테스트 매장`, `address` string = `서울 테스트`, `published` boolean = `true`, `staleMinutes` number = `30`, `nextBake` string = 빈 문자열, `updatedAt` timestamp = 현재 시각 |
| `stores/pilot-a1/members/<복사한 UID>` | `uid` string = 같은 UID, `role` string = `admin` |

이제 `owner.html?live=1&store=pilot-a1`에서 매장 ID `pilot-a1`과 테스트 직원 이메일·비밀번호로 로그인한다. **픽업 설정 → 새 빵 등록**에서 가짜 빵 3종과 가격·사진을 등록하고, 재고를 추가한다. 픽업용 빵 1종·시간·하루 한도를 설정한 뒤 `index.html?store=pilot-a1`에서 손님으로 시험한다. 첫 테스트는 실제 손님 이름·전화번호나 실제 거래처를 쓰지 않는다.

GitHub Pages에서 로그인하기 전에 Firebase Authentication의 **승인된 도메인**에 해당 Pages 호스트를 등록해야 할 수 있다. 실제 배포 주소를 확인한 뒤 추가한다. 이 브랜치는 현재 초안 PR이므로, 실제 Firebase에서 두 기기로 확인한 다음 공개 배포한다.
