// AI 비서실 대시보드 — config.js
// 공개값만 둔다. 공용 키(RELAY_SHARED_KEY)·세션 시크릿 같은 비밀값은 절대 넣지 않는다.
window.AI_OFFICE_CONFIG = {
  // Google Cloud Console > 사용자 인증 정보 > OAuth 클라이언트 ID (웹 애플리케이션)
  GOOGLE_CLIENT_ID: "740374069861-4vmdj9veb772au5l205g9778su8bqvkv.apps.googleusercontent.com",
  // Render 에 배포한 릴레이 주소 (끝에 / 없이)
  RELAY_URL: "https://ai-office-relay-be2j.onrender.com",
};
