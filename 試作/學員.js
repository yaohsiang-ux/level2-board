(() => {
  'use strict';
  const D = window.DISCUSSION, R = window.BoardRules, teams = R.TEAMS;
  const $ = id => document.getElementById(id);
  const state = { none: '還沒開始', writing: '撰寫中', final: '已定案' };
  // 交叉回饋不算一般題（負責人定的是七題），不編題號
  const number = q => (q.kind === 'review' ? '交叉回饋' : '第 ' + q.no + ' 題') + (q.optional ? '・選用' : '');
  let s, view, switching = false, page = '', updateWork, pastId, toastTimer;
  const group = t => R.teamName(D, t);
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
  // 只在資料變動時更新唯讀區域，避免每秒重建或干擾複製。
  function refresh(box, data, draw) {
    const key = JSON.stringify(data);
    if (box.signature === key) return;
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
    $('yes').onclick = () => { $('ask').close(); action(); };
    $('ask').showModal();
    $('no').focus();
  }
  // 讓離開欄位的儲存先於下一次選擇、定案或換組完成。
  let queue = Promise.resolve();
  // 失敗次數：按「我們組定案」之後、輪到定案之前，前面排隊的動作失敗了就不定案
  let failSeq = 0, failAt = 0;
  const failed = () => { failSeq++; failAt = Date.now(); };
  // 畫面換掉前要做的事（例如把打到一半的數字放進通知），換題、公布時執行
  const leaving = new Set();
  // 這題作答區的輸入框（定案中要鎖住）
  const boxes = new Set();
  function run(action) {
    queue = queue.then(action).then(result => {
      if (!result?.error) return;
      failed();
      const msg = { network: '連線不穩，請稍後再試', lost: '這一欄已經換人寫了', held: (result.holder || '組員') + '正在寫' };
      notice(msg[result.error] || result.error);
    }).catch(() => { failed(); notice('操作未完成，請檢查連線後再試'); });
    return queue;
  }
  function sync(input, value) {
    if (input !== document.activeElement && !input.composing && input.value !== String(value ?? '')) {
      input.value = value ?? '';
    }
  }
  function listen(input, write) {
    input.oncompositionstart = () => { input.composing = true; };
    input.oncompositionend = () => { input.composing = false; write(); };
    input.oninput = () => { if (!input.composing) write(); };
  }
  function grow(input) {
    input.style.height = 'auto';
    input.style.height = Math.max(100, input.scrollHeight + 4) + 'px';
  }
  function timer(t) {
    if (!t) return '';
    const two = n => String(n).padStart(2, '0');
    return t.over ? '時間到' : (t.paused ? '暫停 ' : '') + two(Math.floor(t.left / 60)) + ':' + two(t.left % 60);
  }
  function heading(q) {
    const h = el('div', 'heading');
    const meta = el('div', 'row wrap');
    meta.append(el('b', 'eyebrow', number(q) + (q.part ? '　' + q.part : '')), el('span', 'muted', '建議 ' + q.minutes + ' 分鐘'));
    h.append(meta, el('h1', '', q.title));
    if (q.prompt) h.append(el('p', '', q.prompt));
    if (q.link3d) {
      const a = el('a', 'btn home', '打開 3D 住家');
      a.href = '3D住家.html?mode=student&aids=1';
      a.target = '_blank';
      a.rel = 'noopener';
      h.append(a);
    }
    return h;
  }

  function readTeam(a) {
    const card = el('article', 'answer card ' + a.team);
    card.append(el('h2', 'ribbon', a.name + ' · ' + state[a.state]));
    if (a.loading) { card.append(el('p', 'muted', '載入中…')); return card; }
    if (a.choice) card.append(el('h3', '', a.choice.label), el('p', 'big', a.choice.text || '未選'));
    for (const f of a.fields) card.append(el('h3', '', f.label), el('p', 'content', f.filled ? f.v : '尚未填寫'));
    return card;
  }
  function results(box, q) {
    if (!q.revealed || !teams.every(t => q.teams[t].visible)) return;
    if (teams.some(t => q.teams[t].loading)) { box.append(el('p', 'muted', '載入對方組答案中…')); return; }
    if (q.forced.length) box.append(el('p', 'warning', '時間到公布，當時沒定案的組別為 ' + q.forced.map(group).join('、')));
    if (q.def.choice) {
      const summary = el('div', 'summary');
      summary.append(el('b', '', q.same == null ? '有組沒填' : q.same ? '兩組選擇一樣' : '兩組選擇不一樣'));
      if (q.compare) {
        for (const [label, list] of [['兩組都選', q.compare.common], ['只有 ' + group('A'), q.compare.onlyA], ['只有 ' + group('B'), q.compare.onlyB]]) {
          summary.append(el('p', '', label + '　' + (list.join('、') || '無')));
        }
      }
      box.append(summary);
    }
    const grid = el('div', 'pair compare');
    grid.append(...teams.map(t => readTeam(q.teams[t])));
    box.append(grid);
  }
  function history() {
    const old = pastId && s.getItem(pastId);
    const q = old?.revealed ? old : null;
    refresh($('past'), q || view.items, box => {
      if (q) {
        box.append(button('返回題目清單', () => { pastId = null; history(); }), heading(q));
        results(box, q);
      } else {
        for (const item of view.items) {
          const row = el('div', 'pastRow');
          const title = number(item) + (item.opened ? '　' + item.title : '') + (item.isCur ? '（目前）' : '');
          row.append(el('b', '', title));
          if (item.opened) row.append(el('p', 'muted', teams.map(t => group(t) + ' ' + state[item.states[t]]).join('　')));
          if (item.revealed) row.append(button('查看兩組答案', () => { pastId = item.id; history(); }));
          else row.append(el('span', 'muted', item.opened ? '尚未公布' : '尚未開放'));
          box.append(row);
        }
      }
      $('archive').scrollTop = 0;
    });
  }
  // 連線層的選擇值是物件，接手通知可能只帶欄名。保留本分頁未送達的自填內容。
  const drafts = new Map(), recovered = new Map();
  function recoverChoice(v) {
    for (const n of v.notes) {
      if (n.key === 'choice' && !n.text && !recovered.has(n.id)) {
        recovered.set(n.id, drafts.get(n.item) || '');
        drafts.delete(n.item);
      }
    }
    for (const id of recovered.keys()) if (!v.notes.some(n => n.id === id)) recovered.delete(id);
    return v.notes.map(n => ({ ...n, text: n.text || recovered.get(n.id) }));
  }
  function notes(list) {
    refresh($('notes'), list, box => {
      for (const n of list) {
        const card = el('section', 'warning');
        const message = n.type === 'taken' ? n.by + ' 已接手' : n.type === 'lost' ? '沒存到' : n.type === 'released' ? '組員已按定案，最後幾個字沒存到' : n.type === 'error' ? '有問題' : '這題已鎖住';
        card.append(el('strong', '', '「' + n.label + '」' + message));
        if (n.message) card.append(el('p', '', n.message));
        if (n.text) {
          const copy = el('textarea');
          copy.readOnly = true;
          copy.value = n.text;
          copy.setAttribute('aria-label', '未儲存的文字');
          card.append(copy, button('複製整段', async () => {
            try { await navigator.clipboard.writeText(n.text); notice('已複製'); }
            catch { copy.focus(); copy.select(); notice('已選取整段，請按複製'); }
          }));
        }
        card.append(button('關閉', () => s.dismiss(n.id), 'quiet'));
        box.append(card);
      }
      if (list.length) box.scrollIntoView({ block: 'start' });
    });
  }
  function own(id) {
    const q = view.current;
    return q?.id === id ? q.teams[view.me.team] : null;
  }
  function takeover(id, f, after) {
    const verb = f.key === 'choice' ? '正在改' : '正在寫';
    ask(f.by + verb + '，確定要接手？', '「' + f.label + '」\n他還沒存的字會留在他的手機上。', '確定接手', () => run(async () => {
      const a = own(id);
      const now = f.key === 'choice' ? a?.choice : a?.fields.find(x => x.key === f.key);
      if (!a?.editable || (now?.byUid || now?.by) !== (f.byUid || f.by)) return { error: '欄位狀態已變更，請重新確認' };
      const res = await s.claim(id, f.key, true, f.byUid || undefined);
      if (res.ok && own(id)?.editable) after();
      return res;
    }));
  }

  // 每題每欄只建立一次，更新認領狀態時切換顯示。
  function fieldEditor(box, id, initial) {
    const { key, label, hint } = initial;
    let f = initial;
    const card = el('article', 'card editor');
    const text = el('p', 'content');
    const input = el('textarea');
    boxes.add(input);
    input.setAttribute('aria-label', label);
    input.maxLength = R.LIMIT.text;
    input.placeholder = '在這裡寫下討論內容';
    const bar = el('div', 'row wrap');
    const status = el('span', 'muted');
    const focus = () => { if (!input.hidden) input.focus(); };
    const act = button('我來寫', () => {
      if (f.mine) {
        // 存檔、放手途中先鎖住，避免放手後才打的字沒地方存
        input.readOnly = true;
        run(async () => {
          try {
            const saved = await s.flush(id, key);
            return saved.error ? saved : await s.done(id, key);
          } finally { input.readOnly = false; }
        });
      }
      else if (f.by) takeover(id, f, focus);
      else run(async () => {
        const res = await s.claim(id, key);
        if (res.ok) focus();
        return res;
      });
    });
    listen(input, () => {
      if (input.hidden || !own(id)?.editable || !f.mine) return;
      grow(input);
      s.type(id, key, input.value);
    });
    input.onblur = () => {
      // 注音還在組字（底線還在）就直接點按鈕：先把最後一段字收進來再存
      input.composing = false;
      if (!input.hidden && own(id)?.editable && f.mine && input.value !== (f.v ?? '')) s.type(id, key, input.value);
      run(() => s.flush(id, key));
    };
    bar.append(status, act);
    card.append(el('h3', '', label));
    if (hint) card.append(el('p', 'muted', hint));
    card.append(text, input, bar);
    box.append(card);
    return (next, editable) => {
      f = next;
      const mine = editable && f.mine;
      text.hidden = mine;
      if (!mine && text.textContent !== (f.v || '尚未填寫')) text.textContent = f.v || '尚未填寫';
      text.className = 'content' + (f.filled ? '' : ' muted');
      const show = !input.wasMine && mine;
      input.wasMine = mine;
      input.hidden = !mine;
      if (mine) {
        const prev = input.value;
        sync(input, f.v);
        if (show || prev !== input.value) grow(input);
      }
      bar.hidden = !editable;
      act.textContent = mine ? '寫好了' : f.by ? '我來接手' : '我來寫';
      status.textContent = mine ? (f.pending ? '儲存中…' : '已存') : f.by ? f.by + '正在寫' : f.filled ? '已存' : '';
    };
  }

  function choiceEditor(box, q) {
    const id = q.id, def = q.def.choice;
    const numeric = def.type === 'number', multi = def.type === 'multi';
    const card = el('article', 'card editor');
    const options = el('div', 'options');
    const locked = el('p', 'big');
    const input = el('input'), hint = el('p', 'muted'), status = el('span', 'muted');
    boxes.add(input);
    // dirty＝使用者真的打過字（沒打字就不要拿輸入框裡的舊字去蓋組員的新答案）
    let f, opening = false, claiming = false, invalid = '', dirty = false, wasMine = false;
    const current = () => own(id)?.choice;
    const raw = () => current()?.v;
    const otherOn = () => opening || raw()?.other != null;
    const buttons = (def.options || []).map(option => {
      const exclusive = def.exclusive?.includes(option);
      const b = button(option + (exclusive ? '（單獨選）' : ''), () => run(() => {
        opening = false;
        return s.pick(id, multi ? cur => R.toggleMulti(def, cur, option) : { pick: option });
      }), 'chip' + (exclusive ? ' exclusive' : ''));
      options.append(b);
      return [option, b];
    });
    const startOther = () => {
      opening = true;
      update(current(), true);
      input.focus();
    };
    const other = button('其他', () => {
      if (multi && otherOn()) {
        run(() => {
          opening = false;
          return s.pick(id, cur => R.toggleOther(def, cur, false));
        });
        return;
      }
      // iPhone 只認「點按當下」的聚焦：先打開輸入框聚焦（聚焦成功時輸入框會自己認領）
      startOther();
      // 聚焦沒成功（視窗不在前面、手機擋下）也要認領，認領後有「寫好了」可以放手
      if (current()?.mine || claiming) return;
      claiming = true;
      run(async () => {
        let res;
        try { res = await s.claim(id, 'choice'); } finally { claiming = false; }
        if (res.ok) { if (dirty && !numeric && !input.composing) write(); }
        else lostClaim();
        return res;
      });
    }, 'chip');
    if (def.other) options.append(other);
    const take = button('我來接手', () => takeover(id, f, () => {
      if (numeric) input.focus();
      else if (def.other) startOther();
    }));
    // 正在填數字或「其他」時一定有「寫好了」可以放手（手機沒點進輸入框時，不會自動離開）
    const finish = button('寫好了', () => complete());
    input.setAttribute('aria-label', numeric ? def.label : '其他');
    if (numeric) {
      input.type = 'number';
      input.inputMode = 'numeric';
      input.min = def.min ?? 0;
      input.max = def.max ?? 999;
      input.placeholder = '請填 ' + input.min + '～' + input.max + ' 的整數';
    } else {
      input.maxLength = R.LIMIT.other;
      input.placeholder = '請填寫其他選項';
    }
    const savedText = () => String((numeric ? raw()?.n : raw()?.other) ?? '');
    function write() {
      // 先留草稿：認領輸了或存不進去時可以救回
      drafts.set(id, input.value);
      if (claiming || !own(id)?.editable || input.hidden) return;
      if (!current()?.mine) {
        // 已經放手（例如剛離開又馬上點回來）卻還在打字：重新認領，認領好再存
        if (document.activeElement === input) input.onfocus();
        return;
      }
      const value = numeric ? { n: input.value } : multi ? { ...R.toggleOther(def, raw(), true), other: input.value } : { pick: null, other: input.value };
      invalid = R.cleanChoice(def, value).error || '';
      if (input.validity?.badInput) invalid = input.placeholder;
      hint.textContent = invalid;
      // 數字打完才存（離開或按「寫好了」）：打到一半的數字不會先被存進去
      if (!invalid && !numeric) s.type(id, 'choice', value);
    }
    input.onfocus = () => {
      if (current()?.mine || claiming) return;
      claiming = true;
      run(async () => {
        let res;
        try { res = await s.claim(id, 'choice'); } finally { claiming = false; }
        if (res.ok) {
          // 認領期間已經打的字：補存；沒打字就換成伺服器上最新的答案
          if (dirty) { if (!numeric && !input.composing) write(); }
          else if (document.activeElement === input && !input.composing) input.value = savedText();
        } else lostClaim();
        return res;
      });
    };
    // 認領輸給組員：離開輸入框，已經打的字放進通知。
    // 輸入框可能已經被組員的通知藏起來，這時離焦不會觸發，要自己補做完成動作
    function lostClaim() {
      opening = false;
      input.blur();
      if (dirty) complete();
      update(current(), own(id)?.editable);
    }
    listen(input, () => { dirty = true; write(); });
    const valueOf = text => numeric ? { n: text } : multi ? { ...R.toggleOther(def, raw(), true), other: text } : { pick: null, other: text };
    // 完成（離開輸入框或按「寫好了」都走這裡）：當下就記下輸入框的字，數字檢查過才存，再放手
    function complete() {
      // 組字中直接離開：最後一段字也算
      if (input.composing) { input.composing = false; dirty = true; }
      const text = input.value, wasDirty = dirty, bad = !!input.validity?.badInput;
      dirty = false;
      opening = false;
      // 完成途中先鎖住，避免放手後才打的字沒地方存
      input.readOnly = true;
      return run(async () => {
        try {
          const editing = own(id)?.editable && current()?.mine;
          invalid = hint.textContent = '';
          if (!editing) {
            // 沒認領到（輸給組員、被接手、題目鎖了）：打過的字放進通知，可以複製
            if (wasDirty && text.trim() && text !== savedText()) {
              s.rescue(id, 'choice', text);
              return { error: '「' + def.label + '」沒存到，字已放進通知' };
            }
            return;
          }
          let failed = '';
          if (wasDirty && text !== savedText()) {
            const err = bad ? input.placeholder : R.cleanChoice(def, valueOf(text)).error;
            if (err) {
              // 填錯（例如數字超過範圍）：不存，輸入框換回原本存好的
              s.discard(id, 'choice');
              input.value = savedText();
              failed = err + '，已保留原值';
            } else s.type(id, 'choice', valueOf(text));
          }
          const res = await s.done(id, 'choice');
          if (!res?.error && !failed) drafts.delete(id);
          // 填錯也算這次沒成功：排在後面的「我們組定案」會停下來，請他看一下畫面上的答案
          return failed ? { error: failed } : res;
        } finally { input.readOnly = false; }
      });
    }
    input.onblur = () => { complete(); };
    // 換題、公布時畫面直接換掉（手機不一定觸發離焦）：打到一半、跟存好的不一樣的數字放進通知
    leaving.add(() => {
      if (!numeric || !dirty) return;
      const typed = drafts.get(id) ?? input.value;
      dirty = false;
      if (typed !== savedText() && String(typed).trim()) queueMicrotask(() => s.rescue(id, 'choice', typed));
    });
    card.append(el('h3', '', def.label), options, input, hint, locked, status, finish, take);
    box.append(card);
    function update(next, editable) {
      f = next;
      // 失去認領：被接手時連線層的通知會帶字（數字由草稿補上）；
      // 組員按定案清掉認領時，打到一半的數字沒有待存，連線層不會通知 → 這裡放進通知（只放一次）
      if (wasMine && !f.mine) {
        const typed = drafts.get(id) ?? input.value;
        // 畫面更新中不能直接放通知（外層更新會用舊的通知清單蓋掉），等這次更新完再放
        if (numeric && dirty && !f.by && typed !== savedText()) queueMicrotask(() => s.rescue(id, 'choice', typed));
        dirty = false;
      }
      wasMine = !!f.mine;
      const held = editable && !!f.by && !f.mine;
      const enabled = editable && !held;
      if (!enabled) opening = false;
      locked.hidden = enabled;
      locked.textContent = f.text || '未選';
      take.hidden = !held;
      finish.hidden = !enabled || !f.mine;
      status.textContent = held ? f.by + '正在改' : f.pending ? '儲存中…' : '';
      options.hidden = !enabled || numeric;
      for (const [option, b] of buttons) {
        b.setAttribute('aria-pressed', String(multi ? !!f.v?.picks?.includes(option) : f.v?.pick === option));
      }
      other.setAttribute('aria-pressed', String(otherOn()));
      input.hidden = !enabled || !(numeric || otherOn());
      // 打過字還沒完成時不要用伺服器的值蓋掉輸入框（格子是我認領的，別人改不了）
      if (!input.hidden && !claiming && !dirty) sync(input, numeric ? f.v?.n : f.v?.other);
    }
    return update;
  }

  const LOSS = ['lost', 'blocked', 'released', 'taken'];
  function finalize(id, confirmed = false) {
    // 手機有時點按鈕不會讓輸入框離開：先讓它離開（完成動作會排在定案前面）
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) active.blur();
    const seen = failSeq, recent = Date.now() - failAt < 2000;
    const seenNote = Math.max(0, ...(view.notes || []).map(n => n.id || 0));
    run(async () => {
      // 按定案前一刻（例如離開輸入框時數字填錯）或之後排隊的動作失敗：不定案
      if (recent || failSeq !== seen) return { error: '前一個動作沒成功，請確認答案後再按一次「我們組定案」' };
      if ((view.notes || []).some(n => n.id > seenNote && LOSS.includes(n.type))) return { error: '有內容沒存到（看通知），請確認答案後再按一次「我們組定案」' };
      const writes = await s.flushAll();
      if (writes.some(r => r.error)) return { error: '還有內容沒存到，請稍後再定案' };
      if (!own(id)?.editable) return;
      // 定案中先鎖住輸入框，免得定案途中補打的字沒算進去
      const locked = [...boxes].filter(x => !x.readOnly);
      locked.forEach(x => { x.readOnly = true; });
      let result;
      try { result = await s.finalize(id, { confirmed }); }
      finally { locked.forEach(x => { x.readOnly = false; }); }
      if (result.confirm && own(id)?.editable) {
        const { empty, holders } = result.confirm;
        const lines = empty.map(x => '空白欄位　' + x).concat(holders.map(x => x.name + ' 還在寫「' + x.label + '」'));
        // 帶確認當下看到的空欄與正在寫的人：確認期間有變動會再問一次
        ask('確定要定案？', lines.join('\n'), '確定定案', () => finalize(id, result.confirm));
      }
      return result;
    });
  }
  function buildWork(q) {
    const box = $('work'), dock = $('dock'), id = q.id;
    const mine = view.me.team, other = R.otherTeam(mine);
    const live = el('p', 'warning', '講師開了即時互看');
    const result = el('div');
    if (!q.revealed) box.append(live);
    box.append(heading(q));
    if (q.revealed) {
      box.append(el('h2', '', '兩組答案已公布'), result);
      return item => refresh(result, item, area => results(area, item));
    }
    const a = q.teams[mine];
    const choice = a.choice && choiceEditor(box, q);
    const fields = a.fields.map(f => fieldEditor(box, id, f));
    const opposite = el('section');
    box.append(opposite);
    const inner = el('div', 'dockInner');
    const top = el('div', 'row wrap'), bottom = el('div', 'row wrap');
    const clock = el('strong', 'clock'), saved = el('span', 'muted');
    const labels = teams.map(t => el('b', 'tag ' + t));
    const finish = button('我們組定案', () => finalize(id), 'primary');
    const undo = button('取消定案', () => run(() => s.unfinalize(id)));
    top.append(...labels, clock);
    bottom.append(saved, finish, undo);
    inner.append(top, bottom);
    dock.append(inner);
    return item => {
      const a = item.teams[mine], b = item.teams[other];
      live.hidden = !view.live;
      clock.textContent = timer(view.timer);
      labels.forEach((n, i) => { n.textContent = group(teams[i]) + ' ' + state[item.teams[teams[i]].state]; });
      if (choice) choice(a.choice, a.editable);
      fields.forEach((update, i) => update(a.fields[i], a.editable));
      saved.textContent = a.state === 'final' ? '已定案（' + a.finalBy + '按的）' : view.saving ? '儲存中…' : '已填 ' + a.filled + '／' + a.total + ' 欄';
      finish.hidden = !a.editable;
      undo.hidden = a.state !== 'final';
      refresh(opposite, view.live && b.visible ? b : null, area => {
        if (view.live && b.visible) area.append(el('h2', '', '即時互看'), readTeam(b));
      });
    };
  }
  async function join(t) {
    const results = await s.flushAll();
    if (results.some(r => r.error)) return { error: '內容尚未儲存，請稍後再換組' };
    if (view.me) {
      for (const item of view.items.filter(i => i.isCur && !i.revealed)) {
        const a = s.getItem(item.id).teams[view.me.team];
        for (const f of [a.choice, ...a.fields]) {
          if (!f?.mine) continue;
          const r = await s.release(item.id, f.key);
          if (r?.error) return { error: '連線不穩，換組沒成功，請再試一次' };
        }
      }
    }
    const res = await s.join(t, $('nick').value);
    if (res?.ok) switching = false;
    return res;
  }
  const counters = teams.map(t => {
    const b = button('', () => run(() => join(t)), 'join ' + t);
    const count = el('span');
    b.append(el('strong', '', group(t)), count);
    $('groups').append(b);
    const wait = el('div', 'tag ' + t);
    $('counts').append(wait);
    return n => { wait.textContent = group(t) + '　' + n + ' 人'; count.textContent = n + ' 人已加入'; };
  });
  $('brand').textContent = document.title = D.title;
  $('course').textContent = D.course;
  $('rule').textContent = D.rule;
  $('history').onclick = () => { pastId = null; history(); $('archive').showModal(); };
  $('return').onclick = () => $('archive').close();
  $('change').onclick = () => { switching = true; $('nick').value = view.me.nick; render(view); };
  $('back').onclick = () => { switching = false; render(view); };
  function render(v) {
    view = v;
    $('loading').hidden = v.ready;
    $('main').hidden = !v.ready;
    const err = v.notes?.find(n => n.type === 'error');
    if (!v.ready && err) $('loading').textContent = err.message;
    if (!v.ready) return;
    const choosing = !v.me || switching;
    const q = !choosing && v.current;
    $('identity').hidden = $('history').hidden = choosing;
    $('welcome').hidden = !!q;
    $('back').hidden = !switching;
    $('join').hidden = !choosing;
    $('wait').hidden = choosing;
    $('mode').textContent = v.kind === 'mock' ? '本機模擬（只在這台電腦同步）' : '正式連線';
    counters.forEach((fn, i) => fn(v.counts[teams[i]]));
    if (v.me) {
      $('team').className = 'tag ' + v.me.team;
      $('team').textContent = v.me.teamName;
      $('name').textContent = v.me.name;
    }
    const next = q ? JSON.stringify([v.me.team, q.id, q.revealed]) : choosing ? 'join' : 'wait';
    if (page !== next) {
      page = next;
      if ($('ask').open) $('ask').close();
      for (const fn of leaving) fn();
      leaving.clear(); boxes.clear();
      $('work').replaceChildren();
      $('dock').replaceChildren();
      $('dock').hidden = !q || q.revealed;
      $('main').className = !q ? '' : q.revealed ? 'results' : 'writing';
      updateWork = q && buildWork(q);
      window.scrollTo(0, 0);
    }
    if (q) updateWork(q);
    if ($('archive').open) history();
    notes(recoverChoice(v));
  }
  async function start() {
    const backend = await BoardNet.connect();
    s = BoardNet.createStudent(backend, D);
    s.subscribe(render);
    document.addEventListener('visibilitychange', () => { if (document.hidden) s.flushAll(); });
  }
  start().catch(() => { $('loading').textContent = '看板載入失敗，請檢查連線後重新整理'; });
})();
