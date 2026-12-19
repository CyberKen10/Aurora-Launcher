'use strict';

/* Sonidos de interfaz sintetizados con Web Audio (sin archivos externos). */
window.Sfx = (() => {
  let ctx = null;
  let master = null;
  let enabled = true;

  function ensure() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = 0.5;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp);
      comp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone({ freq = 880, type = 'sine', dur = 0.12, vol = 0.12, attack = 0.004, delay = 0, glide = 0 }) {
    const c = ensure();
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (glide) o.frequency.exponentialRampToValueAtTime(freq * glide, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function noise({ dur = 1, vol = 0.08, from = 400, to = 4000, delay = 0 }) {
    const c = ensure();
    const t = c.currentTime + delay;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur * 0.8);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.55);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(master);
    src.start(t);
    src.stop(t + dur);
  }

  const play = {
    move() { tone({ freq: 1320, dur: 0.07, vol: 0.05, type: 'sine' }); tone({ freq: 2640, dur: 0.04, vol: 0.015 }); },
    select() { tone({ freq: 880, dur: 0.12, vol: 0.08 }); tone({ freq: 1320, dur: 0.18, vol: 0.06, delay: 0.05 }); },
    back() { tone({ freq: 740, dur: 0.1, vol: 0.06, glide: 0.7 }); },
    open() { tone({ freq: 660, dur: 0.2, vol: 0.05 }); tone({ freq: 990, dur: 0.25, vol: 0.04, delay: 0.04 }); },
    error() { tone({ freq: 300, dur: 0.18, vol: 0.08, type: 'triangle' }); tone({ freq: 220, dur: 0.25, vol: 0.08, type: 'triangle', delay: 0.12 }); },
    launch() {
      tone({ freq: 523.25, dur: 0.5, vol: 0.07 });
      tone({ freq: 783.99, dur: 0.6, vol: 0.06, delay: 0.07 });
      tone({ freq: 1046.5, dur: 0.9, vol: 0.05, delay: 0.14 });
      tone({ freq: 1567.98, dur: 1.4, vol: 0.03, delay: 0.22 });
      noise({ dur: 1.4, vol: 0.05, from: 300, to: 6000, delay: 0.05 });
    },
    boot() {
      [261.63, 329.63, 392, 523.25].forEach((f, i) => tone({ freq: f, dur: 2.4, vol: 0.035, attack: 0.5, delay: i * 0.12 }));
      noise({ dur: 2.2, vol: 0.03, from: 200, to: 3000 });
    },
    returnHome() { tone({ freq: 523.25, dur: 0.6, vol: 0.05, attack: 0.1 }); tone({ freq: 659.25, dur: 0.8, vol: 0.04, attack: 0.1, delay: 0.1 }); }
  };

  return {
    setEnabled(v) { enabled = !!v; },
    play(name) {
      if (!enabled || !play[name]) return;
      try { play[name](); } catch { /* audio no disponible */ }
    }
  };
})();
