'use strict';

/*
 * Fondo animado del sistema: azul profundo con haces de luz que fluyen
 * despacio y partículas luminosas flotando. Se ve en la biblioteca, en la
 * pantalla vacía y en los juegos sin imagen (teñido con el color del juego).
 * También dibuja la animación de partículas del arranque.
 */
(() => {
  const canvas = document.getElementById('ambient');
  const ctx = canvas.getContext('2d');
  const SCALE = 0.5;           // se dibuja a media resolución y se escala (barato y suave)
  const DEFAULT_TINT = [38, 92, 214];

  let w = 0;
  let h = 0;
  let tint = DEFAULT_TINT.slice();
  let target = DEFAULT_TINT.slice();
  let active = true;
  let last = 0;
  let raf = null;

  const rand = (a, b) => a + Math.random() * (b - a);

  const ribbons = Array.from({ length: 5 }, (_, i) => ({
    y: 0.42 + i * 0.075,
    amp: rand(0.04, 0.09),
    freq: rand(1.1, 2.2),
    speed: rand(0.05, 0.12) * (i % 2 ? 1 : -1),
    phase: rand(0, Math.PI * 2),
    alpha: rand(0.25, 0.55),
    width: rand(0.6, 1.4)
  }));

  let particles = [];
  function makeParticles() {
    const n = Math.round((w * h) / 9000);
    particles = Array.from({ length: Math.min(140, Math.max(40, n)) }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: rand(0.6, 2.6) * (Math.random() < 0.12 ? 3.2 : 1),
      vx: rand(-4, 4),
      vy: rand(-9, -2),
      tw: rand(0, Math.PI * 2),
      tws: rand(0.4, 1.4),
      a: rand(0.15, 0.6)
    }));
  }

  function resize() {
    w = canvas.width = Math.round(window.innerWidth * SCALE);
    h = canvas.height = Math.round(window.innerHeight * SCALE);
    makeParticles();
  }

  const mix = (c, k) => c.map((v) => Math.round(v * k));
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const light = (c, k) => c.map((v) => Math.round(v + (255 - v) * k));

  function draw(time) {
    const t = time / 1000;
    const dt = Math.min(0.05, (time - last) / 1000 || 0.016);
    last = time;

    for (let i = 0; i < 3; i++) tint[i] += (target[i] - tint[i]) * Math.min(1, dt * 1.6);

    // fondo
    const g = ctx.createRadialGradient(w * 0.32, h * 0.18, 0, w * 0.4, h * 0.4, Math.max(w, h) * 0.95);
    g.addColorStop(0, rgba(mix(tint, 0.62), 1));
    g.addColorStop(0.45, rgba(mix(tint, 0.2), 1));
    g.addColorStop(1, 'rgb(2,3,8)');
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    ctx.globalCompositeOperation = 'lighter';

    // haz de luz diagonal que respira
    const sweep = ctx.createLinearGradient(0, 0, w, h);
    const s = (Math.sin(t * 0.12) + 1) / 2;
    sweep.addColorStop(Math.max(0, s - 0.25), 'rgba(0,0,0,0)');
    sweep.addColorStop(s, rgba(light(tint, 0.3), 0.08));
    sweep.addColorStop(Math.min(1, s + 0.25), 'rgba(0,0,0,0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(0, 0, w, h);

    // cintas de luz
    const lc = light(tint, 0.55);
    for (const r of ribbons) {
      ctx.beginPath();
      for (let x = -20; x <= w + 20; x += 10) {
        const u = x / w;
        const y = h * (r.y
          + Math.sin(u * Math.PI * r.freq + t * r.speed * 6 + r.phase) * r.amp
          + Math.sin(u * Math.PI * r.freq * 0.47 - t * r.speed * 3.3) * r.amp * 0.6);
        if (x === -20) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (const [lw, a] of [[46, 0.018], [18, 0.04], [5, 0.09], [1.2, 0.35]]) {
        ctx.lineWidth = lw * r.width * (h / 450);
        ctx.strokeStyle = rgba(lc, a * r.alpha);
        ctx.stroke();
      }
    }

    // partículas
    const pc = light(tint, 0.75);
    for (const p of particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.tw += p.tws * dt;
      if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
      if (p.x < -10) p.x = w + 10;
      if (p.x > w + 10) p.x = -10;
      const a = p.a * (0.55 + 0.45 * Math.sin(p.tw));
      const rad = p.r * 3;
      const pg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
      pg.addColorStop(0, rgba(pc, a));
      pg.addColorStop(0.35, rgba(pc, a * 0.35));
      pg.addColorStop(1, rgba(pc, 0));
      ctx.fillStyle = pg;
      ctx.fillRect(p.x - rad, p.y - rad, rad * 2, rad * 2);
    }
  }

  function loop(time) {
    raf = null;
    if (!active || document.hidden) return;
    // ~40 fps es suficiente para un fondo lento
    if (time - last >= 24) draw(time);
    raf = requestAnimationFrame(loop);
  }

  function start() {
    if (!raf) raf = requestAnimationFrame(loop);
  }

  resize();
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && active) start(); });
  draw(0);
  start();

  // ------------------------------------------------------------------
  // Animación de arranque: partículas que convergen en un anillo de luz
  // ------------------------------------------------------------------

  function playBoot(bootCanvas) {
    const c = bootCanvas.getContext('2d');
    const W = (bootCanvas.width = window.innerWidth);
    const H = (bootCanvas.height = window.innerHeight);
    const cx = W / 2;
    const cy = H / 2;
    const R = Math.min(W, H) * 0.16;
    const N = 220;
    const colors = [[110, 160, 255], [170, 120, 255], [90, 220, 230], [255, 255, 255]];
    const ps = Array.from({ length: N }, (_, i) => {
      const ang = rand(0, Math.PI * 2);
      const dist = Math.max(W, H) * rand(0.55, 0.9);
      const ta = (i / N) * Math.PI * 2;
      return {
        sx: cx + Math.cos(ang) * dist,
        sy: cy + Math.sin(ang) * dist,
        tx: cx + Math.cos(ta) * R,
        ty: cy + Math.sin(ta) * R,
        ta,
        delay: rand(0, 0.5),
        size: rand(0.8, 2.4),
        col: colors[i % colors.length]
      };
    });
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    const t0 = performance.now();
    const TOTAL = 3.1;

    return new Promise((resolve) => {
      function frame(now) {
        const t = (now - t0) / 1000;
        c.globalCompositeOperation = 'source-over';
        c.fillStyle = 'rgba(0,0,0,0.28)';
        c.fillRect(0, 0, W, H);
        c.globalCompositeOperation = 'lighter';

        const spin = t * 0.35;
        const burst = t > 1.75 ? ease(Math.min(1, (t - 1.75) / 1.2)) : 0;
        for (const p of ps) {
          const k = ease(Math.max(0, Math.min(1, (t - p.delay) / 1.35)));
          const a = p.ta + spin * k;
          const rr = R * (1 + burst * 1.6);
          const x = p.sx + (cx + Math.cos(a) * rr - p.sx) * k;
          const y = p.sy + (cy + Math.sin(a) * rr - p.sy) * k;
          const alpha = Math.min(1, k * 1.4) * (1 - burst);
          if (alpha <= 0.01) continue;
          const s = p.size * (1 + (1 - k) * 1.5);
          const g = c.createRadialGradient(x, y, 0, x, y, s * 4);
          g.addColorStop(0, `rgba(${p.col[0]},${p.col[1]},${p.col[2]},${alpha})`);
          g.addColorStop(1, `rgba(${p.col[0]},${p.col[1]},${p.col[2]},0)`);
          c.fillStyle = g;
          c.fillRect(x - s * 4, y - s * 4, s * 8, s * 8);
        }

        // destello cuando se cierra el anillo
        if (t > 1.45 && t < 2.6) {
          const f = Math.sin(Math.min(1, (t - 1.45) / 1.15) * Math.PI);
          const g = c.createRadialGradient(cx, cy, 0, cx, cy, R * 3.2);
          g.addColorStop(0, `rgba(200,220,255,${0.35 * f})`);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = g;
          c.fillRect(0, 0, W, H);
        }

        if (t < TOTAL) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  window.Ambient = {
    setTint(rgb) { target = rgb ? rgb.slice() : DEFAULT_TINT.slice(); },
    resetTint() { target = DEFAULT_TINT.slice(); },
    setActive(v) { active = !!v; if (active) start(); },
    playBoot
  };
})();
