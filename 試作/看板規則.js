/* 討論看板：規則（純函式，不碰網路、不碰畫面）。
 * 給誰用：12/20 Level II 課程兩組討論看板（學員手機、講師筆電投影）。
 * 「能不能改、能不能定案、能不能公布、誰看得到什麼」都在這裡判斷；連線層（看板連線.js）只負責讀寫。
 * 測試：node --test test_看板規則.mjs
 *
 * 資料長相（路徑以 boards/{看板代號} 為根）：
 *   看板主檔 boards/{b}          ：{ cur, live, review, opened{題:時間}, revealed{題:時間}, forced{題:[沒定案的組]}, timer }
 *           review＝交叉回饋開關（預設關；所有題目都公布後講師才能打開）
 *   欄位    boards/{b}/cells/{題}__{組}__{欄}：{ item, team, key, v, by{uid,nick}|null, byAt, ed{uid,nick}, at }
 *           欄 'choice' 是具體選擇：單選 { pick:'選項文字' } 或 { pick:null, other:'自填' }；
 *           複選 { picks:['選項',…], other:'自填'|null }（exclusive 裡的選項不能跟別的一起選）；數字 { n:整數 }
 *   組狀態  boards/{b}/teams/{題}__{組}：{ item, team, state:'writing'|'final', finalAt, finalBy, at }
 *   成員    boards/{b}/members/{uid}：{ team:'A'|'B'|null, nick, at }
 */
(function (root) {
  'use strict';

  const TEAMS = ['A', 'B'];
  const REVIEW = 'review';
  const LIMIT = { text: 800, other: 40, nick: 12 };
  const SAVE_MS = 2500;      // 邊打邊存：最多每 2.5 秒寫一次
  const REVIEW_MIN = 8;      // 交叉回饋沒有寫建議時間時用 8 分鐘

  const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  // 去掉看不見的控制字元（換行、tab 保留），再截長度
  const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max);
  // 比較用：去空白、全形英數轉半形、英文不分大小寫
  const norm = (s) => String(s == null ? '' : s)
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/g, '').toLowerCase();

  function teamName(D, t) {
    const i = TEAMS.indexOf(t);
    return (D && D.groups && D.groups[i]) || (t + ' 組');
  }
  const otherTeam = (t) => (t === 'A' ? 'B' : t === 'B' ? 'A' : null);

  // 題目清單：題目檔的所有題目＋最後的交叉回饋（有寫 review 才有）
  function items(D) {
    const qs = ((D && D.questions) || []).map((q, i) => ({ id: q.id, no: q.no || i + 1, kind: 'q', def: q }));
    if (D && D.review) qs.push({ id: REVIEW, no: qs.length + 1, kind: 'review', def: D.review });
    return qs;
  }
  const itemOf = (D, id) => items(D).find((x) => x.id === id) || null;
  const questionIds = (D) => items(D).filter((x) => x.kind === 'q').map((x) => x.id);
  const keysOf = (def) => (def && def.choice ? ['choice'] : []).concat(((def && def.fields) || []).map((f) => f.key));
  const minutesOf = (def) => (Number(def && def.minutes) > 0 ? Number(def.minutes) : REVIEW_MIN);
  const cellId = (item, team, key) => `${item}__${team}__${key}`;
  const teamId = (item, team) => `${item}__${team}`;
  const labelOf = (def, key) => {
    if (key === 'choice') return (def && def.choice && def.choice.label) || '具體選擇';
    const f = ((def && def.fields) || []).find((x) => x.key === key);
    return f ? f.label : key;
  };

  // ---------- 具體選擇 ----------
  function numRange(choice) {
    const min = Number.isInteger(choice.min) ? choice.min : 0;
    const max = Number.isInteger(choice.max) ? choice.max : 999;
    return { min, max };
  }
  // 整理學員送來的選擇；回 { value } 或 { error }。value 為 null 表示清空
  function cleanChoice(choice, raw) {
    if (!choice) return { error: '這一題沒有具體選擇' };
    if (raw == null) return { value: null };
    if (typeof raw !== 'object') return { error: '選擇的格式不對' };
    if (choice.type === 'number') {
      if (raw.n == null || String(raw.n).trim() === '') return { value: null }; // 純空白不能當成 0
      const n = typeof raw.n === 'number' ? raw.n : Number(String(raw.n).trim());
      const { min, max } = numRange(choice);
      if (!Number.isInteger(n) || n < min || n > max) return { error: `請填 ${min}～${max} 的整數` };
      return { value: { n } };
    }
    if (choice.type === 'multi') {
      const opts = choice.options || [];
      const raws = Array.isArray(raw.picks) ? raw.picks : [];
      if (raws.some((p) => !opts.includes(p))) return { error: '沒有這個選項' };
      const picks = opts.filter((o) => raws.includes(o)); // 照選項順序、去掉重複
      let other = null;
      if (raw.other != null) {
        if (!choice.other) return { error: '這一題沒有「其他」' };
        other = clean(raw.other, LIMIT.other);
      }
      const ex = (choice.exclusive || []).filter((o) => picks.includes(o));
      if (ex.length && (picks.length > 1 || (other != null && norm(other) !== ''))) return { error: `「${ex[0]}」不能跟其他選項一起選` };
      if (!picks.length && other == null) return { value: null };
      return { value: { picks, other } };
    }
    if (raw.pick == null) {
      if (raw.other == null) return { value: null };
      if (!choice.other) return { error: '這一題沒有「其他」' };
      return { value: { pick: null, other: clean(raw.other, LIMIT.other) } };
    }
    if (!((choice.options || []).includes(raw.pick))) return { error: '沒有這個選項' };
    return { value: { pick: raw.pick } };
  }
  function choiceFilled(choice, v) {
    if (!choice || !v) return false;
    if (choice.type === 'number') return Number.isInteger(v.n);
    if (choice.type === 'multi') return (Array.isArray(v.picks) && v.picks.length > 0) || norm(v.other) !== '';
    if (v.pick != null) return true;
    return norm(v.other) !== '';
  }
  function choiceText(choice, v) {
    if (!choiceFilled(choice, v)) return '';
    if (choice.type === 'number') return String(v.n);
    if (choice.type === 'multi') return multiParts(v).join('、');
    return v.pick != null ? v.pick : '其他：' + String(v.other).trim();
  }
  // 複選拆成一項一項（「其他」寫成「其他：…」）
  function multiParts(v) {
    const out = (v && Array.isArray(v.picks) ? v.picks : []).slice();
    if (v && norm(v.other) !== '') out.push('其他：' + String(v.other).trim());
    return out;
  }
  // 複選比對：共同、只有 A、只有 B（「其他」去空白後比）
  function compareMulti(a, b) {
    const pa = multiParts(a); const pb = multiParts(b);
    const nb = pb.map(norm); const na = pa.map(norm);
    return {
      common: pa.filter((x) => nb.includes(norm(x))),
      onlyA: pa.filter((x) => !nb.includes(norm(x))),
      onlyB: pb.filter((x) => !na.includes(norm(x)))
    };
  }
  // 複選點一下：exclusive（例如「不需要」）跟別的互斥
  function toggleMulti(choice, v, option) {
    const picks = (v && Array.isArray(v.picks) ? v.picks : []).slice();
    let other = v && v.other != null ? v.other : null;
    const ex = choice.exclusive || [];
    let next;
    if (picks.includes(option)) next = picks.filter((x) => x !== option);
    else if (ex.includes(option)) { next = [option]; other = null; }
    else next = picks.filter((x) => !ex.includes(x)).concat([option]);
    return { picks: (choice.options || []).filter((o) => next.includes(o)), other };
  }
  // 複選打開／關掉「其他」
  function toggleOther(choice, v, on) {
    const ex = choice.exclusive || [];
    const picks = (v && Array.isArray(v.picks) ? v.picks : []).filter((x) => !on || !ex.includes(x));
    return { picks, other: on ? (v && v.other != null ? v.other : '') : null };
  }
  // 兩組的具體選擇一樣嗎？有一組沒填回 null（複選要完全一樣才算一樣）
  function sameChoice(choice, a, b) {
    if (!choiceFilled(choice, a) || !choiceFilled(choice, b)) return null;
    if (choice.type === 'number') return a.n === b.n;
    if (choice.type === 'multi') { const c = compareMulti(a, b); return !c.onlyA.length && !c.onlyB.length; }
    if (a.pick != null || b.pick != null) return a.pick === b.pick;
    return norm(a.other) === norm(b.other);
  }
  const textFilled = (v) => norm(v) !== '';
  function cellFilled(def, key, cell) {
    if (!cell) return false;
    return key === 'choice' ? choiceFilled(def.choice, cell.v) : textFilled(cell.v);
  }

  // ---------- 能不能改 ----------
  // 回 null＝可以改；否則回原因（給畫面直接顯示）
  function editBlock(board, item, teamDoc) {
    if (!board || board.cur !== item) return '這一題現在沒有開放作答';
    if (own(board.revealed, item) && board.revealed[item]) return '這一題已經公布，不能再改';
    if (teamDoc && teamDoc.state === 'final') return '你們組已經定案；要改請先按「取消定案」';
    return null;
  }
  const blankCell = (item, team, key) => ({ item, team, key, v: null, by: null, byAt: null, ed: null, at: null });
  const who = (a) => ({ uid: a.uid, nick: clean(a.nick, LIMIT.nick) });

  // 第一次有人動手就建組狀態（對方組才看得到「撰寫中」）
  function touchTeam(teamDoc, a) {
    if (teamDoc) return null;
    return { item: a.item, team: a.team, state: 'writing', finalAt: null, finalBy: null, at: a.now };
  }

  // 認領「我來寫」；force＝「我來接手」
  // a = { board, teamDoc, item, team, key, uid, nick, now }
  function claim(cell, a, force) {
    const err = editBlock(a.board, a.item, a.teamDoc);
    if (err) return { error: err };
    const base = cell || blankCell(a.item, a.team, a.key);
    if (base.by && base.by.uid === a.uid) return { doc: base, same: true };
    if (base.by && !force) return { error: 'held', holder: base.by };
    return { doc: { ...base, by: who(a), byAt: a.now }, took: base.by || null };
  }
  // 放手（寫好了）；any＝定案時一併清掉所有人的認領
  function release(cell, uid, any) {
    if (!cell || !cell.by) return { doc: cell, same: true };
    if (cell.by.uid !== uid && !any) return { error: '這一欄不是你在寫' };
    return { doc: { ...cell, by: null, byAt: null } };
  }
  // 寫說明欄：一定要是認領的人
  function writeText(cell, a, text) {
    const err = editBlock(a.board, a.item, a.teamDoc);
    if (err) return { error: err };
    if (!cell || !cell.by || cell.by.uid !== a.uid) return { error: 'lost', holder: (cell && cell.by) || null };
    const v = clean(text, LIMIT.text);
    if (cell.v === v) return { doc: cell, same: true };
    return { doc: { ...cell, v, ed: who(a), at: a.now } };
  }
  // 具體選擇：沒人佔著或自己佔著就能直接點（點選項是一次完成的動作）；別人正在改就要先接手
  function setChoice(cell, a, def, raw) {
    const err = editBlock(a.board, a.item, a.teamDoc);
    if (err) return { error: err };
    const base = cell || blankCell(a.item, a.team, 'choice');
    if (base.by && base.by.uid !== a.uid) return { error: 'held', holder: base.by };
    const c = cleanChoice(def && def.choice, raw);
    if (c.error) return { error: c.error };
    if (JSON.stringify(base.v) === JSON.stringify(c.value)) return { doc: base, same: true };
    return { doc: { ...base, v: c.value, ed: who(a), at: a.now } };
  }

  // ---------- 定案 ----------
  // cells：{欄: cell}；opts.confirmed＝已經在頁內確認過「有空欄／有人還在寫」
  //   confirmed 可以是 { empty:[欄名], holders:['欄:uid'] }（確認當下看到的）：確認期間又多了空欄或有人開始寫，要再確認一次
  const confirmedCovers = (c, empty, holders) => c === true || (!!c && typeof c === 'object'
    && empty.every((x) => (c.empty || []).includes(x))
    && holders.every((h) => (c.holders || []).includes(h.key + ':' + h.by.uid)));
  function finalize(teamDoc, cells, a, def, opts) {
    const err = editBlock(a.board, a.item, teamDoc);
    if (err) return { error: err };
    cells = cells || {};
    if (def.choice && !choiceFilled(def.choice, cells.choice && cells.choice.v)) {
      return { error: 'choice', message: `請先選「${labelOf(def, 'choice')}」再定案` };
    }
    const fields = def.fields || [];
    const empty = fields.filter((f) => !textFilled(cells[f.key] && cells[f.key].v)).map((f) => f.label);
    if (!def.choice && fields.length && empty.length === fields.length) return { error: 'empty-all', message: '至少寫一欄再定案' };
    const holders = keysOf(def).filter((k) => cells[k] && cells[k].by && cells[k].by.uid !== a.uid)
      .map((k) => ({ key: k, label: labelOf(def, k), by: cells[k].by }));
    if ((empty.length || holders.length) && !confirmedCovers(opts && opts.confirmed, empty, holders)) return { error: 'confirm', empty, holders };
    const base = teamDoc || { item: a.item, team: a.team, at: a.now };
    const doc = { ...base, state: 'final', finalAt: a.now, finalBy: who(a) };
    // 定案時清掉所有認領（之後要改得先取消定案、再按「我來寫」）
    const releases = keysOf(def).filter((k) => cells[k] && cells[k].by);
    return { doc, releases };
  }
  function unfinalize(teamDoc, a) {
    const b = a.board || {};
    if (own(b.revealed, a.item) && b.revealed[a.item]) return { error: '這一題已經公布，不能取消定案' };
    if (b.cur !== a.item) return { error: '這一題現在沒有開放作答' };
    if (!teamDoc || teamDoc.state !== 'final') return { doc: teamDoc, same: true };
    return { doc: { ...teamDoc, state: 'writing', finalAt: null, finalBy: null, undoBy: who(a), undoAt: a.now } };
  }

  // ---------- 講師：開題、公布、計時 ----------
  function newTimer(item, minutes, now) {
    return { item, total: minutes * 60, endsAt: now + minutes * 60000, left: null };
  }
  const isRevealed = (board, id) => !!(board && own(board.revealed, id) && board.revealed[id]);
  const allRevealed = (D, board) => questionIds(D).every((id) => isRevealed(board, id));
  const unrevealedNos = (D, b) => items(D).filter((x) => x.kind === 'q' && !isRevealed(b, x.id)).map((x) => x.no);
  // 交叉回饋開關能不能打開：題目檔有交叉回饋、而且所有題目都公布了
  const reviewAvailable = (D, board) => !!(D && D.review) && allRevealed(D, board);
  // 開某一題（跳題、回上一題也用這個）；交叉回饋要先用開關打開（setReview）
  function openItem(board, D, id, now) {
    const it = itemOf(D, id);
    if (!it) return { error: '沒有這一題' };
    const b = board || {};
    if (it.kind === 'review' && !b.review) return { error: '交叉回饋還沒開放（所有題目公布後，講師打開「交叉回饋」開關）' };
    const opened = { ...(b.opened || {}) };
    if (!opened[id]) opened[id] = now;
    // 切走一題還沒公布的題目：剩下的秒數記起來，切回來接著倒數（不重算）
    const saved = { ...(b.saved || {}) };
    const t = b.timer;
    if (t && t.item && t.item !== id && !isRevealed(b, t.item)) saved[t.item] = Math.max(0, t.left != null ? t.left : Math.ceil((t.endsAt - now) / 1000));
    let timer;
    if (isRevealed(b, id)) timer = null;
    else if (t && t.item === id) timer = t;
    else if (saved[id] != null) { timer = { item: id, total: minutesOf(it.def) * 60, endsAt: now + saved[id] * 1000, left: null }; delete saved[id]; }
    else timer = newTimer(id, minutesOf(it.def), now);
    // 換到別題就自動關掉即時互看（免得講師忘了關，下一題一開兩組就互看）
    const live = b.cur === id ? !!b.live : false;
    return { doc: { ...b, cur: id, opened, timer, live, saved } };
  }
  // 交叉回饋開關：打開＝開放並切到交叉回饋；關掉＝學員看不到（正在交叉回饋就回到最後一題）
  function setReview(board, D, on, now) {
    const b = board || {};
    if (!on) {
      if (!b.review) return { doc: b, same: true };
      const doc = { ...b, review: false };
      if (b.cur === REVIEW) { const qs = questionIds(D); doc.cur = qs[qs.length - 1] || null; doc.timer = null; doc.live = false; }
      return { doc };
    }
    if (!(D && D.review)) return { error: '題目檔沒有交叉回饋' };
    const left = unrevealedNos(D, b);
    if (left.length) return { error: `還有第 ${left.join('、')} 題沒公布；所有題目都公布後才能開交叉回饋`, left };
    if (b.review && b.cur === REVIEW) return { doc: b, same: true };
    return openItem({ ...b, review: true }, D, REVIEW, now);
  }
  // 上一題／下一題（交叉回饋開關沒開時跳過它）
  function neighbor(D, board, dir) {
    const list = items(D).filter((x) => x.kind !== 'review' || (board && board.review));
    const i = list.findIndex((x) => x.id === (board && board.cur));
    if (i < 0) return dir > 0 ? (list[0] && list[0].id) || null : null;
    const j = i + (dir > 0 ? 1 : -1);
    return j >= 0 && j < list.length ? list[j].id : null;
  }
  // teamDocs：{A: 組狀態, B: 組狀態}；兩組都定案才公布，否則要頁內確認（force＝時間到直接公布）
  //   force 可以是確認當下沒定案的組別陣列：確認期間又有一組取消定案，要再確認一次
  function reveal(board, id, teamDocs, now, force) {
    const b = board || {};
    if (isRevealed(b, id)) return { doc: b, same: true };
    if (!(b.opened && b.opened[id])) return { error: '這一題還沒開放' };
    const notFinal = TEAMS.filter((t) => !(teamDocs && teamDocs[t] && teamDocs[t].state === 'final'));
    const forced = force === true || (Array.isArray(force) && notFinal.every((t) => force.includes(t)));
    if (notFinal.length && !forced) return { error: 'confirm', notFinal };
    const doc = { ...b, revealed: { ...(b.revealed || {}), [id]: now } };
    if (notFinal.length) doc.forced = { ...(b.forced || {}), [id]: notFinal };
    if (b.timer && b.timer.item === id) doc.timer = null;
    return { doc };
  }
  const setLive = (board, on) => ({ doc: { ...(board || {}), live: !!on } });

  function timeLeft(board, now) {
    const t = board && board.timer;
    if (!t) return null;
    if (t.left != null) return { item: t.item, total: t.total, left: Math.max(0, t.left), running: false, paused: true, over: t.left <= 0 };
    const left = Math.max(0, Math.ceil((t.endsAt - now) / 1000));
    return { item: t.item, total: t.total, left, running: left > 0, paused: false, over: left <= 0 };
  }
  function pauseTimer(board, now) {
    const t = board && board.timer;
    if (!t || t.left != null) return { doc: board, same: true };
    return { doc: { ...board, timer: { ...t, endsAt: null, left: Math.max(0, Math.ceil((t.endsAt - now) / 1000)) } } };
  }
  function resumeTimer(board, now) {
    const t = board && board.timer;
    if (!t || t.left == null) return { doc: board, same: true };
    return { doc: { ...board, timer: { ...t, endsAt: now + t.left * 1000, left: null } } };
  }
  function extendTimer(board, sec, now) {
    const t = board && board.timer;
    if (!t) return { error: '現在沒有在計時' };
    if (t.left != null) { const left = Math.max(0, t.left + sec); return { doc: { ...board, timer: { ...t, left, total: Math.max(t.total, left) } } }; }
    const endsAt = Math.max(t.endsAt, now) + sec * 1000;
    const left = Math.ceil((endsAt - now) / 1000);
    return { doc: { ...board, timer: { ...t, endsAt: Math.max(now, endsAt), total: Math.max(t.total, left) } } };
  }
  function restartTimer(board, D, now) {
    const id = board && board.cur;
    const it = id && itemOf(D, id);
    if (!it || isRevealed(board, id)) return { error: '現在這一題不用計時' };
    return { doc: { ...board, timer: newTimer(id, minutesOf(it.def), now) } };
  }

  // ---------- 誰看得到什麼 ----------
  // viewerTeam＝null 表示講師（講師都看得到；投影要不要顯示由畫面決定）
  function visibleTo(board, viewerTeam, item, team) {
    if (viewerTeam == null || team === viewerTeam) return true;
    if (isRevealed(board, item)) return true;
    return !!(board && board.live && board.cur === item);
  }
  // 組狀態：none 還沒開始／writing 撰寫中／final 已定案
  function teamState(teamDoc, cellList) {
    if (teamDoc && teamDoc.state === 'final') return 'final';
    if (teamDoc) return 'writing';
    if ((cellList || []).some((c) => c && (c.by || (c.v != null && c.v !== '')))) return 'writing';
    return 'none';
  }

  // ---------- 匯出（Markdown） ----------
  // cells：{cellId: cell}；teams：{teamId: 組狀態}
  function exportMarkdown(D, board, cells, teams, meta) {
    const b = board || {};
    const out = [];
    const md = (s) => String(s == null ? '' : s).replace(/\r/g, '').trim();
    const quote = (s) => (md(s) ? md(s).split('\n').map((x) => '> ' + x).join('\n') : '> （空白）');
    out.push(`# ${md(D.title)}`, '');
    if (D.course) out.push(`課程：${md(D.course)}`);
    if (meta && meta.date) out.push(`匯出時間：${md(meta.date)}`);
    out.push('');
    for (const it of items(D)) {
      const def = it.def;
      const head = it.kind === 'review' ? def.title : `第 ${it.no} 題　${def.title}`;
      out.push(`## ${md(head)}`, '');
      if (def.prompt) out.push(md(def.prompt), '');
      if (!(b.opened && b.opened[it.id])) { out.push('（這一題沒有開放）', ''); continue; }
      const forced = (b.forced && b.forced[it.id]) || [];
      out.push(isRevealed(b, it.id) ? '狀態：已同時公布' : '狀態：尚未公布', '');
      const ch = {};
      for (const t of TEAMS) {
        const td = teams && teams[teamId(it.id, t)];
        const note = forced.includes(t) ? '（時間到公布，當時未定案）' : (td && td.state === 'final' ? '（已定案）' : '（未定案）');
        out.push(`### ${teamName(D, t)}${note}`, '');
        if (def.choice) {
          const c = cells && cells[cellId(it.id, t, 'choice')];
          ch[t] = c && c.v;
          out.push(`**${md(def.choice.label)}**：${choiceText(def.choice, c && c.v) || '（未選）'}`, '');
        }
        for (const f of def.fields || []) {
          const c = cells && cells[cellId(it.id, t, f.key)];
          out.push(`**${md(f.label)}**`, '', quote(c && c.v), '');
        }
      }
      if (def.choice) {
        const s = sameChoice(def.choice, ch.A, ch.B);
        if (s !== null) out.push(s ? '兩組的具體選擇：**一樣**' : '兩組的具體選擇：**不一樣**', '');
        if (s === false && def.choice.type === 'multi') {
          const c = compareMulti(ch.A, ch.B);
          out.push(`兩組都選：${c.common.join('、') || '（沒有）'}；只有 ${teamName(D, 'A')}：${c.onlyA.join('、') || '（沒有）'}；只有 ${teamName(D, 'B')}：${c.onlyB.join('、') || '（沒有）'}`, '');
        }
      }
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  const api = {
    TEAMS, REVIEW, LIMIT, SAVE_MS, REVIEW_MIN,
    clean, norm, teamName, otherTeam, items, itemOf, questionIds, keysOf, minutesOf, cellId, teamId, labelOf,
    cleanChoice, choiceFilled, choiceText, sameChoice, multiParts, compareMulti, toggleMulti, toggleOther, textFilled, cellFilled,
    editBlock, blankCell, touchTeam, claim, release, writeText, setChoice, finalize, unfinalize,
    isRevealed, allRevealed, reviewAvailable, openItem, setReview, neighbor, reveal, setLive,
    timeLeft, pauseTimer, resumeTimer, extendTimer, restartTimer,
    visibleTo, teamState, exportMarkdown
  };
  root.BoardRules = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
