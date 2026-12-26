// Investment Planner front end. Plain JavaScript, no build step.
// Every value that comes from the server or a connected source is set as text, never as HTML.
(function () {
  'use strict';

  // ---------- Small helpers ----------
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k === 'class') e.className = v;
      else if (k === 'style') Object.assign(e.style, v);
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'required' || k === 'hidden') e[k] = !!v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(parent, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(parent, k); }); return; }
    parent.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  function S(tag, attrs, text) {
    var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  var inr = function (n) { return (n < 0 ? '−' : '') + '₹' + Math.round(Math.abs(n)).toLocaleString('en-IN'); };
  var pct = function (n) { return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; };
  var short = function (n) {
    var a = Math.abs(n), s = n < 0 ? '−' : '';
    if (a >= 9995000) return s + '₹' + (a / 1e7).toFixed(2) + ' Cr';
    if (a >= 100000) return s + '₹' + (a / 1e5).toFixed(a >= 1e6 ? 1 : 2) + ' L';
    return s + '₹' + Math.round(a).toLocaleString('en-IN');
  };
  var tidy = function (s) { return s.replace('.0 L', ' L').replace('.00 Cr', ' Cr'); };
  var sign = function (n) { return n >= 0 ? 'pos' : 'neg'; };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function monthLabel(m) {
    var now = new Date(), d = new Date(now.getFullYear(), now.getMonth() + m, 1);
    return MON[d.getMonth()] + ' ' + d.getFullYear();
  }
  function ago(iso) {
    if (!iso) return 'never';
    var s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 90) return 'just now';
    if (s < 5400) return Math.round(s / 60) + ' min ago';
    if (s < 129600) return Math.round(s / 3600) + ' h ago';
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  var KIND = { equity: 'Equity', debt: 'Debt / fixed income', gold: 'Gold', cash: 'Cash', property: 'Property', other: 'Other' };
  var ALLOC_NAME = { equity: 'Equity', debt: 'Debt', gold: 'Gold / commodity', hybrid: 'Hybrid funds', cash: 'Cash', property: 'Property', other: 'Other' };
  var ALLOC_COLOR = { equity: 'var(--s1)', debt: 'var(--s3)', gold: 'var(--s4)', hybrid: 'var(--s5)', cash: 'var(--s6)', property: 'var(--s2)', other: 'var(--neutral)' };
  var STATUS = { connected: 'Connected', pending: 'Sign-in not finished', needs_signin: 'Sign in again', error: 'Last refresh failed' };

  // ---------- Server calls ----------
  function api(method, url, body) {
    return fetch('/api' + url, {
      method: method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      return res.text().then(function (t) {
        var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
        if (res.status === 401 && url.indexOf('/auth/') !== 0) { state.user = null; go('/login'); }
        if (!res.ok) { var err = new Error((j && j.error) || 'Request failed (' + res.status + ').'); err.status = res.status; throw err; }
        return j;
      });
    });
  }

  var state = { user: null, signupOpen: true };

  function flash(text, kind) {
    var box = $('flash'); box.textContent = '';
    if (text) {
      box.appendChild(h('div', { class: 'msg ' + (kind || ''), role: kind === 'err' ? 'alert' : 'status', text: text }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
  var pending = null;
  function flashNext(text, kind) { pending = [text, kind]; }
  function busy(btn, p) {
    btn.disabled = true;
    return p.then(function (v) { btn.disabled = false; return v; }, function (e) { btn.disabled = false; throw e; });
  }
  function fail(e) { flash(e.message || String(e), 'err'); }
  function formData(form) {
    var o = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name) return;
      o[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return o;
  }

  // ---------- Tooltip ----------
  var tipEl = $('tip');
  function showTip(e, title, lines) {
    tipEl.textContent = '';
    tipEl.appendChild(h('b', { text: title }));
    (lines || []).forEach(function (l) { tipEl.appendChild(h('div', null, h('span', { text: l[0] }), h('span', { text: l[1] }))); });
    tipEl.style.display = 'block';
    var w = tipEl.offsetWidth, ht = tipEl.offsetHeight;
    var x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > window.innerWidth - 8) x = e.clientX - w - 14;
    if (y + ht > window.innerHeight - 8) y = e.clientY - ht - 14;
    tipEl.style.left = Math.max(8, x) + 'px'; tipEl.style.top = Math.max(8, y) + 'px';
  }
  function hideTip() { tipEl.style.display = 'none'; }
  function tip(node, title, lines) {
    node.addEventListener('mousemove', function (e) { showTip(e, title, lines); });
    node.addEventListener('mouseleave', hideTip);
  }
  document.addEventListener('touchstart', function (e) {
    if (!e.target.closest || !e.target.closest('svg, .seg, .barrow, .div')) hideTip();
  }, { passive: true });

  // ---------- Routing ----------
  var ROUTES = {};
  function go(path) { if (location.hash !== '#' + path) location.hash = '#' + path; else route(); }
  function route() {
    hideTip();
    var raw = location.hash.replace(/^#/, '') || '/';
    var path = raw.split('?')[0], query = new URLSearchParams(raw.split('?')[1] || '');
    var publicPage = path === '/login' || path === '/signup';
    if (!state.user && !publicPage) return go('/login');
    if (state.user && publicPage) return go('/');
    $('topbar').hidden = !state.user;
    $('who').textContent = state.user ? state.user.email : '';
    Array.prototype.forEach.call($('nav').children, function (a) { a.className = a.getAttribute('href') === '#' + path ? 'on' : ''; });
    flash(pending ? pending[0] : '', pending ? pending[1] : '');
    pending = null;
    var view = ROUTES[path] || ROUTES['/'];
    var root = $('app'); root.textContent = '';
    try { view(root, query); } catch (e) { console.error(e); fail(e); }
  }
  window.addEventListener('hashchange', route);

  // ---------- Log in / sign up ----------
  function authPage(mode) {
    return function (root) {
      var signup = mode === 'signup';
      var form = h('form', { class: 'stack' },
        h('label', null, 'Email', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true })),
        h('label', null, 'Password' + (signup ? ' (at least 10 characters)' : ''),
          h('input', { name: 'password', type: 'password', autocomplete: signup ? 'new-password' : 'current-password', required: true, minlength: signup ? 10 : null })),
        h('button', { type: 'submit', text: signup ? 'Create account' : 'Log in' }));
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        busy(form.querySelector('button'), api('POST', '/auth/' + mode, formData(form))).then(function (r) {
          state.user = r.user; go('/');
        }, fail);
      });
      root.appendChild(h('div', { class: 'narrow' },
        h('div', { class: 'card' },
          h('h1', { class: 'page', text: signup ? 'Create your account' : 'Log in' }),
          h('p', { class: 'sub', text: 'Track your investments from Tickertape, other sources and your own entries, and plan toward your goals.' }),
          form,
          h('p', { class: 'note' }, signup
            ? ['Already have an account? ', h('a', { href: '#/login', text: 'Log in' })]
            : state.signupOpen ? ['New here? ', h('a', { href: '#/signup', text: 'Create an account' })] : 'Sign-up is closed on this server.'))));
    };
  }
  ROUTES['/login'] = authPage('login');
  ROUTES['/signup'] = authPage('signup');

  // ---------- Charts shared by the dashboard ----------
  function split(target, items, thin) {
    var total = items.reduce(function (s, i) { return s + i.value; }, 0) || 1;
    var bar = h('div', { class: 'seg' + (thin ? ' thin' : '') }), list = h('div', { class: 'rows' });
    items.forEach(function (i) {
      var share = i.value / total * 100;
      var lines = [['Share', share.toFixed(1) + '%']];
      if (i.amount !== undefined) lines.unshift(['Value', inr(i.amount)]);
      if (i.value > 0) {
        var s = h('div', { text: !thin && share >= 9 ? share.toFixed(0) + '%' : '' });
        s.style.flex = i.value + ' 1 0'; s.style.background = i.color;
        if (i.dark) s.style.color = '#0b0b0b';
        tip(s, i.name, lines); bar.appendChild(s);
      }
      var sw = h('i'); sw.style.background = i.color;
      var r = h('div', null, sw, h('span', { text: i.name }), h('span', { class: 'n', text: i.amount !== undefined ? short(i.amount) : '' }),
        h('span', { class: 'p', text: share.toFixed(1) + '%' }));
      tip(r, i.name, lines); list.appendChild(r);
    });
    target.appendChild(bar); target.appendChild(list);
  }

  function table(head, rows, numericFrom) {
    return h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, head.map(function (t, i) { return h('th', { class: i >= numericFrom ? 'num' : null, text: t }); }))),
      h('tbody', null, rows)));
  }
  function td(text, cls) { return h('td', { class: cls || null, text: text == null ? '' : String(text) }); }

  // Value at the end of each month, from `start`, adding `monthly` (raised by `step` each year), growing at r a year.
  function path(start, r, monthly, step, n) {
    var c = start, s = monthly, rm = Math.pow(1 + r, 1 / 12) - 1, out = [start];
    for (var m = 0; m < n; m++) { if (m && m % 12 === 0) s *= 1 + step; c = (c + s) * (1 + rm); out.push(c); }
    return out;
  }
  function paidIn(cost, monthly, step, n) {
    var c = cost, s = monthly, out = [cost];
    for (var m = 0; m < n; m++) { if (m && m % 12 === 0) s *= 1 + step; c += s; out.push(c); }
    return out;
  }
  function monthsUntil(iso) {
    var d = new Date(iso), now = new Date();
    return Math.max(1, (d.getFullYear() - now.getFullYear()) * 12 + d.getMonth() - now.getMonth());
  }
  // Monthly amount (raised by step each year) that reaches target in n months at return r.
  function monthlyNeeded(start, target, r, step, n) {
    if (path(start, r, 0, step, n)[n] >= target) return 0;
    var lo = 0, hi = target;
    for (var i = 0; i < 60; i++) { var mid = (lo + hi) / 2; if (path(start, r, mid, step, n)[n] < target) lo = mid; else hi = mid; }
    return hi;
  }
  // Money a goal starts from: the amount set aside for it, or else everything held now
  // (less locked-in holdings unless the goal counts them).
  function goalStart(p, g) {
    if (g.setAside != null) {
      var ratio = p.totals.costKnown && p.totals.current ? p.totals.invested / p.totals.current : 1;
      return { start: g.setAside, cost: g.setAside * ratio, lockedOut: 0, setAside: true };
    }
    var locked = g.includeLocked ? 0 : p.totals.lockedValue;
    var lockedCost = g.includeLocked ? 0 : p.totals.lockedCost;
    var start = p.totals.current - locked;
    var cost = p.totals.costKnown ? p.totals.invested - lockedCost : start;
    return { start: Math.max(0, start), cost: Math.max(0, cost), lockedOut: locked, setAside: false };
  }
  // A target in today's money grows with inflation until the goal date.
  function goalTarget(g, n) { return g.target * Math.pow(1 + (g.infl || 0) / 100, n / 12); }

  // ---------- Dashboard ----------
  ROUTES['/'] = function (root) {
    root.appendChild(h('p', { class: 'muted', text: 'Loading your portfolio…' }));
    Promise.all([api('GET', '/portfolio'), api('GET', '/goals'), api('GET', '/actions')]).then(function (r) {
      root.textContent = '';
      dashboard(root, r[0], r[1].goals, r[2].actions);
    }, fail);
  };

  function dashboard(root, p, goals, actions) {
    var head = h('div', { class: 'row-actions mb0' });
    var srcLine = p.sources.length
      ? p.sources.map(function (s) { return s.name + ' ' + (s.syncedAt ? 'updated ' + ago(s.syncedAt) : '(' + (STATUS[s.status] || s.status) + ')'); }).join(' · ')
      : 'No connected sources yet.';
    head.appendChild(h('span', { class: 'sub m0', text: srcLine + (p.tickertape && p.tickertape.usdInr ? ' · US holdings at ₹' + p.tickertape.usdInr + ' per USD' : '') }));
    if (p.sources.length) {
      var refresh = h('button', { class: 'ghost', type: 'button', text: 'Refresh all' });
      refresh.addEventListener('click', function () {
        busy(refresh, Promise.all(p.sources.map(function (s) { return api('POST', '/connections/' + s.id + '/sync').catch(function (e) { return { ok: false, error: e.message }; }); })))
          .then(function (res) {
            var bad = res.filter(function (x) { return !x.ok; });
            if (bad.length) flashNext(bad.length + ' source(s) could not refresh. See Connections.', 'err');
            route();
          });
      });
      head.appendChild(refresh);
    }
    root.appendChild(h('h1', { class: 'page', text: 'Dashboard' }));
    root.appendChild(head);
    p.sources.forEach(function (s) {
      if (s.status === 'needs_signin' || s.status === 'error') root.appendChild(h('p', { class: 'msg err' }, s.name + ': ' + (s.error || STATUS[s.status]) + ' ', h('a', { href: '#/connections', text: 'Fix on Connections' })));
      if (s.warnings && s.warnings.length) root.appendChild(h('details', { class: 'msg' }, h('summary', { text: s.name + ': some figures are incomplete (' + s.warnings.length + ')' }),
        h('ul', { class: 'small' }, s.warnings.map(function (w) { return h('li', { text: w }); }))));
    });
    root.appendChild(h('div', { class: 'mt' }));

    if (!p.sources.length && !p.holdings.length) {
      root.appendChild(h('div', { class: 'card empty' },
        h('h2', { text: 'Add your investments' }),
        h('p', { class: 'muted', text: 'Connect Tickertape to bring in your stocks and mutual funds, connect another MCP server, or add holdings yourself.' }),
        h('div', { class: 'choices' },
          h('a', { class: 'btn', href: '#/connections', text: 'Connect Tickertape' }),
          h('a', { class: 'btn ghost', href: '#/holdings', text: 'Add a holding or import a CSV' }),
          h('a', { class: 'btn ghost', href: '#/goals', text: 'Set a goal' }))));
      if (goals.length) goalSection(root, p, goals);
      return;
    }

    if (goals.length) goalSection(root, p, goals);
    else root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'No goal yet' }),
      h('p', { class: 'muted m0' }, 'Set a target and a date to see your path and the monthly amount you need. ', h('a', { href: '#/goals', text: 'Add a goal' }))));

    // Tiles
    var t = p.totals, gain = t.current - t.invested, ret = t.invested ? gain / t.invested * 100 : 0;
    var tiles = h('div', { class: 'tiles' });
    [['Total value', short(t.current), '', inr(t.current)],
     ['Invested', t.costKnown ? short(t.invested) : '—', '', t.costKnown ? inr(t.invested) : 'Some holdings have no cost'],
     ['Gain', t.costKnown ? (gain >= 0 ? '+' : '') + short(gain) : '—', t.costKnown ? sign(gain) : '', 'Earned by your money, not paid in'],
     ['Return', t.costKnown && t.invested ? pct(ret) : '—', t.costKnown ? sign(ret) : '', 'On everything invested so far']
    ].forEach(function (x) {
      tiles.appendChild(h('div', { class: 'tile' }, h('div', { class: 'label', text: x[0] }), h('div', { class: 'value ' + x[2], text: x[1] }), h('div', { class: 'foot', text: x[3] })));
    });
    root.appendChild(tiles);

    stepsCard(root, actions);

    // Where the money is
    var classesBox = h('div'), allocBox = h('div');
    var g1 = h('div', { class: 'grid' },
      h('div', { class: 'card' }, h('h2', { text: 'Where your money is' }), classesBox),
      h('div', { class: 'card' }, h('h2', { text: 'Equity, debt and gold' }), allocBox));
    root.appendChild(g1);
    var spare = [1, 2, 3, 5, 6, 4];
    split(classesBox, p.classes.map(function (c, i) {
      var slot = spare[i % spare.length];
      return { name: c.name, value: c.current, amount: c.current, color: 'var(--s' + slot + ')', dark: slot === 4 };
    }));
    split(allocBox, p.allocation.map(function (a) {
      return { name: ALLOC_NAME[a.key] || a.key, value: a.current, amount: a.current, color: ALLOC_COLOR[a.key] || 'var(--neutral)' };
    }), true);

    var tt = p.tickertape;
    if (p.marketCap.length) {
      allocBox.appendChild(h('h2', { class: 'h2-gap', text: 'Company size (shares and equity funds)' }));
      var CAP_COLOR = { 'Large cap': 'var(--seq-hi)', 'Mid cap': 'var(--seq-mid)', 'Small cap': 'var(--seq-lo)' };
      split(allocBox, p.marketCap.map(function (c) { return { name: c.name, value: c.value, amount: c.value, color: CAP_COLOR[c.name] || 'var(--neutral)' }; }), true);
    }
    var secBox = h('div'), mfBox = h('div');
    if (p.sectors.length || (tt && tt.mutualFunds.length)) {
      root.appendChild(h('div', { class: 'grid' },
        p.sectors.length ? h('div', { class: 'card' }, h('h2', { text: 'Sectors (shares and equity funds)' }), secBox,
          h('p', { class: 'note', text: 'Tickertape funds are split by what they hold. Holdings from other sources count under the sector you give them, or "Not classified".' })) : null,
        tt && tt.mutualFunds.length ? h('div', { class: 'card' }, h('h2', { text: 'Mutual funds against their category' }),
          tt.mfXirr ? h('p', { class: 'sub hero-sub', text: 'Overall yearly return ' + tt.mfXirr.portfolio + '% against a category average of ' + tt.mfXirr.category + '%.' }) : null,
          mfBox,
          h('div', { class: 'legend' }, h('span', null, h('i', { class: 'box sw-s1' }), 'Ahead of category'), h('span', null, h('i', { class: 'box sw-neg' }), 'Behind category')),
          h('p', { class: 'note', text: 'Bars show your yearly return in each fund minus the category average, in percentage points.' })) : null));
    }
    var maxS = p.sectors.length ? p.sectors[0].weightPct : 1;
    p.sectors.forEach(function (s) {
      var f = h('div', { class: 'barfill' }); f.style.width = (s.weightPct / maxS * 100) + '%';
      var r = h('div', { class: 'barrow' }, h('span', { text: s.name }), h('div', { class: 'track' }, f), h('span', { class: 'pct', text: s.weightPct.toFixed(1) + '%' }));
      tip(r, s.name, [['Value', inr(s.value)], ['Share of shares and funds', s.weightPct.toFixed(1) + '%']]);
      secBox.appendChild(r);
    });
    if (tt) {
      var list = tt.mutualFunds.filter(function (m) { return m.xirr != null && m.categoryXirr != null; })
        .map(function (m) { return { m: m, d: m.xirr - m.categoryXirr }; }).sort(function (a, b) { return b.d - a.d; });
      var maxD = Math.max.apply(null, list.map(function (x) { return Math.abs(x.d); }).concat([0.01]));
      list.forEach(function (x) {
        var b = h('i', { class: x.d >= 0 ? 'up' : 'down' }); b.style.width = (Math.abs(x.d) / maxD * 50) + '%';
        var r = h('div', { class: 'div' }, h('span', { class: 'name', text: x.m.name }), h('div', { class: 'axis' }, b),
          h('span', { class: 'fig', text: (x.d >= 0 ? '+' : '−') + Math.abs(x.d).toFixed(2) + ' pts' }));
        tip(r, x.m.name, [['Your yearly return', x.m.xirr.toFixed(2) + '%'], ['Category average', x.m.categoryXirr.toFixed(2) + '%'],
          ['Current value', inr(x.m.current)], ['Gain', inr(x.m.current - x.m.invested)]]);
        mfBox.appendChild(r);
      });

      if (tt.mutualFunds.length) root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Mutual funds' }),
        table(['Fund', 'Type', 'Invested', 'Current', 'Gain', 'XIRR', 'Category XIRR', 'vs category'], tt.mutualFunds.map(function (m) {
          var gain = m.current - m.invested, has = m.xirr != null && m.categoryXirr != null, d = has ? m.xirr - m.categoryXirr : 0;
          return h('tr', null, td(m.name), td(m.type), td(inr(m.invested), 'num'), td(inr(m.current), 'num'), td(inr(gain), 'num ' + sign(gain)),
            td(m.xirr != null ? m.xirr.toFixed(2) + '%' : '—', 'num'), td(m.categoryXirr != null ? m.categoryXirr.toFixed(2) + '%' : '—', 'num'),
            td(has ? pct(d) : '—', 'num ' + (has ? sign(d) : '')));
        }), 2)));
      if (tt.stocks.length) root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Indian stocks and ETFs' }),
        table(['Ticker', 'Name', 'Sector', 'Cap', 'Qty', 'Avg cost', 'Invested', 'Current', 'Gain', 'Return'],
          tt.stocks.slice().sort(function (a, b) { return (b.current ?? b.invested) - (a.current ?? a.invested); }).map(function (s) {
            var has = s.current != null, g = has ? s.current - s.invested : 0;
            return h('tr', null, td(s.ticker), td(s.name), td(s.sector || ''), td(s.cap || ''), td(s.qty ? s.qty.toLocaleString('en-IN') : '', 'num'),
              td(s.avg ? '₹' + s.avg.toFixed(2) : '', 'num'), td(inr(s.invested), 'num'), td(has ? inr(s.current) : '—', 'num'),
              td(has ? inr(g) : '—', 'num ' + (has ? sign(g) : '')), td(has && s.invested ? pct(g / s.invested * 100) : '—', 'num ' + (has ? sign(g) : '')));
          }), 4)));
      if (tt.usStocks.length) root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'US stocks' }),
        table(['Ticker', 'Name', 'Sector', 'Qty', 'Avg cost (USD)'], tt.usStocks.map(function (s) {
          return h('tr', null, td(s.ticker), td(s.name), td(s.sector), td(s.qty, 'num'), td('$' + s.avg.toFixed(2), 'num'));
        }), 3)));
    }

    if (p.external.length) root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'From your other connections' }),
      table(['Source', 'Name', 'Ticker', 'Type', 'Qty', 'Invested', 'Value', 'Gain'], p.external.map(function (x) {
        var g = x.invested == null ? null : x.value - x.invested;
        return h('tr', null, td(x.source), td(x.name), td(x.ticker), td(KIND[x.kind] || x.kind), td(x.qty == null ? '' : x.qty, 'num'),
          td(x.invested == null ? '' : inr(x.invested), 'num'), td(inr(x.value), 'num'), td(g == null ? '' : inr(g), 'num ' + (g == null ? '' : sign(g))));
      }), 4)));

    if (p.holdings.length) root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Your own holdings' }),
      table(['Name', 'Type', 'Value as of', 'Invested', 'Value', 'Gain'], p.holdings.map(function (x) {
        var g = x.invested == null ? null : x.value - x.invested;
        return h('tr', null, td(x.name + (x.inGoal ? '' : ' (locked)')), td(x.group || KIND[x.kind] || x.kind),
          td((x.asOf || '') + (x.estMonths ? ' + ' + x.estMonths + ' mo est.' : '')),
          td(x.invested == null ? '' : inr(x.invested), 'num'), td(inr(x.value), 'num'), td(g == null ? '' : inr(g), 'num ' + (g == null ? '' : sign(g))));
      }), 3),
      h('p', { class: 'note' }, 'Edit these on ', h('a', { href: '#/holdings', text: 'My holdings' }), '. "mo est." means monthly instalments were added since the last real figure, with market movement left out.')));

    projectionCard(root, p);
  }

  // ---------- Goals on the dashboard: hero, path chart, scenarios ----------
  function goalSection(root, p, goals) {
    var TAB = 'planner.goalTab.v2';
    var tabs = h('div', { class: 'tabs' });
    var kicker = h('div', { class: 'kicker' }), now = h('span'), of = h('small'), line = h('div', { class: 'line' }), pc = h('span');
    var fill = h('div', { class: 'fill' }); fill.style.width = '0';
    var meter = h('div', { class: 'meter' }, fill), marksBox = h('div', { class: 'marks' });
    [0.25, 0.5, 0.75].forEach(function (q) { var t = h('div', { class: 'tick' }); t.style.left = 'calc(' + (q * 100) + '% - 1px)'; meter.appendChild(t); });
    var hero = h('div', { class: 'card hero' }, kicker,
      h('div', { class: 'top' }, h('div', null, h('div', { class: 'big' }, now, ' ', of), line), h('div', { class: 'pctbig' }, pc, h('small', { text: 'of the way there' }))),
      meter, marksBox);

    var form = h('form', null,
      h('label', null, 'Monthly investment ₹', h('input', { name: 'monthly', type: 'number', min: 0, step: 1000 })),
      h('label', null, 'Yearly step-up %', h('input', { name: 'step', type: 'number', min: 0, max: 50, step: 1 })),
      h('label', null, 'Assumed return % a year', h('input', { name: 'ret', type: 'number', min: -20, max: 30, step: 0.5 })),
      h('button', { type: 'submit', class: 'ghost', text: 'Save to this goal' }));
    var title = h('h2'), startLine = h('p', { class: 'sub hero-sub' }), need = h('p', { class: 'result' }), chart = h('div', { class: 'chart chart-gap' });
    var scen = h('tbody'), note = h('p', { class: 'note' });
    var phaseWrap = h('div', { class: 'scroll' }), phaseHead = h('thead'), phaseBody = h('tbody');
    phaseWrap.appendChild(h('table', null, phaseHead, phaseBody));
    var plan = h('div', { class: 'card' }, title, startLine, form, need, chart,
      h('div', { class: 'legend' },
        h('span', null, h('i', { class: 'sw-s1' }), 'At your assumed return'),
        h('span', null, h('i', { class: 'box sw-band' }), 'Range from 6% to 12% a year'),
        h('span', null, h('i', { class: 'sw-neutral' }), 'Money you put in'),
        h('span', null, h('i', { class: 'dash' }), 'Target')),
      h('div', { class: 'grid tight' }, h('div', { class: 'scroll' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { text: 'Return per year' }), h('th', { class: 'num', text: 'Value at goal date' }), h('th', { class: 'num', text: 'vs target' }))), scen)), phaseWrap),
      note);

    if (goals.length > 1) root.appendChild(tabs);
    root.appendChild(hero);
    root.appendChild(plan);

    var g, start, cost, N, T;
    goals.forEach(function (goal, i) {
      var b = h('button', { type: 'button', text: goal.name });
      b.addEventListener('click', function () { select(i); });
      tabs.appendChild(b);
    });

    function select(i) {
      g = goals[i]; N = monthsUntil(g.targetDate); T = goalTarget(g, N);
      try { localStorage.setItem(TAB, String(i)); } catch (e) {}
      Array.prototype.forEach.call(tabs.children, function (b, j) { b.className = j === i ? 'on' : ''; });
      var s = goalStart(p, g); start = s.start; cost = s.cost;
      form.monthly.value = g.monthly; form.step.value = g.step; form.ret.value = g.ret;
      title.textContent = 'Your path to ' + short(T);
      startLine.textContent = 'Starting from ' + inr(start) + (s.setAside ? ' set aside for this goal' : ' today') + ', target date ' + monthLabel(N) + '.' +
        (g.infl ? ' ' + short(g.target) + ' in today\'s money is ' + short(T) + ' then, at ' + g.infl + '% inflation.' : '') +
        (s.lockedOut ? ' Locked-in holdings (' + inr(s.lockedOut) + ') are left out of this goal.' : '');
      phaseHead.textContent = ''; phaseBody.textContent = '';
      phaseWrap.hidden = !g.rows.length;
      if (g.rows.length) {
        var cols = g.phases.length ? g.phases : ['Amount'];
        phaseHead.appendChild(h('tr', null, h('th', { text: 'Each month into' }), cols.map(function (c) { return h('th', { class: 'num', text: c }); })));
        g.rows.forEach(function (r) { phaseBody.appendChild(h('tr', null, td(r.name), r.amounts.map(function (a) { return td(a ? inr(a) : '—', 'num'); }))); });
      }
      note.textContent = 'The chart assumes the same return every year; real markets will not move this smoothly. ' + (g.note || '');
      kicker.textContent = g.name;
      now.textContent = short(start); of.textContent = 'of ' + short(T);
      pc.textContent = (start / T * 100).toFixed(1) + '%';
      fill.style.width = '0';
      setTimeout(function () { fill.style.width = Math.min(100, start / T * 100) + '%'; }, 50);
      render();
    }

    function render() {
      var monthly = +form.monthly.value || 0, step = (+form.step.value || 0) / 100, r = (+form.ret.value || 0) / 100;
      var end = function (rr) { return path(start, rr, monthly, step, N)[N]; };
      var a = -0.5, b = 1;
      for (var i = 0; i < 60; i++) { var m0 = (a + b) / 2; if (end(m0) < T) a = m0; else b = m0; }
      var long = path(start, r, monthly, step, Math.max(240, N)), mid = long.slice(0, N + 1);
      need.textContent = '';
      add(need, [b >= 0.999 ? 'You need ' : 'You need about ', h('b', { text: b >= 0.999 ? 'more than 100% a year' : (b * 100).toFixed(1) + '% a year' }), ' to reach ' + short(T) + ' by ' + monthLabel(N) + '. ']);
      var gap = mid[N] - T;
      need.appendChild(h('span', { class: sign(gap), text: 'At ' + +(r * 100).toFixed(1) + '% you would have ' + short(mid[N]) + ', ' + (gap >= 0 ? short(gap) + ' ahead.' : short(-gap) + ' short.') }));
      if (gap < 0) {
        var m = monthlyNeeded(start, T, r, step, N);
        need.appendChild(h('span', { text: ' To get there at ' + +(r * 100).toFixed(1) + '%, put in about ' + inr(m) + ' a month' + (step ? ' (raised ' + +(step * 100).toFixed(1) + '% each year)' : '') + '.' }));
      }

      marksBox.textContent = '';
      var next = null;
      [0.25, 0.5, 0.75, 1].forEach(function (q, idx) {
        var amt = T * q, d = h('div', { class: idx === 3 ? 'last' : '' });
        d.style.left = (q * 100) + '%';
        d.appendChild(h('b', { text: tidy(short(amt)) }));
        if (start >= amt) { d.className += ' hit'; d.appendChild(document.createTextNode('reached')); }
        else {
          var at = -1;
          for (var k = 0; k < long.length; k++) if (long[k] >= amt) { at = k; break; }
          d.appendChild(document.createTextNode(at < 0 ? 'beyond ' + Math.round(long.length / 12) + ' years' : 'est. ' + monthLabel(at)));
          if (!next) next = { amt: amt, at: at };
        }
        marksBox.appendChild(d);
      });
      line.textContent = '';
      line.appendChild(h('b', { text: short(Math.max(0, T - start)) }));
      line.appendChild(document.createTextNode(' to go, ' + N + ' months left.'));
      if (next && next.at > 0) line.appendChild(document.createTextNode(' Next milestone: ' + tidy(short(next.amt)) + ', about ' + next.at + ' months away at ' + +(r * 100).toFixed(1) + '% a year.'));

      drawChart(chart, path(start, 0.06, monthly, step, N), mid, path(start, 0.12, monthly, step, N), paidIn(cost, monthly, step, N), r, T, N, start);

      scen.textContent = '';
      [-0.05, 0.06, 0.08, 0.10, 0.12].forEach(function (rr) {
        var v = end(rr), d = v - T;
        scen.appendChild(h('tr', null, td((rr * 100).toFixed(0) + '%'), td(inr(v), 'num'), td((d >= 0 ? '+' : '−') + inr(Math.abs(d)).replace('−', ''), 'num ' + sign(d))));
      });
    }

    form.addEventListener('input', render);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = Object.assign({}, g, { monthly: form.monthly.value, step: form.step.value, ret: form.ret.value });
      busy(form.querySelector('button'), api('PUT', '/goals/' + g.id, body)).then(function () {
        g.monthly = +form.monthly.value; g.step = +form.step.value; g.ret = +form.ret.value;
        flash('Saved to "' + g.name + '".', 'ok');
      }, fail);
    });
    var rt; window.addEventListener('resize', function () { if (!document.body.contains(chart)) return; clearTimeout(rt); rt = setTimeout(render, 120); });
    var saved = 0; try { saved = +localStorage.getItem(TAB) || 0; } catch (e) {}
    select(Math.min(saved, goals.length - 1));
  }

  function drawChart(box, lo, mid, hi, put, r, target, N, start) {
    box.textContent = '';
    var W = Math.max(320, box.clientWidth || 640), H = 320, L = 56, R = W < 560 ? 92 : 128, T = 16, B = 30;
    var top = Math.max(target, hi[N], mid[N]) * 1.08;
    var stepY = [1e5, 2.5e5, 5e5, 1e6, 2.5e6, 5e6, 1e7, 2.5e7, 5e7, 1e8, 2.5e8, 5e8, 1e9].filter(function (q) { return top / q <= 6; })[0] || 2.5e9;
    var stepX = N <= 24 ? 6 : N <= 60 ? 12 : N <= 180 ? 24 : 60;
    if (W < 560) stepX *= 2;
    var ymax = Math.ceil(top / stepY) * stepY;
    var X = function (m) { return L + (W - L - R) * m / N; }, Y = function (v) { return T + (H - T - B) * (1 - Math.max(0, v) / ymax); };
    var svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, height: H, role: 'img', 'aria-label': 'Projected portfolio value by month against the target' });
    for (var v = 0; v <= ymax + 1; v += stepY) {
      svg.appendChild(S('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: v ? 'var(--line)' : 'var(--axis)', 'stroke-width': 1 }));
      svg.appendChild(S('text', { x: L - 8, y: Y(v) + 4, 'text-anchor': 'end' }, v ? tidy(short(v)) : '0'));
    }
    for (var m = 0; m <= N; m += stepX) svg.appendChild(S('text', { x: X(m), y: H - 8, 'text-anchor': m === 0 ? 'start' : m >= N - stepX / 3 ? 'end' : 'middle' }, monthLabel(m)));
    var line = function (a) { return a.slice(0, N + 1).map(function (val, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(val).toFixed(1); }).join(''); };
    var band = line(hi) + hi.slice(0, N + 1).map(function (_, i) { var j = N - i; return 'L' + X(j).toFixed(1) + ' ' + Y(lo[j]).toFixed(1); }).join('') + 'Z';
    svg.appendChild(S('path', { d: band, fill: 'var(--band)' }));
    svg.appendChild(S('line', { x1: L, x2: W - R, y1: Y(target), y2: Y(target), stroke: 'var(--muted)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }));
    svg.appendChild(S('text', { x: L + 6, y: Y(target) - 7, class: 'ink' }, 'Target ' + short(target)));
    svg.appendChild(S('path', { d: line(put), fill: 'none', stroke: 'var(--neutral)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    svg.appendChild(S('path', { d: line(mid), fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    svg.appendChild(S('circle', { cx: X(0), cy: Y(start), r: 4.5, fill: 'var(--s1)', stroke: 'var(--card)', 'stroke-width': 2 }));
    for (var i = 1; i <= N; i++) if (mid[i] >= target) { svg.appendChild(S('circle', { cx: X(i), cy: Y(mid[i]), r: 6, fill: 'var(--card)', stroke: 'var(--s1)', 'stroke-width': 2.5 })); break; }
    var rp = +(r * 100).toFixed(1);
    var ends = [
      { y: Y(hi[N]), t: '12%: ' + short(hi[N]), c: 'var(--s1)', o: .45 },
      { y: Y(mid[N]), t: rp + '%: ' + short(mid[N]), c: 'var(--s1)', o: 1, b: true },
      { y: Y(lo[N]), t: '6%: ' + short(lo[N]), c: 'var(--s1)', o: .45 },
      { y: Y(put[N]), t: 'Put in: ' + short(put[N]), c: 'var(--neutral)', o: 1 },
    ].filter(function (e, i) { return i === 1 || !((i === 0 && rp === 12) || (i === 2 && rp === 6)); });
    ends.sort(function (a, b) { return a.y - b.y; });
    ends.forEach(function (e) { e.ly = e.y; });
    for (var k = 1; k < ends.length; k++) if (ends[k].ly - ends[k - 1].ly < 16) ends[k].ly = ends[k - 1].ly + 16;
    var over = ends[ends.length - 1].ly - (H - B);
    if (over > 0) ends.forEach(function (e) { e.ly -= over; });
    ends.forEach(function (e) {
      svg.appendChild(S('circle', { cx: X(N), cy: e.y, r: 4, fill: e.c, 'fill-opacity': e.o, stroke: 'var(--card)', 'stroke-width': 2 }));
      var t = S('text', { x: X(N) + 10, y: e.ly + 4, class: 'ink' }, W < 560 ? e.t.replace('Put in', 'In') : e.t);
      if (e.b) t.setAttribute('font-weight', '700');
      svg.appendChild(t);
    });
    var cross = S('line', { y1: T, y2: H - B, stroke: 'var(--axis)', 'stroke-width': 1, visibility: 'hidden' });
    var dot = S('circle', { r: 5, fill: 'var(--s1)', stroke: 'var(--card)', 'stroke-width': 2, visibility: 'hidden' });
    svg.appendChild(cross); svg.appendChild(dot);
    var hit = S('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
    hit.addEventListener('mousemove', function (e) {
      var bb = hit.getBoundingClientRect(), i = Math.max(0, Math.min(N, Math.round((e.clientX - bb.left) / bb.width * N)));
      cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', X(i)); dot.setAttribute('cy', Y(mid[i])); dot.setAttribute('visibility', 'visible');
      showTip(e, monthLabel(i), [['At 12% a year', short(hi[i])], ['At ' + rp + '% a year', short(mid[i])], ['At 6% a year', short(lo[i])],
        ['Money you put in', short(put[i])], ['Growth at your rate', short(mid[i] - put[i])]]);
    });
    hit.addEventListener('mouseleave', function () { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); });
    svg.appendChild(hit);
    box.appendChild(svg);
  }

  // ---------- Next steps checklist ----------
  function stepsCard(root, actions) {
    var card = h('div', { class: 'card' }, h('h2', { text: 'Next steps' }));
    var countEl = h('span'), barI = h('i'); barI.style.width = '0';
    var list = h('div', { class: 'steps' });
    function count() {
      var n = actions.filter(function (a) { return a.done; }).length;
      countEl.textContent = !actions.length ? 'No steps yet' : n === actions.length ? 'All ' + n + ' steps done' : n + ' of ' + actions.length + ' steps done';
      barI.style.width = (actions.length ? n / actions.length * 100 : 0) + '%';
    }
    function draw() {
      list.textContent = '';
      var groups = [];
      actions.forEach(function (a) { var g = groups.filter(function (x) { return x.name === a.group; })[0]; if (!g) groups.push(g = { name: a.group, items: [] }); g.items.push(a); });
      groups.forEach(function (g) {
        if (g.name) list.appendChild(h('h3', { text: g.name }));
        g.items.forEach(function (a) {
          var cb = h('input', { type: 'checkbox', checked: a.done });
          var del = h('button', { type: 'button', class: 'link', text: 'Remove' });
          var lab = h('label', { class: 'step' + (a.done ? ' done' : '') }, cb, h('span', null, a.text, a.detail ? h('small', { text: a.detail }) : null, del));
          cb.addEventListener('change', function () {
            a.done = cb.checked; lab.className = 'step' + (a.done ? ' done' : ''); count();
            api('PATCH', '/actions/' + a.id, { done: a.done }).catch(function (e) { a.done = !a.done; cb.checked = a.done; lab.className = 'step' + (a.done ? ' done' : ''); count(); fail(e); });
          });
          del.addEventListener('click', function (e) {
            e.preventDefault();
            api('DELETE', '/actions/' + a.id).then(function () { actions.splice(actions.indexOf(a), 1); draw(); count(); }, fail);
          });
          list.appendChild(lab);
        });
      });
    }
    var form = h('form', { class: 'addstep' },
      h('input', { name: 'text', placeholder: 'New step, e.g. Start a ₹25,000 SIP', required: true, maxlength: 300 }),
      h('input', { name: 'detail', placeholder: 'Detail (optional)', maxlength: 500 }),
      h('input', { name: 'group', placeholder: 'When (optional)', maxlength: 80 }),
      h('button', { type: 'submit', text: 'Add step' }));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = formData(form);
      busy(form.querySelector('button'), api('POST', '/actions', body)).then(function (r) {
        actions.push({ id: r.id, text: body.text, detail: body.detail || null, group: body.group || '', done: false });
        form.reset(); draw(); count();
      }, fail);
    });
    card.appendChild(h('div', { class: 'prog' }, countEl, h('div', { class: 'bar' }, barI)));
    card.appendChild(list);
    card.appendChild(form);
    card.appendChild(h('p', { class: 'note', text: 'Nothing here places an order. Ticks are saved to your account.' }));
    root.appendChild(card);
    draw(); count();
  }

  function projectionCard(root, p) {
    var out = h('p', { class: 'result' });
    var f = h('form', null,
      h('label', null, 'Starting amount ₹', h('input', { name: 'start', type: 'number', min: 0, step: 'any', value: Math.round(p.totals.current) })),
      h('label', null, 'Monthly investment ₹', h('input', { name: 'sip', type: 'number', min: 0, step: 'any', value: 25000 })),
      h('label', null, 'Yearly step-up %', h('input', { name: 'step', type: 'number', min: 0, max: 50, step: 0.5, value: 10 })),
      h('label', null, 'Expected return % a year', h('input', { name: 'ret', type: 'number', min: 0, max: 30, step: 0.1, value: 11 })),
      h('label', null, 'Inflation % a year', h('input', { name: 'infl', type: 'number', min: 0, max: 20, step: 0.1, value: 6 })),
      h('label', null, 'Years', h('input', { name: 'years', type: 'number', min: 1, max: 60, step: 1, value: 15 })));
    function project() {
      var corpus = +f.start.value || 0, sip = +f.sip.value || 0, step = (+f.step.value || 0) / 100;
      var rm = (+f.ret.value || 0) / 100 / 12, years = Math.max(1, Math.min(60, Math.round(+f.years.value || 1)));
      var infl = (+f.infl.value || 0) / 100, put = corpus;
      for (var y = 0; y < years; y++) { for (var m = 0; m < 12; m++) { corpus = (corpus + sip) * (1 + rm); put += sip; } sip *= 1 + step; }
      out.textContent = '';
      add(out, ['After ' + years + ' years: ', h('b', { text: inr(corpus) }), ', worth about ', h('b', { text: inr(corpus / Math.pow(1 + infl, years)) }),
        " in today's rupees. Total put in: " + inr(put) + '.']);
    }
    f.addEventListener('input', project);
    f.addEventListener('submit', function (e) { e.preventDefault(); });
    root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Long-term projection' }), f, out,
      h('p', { class: 'note', text: 'Projections assume a constant return every year. Real returns vary, so treat these as rough guides, not forecasts.' })));
    project();
  }

  // ---------- Goals page ----------
  ROUTES['/goals'] = function (root) {
    root.appendChild(h('h1', { class: 'page', text: 'Goals' }));
    root.appendChild(h('p', { class: 'sub', text: 'Each goal gets its own tab on the dashboard, with your path to it and the monthly amount you need.' }));
    var listCard = h('div', { class: 'card' }, h('p', { class: 'muted', text: 'Loading…' }));
    var formCard = h('div', { class: 'card' });
    root.appendChild(listCard); root.appendChild(formCard);
    Promise.all([api('GET', '/goals'), api('GET', '/portfolio')]).then(function (r) {
      var goals = r[0].goals, p = r[1];
      listCard.textContent = '';
      listCard.appendChild(h('h2', { text: 'Your goals' }));
      if (!goals.length) listCard.appendChild(h('p', { class: 'muted', text: 'No goals yet. Add one below.' }));
      var totalNeed = 0, totalPlanned = 0, setAsideSum = 0, shared = [];
      var rows = goals.map(function (g) {
        var s0 = goalStart(p, g), n = monthsUntil(g.targetDate), T = goalTarget(g, n);
        var needM = monthlyNeeded(s0.start, T, g.ret / 100, g.step / 100, n);
        totalNeed += needM; totalPlanned += g.monthly;
        if (g.setAside != null) setAsideSum += g.setAside; else shared.push(g.name);
        var edit = h('button', { type: 'button', class: 'link', text: 'Edit' }), del = h('button', { type: 'button', class: 'link', text: 'Delete' });
        edit.addEventListener('click', function () { goalForm(formCard, g); formCard.scrollIntoView({ behavior: 'smooth' }); });
        del.addEventListener('click', function () {
          if (!confirm('Delete the goal "' + g.name + '"?')) return;
          api('DELETE', '/goals/' + g.id).then(route, fail);
        });
        return h('tr', null, td(g.name), td(inr(g.target), 'num'), td(monthLabel(n), 'num'), td(g.infl ? inr(T) : 'same', 'num'),
          td(g.setAside != null ? inr(g.setAside) : 'All holdings', 'num'), td(inr(g.monthly), 'num'), td(g.ret + '%', 'num'),
          td(needM ? inr(needM) : 'On track', 'num ' + (needM > g.monthly ? 'neg' : 'pos')), h('td', null, edit, del));
      });
      if (goals.length) {
        listCard.appendChild(table(['Goal', 'Target today', 'By', 'Target then', 'Set aside', 'Planned a month', 'Return', 'Needed a month', ''], rows, 1));
        var left = p.totals.current - setAsideSum;
        listCard.appendChild(h('p', { class: 'result', text: 'Across all goals: ' + inr(totalNeed) + ' a month needed, ' + inr(totalPlanned) + ' a month planned.' +
          (setAsideSum ? ' Set aside: ' + inr(setAsideSum) + ' of your ' + inr(p.totals.current) + ' (' + (left >= 0 ? inr(left) + ' unallocated' : inr(-left) + ' over-allocated') + ').' : '') }));
        if (shared.length > 1) listCard.appendChild(h('p', { class: 'msg', text: shared.join(', ') + ' all count your whole portfolio, so the same money counts toward each. ' +
          'That suits goals that build on each other (₹1 crore, then ₹5 crore). For separate goals, give each an "already set aside" amount.' }));
      }
      listCard.appendChild(h('p', { class: 'note', text: '"Needed a month" reaches the target at the goal date at the goal\'s assumed return and yearly step-up, starting from the money it counts. "Target then" adds inflation.' }));
      goalForm(formCard, null);
    }, fail);
  };

  function goalForm(card, g) {
    card.textContent = '';
    var d = new Date(); d.setFullYear(d.getFullYear() + 5);
    var date = h('input', { name: 'targetDate', type: 'date', required: true, value: g ? g.targetDate : d.toISOString().slice(0, 10) });
    var years = h('input', { type: 'number', min: 0.5, max: 60, step: 0.5, placeholder: 'e.g. 5' });
    years.addEventListener('input', function () {
      if (!+years.value) return;
      var t = new Date(); t.setMonth(t.getMonth() + Math.round(+years.value * 12)); date.value = t.toISOString().slice(0, 10);
    });
    var form = h('form', null,
      h('label', null, 'Goal', h('input', { name: 'name', required: true, maxlength: 80, placeholder: 'e.g. ₹1 crore', value: g ? g.name : '' })),
      h('label', null, 'Target in today\'s ₹', h('input', { name: 'target', type: 'number', min: 1, step: 'any', required: true, value: g ? g.target : '' })),
      h('label', null, 'Years away', years),
      h('label', null, 'or target date', date),
      h('label', null, 'Inflation % a year', h('input', { name: 'infl', type: 'number', min: 0, max: 20, step: 0.1, value: g ? g.infl : 0, title: '0 keeps the target as a fixed amount' })),
      h('label', null, 'Already set aside ₹', h('input', { name: 'setAside', type: 'number', min: 0, step: 'any', value: g && g.setAside != null ? g.setAside : '', placeholder: 'blank = all holdings' })),
      h('label', null, 'Monthly investment ₹', h('input', { name: 'monthly', type: 'number', min: 0, step: 'any', value: g ? g.monthly : 0 })),
      h('label', null, 'Yearly step-up %', h('input', { name: 'step', type: 'number', min: 0, max: 100, step: 0.5, value: g ? g.step : 0 })),
      h('label', null, 'Assumed return % a year', h('input', { name: 'ret', type: 'number', min: -20, max: 40, step: 0.1, value: g ? g.ret : 10 })),
      h('label', null, 'Note', h('input', { name: 'note', maxlength: 500, value: g && g.note ? g.note : '' })),
      h('label', { class: 'checkline' }, h('input', { name: 'includeLocked', type: 'checkbox', checked: g ? g.includeLocked : false }), 'Count locked-in holdings'));

    // "Each month into" table: phase columns and one row per fund.
    var phasesIn = h('input', { maxlength: 200, placeholder: 'e.g. Years 1–2, Year 3, Year 4 (optional)', value: g ? g.phases.join(', ') : '' });
    var rowsBox = h('div', { class: 'stack' });
    var planRows = g ? g.rows.map(function (r) { return { name: r.name, amounts: r.amounts.slice() }; }) : [];
    function phaseList() { return phasesIn.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 6); }
    function drawRows() {
      rowsBox.textContent = '';
      var cols = Math.max(1, phaseList().length);
      planRows.forEach(function (r, i) {
        var line = h('div', { class: 'addstep' });
        var nm = h('input', { value: r.name, placeholder: 'Fund name', maxlength: 80 });
        nm.addEventListener('input', function () { r.name = nm.value; });
        line.appendChild(nm);
        for (var j = 0; j < cols; j++) (function (j) {
          var a = h('input', { type: 'number', min: 0, step: 'any', value: r.amounts[j] || '', placeholder: (phaseList()[j] || 'Amount') + ' ₹' });
          a.addEventListener('input', function () { r.amounts[j] = +a.value || 0; });
          line.appendChild(a);
        })(j);
        var rm = h('button', { type: 'button', class: 'ghost', text: 'Remove' });
        rm.addEventListener('click', function () { planRows.splice(i, 1); drawRows(); });
        line.appendChild(rm);
        line.style.gridTemplateColumns = '2fr ' + 'repeat(' + cols + ', 1fr) auto';
        rowsBox.appendChild(line);
      });
    }
    phasesIn.addEventListener('change', drawRows);
    var addRow = h('button', { type: 'button', class: 'ghost', text: 'Add a fund row' });
    addRow.addEventListener('click', function () { planRows.push({ name: '', amounts: [] }); drawRows(); });
    drawRows();

    var save = h('button', { type: 'button', text: g ? 'Save goal' : 'Add goal' });
    function submit() {
      if (!form.reportValidity()) return;
      var body = formData(form);
      body.phases = phaseList();
      var cols = Math.max(1, body.phases.length);
      body.rows = planRows.filter(function (r) { return r.name.trim(); }).map(function (r) {
        return { name: r.name.trim(), amounts: Array.from({ length: cols }, function (_, j) { return r.amounts[j] || 0; }) };
      });
      busy(save, api(g ? 'PUT' : 'POST', g ? '/goals/' + g.id : '/goals', body)).then(route, fail);
    }
    save.addEventListener('click', submit);
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });

    card.appendChild(h('h2', { text: g ? 'Edit "' + g.name + '"' : 'Add a goal' }));
    card.appendChild(form);
    card.appendChild(h('details', { class: 'mt', open: g && g.rows.length ? true : null }, h('summary', { text: 'Monthly split across funds (optional)' }),
      h('p', { class: 'muted small', text: 'Shown under the goal on the dashboard as "Each month into". Name the phases if the amounts change over time.' }),
      h('label', { class: 'stack' }, 'Phases', phasesIn), rowsBox, h('div', { class: 'row-actions' }, addRow)));
    var acts = h('div', { class: 'row-actions' }, save);
    if (g) { var c = h('button', { type: 'button', class: 'link', text: 'Cancel' }); c.addEventListener('click', function () { goalForm(card, null); }); acts.appendChild(c); }
    card.appendChild(acts);
  }

  // ---------- My holdings page: manual entries and CSV import ----------
  ROUTES['/holdings'] = function (root) {
    root.appendChild(h('h1', { class: 'page', text: 'My holdings' }));
    root.appendChild(h('p', { class: 'sub', text: 'Anything your connections cannot see: gold bonds, FDs, PPF/EPF, insurance plans, property, crypto. Type them in or import a CSV file.' }));
    var listCard = h('div', { class: 'card' }, h('p', { class: 'muted', text: 'Loading…' }));
    var formCard = h('div', { class: 'card' });
    var importCard = h('div', { class: 'card' });
    root.appendChild(listCard); root.appendChild(formCard); root.appendChild(importCard);
    Promise.all([api('GET', '/portfolio'), api('GET', '/imports')]).then(function (r) {
      var hs = r[0].holdings;
      listCard.textContent = '';
      listCard.appendChild(h('h2', { text: 'Holdings you added' }));
      if (!hs.length) listCard.appendChild(h('p', { class: 'muted', text: 'Nothing yet.' }));
      else listCard.appendChild(table(['Name', 'Type', 'Source', 'Qty', 'Invested', 'Value', 'In goals', ''], hs.map(function (x) {
        var edit = h('button', { type: 'button', class: 'link', text: 'Edit' }), del = h('button', { type: 'button', class: 'link', text: 'Delete' });
        edit.addEventListener('click', function () { holdingForm(formCard, x); formCard.scrollIntoView({ behavior: 'smooth' }); });
        del.addEventListener('click', function () { if (confirm('Delete "' + x.name + '"?')) api('DELETE', '/holdings/' + x.id).then(route, fail); });
        return h('tr', null, td(x.name + (x.ticker ? ' (' + x.ticker + ')' : '')), td(x.group || KIND[x.kind]), td(x.source === 'csv' ? 'Imported' : 'Typed in'),
          td(x.qty == null ? '' : x.qty, 'num'), td(x.invested == null ? '' : inr(x.invested), 'num'), td(inr(x.value), 'num'), td(x.inGoal ? 'Yes' : 'No'), h('td', null, edit, del));
      }), 3));
      holdingForm(formCard, null);
      importSection(importCard, r[1].imports);
    }, fail);
  };

  function holdingForm(card, x) {
    card.textContent = '';
    var kinds = Object.keys(KIND).map(function (k) { return h('option', { value: k, text: KIND[k], selected: x ? x.kind === k : k === 'equity' }); });
    var v = function (k) { return x && x[k] != null ? x[k] : ''; };
    var form = h('form', null,
      h('label', null, 'Name', h('input', { name: 'name', required: true, maxlength: 200, value: v('name'), placeholder: 'e.g. Sovereign Gold Bond 2030' })),
      h('label', null, 'Type', h('select', { name: 'kind' }, kinds)),
      h('label', null, 'Ticker (optional)', h('input', { name: 'ticker', maxlength: 40, value: v('ticker') })),
      h('label', null, 'Group name (optional)', h('input', { name: 'group', maxlength: 60, value: v('group'), placeholder: 'e.g. Insurance plans' })),
      h('label', null, 'Sector (equity only)', h('input', { name: 'sector', maxlength: 80, value: v('sector'), placeholder: 'e.g. Financials' })),
      h('label', null, 'Company size (equity only)', h('select', { name: 'cap' }, ['', 'Large cap', 'Mid cap', 'Small cap'].map(function (c) {
        return h('option', { value: c, text: c || '—', selected: x ? (x.cap || '') === c : c === '' });
      }))),
      h('label', null, 'Quantity', h('input', { name: 'qty', type: 'number', min: 0, step: 'any', value: v('qty') })),
      h('label', null, 'Average cost ₹', h('input', { name: 'avgCost', type: 'number', min: 0, step: 'any', value: v('avgCost') })),
      h('label', null, 'Current price ₹', h('input', { name: 'price', type: 'number', min: 0, step: 'any', value: v('price') })),
      h('label', null, 'Current value ₹', h('input', { name: 'value', type: 'number', min: 0, step: 'any', value: x ? x.value - (x.estMonths ? x.monthly * x.estMonths : 0) : '', placeholder: 'or quantity × price' })),
      h('label', null, 'Amount invested ₹', h('input', { name: 'invested', type: 'number', min: 0, step: 'any', value: x && x.invested != null ? x.invested - (x.estMonths ? x.monthly * x.estMonths : 0) : '', placeholder: 'or quantity × avg cost' })),
      h('label', null, 'Monthly instalment ₹', h('input', { name: 'monthly', type: 'number', min: 0, step: 'any', value: v('monthly') })),
      h('label', null, 'Value as of', h('input', { name: 'asOf', type: 'date', value: x ? x.asOf : new Date().toISOString().slice(0, 10) })),
      h('label', null, 'Notes', h('input', { name: 'notes', maxlength: 500, value: v('notes') })),
      h('label', { class: 'checkline' }, h('input', { name: 'inGoal', type: 'checkbox', checked: x ? x.inGoal : true }), 'Count toward goals (untick for locked-in money)'),
      h('button', { type: 'submit', text: x ? 'Save' : 'Add holding' }));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      busy(form.querySelector('button'), api(x ? 'PUT' : 'POST', x ? '/holdings/' + x.id : '/holdings', formData(form))).then(route, fail);
    });
    card.appendChild(h('h2', { text: x ? 'Edit "' + x.name + '"' : 'Add a holding' }));
    card.appendChild(form);
    card.appendChild(h('p', { class: 'note', text: 'With a monthly instalment, the instalment is added for each month after "value as of" until you update the value.' }));
    if (x) { var c = h('button', { type: 'button', class: 'link mt', text: 'Cancel' }); c.addEventListener('click', function () { holdingForm(card, null); }); card.appendChild(c); }
  }

  function replaceSelect(imports) {
    return h('select', null, h('option', { value: '', text: 'Add to my holdings' }),
      imports.map(function (i) { return h('option', { value: i.id, text: 'Replace "' + i.filename + '" (' + i.rowCount + ' rows)' }); }));
  }

  // Shows what a file would add, then imports it. send(dryRun) posts the file and returns the server's answer.
  function importPreview(result, r, send) {
    result.textContent = '';
    var cols = Object.keys(r.columns || {});
    result.appendChild(h('p', { text: r.rowCount + ' holding(s) found.' + (cols.length ? ' Columns used: ' + cols.map(function (k) { return k + ' ← "' + r.columns[k] + '"'; }).join(', ') + '.' : '') }));
    if (r.skipped.length) result.appendChild(h('p', { class: 'neg small', text: r.skipped.length + ' skipped: ' + r.skipped.slice(0, 5).map(function (s) { return s.line + ' (' + s.reason + ')'; }).join('; ') }));
    result.appendChild(table(['Name', 'Type', 'Qty', 'Invested', 'Value'], r.rows.slice(0, 15).map(function (x) {
      return h('tr', null, td(x.name), td(KIND[x.kind]), td(x.qty == null ? '' : x.qty, 'num'), td(x.invested == null ? '' : inr(x.invested), 'num'), td(inr(x.value), 'num'));
    }), 2));
    if (!r.rowCount) return;
    var ok = h('button', { type: 'button', class: 'mt', text: 'Import ' + r.rowCount + ' holding(s)' });
    ok.addEventListener('click', function () {
      busy(ok, send(false)).then(function (x) { flashNext('Imported ' + x.imported + ' holding(s).', 'ok'); route(); }, fail);
    });
    result.appendChild(ok);
  }

  function importSection(card, imports) {
    card.textContent = '';
    card.appendChild(h('h2', { text: 'Import from a CSV file' }));
    card.appendChild(h('p', { class: 'muted small', text: 'Needs a name column, plus either a value column or quantity and price columns. Common headings from broker exports (Instrument, Qty., Avg. cost, LTP, Cur. val) are recognised, as are sector and cap columns.' }));
    var template = 'name,ticker,type,quantity,avg cost,price,value,invested,sector,cap\nSovereign Gold Bond,SGBEXAMPLE,gold,10,5000,7000,,,,\nBank FD,,debt,,,,100000,100000,,\n';
    var dl = h('a', { href: URL.createObjectURL(new Blob([template], { type: 'text/csv' })), download: 'holdings-template.csv', text: 'Download a template' });
    var file = h('input', { type: 'file', accept: '.csv,text/csv' });
    var replace = replaceSelect(imports);
    var result = h('div', { class: 'mt' });
    var check = h('button', { type: 'button', text: 'Check file' });
    var text = null, name = null;
    file.addEventListener('change', function () {
      result.textContent = ''; text = null;
      var f = file.files[0]; if (!f) return;
      if (f.size > 1.5e6) return fail(new Error('That file is over 1.5 MB.'));
      name = f.name;
      f.text().then(function (t) { text = t; });
    });
    check.addEventListener('click', function () {
      if (!text) return fail(new Error('Choose a CSV file first.'));
      var send = function (dry) { return api('POST', '/import', { csv: text, filename: name, dryRun: dry, replace: dry ? undefined : replace.value || undefined }); };
      busy(check, send(true)).then(function (r) { importPreview(result, r, send); }, fail);
    });
    card.appendChild(h('div', { class: 'row-actions' }, file, replace, check, dl));
    card.appendChild(result);

    // CAS PDF from CAMS / KFintech.
    card.appendChild(h('h2', { class: 'h2-gap', text: 'Import a mutual fund statement (CAS PDF)' }));
    card.appendChild(h('p', { class: 'muted small', text: 'The detailed Consolidated Account Statement from CAMS or KFintech (request it on camsonline.com or kfintech.com). Its password is usually your PAN in capitals. The file and password are only used to read your balances; neither is stored.' }));
    var pdf = h('input', { type: 'file', accept: '.pdf,application/pdf' });
    var pw = h('input', { type: 'password', autocomplete: 'off', placeholder: 'PDF password' });
    var replace2 = replaceSelect(imports);
    var result2 = h('div', { class: 'mt' });
    var check2 = h('button', { type: 'button', text: 'Read statement' });
    var b64 = null, pdfName = null;
    pdf.addEventListener('change', function () {
      result2.textContent = ''; b64 = null;
      var f = pdf.files[0]; if (!f) return;
      if (f.size > 8e6) return fail(new Error('That file is over 8 MB.'));
      pdfName = f.name;
      var rd = new FileReader();
      rd.onload = function () { b64 = String(rd.result).split(',')[1] || ''; };
      rd.readAsDataURL(f);
    });
    check2.addEventListener('click', function () {
      if (!b64) return fail(new Error('Choose the statement PDF first.'));
      var send = function (dry) { return api('POST', '/import-statement', { pdf: b64, password: pw.value, filename: pdfName, dryRun: dry, replace: dry ? undefined : replace2.value || undefined }); };
      busy(check2, send(true)).then(function (r) { importPreview(result2, r, send); }, fail);
    });
    card.appendChild(h('div', { class: 'row-actions' }, pdf, pw, replace2, check2));
    card.appendChild(result2);

    if (imports.length) {
      card.appendChild(h('h2', { class: 'h2-gap', text: 'Past imports' }));
      card.appendChild(table(['File', 'Rows', 'When', ''], imports.map(function (i) {
        var undo = h('button', { type: 'button', class: 'link', text: 'Remove these holdings' });
        undo.addEventListener('click', function () { if (confirm('Remove the ' + i.rowCount + ' holdings imported from "' + i.filename + '"?')) api('DELETE', '/imports/' + i.id).then(route, fail); });
        return h('tr', null, td(i.filename), td(i.rowCount, 'num'), td(ago(i.createdAt.replace(' ', 'T') + 'Z')), h('td', null, undo));
      }), 1));
    }
  }

  // ---------- Connections page ----------
  ROUTES['/connections'] = function (root, query) {
    root.appendChild(h('h1', { class: 'page', text: 'Connections' }));
    root.appendChild(h('p', { class: 'sub', text: 'Sources the app reads your holdings from. You sign in to each one yourself; the app only reads data and never places orders.' }));
    if (query.get('error')) flash(query.get('error'), 'err');
    else if (query.get('connected')) flash('Connected. Your data has been loaded.', 'ok');
    if (query.toString()) history.replaceState(null, '', '#/connections');

    var listCard = h('div', { class: 'card' }, h('p', { class: 'muted', text: 'Loading…' }));
    var setupCard = h('div', { class: 'card', hidden: true });
    var addCard = h('div', { class: 'card' });
    root.appendChild(listCard); root.appendChild(setupCard); root.appendChild(addCard);

    api('GET', '/connections').then(function (r) {
      var conns = r.connections;
      listCard.textContent = '';
      listCard.appendChild(h('h2', { text: 'Your connections' }));
      if (!conns.length) listCard.appendChild(h('p', { class: 'muted', text: 'None yet. Connect Tickertape or another MCP server below.' }));
      conns.forEach(function (c) { listCard.appendChild(connRow(c, setupCard)); });
      addSection(addCard, conns);
      var want = query.get('setup') || query.get('connected');
      var setupFor = conns.filter(function (c) { return c.id === want && c.kind === 'mcp' && !c.mapping; })[0];
      if (setupFor) openSetup(setupCard, setupFor);
    }, fail);
  };

  function connRow(c, setupCard) {
    var acts = h('div', { class: 'acts' });
    var info = h('div', null,
      h('div', null, h('span', { class: 'name', text: c.name }), ' ', h('span', { class: 'pill ' + c.status, text: STATUS[c.status] || c.status })),
      h('div', { class: 'muted small', text: (c.kind === 'tickertape' ? 'Tickertape (read-only access)' : c.url) + ' · last updated ' + ago(c.syncedAt) }),
      c.error ? h('div', { class: 'neg small', text: c.error }) : null,
      c.warnings && c.warnings.length ? h('details', { class: 'small' }, h('summary', { text: 'Some figures were incomplete at the last refresh (' + c.warnings.length + ')' }),
        h('ul', null, c.warnings.map(function (w) { return h('li', { text: w }); }))) : null,
      c.kind === 'mcp' && !c.mapping && c.status !== 'pending' ? h('div', { class: 'small', text: 'Choose which tool lists your holdings to finish setting this up.' }) : null);
    function btn(label, cls, fn) { var b = h('button', { type: 'button', class: cls, text: label }); b.addEventListener('click', function () { fn(b); }); acts.appendChild(b); }
    if (c.status === 'pending' || c.status === 'needs_signin') btn('Sign in', '', function (b) { reconnect(c, b); });
    if (c.status !== 'pending') btn('Refresh', 'ghost', function (b) {
      busy(b, api('POST', '/connections/' + c.id + '/sync')).then(function (r) {
        if (r.ok) flashNext(c.name + ' refreshed.' + (r.warnings && r.warnings.length ? ' Some parts were unavailable: ' + r.warnings.length + '.' : ''), 'ok');
        else flashNext(r.error, 'err');
        route();
      }, fail);
    });
    if (c.kind === 'mcp' && c.status !== 'pending') btn(c.mapping ? 'Change tool' : 'Set up', 'ghost', function () { openSetup(setupCard, c); });
    btn('Remove', 'ghost', function (b) {
      if (!confirm('Remove ' + c.name + '? Its sign-in and stored data are deleted from this app.')) return;
      busy(b, api('DELETE', '/connections/' + c.id)).then(route, fail);
    });
    return h('div', { class: 'conn' }, info, acts);
  }

  function reconnect(c, b) {
    var body = {};
    if (c.authType === 'bearer') {
      var t = prompt('Paste a new access token for ' + c.name);
      if (!t) return;
      body.token = t;
    }
    busy(b, api('POST', '/connections/' + c.id + '/reconnect', body)).then(function (r) {
      if (r.authorizeUrl) location.assign(r.authorizeUrl); else route();
    }, fail);
  }

  function addSection(card, conns) {
    card.textContent = '';
    var hasTT = conns.some(function (c) { return c.kind === 'tickertape'; });
    var tt = h('button', { type: 'button', text: hasTT ? 'Tickertape is connected' : 'Connect Tickertape', disabled: hasTT });
    tt.addEventListener('click', function () {
      busy(tt, api('POST', '/connections', { kind: 'tickertape' })).then(function (r) {
        if (r.authorizeUrl) location.assign(r.authorizeUrl); else route();
      }, fail);
    });
    card.appendChild(h('h2', { text: 'Tickertape' }));
    card.appendChild(h('p', { class: 'muted small', text: 'You will log in on Tickertape\'s own page and approve read-only access to your portfolio. This app never asks for trading access.' }));
    card.appendChild(tt);

    var tokenRow = h('label', { hidden: true }, 'Access token', h('input', { name: 'token', type: 'password', autocomplete: 'off', maxlength: 4000 }));
    var authSel = h('select', { name: 'authType' },
      h('option', { value: 'oauth', text: 'Sign in on the server\'s page (OAuth)' }),
      h('option', { value: 'bearer', text: 'Access token (API key)' }),
      h('option', { value: 'none', text: 'No sign-in' }));
    authSel.addEventListener('change', function () { tokenRow.hidden = authSel.value !== 'bearer'; });
    var form = h('form', null,
      h('label', null, 'Name', h('input', { name: 'name', required: true, maxlength: 60, placeholder: 'e.g. My broker' })),
      h('label', null, 'Server URL', h('input', { name: 'url', type: 'url', required: true, maxlength: 500, placeholder: 'https://example.com/mcp' })),
      h('label', null, 'Sign-in', authSel),
      tokenRow,
      h('button', { type: 'submit', text: 'Connect' }));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = formData(form); body.kind = 'mcp';
      busy(form.querySelector('button'), api('POST', '/connections', body)).then(function (r) {
        if (r.authorizeUrl) location.assign(r.authorizeUrl);
        else go('/connections?setup=' + r.connection.id);
      }, fail);
    });
    card.appendChild(h('h2', { class: 'h2-gap', text: 'Another MCP server' }));
    card.appendChild(h('p', { class: 'muted small', text: 'Any MCP server that can list your holdings over HTTPS, such as another broker\'s. After connecting, you choose which of its tools lists your holdings.' }));
    card.appendChild(form);
  }

  // Choose the tool that lists holdings, run it once, and map its fields.
  function openSetup(card, c) {
    card.hidden = false; card.textContent = '';
    card.appendChild(h('h2', { text: 'Set up ' + c.name }));
    card.appendChild(h('p', { class: 'muted', text: 'Loading the server\'s tools…' }));
    card.scrollIntoView({ behavior: 'smooth' });
    api('GET', '/connections/' + c.id + '/tools').then(function (r) {
      card.lastChild.remove();
      var tools = r.tools.filter(function (t) { return !t.destructive; });
      if (!tools.length) { card.appendChild(h('p', { class: 'neg', text: 'This server has no tools that only read data.' })); return; }
      var m = c.mapping || {};
      var toolSel = h('select', null, tools.map(function (t) { return h('option', { value: t.name, text: t.name + (t.readOnly ? ' (read-only)' : ''), selected: t.name === m.tool }); }));
      var desc = h('p', { class: 'tool-desc' });
      var args = h('textarea', { spellcheck: 'false' });
      function showTool() {
        var t = tools.filter(function (x) { return x.name === toolSel.value; })[0];
        desc.textContent = t.description || '';
        var props = t.inputSchema && t.inputSchema.properties ? Object.keys(t.inputSchema.properties) : [];
        args.value = JSON.stringify(t.name === m.tool && m.args ? m.args : {}, null, 2);
        args.placeholder = props.length ? 'Inputs this tool accepts: ' + props.join(', ') : 'This tool takes no inputs.';
      }
      toolSel.addEventListener('change', showTool); showTool();
      var run = h('button', { type: 'button', text: 'Run tool' });
      var out = h('div', { class: 'mt' });
      card.appendChild(h('div', { class: 'stack' },
        h('label', null, 'Tool that lists your holdings', toolSel), desc,
        h('label', null, 'Inputs (JSON)', args)));
      card.appendChild(h('div', { class: 'row-actions' }, run));
      card.appendChild(out);
      run.addEventListener('click', function () {
        var a;
        try { a = JSON.parse(args.value || '{}'); } catch (e) { return fail(new Error('Inputs must be valid JSON, like {}.')); }
        busy(run, api('POST', '/connections/' + c.id + '/preview', { tool: toolSel.value, args: a })).then(function (pr) {
          mappingForm(out, c, pr, toolSel.value, a, m.tool === toolSel.value ? m : null);
        }, fail);
      });
    }, function (e) { card.lastChild.remove(); card.appendChild(h('p', { class: 'neg', text: e.message })); });
  }

  function mappingForm(box, c, pr, tool, args, saved) {
    box.textContent = '';
    var lists = pr.lists;
    if (!lists.length) {
      box.appendChild(h('p', { class: 'neg', text: 'The tool did not return a list of items, so there is nothing to map. Try another tool or different inputs.' }));
      box.appendChild(h('details', null, h('summary', { text: 'What the tool returned' }), h('pre', { class: 'raw', text: pr.raw })));
      return;
    }
    var m = saved || pr.suggested;
    var listSel = h('select', null, lists.map(function (l) { return h('option', { value: l.path, text: (l.path || '(top level)') + ' – ' + l.count + ' items', selected: l.path === m.listPath }); }));
    var FIELDS = [['name', 'Name *'], ['value', 'Current value *'], ['invested', 'Amount invested'], ['qty', 'Quantity'], ['ticker', 'Ticker'],
      ['kind', 'Type (equity, debt, gold…)'], ['sector', 'Sector'], ['cap', 'Company size']];
    var sels = {};
    var grid = h('form');
    var kindSel = h('select', null, Object.keys(KIND).map(function (k) { return h('option', { value: k, text: KIND[k], selected: (m.defaultKind || 'equity') === k }); }));
    function fill() {
      grid.textContent = '';
      var l = lists.filter(function (x) { return x.path === listSel.value; })[0] || lists[0];
      FIELDS.forEach(function (f) {
        var cur = (m.fields || {})[f[0]] || '';
        sels[f[0]] = h('select', null, h('option', { value: '', text: '—' }), l.keys.map(function (k) { return h('option', { value: k, text: k, selected: k === cur }); }));
        grid.appendChild(h('label', null, f[1], sels[f[0]]));
      });
      grid.appendChild(h('label', null, 'Type when not given', kindSel));
    }
    listSel.addEventListener('change', function () { m = { fields: {}, defaultKind: kindSel.value }; fill(); });
    fill();
    var save = h('button', { type: 'button', text: 'Save and load holdings' });
    save.addEventListener('click', function () {
      var fields = {};
      Object.keys(sels).forEach(function (k) { if (sels[k].value) fields[k] = sels[k].value; });
      if (!fields.name || !fields.value) return fail(new Error('Choose the fields for the name and the current value.'));
      var mapping = { tool: tool, args: args, listPath: listSel.value, fields: fields, defaultKind: kindSel.value };
      busy(save, api('PUT', '/connections/' + c.id + '/mapping', { mapping: mapping })).then(function (r) {
        if (r.ok) { flashNext(c.name + ' is set up.', 'ok'); go('/'); }
        else fail(new Error(r.error));
      }, fail);
    });
    box.appendChild(h('p', { text: pr.rowCount ? 'Found ' + pr.rowCount + ' holding(s) with the suggested fields. Check them below.' : 'Choose which fields hold the name and value.' }));
    box.appendChild(h('div', { class: 'stack' }, h('label', null, 'List of holdings', listSel)));
    box.appendChild(h('div', { class: 'mt' }, grid));
    if (pr.rows.length) box.appendChild(h('div', { class: 'mt' }, table(['Name', 'Ticker', 'Type', 'Qty', 'Invested', 'Value'], pr.rows.slice(0, 10).map(function (x) {
      return h('tr', null, td(x.name), td(x.ticker), td(KIND[x.kind]), td(x.qty == null ? '' : x.qty, 'num'), td(x.invested == null ? '' : inr(x.invested), 'num'), td(inr(x.value), 'num'));
    }), 3), h('p', { class: 'note', text: 'Preview with the suggested fields.' })));
    box.appendChild(h('details', null, h('summary', { text: 'What the tool returned' }), h('pre', { class: 'raw', text: pr.raw })));
    box.appendChild(h('div', { class: 'row-actions' }, save));
  }

  // ---------- Account ----------
  ROUTES['/account'] = function (root) {
    root.appendChild(h('h1', { class: 'page', text: 'Account' }));
    root.appendChild(h('p', { class: 'sub', text: 'Signed in as ' + state.user.email + '.' }));

    var pw = h('form', null,
      h('label', null, 'Current password', h('input', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })),
      h('label', null, 'New password (10+ characters)', h('input', { name: 'next', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 })),
      h('button', { type: 'submit', text: 'Change password' }));
    pw.addEventListener('submit', function (e) {
      e.preventDefault();
      busy(pw.querySelector('button'), api('POST', '/auth/password', formData(pw))).then(function () { pw.reset(); flash('Password changed. Other devices have been signed out.', 'ok'); }, fail);
    });

    var out = h('button', { type: 'button', class: 'ghost', text: 'Log out' });
    out.addEventListener('click', function () { api('POST', '/auth/logout').then(function () { state.user = null; go('/login'); }, fail); });

    var del = h('form', null,
      h('label', null, 'Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
      h('button', { type: 'submit', class: 'danger', text: 'Delete my account' }));
    del.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!confirm('Delete your account and everything in it? This cannot be undone.')) return;
      busy(del.querySelector('button'), api('POST', '/auth/delete-account', formData(del))).then(function () { state.user = null; go('/signup'); }, fail);
    });

    root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Password' }), pw));
    root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Your data' }),
      h('p', { class: 'muted small', text: 'Download everything stored for your account as a JSON file. Sign-in tokens are not included.' }),
      h('div', { class: 'row-actions' }, h('a', { class: 'btn ghost', href: '/api/export', download: 'investment-planner-export.json', text: 'Export my data' }), out)));
    root.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Delete account' }),
      h('p', { class: 'muted small', text: 'Removes your account, connections and their sign-ins, holdings, goals and steps from this app. Your Tickertape account itself is not affected.' }), del));
  };

  // ---------- Start ----------
  api('GET', '/auth/me').then(function (r) {
    state.user = r.user; state.signupOpen = r.signupOpen; route();
  }, function () { route(); });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }
})();
