/* Union Media — общий скрипт. Каждый блок включается только если его разметка есть на странице. */
(() => {
  const $ = id => document.getElementById(id);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (reduce) document.querySelectorAll('video[autoplay]').forEach(v => { v.removeAttribute('autoplay'); v.pause(); v.currentTime = 0; });

  /* --- шапка: прогресс прокрутки, выпадающее меню, мобильное меню --- */
  const hdr = $('hdr');
  let ticking = false;
  function onScroll() {
    ticking = false;
    const doc = document.documentElement;
    if (hdr) hdr.style.setProperty('--p', (scrollY / Math.max(1, doc.scrollHeight - innerHeight)).toFixed(4));
    const track = document.querySelector('.track');
    if (track) {
      const r = track.parentElement.getBoundingClientRect();
      track.style.setProperty('--p', Math.min(1, Math.max(0, (innerHeight * .75 - r.top) / r.height)).toFixed(4));
    }
  }
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  onScroll();

  document.querySelectorAll('.has-sub').forEach(item => {
    const link = item.querySelector(':scope > a');
    let t;
    const open = () => { clearTimeout(t); item.classList.add('open'); link.setAttribute('aria-expanded', 'true'); };
    const close = () => { t = setTimeout(() => { item.classList.remove('open'); link.setAttribute('aria-expanded', 'false'); }, 120); };
    item.addEventListener('mouseenter', open);
    item.addEventListener('mouseleave', close);
    link.addEventListener('click', e => {
      if (matchMedia('(hover: none)').matches || e.detail === 0) { e.preventDefault(); item.classList.contains('open') ? item.classList.remove('open') : open(); }
    });
    item.addEventListener('focusout', e => { if (!item.contains(e.relatedTarget)) item.classList.remove('open'); });
  });
  document.addEventListener('keydown', e => { if (e.code === 'Escape') { document.querySelectorAll('.has-sub.open').forEach(i => i.classList.remove('open')); document.body.classList.remove('nav-open'); } });

  const burger = $('burger');
  if (burger) burger.addEventListener('click', () => {
    const on = document.body.classList.toggle('nav-open');
    burger.setAttribute('aria-expanded', String(on));
  });

  /* --- нижняя панель: «Позвонить» открывает выбор номера --- */
  const callBtn = $('callBtn'), callSheet = $('callSheet');
  if (callBtn && callSheet) {
    const setCall = on => { callSheet.hidden = !on; callBtn.setAttribute('aria-expanded', String(on)); };
    callBtn.addEventListener('click', e => { e.stopPropagation(); setCall(callSheet.hidden); });
    document.addEventListener('click', e => { if (!callSheet.hidden && !callSheet.contains(e.target)) setCall(false); });
    document.addEventListener('keydown', e => { if (e.code === 'Escape') setCall(false); });
  }

  /* --- появление блоков при прокрутке --- */
  const rv = document.querySelectorAll('.rv');
  if (rv.length) {
    if ('IntersectionObserver' in window && !reduce) {
      const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .15, rootMargin: '0px 0px -40px' });
      rv.forEach(el => io.observe(el));
    } else rv.forEach(el => el.classList.add('in'));
  }

  /* --- шаги процесса загораются --- */
  const steps = document.querySelectorAll('.steps li');
  if (steps.length) {
    if ('IntersectionObserver' in window && !reduce) {
      const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('lit'); io.unobserve(e.target); } }), { threshold: .6 });
      steps.forEach(s => io.observe(s));
    } else steps.forEach(s => s.classList.add('lit'));
  }

  /* --- день / ночь --- */
  const prodSec = document.querySelector('[data-mode]');
  if (prodSec) {
    const dayImgs = [...prodSec.querySelectorAll('img.day')];
    let warm = null;
    /* дневные фото грузим после загрузки страницы, чтобы не тормозить её */
    const warmUp = () => (warm ||= Promise.all(dayImgs.map(img => {
      img.loading = 'eager';
      return img.decode().catch(() => {});
    })));
    const idle = () => ('requestIdleCallback' in window ? requestIdleCallback(warmUp) : setTimeout(warmUp, 1500));
    if (document.readyState === 'complete') idle(); else window.addEventListener('load', idle, { once: true });
    const toggle = prodSec.querySelector('.daynight');
    if (toggle) ['pointerenter', 'focusin', 'touchstart'].forEach(ev => toggle.addEventListener(ev, warmUp, { once: true, passive: true }));
    const apply = m => {
      prodSec.dataset.mode = m;
      prodSec.querySelectorAll('.daynight button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    };
    /* ждём декодирования (не дольше 600 мс), чтобы кроссфейд шёл одним плавным кадром */
    const setMode = m => {
      if (m === 'night' || !dayImgs.length) return apply(m);
      Promise.race([warmUp(), new Promise(r => setTimeout(r, 600))]).then(() => apply(m));
    };
    prodSec.querySelectorAll('.daynight button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
    apply('night');
  }

  /* --- фильтр работ --- */
  const chips = document.querySelectorAll('.chip[data-f]');
  const works = document.querySelectorAll('.work');
  if (chips.length && works.length) {
    /* два независимых фильтра: t — тип, s — сфера; карточка видна, если подходит под оба */
    const st = { t: 'all', s: 'all' };
    const grp = c => c.dataset.g || 't';
    const segs = w => (w.dataset.seg || '').split(' ');
    const fits = (w, t, sg) => (t === 'all' || w.dataset.t === t) && (sg === 'all' || segs(w).includes(sg));
    const apply = () => {
      chips.forEach(x => {
        x.setAttribute('aria-pressed', String(x.dataset.f === st[grp(x)]));
        /* кнопка неактивна, если вместе с выбранным в другом ряду работ нет */
        const g = grp(x), f = x.dataset.f;
        const n = f === 'all' ? 1 : [...works].filter(w => g === 't' ? fits(w, f, st.s) : fits(w, st.t, f)).length;
        x.disabled = n === 0;
      });
      document.querySelectorAll('.works--scroll').forEach(g => { g.scrollTop = 0; });
      works.forEach(w => {
        const show = fits(w, st.t, st.s);
        if (show) {
          if (w.hidden) { w.hidden = false; w.classList.add('out'); void w.offsetWidth; }
          w.classList.remove('out');
        } else if (!w.hidden) {
          w.classList.add('out');
          setTimeout(() => { if (w.classList.contains('out')) w.hidden = true; }, reduce ? 0 : 250);
        }
      });
    };
    /* хеш: #тип, #тип+сфера или #+сфера */
    const setHash = () => {
      const h = (st.t === 'all' ? '' : st.t) + (st.s === 'all' ? '' : '+' + st.s);
      history.replaceState(null, '', '#' + (h || 'works'));
    };
    chips.forEach(c => c.addEventListener('click', () => { st[grp(c)] = c.dataset.f; apply(); setHash(); }));
    const [ht, hs] = location.hash.slice(1).split('+');
    const has = (g, f) => f && [...chips].some(c => grp(c) === g && c.dataset.f === f);
    if (has('t', ht)) st.t = ht;
    if (has('s', hs)) st.s = hs;
    if (st.t !== 'all' && st.s !== 'all' && ![...works].some(w => fits(w, st.t, st.s))) st.s = 'all';
    apply();
  }

  /* --- маска телефона +375 (XX) XXX-XX-XX --- */
  const digits = v => { let d = v.replace(/\D/g, ''); if (d.startsWith('375')) d = d.slice(3); else if (d.startsWith('80')) d = d.slice(2); return d.slice(0, 9); };
  function fmt(d) {
    let s = '+375';
    if (d.length) s += ' (' + d.slice(0, 2);
    if (d.length >= 2) s += ')';
    if (d.length > 2) s += ' ' + d.slice(2, 5);
    if (d.length > 5) s += '-' + d.slice(5, 7);
    if (d.length > 7) s += '-' + d.slice(7, 9);
    return s;
  }
  document.querySelectorAll('input[type="tel"]').forEach(phone => {
    phone.addEventListener('focus', () => { if (!phone.value) phone.value = '+375 ('; });
    phone.addEventListener('blur', () => { if (phone.value === '+375 (') phone.value = ''; });
    phone.addEventListener('input', () => { phone.value = fmt(digits(phone.value)); });
  });

  /* --- отправка заявки. Если у формы есть data-endpoint, шлём туда; иначе показываем сводку.
     С файлами — multipart: сервер сохраняет их и в чат кладёт полную ссылку, не имя. --- */
  async function send(form, payload, files) {
    const url = form.dataset.endpoint;
    if (!url) return true;
    const field = n => form.querySelector(`[name="${n}"]`);
    const bodyObj = {
      ...payload,
      consent: !!field('consent')?.checked,
      website: field('website')?.value || '',
      'cf-turnstile-response': field('cf-turnstile-response')?.value || '',
    };
    let init;
    if (files?.length) {
      delete bodyObj.files;
      const fd = new FormData();
      fd.append('lead', JSON.stringify(bodyObj));
      for (const f of files) fd.append('file', f, f.name);
      init = { method: 'POST', body: fd };
    } else {
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyObj) };
    }
    try {
      const r = await fetch(url, init);
      return r.ok;
    } catch { return false; }
    finally { window.turnstile?.reset(); } // токен одноразовый
  }
  function showError(form, msg) {
    const err = form.querySelector('.phone-field .err') || form.querySelector('.err'); const pf = form.querySelector('.phone-field');
    if (pf) { pf.classList.remove('invalid'); void pf.offsetWidth; pf.classList.add('invalid'); }
    if (err) err.textContent = msg;
  }
  function validPhone(form) {
    const phone = form.querySelector('input[type="tel"]');
    if (!phone || digits(phone.value).length !== 9) { showError(form, 'Введите номер полностью: код оператора и 7 цифр.'); phone && phone.focus(); return null; }
    const consent = form.querySelector('input[type="checkbox"][name="consent"]');
    if (consent && !consent.checked) { showError(form, 'Отметьте согласие на обработку данных, чтобы отправить заявку.'); return null; }
    const err = form.querySelector('.phone-field .err') || form.querySelector('.err'); if (err) err.textContent = '';
    form.querySelector('.phone-field')?.classList.remove('invalid');
    return phone.value;
  }

  /* те же пределы, что в worker/lead-files.js: 5 МБ, 6 файлов, расширения макета */
  const MAX_FILE_MB = 5;
  const MAX_FILES = 6;
  const FILE_EXT = /\.(pdf|ai|cdr|eps|svg|png|jpe?g)$/i;
  function limitFiles(list) {
    const big = [], bad = [], ok = [];
    for (const f of list) {
      if (f.size > MAX_FILE_MB * 1024 * 1024) big.push(f.name);
      else if (!f.size || !FILE_EXT.test((f.name || '').trim())) bad.push(f.name);
      else ok.push(f);
    }
    const extra = ok.splice(MAX_FILES);
    const parts = [];
    if (big.length) parts.push(`Больше ${MAX_FILE_MB} МБ: ${big.join(', ')}. Такие файлы пришлите менеджеру в мессенджер.`);
    if (bad.length) parts.push(`Нельзя прикрепить: ${bad.join(', ')}. Подойдут PDF, AI, CDR, EPS, SVG, JPG, PNG.`);
    if (extra.length) parts.push(`Не больше ${MAX_FILES} файлов за раз.`);
    return { ok, warn: parts.join(' ') };
  }

  function fileWord(n) {
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return 'файл';
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return 'файла';
    return 'файлов';
  }

  function fileSize(bytes) {
    const n = (v, d) => v.toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: d });
    if (bytes < 1024) return bytes + ' Б';
    if (bytes < 1048576) return n(bytes / 1024, bytes < 10240 ? 1 : 0) + ' КБ';
    return n(bytes / 1048576, 1) + ' МБ';
  }

  function mergeFiles(prev, incoming) {
    const key = f => `${f.name}\0${f.size}\0${f.lastModified}`;
    const seen = new Set(prev.map(key));
    const next = prev.slice();
    for (const f of incoming) {
      const k = key(f);
      if (seen.has(k)) continue;
      seen.add(k);
      next.push(f);
    }
    return next;
  }

  function icon(paths) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  function paintFiles(list, files, onRemove) {
    list.replaceChildren(...files.map((f, i) => {
      const li = document.createElement('li');
      li.className = 'file-chip';
      const ico = document.createElement('span');
      ico.className = 'file-ico';
      ico.append(icon(['M5 12.5l4.2 4.2L19 7.5']));
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = f.name;
      name.title = f.name;
      const size = document.createElement('span');
      size.className = 'file-size';
      size.textContent = fileSize(f.size);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'file-x';
      btn.setAttribute('aria-label', `Убрать ${f.name}`);
      btn.append(icon(['M7 7l10 10', 'M17 7L7 17']));
      btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onRemove(i); });
      li.append(ico, name, size, btn);
      return li;
    }));
  }

  function fileLabels(n, emptyTitle, emptyHint) {
    if (!n) return { full: false, title: emptyTitle, hint: emptyHint };
    if (n >= MAX_FILES) return { full: true, title: `Все ${MAX_FILES} файлов`, hint: 'Уберите файл, чтобы добавить другой' };
    const left = MAX_FILES - n;
    return { full: false, title: 'Добавить ещё', hint: `Можно добавить ещё ${left} ${fileWord(left)}` };
  }

  function fileBag(input, list, onChange) {
    let files = [];
    let quiet = false;
    const clearInput = () => { quiet = true; input.value = ''; quiet = false; };
    const render = clearErr => {
      onChange(files, clearErr);
      paintFiles(list, files, i => {
        files = files.filter((_, j) => j !== i);
        clearInput();
        render(true);
      });
    };
    return {
      files: () => files,
      add(incoming) {
        if (quiet) return '';
        const r = limitFiles(mergeFiles(files, [...incoming]));
        files = r.ok;
        clearInput();
        render(false);
        return r.warn;
      },
    };
  }

  /* быстрая форма: телефон + канал */
  document.querySelectorAll('form.quick-form').forEach(form => {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const phone = validPhone(form); if (!phone) return;
      const ch = (form.querySelector('input[name="channel"]:checked') || {}).value || 'Звонок';
      const btn = form.querySelector('button[type="submit"]'); btn.disabled = true;
      const extra = Object.fromEntries([...new FormData(form)].filter(([k, v]) => typeof v === 'string' && v.trim()));
      const ok = await send(form, { ...extra, source: form.dataset.source || location.pathname, phone, channel: ch, page: location.href });
      btn.disabled = false;
      if (!ok) { showError(form, 'Не получилось отправить. Позвоните нам или напишите в мессенджер.'); return; }
      form.innerHTML = `<p class="lede" style="color:var(--fg)">Спасибо. Менеджер ${ch === 'Звонок' ? 'перезвонит на ' + phone : 'напишет в ' + ch + ' на ' + phone} в рабочее время.</p>`;
    });
  });

  /* вкладки «какие документы нужны» на странице паспортизации */
  document.querySelectorAll('[data-passport-tabs]').forEach(root => {
    const tabs = [...root.querySelectorAll('.tab')];
    const ind = root.querySelector('.tab-ind');
    const ids = tabs.map(t => t.id.replace('pdoc-tab-', ''));
    function selectDoc(id) {
      if (!ids.includes(id)) return;
      tabs.forEach((t, i) => {
        const on = t.id === 'pdoc-tab-' + id;
        t.setAttribute('aria-selected', String(on));
        if (on && ind) ind.style.setProperty('--i', i);
      });
      root.querySelectorAll('[role="tabpanel"]').forEach(p => { p.hidden = p.id !== 'pdoc-' + id; });
    }
    tabs.forEach(t => t.addEventListener('click', () => selectDoc(t.id.replace('pdoc-tab-', ''))));
    const params = new URLSearchParams(location.search);
    const fromQuery = params.get('doc');
    const fromHash = location.hash.replace(/^#/, '');
    const want = ids.includes(fromQuery) ? fromQuery : ids.includes(fromHash) ? fromHash : ids.includes(fromHash.replace(/^dokumenty-/, '')) ? fromHash.replace(/^dokumenty-/, '') : null;
    if (want) {
      selectDoc(want);
      if (location.pathname.includes('pasportizaciya')) {
        const el = document.getElementById('dokumenty');
        if (el && !location.hash) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  });

  /* большая форма расчёта с вкладками */
  const form = $('order-form');
  if (form) {
    const tabs = [...form.querySelectorAll('.tab')];
    const ind = form.querySelector('.tab-ind');
    let mode = 'dims';
    function selectTab(name) {
      mode = name;
      tabs.forEach((t, i) => {
        const on = t.id === 'tab-' + name;
        t.setAttribute('aria-selected', String(on));
        if (on) ind.style.setProperty('--i', i);
        $(t.getAttribute('aria-controls')).hidden = !on;
      });
      if (name === 'dims') updatePreview();
    }
    tabs.forEach(t => t.addEventListener('click', () => selectTab(t.id.slice(4))));
    document.querySelectorAll('[data-tab-link]').forEach(a => a.addEventListener('click', () => selectTab(a.dataset.tabLink)));
    const params = new URLSearchParams(location.search);
    const want = params.get('tab') || location.hash.replace('#', '');
    if (['dims', 'file', 'quiz'].includes(want)) selectTab(want);

    const dType = $('d-type'), dText = $('d-text'), dH = $('d-h'), dW = $('d-w'), dD = $('d-d');
    const stage = $('pv-stage'), sign = $('pv-sign'), pvText = $('pv-text');
    const nf = n => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
    function updatePreview() {
      if (!stage) return;
      const H = parseFloat(dH.value) || 0, W = parseFloat(dW.value) || 0;
      const style = dType.selectedOptions[0].dataset.s;
      const sw = stage.clientWidth, sh = stage.clientHeight;
      if (!sw) return;
      const ratio = H > 0 && W > 0 ? Math.min(14, Math.max(.3, W / H)) : 4;
      const w = Math.min(sw * .78, sh * .66 * ratio), h = w / ratio;
      sign.className = 'pv-sign ' + style;
      sign.style.width = w + 'px'; sign.style.height = h + 'px';
      const txt = dText.value.trim() || 'ВЫВЕСКА';
      pvText.textContent = txt;
      const k = style === 'box' ? .8 : .98;
      pvText.style.fontSize = Math.max(8, Math.min(h * .62 * k, (w * k) / (txt.length * .82))) + 'px';
      $('pv-w').textContent = W ? nf(W) + ' см' : '';
      $('pv-h').textContent = H ? nf(H) + ' см' : '';
      $('pv-dims').textContent = `${H ? nf(H) : '—'} × ${W ? nf(W) : '—'}${dD.value ? ' × ' + nf(+dD.value) : ''} см`;
      $('pv-area').textContent = H && W ? nf(H * W / 10000) + ' м²' : '—';
    }
    const pre = params.get('type');
    if (pre && dType) { const o = [...dType.options].find(o => o.dataset.kind === pre); if (o) o.selected = true; }
    [dType, dText, dH, dW, dD].forEach(el => el && el.addEventListener('input', updatePreview));
    addEventListener('resize', updatePreview);
    (document.fonts ? document.fonts.ready : Promise.resolve()).then(updatePreview);
    updatePreview();

    const drop = $('drop'), fileInput = $('f-file'), fileList = $('file-list');
    const fileErr = $('file-err');
    const dropTitle = $('drop-title'), dropHint = drop?.querySelector('.drop-hint');
    let picked = () => [];
    if (drop && fileInput && fileList) {
      const emptyTitle = dropTitle.textContent, emptyHint = dropHint.textContent;
      const bag = fileBag(fileInput, fileList, (next, clearErr) => {
        const ui = fileLabels(next.length, emptyTitle, emptyHint);
        drop.classList.toggle('has', next.length > 0);
        drop.classList.toggle('full', ui.full);
        dropTitle.textContent = ui.title;
        dropHint.textContent = ui.hint;
        if (clearErr) fileErr.textContent = '';
      });
      picked = () => bag.files();
      const takeFiles = list => { fileErr.textContent = bag.add(list); };
      fileInput.addEventListener('change', () => takeFiles(fileInput.files));
      ['dragenter', 'dragover'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('over'); }));
      drop.addEventListener('dragleave', ev => { if (!drop.contains(ev.relatedTarget)) drop.classList.remove('over'); });
      drop.addEventListener('drop', ev => { ev.preventDefault(); drop.classList.remove('over'); takeFiles(ev.dataTransfer.files); });
    }

    const done = $('done');
    const val = name => (form.querySelector(`input[name="${name}"]:checked`) || {}).value;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const phoneVal = validPhone(form); if (!phoneVal) return;
      const lines = [], data = { source: 'raschet', mode, phone: phoneVal, page: location.href };
      if (mode === 'dims') {
        data.product = dType.value; lines.push('Изделие: ' + dType.value);
        const t = dText.value.trim(); if (t) { data.text = t; lines.push('Текст: ' + t); }
        data.size = $('pv-dims').textContent; lines.push('Размер: ' + data.size);
        data.mount = val('d-mount'); lines.push('Монтаж: ' + data.mount);
      } else if (mode === 'file') {
        const attached = picked();
        lines.push('Файлы: ' + (attached.length ? attached.map(f => f.name).join(', ') : 'не приложены'));
        const n = $('f-note').value.trim(); if (n) { data.note = n; lines.push('Комментарий: ' + n); }
      } else {
        data.type = val('q-type'); data.when = val('q-when'); data.mount = val('q-mount');
        lines.push('Тип: ' + data.type, 'Срок: ' + data.when, 'Монтаж: ' + data.mount);
      }
      data.channel = val('channel'); lines.push('Канал: ' + data.channel, 'Телефон: ' + phoneVal);
      const name = $('c-name').value.trim(); if (name) { data.name = name; lines.push('Имя: ' + name); }
      const btn = form.querySelector('button[type="submit"]'); btn.disabled = true;
      const ok = await send(form, data, mode === 'file' ? picked() : []);
      btn.disabled = false;
      if (!ok) { showError(form, 'Не получилось отправить. Позвоните нам или напишите в мессенджер.'); return; }
      $('done-text').textContent = data.channel === 'Звонок'
        ? `Менеджер перезвонит на ${phoneVal}, уточнит детали и назовёт цену и срок.`
        : `Менеджер пришлёт расчёт в ${data.channel} на ${phoneVal}.`;
      $('done-sum').textContent = lines.join('\n');
      form.hidden = true; done.hidden = false;
      done.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    });
    $('again')?.addEventListener('click', () => { done.hidden = true; form.hidden = false; updatePreview(); });
  }

  /* --- флаг формы на мобилке: ?form=wizard|classic переопределяет site.order_form_mobile и запоминается --- */
  const grid = document.querySelector('[data-form-mobile]');
  if (grid) {
    const want = new URLSearchParams(location.search).get('form');
    try {
      if (want === 'reset') localStorage.removeItem('um-form');
      else if (want === 'wizard' || want === 'classic') localStorage.setItem('um-form', want);
      const saved = localStorage.getItem('um-form');
      if (saved) grid.dataset.formMobile = saved;
    } catch {}
  }

  /* --- мастер расчёта: один вопрос на экран --- */
  const wz = $('wz-form');
  if (wz) {
    const q = s => wz.querySelector(s), qa = s => [...wz.querySelectorAll(s)];
    const flows = { dims: ['start', 'type', 'dims', 'contact'], file: ['start', 'file', 'contact'], help: ['start', 'type', 'help', 'contact'] };
    const startLabel = { dims: 'Знаю размеры', file: 'Есть макет', help: 'Пока не знаю' };
    const st = { start: null, product: null };
    let path = ['start'];
    const next = q('.wz-next'), submit = q('.wz-submit'), back = q('.wz-back');
    const w = $('wz-w'), h = $('wz-h'), fileInput = $('wz-file');
    const checked = name => (q(`input[name="${name}"]:checked`) || {}).value;
    const size = () => (w.value && h.value) ? `${w.value} × ${h.value} см` : checked('wz-approx');

    function render(scroll) {
      const cur = path.at(-1), flow = flows[st.start] || flows.dims;
      qa('.wz-step').forEach(s => { s.hidden = s.dataset.step !== cur; });
      const i = flow.indexOf(cur) + 1;
      q('.wz-prog i').style.width = (i / flow.length * 100) + '%';
      q('.wz-n').textContent = `${i} / ${flow.length}`;
      back.hidden = path.length === 1;
      // на шагах с карточками переход по тапу, кнопка «Далее» не нужна
      next.hidden = cur === 'start' || cur === 'type' || cur === 'contact';
      submit.hidden = cur !== 'contact';
      next.disabled = cur === 'dims' && !size();
      const chips = [];
      if (path.length > 1) chips.push(['start', startLabel[st.start]]);
      if (st.product && path.includes('type') && cur !== 'type') chips.push(['type', st.product]);
      if (cur === 'contact' && st.start === 'dims') chips.push(['dims', size()]);
      q('.wz-sum').replaceChildren(...chips.map(([k, t]) => {
        const b = document.createElement('button'); b.type = 'button'; b.dataset.go = k; b.textContent = t; return b;
      }));
      if (scroll) wz.parentElement.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
    const go = step => { path.push(step); render(true); };
    const begin = kind => { st.start = kind; path = ['start']; go(flows[kind][1]); };

    wz.addEventListener('click', e => {
      const s = e.target.closest('[data-start]');
      if (s) { begin(s.dataset.start); return; }
      const t = e.target.closest('.wz-tile');
      if (t) {
        qa('.wz-tile').forEach(x => x.setAttribute('aria-pressed', String(x === t)));
        st.product = t.dataset.product;
        setTimeout(() => go(flows[st.start][2]), reduce ? 0 : 180);
        return;
      }
      const g = e.target.closest('[data-go]');
      if (g) { path = path.slice(0, path.indexOf(g.dataset.go) + 1); render(true); }
    });
    back.addEventListener('click', () => { path.pop(); render(true); });
    next.addEventListener('click', () => { const flow = flows[st.start]; go(flow[flow.indexOf(path.at(-1)) + 1]); });
    [w, h].forEach(inp => inp.addEventListener('input', () => {
      qa('input[name="wz-approx"]').forEach(r => { r.checked = false; });
      render();
    }));
    qa('input[name="wz-approx"]').forEach(r => r.addEventListener('change', () => { w.value = h.value = ''; render(); }));
    const wzList = $('wz-file-list'), wzTitle = $('wz-fname'), wzHint = $('wz-fhint'), wzErr = $('wz-file-err');
    const wzAttach = fileInput.closest('.wz-attach');
    const emptyWzTitle = wzTitle.textContent, emptyWzHint = wzHint.textContent;
    const wzBag = fileBag(fileInput, wzList, (next, clearErr) => {
      const ui = fileLabels(next.length, emptyWzTitle, emptyWzHint);
      wzAttach.classList.toggle('has', next.length > 0);
      wzAttach.classList.toggle('full', ui.full);
      wzTitle.textContent = ui.title;
      wzHint.textContent = ui.hint;
      if (clearErr) wzErr.textContent = '';
    });
    fileInput.addEventListener('change', () => { wzErr.textContent = wzBag.add(fileInput.files); });

    // предвыбор со страниц услуг: ?type=face, ?tab=file
    const params = new URLSearchParams(location.search);
    const kind = params.get('type'), tab = params.get('tab');
    const pre = kind && q(`.wz-tile[data-kind="${CSS.escape(kind)}"]`);
    if (pre) { pre.setAttribute('aria-pressed', 'true'); st.product = pre.dataset.product; }
    if (tab === 'file') begin('file'); else if (tab === 'quiz') begin('help'); else if (tab === 'dims') begin('dims'); else render();

    const done = $('wz-done');
    wz.addEventListener('submit', async e => {
      e.preventDefault();
      const phoneVal = validPhone(wz); if (!phoneVal) return;
      const data = { source: 'raschet-wizard', mode: st.start, phone: phoneVal, page: location.href }, lines = [];
      const add = (k, label, v) => { if (v) { data[k] = v; lines.push(label + ': ' + v); } };
      if (st.start !== 'file') add(st.start === 'dims' ? 'product' : 'type', st.start === 'dims' ? 'Изделие' : 'Тип', st.product);
      if (st.start === 'dims') { add('size', 'Размер', size()); add('mount', 'Монтаж', checked('wz-mount')); }
      if (st.start === 'help') { add('when', 'Срок', checked('wz-when')); add('mount', 'Монтаж', checked('wz-mount-h')); }
      if (st.start === 'file') {
        const wzFiles = wzBag.files();
        lines.push('Файлы: ' + (wzFiles.length ? wzFiles.map(f => f.name).join(', ') : 'не приложены'));
        add('note', 'Комментарий', $('wz-note').value.trim());
      }
      data.channel = checked('channel'); lines.push('Канал: ' + data.channel, 'Телефон: ' + phoneVal);
      add('name', 'Имя', $('wz-name').value.trim());
      submit.disabled = true;
      const ok = await send(wz, data, st.start === 'file' ? wzBag.files() : []);
      submit.disabled = false;
      if (!ok) { showError(wz, 'Не получилось отправить. Позвоните нам или напишите в мессенджер.'); return; }
      $('wz-done-text').textContent = data.channel === 'Звонок'
        ? `Менеджер перезвонит на ${phoneVal}, уточнит детали и назовёт цену и срок.`
        : `Менеджер пришлёт расчёт в ${data.channel} на ${phoneVal}.`;
      $('wz-done-sum').textContent = lines.join('\n');
      wz.hidden = true; done.hidden = false;
      done.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    });
    $('wz-again').addEventListener('click', () => { done.hidden = true; wz.hidden = false; path = ['start']; render(true); });
  }

  /* --- слайдер карточек на мобилке: точки-индикатор --- */
  document.querySelectorAll('.products').forEach(track => {
    const cards = [...track.children];
    if (cards.length < 2) return;
    const dots = document.createElement('div');
    dots.className = 'slide-dots';
    const btns = cards.map((c, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', `Карточка ${i + 1} из ${cards.length}`);
      b.addEventListener('click', () => track.scrollTo({ left: c.offsetLeft - cards[0].offsetLeft, behavior: reduce ? 'auto' : 'smooth' }));
      dots.appendChild(b);
      return b;
    });
    track.after(dots);
    const sync = () => {
      const step = cards[1].offsetLeft - cards[0].offsetLeft || 1;
      const max = track.scrollWidth - track.clientWidth;
      const i = track.scrollLeft >= max - 2 ? cards.length - 1 : Math.round(track.scrollLeft / step);
      btns.forEach((b, j) => b.setAttribute('aria-current', j === i ? 'true' : 'false'));
    };
    track.addEventListener('scroll', () => requestAnimationFrame(sync), { passive: true });
    sync();
  });

  /* --- копировать телефон --- */
  document.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => {
    const ok = () => { b.textContent = 'Скопировано'; setTimeout(() => (b.textContent = 'Копировать'), 1600); };
    if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy).then(ok, () => {});
  }));

  /* видеообзоры: файл подгружается по клику, дальше клик ставит на паузу / продолжает; одновременно играет одно */
  const vshots = document.querySelectorAll('.vshot');
  vshots.forEach(btn => {
    btn.addEventListener('click', () => {
      let v = btn.querySelector('video');
      if (!v) {
        vshots.forEach(o => { const ov = o.querySelector('video'); if (ov) { ov.pause(); o.classList.remove('is-playing'); } });
        v = document.createElement('video');
        v.src = btn.dataset.video;
        v.loop = true; v.playsInline = true; v.autoplay = true;
        btn.appendChild(v);
        btn.classList.add('is-playing');
        return;
      }
      if (v.paused) {
        vshots.forEach(o => { const ov = o.querySelector('video'); if (ov && ov !== v) { ov.pause(); o.classList.remove('is-playing'); } });
        v.play(); btn.classList.add('is-playing');
      } else { v.pause(); btn.classList.remove('is-playing'); }
    });
  });

  /* полноразмерный просмотр скана или примера эскиза */
  function wireScanDialog(dlg, linkSel, formatCaption) {
    if (!dlg) return;
    const img = dlg.querySelector('img');
    const cap = dlg.querySelector('figcaption');
    document.querySelectorAll(linkSel).forEach(a => {
      a.addEventListener('click', e => {
        e.preventDefault();
        img.src = a.href;
        const parts = formatCaption(a);
        img.alt = parts.alt;
        cap.textContent = parts.caption;
        if (dlg.showModal) dlg.showModal();
        else window.open(a.href, '_blank', 'noopener');
      });
    });
    dlg.addEventListener('click', e => {
      if (e.target === dlg) dlg.close();
    });
  }
  wireScanDialog($('letter-scan'), '.js-letter-scan', a => ({
    alt: `Скан письма: ${a.dataset.scanLabel || 'клиент'}`,
    caption: a.dataset.scanLabel ? `Благодарственное письмо · ${a.dataset.scanLabel}` : 'Благодарственное письмо',
  }));
  wireScanDialog($('passport-scan'), '.js-passport-scan', a => ({
    alt: a.dataset.scanTitle || 'Пример эскиза',
    caption: [a.dataset.scanTitle, a.dataset.scanCaption].filter(Boolean).join(' · '),
  }));
})();
