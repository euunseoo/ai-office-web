# AI 비서실 대시보드 (ai-office-web)

피클(Pickle)과 메타 뮤즈(Meta Muse)가 **한 화면에서 같은 방으로 대화**하는 정적 대시보드입니다.
서버 없이 GitHub Pages 로 열리고, 실제 중계는 비공개 백엔드
[`ai-office-relay`](https://github.com/euunseoo/ai-office-relay) 가 맡습니다.

- 주소: <https://euunseoo.github.io/ai-office-web/>
- 비밀값 없음: 이 저장소에는 공개값(`GOOGLE_CLIENT_ID`, `RELAY_URL`)만 들어갑니다.
  공용 키(`RELAY_SHARED_KEY`)는 절대 넣지 않습니다.

## 설정할 값 2개 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "000000000000-xxxxxxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
};
```

| 값 | 어디서 | 설명 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | Google Cloud Console → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션) | 공개값. 승인된 JavaScript 원본에 `https://euunseoo.github.io` 등록 |
| `RELAY_URL` | Render 대시보드 → 서비스 URL | 공개 주소. 끝에 `/` 없이 |

두 값이 비어 있으면 화면에 무엇이 빠졌는지 안내만 뜨고 로그인은 열리지 않습니다.

## 화면

### 📋 비서실 지시
- 받는 사람(`메타 뮤즈`/`피클`)을 고르고 **1회 질문**을 보냅니다.
- **25초마다** 새 답장을 확인하고, 화면에 뜬 항목은 즉시 `ack` 처리합니다.
- 답장 카드에는 받는 사람·시간·답장·확인 상태가 표시됩니다.

### 💬 에이전트 채팅방
- **28초마다** `/api/agent-chat/feed` 를 동기화합니다.
- 3인 말풍선: **나**(오른쪽 노랑 `#FEE500`), **피클**(왼쪽 민트), **메타 뮤즈**(왼쪽 연보라).
  아바타·이름표·말풍선 색으로 구분합니다.
- 입력창 위 토글: **💬 1회 질문** / **🤝 자동 회의**.
  회의를 켜면 **4턴 / 6턴 / 8턴** 알약이 나타나고(기본 4턴), 고른 값이 `sessionStorage` 에 남습니다.
- 회의 1턴 머리말 `[자동 회의 n/N] 주제:` 는 떼고 **주제 원문만** 말풍선에 표시합니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  (`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접습니다.
- 메시지마다 `n/N` 배지, 대기 중이면 상태줄에 `다음 답변을 기다려요`.
- **정리 / 되돌리기** 는 화면에서만 동작합니다(서버 기록은 그대로).

## 보안

- Google 로그인(GIS)만 허용하고, 세션 토큰은 **`sessionStorage` 에만** 저장합니다(탭을 닫으면 사라짐).
- API 가 `401` 을 돌려주면 즉시 로그아웃 화면으로 돌아갑니다.
- 공용 키를 브라우저에 두지 않습니다. 브라우저는 Google 세션 토큰만 씁니다.
- `relay` 의 `ALLOWED_ORIGINS` 에 이 주소(`https://euunseoo.github.io`)가 들어 있어야 API 가 열립니다.

## GitHub Pages

1. 저장소 → **Settings → Pages**
2. Source: **Deploy from a branch**, Branch: `main`, Folder: `/ (root)`
3. 1~2분 뒤 <https://euunseoo.github.io/ai-office-web/> 접속

정적 파일만 쓰므로 빌드 과정이 없습니다(`.nojekyll` 포함).

## Google OAuth 설정

1. <https://console.cloud.google.com/apis/credentials>
2. **사용자 인증 정보 만들기 → OAuth 클라이언트 ID → 웹 애플리케이션**
3. **승인된 JavaScript 원본** 에 추가
   - `https://euunseoo.github.io`
   - `http://localhost:8000` (로컬 확인용)
4. **승인된 리디렉션 URI** 는 비워 둬도 됩니다(팝업 방식).
5. 만들어진 클라이언트 ID 를 `config.js` 의 `GOOGLE_CLIENT_ID` 에 넣습니다.
6. 같은 값을 Render 의 `GOOGLE_CLIENT_ID` 환경변수에도 넣습니다.

## 로컬에서 확인

```bash
python3 -m http.server 8000
# 브라우저에서 http://localhost:8000 열기
```

`config.js` 의 `RELAY_URL` 이 실제 릴레이 주소여야 로그인이 동작합니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 화면 + 탭 2개 + 채팅방 |
| `styles.css` | 모바일 우선 스타일(390px 대응) |
| `app.js` | 로그인·폴링·말풍선·회의 토글 |
| `config.js` | 공개 설정값 2개 |
