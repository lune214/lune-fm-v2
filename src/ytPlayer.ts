import { norm, mainArtist } from './defaults';
import { RadioTrack } from './types';

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface PendingVideoPlay {
  id: string;
  done: Promise<'ended' | 'error' | 'aborted' | 'swap'>;
  started: Promise<boolean>;
  fading: boolean;
  isStarted: boolean;
  didPlay: boolean;
  loadedAt: number;
  targetStartSeconds: number;
  didSeekToStart: boolean;
  code?: number;
  finish: (reason: 'ended' | 'error' | 'aborted' | 'swap') => void;
}

class YouTubeDeckController {
  private player: any = null;
  private readyPromise: Promise<any> | null = null;
  public pending: PendingVideoPlay | null = null;
  public volume = 100;
  private fadeInterval: number | null = null;
  public onTapHintChange: ((visible: boolean) => void) | null = null;
  public onExternalPauseChange: ((paused: boolean) => void) | null = null;

  public ensurePlayer(mountId = 'yt-player-mount'): Promise<any> {
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.readyPromise = null;
        reject(new Error('YouTube player timed out loading.'));
      }, 15_000);

      const create = () => {
        this.player = new window.YT.Player(mountId, {
          width: '100%',
          height: '100%',
          playerVars: {
            playsinline: 1,
            rel: 0,
            autoplay: 0,
            modestbranding: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              window.clearTimeout(timeout);
              resolve(this.player);
            },
            onStateChange: (e: any) => this.handleStateChange(e),
            onError: (e: any) => this.handleError(e),
          },
        });
      };

      if (window.YT && window.YT.Player) {
        create();
      } else {
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          if (prev) prev();
          create();
        };
        const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
        if (!existing) {
          const s = document.createElement('script');
          s.src = 'https://www.youtube.com/iframe_api';
          s.onerror = () => {
            window.clearTimeout(timeout);
            this.readyPromise = null;
            reject(new Error('Failed to load YouTube IFrame API.'));
          };
          document.head.appendChild(s);
        }
      }
    });

    return this.readyPromise;
  }

  private handleStateChange(e: any) {
    const st = e?.data;
    const p = this.pending;
    if (!p) return;

    if (st === 1) {
      // Playing
      this.onTapHintChange?.(false);
      p.didPlay = true;
      if (p.targetStartSeconds > 1.5 && !p.didSeekToStart) {
        p.didSeekToStart = true;
        try {
          const cur = Number(this.player?.getCurrentTime?.() || 0);
          if (cur < p.targetStartSeconds - 3) {
            this.player?.seekTo?.(Math.floor(p.targetStartSeconds), true);
          }
        } catch {}
        window.setTimeout(() => {
          if (this.pending !== p) return;
          try {
            const cur = Number(this.player?.getCurrentTime?.() || 0);
            if (cur < p.targetStartSeconds - 3) {
              this.player?.seekTo?.(Math.floor(p.targetStartSeconds), true);
            }
          } catch {}
        }, 450);
      }
      if (!p.isStarted) {
        p.isStarted = true;
        this.resolveStartedFn?.(true);
      }
      this.onExternalPauseChange?.(false);
    } else if (st === 2) {
      // Paused via iframe or OS media interrupt
      if (!p.fading && Date.now() - p.loadedAt > 1600) {
        this.onExternalPauseChange?.(true);
      }
    } else if (st === 0) {
      p.finish('ended');
    }
  }

  private handleError(e: any) {
    if (this.pending) {
      this.pending.code = e?.data;
      this.pending.finish('error');
    }
  }

  private resolveStartedFn: ((ok: boolean) => void) | null = null;

  public setVolume(v: number) {
    this.volume = Math.max(0, Math.min(100, Math.round(v)));
    try {
      this.player?.setVolume?.(this.volume);
    } catch {}
  }

  public mute() {
    try {
      this.player?.mute?.();
    } catch {}
  }

  public unMute() {
    try {
      this.player?.unMute?.();
    } catch {}
  }

  /**
   * Clock-based volume ramp so locked Android screens (where timers throttle to 1Hz)
   * still complete fades accurately on schedule. Uses 25ms steps and a gentle ease-in
   * curve when fading up from silence to eliminate clicks/pops on wired DACs.
   */
  public fadeTo(target: number, durationMs: number): Promise<void> {
    if (this.fadeInterval) {
      window.clearInterval(this.fadeInterval);
      this.fadeInterval = null;
    }
    return new Promise((resolve) => {
      const from = this.volume;
      const t0 = Date.now();
      if (durationMs <= 0) {
        this.setVolume(target);
        resolve();
        return;
      }
      const easingUp = target > from && from <= 5;
      this.fadeInterval = window.setInterval(() => {
        const linear = Math.min(1, (Date.now() - t0) / durationMs);
        const f = easingUp ? linear * linear : linear;
        this.setVolume(from + (target - from) * f);
        if (linear >= 1) {
          if (this.fadeInterval) window.clearInterval(this.fadeInterval);
          this.fadeInterval = null;
          resolve();
        }
      }, 25);
    });
  }

  public playVideo(videoId: string, startVol = 100, startSeconds = 0): PendingVideoPlay {
    if (this.pending) this.pending.finish('aborted');
    if (this.fadeInterval) {
      window.clearInterval(this.fadeInterval);
      this.fadeInterval = null;
    }

    let resolveDone!: (r: 'ended' | 'error' | 'aborted' | 'swap') => void;
    let resolveStarted!: (ok: boolean) => void;

    const done = new Promise<'ended' | 'error' | 'aborted' | 'swap'>((r) => {
      resolveDone = r;
    });
    const started = new Promise<boolean>((r) => {
      resolveStarted = r;
    });
    this.resolveStartedFn = resolveStarted;

    let watchTimer: number | null = null;
    const p: PendingVideoPlay = {
      id: videoId,
      done,
      started,
      fading: false,
      isStarted: false,
      didPlay: false,
      loadedAt: Date.now(),
      targetStartSeconds: Math.max(0, startSeconds || 0),
      didSeekToStart: false,
      finish: (reason) => {
        if (this.pending === p) this.pending = null;
        if (watchTimer) window.clearTimeout(watchTimer);
        if (!p.isStarted) {
          p.isStarted = true;
          resolveStarted(false);
        }
        resolveDone(reason);
      },
    };

    this.pending = p;
    try {
      if (this.player?.isMuted?.()) this.unMute();
    } catch {}
    this.setVolume(startVol);
    try {
      this.player.loadVideoById(
        startSeconds > 1.5
          ? { videoId, startSeconds: Math.floor(startSeconds) }
          : { videoId }
      );
      this.setVolume(startVol);
    } catch {
      p.finish('error');
      return p;
    }

    watchTimer = window.setTimeout(() => {
      try {
        const st = this.player?.getPlayerState?.();
        if (this.pending === p && st !== 1 && st !== 3) {
          this.onTapHintChange?.(true);
        }
      } catch {}
    }, 5500);

    return p;
  }

  public pause() {
    try {
      this.player?.pauseVideo?.();
    } catch {}
  }

  public resume() {
    try {
      this.player?.playVideo?.();
    } catch {}
  }

  public getTimes(): { duration: number; current: number; left: number } | null {
    try {
      const d = Number(this.player?.getDuration?.() || 0);
      const c = Number(this.player?.getCurrentTime?.() || 0);
      return d > 0 ? { duration: d, current: c, left: Math.max(0, d - c) } : null;
    } catch {
      return null;
    }
  }

  public getLoadedMeta(): { title: string; author: string } {
    try {
      const vd = this.player?.getVideoData?.();
      return {
        title: String(vd?.title || '').trim(),
        author: String(vd?.author || '').trim(),
      };
    } catch {
      return { title: '', author: '' };
    }
  }

  /**
   * Sanity-checks the loaded YouTube title/author once playback starts so obvious
   * type-beat or wrong-song uploads get skipped automatically.
   */
  public verifyLoadedVideo(track: RadioTrack): string {
    try {
      const vd = this.player?.getVideoData?.();
      if (!vd?.title) return '';
      const cleanSong = norm(String(track.title).replace(/\s*[\(\[](feat|ft|with)[^\)\]]*[\)\]]/i, ''));
      const ytTitle = norm(vd.title);
      const ytAuthor = norm(vd.author || '');
      const ma = mainArtist(track.artist);
      const words = cleanSong.split(' ').filter((w) => w.length > 2);
      const titleMatch =
        !cleanSong ||
        ytTitle.includes(cleanSong) ||
        (words.length > 0 && words.filter((w) => ytTitle.includes(w)).length / words.length >= 0.6);
      const artistMatch = ytTitle.includes(ma) || ytAuthor.includes(ma);
      if (!titleMatch && !artistMatch) return 'wrong-song';
      const rawTitle = String(vd.title || '');
      const rawAuthor = String(vd.author || '');
      const reqTitle = String(track.title || '');
      const reqArtist = String(track.artist || '');
      const instRe =
        /\b(type\s*beat|karaoke|free for profit|instrumental|off vocal|no vocals?|without vocals?|backing track|beat only|minus one|play ?along|piano cover|piano version|guitar cover|violin cover|8-?bit|music box|lullaby|acapella|a cappella)\b|[([]\s*inst\.?\s*[)\]]/i;
      if (instRe.test(rawTitle) && !instRe.test(reqTitle) && !instRe.test(reqArtist)) {
        return 'instrumental';
      }
      const liveTitleRe =
        /[([][^)\]]*\blive\b[^)\]]*[)\]]|\blive (at|from|in|on|session|sessions|performance|version|recording|acoustic|set|audio|video|album|tour|20\d{2}|19\d{2})\b|\s[-–|:]\s*live\b|\b(official live|tiny desk|npr music|audiotree|a colors show|colors show|sofar sounds|live lounge|bbc radio 1|kexp|triple j|like a version|mtv unplugged|unplugged|vevo (dscvr|lift|ctrl)|in concert|concert|on stage|performance video|live performance|acoustic session|acoustic version|studio session|coachella|glastonbury|lollapalooza|rolling loud|boiler room)\b/i;
      const liveChanRe =
        /\b(kexp|npr music|colorsxstudios|a colors show|audiotree|sofar sounds|boiler room|triple j|bbc radio 1|mahogany|vevo (dscvr|lift|ctrl)|mtv unplugged|tiny desk)\b/i;
      if (
        (liveTitleRe.test(rawTitle) && !liveTitleRe.test(reqTitle) && !liveTitleRe.test(reqArtist)) ||
        (liveChanRe.test(rawAuthor) && !liveChanRe.test(reqTitle) && !liveChanRe.test(reqArtist))
      ) {
        return 'live';
      }
      return '';
    } catch {
      return '';
    }
  }
}

export const ytDeck = new YouTubeDeckController();
