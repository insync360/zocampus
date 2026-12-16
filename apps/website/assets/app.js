/* ZoCampus landing page interactions */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.22,1,.36,1)';
  const icon = (id) => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;

  /* The site's CSP (style-src 'self') blocks style="" attributes, so per-element values
     are written as data-css="--h:34%;animation-delay:.1s" and set here through CSSOM. */
  const applyCss = (root) => {
    const els = root.nodeType === 1 && root.hasAttribute('data-css') ? [root] : [];
    if (root.querySelectorAll) els.push(...root.querySelectorAll('[data-css]'));
    for (const el of els) {
      for (const d of el.getAttribute('data-css').split(';')) {
        const i = d.indexOf(':');
        if (i > 0) el.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim());
      }
      el.removeAttribute('data-css');
    }
  };
  applyCss(document);
  new MutationObserver((list) => { for (const m of list) m.addedNodes.forEach(applyCss); })
    .observe(document.documentElement, { childList: true, subtree: true });

  /* ---------- nav: hide on scroll down, show on scroll up ---------- */
  const nav = $('#nav');
  const menuBtn = $('.nav__menu');
  const panel = $('#mobile-menu');
  let lastY = scrollY, ticking = false;
  addEventListener('scroll', () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      const y = scrollY, d = y - lastY;
      if (!nav.classList.contains('is-open')) {
        if (y > 120 && d > 6) nav.classList.add('is-hidden');
        else if (d < -6 || y < 120) nav.classList.remove('is-hidden');
      }
      lastY = y; ticking = false;
    });
  }, { passive: true });
  const setMenu = (open) => {
    nav.classList.toggle('is-open', open);
    menuBtn.setAttribute('aria-expanded', open);
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (open) { panel.hidden = false; panel.classList.remove('is-anim'); void panel.offsetWidth; panel.classList.add('is-anim'); }
    else panel.hidden = true;
  };
  menuBtn.addEventListener('click', () => setMenu(!nav.classList.contains('is-open')));
  $$('a', panel).forEach(a => a.addEventListener('click', () => setMenu(false)));
  addEventListener('resize', () => { if (innerWidth > 900) setMenu(false); });

  /* ---------- reveal on scroll ---------- */
  const io = new IntersectionObserver((es) => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px', threshold: .05 });
  $$('.reveal').forEach(el => io.observe(el));

  /* ---------- count-ups and rings (when the hero is seen) ---------- */
  const fmtIN = (n) => n.toLocaleString('en-IN');
  const countUp = (el) => {
    const to = parseFloat(el.dataset.count), dec = +(el.dataset.decimals || 0);
    const pre = el.dataset.prefix || '', suf = el.dataset.suffix || '', indian = 'indian' in el.dataset;
    const dur = 900, t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 4);
      const v = to * e;
      el.textContent = pre + (indian ? fmtIN(Math.round(v)) : v.toFixed(dec)) + suf;
      if (p < 1) requestAnimationFrame(step);
    };
    if (reduce) el.textContent = pre + (indian ? fmtIN(to) : to.toFixed(dec)) + suf; else requestAnimationFrame(step);
  };
  const fillRing = (c) => { c.style.strokeDashoffset = String(213.6 * (1 - parseFloat(c.dataset.ring))); };
  const liveIO = new IntersectionObserver((es) => es.forEach(e => {
    if (!e.isIntersecting) return;
    const root = e.target;
    $$('[data-count]', root).forEach(countUp);
    $$('[data-ring]', root).forEach(fillRing);
    root.classList.add('is-live');
    liveIO.unobserve(root);
  }), { threshold: .3 });
  [$('.collage'), $('.support')].forEach(el => el && liveIO.observe(el));

  /* ---------- highlight follows the cursor (pairs, who-for cards, steps) ---------- */
  const follow = (group, itemSel) => {
    const items = $$(itemSel, group);
    items.forEach(it => {
      const on = () => items.forEach(x => x.classList.toggle('is-on', x === it));
      it.addEventListener('mouseenter', on); it.addEventListener('focusin', on);
    });
  };
  $$('[data-pair]').forEach(g => follow(g, '.btn'));
  $$('.who[data-follow]').forEach(g => follow(g, '.who__card'));
  $$('.steps[data-follow]').forEach(g => follow(g, '.step'));
  $$('.perm__table').forEach(g => {
    const heads = $$('.perm__row--head span', g).map(s => s.textContent);
    $$('.perm__row:not(.perm__row--head)', g).forEach(r => [...r.children].forEach((c, i) => { if (i) c.dataset.r = heads[i]; }));
    follow(g, '.perm__row:not(.perm__row--head)');
  });

  /* ---------- attendance data ---------- */
  const NOV = [['1','Sunday','Sun 1 Nov · Sunday'],['2','Present','Mon 2 Nov · Present · In 8:38 AM'],['3','Present','Tue 3 Nov · Present · In 8:44 AM'],['4','Present','Wed 4 Nov · Present · In 8:39 AM'],['5','Present','Thu 5 Nov · Present · In 8:42 AM'],['6','Present','Fri 6 Nov · Present · In 8:35 AM'],['7','Present','Sat 7 Nov · Present · In 8:40 AM'],['8','Sunday','Sun 8 Nov · Sunday'],['9','Holiday','Mon 9 Nov · School holiday'],['10','Present','Tue 10 Nov · Present · In 8:36 AM'],['11','Present','Wed 11 Nov · Present · In 8:41 AM'],['12','Present','Thu 12 Nov · Present · In 8:38 AM'],['13','Present','Fri 13 Nov · Present · In 8:44 AM'],['14','Present','Sat 14 Nov · Present · In 8:39 AM'],['15','Sunday','Sun 15 Nov · Sunday'],['16','Present','Mon 16 Nov · Present · In 8:35 AM'],['17','Present','Tue 17 Nov · Present · In 8:40 AM'],['18','Absent','Wed 18 Nov · Absent · Alert sent 8:40 AM'],['19','Present','Thu 19 Nov · Present · In 8:37 AM'],['20','Present','Fri 20 Nov · Present · In 8:36 AM'],['21','Present','Sat 21 Nov · Present · In 8:41 AM'],['22','Sunday','Sun 22 Nov · Sunday'],['23','Present','Mon 23 Nov · Present · In 8:44 AM'],['24','Leave','Tue 24 Nov · Leave · Approved'],['25','Leave','Wed 25 Nov · Leave · Approved'],['26','Present','Thu 26 Nov · Present · In 8:35 AM'],['27','Present','Fri 27 Nov · Present · In 8:40 AM'],['28','Present','Sat 28 Nov · Present · In 8:43 AM'],['29','Sunday','Sun 29 Nov · Sunday'],['30','Present','Mon 30 Nov · Present · In 8:36 AM']];
  const DEC = [['1','Present','Tue 1 Dec · Present · In 8:41 AM'],['2','Present','Wed 2 Dec · Present · In 8:38 AM'],['3','Present','Thu 3 Dec · Present · In 8:44 AM'],['4','Present','Fri 4 Dec · Present · In 8:39 AM'],['5','Present','Sat 5 Dec · Present · In 8:42 AM'],['6','Sunday','Sun 6 Dec · Sunday'],['7','Present','Mon 7 Dec · Present · In 8:40 AM'],['8','Leave','Tue 8 Dec · Leave · Approved'],['9','Present','Wed 9 Dec · Present · In 8:37 AM'],['10','Present','Thu 10 Dec · Present · In 8:36 AM'],['11','Present','Fri 11 Dec · Present · In 8:41 AM'],['12','Present','Sat 12 Dec · Present · In 8:38 AM (today)'],['13','Sunday','Sun 13 Dec · Sunday']];
  for (let d = 14; d <= 31; d++) { const wd = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][(d + 0) % 7]; DEC.push([String(d), wd === 'Sun' ? 'Sunday' : 'Upcoming', `${wd} ${d} Dec · ${wd === 'Sun' ? 'Sunday' : 'Upcoming'}`]); }
  const MONTHS = [
    { name: 'November 2026', lead: 6, days: NOV, pct: '87.5%', present: '21 days', absent: '1 day', leave: '2 days' },
    { name: 'December 2026', lead: 1, days: DEC, pct: '90.9%', present: '10 days', absent: '0 days', leave: '1 day' },
  ];
  // mini calendar on the tile (same month and colours as the details card)
  const mini = $('[data-mini-cal]');
  if (mini) {
    mini.innerHTML = ['M','T','W','T','F','S','S'].map(d => `<span class="w">${d}</span>`).join('') +
      '<span></span>'.repeat(6) + NOV.map(([d, s]) => `<span class="${s}">${d}</span>`).join('');
  }
  // hostel rooms
  const rooms = $('[data-rooms]');
  if (rooms) {
    const R = [['B101','4/4'],['B102','4/4'],['B103','3/4'],['B104','4/4'],['B105','2/4'],['B106','4/4'],['B107','4/4'],['B108','0/4'],['B109','3/4'],['B110','4/4'],['B111','4/4'],['B112','1/4']];
    rooms.innerHTML = R.map(([n, o]) => `<span class="${o === '4/4' ? 'full' : o === '0/4' ? 'empty' : 'part'}">${n}<small>${o}</small></span>`).join('');
  }

  /* ---------- language switcher ---------- */
  const CIRC = {
    en: ['Dear parent, the school will remain closed on Monday for Sankranti. Classes resume Tuesday.', 'English'],
    te: ['ప్రియమైన తల్లిదండ్రులకు, సంక్రాంతి సందర్భంగా సోమవారం పాఠశాలకు సెలవు. మంగళవారం నుండి తరగతులు యథావిధిగా జరుగుతాయి.', 'Telugu'],
    hi: ['प्रिय अभिभावक, संक्रांति के कारण सोमवार को विद्यालय बंद रहेगा। कक्षाएँ मंगलवार से फिर शुरू होंगी।', 'Hindi'],
    kn: ['ಆತ್ಮೀಯ ಪೋಷಕರೇ, ಸಂಕ್ರಾಂತಿ ಪ್ರಯುಕ್ತ ಸೋಮವಾರ ಶಾಲೆಗೆ ರಜೆ ಇರುತ್ತದೆ. ಮಂಗಳವಾರದಿಂದ ತರಗತಿಗಳು ಪುನರಾರಂಭವಾಗುತ್ತವೆ.', 'Kannada'],
    ta: ['அன்புள்ள பெற்றோரே, சங்கராந்தியை முன்னிட்டு திங்கள்கிழமை பள்ளி விடுமுறை. செவ்வாய்க்கிழமை முதல் வகுப்புகள் வழக்கம் போல் நடைபெறும்.', 'Tamil'],
  };
  const langs = $('.langs');
  if (langs) {
    const text = $('.circular__text'), meta = $('.circular__meta');
    langs.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-lang]'); if (!b || b.getAttribute('aria-selected') === 'true') return;
      $$('button', langs).forEach(x => x.setAttribute('aria-selected', x === b));
      const [t, name] = CIRC[b.dataset.lang];
      text.style.opacity = 0;
      setTimeout(() => { text.textContent = t; text.lang = b.dataset.lang; meta.textContent = `${name} · sent via app · 2,140 delivered`; text.style.opacity = 1; }, reduce ? 0 : 200);
    });
  }

  /* ---------- roles ---------- */
  const ROLES = {
    parents: { tag: 'PARENTS', foot: 'Parents pay fees and see attendance, homework, syllabus progress, marks and messages from the class teacher, all in one app.', cards: [
      ['8:40','ATTENDANCE','Your child’s attendance','See if your child reached school. You’re told within minutes if they are marked absent.','bell','#F2544B'],
      ['11:15','FEES','Pay the term fee','Pay in the app, straight to the institution’s account. The receipt arrives instantly.','wallet','#12A979'],
      ['3:30','HOMEWORK','Today’s homework','Every subject’s homework in one list, posted by the teachers.','book','#1E9BF0'],
      ['5:00','SYLLABUS','What was taught today','Syllabus progress for every subject, updated by the teachers each day.','trend','#FFB020'],
      ['7:30','MARKS','Marks and report cards','Test and exam marks as soon as they are published, with report cards.','cap','#4B3FE0']] },
    teachers: { tag: 'TEACHERS', foot: 'Teachers see today’s periods, attendance, syllabus progress, homework, marks entry, their own leave and payslips.', cards: [
      ['8:30','ATTENDANCE','Morning register','Mark the class on your phone in seconds. Approved leave is already marked.','calendar','#F2544B'],
      ['8:45','TIMETABLE','Today’s periods','Your periods and classes for the day, all on one screen.','clock','#12A979'],
      ['12:00','SYLLABUS','Update syllabus progress','Mark what you taught; the principal sees progress against the plan.','trend','#1E9BF0'],
      ['2:30','HOMEWORK','Homework and marks','Post homework and enter test marks straight from the class list.','book','#FFB020'],
      ['4:30','MY ACCOUNT','Leave and payslips','Apply for your own leave and download payslips, no office visit needed.','receipt','#4B3FE0']] },
    principal: { tag: 'PRINCIPAL & OFFICE', foot: 'The principal and office see students, staff, timetable, exams and report cards, the fees counter, payroll, circulars and reports.', cards: [
      ['9:00','FEES COUNTER','Fees counter','Collect fees, print receipts from one number series and close the day.','wallet','#F2544B'],
      ['10:30','ATTENDANCE','Who’s not marked','Unmarked classes and absent staff, flagged before the first break.','calendar','#12A979'],
      ['1:10','APPROVALS','Principal’s view','Syllabus behind schedule and leave waiting for approval.','home','#1E9BF0'],
      ['3:30','CIRCULARS','Send a circular','One notice to every parent and student, in their own language.','megaphone','#FFB020'],
      ['4:00','REPORTS','The day in numbers','Attendance by class, fees collected and outstanding, staff present.','trend','#4B3FE0']] },
  };
  const roles = $('[data-roles]');
  if (roles) {
    const tabs = $$('[role="tab"]', roles), pill = $('.roles__pill', roles), wrapCards = $('.roles__cards', roles);
    const footTag = $('.roles__foot .tag', roles), footP = $('.roles__foot p', roles), rail = $$('.roles__rail i', roles);
    const movePill = (b) => { pill.style.width = b.offsetWidth + 'px'; pill.style.transform = `translateX(${b.offsetLeft - 5}px)`; };
    const render = (key, first) => {
      const R = ROLES[key];
      const html = R.cards.map(([t, tag, h, p, ic, c]) => `<article class="day" data-css="--c:${c}"><div class="day__top"><span class="day__time">${icon('clock')}${t}</span><span class="day__tag">${tag}</span></div><span class="ico">${icon(ic)}</span><h3>${h}</h3><p>${p}</p></article>`).join('');
      const swap = () => {
        wrapCards.innerHTML = html;
        footTag.textContent = R.tag; footP.textContent = R.foot; footP.style.opacity = 1;
        rail.forEach((r, i) => r.style.setProperty('--c', R.cards[i][5]));
        $$('.day', wrapCards).forEach((d, i) => setTimeout(() => d.classList.add('is-in'), reduce ? 0 : 60 + i * 70));
      };
      if (first || reduce) return swap();
      $$('.day', wrapCards).forEach(d => d.classList.remove('is-in'));
      footP.style.opacity = 0;
      setTimeout(swap, 260);
    };
    const select = (b, first) => {
      tabs.forEach(t => t.setAttribute('aria-selected', t === b));
      movePill(b); render(b.dataset.role, first);
    };
    tabs.forEach(b => b.addEventListener('click', () => { if (b.getAttribute('aria-selected') !== 'true') select(b); }));
    roles.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(document.activeElement); if (i < 0) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; n.focus(); select(n); }
    });
    addEventListener('resize', () => movePill(tabs.find(t => t.getAttribute('aria-selected') === 'true')));
    document.fonts && document.fonts.ready.then(() => movePill(tabs.find(t => t.getAttribute('aria-selected') === 'true')));
    select(tabs[0], true);
    $$('[data-role-link]').forEach(a => a.addEventListener('click', () => { const b = tabs.find(t => t.dataset.role === a.dataset.roleLink); if (b) select(b); }));
  }

  /* ---------- Ask AI demo: plays by itself, any question can be tapped ---------- */
  const Q = [
    { q: 'Which class has the highest pending fees?', a: 'Class 9-B has ₹6,71,000 overdue across 36 students. 9-A and 10-C follow.', bars: [['9-B', 100, '₹6.7L'], ['9-A', 62, '₹4.2L'], ['10-C', 48, '₹3.2L']] },
    { q: 'Who is below 75% this month?', a: '14 students are below 75% this month. Most are in 8-A and 9-C.', rows: [['Ravi T.', '8-A', '68%', 't-red'], ['Sneha P.', '9-C', '71%', 't-amb'], ['Imran S.', '8-A', '72%', 't-amb']], act: 'Notify their parents' },
    { q: 'Collections this week by class', a: '₹4.8L collected this week, 12% more than last week.', bars: [['10-A', 100, '₹92K'], ['9-B', 85, '₹78K'], ['8-C', 66, '₹61K'], ['7-A', 48, '₹44K']] },
    { q: 'Which teachers haven’t updated syllabus?', a: '4 teachers haven’t updated syllabus progress in over 7 days.', rows: [['Anitha S.', 'Maths · 9-A', '9 days', 't-red'], ['Ravi K.', 'Science · 8-B', '8 days', 't-amb'], ['Meena R.', 'English · 7-C', '7 days', 't-amb']], act: 'Send a reminder' },
  ];
  const ai = $('[data-ai]');
  if (ai) {
    const conv = $('.ai__conv', ai), chips = $('.ai__chips', ai), input = $('#ai-input'), form = $('.ai__box', ai);
    chips.innerHTML = Q.map((x, i) => `<button type="button" data-q="${i}">${icon('sparkles')}${x.q}</button>`).join('');
    let run = 0, timers = [], idx = 0, auto = true, started = false;
    const later = (fn, ms) => timers.push(setTimeout(fn, reduce ? 0 : ms));
    const clear = () => { timers.forEach(clearTimeout); timers = []; };
    const answerHTML = (x) => {
      let h = `<p>${x.a}</p>`;
      if (x.bars) h += x.bars.map(([c, w, v], i) => `<div class="abar${i === 0 ? ' top' : ''}"><span>${c}</span><span><i data-css="--w:${w}%;animation-delay:${i * .08}s"></i></span><span>${v}</span></div>`).join('');
      if (x.rows) h += x.rows.map(([n, c, v, t], i) => `<div class="arow" data-css="animation-delay:${i * .08}s"><b>${n}</b><em>${c}</em><span class="tag ${t}">${v}</span></div>`).join('') + `<span class="aact">${x.act}</span>`;
      return h;
    };
    const ask = (i, custom) => {
      clear(); run++; const my = run; idx = i;
      ai.classList.remove('is-focus', 'is-sending');
      $$('button', chips).forEach((b, k) => b.classList.toggle('is-on', k === i && !custom));
      const x = custom ? { q: custom, a: 'In the live app, ZoCampus answers questions like this from your own records. Chat with us on WhatsApp to see it with your campus data.' } : Q[i];
      // keep the last answer on screen (faded) while the next question is typed, so the box never sits empty
      conv.classList.add('is-dim');
      // type the question into the box
      ai.classList.add('is-typing'); input.value = '';
      const text = x.q, step = reduce ? text.length : 2;
      let n = 0;
      const type = () => {
        if (my !== run) return;
        n = Math.min(text.length, n + step); input.value = text.slice(0, n);
        if (n < text.length) later(type, 28);
        else later(send, 260);
      };
      const send = () => {
        if (my !== run) return;
        ai.classList.add('is-sending');
        later(() => {
          if (my !== run) return;
          ai.classList.remove('is-typing', 'is-sending'); input.value = '';
          conv.classList.remove('is-dim');
          conv.innerHTML = `<div class="q">${text.replace(/</g, '&lt;')}</div><div class="a"><span class="ico">${icon('sparkles')}</span><div class="a__body"><span class="thinking"><i></i><i></i><i></i> Looking through your records…</span></div></div>`;
          later(() => {
            if (my !== run) return;
            $('.a__body', conv).innerHTML = answerHTML(x);
            if (auto && !custom) later(() => ask((idx + 1) % Q.length), 4200);
          }, 900);
        }, 220);
      };
      if (custom) { input.value = ''; send(); } else type();
    };
    chips.addEventListener('click', (e) => { const b = e.target.closest('button[data-q]'); if (b) { auto = true; ask(+b.dataset.q); } });
    // The person tapped the box: stop the demo at once and hand the box over to them.
    const takeOver = () => {
      clear(); run++;
      if (ai.classList.contains('is-typing')) input.value = '';
      ai.classList.remove('is-typing', 'is-sending');
      conv.classList.remove('is-dim');
      $$('button', chips).forEach(b => b.classList.remove('is-on'));
      ai.classList.add('is-focus'); input.placeholder = 'Type your own question';
    };
    input.addEventListener('pointerdown', takeOver);
    input.addEventListener('focus', takeOver);
    input.addEventListener('blur', () => {
      ai.classList.remove('is-focus'); input.placeholder = 'Ask anything about your campus…';
      if (auto && !input.value.trim()) later(() => ask((idx + 1) % Q.length), 4000);
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); const v = input.value.trim(); if (v) { auto = false; ask(0, v); } });
    new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting && !started) { started = true; later(() => ask(0), 500); o.disconnect(); } }), { threshold: .35 }).observe(ai);
  }

  /* ---------- details cards that grow out of what was clicked ---------- */
  const dim = $('.dim');
  let openSheet = null, openFrom = null;
  const rectTransform = (from, to) => {
    const sx = from.width / to.width, sy = from.height / to.height;
    return `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${sx}, ${sy})`;
  };
  const open = (id, from) => {
    if (openSheet) return;
    const sheet = $('#sheet-' + id); if (!sheet) return;
    const card = $('.sheet__card', sheet);
    openSheet = sheet; openFrom = from;
    setMenu(false);
    dim.hidden = false; sheet.hidden = false;
    document.documentElement.style.overflow = 'hidden';
    requestAnimationFrame(() => dim.classList.add('is-on'));
    if (!reduce && from) {
      const fr = from.getBoundingClientRect(), to = card.getBoundingClientRect();
      sheet.classList.add('is-growing');
      card.animate([{ transform: rectTransform(fr, to), borderRadius: '24px', opacity: .6 }, { transform: 'none', borderRadius: getComputedStyle(card).borderRadius, opacity: 1 }], { duration: 520, easing: EASE });
      setTimeout(() => sheet.classList.remove('is-growing'), 180);
    }
    if (id === 'attendance') renderMonth(0);
    fitSheet();
    // On phones, don't pop the keyboard by itself; people tap the box when ready.
    const touch = matchMedia('(hover: none)').matches;
    setTimeout(() => ((!touch && sheet.querySelector('input')) || $('.sheet__close', sheet)).focus({ preventScroll: true }), reduce ? 0 : 380);
  };
  // Keep the open sheet inside the part of the screen the keyboard doesn't cover.
  const vv = window.visualViewport;
  function fitSheet() {
    if (!openSheet || !vv) return;
    const s = openSheet.style;
    s.top = vv.offsetTop + 'px'; s.height = vv.height + 'px'; s.bottom = 'auto';
    openSheet.style.setProperty('--vvh', vv.height + 'px');
    const f = document.activeElement;
    if (f && f.matches('input, textarea') && openSheet.contains(f)) f.scrollIntoView({ block: 'center' });
  }
  if (vv) { vv.addEventListener('resize', fitSheet); vv.addEventListener('scroll', fitSheet); }
  $$('.sheet input').forEach(i => i.addEventListener('focus', () => setTimeout(fitSheet, 300)));
  const close = () => {
    if (!openSheet) return;
    const sheet = openSheet, card = $('.sheet__card', sheet), from = openFrom;
    openSheet = null; openFrom = null;
    dim.classList.remove('is-on');
    const done = () => { sheet.style.top = sheet.style.height = sheet.style.bottom = ''; sheet.hidden = true; dim.hidden = true; document.documentElement.style.overflow = ''; from && from.focus({ preventScroll: true }); };
    if (!reduce && from && from.offsetParent) {
      sheet.classList.add('is-growing');
      const fr = from.getBoundingClientRect(), to = card.getBoundingClientRect();
      const a = card.animate([{ transform: 'none', opacity: 1 }, { transform: rectTransform(fr, to), opacity: .4, borderRadius: '24px' }], { duration: 400, easing: EASE });
      a.onfinish = () => { sheet.classList.remove('is-growing'); done(); };
    } else done();
  };
  $$('.js-open').forEach(b => b.addEventListener('click', () => open(b.dataset.open, b)));
  $$('.js-signin').forEach(b => b.addEventListener('click', () => open('signin', b)));
  $$('.sheet__close, .js-close').forEach(b => b.addEventListener('click', close));
  dim.addEventListener('click', close);
  $$('.sheet').forEach(s => s.addEventListener('click', (e) => { if (e.target === s) close(); }));
  addEventListener('keydown', (e) => {
    if (!openSheet) return;
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') { // keep focus inside the open card
      const f = $$('button, a[href], input', openSheet).filter(x => !x.disabled && x.offsetParent);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });

  /* attendance calendar in the details card */
  let month = 0;
  const grid = $('[data-att="grid"]'), tip = $('[data-att="tip"]');
  const renderMonth = (m) => {
    month = m; const M = MONTHS[m];
    $('[data-att="month"]').textContent = M.name;
    $('[data-att="pct"]').textContent = M.pct; $('[data-att="present"]').textContent = M.present;
    $('[data-att="absent"]').textContent = M.absent; $('[data-att="leave"]').textContent = M.leave;
    grid.innerHTML = '<span></span>'.repeat(M.lead) + M.days.map(([d, s, t]) => `<button type="button" class="${s}${t.includes('(today)') ? ' today' : ''}" data-tip="${t}" aria-label="${t}">${d}</button>`).join('');
    tip.textContent = 'Tap or hover a date for details';
    $('[data-cal="prev"]').disabled = m === 0; $('[data-cal="next"]').disabled = m === MONTHS.length - 1;
  };
  if (grid) {
    const show = (b) => { $$('button', grid).forEach(x => x.classList.toggle('is-on', x === b)); tip.textContent = b.dataset.tip; };
    grid.addEventListener('mouseover', (e) => { const b = e.target.closest('button'); if (b) show(b); });
    grid.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(b); });
    grid.addEventListener('focusin', (e) => { const b = e.target.closest('button'); if (b) show(b); });
    $$('[data-cal]').forEach(b => b.addEventListener('click', () => {
      const n = month + (b.dataset.cal === 'next' ? 1 : -1); if (n < 0 || n >= MONTHS.length) return;
      grid.style.opacity = 0; setTimeout(() => { renderMonth(n); grid.style.opacity = 1; }, reduce ? 0 : 180);
    }));
  }

  /* sign in: go to the campus's own address */
  const si = $('#signin-form');
  if (si) {
    const inp = $('#campus'), err = $('.si__err', si);
    inp.addEventListener('input', () => { inp.value = inp.value.toLowerCase().replace(/^https?:\/\//, '').replace(/\.zocampus\.in.*$/, '').replace(/[^a-z0-9-]/g, ''); err.hidden = true; });
    si.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = inp.value.trim();
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)) { err.hidden = false; inp.focus(); return; }
      location.href = `https://${v}.zocampus.in`;
    });
  }
})();
