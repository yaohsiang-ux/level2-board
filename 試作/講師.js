const EXPORT_ENABLED = true;  // 12/18 負責人：「匯出全部答案」打開

(() => {
  'use strict';
  const D = window.DISCUSSION, teams = BoardRules.TEAMS;
  const $ = id => document.getElementById(id);
  const screen = new URLSearchParams(location.search).get('view') === 'screen';
  const state = { none: '還沒開始', writing: '撰寫中', final: '已定案' };
  // 交叉回饋不算一般題（負責人定的是七題），不編題號
  const number = q => (q.kind === 'review' ? '交叉回饋' : '第 ' + q.no + ' 題') + (q.optional ? '・選用' : '');
  const name = t => BoardRules.teamName(D, t);
  let t, view, toastTimer, busy = false;
  function el(tag, cls = '', text = '') {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text;
    return n;
  }
  function button(label, action, cls = '') {
    const b = el('button', cls, label);
    b.onclick = action;
    return b;
  }
  function refresh(box, data, draw) {
    const key = JSON.stringify(data);
    if (key === box.signature) return;
    box.signature = key;
    box.replaceChildren();
    draw(box);
  }
  function notice(text) {
    clearTimeout(toastTimer);
    $('message').textContent = text;
    $('message').hidden = false;
    toastTimer = setTimeout(() => { $('message').hidden = true; }, 4500);
  }
  function ask(title, detail, label, action) {
    $('question').textContent = title;
    $('detail').textContent = detail;
    $('yes').textContent = label;
    $('no').onclick = () => $('ask').close();
    $('yes').onclick = () => { $('ask').close(); run(action); };
    $('ask').showModal();
    $('no').focus();
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    const requested = view.cur;
    try {
      const result = await action();
      if (result?.error) notice(result.error);
      const c = result?.confirm;
      if (c?.notFinal && view.cur === requested && !view.current?.revealed) {
        const id = view.cur;
        // 帶確認當下沒定案的組別：確認期間又有一組取消定案，會再問一次
        ask(c.notFinal.join('、') + '還沒定案，要直接公布嗎？', '會註記時間到公布。', '確定公布', () => t.reveal(id, { force: c.notFinalIds || true }));
      }
    } catch { notice('操作未完成，請檢查連線後再試'); }
    finally { busy = false; }
  }
  function save() {
    const now = new Date(view.now);
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('');
    const url = URL.createObjectURL(new Blob([t.exportMarkdown()], { type: 'text/markdown;charset=utf-8' }));
    const a = el('a');
    a.href = url;
    a.download = '討論看板紀錄_' + date + '.md';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function setup(v) {
    const link = new URL('index.html', location.href);
    link.searchParams.set('board', v.boardId);
    if (v.kind === 'mock') link.searchParams.set('mode', 'mock');
    $('url').value = link.href;
    link.pathname = new URL(location.href).pathname;
    link.searchParams.set('view', 'screen');
    $('project').href = link.href;
    $('project').hidden = screen;
    $('board').textContent = '看板代號　' + v.boardId;
    $('mode').textContent = v.kind === 'mock' ? '本機模擬（只在這台電腦同步）' : '正式連線';
    if (screen) return;
    if (EXPORT_ENABLED) $('tools').append(button('匯出全部答案', save));
    if (v.canReset) $('tools').append(button('清空看板（重新開始）', () => {
      // 12/19 試作：正式連線也能清空；清空前先自動下載一份「匯出全部答案」的紀錄
      const formal = v.kind !== 'mock';
      ask('清空看板「' + v.boardId + '」？',
        (formal ? '會先自動下載一份「匯出全部答案」的紀錄，再刪除這個看板所有人的答案、組員紀錄和進度。'
                : '將移除本機看板「' + v.boardId + '」的所有答案、組員紀錄和進度。')
          + '清空後無法還原；還開著的學員會自動回到原本的組別。',
        formal ? '下載紀錄並清空' : '確定清空',
        async () => {
          if (formal) save();
          notice('清空中，請稍候，不要關閉這一頁…');
          const r = await t.reset();
          if (r?.error) return r;
          notice('看板已清空');
          return r;
        });
    }, 'quiet'));
  }
  function list(v) {
    // 一般題＝交叉回饋以外的題目（跟開放交叉回饋的條件一致）
    const required = v.items.filter(i => i.kind !== 'review');
    $('total').textContent = '一般題已公布 ' + required.filter(i => i.revealed).length + '／' + required.length;
    refresh($('items'), [v.items, v.reviewOn, v.canReview], box => {
      for (const item of v.items) {
        const row = el('article', 'item' + (item.isCur ? ' current' : ''));
        const top = el('div', 'row wrap');
        top.append(el('b', 'eyebrow', number(item)), el('span', 'muted', item.minutes + ' 分鐘'));
        if (item.revealed) top.append(el('b', '', '已公布'));
        row.append(top, el('h3', '', item.title));
        const pair = el('div', 'pair');
        for (const g of teams) {
          const p = item.progress[g];
          const cell = el('div', 'smallProgress ' + g);
          cell.append(el('b', '', name(g) + ' ' + state[item.states[g]]), el('div', '', '已填 ' + p.filled + '／' + p.total + ' 欄'));
          for (const w of p.writers) cell.append(el('p', '', w.name + ' 正在寫「' + w.label + '」'));
          pair.append(cell);
        }
        row.append(pair);
        const hasSwitch = item.kind === 'review' && typeof t.setReview === 'function';
        if (hasSwitch) {
          const toggle = button('交叉回饋', () => run(() => t.setReview(!view.reviewOn)), 'reviewSwitch');
          toggle.setAttribute('role', 'switch');
          toggle.setAttribute('aria-checked', String(v.reviewOn));
          toggle.disabled = !v.canReview && !v.reviewOn;
          row.append(toggle);
          if (toggle.disabled) row.append(el('p', 'muted', '所有題目公布後才能開啟'));
        }
        if (item.isCur) row.append(el('strong', 'currentLabel', '目前題目'));
        else if (!hasSwitch || v.reviewOn) row.append(button(item.revealed ? '重看兩組答案' : '開放這一題', () => run(() => t.open(item.id))));
        box.append(row);
      }
    });
  }
  function controls(v) {
    const q = v.current;
    refresh($('counts'), v.counts, box => {
      for (const g of teams) box.append(el('b', 'tag ' + g, name(g) + ' ' + v.counts[g] + ' 人'));
    });
    $('prev').disabled = !v.prevId;
    $('next').disabled = !v.nextId;
    $('next').className = !q && v.nextId ? 'primary' : '';
    $('sequence').textContent = q ? '目前為' + number(q) : '從下一題或題目清單開始';
    $('live').setAttribute('aria-checked', String(v.live));
    $('pause').textContent = v.timer?.paused ? '繼續' : '暫停';
    $('reveal').hidden = !q || q.revealed;
    $('reveal').className = q && teams.every(g => q.teams[g].state === 'final') ? 'primary' : '';
    list(v);
  }
  function progress(q, counts) {
    const pair = el('div', 'pair');
    for (const g of teams) {
      const a = q?.teams[g];
      const card = el('article', 'progress ' + g);
      card.append(el('h2', '', name(g)), el('strong', '', a ? state[a.state] : counts[g] + ' 人已加入'));
      if (a) {
        const dots = el('div', 'dots');
        for (let i = 0; i < a.total; i++) dots.append(el('i', i < a.filled ? 'filled' : ''));
        card.append(dots, el('p', '', '已填 ' + a.filled + '／' + a.total + ' 欄'));
      }
      pair.append(card);
    }
    return pair;
  }
  function answers(box, q) {
    if (!q?.onScreen) return;
    if (q.forced.length) box.append(el('p', 'warning', '時間到公布，當時沒定案的組別為 ' + q.forced.map(name).join('、')));
    if (q.def.choice) {
      const summary = el('div', 'summary');
      summary.append(el('b', '', q.same == null ? '有組沒填' : q.same ? '兩組選擇一樣' : '兩組選擇不一樣'));
      summary.append(el('span', '', q.def.choice.label));
      if (q.compare) summary.append(el('p', '', '兩組都選　' + (q.compare.common.join('、') || '無')));
      box.append(summary);
    }
    const pair = el('div', 'pair compare');
    for (const g of teams) {
      const a = q.teams[g];
      const card = el('article', 'card answer ' + g);
      card.append(el('h2', 'ribbon', a.name + ' · ' + state[a.state]));
      if (a.choice) card.append(el('p', 'big', a.choice.text || '未選'));
      if (q.compare) card.append(el('p', 'diff', '只有 ' + a.name + '　' + (q.compare['only' + g].join('、') || '無')));
      for (const f of a.fields) card.append(el('h3', '', f.label), el('p', 'content', f.filled ? f.v : '尚未填寫'));
      pair.append(card);
    }
    box.append(pair);
  }
  function render(v) {
    const q = v.current;
    if (view?.cur !== v.cur || view?.current?.revealed !== q?.revealed) {
      if ($('ask').open) $('ask').close();
      window.scrollTo(0, 0);
    }
    view = v;
    $('project').hidden = screen || v.needsCode || !v.ready;
    $('login').hidden = !v.needsCode;
    $('loading').hidden = v.needsCode || v.ready;
    $('main').hidden = v.needsCode || !v.ready;
    // 讀不到資料（缺索引、規則擋下、斷線）：還沒載入就寫在載入中那一行，載入後跳一次提示
    if (v.error && !v.ready) $('loading').textContent = v.error;
    if (v.error && v.error !== render.error && v.ready) notice(v.error);
    render.error = v.error;
    if (v.needsCode || !v.ready) return;
    if (!$('url').value) setup(v);
    if (!screen) controls(v);
    refresh($('topic'), [v.cur, q?.revealed, v.live], box => {
      if (!q) {
        box.append(el('b', 'eyebrow', '等待開題'), el('h1', '', D.course), el('p', '', D.rule));
        return;
      }
      const meta = el('div', 'row wrap');
      meta.append(el('b', 'eyebrow', number(q) + (q.part ? '　' + q.part : '')));
      if (q.revealed || v.live) meta.append(el('b', 'tag', q.revealed ? '已公布' : '即時互看中'));
      box.append(meta, el('h1', '', q.title));
      if (q.prompt && (!screen || !q.revealed)) box.append(el('p', '', q.prompt));
    });
    $('timing').hidden = !v.timer;
    if (v.timer) {
      const { over, paused, left } = v.timer;
      const two = n => String(n).padStart(2, '0');
      $('time').textContent = over ? '時間到' : (paused ? '暫停 ' : '') + two(Math.floor(left / 60)) + ':' + two(left % 60);
    }
    // 講師資料含未公布的答案。控制與投影共用這一道顯示判斷。
    const visible = q?.onScreen === true;
    const stats = teams.map(g => {
      const a = q?.teams[g];
      return [a?.state, a?.filled, a?.total];
    });
    refresh($('status'), [visible, stats, v.counts], box => {
      if (!visible) box.append(progress(q, v.counts));
    });
    refresh($('answers'), visible ? q : null, box => answers(box, visible ? q : null));
  }

  $('brand').textContent = D.title;
  if (screen) {
    document.body.className = 'teacher screen';
    $('role').textContent = '投影畫面';
    for (const id of ['access', 'nav', 'actions', 'timerActions', 'catalog']) $(id).hidden = true;
  }
  document.title = D.title + '｜' + $('role').textContent;
  $('login').onsubmit = e => {
    e.preventDefault();
    run(async () => {
      const res = await t.login($('code').value);
      $('code').value = '';
      return res;
    });
  };
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('url').value); notice('已複製學員網址'); }
    catch { $('url').focus(); $('url').select(); notice('已選取網址，請按複製'); }
  };
  $('prev').onclick = () => run(() => t.prev());
  $('next').onclick = () => run(() => t.next());
  // 都帶畫面上的題目：資料庫已經換題、畫面還沒跟上時，不會套到別題
  $('live').onclick = () => run(() => t.setLive(!view.live, view.cur));
  $('reveal').onclick = () => run(() => t.reveal(view.cur));
  $('pause').onclick = () => run(() => view.timer?.paused ? t.resume(view.cur) : t.pause(view.cur));
  $('extend').onclick = () => run(() => t.extend(60, view.cur));
  $('restart').onclick = () => run(() => t.restart(view.cur));
  async function start() {
    const backend = await BoardNet.connect();
    t = BoardNet.createTeacher(backend, D);
    t.subscribe(render);
  }
  start().catch(() => { $('loading').textContent = '看板載入失敗，請檢查連線後重新整理'; });
})();
