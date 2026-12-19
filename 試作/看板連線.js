/* 討論看板：連線層＋畫面用的操作介面。
 * 寫法沿用 app_rpg 的 net.js／session.js：同一套介面兩種實作
 *   - 本機模擬：存在瀏覽器 localStorage，同一台電腦開多個分頁就會互相同步（Firebase 還沒建好前開發、試用）
 *   - Firebase：Firestore＋匿名登入（firebase_config.js 貼上設定後自動改用；網址加 ?mode=mock 可強制回本機模擬）
 * 畫面只要：
 *   const backend = await BoardNet.connect();
 *   const s = BoardNet.createStudent(backend, window.DISCUSSION);   // 講師用 createTeacher
 *   s.subscribe((v) => render(v));                                  // 資料一變就呼叫，另外每秒呼叫一次（倒數用）
 * 規則判斷全在 看板規則.js（BoardRules）。
 */
(function (root) {
  'use strict';
  const R = root.BoardRules || (typeof require === 'function' ? require('./看板規則.js') : null);
  const PFX = 'dbd1:';
  const DEFAULT_BOARD = 'trial-1219';   // 12/19 試作版（一鍵清空）：預設開試用看板，不碰上課的 lv2-1220-class
  const PROTECTED_BOARDS = ['lv2-1220-class'];   // 試作版不給清的看板（負責人 12/19：「目前在用的 lv2-1220-class 先不動」）
  const FIREBASE_VERSION = '11.0.2';

  // 瀏覽器儲存：私密模式或內嵌框不給用時退回記憶體（至少同一頁還能用）
  function safeStore(name) {
    try { const st = root[name]; st.setItem('__t', '1'); st.removeItem('__t'); return st; } catch (e) { /* 改用記憶體 */ }
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
      key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }
    };
  }
  function boardIdFrom(search) {
    const q = new URLSearchParams(search || '');
    const id = String(q.get('board') || DEFAULT_BOARD).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    return id || DEFAULT_BOARD;
  }
  const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
  // 還沒存到的字（說明欄是字串；具體選擇的「其他」是物件裡的 other）
  const unsavedText = (v) => (typeof v === 'string' ? v : v && typeof v.other === 'string' ? v.other : '');

  // ---------- 本機模擬 ----------
  // env（測試用）：{ localStorage, sessionStorage, broadcast(path), onRemote(fn) } 模擬多個分頁
  function createMockBackend(boardId, env) {
    env = env || {};
    const LS = env.localStorage || safeStore('localStorage');
    const SS = env.sessionStorage || safeStore('sessionStorage');
    const uidKey = PFX + 'uid:' + boardId;
    let uid = SS.getItem(uidKey);
    if (!uid) { uid = 'u' + Math.random().toString(36).slice(2, 10); SS.setItem(uidKey, uid); }
    const base = 'boards/' + boardId;
    const subs = new Set();
    const read = (p) => parse(LS.getItem(PFX + p));
    const allKeys = () => {
      const out = [];
      for (let i = 0; i < LS.length; i++) { const k = LS.key(i); if (k && k.startsWith(PFX)) out.push(k.slice(PFX.length)); }
      return out;
    };
    const queued = new Set(); let scheduled = false; let everything = false;
    function notify(path) {
      if (path == null) everything = true; else queued.add(path);
      if (scheduled) return;
      scheduled = true;
      Promise.resolve().then(() => {
        scheduled = false;
        const paths = [...queued]; const all = everything; queued.clear(); everything = false;
        for (const s of [...subs]) if (subs.has(s) && (all || paths.some(s.test))) s.fire();
      });
    }
    function write(p, v) {
      if (v == null) LS.removeItem(PFX + p); else LS.setItem(PFX + p, JSON.stringify(v));
      notify(p);
      if (env.broadcast) env.broadcast(p);
    }
    if (env.onRemote) env.onRemote((p) => notify(p));
    else if (typeof root.addEventListener === 'function') {
      root.addEventListener('storage', (e) => {
        if (e.key == null) notify(null);
        else if (e.key.startsWith(PFX)) notify(e.key.slice(PFX.length));
      });
    }
    const match = (doc, where) => (where || []).every(([f, op, v]) => (op === 'in' ? v.includes(doc[f]) : doc[f] === v));
    function listColl(coll, where) {
      const out = {}; const pre = coll + '/';
      for (const k of allKeys()) {
        if (!k.startsWith(pre) || k.slice(pre.length).includes('/')) continue;
        const d = read(k);
        if (d && match(d, where)) out[k.slice(pre.length)] = d;
      }
      return out;
    }
    function watch(test, fire) {
      const s = { test, fire };
      subs.add(s);
      Promise.resolve().then(() => { if (subs.has(s)) fire(); });
      return () => subs.delete(s);
    }
    return {
      kind: 'mock', uid, boardId, base,
      now: () => Date.now(),
      watchDoc: (p, cb) => watch((x) => x === p, () => cb(read(p))),
      watchColl: (coll, where, cb) => {
        if ((where || []).some(([, op, v]) => op === 'in' && !v.length)) { Promise.resolve().then(() => cb({})); return () => {}; }
        return watch((x) => x.startsWith(coll + '/'), () => cb(listColl(coll, where)));
      },
      get: async (p) => read(p),
      set: async (p, v) => write(p, v),
      // 交易：讀出→fn 回傳 {路徑: 新內容}（null＝刪除；整個回 null＝不寫）→寫回。同一台電腦不會真的衝突
      tx: async (paths, fn) => { const w = fn(paths.map(read)); if (w) for (const [p, v] of Object.entries(w)) write(p, v); return w; },
      reset: async () => { for (const k of allKeys()) if (k === base || k.startsWith(base + '/')) write(k, null); },
      onError: () => {} // 本機模擬不會讀不到
    };
  }

  // ---------- Firebase（Firestore＋匿名登入） ----------
  async function createFirebaseBackend(config, boardId) {
    const V = FIREBASE_VERSION;
    const [appMod, fs, au] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`),
      import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`)
    ]);
    const app = appMod.initializeApp(config, 'board');
    const db = fs.initializeFirestore(app, { ignoreUndefinedProperties: true });
    const auth = au.getAuth(app);
    const cred = await au.signInAnonymously(auth);
    const uid = cred.user.uid;
    const base = 'boards/' + boardId;
    const ref = (p) => fs.doc(db, p);
    let offset = 0; // 跟伺服器的時間差（倒數用）
    // 校時放背景做：手機網路剛連上不穩時，不要卡在「載入中」
    (async () => {
      try {
        const r = ref(`${base}/clock/${uid}`);
        await fs.setDoc(r, { t: fs.serverTimestamp() });
        const s = await fs.getDoc(r);
        offset = s.data().t.toMillis() - Date.now();
      } catch (e) { /* 取不到就用本機時間 */ }
    })();
    let onErr = null;
    // 讀不到（缺索引、規則擋下、斷線）不要只寫在主控台：通知畫面
    const warn = (what) => (e) => { console.warn('看板連線：' + what, e); if (onErr) try { onErr(what, e); } catch (x) { /* 畫面自己的錯不影響連線 */ } };
    const data = (s) => (s.exists() ? s.data() : null);
    return {
      kind: 'firebase', uid, boardId, base,
      now: () => Date.now() + offset,
      watchDoc: (p, cb) => fs.onSnapshot(ref(p), (s) => cb(data(s)), warn(p)),
      watchColl: (coll, where, cb) => {
        if ((where || []).some(([, op, v]) => op === 'in' && !v.length)) { cb({}); return () => {}; }
        const q = fs.query(fs.collection(db, coll), ...(where || []).map(([f, op, v]) => fs.where(f, op, v)));
        return fs.onSnapshot(q, (s) => cb(Object.fromEntries(s.docs.map((d) => [d.id, d.data()]))), warn(coll));
      },
      get: async (p) => data(await fs.getDoc(ref(p))),
      set: (p, v) => (v == null ? fs.deleteDoc(ref(p)) : fs.setDoc(ref(p), v)),
      tx: (paths, fn) => fs.runTransaction(db, async (t) => {
        const snaps = [];
        for (const p of paths) snaps.push(await t.get(ref(p)));
        const w = fn(snaps.map(data));
        if (w) for (const [p, v] of Object.entries(w)) { if (v == null) t.delete(ref(p)); else t.set(ref(p), v); }
        return w;
      }),
      // 12/19 試作：正式連線一鍵清空（講師頁會先自動下載一份紀錄）。只有輸入過講師碼的人刪得掉（規則：hosts 有登記才可刪）
      // 還開著的學員會自動補回組別；講師自己的 hosts 留著，清完不用重新登入；各人的 clock（校時用）跟答案無關，不刪
      // Gemini 審查後：順序改成「先關題 → 刪各格、組狀態、組員 → 最後寫新的輪次編號」，學員端看到輪次換了才丟本機舊紀錄
      //（先丟的話，還沒刪完的舊格子會把紀錄寫回去）；手機斷線漏接的學員，重新連上看到輪次不同也會丟
      reset: PROTECTED_BOARDS.includes(boardId) ? null : async () => {
        const round = Date.now();
        try {
          await fs.setDoc(ref(base), { clearing: round });   // 沒有開著的題目＝學員馬上寫不進去
          for (const c of ['cells', 'teams', 'members']) {
            const s = await fs.getDocs(fs.collection(db, `${base}/${c}`));
            const refs = s.docs.map((d) => d.ref);
            for (let i = 0; i < refs.length; i += 10) await Promise.all(refs.slice(i, i + 10).map((r) => fs.deleteDoc(r)));
          }
          await fs.setDoc(ref(base), { round });
        } catch (e) {
          console.warn('看板連線：清空沒有完成', e);
          return { error: '清空沒有完成，可能還留著舊答案或「已定案」，請檢查連線後再按一次「清空看板」' };
        }
        return { ok: true };
      },
      onError: (fn) => { onErr = fn; }
    };
  }

  function connect() {
    const search = (root.location && root.location.search) || '';
    const q = new URLSearchParams(search);
    const boardId = boardIdFrom(search);
    const cfg = root.FIREBASE_CONFIG;
    if (cfg && q.get('mode') !== 'mock') return createFirebaseBackend(cfg, boardId);
    return Promise.resolve(createMockBackend(boardId));
  }

  // ---------- 共用：路徑、名字、題目畫面資料 ----------
  function paths(backend) {
    const b = backend.base;
    return {
      board: b,
      member: (u) => `${b}/members/${u}`,
      host: (u) => `${b}/hosts/${u}`,
      cells: `${b}/cells`,
      teams: `${b}/teams`,
      members: `${b}/members`,
      cell: (i, t, k) => `${b}/cells/${R.cellId(i, t, k)}`,
      team: (i, t) => `${b}/teams/${R.teamId(i, t)}`
    };
  }
  // 沒填暱稱的人顯示「A 組第 2 位」（依加入先後）
  function makeNames(D, members) {
    const out = {};
    for (const t of R.TEAMS) {
      Object.entries(members || {}).filter(([, m]) => m && m.team === t)
        .sort((a, b) => (a[1].at || 0) - (b[1].at || 0) || (a[0] < b[0] ? -1 : 1))
        .forEach(([u, m], i) => { out[u] = (m.nick && m.nick.trim()) || `${R.teamName(D, t)}第 ${i + 1} 位`; });
    }
    return (by) => (by ? out[by.uid] || (by.nick && by.nick.trim()) || '一位同學' : '');
  }
  function counts(members) {
    const c = {}; for (const t of R.TEAMS) c[t] = 0;
    for (const m of Object.values(members || {})) if (m && c[m.team] != null) c[m.team]++;
    return c;
  }
  // 一題的畫面資料。src：{ cell(team,key), teamDoc(team), visible(team), editable(team), pending(team,key) }
  function buildItem(D, board, id, src, me, nameOf) {
    const it = R.itemOf(D, id);
    if (!it) return null;
    const def = it.def;
    const b = board || {};
    const revealed = R.isRevealed(b, id);
    const keys = R.keysOf(def);
    const team = (t) => {
      const td = src.teamDoc(t);
      const visible = src.visible(t);
      const cellList = visible ? keys.map((k) => src.cell(t, k)) : [];
      const state = R.teamState(td, cellList);
      const out = { team: t, name: R.teamName(D, t), state, visible, finalBy: td && td.finalBy ? nameOf(td.finalBy) : '' };
      if (!visible) return out;
      out.loading = !!(src.loading && src.loading(t)); // 剛公布：對方組答案還在路上，畫面先顯示「載入中」
      const block = src.editable(t) ? R.editBlock(b, id, td) : '只能看，不能改';
      out.editable = !block; out.block = block || '';
      const field = (k) => {
        const c = src.cell(t, k);
        // 還能改的時候才用手上還沒存的字；公布、定案後一律顯示存好的（跟投影、另一組看到的一樣），沒存到的字會放進通知
        const p = out.editable ? src.pending(t, k) : null;
        const v = p ? p.value : c ? c.v : null;
        const f = { key: k, label: R.labelOf(def, k), v, by: c && c.by ? nameOf(c.by) : '', byUid: c && c.by ? c.by.uid : '', mine: !!(c && c.by && me && c.by.uid === me), pending: !!p, ed: c && c.ed ? nameOf(c.ed) : '', at: (c && c.at) || null };
        if (k === 'choice') {
          const ch = def.choice;
          Object.assign(f, { type: ['number', 'multi'].includes(ch.type) ? ch.type : 'single', options: ch.options || [], exclusive: ch.exclusive || [], other: !!ch.other, min: ch.min, max: ch.max, text: R.choiceText(ch, v), parts: ch.type === 'multi' ? R.multiParts(v) : [], filled: R.choiceFilled(ch, v) });
        } else {
          const fd = (def.fields || []).find((x) => x.key === k) || {};
          Object.assign(f, { hint: fd.hint || '', filled: R.textFilled(v) });
        }
        return f;
      };
      out.choice = def.choice ? field('choice') : null;
      out.fields = (def.fields || []).map((x) => field(x.key));
      const all = (out.choice ? [out.choice] : []).concat(out.fields);
      out.filled = all.filter((x) => x.filled).length;
      out.total = all.length;
      out.writers = all.filter((x) => x.by && out.state !== 'final').map((x) => ({ key: x.key, label: x.label, name: x.by }));
      return out;
    };
    const teams = {}; for (const t of R.TEAMS) teams[t] = team(t);
    let same = null; let compare = null;
    if (def.choice && teams.A.visible && teams.B.visible) {
      same = R.sameChoice(def.choice, teams.A.choice.v, teams.B.choice.v);
      // 複選：共同／只有 A／只有 B（畫面用來標一樣、不一樣）
      if (same !== null && def.choice.type === 'multi') compare = R.compareMulti(teams.A.choice.v, teams.B.choice.v);
    }
    return {
      id, no: it.no, kind: it.kind, def, title: def.title, part: def.part || '', prompt: def.prompt || '',
      minutes: R.minutesOf(def), link3d: !!def.link3d,
      opened: !!(b.opened && b.opened[id]), isCur: b.cur === id, revealed, live: !!b.live,
      forced: (b.forced && b.forced[id]) || [],
      onScreen: revealed || (!!b.live && b.cur === id), // 投影可以顯示內容嗎
      optional: !!def.optional,
      teams, same, compare
    };
  }
  function itemList(D, board, stateOf) {
    const b = board || {};
    return R.items(D).map((it) => ({
      id: it.id, no: it.no, kind: it.kind, title: it.def.title, part: it.def.part || '', minutes: R.minutesOf(it.def), optional: !!it.def.optional,
      opened: !!(b.opened && b.opened[it.id]), isCur: b.cur === it.id, revealed: R.isRevealed(b, it.id),
      forced: (b.forced && b.forced[it.id]) || [],
      states: Object.fromEntries(R.TEAMS.map((t) => [t, stateOf(it.id, t)]))
    }));
  }

  // ---------- 學員 ----------
  function createStudent(backend, D, env) {
    env = env || {};
    const LS = env.localStorage || safeStore('localStorage');
    const P = paths(backend);
    const meKey = `${PFX}me:${backend.boardId}:${backend.uid}`;
    let me = parse(LS.getItem(meKey));
    if (!me || !R.TEAMS.includes(me.team)) me = null;
    let board = {}; let members = {}; let teams = {}; let mine = {}; let theirs = {};
    const loaded = { board: false, members: false, teams: false, mine: false };
    const pending = new Map(); // 格子代號 → { item, key, team, value, timer }
    const held = new Set();    // 我認領中的格子（被接手時通知）
    const releasing = new Set(); // 我自己正在放手的格子（不要當成被別人清掉）
    const chains = new Map();  // 格子代號 → 這一格的寫入佇列（同一格一次只送一筆，舊字不會蓋掉新字）
    let theirsLoaded = false;
    let lastErrAt = 0;
    const latest = new Map(); // 格子代號 → 看過版本最新的那一份（自己交易的結果或伺服器通知）
    let seenRound = null;     // 試作：看過的清空輪次（正式連線一鍵清空最後會寫新的 round）
    const silenced = new Set();   // 已經發過「沒存到」通知的格子（避免存檔失敗再發一張重複的）
    let notes = []; let noteSeq = 0;
    const listeners = new Set();
    let unsubs = []; let unsubMine = null; let unsubTheirs = null; let theirsKey = '';
    let nameOf = makeNames(D, members);
    let healing = false;

    const note = (n) => { notes = notes.concat([{ id: ++noteSeq, at: backend.now(), ...n }]).slice(-6); };
    // snap＝動作開始時的我（換組、離開不會讓進行中的寫入跑去別組）
    const ctx = (snap, item, key, b, teamDoc) => ({ board: b || {}, teamDoc, item, team: snap.team, key, uid: backend.uid, nick: snap.nick || '', now: backend.now() });
    // 同一格的寫入排隊
    function serial(cid, job) {
      const prev = chains.get(cid) || Promise.resolve();
      const next = prev.then(job, job);
      const tail = next.catch(() => {});
      chains.set(cid, tail);
      tail.then(() => { if (chains.get(cid) === tail) chains.delete(cid); });
      return next;
    }
    // 每一格有版本號 rev：每次交易寫入就加 1（在交易裡算，所以各手機時鐘不一樣也沒關係）
    const bump = (cell, doc) => ({ ...doc, rev: ((cell && cell.rev) || 0) + 1 });
    const revOf = (c) => (c && c.rev) || 0;
    // 交易成功後先把結果放進畫面（正式連線的通知會比交易晚到，不先放會吃字、聚焦失敗）。
    // 每格記住看過最新的版本：之後收到比較舊的通知（不管晚到多久）都不會把畫面蓋回去。
    function applyLocal(cid, doc) {
      if (!doc) return;
      const k = latest.get(cid) || mine[cid];
      if (k && revOf(k) >= revOf(doc)) return; // 已經收到同一版或更新的
      latest.set(cid, doc);
      mine = { ...mine, [cid]: doc };
      if (doc.by && doc.by.uid === backend.uid) held.add(cid); else held.delete(cid);
    }
    // 寫不進去的原因分三種：
    //   暫時連不上（沒有錯誤碼的本機模擬離線、unavailable、deadline-exceeded、aborted…）→ 回 fallback，存檔會稍後重試
    //   權限或登入（permission-denied、unauthenticated）→ 不重試，請他重新整理
    //   其他（設定錯誤、額度用完…）→ 不重試，字留在通知，請他跟講師說
    const TRANSIENT = ['unavailable', 'deadline-exceeded', 'aborted', 'cancelled', 'internal', 'unknown'];
    const DENIED = '存不進去（權限不符），請重新整理網頁；還是不行請跟講師說';
    const errOf = (e, fallback) => {
      const code = e && e.code;
      if (!code || TRANSIENT.includes(code)) return fallback;
      if (code === 'permission-denied' || code === 'unauthenticated') return DENIED;
      return '存不進去（' + code + '），字已保留在通知裡，請跟講師說';
    };
    // 「其他」沒填字就收起來（單選整格清空、複選拿掉其他）
    function settleOther(v) {
      if (!v || typeof v !== 'object' || typeof v.other !== 'string' || v.other.trim()) return v;
      if (Array.isArray(v.picks)) return v.picks.length ? { ...v, other: null } : null;
      return v.pick ? { ...v, other: null } : null;
    }
    const defOf = (item) => { const it = R.itemOf(D, item); return it && it.def; };
    const myCell = (item, key) => mine[R.cellId(item, me.team, key)] || null;

    function stateOf(item, t) {
      const td = teams[R.teamId(item, t)];
      if (me && t === me.team) return R.teamState(td, R.keysOf(defOf(item)).map((k) => myCell(item, k)));
      return R.teamState(td, []);
    }
    function itemView(id) {
      if (!me) return null;
      const other = R.otherTeam(me.team);
      return buildItem(D, board, id, {
        teamDoc: (t) => teams[R.teamId(id, t)] || null,
        visible: (t) => R.visibleTo(board, me.team, id, t),
        editable: (t) => t === me.team,
        cell: (t, k) => (t === me.team ? mine : t === other ? theirs : {})[R.cellId(id, t, k)] || null,
        pending: (t, k) => (t === me.team ? pending.get(R.cellId(id, t, k)) || null : null),
        loading: (t) => t === other && !theirsLoaded
      }, backend.uid, nameOf);
    }
    function view() {
      const now = backend.now();
      return {
        ready: loaded.board && loaded.members && loaded.teams && (!me || loaded.mine),
        kind: backend.kind, boardId: backend.boardId, uid: backend.uid, now,
        title: D.title, course: D.course || '', rule: D.rule || '',
        me: me ? { team: me.team, nick: me.nick || '', name: nameOf({ uid: backend.uid, nick: me.nick }), teamName: R.teamName(D, me.team) } : null,
        teamNames: Object.fromEntries(R.TEAMS.map((t) => [t, R.teamName(D, t)])),
        counts: counts(members),
        cur: board.cur || null, live: !!board.live,
        timer: R.timeLeft(board, now),
        allRevealed: R.allRevealed(D, board),
        // 交叉回饋開關沒開（也沒公布過）就不列給學員
        items: itemList(D, board, stateOf).filter((x) => x.kind !== 'review' || board.review || x.revealed),
        current: board.cur && me ? itemView(board.cur) : null,
        saving: pending.size,
        notes: notes.slice()
      };
    }
    const emit = () => { const v = view(); for (const fn of listeners) fn(v); };

    function subscribeTheirs() {
      const ids = me ? Object.keys(board.revealed || {}).filter((id) => board.revealed[id]) : [];
      if (me && board.live && board.cur && !ids.includes(board.cur)) ids.push(board.cur);
      ids.sort();
      const key = me ? me.team + ':' + ids.join(',') : '';
      if (key === theirsKey) return;
      theirsKey = key;
      if (unsubTheirs) unsubTheirs();
      unsubTheirs = null; theirs = {}; theirsLoaded = false;
      if (!me || !ids.length) return;
      unsubTheirs = backend.watchColl(P.cells, [['team', '==', R.otherTeam(me.team)], ['item', 'in', ids]], (x) => { theirs = x || {}; theirsLoaded = true; emit(); });
    }
    function onMine(x) {
      mine = { ...(x || {}) };
      loaded.mine = true;
      // 通知裡比較舊的版本不採用；通知裡還沒有的格子（剛由自己的交易建立）先用自己的
      for (const [cid, c] of Object.entries(mine)) {
        const k = latest.get(cid);
        if (k && revOf(c) < revOf(k)) mine[cid] = k; else latest.set(cid, c);
      }
      for (const [cid, k] of latest) if (!mine[cid]) mine[cid] = k;
      // 我認領的格子被別人接手：通知，沒存到的字附在通知裡讓他可以複製
      for (const cid of [...held]) {
        const c = mine[cid];
        if (c && c.by && c.by.uid === backend.uid) continue;
        held.delete(cid);
        const p = pending.get(cid);
        if (c && c.by && c.by.uid !== backend.uid) {
          note({ type: 'taken', item: c.item, key: c.key, label: R.labelOf(defOf(c.item), c.key), by: nameOf(c.by), text: p ? unsavedText(p.value) : '' });
          if (p) { clearTimeout(p.timer); pending.delete(cid); }
        } else if (c && !c.by && p && !releasing.has(cid)) {
          // 組員按了定案（確認「還有人在寫」），把我的認領清掉了：還沒存的字立刻附在通知裡，不要假裝已存
          note({ type: 'released', item: c.item, key: c.key, label: R.labelOf(defOf(c.item), c.key), by: '', text: unsavedText(p.value) });
          clearTimeout(p.timer); pending.delete(cid); silenced.add(cid);
        }
      }
      for (const [cid, c] of Object.entries(mine)) if (c && c.by && c.by.uid === backend.uid) held.add(cid);
      emit();
    }
    function start() {
      unsubs.forEach((u) => u && u()); unsubs = [];
      if (unsubMine) unsubMine(); unsubMine = null;
      if (unsubTheirs) unsubTheirs(); unsubTheirs = null; theirsKey = ''; theirs = {}; mine = {}; loaded.mine = false;
      unsubs.push(backend.watchDoc(P.board, (x) => {
        if (!x && loaded.board) { latest.clear(); mine = {}; } // 講師清空看板：版本紀錄一起清
        // 試作：正式連線的清空不刪主檔，改看輪次編號（從沒清空過＝0；清空最後一步寫新的編號）
        const round = (x && x.round) || 0;
        if (x && loaded.board && round !== seenRound) { latest.clear(); mine = {}; }
        seenRound = round;
        board = x || {}; loaded.board = true; subscribeTheirs(); emit();
      }));
      unsubs.push(backend.watchColl(P.members, [], (x) => {
        members = x || {}; loaded.members = true; nameOf = makeNames(D, members);
        // 看板被清空（本機模擬「清空看板」）後成員資料不見了：補回去，人數才不會變 0
        if (me && !members[backend.uid] && !healing) {
          healing = true;
          Promise.resolve(backend.set(P.member(backend.uid), { team: me.team, nick: me.nick || '', at: backend.now() })).catch(() => {}).then(() => { healing = false; });
        }
        emit();
      }));
      unsubs.push(backend.watchColl(P.teams, [], (x) => { teams = x || {}; loaded.teams = true; emit(); }));
      if (me) unsubMine = backend.watchColl(P.cells, [['team', '==', me.team]], onMine);
    }
    start();
    const tick = setInterval(emit, 1000);
    if (backend.onError) backend.onError(() => {
      const now = Date.now();
      if (now - lastErrAt < 15000) return; // 同一陣子只通知一次
      lastErrAt = now;
      note({ type: 'error', item: '', key: '', label: '連線', by: '', message: '有資料讀不到，請重新整理網頁；還是不行請跟講師說', text: '' });
      emit();
    });

    // 寫一格（說明欄或具體選擇）；回 { ok } 或 { error, holder }
    // opts.settle＝點選項：選完順便放手（手機上不一定會觸發離開輸入框）
    // opts.requireHeld＝自動存檔：一定要還是我認領才寫（被接手又放掉後，延遲的存檔不能蓋掉別人的新答案）
    // value 可以是函式 (伺服器上最新的值) => 新值：點複選在交易裡用最新資料算，兩支手機同時點不會互蓋
    async function writeCell(snap, item, key, value, opts) {
      const def = defOf(item);
      const pc = P.cell(item, snap.team, key); const pt = P.team(item, snap.team);
      let res = null;
      try {
        await backend.tx([pc, pt, P.board], ([cell, teamDoc, b]) => {
          const a = ctx(snap, item, key, b, teamDoc);
          if (opts && opts.requireHeld && !(cell && cell.by && cell.by.uid === backend.uid)) {
            res = { error: 'lost', holder: (cell && cell.by) || null }; return null;
          }
          const v = typeof value === 'function' ? value(cell ? cell.v : null, cell || null) : value;
          res = key === 'choice' ? R.setChoice(cell, a, def, v) : R.writeText(cell, a, v);
          if (res.error) return null;
          if (opts && opts.settle && res.doc && res.doc.by && res.doc.by.uid === backend.uid) {
            res = { doc: { ...res.doc, by: null, byAt: null } };
          }
          if (res.same) return null;
          res = { ...res, doc: bump(cell, res.doc) };
          const w = { [pc]: res.doc };
          const t = R.touchTeam(teamDoc, a); if (t) w[pt] = t;
          return w;
        });
      } catch (e) { return { error: errOf(e, 'network') }; }
      if (res && res.error) return { error: res.error, holder: res.holder ? nameOf(res.holder) : '' };
      if (res && !res.same && me && me.team === snap.team) applyLocal(R.cellId(item, snap.team, key), res.doc);
      return { ok: true };
    }
    const flushOne = (cid) => serial(cid, () => flushNow(cid));
    async function flushNow(cid) {
      const p = pending.get(cid);
      if (!p) return { ok: true };
      clearTimeout(p.timer); p.timer = null;
      if (!me || me.team !== p.team) { pending.delete(cid); return { ok: true }; } // 換組了：舊組的字在換組前已經存過或通知過
      const sent = p.value;
      const res = await writeCell(me, p.item, p.key, sent, { requireHeld: true });
      const cur = pending.get(cid);
      const again = () => { if (cur && !cur.timer) cur.timer = setTimeout(() => flushOne(cid), R.SAVE_MS); };
      if (res.error === 'network') {
        again(); // 網路斷了：字留著，等一下再試
      } else if (res.error) {
        // 被接手或這題已經鎖住：不再重試；字附在通知裡讓他可以複製（被接手的通知 onMine 已經發過就不重複）
        if (cur) { clearTimeout(cur.timer); pending.delete(cid); }
        held.delete(cid);
        if (cur || (res.error !== 'lost' && !silenced.has(cid))) {
          const last = cur ? cur.value : sent;
          note({ type: res.error === 'lost' ? 'lost' : 'blocked', item: p.item, key: p.key, label: R.labelOf(defOf(p.item), p.key), by: res.holder || '', message: res.error === 'lost' ? '' : res.error, text: unsavedText(last) });
        }
        silenced.delete(cid);
      } else if (cur && cur.value === sent) {
        pending.delete(cid);
      } else {
        again(); // 寫的時候又打了字：下一輪再存
      }
      emit();
      return res;
    }
    const flushItem = (item) => Promise.all([...pending.entries()].filter(([, p]) => p.item === item).map(([cid]) => flushOne(cid)));
    const flushAll = () => Promise.all([...pending.keys()].map((cid) => flushOne(cid)));
    function dropPending() { for (const p of pending.values()) clearTimeout(p.timer); pending.clear(); }

    return {
      uid: backend.uid,
      subscribe(fn) { listeners.add(fn); fn(view()); return () => listeners.delete(fn); },
      view,
      getItem: (id) => itemView(id),
      // 選組（暱稱可不填）；換組也用這個
      async join(team, nick) {
        if (!R.TEAMS.includes(team)) return { error: '請選 A 組或 B 組' };
        const saved = await flushAll();
        if (saved.some((r) => r && r.error === 'network')) return { error: '連線不穩，還有字沒存進去，請再試一次' };
        const next = { team, nick: R.clean(nick, R.LIMIT.nick).trim() };
        // 先寫成功才改本機：寫不進去時本機跟伺服器的組別不會對不上（規則看伺服器上的組別）
        // 用交易寫：離線時會馬上失敗（一般寫入離線時會一直等）
        const pm = P.member(backend.uid);
        try { await backend.tx([pm], () => ({ [pm]: { team, nick: next.nick, at: backend.now() } })); }
        catch (e) { return { error: errOf(e, '連線不穩，換組沒成功，請再試一次') }; }
        dropPending();
        me = next;
        LS.setItem(meKey, JSON.stringify(me));
        held.clear(); latest.clear(); start(); emit();
        return { ok: true };
      },
      async leave() {
        const saved = await flushAll();
        if (saved.some((r) => r && r.error === 'network')) return { error: '連線不穩，還有字沒存進去，請再試一次' };
        if (me) {
          const pm = P.member(backend.uid); const nick = me.nick || '';
          try { await backend.tx([pm], () => ({ [pm]: { team: null, nick, at: backend.now() } })); }
          catch (e) { return { error: errOf(e, '連線不穩，請再試一次') }; }
        }
        dropPending();
        LS.removeItem(meKey); me = null; held.clear(); latest.clear(); start(); emit();
        return { ok: true };
      },
      // 「我來寫」；force＝「我來接手」（畫面先做頁內確認）
      // expect＝確認時看到正在寫的人（uid）：交易裡已經換成別人（例如另一位組員先接手了）就不接，請他重新確認
      async claim(item, key, force, expect) {
        if (!me) return { error: '請先選組' };
        const snap = me;
        const pc = P.cell(item, snap.team, key); const pt = P.team(item, snap.team);
        const cid = R.cellId(item, snap.team, key);
        // 跟同一格的存檔、放手排同一個隊
        return serial(cid, async () => {
          let res = null;
          try {
            await backend.tx([pc, pt, P.board], ([cell, teamDoc, b]) => {
              const a = ctx(snap, item, key, b, teamDoc);
              if (force && expect && cell && cell.by && cell.by.uid !== expect && cell.by.uid !== backend.uid) {
                res = { error: '欄位狀態已變更，請重新確認' }; return null;
              }
              res = R.claim(cell, a, !!force);
              if (res.error || res.same) return null;
              res = { ...res, doc: bump(cell, res.doc) };
              const w = { [pc]: res.doc };
              const t = R.touchTeam(teamDoc, a); if (t) w[pt] = t;
              return w;
            });
          } catch (e) { return { error: errOf(e, '連線不穩，請再按一次') }; }
          if (res.error) return { error: res.error, holder: res.holder ? nameOf(res.holder) : '' };
          if (me && me.team === snap.team) { if (!res.same) applyLocal(cid, res.doc); held.add(cid); emit(); }
          return { ok: true, took: res.took ? nameOf(res.took) : '' };
        });
      },
      // 打字：畫面先顯示，最多每 2.5 秒寫一次（說明欄的 value 是字串；具體選擇的「其他」或數字傳物件）
      type(item, key, value) {
        if (!me) return;
        const cid = R.cellId(item, me.team, key);
        let p = pending.get(cid);
        if (!p) { p = { item, key, team: me.team, value, timer: null }; pending.set(cid, p); }
        p.value = value;
        if (!p.timer) p.timer = setTimeout(() => flushOne(cid), R.SAVE_MS);
        emit();
      },
      // 離開輸入框時立刻存
      flush(item, key) { return me ? flushOne(R.cellId(item, me.team, key)) : Promise.resolve({ ok: true }); },
      flushAll,
      // 點選項（沒人在改就直接寫）；value：{ pick:'選項' }、{ pick:null, other:'' }、{ n:數字 }，
      //   或函式 (目前的值) => 新值（複選請用函式：在交易裡拿伺服器上最新的值來算，兩人同時點不會互蓋）
      // opts.keep＝還在「其他」輸入框裡打字，先不要放手（離開輸入框時會放）
      async pick(item, value, opts) {
        if (!me) return { error: '請先選組' };
        const snap = me;
        const cid = R.cellId(item, snap.team, 'choice');
        const multi = ((defOf(item) || {}).choice || {}).type === 'multi';
        const p = pending.get(cid); const start = p ? p.value : undefined;
        if (p) { clearTimeout(p.timer); p.timer = null; } // 先不清：寫失敗時「其他」的字還在
        let merged = false;
        const res = await serial(cid, () => {
          const pp = pending.get(cid);
          const fn = (cur, cell) => {
            let base = cur; merged = false;
            // 我還認領著、手上有還沒存的「其他」字：把字併進伺服器上最新的值（勾選以最新的為準）
            if (pp && cell && cell.by && cell.by.uid === backend.uid) {
              base = multi ? { picks: (cur && cur.picks) || [], other: pp.value && pp.value.other != null ? pp.value.other : (cur ? cur.other : null) } : pp.value;
              merged = true;
            }
            return settleOther(typeof value === 'function' ? value(base) : value);
          };
          return writeCell(snap, item, 'choice', fn, { settle: !(opts && opts.keep) });
        });
        const cur = pending.get(cid);
        if (cur) {
          const label = R.labelOf(defOf(item), 'choice');
          if (!res.error && cur === p && cur.value === start) {
            pending.delete(cid);
            // 已經不是我認領（被接手過）：字沒併進去，放進通知可以複製
            if (!merged && typeof value === 'function' && unsavedText(cur.value).trim()) note({ type: 'lost', item, key: 'choice', label, by: '', text: unsavedText(cur.value) });
          } else if (!res.error || res.error === 'network') {
            if (!cur.timer) cur.timer = setTimeout(() => flushOne(cid), R.SAVE_MS);
          } else {
            // 權限被擋、題目鎖了等：不再重試，字放進通知
            clearTimeout(cur.timer); pending.delete(cid);
            if (unsavedText(cur.value).trim()) note({ type: 'blocked', item, key: 'choice', label, by: res.holder || '', message: res.error, text: unsavedText(cur.value) });
          }
        }
        emit();
        return res.error === 'network' ? { error: '連線不穩，請再按一次' } : res;
      },
      // 「寫好了」：先存再放手
      async done(item, key) {
        if (!me) return { ok: true };
        const cid = R.cellId(item, me.team, key);
        if (key === 'choice') {
          // 點了「其他」卻沒填字：收起來，不要整組一直開著空白框
          const p = pending.get(cid);
          const cur = p ? p.value : mine[cid] && mine[cid].v;
          const settled = settleOther(cur);
          if (settled !== cur) {
            if (p) p.value = settled; else pending.set(cid, { item, key, team: me.team, value: settled, timer: null });
          }
        }
        const r = await flushOne(cid);
        if (r.error === 'network') return { error: '連線不穩，字還沒存進去，請再按一次「寫好了」' };
        if (r.error) return r;
        return serial(cid, async () => {
          if (pending.has(cid)) { // 存的時候又打了字：先存完再放手
            const r2 = await flushNow(cid);
            if (r2.error === 'network') return { error: '連線不穩，字還沒存進去，請再按一次「寫好了」' };
            if (r2.error) return r2;
            if (pending.has(cid)) return { error: '還在存，請再按一次「寫好了」' };
          }
          return releaseNow(item, key);
        });
      },
      release(item, key) { return me ? serial(R.cellId(item, me.team, key), () => releaseNow(item, key)) : Promise.resolve({ ok: true }); },
      // 沒存到的字放進通知（可以複製），例如認領輸給組員時已經打的字
      rescue(item, key, text) {
        if (!text || !String(text).trim()) return;
        note({ type: 'lost', item, key, label: R.labelOf(defOf(item), key), by: '', text: String(text) });
        emit();
      },
      // 不存了（例如數字填超過範圍）：丟掉還沒送出的字，保留原本存好的
      discard(item, key) {
        if (!me) return;
        const cid = R.cellId(item, me.team, key);
        const p = pending.get(cid); if (p) { clearTimeout(p.timer); pending.delete(cid); }
        emit();
      },
      // 「我們組定案」：回 { ok }、{ error } 或 { confirm:{ empty:[欄名], holders:[{label,name}] } }（確認後帶 { confirmed:true } 再呼叫）
      async finalize(item, opts) {
        if (!me) return { error: '請先選組' };
        const seq0 = noteSeq;
        const saved = await flushItem(item);
        if (saved.some((r) => r && r.error === 'network')) return { error: '連線不穩，還有字沒存進去，請再按一次' };
        if (saved.some((r) => r && r.error)) return { error: '有內容沒存進去，請先看一下通知、確認答案後再按定案' };
        // 等存檔期間被接手、字沒存到（已放進通知）：不定案
        if (notes.some((n) => n.id > seq0 && n.item === item && ['lost', 'blocked', 'released', 'taken'].includes(n.type))) return { error: '有內容沒存到（看通知），請確認答案後再按一次「我們組定案」' };
        if (!me) return { error: '請先選組' };
        const snap = me;
        const def = defOf(item); const keys = R.keysOf(def);
        const pt = P.team(item, snap.team);
        const pcs = keys.map((k) => P.cell(item, snap.team, k));
        // 確認時看到的內容（畫面可以直接把 confirm 傳回來）：確認期間又多了空欄或有人開始寫，會再問一次
        const conf = opts && opts.confirmed;
        const confirmed = conf && typeof conf === 'object'
          ? { empty: conf.empty || [], holders: (conf.holders || []).map((h) => (typeof h === 'string' ? h : h.key + ':' + h.uid)) }
          : conf;
        let res = null;
        try {
          await backend.tx([pt, P.board].concat(pcs), ([teamDoc, b, ...cs]) => {
            const cells = {}; keys.forEach((k, i) => { if (cs[i]) cells[k] = cs[i]; });
            const a = ctx(snap, item, null, b, teamDoc);
            res = R.finalize(teamDoc, cells, a, def, { ...(opts || {}), confirmed });
            if (res.error) return null;
            const w = { [pt]: res.doc };
            for (const k of res.releases) w[P.cell(item, snap.team, k)] = bump(cells[k], { ...cells[k], by: null, byAt: null });
            return w;
          });
        } catch (e) { return { error: errOf(e, '連線不穩，請再按一次') }; }
        if (res.error === 'confirm') return { confirm: { empty: res.empty, holders: res.holders.map((h) => ({ label: h.label, name: nameOf(h.by), key: h.key, uid: h.by.uid })) } };
        if (res.error) return { error: res.message || res.error };
        held.clear();
        return { ok: true };
      },
      async unfinalize(item) {
        if (!me) return { error: '請先選組' };
        const snap = me;
        const pt = P.team(item, snap.team);
        let res = null;
        try {
          await backend.tx([pt, P.board], ([teamDoc, b]) => {
            res = R.unfinalize(teamDoc, ctx(snap, item, null, b, teamDoc));
            return res.error || res.same ? null : { [pt]: res.doc };
          });
        } catch (e) { return { error: errOf(e, '連線不穩，請再按一次') }; }
        return res.error ? { error: res.error } : { ok: true };
      },
      dismiss(id) { notes = notes.filter((n) => n.id !== id); emit(); },
      stop() { clearInterval(tick); unsubs.forEach((u) => u && u()); if (unsubMine) unsubMine(); if (unsubTheirs) unsubTheirs(); for (const p of pending.values()) clearTimeout(p.timer); }
    };
    // 放手（函式宣告會提前，上面的 done／release 用得到）
    // 放手（呼叫的地方要排在同一格的隊裡：release／done）
    async function releaseNow(item, key) {
      if (!me) return { ok: true };
      const snap = me;
      const pc = P.cell(item, snap.team, key);
      const cid = R.cellId(item, snap.team, key);
      let res = null;
      releasing.add(cid);
      try {
        await backend.tx([pc, P.team(item, snap.team), P.board], ([cell, teamDoc, b]) => {
          // 題目已經公布、換題或已定案：這一格本來就鎖住了，不用（也寫不進去）放手
          if (R.editBlock(b || {}, item, teamDoc)) { res = { same: true }; return null; }
          res = R.release(cell, backend.uid);
          if (res.error || res.same) return null;
          res = { ...res, doc: bump(cell, res.doc) };
          return { [pc]: res.doc };
        });
      } catch (e) { return { error: errOf(e, '連線不穩，請再按一次') }; } finally { releasing.delete(cid); }
      held.delete(cid);
      if (!res.error && !res.same && me && me.team === snap.team) { applyLocal(cid, res.doc); emit(); }
      return res.error ? { error: res.error } : { ok: true };
    }
  }

  // ---------- 講師（控制＋投影） ----------
  function createTeacher(backend, D) {
    const P = paths(backend);
    let board = {}; let members = {}; let teams = {}; let cells = {}; let isHost = backend.kind !== 'firebase';
    const loaded = { board: false, members: false, teams: false, cells: false, host: backend.kind !== 'firebase' };
    let error = '';
    const listeners = new Set();
    let nameOf = makeNames(D, members);
    const unsubs = [];

    const stateOf = (item, t) => {
      const def = R.itemOf(D, item).def;
      return R.teamState(teams[R.teamId(item, t)], R.keysOf(def).map((k) => cells[R.cellId(item, t, k)]));
    };
    const itemView = (id) => buildItem(D, board, id, {
      teamDoc: (t) => teams[R.teamId(id, t)] || null,
      visible: () => true,
      editable: () => false,
      cell: (t, k) => cells[R.cellId(id, t, k)] || null,
      pending: () => null
    }, null, nameOf);
    function view() {
      const now = backend.now();
      const list = itemList(D, board, stateOf).map((x) => {
        const iv = itemView(x.id);
        x.progress = Object.fromEntries(R.TEAMS.map((t) => [t, { filled: iv.teams[t].filled, total: iv.teams[t].total, writers: iv.teams[t].writers }]));
        return x;
      });
      const people = Object.entries(members).filter(([, m]) => m && R.TEAMS.includes(m.team))
        .map(([u, m]) => ({ team: m.team, name: nameOf({ uid: u, nick: m.nick }) }));
      return {
        ready: loaded.board && loaded.members && loaded.teams && loaded.cells && loaded.host,
        error, // 讀不到資料（缺索引、規則擋下、斷線）
        kind: backend.kind, boardId: backend.boardId, now, needsCode: loaded.host && !isHost, // 還沒問到講師身分前不要先閃登入表單
        title: D.title, course: D.course || '', rule: D.rule || '',
        teamNames: Object.fromEntries(R.TEAMS.map((t) => [t, R.teamName(D, t)])),
        counts: counts(members), people,
        cur: board.cur || null, live: !!board.live,
        timer: R.timeLeft(board, now),
        allRevealed: R.allRevealed(D, board),
        hasReview: !!D.review, reviewOn: !!board.review, canReview: R.reviewAvailable(D, board),
        prevId: R.neighbor(D, board, -1), nextId: R.neighbor(D, board, 1),
        items: list,
        current: board.cur ? itemView(board.cur) : null,
        canReset: !!backend.reset
      };
    }
    const emit = () => { const v = view(); for (const fn of listeners) fn(v); };
    unsubs.push(backend.watchDoc(P.board, (x) => { board = x || {}; loaded.board = true; emit(); }));
    unsubs.push(backend.watchColl(P.members, [], (x) => { members = x || {}; loaded.members = true; nameOf = makeNames(D, members); emit(); }));
    unsubs.push(backend.watchColl(P.teams, [], (x) => { teams = x || {}; loaded.teams = true; emit(); }));
    unsubs.push(backend.watchColl(P.cells, [], (x) => { cells = x || {}; loaded.cells = true; emit(); }));
    if (backend.kind === 'firebase') unsubs.push(backend.watchDoc(P.host(backend.uid), (x) => { isHost = !!x; loaded.host = true; emit(); }));
    if (backend.onError) backend.onError(() => { error = '有資料讀不到，請重新整理網頁'; emit(); });
    const tick = setInterval(emit, 1000);

    // 改看板主檔：fn(b, 組狀態) 回 { doc } / { error } / { confirm }
    async function txBoard(fn, item) {
      let res = null;
      const extra = item ? R.TEAMS.map((t) => P.team(item, t)) : [];
      try {
        await backend.tx([P.board].concat(extra), ([b, ...tds]) => {
          const td = {}; R.TEAMS.forEach((t, i) => { td[t] = tds[i] || null; });
          res = fn(b || {}, td);
          return res.error || res.same ? null : { [P.board]: res.doc };
        });
      } catch (e) {
        if (backend.kind === 'firebase' && !isHost) return { error: '請先輸入講師碼' };
        const code = e && e.code;
        if (code === 'permission-denied' || code === 'unauthenticated') return { error: '沒有權限：請重新整理網頁、再輸入一次講師碼' };
        if (code && !['unavailable', 'deadline-exceeded', 'aborted', 'cancelled', 'internal', 'unknown'].includes(code)) return { error: '操作失敗（' + code + '），請重新整理網頁' };
        return { error: '連線不穩，請再按一次' };
      }
      if (res.error === 'confirm') {
        const c = {};
        if (res.notFinal) { c.notFinal = res.notFinal.map((t) => R.teamName(D, t)); c.notFinalIds = res.notFinal; }
        return { confirm: c };
      }
      return res.error ? { error: res.error } : { ok: true };
    }
    const open = (id) => txBoard((b) => R.openItem(b, D, id, backend.now()));
    // item＝講師按下去時畫面上的題目：資料庫裡已經換題（畫面還沒跟上）就不要套到別題
    // 畫面上還沒開題（item 是 null）但資料庫已經開題，也算換題了
    const onCur = (item, fn) => (b, td) => ((b.cur || null) !== (item || null) ? { error: '題目已經切換，請看一下畫面再按一次' } : fn(b, td));
    return {
      subscribe(fn) { listeners.add(fn); fn(view()); return () => listeners.delete(fn); },
      view,
      getItem: (id) => itemView(id),
      // Firebase 模式：講師碼對了才能控制（碼寫在 Firestore 安全規則裡，網頁裡沒有）
      login(code) { return backend.set(P.host(backend.uid), { code: R.clean(code, 40).trim(), at: backend.now() }).then(() => ({ ok: true }), () => ({ error: '講師碼不對' })); },
      // 開第 N 題（跳題、回上一題也用這個）；交叉回饋要用 setReview 開
      open,
      // 交叉回饋開關（預設關）：所有題目都公布後才能打開；打開就切到交叉回饋，關掉學員就看不到
      setReview(on) { return txBoard((b) => R.setReview(b, D, !!on, backend.now())); },
      next() { const id = R.neighbor(D, board, 1); return id ? open(id) : Promise.resolve({ error: '已經是最後一題' }); },
      prev() { const id = R.neighbor(D, board, -1); return id ? open(id) : Promise.resolve({ error: '已經是第一題' }); },
      // 同時公布：兩組沒都定案時回 confirm:{notFinal:[組名]}，確認後帶 { force:true }
      // opts.force：true 或確認當下沒定案的組別（confirm.notFinalIds）
      reveal(id, opts) { return txBoard(onCur(id, (b, td) => R.reveal(b, id, td, backend.now(), opts && opts.force)), id); },
      setLive(on, item) { return txBoard(onCur(item, (b) => R.setLive(b, on))); },
      pause(item) { return txBoard(onCur(item, (b) => R.pauseTimer(b, backend.now()))); },
      resume(item) { return txBoard(onCur(item, (b) => R.resumeTimer(b, backend.now()))); },
      extend(sec, item) { return txBoard(onCur(item, (b) => R.extendTimer(b, sec || 60, backend.now()))); },
      restart(item) { return txBoard(onCur(item, (b) => R.restartTimer(b, D, backend.now()))); },
      exportMarkdown() { return R.exportMarkdown(D, board, cells, teams, { date: new Date(backend.now()).toLocaleString('zh-TW', { hour12: false }) }); },
      reset: backend.reset ? () => backend.reset() : null,
      stop() { clearInterval(tick); unsubs.forEach((u) => u && u()); }
    };
  }

  const api = { connect, boardIdFrom, createMockBackend, createFirebaseBackend, createStudent, createTeacher, makeNames, buildItem, PFX, DEFAULT_BOARD };
  root.BoardNet = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
