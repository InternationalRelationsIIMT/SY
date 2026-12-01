/**
 * Pure WebAudio procedural sound engine (muted by default).
 * Separate Music, Effects, and Mute-All controls.
 */
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = true;
    this.musicVolume = 0.25;
    this.fxVolume = 0.55;
    this.bedNodes = null;
  }

  _ensureCtx() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) {
      this.stopSuspenseBed();
    } else {
      this._ensureCtx();
      this.startSuspenseBed();
    }
  }

  setMusicVolume(v) {
    this.musicVolume = Math.max(0, Math.min(1, Number(v)));
    if (this.bedNodes?.gain && this.ctx) {
      this.bedNodes.gain.gain.setTargetAtTime(
        this.muted ? 0 : this.musicVolume * 0.08,
        this.ctx.currentTime,
        0.1
      );
    }
  }

  setFxVolume(v) {
    this.fxVolume = Math.max(0, Math.min(1, Number(v)));
  }

  startSuspenseBed() {
    if (this.muted) return;
    const ctx = this._ensureCtx();
    if (!ctx || this.bedNodes) return;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.value = 55; // A1 low noir drone
    osc2.type = 'triangle';
    osc2.frequency.value = 82.41; // E2 fifth

    filter.type = 'lowpass';
    filter.frequency.value = 180;
    gain.gain.value = this.musicVolume * 0.08;

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc1.start();
    osc2.start();
    this.bedNodes = { osc1, osc2, gain };
  }

  stopSuspenseBed() {
    if (!this.bedNodes) return;
    try {
      this.bedNodes.osc1.stop();
      this.bedNodes.osc2.stop();
    } catch {}
    this.bedNodes = null;
  }

  _tone(freq, dur, type = 'sine', vol = 0.2, delay = 0) {
    if (this.muted || this.fxVolume <= 0) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    const g = vol * this.fxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, g), now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  playRadioStatic() {
    if (this.muted || this.fxVolume <= 0) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const bufferSize = Math.floor(ctx.sampleRate * 0.18);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.25;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    const gain = ctx.createGain();
    gain.gain.value = 0.18 * this.fxVolume;

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start();
    this._tone(1046, 0.09, 'sine', 0.15, 0.08);
  }

  playMoveConfirm() {
    this._tone(523.25, 0.09, 'triangle', 0.22, 0);
    this._tone(659.25, 0.12, 'triangle', 0.22, 0.07);
  }

  playNotification() {
    this._tone(784, 0.1, 'sine', 0.18, 0);
    this._tone(987.77, 0.14, 'sine', 0.16, 0.08);
  }

  playCaptureSiren() {
    this._tone(587.33, 0.22, 'sawtooth', 0.18, 0);
    this._tone(880, 0.25, 'sawtooth', 0.18, 0.2);
    this._tone(587.33, 0.22, 'sawtooth', 0.18, 0.42);
  }

  playVictory() {
    this.stopSuspenseBed();
    [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
      this._tone(f, 0.35, 'triangle', 0.24, idx * 0.11);
    });
  }
}
