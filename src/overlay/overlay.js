'use strict';

/* Barra rápida: se abre con el botón central del mando (o Ctrl+Alt+Inicio),
   también en mitad de una partida. Muestra el juego en curso y los últimos jugados. */

(() => {
  const api = window.overlay;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let data = null;
  let focusIdx = 0;
  let confirmCb = null;
  let open = false;

  function ago(ts) {
    if (!ts) return '';
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'Hace un momento';
    if (m < 60) return `Hace ${m} min`;
    const h = Math.round(m / 60);
    if (h < 24) return `Hace ${h} h`;
    const d = Math.round(h / 24);
    return d === 1 ? 'Ayer' : `Hace ${d} días`;
  }

  function since(ts) {
    const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
  }

  const art = (g, kind) => (kind === 'hero' ? g.hero || g.metaHero || g.cover || g.metaCover : g.cover || g.metaCover || g.metaIcon);

  function render() {
    const cur = data.current;
    $('#now').innerHTML = cur
      ? `<div class="now" style="background-image:url('${esc(art(cur, 'hero') || '')}')">
           <div class="title">${esc(cur.name)}</div>
           <div class="sub">Jugando · ${since(cur.startedAt)}</div>
           <div class="row">
             <button class="pill" data-act="resume" data-row="now">Volver al juego</button>
             ${cur.canClose ? '<button class="pill danger" data-act="close" data-row="now">Cerrar juego</button>' : ''}
           </div>
         </div>`
      : '<div class="empty-now">No hay ningún juego abierto.</div>';

    const recent = data.recent.slice(0, 7);
    $('#recent').innerHTML = recent.length ? recent.map((g) => {
      const playing = cur && cur.id === g.id;
      const img = art(g, 'cover');
      return `<button class="item" data-act="${playing ? 'resume' : 'launch'}" data-id="${esc(g.id)}">
          <span class="thumb" style="${img ? `background-image:url('${esc(img)}')` : ''}">${img ? '' : esc((g.name || '?')[0])}</span>
          <span class="txt"><span class="name">${esc(g.name)}</span>
          <span class="when ${playing ? 'live' : ''}">${playing ? 'Jugando ahora' : esc(ago(g.lastPlayed))}</span></span>
        </button>`;
    }).join('') : '<div class="empty-now">Aquí aparecerán los últimos juegos que abras.</div>';

    $('#btnHide').textContent = cur && data.inGame ? 'Volver al juego' : 'Cerrar barra';
  }

  const items = () => [...document.querySelectorAll(confirmCb ? '#confirm [data-confirm]' : '#guide [data-act]')];

  function paint() {
    const list = items();
    focusIdx = Math.max(0, Math.min(focusIdx, list.length - 1));
    document.querySelectorAll('.focus').forEach((n) => n.classList.remove('focus'));
    const n = list[focusIdx];
    if (n) { n.classList.add('focus'); n.scrollIntoView({ block: 'nearest' }); }
  }

  function move(dir) {
    const list = items();
    const cur = list[focusIdx];
    if (!cur) return;
    if (confirmCb) {
      if (dir === 'left' || dir === 'right') focusIdx = dir === 'left' ? 0 : 1;
      return paint();
    }
    const row = cur.dataset.row;
    if (dir === 'left' || dir === 'right') {
      if (!row) return;
      const same = list.filter((n) => n.dataset.row === row);
      const i = same.indexOf(cur) + (dir === 'left' ? -1 : 1);
      if (same[i]) focusIdx = list.indexOf(same[i]);
      return paint();
    }
    // arriba/abajo: salta de fila en fila (los botones de una fila cuentan como una)
    const step = dir === 'up' ? -1 : 1;
    let i = focusIdx + step;
    while (list[i] && row && list[i].dataset.row === row) i += step;
    if (list[i]) {
      const r = list[i].dataset.row;
      if (r && step < 0) { while (list[i - 1] && list[i - 1].dataset.row === r) i--; }
      focusIdx = i;
    }
    paint();
  }

  function ask(text, cb) {
    $('#confirmText').textContent = text;
    $('#confirm').hidden = false;
    confirmCb = cb;
    focusIdx = 1; // "No" por defecto
    paint();
  }

  function answer(yes) {
    const cb = confirmCb;
    confirmCb = null;
    $('#confirm').hidden = true;
    focusIdx = 0;
    paint();
    if (yes && cb) cb();
  }

  function activate(n) {
    if (!n) return;
    if (n.dataset.confirm) return answer(n.dataset.confirm === 'yes');
    const act = n.dataset.act;
    const cur = data && data.current;
    if (act === 'close' && cur) {
      return ask(`¿Cerrar ${cur.name}? Se perderá lo que no hayas guardado.`, () => api.action('close'));
    }
    if (act === 'launch' && !cur && data.inGame) {
      // por si el juego sigue abierto aunque no se haya podido detectar
      const g = data.recent.find((x) => x.id === n.dataset.id);
      return ask(`¿Ir al inicio y abrir ${g ? g.name : 'este juego'}?`, () => api.action('launch', n.dataset.id));
    }
    if (act === 'launch' && cur && cur.canClose) {
      const g = data.recent.find((x) => x.id === n.dataset.id);
      return ask(`Se cerrará ${cur.name} para abrir ${g ? g.name : 'el otro juego'}. ¿Continuar?`, () => api.action('launch', n.dataset.id));
    }
    api.action(act, n.dataset.id);
  }

  function back() {
    if (confirmCb) return answer(false);
    api.action('resume');
  }

  function handle(act) {
    if (!open) return;
    if (['up', 'down', 'left', 'right'].includes(act)) move(act);
    else if (act === 'confirm') activate(items()[focusIdx]);
    else if (act === 'back') back();
  }

  // barra dibujada dentro del juego (página sin ventana)
  const injectMode = new URLSearchParams(location.search).get('mode') === 'inject';
  if (injectMode) document.body.classList.add('inject', 'ingame');

  api.onOpen((state) => {
    const reopening = open;
    data = state;
    open = true;
    confirmCb = null;
    $('#confirm').hidden = true;
    render();
    if (!reopening) focusIdx = 0;
    document.body.classList.toggle('ingame', !!state.inGame || injectMode);
    document.body.classList.add('open');
    paint();
    // avisa cuando la barra abierta ya está en pantalla (para no enseñar un fotograma viejo)
    if (injectMode && api.rendered) requestAnimationFrame(() => requestAnimationFrame(() => api.rendered()));
  });

  api.onClose(() => {
    open = false;
    document.body.classList.remove('open');
  });

  // El mando llega desde el proceso principal (XInput) aunque el juego tenga el foco
  api.onPad(handle);

  document.addEventListener('keydown', (e) => {
    const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'confirm', ' ': 'confirm', Escape: 'back', Backspace: 'back' };
    if (map[e.key]) { e.preventDefault(); handle(map[e.key]); }
  });
  document.addEventListener('mousemove', (e) => {
    const n = e.target.closest('[data-act], [data-confirm]');
    const i = items().indexOf(n);
    if (i >= 0 && i !== focusIdx) { focusIdx = i; paint(); }
  });
  document.addEventListener('click', (e) => {
    const n = e.target.closest('[data-act], [data-confirm]');
    if (n) activate(n);
    else if (!e.target.closest('#guide, #confirm .box')) back();
  });

  // Mando del navegador: solo si no llega por XInput (p. ej. mando de PlayStation)
  const held = {};
  const next = {};
  function poll() {
    if (open && data && !data.nativePad && document.hasFocus()) {
      const gp = [...(navigator.getGamepads ? navigator.getGamepads() : [])].find(Boolean);
      if (gp) {
        const p = {
          confirm: gp.buttons[0]?.pressed, back: gp.buttons[1]?.pressed, guide: gp.buttons[16]?.pressed,
          up: gp.buttons[12]?.pressed || gp.axes[1] < -0.55, down: gp.buttons[13]?.pressed || gp.axes[1] > 0.55,
          left: gp.buttons[14]?.pressed || gp.axes[0] < -0.55, right: gp.buttons[15]?.pressed || gp.axes[0] > 0.55
        };
        const now = performance.now();
        for (const [act, on] of Object.entries(p)) {
          if (on && !held[act]) {
            held[act] = true;
            next[act] = now + 380;
            if (act === 'guide') api.toggle(); else handle(act);
          } else if (on && ['up', 'down', 'left', 'right'].includes(act) && now >= next[act]) {
            next[act] = now + 120;
            handle(act);
          } else if (!on) held[act] = false;
        }
      }
    }
    requestAnimationFrame(poll);
  }
  requestAnimationFrame(poll);

  const clock = () => { $('#clock').textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); };
  clock();
  setInterval(clock, 10000);
})();
