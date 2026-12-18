// Firebase 網頁應用程式設定（12/19 負責人建好專案 level2-case-game 後填入）。
// 這份設定本來就會出現在網頁上，不是密碼；真正的保護是 Firestore 安全規則（見 firestore規則_看板.rules，講師碼只寫在 Firebase 後台的規則裡）。
// 改回 null＝本機模擬模式（同一台電腦多分頁同步，測試用）；網址加 ?mode=mock 也能強制本機模擬。
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyBSeLctolQnejV72GYy7o0HlKm8fhgS0Ns",
  authDomain: "level2-case-game.firebaseapp.com",
  projectId: "level2-case-game",
  storageBucket: "level2-case-game.firebasestorage.app",
  messagingSenderId: "894852759020",
  appId: "1:894852759020:web:45e3180da5b950f5e094c9"
};
