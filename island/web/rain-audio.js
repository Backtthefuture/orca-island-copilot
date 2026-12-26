// 0KB Procedural Midnight Rain & Warm Fireplace Hearth Ambient Engine (Web Audio API).
// Strictly OFF by default; only runs when the user explicitly toggles rainAmbient ON.

(function () {
  let ctx = null;
  let masterGain = null;
  let rainNode = null;
  let hearthNode = null;
  let crackleTimer = null;
  let running = false;

  function createNoiseBuffer(audioCtx, seconds, brown) {
    const length = Math.floor(audioCtx.sampleRate * seconds);
    const buffer = audioCtx.createBuffer(2, length, audioCtx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        if (brown) {
          last = (last + 0.02 * white) / 1.02;
          data[i] = last * 3.0;
        } else {
          last = 0.92 * last + 0.08 * white;
          data[i] = last * 1.4;
        }
      }
    }
    return buffer;
  }

  function start(volumePct) {
    if (running) {
      setVolume(volumePct);
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    ctx = new AudioCtx();
    masterGain = ctx.createGain();
    masterGain.gain.value = Math.max(0.02, Math.min(0.35, (volumePct / 100) * 0.22));
    masterGain.connect(ctx.destination);

    // Gentle filtered steady rain
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = createNoiseBuffer(ctx, 4, false);
    rainSrc.loop = true;
    const rainBand = ctx.createBiquadFilter();
    rainBand.type = 'bandpass';
    rainBand.frequency.value = 1150;
    rainBand.Q.value = 0.65;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0.55;
    rainSrc.connect(rainBand).connect(rainGain).connect(masterGain);
    rainSrc.start();
    rainNode = rainSrc;

    // Warm low fireplace rumble
    const hearthSrc = ctx.createBufferSource();
    hearthSrc.buffer = createNoiseBuffer(ctx, 5, true);
    hearthSrc.loop = true;
    const hearthLow = ctx.createBiquadFilter();
    hearthLow.type = 'lowpass';
    hearthLow.frequency.value = 180;
    const hearthGain = ctx.createGain();
    hearthGain.gain.value = 0.45;
    hearthSrc.connect(hearthLow).connect(hearthGain).connect(masterGain);
    hearthSrc.start();
    hearthNode = hearthSrc;

    // Soft occasional ember crackle
    crackleTimer = setInterval(() => {
      if (!ctx || !masterGain || Math.random() > 0.35) return;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = 1400 + Math.random() * 2400;
      const now = ctx.currentTime;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.06, now + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
      osc.connect(g).connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.03);
    }, 340);

    running = true;
  }

  function setVolume(volumePct) {
    if (!masterGain || !ctx) return;
    masterGain.gain.setTargetAtTime(Math.max(0.0, Math.min(0.35, (volumePct / 100) * 0.22)), ctx.currentTime, 0.1);
  }

  function stop() {
    if (!running) return;
    running = false;
    if (crackleTimer) {
      clearInterval(crackleTimer);
      crackleTimer = null;
    }
    try { rainNode && rainNode.stop(); } catch (_) {}
    try { hearthNode && hearthNode.stop(); } catch (_) {}
    try { ctx && ctx.close(); } catch (_) {}
    rainNode = null;
    hearthNode = null;
    masterGain = null;
    ctx = null;
  }

  window.__RAIN_AUDIO__ = {
    sync(enabled, muted, volumePct) {
      if (enabled && !muted) start(volumePct);
      else stop();
    }
  };
})();
