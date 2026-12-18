// Firebase 網頁應用程式設定：負責人建好專案後，把 firebaseConfig 貼在這裡（跟遊戲 app_rpg/firebase_config.js 貼同一段即可）。
// 這份設定本來就會出現在網頁上，不是密碼；真正的保護是 Firestore 安全規則（見 firestore規則_看板.rules）。
// 維持 null＝本機模擬模式（同一台電腦多分頁同步，測試用）。
window.FIREBASE_CONFIG = null;
