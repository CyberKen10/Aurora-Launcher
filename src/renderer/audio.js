'use strict';

/*
 * Motor de audio del launcher.
 *
 *  - Sfx: sonidos de la interfaz. Por defecto se sintetizan (suaves, "de cristal",
 *    con un poco de eco). Cualquiera se puede sustituir por un archivo propio
 *    poniéndolo en la carpeta de sonidos (Ajustes → Personalizar sonidos).
 *  - Music: música de fondo del menú. Puede ser el ambiente integrado
 *    (música generativa original, nunca se repite igual), tus propias canciones
 *    (un archivo o una carpeta, en bucle/aleatorio) o nada.
 */
(() => {
  let ctx = null;
  let master, sfxBus, reverb, sfxSend, musicBus, musicFade, musicSend, musicDuck;
  let ducked = false;

  const custom = {};          // nombre -> AudioBuffer (sonidos propios)
  const opts = { sfx: true, sfxVolume: 0.7, musicVolume: 0.45 };

  function impulse(c, seconds, decay) {
    const len = Math.floor(c.sampleRate * seconds);
    const buf = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  function ensure() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = 0.9;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 3;
      master.connect(comp);
      comp.connect(ctx.destination);

      reverb = ctx.createConvolver();
      reverb.buffer = impulse(ctx, 4.5, 2.6);
      const revGain = ctx.createGain();
      revGain.gain.value = 0.9;
      reverb.connect(revGain);
      revGain.connect(master);

      sfxBus = ctx.createGain();
      sfxBus.gain.value = opts.sfxVolume;
      sfxBus.connect(master);
      sfxSend = ctx.createGain();
      sfxSend.gain.value = 0.32;
      sfxBus.connect(sfxSend);
      sfxSend.connect(reverb);

      musicFade = ctx.createGain();
      musicFade.gain.value = 0;
      musicBus = ctx.createGain();
      musicBus.gain.value = opts.musicVolume;
      // "duck": baja la música de fondo mientras suena la del juego seleccionado
      musicDuck = ctx.createGain();
      musicDuck.gain.value = ducked ? 0 : 1;
      musicFade.connect(musicDuck);
      musicDuck.connect(musicBus);
      musicBus.connect(master);
      musicSend = ctx.createGain();
      musicSend.gain.value = 0.85;
      musicDuck.connect(musicSend);
      musicSend.connect(reverb);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

  function tone(dest, { freq = 880, type = 'sine', dur = 0.12, vol = 0.1, attack = 0.003, delay = 0, glide = 0, pan = 0, detune = 0 }) {
    const c = ensure();
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.detune.value = detune;
    o.frequency.setValueAtTime(freq, t);
    if (glide) o.frequency.exponentialRampToValueAtTime(freq * glide, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    if (pan && c.createStereoPanner) {
      const p = c.createStereoPanner();
      p.pan.value = pan;
      g.connect(p);
      p.connect(dest);
    } else g.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function whoosh(dest, { dur = 0.4, vol = 0.05, from = 500, to = 5000, delay = 0, q = 0.9 }) {
    const c = ensure();
    const t = c.currentTime + delay;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur * 0.85);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(t);
    src.stop(t + dur);
  }

  // ------------------------------------------------------------------
  // Sonidos de la interfaz (sintetizados)
  // ------------------------------------------------------------------

  const synth = {
    move() {
      tone(sfxBus, { freq: 1975, dur: 0.06, vol: 0.05 });
      tone(sfxBus, { freq: 3950, dur: 0.035, vol: 0.012 });
    },
    select() {
      tone(sfxBus, { freq: 1318.5, dur: 0.22, vol: 0.07 });
      tone(sfxBus, { freq: 1975.5, dur: 0.35, vol: 0.055, delay: 0.055 });
      tone(sfxBus, { freq: 3951, dur: 0.2, vol: 0.012, delay: 0.055 });
    },
    back() {
      tone(sfxBus, { freq: 1568, dur: 0.12, vol: 0.05 });
      tone(sfxBus, { freq: 1046.5, dur: 0.2, vol: 0.05, delay: 0.05 });
    },
    open() {
      whoosh(sfxBus, { dur: 0.32, vol: 0.035, from: 400, to: 4200 });
      tone(sfxBus, { freq: 987.8, dur: 0.3, vol: 0.04, delay: 0.08 });
      tone(sfxBus, { freq: 1480, dur: 0.4, vol: 0.03, delay: 0.12 });
    },
    close() {
      whoosh(sfxBus, { dur: 0.28, vol: 0.03, from: 3500, to: 500 });
      tone(sfxBus, { freq: 1174.7, dur: 0.22, vol: 0.035, delay: 0.04, glide: 0.75 });
    },
    error() {
      tone(sfxBus, { freq: 440, dur: 0.16, vol: 0.06, type: 'triangle' });
      tone(sfxBus, { freq: 311, dur: 0.28, vol: 0.06, type: 'triangle', delay: 0.12 });
    },
    launch() {
      whoosh(sfxBus, { dur: 1.3, vol: 0.06, from: 250, to: 7000, q: 0.7 });
      [62, 69, 74, 78, 81].forEach((n, i) =>
        tone(sfxBus, { freq: midi(n), dur: 1.6 + i * 0.2, vol: 0.035, attack: 0.25, delay: 0.05 + i * 0.06, pan: (i - 2) * 0.25 }));
      tone(sfxBus, { freq: midi(90), dur: 1.4, vol: 0.03, delay: 0.75 });
      tone(sfxBus, { freq: midi(93), dur: 1.6, vol: 0.022, delay: 0.82 });
    },
    boot() {
      whoosh(sfxBus, { dur: 2.4, vol: 0.035, from: 150, to: 4000, q: 0.6 });
      [50, 57, 62, 66, 69, 76].forEach((n, i) =>
        tone(sfxBus, { freq: midi(n), dur: 3.6, vol: 0.028, attack: 0.9, delay: 0.15 + i * 0.09, pan: (i % 2 ? 0.3 : -0.3) }));
      tone(sfxBus, { freq: midi(86), dur: 2.2, vol: 0.02, delay: 1.5 });
      tone(sfxBus, { freq: midi(93), dur: 2.4, vol: 0.016, delay: 1.62 });
    },
    returnHome() {
      [57, 62, 66, 73].forEach((n, i) =>
        tone(sfxBus, { freq: midi(n), dur: 1.6, vol: 0.03, attack: 0.18, delay: i * 0.07 }));
    }
  };

  const Sfx = {
    setEnabled(v) { opts.sfx = !!v; },
    setVolume(v) { opts.sfxVolume = v; if (sfxBus) sfxBus.gain.setTargetAtTime(v, ctx.currentTime, 0.05); },
    async loadCustom(files) {
      ensure();
      for (const k of Object.keys(custom)) delete custom[k];
      for (const [name, bytes] of Object.entries(files || {})) {
        try {
          const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          custom[name] = await ctx.decodeAudioData(ab);
        } catch (e) {
          console.warn('No se pudo cargar el sonido', name, e);
        }
      }
    },
    customNames() { return Object.keys(custom); },
    play(name) {
      if (!opts.sfx) return;
      try {
        ensure();
        if (custom[name]) {
          const src = ctx.createBufferSource();
          src.buffer = custom[name];
          const g = ctx.createGain();
          g.gain.value = 1;
          src.connect(g);
          g.connect(master);
          // los sonidos propios respetan el volumen de efectos, sin eco añadido
          g.gain.value = opts.sfxVolume;
          src.start();
        } else if (synth[name]) synth[name]();
      } catch { /* audio no disponible */ }
    }
  };

  // ------------------------------------------------------------------
  // Música de fondo
  // ------------------------------------------------------------------

  // Ambiente integrado: progresión lenta de acordes con pads, bajo suave y
  // campanillas aleatorias con mucho eco. Composición propia y generativa.
  const PROGRESSION = [
    [50, 57, 62, 66, 69, 76], // Re maj9
    [47, 54, 62, 66, 69, 73], // Si m9
    [43, 50, 59, 62, 66, 73], // Sol maj7(#11)
    [45, 52, 57, 61, 64, 71]  // La 6/9
  ];
  const CHORD_SECONDS = 9;

  const gen = {
    timer: null,
    chimeTimer: null,
    nextAt: 0,
    idx: 0,
    current: PROGRESSION[0],

    padVoice(note, t, len, vol) {
      const c = ctx;
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 900 + Math.random() * 500;
      f.Q.value = 0.4;
      const g = c.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 3.2);
      g.gain.setValueAtTime(vol, t + len - 0.5);
      g.gain.linearRampToValueAtTime(0, t + len + 3.5);
      const p = c.createStereoPanner ? c.createStereoPanner() : null;
      f.connect(g);
      if (p) { p.pan.value = Math.random() * 1.2 - 0.6; g.connect(p); p.connect(musicFade); } else g.connect(musicFade);
      for (const [type, det] of [['sine', -5], ['triangle', 6]]) {
        const o = c.createOscillator();
        o.type = type;
        o.frequency.value = midi(note);
        o.detune.value = det;
        o.connect(f);
        o.start(t);
        o.stop(t + len + 3.7);
      }
      // movimiento suave del filtro
      const lfo = c.createOscillator();
      const lg = c.createGain();
      lfo.frequency.value = 0.05 + Math.random() * 0.08;
      lg.gain.value = 300;
      lfo.connect(lg);
      lg.connect(f.frequency);
      lfo.start(t);
      lfo.stop(t + len + 3.7);
    },

    chord(t) {
      const notes = PROGRESSION[this.idx % PROGRESSION.length];
      this.current = notes;
      notes.forEach((n, i) => this.padVoice(n, t, CHORD_SECONDS, i === 0 ? 0.03 : 0.016));
      // bajo
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = midi(notes[0] - 12);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.045, t + 2.5);
      g.gain.linearRampToValueAtTime(0, t + CHORD_SECONDS + 2);
      o.connect(g);
      g.connect(musicFade);
      o.start(t);
      o.stop(t + CHORD_SECONDS + 2.2);
      this.idx++;
    },

    chime() {
      if (!this.timer) return;
      const pool = this.current.slice(2).map((n) => n + 12).concat(this.current.slice(3).map((n) => n + 24));
      const n = pool[Math.floor(Math.random() * pool.length)];
      const pan = Math.random() * 1.6 - 0.8;
      tone(musicFade, { freq: midi(n), dur: 3.2, vol: 0.018 + Math.random() * 0.014, attack: 0.006, pan });
      tone(musicFade, { freq: midi(n) * 2, dur: 1.4, vol: 0.004, attack: 0.006, pan });
      if (Math.random() < 0.3) tone(musicFade, { freq: midi(n + 7), dur: 2.6, vol: 0.012, delay: 0.18, pan: -pan });
      this.chimeTimer = setTimeout(() => this.chime(), 900 + Math.random() * 2600);
    },

    start() {
      ensure();
      if (this.timer) return;
      this.nextAt = ctx.currentTime + 0.1;
      const tick = () => {
        while (this.nextAt < ctx.currentTime + 1.5) {
          this.chord(this.nextAt);
          this.nextAt += CHORD_SECONDS;
        }
      };
      tick();
      this.timer = setInterval(tick, 500);
      this.chimeTimer = setTimeout(() => this.chime(), 2500);
    },

    stop() {
      clearInterval(this.timer);
      clearTimeout(this.chimeTimer);
      this.timer = null;
    }
  };

  const Music = {
    mode: 'builtin',   // builtin | custom | off
    tracks: [],        // [{ url, name }]
    order: [],
    pos: 0,
    el: null,
    playing: false,
    fadeRaf: null,
    listeners: [],

    configure({ mode, tracks, volume }) {
      const wasPlaying = this.playing;
      if (wasPlaying) this.stop(0);
      if (mode) this.mode = mode;
      if (tracks) this.tracks = tracks;
      if (typeof volume === 'number') this.setVolume(volume);
      this.order = this.tracks.map((_, i) => i).sort(() => Math.random() - 0.5);
      this.pos = 0;
      if (wasPlaying) this.play();
    },

    setVolume(v) {
      opts.musicVolume = v;
      if (musicBus) musicBus.gain.setTargetAtTime(v, ctx.currentTime, 0.1);
      if (this.el && !this.fadeRaf) this.el.volume = ducked ? 0 : v;
      GameTheme.setVolume(v);
    },

    /** Baja (on) o recupera la música de fondo sin pararla. */
    setDuck(on, ms = 1200) {
      if (ducked === !!on) return;
      ducked = !!on;
      if (ctx && musicDuck) {
        musicDuck.gain.cancelScheduledValues(ctx.currentTime);
        musicDuck.gain.setValueAtTime(musicDuck.gain.value, ctx.currentTime);
        musicDuck.gain.linearRampToValueAtTime(ducked ? 0 : 1, ctx.currentTime + ms / 1000);
      }
      if (this.el && this.playing) this._fadeEl(ducked ? 0 : opts.musicVolume, ms);
    },

    nowPlaying() {
      if (this.mode === 'off') return 'Música desactivada';
      if (this.mode === 'builtin') return 'Ambiente Aurora';
      const t = this.tracks[this.order[this.pos]];
      return t ? t.name : 'Sin canciones';
    },

    onChange(cb) { this.listeners.push(cb); },
    emit() { this.listeners.forEach((cb) => cb(this.nowPlaying(), this.playing)); },

    _fadeEl(to, ms) {
      cancelAnimationFrame(this.fadeRaf);
      const el = this.el;
      if (!el) return Promise.resolve();
      const from = el.volume;
      const start = performance.now();
      return new Promise((resolve) => {
        const step = (now) => {
          const k = Math.min(1, (now - start) / Math.max(1, ms));
          el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
          if (k < 1) this.fadeRaf = requestAnimationFrame(step);
          else { this.fadeRaf = null; resolve(); }
        };
        this.fadeRaf = requestAnimationFrame(step);
      });
    },

    _loadTrack() {
      const t = this.tracks[this.order[this.pos]];
      if (!t) return false;
      if (!this.el) {
        this.el = new Audio();
        this.el.preload = 'auto';
        this.el.addEventListener('ended', () => this.next());
        this.el.addEventListener('error', () => { if (this.tracks.length > 1) this.next(); });
      }
      this.el.src = t.url;
      return true;
    },

    play(fadeMs = 2500) {
      if (this.mode === 'off') { this.playing = false; this.emit(); return; }
      ensure();
      this.playing = true;
      if (this.mode === 'builtin') {
        gen.start();
        musicFade.gain.cancelScheduledValues(ctx.currentTime);
        musicFade.gain.setValueAtTime(musicFade.gain.value, ctx.currentTime);
        musicFade.gain.linearRampToValueAtTime(1, ctx.currentTime + fadeMs / 1000);
      } else {
        if (!this.el || !this.el.src) { if (!this._loadTrack()) { this.playing = false; this.emit(); return; } }
        this.el.volume = 0;
        this.el.play().catch(() => {});
        this._fadeEl(ducked ? 0 : opts.musicVolume, fadeMs);
      }
      this.emit();
    },

    async stop(fadeMs = 1200) {
      this.playing = false;
      if (ctx && musicFade) {
        musicFade.gain.cancelScheduledValues(ctx.currentTime);
        musicFade.gain.setValueAtTime(musicFade.gain.value, ctx.currentTime);
        musicFade.gain.linearRampToValueAtTime(0, ctx.currentTime + fadeMs / 1000);
      }
      if (this.el) {
        await this._fadeEl(0, fadeMs);
        if (!this.playing) this.el.pause();
      }
      setTimeout(() => { if (!this.playing) gen.stop(); }, fadeMs + 50);
      this.emit();
    },

    toggle() { if (this.playing) this.stop(600); else this.play(800); },

    next() {
      if (this.mode !== 'custom' || !this.tracks.length) return;
      this.pos = (this.pos + 1) % this.order.length;
      if (this.pos === 0) this.order.sort(() => Math.random() - 0.5);
      this._loadTrack();
      if (this.playing) { this.el.volume = ducked ? 0 : opts.musicVolume; this.el.play().catch(() => {}); }
      this.emit();
    }
  };

  // ------------------------------------------------------------------
  // Música del juego seleccionado (su "main theme")
  // ------------------------------------------------------------------

  function fadeVolume(el, to, ms) {
    if (el._fade) cancelAnimationFrame(el._fade);
    const from = el.volume;
    const start = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        const k = Math.min(1, (now - start) / Math.max(1, ms));
        el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
        if (k < 1) el._fade = requestAnimationFrame(step);
        else { el._fade = null; resolve(); }
      };
      el._fade = requestAnimationFrame(step);
    });
  }

  const GameTheme = {
    el: null,
    id: null,
    volume: () => Math.min(1, opts.musicVolume * 1.35),

    isPlaying(id) { return !!this.el && this.id === id; },

    /** Pone la música del juego `id` (con fundido) y baja la de fondo. */
    start(id, url) {
      if (this.isPlaying(id)) return;
      this._drop(900);
      const el = new Audio();
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0;
      el.src = url;
      this.el = el;
      this.id = id;
      el.addEventListener('playing', () => {
        if (this.el !== el) return;
        Music.setDuck(true, 1200);
        fadeVolume(el, this.volume(), 1800);
      }, { once: true });
      el.addEventListener('error', () => { if (this.el === el) this.stop(600); });
      el.play().catch(() => { if (this.el === el) this.stop(0); });
    },

    _drop(ms) {
      const old = this.el;
      this.el = null;
      this.id = null;
      if (old) fadeVolume(old, 0, ms).then(() => { old.pause(); old.removeAttribute('src'); old.load(); });
    },

    /** Para la música del juego y recupera la de fondo. */
    stop(ms = 900) {
      this._drop(ms);
      Music.setDuck(false, ms + 300);
    },

    setVolume(v) { if (this.el && !this.el._fade) this.el.volume = Math.min(1, v * 1.35); }
  };

  window.Sfx = Sfx;
  window.Music = Music;
  window.GameTheme = GameTheme;
})();
