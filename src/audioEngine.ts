import { AudioClip, HostProfile, RadioTrack, ShowBlock } from './types';
import { GVOICES } from './defaults';

const SILENT_WAV =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

class StudioAudioEngine {
  private actx: AudioContext | null = null;
  private voiceBus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private fallbackEl: HTMLAudioElement;
  private keepAliveEl: HTMLAudioElement | null = null;
  private keepAliveUrl: string | null = null;
  private cancelCurrentVoice: (() => void) | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private hushPauseTimer: number | null = null;
  private lastMediaMetaKey = '';
  public voicePlaying = false;

  constructor() {
    this.fallbackEl = new Audio();
    this.fallbackEl.preload = 'auto';

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.recoverAudioIfNeeded();
      });
      window.addEventListener('focus', () => this.recoverAudioIfNeeded());
    }
  }

  private activeKeepAliveWanted = false;
  private hasUnlocked = false;
  private keepAliveFadeTimer: number | null = null;
  private voiceVolume = 0.65;
  private readonly isMobile =
    typeof navigator !== 'undefined' && /android|iphone|ipad|ipod/i.test(navigator.userAgent);

  private withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
    return new Promise((resolve) => {
      let settled = false;
      const t = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(fallback);
        }
      }, ms);
      promise.then(
        (val) => {
          if (!settled) {
            settled = true;
            window.clearTimeout(t);
            resolve(val);
          }
        },
        () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(t);
            resolve(fallback);
          }
        }
      );
    });
  }

  public setVoiceVolume(pct: number) {
    const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 65));
    this.voiceVolume = clamped / 100;
    try {
      if (this.voiceBus && this.actx && this.actx.state === 'running') {
        const now = this.actx.currentTime;
        this.voiceBus.gain.cancelScheduledValues(now);
        this.voiceBus.gain.setTargetAtTime(this.voiceVolume, now, 0.02);
      }
      if (!this.fallbackEl.paused && this.fallbackEl.src !== SILENT_WAV) {
        this.fallbackEl.volume = this.voiceVolume;
      }
    } catch {}
  }

  /**
   * Unlocks Web Audio API, HTMLAudio keep-alive, and SpeechSynthesis during a user tap.
   * On desktop (e.g. Mac Firefox + wired DAC), skips the SILENT_WAV/TTS unlock hacks and
   * skips waking AudioContext during song resumes so CoreAudio never clicks or pops.
   */
  public unlock(isResume = false) {
    if (!isResume && !this.hasUnlocked) {
      this.hasUnlocked = true;
      if (this.isMobile) {
        try {
          if (this.fallbackEl.paused) {
            this.fallbackEl.volume = 0;
            this.fallbackEl.src = SILENT_WAV;
            const p = this.fallbackEl.play();
            if (p && p.catch) p.catch(() => {});
          }
        } catch {}

        try {
          if ('speechSynthesis' in window) {
            const u = new SpeechSynthesisUtterance(' ');
            u.volume = 0;
            window.speechSynthesis.speak(u);
          }
        } catch {}
      }
    }

    // Never poke CoreAudio on desktop while simply resuming a YouTube song
    if (isResume && !this.isMobile) return;

    try {
      if (!this.actx) {
        const AC =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AC) {
          this.actx = new AC();
          this.analyser = this.actx.createAnalyser();
          this.analyser.fftSize = 64;
          this.analyser.smoothingTimeConstant = 0.78;
          this.freqBins = new Uint8Array(this.analyser.frequencyBinCount);

          this.voiceBus = this.actx.createGain();
          this.voiceBus.gain.value = this.voiceVolume;
          this.voiceBus.connect(this.analyser);
          this.analyser.connect(this.actx.destination);

          this.actx.addEventListener('statechange', () => {
            if (
              this.actx &&
              (this.actx.state === 'suspended' || (this.actx.state as string) === 'interrupted') &&
              this.activeKeepAliveWanted &&
              this.isMobile
            ) {
              this.actx.resume().catch(() => {});
            }
          });
        }
      }
      if (this.actx && this.actx.state !== 'running' && this.actx.state !== 'closed') {
        if (this.voiceBus) {
          this.voiceBus.gain.cancelScheduledValues(this.actx.currentTime);
          this.voiceBus.gain.setTargetAtTime(0, this.actx.currentTime, 0.01);
        }
        this.actx.resume().catch(() => {});
      }
    } catch {}
  }

  private getKeepAliveWavUrl(): string {
    if (this.keepAliveUrl) return this.keepAliveUrl;
    // 2-second seamless 48 kHz near-zero PCM loop (50 exact cycles of 25 Hz, -90 dBFS).
    // Matches hardware sample rates and keeps Android Chrome treating Lune FM as an
    // active foreground media session without causing resampling pops.
    const rate = 48000;
    const n = rate * 2;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const writeAscii = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) dv.setUint8(offset + i, str.charCodeAt(i));
    };
    writeAscii(0, 'RIFF');
    dv.setUint32(4, 36 + n * 2, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    writeAscii(36, 'data');
    dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const sample = Math.round(Math.sin((2 * Math.PI * 25 * i) / rate) * 1);
      dv.setInt16(44 + i * 2, sample, true);
    }
    this.keepAliveUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    return this.keepAliveUrl;
  }

  public setKeepAlive(stationOn: boolean, isPaused = false) {
    if (this.hushPauseTimer) {
      window.clearTimeout(this.hushPauseTimer);
      this.hushPauseTimer = null;
    }
    if (this.keepAliveFadeTimer) {
      window.clearTimeout(this.keepAliveFadeTimer);
      this.keepAliveFadeTimer = null;
    }
    this.activeKeepAliveWanted = stationOn && !isPaused;

    if (!stationOn || !this.isMobile) {
      this.stopKeepAliveElement();
      return;
    }

    this.startKeepAliveElement();
    if (isPaused) {
      // Keep media session warm for up to 3 hours while paused so Bluetooth earbud play resumes it
      this.hushPauseTimer = window.setTimeout(() => {
        this.stopKeepAliveElement();
      }, 3 * 3600 * 1000);
    }
  }

  private startKeepAliveElement() {
    if (!this.isMobile) return;
    try {
      if (!this.keepAliveEl) {
        this.keepAliveEl = new Audio();
        this.keepAliveEl.loop = true;
        this.keepAliveEl.preload = 'auto';
        this.keepAliveEl.volume = 0.01;
      }
      if (!this.keepAliveEl.src) {
        this.keepAliveEl.src = this.getKeepAliveWavUrl();
      }
      if (this.keepAliveEl.paused) {
        this.keepAliveEl.volume = 0.01;
        const p = this.keepAliveEl.play();
        if (p && p.catch) p.catch(() => {});
      }
    } catch {}
  }

  private stopKeepAliveElement() {
    try {
      if (this.keepAliveEl && !this.keepAliveEl.paused) {
        this.keepAliveEl.pause();
      }
    } catch {}
  }

  public recoverAudioIfNeeded() {
    if (!this.activeKeepAliveWanted) return;
    this.startKeepAliveElement();
    try {
      if (this.actx && (this.actx.state === 'suspended' || (this.actx.state as string) === 'interrupted')) {
        this.actx.resume().catch(() => {});
      }
    } catch {}
  }

  public async setScreenWakeLock(enable: boolean) {
    try {
      if (enable && 'wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null;
        });
      } else if (!enable && this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {}
  }

  /**
   * Short four-note warm electric piano broadcast chime between show segments.
   */
  public async playSting(): Promise<void> {
    if (!this.actx || this.actx.state !== 'running') {
      await new Promise((r) => setTimeout(r, 220));
      return;
    }
    try {
      const t0 = this.actx.currentTime + 0.025;
      const master = this.actx.createGain();
      master.gain.setValueAtTime(0, t0);
      master.gain.linearRampToValueAtTime(0.08 * this.voiceVolume, t0 + 0.04);
      master.connect(this.voiceBus || this.analyser || this.actx.destination);

      [392, 493.88, 587.33, 739.99].forEach((freq, i) => {
        if (!this.actx) return;
        const o1 = this.actx.createOscillator();
        const o2 = this.actx.createOscillator();
        const g = this.actx.createGain();
        const g2 = this.actx.createGain();
        const at = t0 + i * 0.085;

        o1.type = 'sine';
        o1.frequency.value = freq;
        o2.type = 'triangle';
        o2.frequency.value = freq * 2;
        g2.gain.value = 0.16;

        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(1, at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0008, at + 1.2);

        o1.connect(g);
        o2.connect(g2).connect(g);
        g.connect(master);

        o1.start(at);
        o2.start(at);
        o1.stop(at + 1.25);
        o2.stop(at + 1.25);
      });
    } catch {}
    await new Promise((r) => setTimeout(r, 740));
  }

  public async decodeBase64Clip(base64: string, mimeType: string): Promise<AudioClip> {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    let buffer: AudioBuffer | null = null;
    if (this.actx) {
      try {
        buffer = await this.withTimeout(
          this.actx.decodeAudioData(bytes.buffer.slice(0)),
          3500,
          null
        );
      } catch {}
    }
    return { base64, mimeType, buffer, objectUrl };
  }

  public async playClip(clip: AudioClip): Promise<boolean> {
    if (!clip) return false;
    this.recoverAudioIfNeeded();

    if (this.actx && !clip.buffer && clip.objectUrl) {
      try {
        const ab = await this.withTimeout(
          fetch(clip.objectUrl).then((r) => r.arrayBuffer()),
          3000,
          null
        );
        if (ab) {
          clip.buffer = await this.withTimeout(this.actx.decodeAudioData(ab), 3500, null);
        }
      } catch {}
    }

    if (this.actx && clip.buffer) {
      if (this.actx.state !== 'running' && this.actx.state !== 'closed') {
        try {
          await this.withTimeout(this.actx.resume(), 650, undefined);
        } catch {}
      }
      if (this.actx.state === 'running') {
        const ok = await this.playAudioBuffer(clip.buffer);
        if (ok) return true;
      }
    }

    if (clip.objectUrl) {
      return this.playFallbackUrl(clip.objectUrl);
    }
    return false;
  }

  private playAudioBuffer(buf: AudioBuffer): Promise<boolean> {
    return new Promise((resolve) => {
      if (!this.actx) return resolve(false);
      let done = false;
      let src: AudioBufferSourceNode | null = null;
      let pollTimer: number | null = null;
      let hardTimer: number | null = null;

      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        this.voicePlaying = false;
        if (pollTimer) window.clearTimeout(pollTimer);
        if (hardTimer) window.clearTimeout(hardTimer);
        if (src) src.onended = null;
        if (this.cancelCurrentVoice === cancel) this.cancelCurrentVoice = null;
        resolve(ok);
      };

      const cancel = () => {
        try {
          src?.stop();
        } catch {}
        finish(true);
      };

      try {
        if (this.voiceBus) {
          const tNow = this.actx.currentTime;
          this.voiceBus.gain.cancelScheduledValues(tNow);
          this.voiceBus.gain.setValueAtTime(0, tNow);
          this.voiceBus.gain.linearRampToValueAtTime(this.voiceVolume, tNow + 0.035);
        }
        src = this.actx.createBufferSource();
        src.buffer = buf;
        src.connect(this.voiceBus || this.actx.destination);
        src.onended = () => finish(true);
        this.cancelCurrentVoice = cancel;
        this.voicePlaying = true;
        const startAt = this.actx.currentTime;
        src.start();

        // Tight duration-bounded wall-clock watchdog so Android suspending AudioContext
        // can NEVER hang the station for minutes between hosts.
        const maxWaitMs = Math.min(45_000, Math.max(3500, Math.ceil(buf.duration * 1000) + 2500));
        hardTimer = window.setTimeout(() => {
          try {
            src?.stop();
          } catch {}
          finish(false);
        }, maxWaitMs);

        let lastCtxTime = startAt;
        let stalledTicks = 0;
        const check = () => {
          if (done || !this.actx) return;
          if (this.actx.state === 'closed') return finish(false);
          const nowCtx = this.actx.currentTime;
          if (this.actx.state === 'running' && nowCtx >= startAt + buf.duration + 0.2) {
            return finish(true);
          }
          if (this.actx.state !== 'running' || nowCtx <= lastCtxTime + 0.005) {
            stalledTicks += 1;
            if (this.actx.state !== 'running') {
              this.actx.resume().catch(() => {});
            }
            if (stalledTicks >= 4) {
              // AudioContext froze (~2s with no advance) — fall back to HTMLAudio immediately
              try {
                src?.stop();
              } catch {}
              return finish(false);
            }
          } else {
            lastCtxTime = nowCtx;
            stalledTicks = 0;
          }
          pollTimer = window.setTimeout(check, 500);
        };
        pollTimer = window.setTimeout(check, 500);
      } catch {
        finish(false);
      }
    });
  }

  private playFallbackUrl(url: string): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      let startTimer: number | null = null;
      let safetyTimer: number | null = null;

      const clearTimers = () => {
        if (startTimer) window.clearTimeout(startTimer);
        if (safetyTimer) window.clearTimeout(safetyTimer);
        startTimer = null;
        safetyTimer = null;
      };

      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        this.voicePlaying = false;
        this.fallbackEl.onended = null;
        this.fallbackEl.onerror = null;
        this.fallbackEl.onplaying = null;
        this.fallbackEl.onloadedmetadata = null;
        this.fallbackEl.onstalled = null;
        clearTimers();
        if (this.cancelCurrentVoice === cancel) this.cancelCurrentVoice = null;
        resolve(ok);
      };
      const cancel = () => {
        try {
          this.fallbackEl.pause();
        } catch {}
        finish(true);
      };
      this.cancelCurrentVoice = cancel;
      this.voicePlaying = true;

      const armDurationSafety = () => {
        if (done) return;
        const dur = Number(this.fallbackEl.duration);
        const ms = Number.isFinite(dur) && dur > 0 ? Math.min(45_000, Math.ceil(dur * 1000) + 3000) : 28_000;
        if (safetyTimer) window.clearTimeout(safetyTimer);
        safetyTimer = window.setTimeout(() => {
          try {
            this.fallbackEl.pause();
          } catch {}
          finish(true);
        }, ms);
      };

      this.fallbackEl.onended = () => finish(true);
      this.fallbackEl.onerror = () => finish(false);
      this.fallbackEl.onloadedmetadata = armDurationSafety;
      this.fallbackEl.onplaying = () => {
        if (startTimer) {
          window.clearTimeout(startTimer);
          startTimer = null;
        }
        armDurationSafety();
      };
      this.fallbackEl.onstalled = () => {
        if (!startTimer && !done) {
          startTimer = window.setTimeout(() => finish(false), 4500);
        }
      };

      // Fail fast if mobile audio element never starts playing within 8 seconds
      startTimer = window.setTimeout(() => finish(false), 8000);
      safetyTimer = window.setTimeout(() => finish(true), 30_000);

      try {
        this.fallbackEl.pause();
      } catch {}
      this.fallbackEl.volume = this.voiceVolume;
      this.fallbackEl.src = url;
      const p = this.fallbackEl.play();
      if (p && p.catch) p.catch(() => finish(false));
    });
  }

  public getEnglishBrowserVoices(): SpeechSynthesisVoice[] {
    if (!('speechSynthesis' in window)) return [];
    const vs = window.speechSynthesis.getVoices();
    const en = vs.filter((v) => /^en([-_]|$)/i.test(v.lang));
    const list = en.length ? en : vs;
    const rank = (v: SpeechSynthesisVoice) =>
      /natural|neural|premium|enhanced/i.test(v.name) ? 0 : /google/i.test(v.name) ? 1 : 2;
    return list.slice().sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  public speakBrowser(text: string, host?: HostProfile | null, hostIndex = 0): Promise<void> {
    const clean = String(text || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    const wordCount = clean.split(/\s+/).filter(Boolean).length;
    const fallbackMs = Math.min(18_000, 900 + wordCount * 320);

    return new Promise((resolve) => {
      let done = false;
      let timer: number | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        this.voicePlaying = false;
        if (timer) window.clearTimeout(timer);
        if (this.cancelCurrentVoice === cancel) this.cancelCurrentVoice = null;
        resolve();
      };
      const cancel = () => {
        try {
          window.speechSynthesis?.cancel();
        } catch {}
        finish();
      };
      this.cancelCurrentVoice = cancel;
      this.voicePlaying = true;

      if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        timer = window.setTimeout(finish, fallbackMs);
        return;
      }

      const voices = this.getEnglishBrowserVoices();
      let chosen: SpeechSynthesisVoice | null = null;
      if (host?.voiceName) {
        chosen = voices.find((v) => v.name === host.voiceName) || null;
      }
      if (!chosen && voices.length) {
        const gMeta = GVOICES.find((g) => g[0] === host?.gvoice);
        const wantFemale = gMeta?.[2] === 'f';
        const genderPool = voices.filter((v) =>
          wantFemale
            ? /female|samantha|victoria|karen|zira|aria|jenny|fiona/i.test(v.name)
            : /male|daniel|alex|david|guy|ryan|matthew/i.test(v.name)
        );
        const pool = genderPool.length ? genderPool : voices;
        chosen = pool[hostIndex % pool.length];
      }

      const sentences = (clean.match(/[^.!?]+[.!?]+["'”’)]*|[^.!?]+$/g) || [clean])
        .map((s) => s.trim())
        .filter(Boolean);
      let idx = 0;
      const rate = Number(host?.rate) || 1;
      const pitch = Number(host?.pitch) || 1;

      try {
        window.speechSynthesis.cancel();
      } catch {}

      const nextChunk = () => {
        if (done) return;
        if (idx >= sentences.length) return finish();
        const u = new SpeechSynthesisUtterance(sentences[idx++]);
        if (chosen) {
          u.voice = chosen;
          u.lang = chosen.lang;
        } else {
          u.lang = 'en-US';
        }
        u.rate = rate;
        u.pitch = pitch;
        u.volume = this.voiceVolume;
        u.onend = nextChunk;
        u.onerror = finish;
        try {
          window.speechSynthesis.speak(u);
        } catch {
          timer = window.setTimeout(finish, fallbackMs);
        }
      };

      timer = window.setTimeout(finish, Math.min(28_000, 4500 + (clean.length * 95) / rate));
      window.setTimeout(nextChunk, 80);
    });
  }

  public waitCaptionOnly(text: string): Promise<void> {
    const wc = String(text || '').split(/\s+/).filter(Boolean).length;
    const ms = Math.min(14_000, 1100 + wc * 300);
    return new Promise((resolve) => {
      const t = window.setTimeout(() => {
        this.cancelCurrentVoice = null;
        resolve();
      }, ms);
      this.cancelCurrentVoice = () => {
        window.clearTimeout(t);
        this.cancelCurrentVoice = null;
        resolve();
      };
    });
  }

  public stopVoice() {
    try {
      window.speechSynthesis?.cancel();
    } catch {}
    if (this.cancelCurrentVoice) this.cancelCurrentVoice();
    try {
      this.fallbackEl.pause();
    } catch {}
    this.voicePlaying = false;
  }

  /**
   * Reads real frequency energy when Web Audio voice bus is active,
   * or returns null so the visualizer renders a smooth rhythmic studio meter for YouTube audio.
   */
  public getVoiceLevels(barCount = 18): number[] | null {
    if (!this.analyser || !this.freqBins || !this.voicePlaying) return null;
    this.analyser.getByteFrequencyData(this.freqBins);
    const out: number[] = [];
    const usable = Math.min(this.freqBins.length, 24);
    for (let i = 0; i < barCount; i++) {
      const idx = Math.floor((i / barCount) * usable);
      out.push(Math.min(1, (this.freqBins[idx] || 0) / 225));
    }
    return out;
  }

  /**
   * Wires Android Lock Screen, Notification Shade, Bluetooth Earbuds, & Car Steering Wheel controls.
   */
  public initMediaSessionHandlers(handlers: {
    onPlay: () => void;
    onPause: () => void;
    onToggleFromPauseEvent: () => void;
    onSkip: () => void;
  }) {
    if (!('mediaSession' in navigator) || !navigator.mediaSession) return;
    const ms = navigator.mediaSession;
    const safeSet = (action: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {}
    };
    safeSet('play', handlers.onPlay);
    safeSet('pause', handlers.onToggleFromPauseEvent);
    safeSet('stop', handlers.onPause);
    safeSet('nexttrack', handlers.onSkip);
  }

  public updateMediaSession(opts: {
    stationOn: boolean;
    paused: boolean;
    stationName: string;
    track: RadioTrack | null;
    block: ShowBlock | null;
    speakingHostName: string;
  }) {
    if (!('mediaSession' in navigator) || !navigator.mediaSession) return;
    const ms = navigator.mediaSession;
    try {
      ms.playbackState = !opts.stationOn ? 'none' : opts.paused ? 'paused' : 'playing';
    } catch {}

    if (!opts.stationOn) {
      if (this.lastMediaMetaKey) {
        this.lastMediaMetaKey = '';
        try {
          ms.metadata = null;
        } catch {}
      }
      return;
    }

    if (typeof MediaMetadata === 'undefined') return;

    const { track, block, speakingHostName, stationName } = opts;
    const title = track
      ? track.title
      : speakingHostName
      ? `${speakingHostName} on the mic`
      : block?.name || stationName;
    const artist = track
      ? speakingHostName
        ? `${track.artist} · ${speakingHostName} on the mic`
        : track.artist
      : stationName;
    const album = block ? `${block.name} · ${stationName}` : stationName;
    const vid = track?.videoIds?.[track.vi || 0] || '';
    const artUrl =
      track?.albumArt || (vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : '');

    const key = `${title}|${artist}|${album}|${artUrl}`;
    if (key === this.lastMediaMetaKey) return;
    this.lastMediaMetaKey = key;

    try {
      ms.metadata = new MediaMetadata({
        title,
        artist,
        album,
        artwork: artUrl
          ? [
              { src: artUrl, sizes: '512x512', type: 'image/jpeg' },
              { src: artUrl, sizes: '256x256', type: 'image/jpeg' },
            ]
          : [],
      });
    } catch {}
  }
}

export const studioAudio = new StudioAudioEngine();

/**
 * Browser Push-to-Talk Speech Recognition for hands-free Call-In on Android Chrome & Desktop.
 */
export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function startPushToTalk(callbacks: {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (msg: string) => void;
  onEnd: () => void;
}): () => void {
  const w = window as unknown as Record<string, new () => any>;
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) {
    callbacks.onError('Voice mic input is not supported in this browser.');
    callbacks.onEnd();
    return () => {};
  }

  const rec = new Ctor();
  rec.lang = 'en-US';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.continuous = false;

  let finalTranscript = '';
  let emitted = false;

  rec.onresult = (event: any) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const text = event.results[i][0]?.transcript || '';
      if (event.results[i].isFinal) finalTranscript += text;
      else interim += text;
    }
    if (interim) callbacks.onInterim(`${finalTranscript} ${interim}`.trim());
    if (finalTranscript.trim() && !emitted) {
      emitted = true;
      callbacks.onFinal(finalTranscript.trim());
    }
  };

  rec.onerror = (e: any) => {
    if (e?.error === 'not-allowed') {
      callbacks.onError('Allow microphone permission to talk to the hosts.');
    } else if (e?.error !== 'aborted' && e?.error !== 'no-speech') {
      callbacks.onError("Couldn't catch that on the mic. Try again.");
    }
  };

  rec.onend = () => {
    if (!emitted && finalTranscript.trim()) {
      emitted = true;
      callbacks.onFinal(finalTranscript.trim());
    }
    callbacks.onEnd();
  };

  try {
    rec.start();
  } catch {
    callbacks.onEnd();
  }

  return () => {
    try {
      rec.stop();
    } catch {}
  };
}
