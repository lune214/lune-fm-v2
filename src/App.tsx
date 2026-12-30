import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Car,
  Compass,
  Disc3,
  Download,
  ExternalLink,
  Heart,
  Library,
  Mic,
  Moon,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Settings as SettingsIcon,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Tv,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  auth,
  authedFetch,
  db,
  ensureSignedIn,
  handleFirestoreError,
  OperationType,
  signOutStation,
} from './firebase';
import {
  AudioClip,
  BroadcastSessionDoc,
  DailyBriefing,
  DialogueLine,
  HostProfile,
  KeyStatusResponse,
  PlayRecordDoc,
  RadioTrack,
  ReleaseItem,
  ShowBlock,
  StationProfile,
  TrackFeedbackDoc,
  Verdict,
} from './types';
import {
  createDefaultStation,
  coreTrackKey,
  creditedArtists,
  DEFAULT_HOSTS,
  DEFAULT_SCHEDULE,
  fmtCost,
  fmtHour,
  GEMINI_DIRECTOR_MODELS,
  GEMINI_HOST_MODELS,
  GVOICES,
  HOST_COLORS,
  isTrackBlocked,
  mainArtist,
  nextScheduledBlock,
  norm,
  QUICK_MOOD_PRESETS,
  resolveScheduledBlock,
  trackKey,
  ytmLink,
} from './defaults';
import { isSpeechRecognitionSupported, startPushToTalk, studioAudio } from './audioEngine';
import { ytDeck } from './ytPlayer';

type ActiveTab = 'air' | 'shows' | 'library' | 'settings';

interface PreppedBreak {
  forTrackId: string;
  forBlockId: string;
  kind: string;
  lines: DialogueLine[];
  readyPromise: Promise<DialogueLine[]>;
  dead?: boolean;
}

const DUCK_VOLUME = 22;
const CROSSFADE_SEC = 4;

function hashHex64(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

const safeDocKey = (k: string) => {
  const raw = String(k || '');
  const slug = raw
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return `${slug || 'track'}_${hashHex64(raw)}`;
};

const clampEpochMs = (ts: unknown, fallback = Date.now()): number => {
  const now = Date.now();
  const n = Math.floor(Number(ts));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, now);
};

const localDayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const fmtSec = (sec: number) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function sanitizeStationPayload(st: StationProfile, uid: string, email: string): StationProfile {
  const rawHosts = Array.isArray(st.hosts) && st.hosts.length ? st.hosts : DEFAULT_HOSTS;
  const rawSched = Array.isArray(st.schedule) && st.schedule.length ? st.schedule : DEFAULT_SCHEDULE;

  const cleanHosts: HostProfile[] = rawHosts.slice(0, 8).map((h, idx) => ({
    id: String(h.id || `host_${idx}`).trim().slice(0, 80) || `host_${idx}`,
    name: String(h.name || 'Host').trim().slice(0, 80) || 'Host',
    color: String(h.color || HOST_COLORS[idx % HOST_COLORS.length]).trim().slice(0, 24) || '#e59a45',
    enabled: h.enabled !== false,
    gvoice: String(h.gvoice || 'Algieba').trim().slice(0, 40) || 'Algieba',
    grate: Math.max(0.5, Math.min(2, Number(h.grate) || 1)),
    delivery: String(h.delivery || '').slice(0, 400),
    voiceName: String(h.voiceName || '').slice(0, 120),
    pitch: Math.max(0.4, Math.min(2, Number(h.pitch) || 1)),
    rate: Math.max(0.5, Math.min(2, Number(h.rate) || 1)),
    personality: String(h.personality || '').slice(0, 2000),
    lately: String(h.lately || '').slice(0, 600),
    latelyAt: Math.max(0, Math.floor(Number(h.latelyAt) || 0)),
    latelyChange: String(h.latelyChange || '').slice(0, 200),
    notebook: (Array.isArray(h.notebook) ? h.notebook : [])
      .map((n) => String(n || '').slice(0, 240))
      .filter(Boolean)
      .slice(0, 10),
  }));

  const defaultHostId = cleanHosts[0]?.id || 'jules';

  const cleanSchedule: ShowBlock[] = rawSched.slice(0, 12).map((s, idx) => {
    const validDays = Array.isArray(s.days)
      ? s.days.map((d) => Math.floor(Number(d))).filter((d) => Number.isFinite(d) && d >= 0 && d <= 6).slice(0, 7)
      : [];
    const validHostIds = (Array.isArray(s.hosts) ? s.hosts : [])
      .map((id) => String(id || '').trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 8);
    return {
      id: String(s.id || `show_${idx}`).trim().slice(0, 80) || `show_${idx}`,
      name: String(s.name || 'Untitled Show').trim().slice(0, 120) || 'Untitled Show',
      start: Math.max(0, Math.min(23, Math.floor(Number(s.start) || 0))),
      days: validDays,
      hosts: validHostIds.length ? validHostIds : [defaultHostId],
      talk: ['chatty', 'balanced', 'light'].includes(s.talk) ? s.talk : 'balanced',
      about: String(s.about || '').slice(0, 2000),
    };
  });

  return {
    ownerId: uid,
    ownerEmail: String(email || '').trim().slice(0, 320),
    stationName: String(st.stationName || 'Lune FM').trim().slice(0, 80) || 'Lune FM',
    freq: String(st.freq || '88.7').trim().slice(0, 16) || '88.7',
    listenerName: String(st.listenerName || 'Lune').trim().slice(0, 60) || 'Lune',
    artists: String(st.artists || '').slice(0, 8000),
    blockedArtists: String(st.blockedArtists || '').slice(0, 4000),
    autoAdded: (Array.isArray(st.autoAdded) ? st.autoAdded : [])
      .map((x) => String(x || '').trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 200),
    tasteNotes: String(st.tasteNotes || '').slice(0, 4000),
    topics: String(st.topics || '').slice(0, 4000),
    houseRules: String(st.houseRules || '').slice(0, 4000),
    briefFocus: String(st.briefFocus || '').slice(0, 4000),
    briefingOn: Boolean(st.briefingOn),
    releasesOn: Boolean(st.releasesOn),
    preferExplicit: st.preferExplicit !== false,
    growArtists: st.growArtists !== false,
    hostsGrow: st.hostsGrow !== false,
    artistMax: Math.max(1, Math.min(8, Number(st.artistMax) || 2)),
    artistHours: Math.max(0.5, Math.min(12, Number(st.artistHours) || 1)),
    voiceMode: ['expressive', 'chirp', 'browser', 'off'].includes(st.voiceMode) ? st.voiceMode : 'expressive',
    directorModel: String(st.directorModel || 'gemini-3.8-flash').trim().slice(0, 80) || 'gemini-3.8-flash',
    hostModel: String(st.hostModel || 'gemini-3.5-flash-lite').trim().slice(0, 80) || 'gemini-3.5-flash-lite',
    newsHost: String(st.newsHost || 'ada').trim().slice(0, 64) || 'ada',
    allowedEmails: (Array.isArray(st.allowedEmails) ? st.allowedEmails : [])
      .map((e) => String(e || '').trim().toLowerCase().slice(0, 320))
      .filter(Boolean)
      .slice(0, 50),
    hosts: cleanHosts,
    schedule: cleanSchedule,
    listenerBio: String(st.listenerBio || '').slice(0, 4000),
    avoidTopics: String(st.avoidTopics || '').slice(0, 2000),
    listenerMemory: (Array.isArray(st.listenerMemory) ? st.listenerMemory : [])
      .map((m) => String(m || '').trim().slice(0, 180))
      .filter(Boolean)
      .slice(0, 30),
    playlistUrl: String(st.playlistUrl || '').trim().slice(0, 400),
    playlistSyncedAt: Math.max(0, Math.floor(Number(st.playlistSyncedAt) || 0)),
    playlistTrackCount: Math.max(0, Math.min(5000, Math.floor(Number(st.playlistTrackCount) || 0))),
    updatedAt: Date.now(),
  };
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [showOpenInBrowser, setShowOpenInBrowser] = useState(
    typeof window !== 'undefined' && window.self !== window.top
  );

  // Synced Firestore State
  const [station, setStation] = useState<StationProfile>(() => createDefaultStation());
  const [feedbackList, setFeedbackList] = useState<TrackFeedbackDoc[]>([]);
  const [playHistory, setPlayHistory] = useState<PlayRecordDoc[]>([]);
  const [sessions, setSessions] = useState<BroadcastSessionDoc[]>([]);
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [releases, setReleases] = useState<ReleaseItem[]>([]);
  const [keyStatus, setKeyStatus] = useState<KeyStatusResponse | null>(null);

  // UI Navigation & Overlays
  const [tab, setTab] = useState<ActiveTab>('air');
  const [libTab, setLibTab] = useState<'loved' | 'sessions' | 'releases'>('loved');
  const [lovedSearch, setLovedSearch] = useState('');
  const [carMode, setCarMode] = useState(false);
  const [oledDim, setOledDim] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const [showSwitcherModal, setShowSwitcherModal] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [wrongDrawerOpen, setWrongDrawerOpen] = useState(false);
  const [armedAction, setArmedAction] = useState<string | null>(null);

  // Live Radio State
  const [onAir, setOnAir] = useState(false);
  const [paused, setPaused] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [overrideBlockId, setOverrideBlockId] = useState<string | null>(null);
  const [customMood, setCustomMood] = useState<string>('');
  const [customMoodInput, setCustomMoodInput] = useState('');
  const [currentTrack, setCurrentTrack] = useState<RadioTrack | null>(null);
  const [upcoming, setUpcoming] = useState<RadioTrack[]>([]);
  const [speakingHostId, setSpeakingHostId] = useState<string | null>(null);
  const [captions, setCaptions] = useState<DialogueLine[]>([]);
  const [masterVolume, setMasterVolume] = useState(100);
  const [voiceVolume, setVoiceVolume] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('lune_voice_vol'));
      if (Number.isFinite(saved) && saved >= 0 && saved <= 100) return saved;
    } catch {}
    return 65;
  });
  const [trackProgress, setTrackProgress] = useState({ current: 0, duration: 0 });
  const [tapHint, setTapHint] = useState(false);
  const [swappingVersion, setSwappingVersion] = useState(false);
  const [vizBars, setVizBars] = useState<number[]>(() => Array(18).fill(0.16));

  // Call-in & Mic state
  const [callInMode, setCallInMode] = useState<'request' | 'riff'>('request');
  const [callInInput, setCallInInput] = useState('');
  const [micRecording, setMicRecording] = useState(false);
  const stopMicRef = useRef<(() => void) | null>(null);

  // Settings Key Form State
  const [keyDraft, setKeyDraft] = useState({ geminiKey: '', ytKey: '', ytKey2: '', ttsKey: '' });
  const [savingKeys, setSavingKeys] = useState(false);
  const [testingKeys, setTestingKeys] = useState(false);
  const [keyTestResults, setKeyTestResults] = useState<{ ok: boolean; label: string }[]>([]);
  const [importingBackup, setImportingBackup] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [playlistUrlInput, setPlaylistUrlInput] = useState('');
  const [syncingPlaylist, setSyncingPlaylist] = useState(false);
  const [newMemoryInput, setNewMemoryInput] = useState('');
  const preMuteVolRef = useRef<number>(100);

  // Mutable refs for autonomous radio loop
  const stationRef = useRef(station);
  stationRef.current = station;
  const feedbackRef = useRef(feedbackList);
  feedbackRef.current = feedbackList;
  const playHistoryRef = useRef(playHistory);
  playHistoryRef.current = playHistory;
  const briefingRef = useRef(briefing);
  briefingRef.current = briefing;
  const upcomingRef = useRef(upcoming);
  upcomingRef.current = upcoming;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const overrideBlockIdRef = useRef(overrideBlockId);
  overrideBlockIdRef.current = overrideBlockId;
  const customMoodRef = useRef(customMood);
  customMoodRef.current = customMood;
  const masterVolRef = useRef(masterVolume);
  masterVolRef.current = masterVolume;

  const loopTokenRef = useRef(0);
  const onAirRef = useRef(false);
  const pausedRef = useRef(false);
  const cutTalkRef = useRef(false);
  const activeBlockRef = useRef<ShowBlock | null>(null);
  const currentSessionIdRef = useRef<string | null>(null);
  const sessionTracksRef = useRef<BroadcastSessionDoc['tracks']>([]);
  const sessionLogRef = useRef<{ h: string; t: string }[]>([]);
  const sessionCostRef = useRef(0);
  const sessionStartRef = useRef(0);
  const slotCounterRef = useRef(0);
  const lastBreakKindRef = useRef('');
  const needOpenKindRef = useRef<'open' | 'welcome' | 'handoff' | null>('open');
  const handoffFromRef = useRef<ShowBlock | null>(null);
  const topicRef = useRef('');
  const recentLinesRef = useRef<string[]>([]);
  const pendingCallInRef = useRef<{ mode: 'request' | 'riff'; text: string }[]>([]);
  const preppedBreakRef = useRef<PreppedBreak | null>(null);
  const planningPromiseRef = useRef<Promise<RadioTrack[]> | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const saveStationTimerRef = useRef<number | null>(null);

  const showToast = (msg: string, ms = 4200) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), ms);
  };

  // Active show block (scheduled or on-demand override)
  const activeBlock = useMemo(() => {
    const list = station.schedule?.length ? station.schedule : DEFAULT_SCHEDULE;
    if (overrideBlockId) {
      const found = list.find((b) => b.id === overrideBlockId);
      if (found) return found;
    }
    return resolveScheduledBlock(list, new Date());
  }, [station.schedule, overrideBlockId]);

  const hostById = (id?: string | null): HostProfile | undefined =>
    stationRef.current.hosts.find((h) => h.id === id);

  const hostName = (id?: string | null): string => hostById(id)?.name || 'Booth';

  const blockHostIds = (blk: ShowBlock): string[] => {
    const active = stationRef.current.hosts.filter((h) => h.enabled);
    const ids = (blk.hosts || []).filter((id) => active.some((h) => h.id === id));
    return ids.length ? ids : [active[0]?.id || 'jules'];
  };

  /* ---------- Auth & Real-Time Firestore Listeners ---------- */
  useEffect(() => {
    let unsubStation: (() => void) | null = null;
    let unsubFeedback: (() => void) | null = null;
    let unsubHistory: (() => void) | null = null;
    let unsubSessions: (() => void) | null = null;
    let unsubBriefing: (() => void) | null = null;
    let unsubReleases: (() => void) | null = null;

    const cleanupSubs = () => {
      unsubStation?.();
      unsubFeedback?.();
      unsubHistory?.();
      unsubSessions?.();
      unsubBriefing?.();
      unsubReleases?.();
      unsubStation = unsubFeedback = unsubHistory = unsubSessions = unsubBriefing = unsubReleases = null;
    };

    const unsubAuth = onAuthStateChanged(auth, (u) => {
      cleanupSubs();
      setUser(u);
      setAuthReady(true);

      if (!u) {
        setStation(createDefaultStation());
        setFeedbackList([]);
        setPlayHistory([]);
        setSessions([]);
        setBriefing(null);
        setReleases([]);
        setKeyStatus(null);
        return;
      }

      // Fetch server key status
      authedFetch('/api/keys/status')
        .then((st) => setKeyStatus(st))
        .catch((err) => {
          if (err?.status === 403) showToast(err.message, 8000);
        });

      const stationDocRef = doc(db, 'stations', u.uid);
      unsubStation = onSnapshot(
        stationDocRef,
        async (snap) => {
          if (snap.exists()) {
            const data = snap.data() as StationProfile;
            setStation(sanitizeStationPayload(data, u.uid, u.email || ''));
          } else {
            const initial = sanitizeStationPayload(
              createDefaultStation(u.uid, u.email || ''),
              u.uid,
              u.email || ''
            );
            setStation(initial);
            try {
              await setDoc(stationDocRef, initial);
            } catch (err) {
              handleFirestoreError(err, OperationType.CREATE, `stations/${u.uid}`);
            }
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `stations/${u.uid}`)
      );

      unsubFeedback = onSnapshot(
        query(collection(db, 'feedback'), where('ownerId', '==', u.uid), limit(500)),
        (snap) => {
          const docs = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as TrackFeedbackDoc) }))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          setFeedbackList(docs);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'feedback')
      );

      unsubHistory = onSnapshot(
        query(collection(db, 'playHistory'), where('ownerId', '==', u.uid), limit(400)),
        (snap) => {
          const docs = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as PlayRecordDoc) }))
            .sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0));
          setPlayHistory(docs);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'playHistory')
      );

      unsubSessions = onSnapshot(
        query(collection(db, 'sessions'), where('ownerId', '==', u.uid), limit(60)),
        (snap) => {
          const docs = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as BroadcastSessionDoc) }))
            .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
          setSessions(docs);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'sessions')
      );

      const day = localDayStr();
      unsubBriefing = onSnapshot(
        doc(db, 'broadcastCache', `${u.uid}_briefing_${day}`),
        (snap) => {
          if (snap.exists()) setBriefing((snap.data()?.payload as DailyBriefing) || null);
        },
        () => {}
      );

      unsubReleases = onSnapshot(
        doc(db, 'broadcastCache', `${u.uid}_releases_${day}`),
        (snap) => {
          if (snap.exists()) setReleases((snap.data()?.payload?.items as ReleaseItem[]) || []);
        },
        () => {}
      );
    });

    return () => {
      cleanupSubs();
      unsubAuth();
    };
  }, []);

  /* ---------- Persist Station Settings to Firestore ---------- */
  const persistStation = (next: StationProfile, immediate = false) => {
    setStation(next);
    stationRef.current = next;

    const writeNow = async () => {
      try {
        const u = auth.currentUser || (await ensureSignedIn());
        const clean = sanitizeStationPayload(next, u.uid, u.email || '');
        await setDoc(doc(db, 'stations', u.uid), clean);
      } catch (err: any) {
        if (/popup|unauthorized-domain/i.test(String(err?.code || err?.message))) {
          setShowOpenInBrowser(true);
        } else if (auth.currentUser) {
          handleFirestoreError(err, OperationType.WRITE, `stations/${auth.currentUser.uid}`);
        }
      }
    };

    if (saveStationTimerRef.current) window.clearTimeout(saveStationTimerRef.current);
    if (immediate) writeNow();
    else saveStationTimerRef.current = window.setTimeout(writeNow, 450);
  };

  /* ---------- YouTube & Lock-Screen MediaSession Wiring ---------- */
  useEffect(() => {
    studioAudio.setVoiceVolume(voiceVolume);
    ytDeck.onTapHintChange = (v) => setTapHint(v);
    ytDeck.onExternalPauseChange = (extPaused) => {
      if (!onAirRef.current) return;
      if (extPaused && !pausedRef.current) {
        pauseStation();
      } else if (!extPaused && pausedRef.current) {
        resumeStation();
      }
    };

    studioAudio.initMediaSessionHandlers({
      onPlay: () => {
        if (!onAirRef.current) tuneIn();
        else resumeStation();
      },
      onPause: () => pauseStation(),
      onToggleFromPauseEvent: () => {
        if (onAirRef.current && pausedRef.current) resumeStation();
        else pauseStation();
      },
      onSkip: () => skipCurrent(),
    });
  }, []);

  // Desktop / Mac keyboard shortcuts (ignored while typing in form fields)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase() || '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return;

      const k = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        if (!onAirRef.current) tuneIn();
        else if (pausedRef.current) resumeStation();
        else pauseStation();
      } else if (k === 'n' || e.key === 'ArrowRight') {
        if (onAirRef.current) {
          e.preventDefault();
          skipCurrent();
        }
      } else if (k === 'l') {
        if (currentTrackRef.current) {
          e.preventDefault();
          toggleVerdict(currentTrackRef.current, 'love');
        }
      } else if (k === 'm') {
        e.preventDefault();
        if (masterVolRef.current > 0) {
          preMuteVolRef.current = masterVolRef.current;
          setMasterVolume(0);
          masterVolRef.current = 0;
          ytDeck.fadeTo(0, 140);
          showToast('Music muted (press M to unmute)');
        } else {
          const restore = preMuteVolRef.current > 0 ? preMuteVolRef.current : 100;
          setMasterVolume(restore);
          masterVolRef.current = restore;
          ytDeck.fadeTo(restore, 220);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const delta = e.key === 'ArrowUp' ? 5 : -5;
        const next = Math.max(0, Math.min(100, masterVolRef.current + delta));
        setMasterVolume(next);
        masterVolRef.current = next;
        ytDeck.setVolume(next);
      } else if (k === 'v') {
        e.preventDefault();
        setShowVideo((v) => !v);
      } else if (k === 'c') {
        e.preventDefault();
        setTab('air');
        window.setTimeout(() => {
          document.getElementById('callin-input')?.focus();
        }, 50);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Keep Android Lock-Screen MediaSession synced
  useEffect(() => {
    studioAudio.updateMediaSession({
      stationOn: onAir,
      paused,
      stationName: station.stationName,
      track: currentTrack,
      block: activeBlock,
      speakingHostName: speakingHostId ? hostName(speakingHostId) : '',
    });
  }, [onAir, paused, station.stationName, currentTrack, activeBlock, speakingHostId]);

  // Live Visualizer & Progress Loop
  useEffect(() => {
    if (!onAir || paused) {
      setVizBars(Array(18).fill(0.14));
      return;
    }
    let phase = 0;
    const iv = window.setInterval(() => {
      phase += 0.38;
      const voiceLevels = studioAudio.getVoiceLevels(18);
      if (voiceLevels) {
        setVizBars(voiceLevels.map((v) => Math.max(0.14, v)));
      } else if (currentTrackRef.current) {
        setVizBars(
          Array.from({ length: 18 }, (_, i) => {
            const wave =
              0.38 +
              0.28 * Math.sin(phase + i * 0.55) +
              0.18 * Math.cos(phase * 1.7 - i * 0.9);
            return Math.max(0.15, Math.min(0.95, wave));
          })
        );
      } else {
        setVizBars(Array.from({ length: 18 }, (_, i) => 0.16 + 0.08 * Math.sin(phase + i)));
      }

      const tm = ytDeck.getTimes();
      if (tm) setTrackProgress({ current: tm.current, duration: tm.duration });
    }, 140);
    return () => window.clearInterval(iv);
  }, [onAir, paused]);

  /* ---------- Sign-In Helper with Popup Guard ---------- */
  const handleSignInClick = async () => {
    try {
      await ensureSignedIn();
    } catch (err: any) {
      const code = String(err?.code || '');
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setShowOpenInBrowser(true);
      }
      showToast('Sign in with Google to unlock your synced station.');
    }
  };

  /* ---------- Background Briefing, New Releases & Weekly Host Growth ---------- */
  const triggerDailyIntelligence = async () => {
    const st = stationRef.current;
    if (st.briefingOn && (!briefingRef.current || briefingRef.current.date !== localDayStr())) {
      authedFetch('/api/radio/briefing', {
        method: 'POST',
        body: JSON.stringify({ station: st }),
      })
        .then((r) => {
          if (r.briefing) setBriefing(r.briefing);
        })
        .catch(() => {});
    }

    if (st.releasesOn && !releases.length) {
      const lovedArtists = [
        ...new Set(
          feedbackRef.current
            .filter((f) => f.verdict === 'love' || f.verdict === 'more')
            .map((f) => f.artist)
        ),
      ];
      authedFetch('/api/radio/releases', {
        method: 'POST',
        body: JSON.stringify({ station: st, lovedArtists }),
      })
        .then((r) => {
          if (r.releases?.items) setReleases(r.releases.items);
        })
        .catch(() => {});
    }

    // Check if any host is due for weekly taste evolution
    if (st.hostsGrow) {
      const weekMs = 7 * 86400 * 1000;
      const dueHost = st.hosts.find(
        (h) => h.enabled && (!h.latelyAt || Date.now() - h.latelyAt > weekMs)
      );
      const myPlays = playHistoryRef.current.filter((p) => p.pickedBy === dueHost?.id);
      if (dueHost && myPlays.length >= 8) {
        authedFetch('/api/radio/grow-host', {
          method: 'POST',
          body: JSON.stringify({
            station: st,
            host: dueHost,
            recentPicks: myPlays.slice(0, 20).map((p) => `${p.title} by ${p.artist}`),
            recentLoved: feedbackRef.current
              .filter((f) => f.verdict === 'love')
              .slice(0, 12)
              .map((f) => `${f.artist} - ${f.title}`),
          }),
        })
          .then((res) => {
            if (res.lately) {
              const nextHosts = stationRef.current.hosts.map((h) =>
                h.id === dueHost.id
                  ? { ...h, lately: res.lately, latelyChange: res.change, latelyAt: Date.now() }
                  : h
              );
              persistStation({ ...stationRef.current, hosts: nextHosts }, true);
              showToast(`${dueHost.name}'s taste evolved this week: ${res.change || 'updated'}`);
            }
          })
          .catch(() => {});
      }
    }
  };

  /* ---------- Voice Line Pre-Synthesis & Playback ---------- */
  const prepareLineAudio = (line: DialogueLine): DialogueLine => {
    if (line.audioPromise) return line;
    const mode = stationRef.current.voiceMode;
    if (mode === 'off' || mode === 'browser') return line;
    const h = hostById(line.host);
    line.audioPromise = authedFetch('/api/radio/tts', {
      method: 'POST',
      body: JSON.stringify({
        text: line.speak || line.say,
        voice: h?.gvoice || 'Algieba',
        style: h?.delivery || '',
        rate: h?.grate || 1,
        engine: mode === 'chirp' ? 'chirp' : 'expressive',
      }),
    })
      .then((res) => studioAudio.decodeBase64Clip(res.audioBase64, res.mimeType))
      .catch(() => null);
    return line;
  };

  const speakLineOnAir = async (line: DialogueLine, token: number) => {
    if (!onAirRef.current || loopTokenRef.current !== token || cutTalkRef.current) return;
    setSpeakingHostId(line.host);
    setCaptions((prev) => [...prev.slice(-2), line]);
    recentLinesRef.current = [...recentLinesRef.current.slice(-7), `${hostName(line.host)}: ${line.say}`];
    if (!line.canned) {
      sessionLogRef.current.push({ h: line.host, t: line.say });
    }

    const mode = stationRef.current.voiceMode;
    if (mode === 'off') {
      await studioAudio.waitCaptionOnly(line.say);
      return;
    }

    const wc = String(line.say || '').split(/\s+/).filter(Boolean).length;
    const hardDeadlineMs = Math.min(35_000, Math.max(12_000, wc * 750 + 8000));
    let timeoutId: number | null = null;

    const runSpeak = async () => {
      studioAudio.recoverAudioIfNeeded();
      if (mode === 'expressive' || mode === 'chirp') {
        if (!line.audioPromise) prepareLineAudio(line);
        const clip: AudioClip | null = line.audioPromise
          ? await Promise.race([
              line.audioPromise,
              new Promise<null>((r) => setTimeout(() => r(null), 9500)),
            ])
          : null;
        if (clip && (await studioAudio.playClip(clip))) {
          return;
        }
      }

      const h = hostById(line.host);
      const idx = Math.max(
        0,
        stationRef.current.hosts.findIndex((x) => x.id === line.host)
      );
      await studioAudio.speakBrowser(line.say, h, idx);
    };

    try {
      await Promise.race([
        runSpeak(),
        new Promise<void>((resolve) => {
          timeoutId = window.setTimeout(() => {
            studioAudio.stopVoice();
            resolve();
          }, hardDeadlineMs);
        }),
      ]);
    } finally {
      if (timeoutId) window.clearTimeout(timeoutId);
    }
  };

  /* ---------- Artist Load & Song Planning ---------- */
  const computeVarietyContext = () => {
    const st = stationRef.current;
    const windowMs = (Number(st.artistHours) || 1) * 3600 * 1000;
    const since = Date.now() - windowMs;
    const counts = new Map<string, number>();
    const names = new Map<string, string>();

    for (const p of playHistoryRef.current.slice(0, 120)) {
      const ma = mainArtist(p.artist);
      if (!names.has(ma)) names.set(ma, p.artist);
      if (p.playedAt >= since) counts.set(ma, (counts.get(ma) || 0) + 1);
    }
    for (const q of upcomingRef.current) {
      const ma = mainArtist(q.artist);
      if (!names.has(ma)) names.set(ma, q.artist);
      counts.set(ma, (counts.get(ma) || 0) + 1);
    }

    const max = Number(st.artistMax) || 2;
    const heavyArtists = [...counts.keys()]
      .filter((a) => (counts.get(a) || 0) >= max)
      .map((a) => names.get(a) || a);

    // Weekly heavy check
    const weekSince = Date.now() - 7 * 86400 * 1000;
    const weekCounts = new Map<string, number>();
    for (const p of playHistoryRef.current) {
      if (p.playedAt < weekSince) continue;
      const ma = mainArtist(p.artist);
      weekCounts.set(ma, (weekCounts.get(ma) || 0) + 1);
    }
    const weekHeavy = [...weekCounts.keys()]
      .filter((a) => (weekCounts.get(a) || 0) >= 8)
      .map((a) => names.get(a) || a);

    return {
      clockText: new Date().toLocaleString('en-US', {
        weekday: 'long',
        hour: 'numeric',
        minute: '2-digit',
      }),
      heavyArtists,
      weekHeavy,
      loved: feedbackRef.current.filter((f) => f.verdict === 'love').slice(0, 25).map((f) => `${f.artist} - ${f.title}`),
      more: feedbackRef.current.filter((f) => f.verdict === 'more').slice(0, 15).map((f) => `${f.artist} - ${f.title}`),
      skipped: feedbackRef.current.filter((f) => f.verdict === 'skip').slice(0, 35).map((f) => `${f.artist} - ${f.title}`),
      recentPlayed: playHistoryRef.current.slice(0, 70).map((p) => `${p.artist} - ${p.title}`),
      afterQueue: upcomingRef.current.map((t) => `${t.artist} - ${t.title}`),
    };
  };

  const planMoreSongs = async (blk: ShowBlock, count = 4, requestText = ''): Promise<RadioTrack[]> => {
    if (planningPromiseRef.current && !requestText) return planningPromiseRef.current;

    const task = (async () => {
      const st = stationRef.current;
      const res = await authedFetch('/api/radio/plan', {
        method: 'POST',
        body: JSON.stringify({
          station: st,
          block: blk,
          count,
          context: computeVarietyContext(),
          requestText,
          customMood: customMoodRef.current,
        }),
      });

      if (res.ytQuota) {
        setKeyStatus((prev) => (prev ? { ...prev, ytQuota: res.ytQuota } : prev));
      }
      sessionCostRef.current += Number(res.cost || 0);
      if (res.topic && !topicRef.current) topicRef.current = res.topic;

      const fbMap = new Map(feedbackRef.current.map((f) => [f.trackKey, f.verdict]));
      const fbCoreSkipSet = new Set(
        feedbackRef.current
          .filter((f) => f.verdict === 'skip')
          .map((f) => coreTrackKey(f))
      );
      const existingKeys = new Set([
        ...upcomingRef.current.map((t) => coreTrackKey(t)),
        ...(currentTrackRef.current ? [coreTrackKey(currentTrackRef.current)] : []),
      ]);
      const recentSet = new Set([
        ...playHistoryRef.current.slice(0, 80).map((p) => coreTrackKey(p)),
        ...sessionTracksRef.current.map((p) => coreTrackKey(p)),
      ]);

      const built: RadioTrack[] = [];
      (res.tracks || []).forEach((raw: any, i: number) => {
        const tk = trackKey(raw);
        const ck = coreTrackKey(raw);
        const isReq = Boolean(requestText && i === 0);
        if (!isReq) {
          if (existingKeys.has(ck) || recentSet.has(ck)) return;
          if (fbMap.get(tk) === 'skip' || fbCoreSkipSet.has(ck)) return;
          if (isTrackBlocked(raw, st.blockedArtists)) return;
        }
        existingKeys.add(ck);
        const existingVerdict = fbMap.get(tk);
        built.push({
          id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          artist: raw.artist,
          title: raw.title,
          album: raw.album || '',
          year: raw.year || '',
          albumArt: raw.albumArt || '',
          durationSec: raw.durationSec || 0,
          explicit: raw.explicit,
          metadataVerified: raw.metadataVerified,
          tag: raw.tag || 'new',
          why: raw.why || '',
          pickedBy: raw.pickedBy || blockHostIds(blk)[0],
          request: raw.request || null,
          verdict: existingVerdict === 'love' || existingVerdict === 'more' ? existingVerdict : null,
          status: 'queued',
        });
      });

      if (!requestText && built.length) {
        setUpcoming((prev) => {
          const next = [...prev, ...built];
          upcomingRef.current = next;
          return next;
        });
      }
      return built;
    })();

    if (!requestText) {
      planningPromiseRef.current = task.finally(() => {
        planningPromiseRef.current = null;
      });
    }
    return task;
  };

  const resolveTrackVideos = async (track: RadioTrack): Promise<boolean> => {
    if (track.videoIds && track.videoIds.length > 0) return true;
    const res = await authedFetch('/api/radio/resolve', {
      method: 'POST',
      body: JSON.stringify({
        artist: track.artist,
        title: track.title,
        preferExplicit: stationRef.current.preferExplicit,
      }),
    });
    if (res.ytQuota) {
      setKeyStatus((prev) => (prev ? { ...prev, ytQuota: res.ytQuota } : prev));
    }
    if (res.meta?.albumArt && !track.albumArt) track.albumArt = res.meta.albumArt;
    if (res.meta?.album && !track.album) track.album = res.meta.album;
    if (res.meta?.year && !track.year) track.year = res.meta.year;

    if (Array.isArray(res.videoIds) && res.videoIds.length > 0) {
      track.videoIds = res.videoIds;
      track.vi = 0;
      return true;
    }
    track.status = 'missing';
    return false;
  };

  /* ---------- Break Builder (Pre-Buffers Text + Audio Ahead of Track End) ---------- */
  const chooseBreakSetup = (blk: ShowBlock, nextTrack: RadioTrack) => {
    const booth = blockHostIds(blk);
    const solo = booth.length < 2;
    const talk = blk.talk || 'balanced';

    // Check if listener sent a live "riff" call-in
    const riffIdx = pendingCallInRef.current.findIndex((c) => c.mode === 'riff');
    if (riffIdx >= 0) {
      const item = pendingCallInRef.current.splice(riffIdx, 1)[0];
      return {
        kind: 'callin',
        castIds: booth.slice(0, 2),
        turnCount: solo ? 1 : 2,
        callInText: item.text,
      };
    }

    if (needOpenKindRef.current) {
      const k = needOpenKindRef.current;
      return {
        kind: k,
        castIds:
          k === 'handoff' && handoffFromRef.current
            ? [...new Set([blockHostIds(handoffFromRef.current)[0], ...booth.slice(0, 2)])]
            : booth.slice(0, 3),
        turnCount: solo ? 1 : k === 'welcome' ? 2 : 3,
        callInText: '',
      };
    }

    if (
      stationRef.current.briefingOn &&
      briefingRef.current &&
      briefingRef.current.date === localDayStr() &&
      !briefingRef.current.aired &&
      slotCounterRef.current >= 1
    ) {
      const reader = briefingRef.current.host || stationRef.current.newsHost || booth[0];
      const reactor = booth.find((id) => id !== reader) || reader;
      return { kind: 'news', castIds: [reader, reactor], turnCount: 1, callInText: '' };
    }

    if (nextTrack.request) {
      return {
        kind: 'request',
        castIds: [nextTrack.pickedBy || booth[0]],
        turnCount: 1,
        callInText: nextTrack.request,
      };
    }

    const topicEvery = talk === 'chatty' ? 4 : talk === 'balanced' ? 6 : 0;
    if (topicEvery && topicRef.current && !solo && slotCounterRef.current >= 2 && slotCounterRef.current % topicEvery === 0) {
      return { kind: 'topic', castIds: booth.slice(0, 3), turnCount: 3, callInText: '' };
    }

    if (talk === 'light' && lastBreakKindRef.current !== 'segue' && slotCounterRef.current >= 1 && Math.random() < 0.42) {
      return { kind: 'segue', castIds: [booth[0]], turnCount: 1, callInText: '' };
    }

    if (!solo && (talk === 'chatty' || Math.random() < 0.45)) {
      const prevPicker = currentTrackRef.current?.pickedBy || booth[0];
      const second = nextTrack.pickedBy && nextTrack.pickedBy !== prevPicker ? nextTrack.pickedBy : booth.find((x) => x !== prevPicker) || booth[0];
      return { kind: 'banter', castIds: [prevPicker, second], turnCount: 2, callInText: '' };
    }

    return { kind: 'intro', castIds: [nextTrack.pickedBy || booth[0]], turnCount: 1, callInText: '' };
  };

  const startBreakPrep = (blk: ShowBlock, nextTrack: RadioTrack, prevTrack: RadioTrack | null): PreppedBreak => {
    if (preppedBreakRef.current) preppedBreakRef.current.dead = true;
    const setup = chooseBreakSetup(blk, nextTrack);

    const prep: PreppedBreak = {
      forTrackId: nextTrack.id,
      forBlockId: blk.id,
      kind: setup.kind,
      lines: [],
      readyPromise: Promise.resolve([]),
    };

    prep.readyPromise = (async () => {
      if (setup.kind === 'segue') {
        const line = prepareLineAudio({
          host: setup.castIds[0],
          say: `${stationRef.current.stationName}, ${stationRef.current.freq} FM. Here's ${nextTrack.title} from ${nextTrack.artist}.`,
          canned: true,
          final: true,
          over: true,
        });
        prep.lines = [line];
        return prep.lines;
      }

      try {
        const res = await authedFetch('/api/radio/break', {
          method: 'POST',
          body: JSON.stringify({
            station: stationRef.current,
            block: blk,
            fromBlock: handoffFromRef.current,
            kind: setup.kind,
            castIds: setup.castIds,
            turnCount: setup.turnCount,
            prevTrack,
            nextTrack,
            topic: topicRef.current,
            callInText: setup.callInText,
            briefing: briefingRef.current,
            recentLines: recentLinesRef.current,
            clockText: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
          }),
        });
        sessionCostRef.current += Number(res.cost || 0);
        if (res.requestTake && nextTrack) {
          nextTrack.requestTake = res.requestTake;
          if (currentTrackRef.current?.id === nextTrack.id) {
            setCurrentTrack({ ...nextTrack });
          }
        }
        // Persist organic host rivalry/reaction notes & listener memory automatically
        const hostNotes: { hostId: string; note: string }[] = Array.isArray(res.requestTake?.hostNotes)
          ? res.requestTake.hostNotes
          : [];
        const memNote = typeof res.memoryNote === 'string' ? res.memoryNote.trim() : '';
        if (hostNotes.length || memNote) {
          const cur = stationRef.current;
          let changed = false;
          let nextHosts = cur.hosts;
          if (hostNotes.length) {
            nextHosts = cur.hosts.map((h) => {
              const matched = hostNotes.filter((n) => n.hostId === h.id && n.note);
              if (!matched.length) return h;
              const existing = Array.isArray(h.notebook) ? h.notebook : [];
              const merged = [...existing];
              for (const m of matched) {
                if (!merged.some((x) => norm(x) === norm(m.note))) {
                  merged.unshift(m.note);
                  changed = true;
                }
              }
              return { ...h, notebook: merged.slice(0, 10) };
            });
          }
          let nextMemory = Array.isArray(cur.listenerMemory) ? cur.listenerMemory : [];
          if (memNote && !nextMemory.some((x) => norm(x) === norm(memNote))) {
            nextMemory = [memNote, ...nextMemory].slice(0, 30);
            changed = true;
          }
          if (changed) {
            persistStation({ ...cur, hosts: nextHosts, listenerMemory: nextMemory }, true);
          }
        }
        const lines: DialogueLine[] = (res.lines || []).map((l: DialogueLine) => prepareLineAudio(l));
        prep.lines = lines;
        return lines;
      } catch {
        const fallback = prepareLineAudio({
          host: setup.castIds[0],
          say: `Here's ${nextTrack.title} from ${nextTrack.artist}.`,
          final: true,
          over: true,
        });
        prep.lines = [fallback];
        return prep.lines;
      }
    })();

    preppedBreakRef.current = prep;
    return prep;
  };

  /* ---------- Persist Session & Play History Records to Firestore ---------- */
  const savePlayToFirestore = async (track: RadioTrack, blk: ShowBlock) => {
    const u = auth.currentUser;
    if (!u) return;
    const vid = track.videoIds?.[track.vi || 0] || '';
    const tk = trackKey(track) || 'unknown|track';
    const nowTs = Date.now();
    const playId = `${u.uid}_${nowTs}_${safeDocKey(tk).slice(0, 32)}`;
    const record: PlayRecordDoc = {
      ownerId: u.uid,
      trackKey: tk.slice(0, 300),
      artist: (track.artist || 'Unknown Artist').trim().slice(0, 200) || 'Unknown Artist',
      title: (track.title || 'Untitled').trim().slice(0, 240) || 'Untitled',
      videoId: vid.slice(0, 32),
      albumArt: (track.albumArt || '').slice(0, 600),
      showId: (blk.id || 'show').trim().slice(0, 80) || 'show',
      showName: (blk.name || 'Lune FM').trim().slice(0, 120) || 'Lune FM',
      pickedBy: (track.pickedBy || 'jules').trim().slice(0, 64) || 'jules',
      tag: (track.tag || 'new').trim().slice(0, 32) || 'new',
      playedAt: nowTs,
    };
    try {
      await setDoc(doc(db, 'playHistory', playId), record);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `playHistory/${playId}`);
    }
  };

  const syncCurrentSessionToFirestore = async (blk: ShowBlock, markNotebooked = false) => {
    const u = auth.currentUser;
    if (!u || !currentSessionIdRef.current) return;
    const nowTs = Date.now();
    const startedVal = Math.max(0, Math.floor(sessionStartRef.current || nowTs));
    if (!currentSessionIdRef.current.startsWith(`${u.uid}_`)) {
      currentSessionIdRef.current = `${u.uid}_sess_${startedVal}`;
    }
    const docData: BroadcastSessionDoc = {
      ownerId: u.uid,
      showId: (blk.id || 'show').trim().slice(0, 80) || 'show',
      showName: (blk.name || 'Lune FM').trim().slice(0, 120) || 'Lune FM',
      date: localDayStr(),
      startedAt: startedVal,
      lastAt: Math.max(nowTs, startedVal),
      notebooked: markNotebooked,
      cost: Math.min(9999, Math.max(0, Number(sessionCostRef.current || 0))),
      tracks: sessionTracksRef.current.slice(-150),
      log: sessionLogRef.current.slice(-250),
    };
    try {
      await setDoc(doc(db, 'sessions', currentSessionIdRef.current), docData);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `sessions/${currentSessionIdRef.current}`);
    }
  };

  const finalizeSessionNotebooks = async (blk: ShowBlock) => {
    if (sessionLogRef.current.length < 3 || !currentSessionIdRef.current) return;
    const snapSession = {
      showName: blk.name,
      tracks: sessionTracksRef.current.slice(),
      log: sessionLogRef.current.slice(),
    };
    await syncCurrentSessionToFirestore(blk, true);
    authedFetch('/api/radio/notebooks', {
      method: 'POST',
      body: JSON.stringify({ station: stationRef.current, session: snapSession }),
    })
      .then((res) => {
        if (Array.isArray(res.updatedHosts) && res.updatedHosts.length) {
          const map = new Map<string, string[]>(res.updatedHosts.map((u: any) => [u.id, u.notebook]));
          const nextHosts = stationRef.current.hosts.map((h) =>
            map.has(h.id) ? { ...h, notebook: map.get(h.id)! } : h
          );
          persistStation({ ...stationRef.current, hosts: nextHosts }, true);
        }
      })
      .catch(() => {});
  };

  /* ---------- Main Autonomous Radio Broadcast Loop ---------- */
  const runRadioLoop = async (token: number) => {
    let lastPlayedTrack: RadioTrack | null = null;

    while (onAirRef.current && loopTokenRef.current === token) {
      // Determine current show block (respecting on-demand override if set)
      const list = stationRef.current.schedule?.length ? stationRef.current.schedule : DEFAULT_SCHEDULE;
      const targetBlock = overrideBlockIdRef.current
        ? list.find((b) => b.id === overrideBlockIdRef.current) || resolveScheduledBlock(list, new Date())
        : resolveScheduledBlock(list, new Date(Date.now() + 60_000));

      if (!activeBlockRef.current || activeBlockRef.current.id !== targetBlock.id) {
        if (activeBlockRef.current) {
          handoffFromRef.current = activeBlockRef.current;
          needOpenKindRef.current = 'handoff';
          finalizeSessionNotebooks(activeBlockRef.current);
        }
        activeBlockRef.current = targetBlock;
        slotCounterRef.current = 0;
        sessionStartRef.current = Date.now();
        currentSessionIdRef.current = `${auth.currentUser?.uid || 'u'}_sess_${sessionStartRef.current}`;
        sessionTracksRef.current = [];
        sessionLogRef.current = [];
        sessionCostRef.current = 0;
      }

      const blk = activeBlockRef.current;

      // Top up queue if empty
      if (upcomingRef.current.length === 0) {
        setStatusLabel('Curating next set...');
        try {
          await planMoreSongs(blk, 4);
        } catch (err: any) {
          if (loopTokenRef.current !== token) return;
          if (err?.fatal) {
            haltStation(err.message);
            return;
          }
          showToast(err?.message || 'Song picker retrying...');
          await new Promise((r) => setTimeout(r, 2800));
          continue;
        }
        setStatusLabel('');
        if (upcomingRef.current.length === 0) {
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
      }

      const nextTrack = upcomingRef.current[0];

      // Resolve YouTube video IDs
      setStatusLabel(nextTrack.videoIds?.length ? '' : 'Cueing record...');
      let resolved = false;
      try {
        resolved = await resolveTrackVideos(nextTrack);
      } catch (err: any) {
        if (loopTokenRef.current !== token) return;
        haltStation(err?.message || 'YouTube lookup error.');
        return;
      }
      setStatusLabel('');
      if (!onAirRef.current || loopTokenRef.current !== token) return;

      if (!resolved) {
        setUpcoming((prev) => {
          const filtered = prev.filter((x) => x.id !== nextTrack.id);
          upcomingRef.current = filtered;
          return filtered;
        });
        continue;
      }

      // Use pre-buffered break or build one now
      let prep = preppedBreakRef.current;
      if (
        !prep ||
        prep.dead ||
        prep.forTrackId !== nextTrack.id ||
        prep.forBlockId !== blk.id ||
        pendingCallInRef.current.some((c) => c.mode === 'riff')
      ) {
        prep = startBreakPrep(blk, nextTrack, lastPlayedTrack);
      }

      setStatusLabel('Booth going live...');
      const breakLines = await Promise.race([
        prep.readyPromise,
        new Promise<DialogueLine[]>((r) => setTimeout(() => r(prep?.lines || []), 11_000)),
      ]);
      setStatusLabel('');
      if (!onAirRef.current || loopTokenRef.current !== token) return;
      if (preppedBreakRef.current === prep) preppedBreakRef.current = null;

      // Mark consumed flags
      if (['open', 'welcome', 'handoff'].includes(prep.kind)) {
        needOpenKindRef.current = null;
        handoffFromRef.current = null;
      }
      if (prep.kind === 'news' && briefingRef.current) {
        briefingRef.current = { ...briefingRef.current, aired: true };
        setBriefing(briefingRef.current);
        authedFetch('/api/radio/briefing/aired', { method: 'POST' }).catch(() => {});
      }
      if (prep.kind === 'topic') topicRef.current = '';
      lastBreakKindRef.current = prep.kind;

      if (['open', 'handoff', 'news', 'callin'].includes(prep.kind)) {
        await studioAudio.playSting();
      }
      if (!onAirRef.current || loopTokenRef.current !== token) return;

      // Speak dry lines before track starts, saving the final intro line to duck over the song's intro
      cutTalkRef.current = false;
      setCaptions([]);
      const dryLines = breakLines.filter((l) => !(l.final && l.over));
      const overLines = breakLines.filter((l) => l.final && l.over);

      for (const line of dryLines) {
        if (!onAirRef.current || loopTokenRef.current !== token || cutTalkRef.current) break;
        await speakLineOnAir(line, token);
      }
      setSpeakingHostId(null);
      if (!onAirRef.current || loopTokenRef.current !== token) return;

      // Pop track from upcoming queue and play it!
      setUpcoming((prev) => {
        const rest = prev.filter((x) => x.id !== nextTrack.id);
        upcomingRef.current = rest;
        return rest;
      });

      await playSingleTrack(nextTrack, overLines, blk, token);
      if (!onAirRef.current || loopTokenRef.current !== token) return;
      if (nextTrack.status === 'played') lastPlayedTrack = nextTrack;
    }
  };

  const playSingleTrack = async (
    track: RadioTrack,
    overLines: DialogueLine[],
    blk: ShowBlock,
    token: number
  ) => {
    try {
      await ytDeck.ensurePlayer('yt-player-mount');
    } catch {
      haltStation("Couldn't load the YouTube player. Check your connection and tap Tune In.");
      return;
    }
    if (!onAirRef.current || loopTokenRef.current !== token) return;

    track.status = 'playing';
    track.playedAt = Date.now();
    setCurrentTrack({ ...track });
    currentTrackRef.current = track;
    setWrongDrawerOpen(false);
    slotCounterRef.current += 1;

    // Record in history & session
    savePlayToFirestore(track, blk);
    sessionTracksRef.current.push({
      artist: track.artist,
      title: track.title,
      tag: track.tag,
      pickedBy: track.pickedBy,
      verdict: track.verdict || null,
      videoId: track.videoIds?.[track.vi || 0] || '',
      albumArt: track.albumArt || '',
      request: track.request || null,
    });
    syncCurrentSessionToFirestore(blk, false);

    let overSpoken = overLines.length === 0;
    let vids = track.videoIds || [];

    for (let idx = track.vi || 0; idx < vids.length; idx++) {
      track.vi = idx;
      const startVol = overSpoken ? masterVolRef.current : Math.min(masterVolRef.current, DUCK_VOLUME);
      const swapAt = (track as any)._swapAt || 0;
      (track as any)._swapAt = 0;

      const pv = ytDeck.playVideo(vids[idx], startVol, swapAt);

      if (!overSpoken) {
        overSpoken = true;
        await Promise.race([pv.started, new Promise((r) => setTimeout(r, 4500))]);
        if (onAirRef.current && loopTokenRef.current === token && ytDeck.pending === pv) {
          for (const line of overLines) {
            if (!onAirRef.current || loopTokenRef.current !== token || cutTalkRef.current || pausedRef.current) break;
            await speakLineOnAir(line, token);
          }
          setSpeakingHostId(null);
          if (ytDeck.pending === pv && !pv.fading) {
            ytDeck.fadeTo(masterVolRef.current, 1600);
          }
        }
      }

      // Background sanity check + pre-buffer next track & break for zero dead air on locked Android!
      let fadedOut = false;
      const pollId = window.setInterval(() => {
        if (!onAirRef.current || loopTokenRef.current !== token || ytDeck.pending !== pv) {
          window.clearInterval(pollId);
          return;
        }
        if (pausedRef.current) return;

        const tm = ytDeck.getTimes();
        if (!tm || tm.duration < 20) return;

        // Keep queue topped up
        if (upcomingRef.current.length <= 2 && !planningPromiseRef.current) {
          planMoreSongs(blk, 4).catch(() => {});
        }

        // Pre-resolve next song's YouTube video early
        const nxt = upcomingRef.current[0];
        if (nxt && !nxt.videoIds && !(nxt as any)._resolving) {
          (nxt as any)._resolving = true;
          resolveTrackVideos(nxt)
            .then((ok) => {
              (nxt as any)._resolving = false;
              if (!ok) {
                setUpcoming((prev) => {
                  const f = prev.filter((x) => x.id !== nxt.id);
                  upcomingRef.current = f;
                  return f;
                });
              }
            })
            .catch(() => {
              (nxt as any)._resolving = false;
            });
        }

        // Halfway through (or < 75s left): pre-write & pre-synthesize the next break audio!
        if ((tm.current > Math.min(tm.duration * 0.45, 70) || tm.left < 75) && nxt) {
          if (!preppedBreakRef.current || preppedBreakRef.current.forTrackId !== nxt.id) {
            startBreakPrep(blk, nxt, track);
          }
        }

        // Smooth 4s fade-out at track end
        if (!fadedOut && tm.left <= CROSSFADE_SEC) {
          fadedOut = true;
          pv.fading = true;
          ytDeck.fadeTo(0, Math.max(300, (tm.left - 0.35) * 1000)).then(() => {
            if (ytDeck.pending === pv) {
              ytDeck.pause();
              pv.finish('ended');
            }
          });
        }
      }, 1000);

      // Verify loaded YouTube metadata once started
      pv.started.then((ok) => {
        if (!ok || ytDeck.pending !== pv) return;
        const mismatch = ytDeck.verifyLoadedVideo(track);
        if (mismatch) {
          ytDeck.pause();
          pv.finish('error');
        }
      });

      const outcome = await pv.done;
      window.clearInterval(pollId);

      if (!onAirRef.current || loopTokenRef.current !== token) return;
      if (outcome === 'swap') {
        // Re-read updated videoIds on track so we actually play the swapped upload
        vids = track.videoIds || [];
        idx = (track.vi || 0) - 1;
        continue;
      }
      if (outcome === 'error') {
        if (pv.didPlay && Date.now() - pv.loadedAt > 8000) {
          track.status = 'played';
          break;
        }
        continue;
      }
      if (outcome === 'aborted') track.cut = true;
      track.status = 'played';
      break;
    }

    if (track.status === 'playing') {
      track.status = 'missing';
      showToast(`"${track.title}" couldn't play in the embedded deck, moving on.`);
    }

    setCurrentTrack(null);
    currentTrackRef.current = null;
    setTrackProgress({ current: 0, duration: 0 });
  };

  /* ---------- Transport Actions ---------- */
  const tuneIn = async () => {
    // Unlock audio synchronously in user gesture BEFORE any await so Android Chrome grants background audio!
    studioAudio.unlock();
    ytDeck.ensurePlayer('yt-player-mount').catch(() => {});

    let currentUser = auth.currentUser;
    if (!currentUser) {
      try {
        currentUser = await ensureSignedIn();
      } catch (err: any) {
        if (/popup|unauthorized-domain/i.test(String(err?.code || ''))) {
          setShowOpenInBrowser(true);
        }
        showToast('Sign in with Google first to tune into your station.');
        return;
      }
    }

    let ks = keyStatus;
    if (!ks) {
      try {
        ks = await authedFetch('/api/keys/status');
        setKeyStatus(ks);
      } catch (err: any) {
        showToast(err?.message || 'Could not verify station keys.');
        return;
      }
    }

    if (!ks?.hasGemini || !ks?.hasYt) {
      showToast('Add your Gemini and YouTube API keys in Settings to go on air.');
      setTab('settings');
      return;
    }

    if (onAirRef.current && pausedRef.current) {
      resumeStation();
      return;
    }
    if (onAirRef.current) return;

    onAirRef.current = true;
    pausedRef.current = false;
    setOnAir(true);
    setPaused(false);
    needOpenKindRef.current = 'open';
    studioAudio.setKeepAlive(true, false);
    studioAudio.setScreenWakeLock(true);

    triggerDailyIntelligence();

    const nextToken = ++loopTokenRef.current;
    runRadioLoop(nextToken);
  };

  const pauseStation = () => {
    if (!onAirRef.current || pausedRef.current) return;
    pausedRef.current = true;
    setPaused(true);
    cutTalkRef.current = true;
    studioAudio.stopVoice();
    setSpeakingHostId(null);
    if (currentTrackRef.current && ytDeck.pending) {
      const pv = ytDeck.pending;
      ytDeck.fadeTo(0, 120).then(() => {
        if (pausedRef.current && ytDeck.pending === pv) {
          ytDeck.pause();
        }
      });
    } else {
      loopTokenRef.current += 1;
      setStatusLabel('');
    }
    studioAudio.setKeepAlive(true, true);
    studioAudio.setScreenWakeLock(false);
  };

  const resumeStation = () => {
    if (!onAirRef.current) {
      tuneIn();
      return;
    }
    if (!pausedRef.current) return;
    const resumingSong = Boolean(currentTrackRef.current && ytDeck.pending);
    if (!resumingSong) {
      studioAudio.unlock(true);
    }
    pausedRef.current = false;
    setPaused(false);
    studioAudio.setKeepAlive(true, false);
    studioAudio.setScreenWakeLock(true);

    if (resumingSong) {
      // Avoid waking Web Audio or toggling mute while YouTube's audio sink reopens
      // so neither Firefox/macOS wired DACs nor Bluetooth emits a pop on resume.
      ytDeck.setVolume(0);
      ytDeck.resume();
      window.setTimeout(() => {
        if (onAirRef.current && !pausedRef.current && ytDeck.pending) {
          ytDeck.fadeTo(masterVolRef.current, 450);
        }
      }, 240);
    } else {
      const nextToken = ++loopTokenRef.current;
      runRadioLoop(nextToken);
    }
  };

  const togglePlayPause = () => {
    if (!onAir) tuneIn();
    else if (paused) resumeStation();
    else pauseStation();
  };

  const skipCurrent = () => {
    if (!onAirRef.current) return;
    if (pausedRef.current) resumeStation();
    cutTalkRef.current = true;
    studioAudio.stopVoice();
    setSpeakingHostId(null);

    const pv = ytDeck.pending;
    if (currentTrackRef.current && pv) {
      pv.fading = true;
      ytDeck.fadeTo(0, 380).then(() => {
        if (ytDeck.pending === pv) {
          ytDeck.pause();
          pv.finish('aborted');
        }
      });
    }
  };

  const haltStation = (msg?: string) => {
    loopTokenRef.current += 1;
    onAirRef.current = false;
    pausedRef.current = false;
    setOnAir(false);
    setPaused(false);
    setStatusLabel('');
    setSpeakingHostId(null);
    studioAudio.stopVoice();
    if (ytDeck.pending) ytDeck.pending.finish('aborted');
    ytDeck.pause();
    setCurrentTrack(null);
    currentTrackRef.current = null;
    studioAudio.setKeepAlive(false, false);
    studioAudio.setScreenWakeLock(false);
    if (msg) showToast(msg, 6500);
  };

  const jumpToQueuedTrack = (track: RadioTrack) => {
    if (!onAirRef.current) return;
    setUpcoming((prev) => {
      const reordered = [track, ...prev.filter((x) => x.id !== track.id)];
      upcomingRef.current = reordered;
      return reordered;
    });
    if (preppedBreakRef.current) {
      preppedBreakRef.current.dead = true;
      preppedBreakRef.current = null;
    }
    if (currentTrackRef.current) skipCurrent();
    else {
      cutTalkRef.current = true;
      studioAudio.stopVoice();
    }
  };

  /* ---------- Switch Show On-Demand or Launch Custom Mood Crate ---------- */
  const switchShowOrMood = (newBlockId: string | null, moodText = '') => {
    setOverrideBlockId(newBlockId);
    overrideBlockIdRef.current = newBlockId;
    setCustomMood(moodText);
    customMoodRef.current = moodText;
    setShowSwitcherModal(false);

    // Clear queued tracks so the new show/vibe takes over immediately
    setUpcoming([]);
    upcomingRef.current = [];
    if (preppedBreakRef.current) {
      preppedBreakRef.current.dead = true;
      preppedBreakRef.current = null;
    }
    needOpenKindRef.current = activeBlockRef.current ? 'handoff' : 'open';

    if (moodText) {
      showToast(`Custom crate active: "${moodText}"`);
    } else if (newBlockId) {
      const blk = station.schedule.find((s) => s.id === newBlockId);
      if (blk) showToast(`Switched on-demand to ${blk.name}.`);
    } else {
      showToast('Back on the live station clock.');
    }

    if (onAirRef.current && currentTrackRef.current) {
      skipCurrent();
    }
  };

  /* ---------- Verdicts, Auto-Grow Favorite Artists, Wrong Version & Artist Ban ---------- */
  const toggleVerdict = async (track: RadioTrack, v: Verdict) => {
    let u = auth.currentUser;
    if (!u) {
      try {
        u = await ensureSignedIn();
      } catch {
        return;
      }
    }

    const tk = trackKey(track);
    const docId = `${u.uid}_${safeDocKey(tk)}`;
    const nextVerdict = track.verdict === v ? null : v;
    track.verdict = nextVerdict;
    if (currentTrackRef.current?.id === track.id) {
      setCurrentTrack({ ...track });
    }

    try {
      if (!nextVerdict) {
        await deleteDoc(doc(db, 'feedback', docId));
        showToast('Reaction cleared.');
      } else {
        const vid = track.videoIds?.[track.vi || 0] || '';
        const docRef = doc(db, 'feedback', docId);
        const prevFb = feedbackRef.current.find((f) => f.id === docId || f.trackKey === tk);
        let originalCreatedAt = prevFb?.createdAt;
        if (originalCreatedAt === undefined) {
          const existingSnap = await getDoc(docRef);
          if (existingSnap.exists()) {
            originalCreatedAt = Number(existingSnap.data()?.createdAt);
          }
        }
        const nowTs = Date.now();
        const createdVal =
          originalCreatedAt !== undefined && Number.isFinite(originalCreatedAt) && originalCreatedAt >= 0
            ? Math.floor(originalCreatedAt)
            : nowTs;
        const payload: TrackFeedbackDoc = {
          ownerId: u.uid,
          trackKey: (tk || 'unknown|track').slice(0, 300),
          artist: (track.artist || 'Unknown Artist').trim().slice(0, 200) || 'Unknown Artist',
          title: (track.title || 'Untitled').trim().slice(0, 240) || 'Untitled',
          verdict: nextVerdict,
          videoId: vid.slice(0, 32),
          albumArt: (track.albumArt || '').slice(0, 600),
          album: (track.album || '').slice(0, 240),
          year: (track.year || '').slice(0, 16),
          createdAt: createdVal,
          updatedAt: Math.max(nowTs, createdVal),
        };
        await setDoc(docRef, payload);

        // Auto-grow artist list after 2 distinct loved songs
        if ((nextVerdict === 'love' || nextVerdict === 'more') && stationRef.current.growArtists) {
          const ma = mainArtist(track.artist);
          const curArtists = stationRef.current.artists
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean);
          const alreadyListed = curArtists.some((a) => mainArtist(a) === ma);
          if (!alreadyListed) {
            const distinctLoved = new Set(
              feedbackRef.current
                .filter((f) => (f.verdict === 'love' || f.verdict === 'more') && mainArtist(f.artist) === ma)
                .map((f) => f.trackKey)
            );
            distinctLoved.add(tk);
            if (distinctLoved.size >= 2) {
              const cleanPrimary = track.artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim();
              const updated = {
                ...stationRef.current,
                artists: [...curArtists, cleanPrimary].join(', '),
                autoAdded: [...new Set([...(stationRef.current.autoAdded || []), cleanPrimary])],
              };
              persistStation(updated, true);
              showToast(`Saved! You keep loving ${cleanPrimary}, so they joined your favorite artists.`);
              return;
            }
          }
        }

        if (nextVerdict === 'love') showToast('Saved to Loved songs.');
        else if (nextVerdict === 'more') showToast('Noted — queuing more with this feel.');
        else if (nextVerdict === 'skip') {
          showToast("Got it — this song won't play again.");
          if (currentTrackRef.current?.id === track.id) {
            if (preppedBreakRef.current) {
              preppedBreakRef.current.dead = true;
              preppedBreakRef.current = null;
            }
            skipCurrent();
          }
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `feedback/${docId}`);
    }
  };

  const handleWrongVersion = async (kind: 'censored' | 'altered' | 'live' | 'instrumental' | 'song') => {
    const t = currentTrackRef.current;
    const pv = ytDeck.pending;
    if (!t || !pv || swappingVersion) return;

    setWrongDrawerOpen(false);
    setSwappingVersion(true);
    const snapBefore = ytDeck.getTimes();
    const badId = t.videoIds?.[t.vi || 0] || '';
    const rejectedSet: Set<string> = (t as any)._rejectedIds || new Set<string>();
    if (badId) rejectedSet.add(badId);
    (t as any)._rejectedIds = rejectedSet;

    showToast(
      kind === 'censored'
        ? 'Searching for an explicit / Topic studio upload...'
        : 'Looking for a clean studio upload...'
    );

    try {
      const res = await authedFetch('/api/radio/wrong-version', {
        method: 'POST',
        body: JSON.stringify({
          artist: t.artist,
          title: t.title,
          badVideoId: badId,
          rejectedIds: [...rejectedSet],
          kind,
          preferExplicit: stationRef.current.preferExplicit,
        }),
      });

      if (res.ytQuota) {
        setKeyStatus((prev) => (prev ? { ...prev, ytQuota: res.ytQuota } : prev));
      }

      if (currentTrackRef.current !== t || ytDeck.pending !== pv) return;

      const alts: string[] = (res.videoIds || []).filter((id: string) => id && !rejectedSet.has(id));
      if (!alts.length) {
        showToast("Couldn't find another version of this track — skipping ahead.");
        skipCurrent();
        return;
      }

      const snapAfter = ytDeck.getTimes();
      const tm =
        snapAfter && snapAfter.duration > 0 && (!snapBefore || snapAfter.current >= snapBefore.current)
          ? snapAfter
          : snapBefore;

      const resumeAt =
        kind !== 'song' && kind !== 'live' && tm && tm.current > 1.5 && tm.left > 8
          ? Math.max(0, Math.floor(tm.current - 1))
          : 0;

      t.videoIds = alts;
      t.vi = 0;
      (t as any)._swapAt = resumeAt;

      const nextMeta = res.videoMeta?.[alts[0]];
      const labelBit = nextMeta?.channel
        ? `${nextMeta.channel}`
        : nextMeta?.title
        ? `"${nextMeta.title.slice(0, 40)}"`
        : 'alternate upload';

      pv.fading = true;
      await ytDeck.fadeTo(0, 220);
      if (ytDeck.pending === pv) {
        ytDeck.pause();
        pv.finish('swap');
      }
      showToast(
        resumeAt > 1
          ? `Switched to ${labelBit} at ${fmtSec(resumeAt)}`
          : `Switched to ${labelBit}`
      );
    } catch (err: any) {
      showToast(err?.message || "Couldn't swap versions.");
    } finally {
      setSwappingVersion(false);
    }
  };

  const banArtistPermanently = (artistName: string) => {
    const clean = artistName.trim();
    if (!clean) return;
    const existing = stationRef.current.blockedArtists
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (!existing.some((x) => norm(x) === norm(clean))) {
      existing.push(clean);
    }
    const filteredFavs = stationRef.current.artists
      .split(',')
      .map((x) => x.trim())
      .filter((x) => Boolean(x) && norm(x) !== norm(clean));

    const updated = {
      ...stationRef.current,
      blockedArtists: existing.join(', '),
      artists: filteredFavs.join(', '),
    };
    persistStation(updated, true);

    setUpcoming((prev) => {
      const next = prev.filter((x) => !isTrackBlocked(x, updated.blockedArtists));
      upcomingRef.current = next;
      return next;
    });
    setWrongDrawerOpen(false);
    setArmedAction(null);
    showToast(`Blocked ${clean} station-wide.`);

    if (currentTrackRef.current && isTrackBlocked(currentTrackRef.current, updated.blockedArtists)) {
      skipCurrent();
    }
  };

  /* ---------- Interactive Call-In & Push-to-Talk Mic ---------- */
  const submitCallIn = async (rawText?: string, forcedMode?: 'request' | 'riff') => {
    const text = String(rawText ?? callInInput).trim();
    if (!text) return;
    const mode = forcedMode || callInMode;
    setCallInInput('');

    if (!auth.currentUser) {
      try {
        await ensureSignedIn();
      } catch {
        showToast('Sign in with Google first.');
        return;
      }
    }

    if (mode === 'riff') {
      pendingCallInRef.current.push({ mode: 'riff', text });
      if (preppedBreakRef.current) {
        preppedBreakRef.current.dead = true;
        preppedBreakRef.current = null;
      }
      showToast(
        onAirRef.current
          ? 'Message sent to the booth! The hosts will answer you on the next mic break.'
          : "Saved for the booth — tap Tune In and they'll answer right away."
      );
      return;
    }

    // Song / Artist / Vibe Request
    if (!onAirRef.current) {
      showToast('Request queued! Tap Tune In to hear it first.');
      await tuneIn();
    } else {
      showToast('Request received — pulling it from the crate...');
    }

    try {
      const blk = activeBlockRef.current || activeBlock;
      const tracks = await planMoreSongs(blk, 2, text);
      const reqTrack = tracks[0];
      if (!reqTrack) {
        showToast("Couldn't match that request. Try naming the artist or vibe differently.");
        return;
      }
      const ok = await resolveTrackVideos(reqTrack);
      if (!ok) {
        showToast(`Couldn't find "${reqTrack.title}" on YouTube.`);
        return;
      }
      if (preppedBreakRef.current) {
        preppedBreakRef.current.dead = true;
        preppedBreakRef.current = null;
      }
      setUpcoming((prev) => {
        const next = [reqTrack, ...tracks.slice(1), ...prev.filter((p) => coreTrackKey(p) !== coreTrackKey(reqTrack))];
        upcomingRef.current = next;
        return next;
      });
      showToast(`"${reqTrack.title}" by ${reqTrack.artist} is up next!`);
    } catch (err: any) {
      showToast(err?.message || 'Request hit a snag.');
    }
  };

  const toggleMicCallIn = (autoMode?: 'request' | 'riff') => {
    if (micRecording) {
      stopMicRef.current?.();
      stopMicRef.current = null;
      setMicRecording(false);
      return;
    }
    if (!isSpeechRecognitionSupported()) {
      showToast('Voice mic requires Chrome on Android or Desktop.');
      return;
    }
    setMicRecording(true);
    stopMicRef.current = startPushToTalk({
      onInterim: (txt) => setCallInInput(txt),
      onFinal: (txt) => {
        setCallInInput(txt);
        submitCallIn(txt, autoMode || callInMode);
      },
      onError: (msg) => showToast(msg),
      onEnd: () => {
        setMicRecording(false);
        stopMicRef.current = null;
      },
    });
  };

  /* ---------- Settings: Save & Test Server-Stored API Keys ---------- */
  const handleSaveKeys = async (clearFields: string[] = []) => {
    setSavingKeys(true);
    try {
      const res = await authedFetch('/api/keys', {
        method: 'POST',
        body: JSON.stringify({
          ...keyDraft,
          clearFields,
        }),
      });
      setKeyDraft({ geminiKey: '', ytKey: '', ytKey2: '', ttsKey: '' });
      setKeyStatus((prev) => ({
        hasGemini: res.hasGemini,
        hasYt: res.hasYt,
        hasYt2: res.hasYt2,
        hasTts: res.hasTts,
        masks: res.masks,
        ytQuota: res.ytQuota,
        spend: prev?.spend || { total: 0, voice: 0 },
      }));
      showToast('API keys saved securely to your account.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to save API keys.');
    } finally {
      setSavingKeys(false);
    }
  };

  const handleTestKeys = async () => {
    setTestingKeys(true);
    setKeyTestResults([]);
    try {
      // Save any typed key drafts first
      if (keyDraft.geminiKey || keyDraft.ytKey || keyDraft.ytKey2 || keyDraft.ttsKey) {
        await handleSaveKeys();
      }
      const res = await authedFetch('/api/keys/test', {
        method: 'POST',
        body: JSON.stringify({
          directorModel: station.directorModel,
          hostModel: station.hostModel,
          voiceMode: station.voiceMode,
        }),
      });
      setKeyTestResults(res.results || []);
    } catch (err: any) {
      setKeyTestResults([{ ok: false, label: err?.message || 'Key test failed.' }]);
    } finally {
      setTestingKeys(false);
    }
  };

  const previewHostVoice = async (h: HostProfile) => {
    studioAudio.unlock();
    studioAudio.stopVoice();
    const sample = `Ayy what's good ${station.listenerName}? [short pause] It's ${h.name}, locked in on ${station.stationName}.`;
    if (station.voiceMode === 'expressive' || station.voiceMode === 'chirp') {
      try {
        const res = await authedFetch('/api/radio/tts', {
          method: 'POST',
          body: JSON.stringify({
            text: sample,
            voice: h.gvoice,
            style: h.delivery,
            rate: h.grate,
            engine: station.voiceMode === 'chirp' ? 'chirp' : 'expressive',
          }),
        });
        const clip = await studioAudio.decodeBase64Clip(res.audioBase64, res.mimeType);
        await studioAudio.playClip(clip);
        return;
      } catch (err: any) {
        showToast(`${err?.message || 'Cloud voice unavailable'} — previewing browser voice.`);
      }
    }
    await studioAudio.speakBrowser(sample, h, 0);
  };

  /* ---------- Library Exports & Lune FM v1 Backup Migration ---------- */
  const lovedTracks = useMemo(
    () =>
      feedbackList.filter((f) => {
        if (f.verdict !== 'love' && f.verdict !== 'more') return false;
        if (!lovedSearch.trim()) return true;
        const q = norm(lovedSearch);
        return norm(f.artist).includes(q) || norm(f.title).includes(q);
      }),
    [feedbackList, lovedSearch]
  );

  const launchYouTubeQueue = () => {
    const ids = lovedTracks.map((f) => f.videoId).filter(Boolean).slice(0, 50);
    if (!ids.length) {
      showToast('Play loved tracks once so their video IDs are linked, or open individual songs in YouTube Music.');
      return;
    }
    window.open(`https://www.youtube.com/watch_videos?video_ids=${ids.join(',')}`, '_blank', 'noopener');
  };

  const exportLovedCsv = () => {
    const header = 'Artist,Title,Album,Year,Verdict,YouTubeMusicURL\n';
    const rows = lovedTracks
      .map((f) =>
        [f.artist, f.title, f.album || '', f.year || '', f.verdict, ytmLink(f)]
          .map((cell) => `"${String(cell || '').replace(/"/g, '""')}"`)
          .join(',')
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lune-fm-loved-${localDayStr()}.csv`;
    a.click();
  };

  const exportFullBackupJson = () => {
    const payload = {
      version: 'lune-fm-v2',
      exportedAt: new Date().toISOString(),
      station,
      feedback: feedbackList,
      playHistory,
      sessions,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lune-fm-v2-backup-${localDayStr()}.json`;
    a.click();
    showToast('Backup JSON downloaded.');
  };

  const handleImportLegacyOrV2Backup = async (file: File) => {
    setImportingBackup(true);
    try {
      const u = auth.currentUser || (await ensureSignedIn());
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);

      // Supports BOTH Lune FM v1 (Claude backup) and Lune FM v2 backup!
      const isV2 = parsed?.version === 'lune-fm-v2' && parsed?.station;
      const oldSettings = isV2 ? parsed.station : parsed?.settings;
      if (!oldSettings) throw new Error('Unrecognized backup file format.');

      // Strip all Claude fields & upgrade hosts/schedule cleanly
      const importedHosts: HostProfile[] = Array.isArray(oldSettings.hosts) && oldSettings.hosts.length
        ? oldSettings.hosts.slice(0, 10).map((h: any, i: number) => {
            const def = DEFAULT_HOSTS.find((d) => d.id === h.id);
            return {
              id: String(h.id || `host_${i}`),
              name: String(h.name || def?.name || 'Host'),
              color: /^#8f7ae0$/i.test(h.color) ? HOST_COLORS[i % HOST_COLORS.length] : h.color || def?.color || HOST_COLORS[i % HOST_COLORS.length],
              enabled: h.enabled !== false,
              gvoice: h.gvoice || def?.gvoice || 'Algieba',
              grate: Number(h.grate) || 1,
              delivery: h.delivery || def?.delivery || '',
              voiceName: h.voiceName || '',
              pitch: Number(h.pitch) || 1,
              rate: Number(h.rate) || 1,
              personality: String(h.personality || def?.personality || ''),
              lately: String(h.lately || ''),
              latelyAt: Number(h.latelyAt || 0),
              latelyChange: String(h.latelyChange || ''),
              notebook: (Array.isArray(h.notebook) ? h.notebook : []).map((n: any) => String(typeof n === 'string' ? n : n?.note || '')).filter(Boolean).slice(0, 8),
            };
          })
        : DEFAULT_HOSTS;

      // Merge existing v1 schedule with our new Friday Drop & Sunday Crate Sessions if importing from v1
      let importedSchedule: ShowBlock[] = Array.isArray(oldSettings.schedule) && oldSettings.schedule.length
        ? oldSettings.schedule.map((s: any) => ({
            id: String(s.id),
            name: String(s.name || 'Show'),
            start: Number(s.start) || 0,
            days: Array.isArray(s.days) ? s.days : undefined,
            hosts: Array.isArray(s.hosts) ? s.hosts : ['jules'],
            talk: ['chatty', 'balanced', 'light'].includes(s.talk) ? s.talk : 'balanced',
            about: String(s.about || ''),
          }))
        : DEFAULT_SCHEDULE;

      if (!isV2) {
        for (const extra of DEFAULT_SCHEDULE.filter((s) => s.id === 'fridaydrop' || s.id === 'cratesessions')) {
          if (!importedSchedule.some((s) => s.id === extra.id)) {
            importedSchedule.push(extra);
          }
        }
      }

      const nextStation = sanitizeStationPayload(
        {
          ...stationRef.current,
          stationName: oldSettings.stationName || oldSettings.station || 'Lune FM',
          freq: oldSettings.freq || '88.7',
          listenerName: oldSettings.listenerName || oldSettings.listener || 'Lune',
          artists: oldSettings.artists ?? stationRef.current.artists,
          blockedArtists: oldSettings.blockedArtists ?? stationRef.current.blockedArtists,
          autoAdded: Array.isArray(oldSettings.autoAdded) ? oldSettings.autoAdded : [],
          tasteNotes: oldSettings.tasteNotes ?? stationRef.current.tasteNotes,
          topics: oldSettings.topics ?? stationRef.current.topics,
          houseRules: oldSettings.houseRules ?? stationRef.current.houseRules,
          briefFocus: oldSettings.briefFocus ?? stationRef.current.briefFocus,
          briefingOn: oldSettings.briefingOn !== false,
          releasesOn: oldSettings.releasesOn !== false,
          preferExplicit: oldSettings.preferExplicit !== false,
          growArtists: oldSettings.growArtists !== false,
          hostsGrow: oldSettings.hostsGrow !== false,
          artistMax: Number(oldSettings.artistMax) || 2,
          artistHours: Number(oldSettings.artistHours) || 1,
          voiceMode: 'expressive',
          directorModel: 'gemini-3.8-flash',
          hostModel: 'gemini-3.5-flash-lite',
          newsHost: oldSettings.newsHost || 'ada',
          hosts: importedHosts,
          schedule: importedSchedule,
        },
        u.uid,
        u.email || ''
      );

      const rawFb = Array.isArray(parsed.feedback) ? parsed.feedback.slice(0, 500) : [];
      const rawPlayed = Array.isArray(parsed.playHistory)
        ? parsed.playHistory.slice(0, 300)
        : Array.isArray(parsed.played)
        ? parsed.played.slice(0, 300)
        : [];

      const res = await authedFetch('/api/import-backup', {
        method: 'POST',
        body: JSON.stringify({
          station: nextStation,
          feedback: rawFb,
          playHistory: rawPlayed,
          ytCache: parsed.ytCache && typeof parsed.ytCache === 'object' ? parsed.ytCache : {},
          censored: parsed.censored && typeof parsed.censored === 'object' ? parsed.censored : {},
        }),
      });

      if (res.station) {
        setStation(res.station);
      } else {
        setStation(nextStation);
      }

      const counts = [
        res.feedbackCount ? `${res.feedbackCount} verdicts` : '',
        res.playedCount ? `${res.playedCount} plays` : '',
        res.ytCachedCount ? `${res.ytCachedCount} cached songs` : '',
      ]
        .filter(Boolean)
        .join(', ');

      showToast(
        `Backup migrated cleanly${counts ? ` (${counts})` : ''} — zero Claude dependencies, all synced!`
      );
    } catch (err: any) {
      showToast(err?.message || "Couldn't read that backup file.");
    } finally {
      setImportingBackup(false);
    }
  };

  /* ---------- Computed Display Helpers ---------- */
  const needlePos = useMemo(() => {
    const f = parseFloat(station.freq);
    const val = isNaN(f) ? 88.7 : f;
    return Math.min(0.98, Math.max(0.02, (val - 88) / 20));
  }, [station.freq]);

  const greetingLine = useMemo(() => {
    const now = new Date();
    const h = now.getHours();
    const L = station.listenerName || 'Lune';
    const greet =
      h < 5
        ? `Up late, ${L}.`
        : h < 12
        ? `Good morning, ${L}.`
        : h < 17
        ? `Good afternoon, ${L}.`
        : h < 21
        ? `Good evening, ${L}.`
        : `Late shift, ${L}.`;
    return `${now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} · ${greet}`;
  }, [station.listenerName]);

  const handleSyncPlaylist = async () => {
    const url = (playlistUrlInput || station.playlistUrl || '').trim();
    if (!url) {
      showToast('Paste an Unlisted or Public YouTube / YT Music playlist link first.');
      return;
    }
    setSyncingPlaylist(true);
    try {
      const res = await authedFetch('/api/sync/playlist', {
        method: 'POST',
        body: JSON.stringify({ playlistUrl: url }),
      });
      if (res.ytQuota) {
        setKeyStatus((prev) => (prev ? { ...prev, ytQuota: res.ytQuota } : prev));
      }
      const existing = station.artists
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const seen = new Set(existing.map((x) => norm(x)));
      let addedCount = 0;
      const incoming: string[] = Array.isArray(res.artists) ? res.artists : [];
      for (const a of incoming) {
        const key = norm(a);
        if (key && !seen.has(key)) {
          seen.add(key);
          existing.push(a);
          addedCount += 1;
        }
      }
      persistStation(
        {
          ...station,
          artists: existing.join(', '),
          playlistUrl: url,
          playlistSyncedAt: Number(res.syncedAt || Date.now()),
          playlistTrackCount: Number(res.trackCount || 0),
        },
        true
      );
      showToast(
        `Synced ${res.trackCount || 0} songs (${addedCount} new artist${addedCount === 1 ? '' : 's'} added to your taste profile)!`
      );
    } catch (err: any) {
      showToast(err?.message || "Couldn't sync that playlist.");
    } finally {
      setSyncingPlaylist(false);
    }
  };

  const displayedTrack = currentTrack || (speakingHostId && upcoming[0]) || null;
  const activeMood = displayedTrack?.mood || 'late-night';
  const currentCredited = currentTrack ? creditedArtists(currentTrack).slice(0, 3) : [];
  const standaloneUrl = typeof window !== 'undefined' ? window.location.href : '/';

  return (
    <div className="app-shell" data-mood={activeMood}>
      {/* Persistent YouTube Player Stage: visually docked when in Audio-First mode so Android never pauses hidden iframes */}
      {!showVideo && (
        <div className="yt-stage-wrapper is-docked-audio-only" aria-hidden="true">
          <div id="yt-player-mount" />
        </div>
      )}

      {/* Studio Console Header */}
      <header className="console-header">
        <div className="brand-cluster">
          <h1 className="station-title">{station.stationName}</h1>
          <span className="station-freq">{station.freq} FM</span>
          <span className={`onair-indicator ${onAir && !paused ? 'is-live' : ''}`}>
            <span className="lamp" />
            {onAir ? (paused ? 'Paused' : 'On Air') : 'Standby'}
          </span>
        </div>

        <div className="header-actions">
          <button
            type="button"
            id="btn-open-switcher"
            className="btn small"
            onClick={() => setShowSwitcherModal(true)}
          >
            <Compass size={15} />
            {customMood ? 'Custom Crate' : overrideBlockId ? 'On-Demand' : 'Switch Show / Vibe'}
          </button>
          <button
            type="button"
            id="btn-enter-carmode"
            className="btn small"
            onClick={() => {
              setCarMode(true);
              studioAudio.setScreenWakeLock(true);
            }}
          >
            <Car size={15} />
            Car Mode
          </button>
          {authReady && !user && (
            <button type="button" id="btn-google-signin" className="btn small primary" onClick={handleSignInClick}>
              Sign in with Google
            </button>
          )}
          {user && (
            <button
              type="button"
              id="btn-account-settings"
              className="btn small ghost"
              onClick={() => setTab('settings')}
              title={user.email || 'Account'}
            >
              <ShieldCheck size={15} />
              Synced
            </button>
          )}
        </div>
      </header>

      <div className="dateline-bar">
        <span>{greetingLine}</span>
        {onAir && !paused && (
          <span className="eyebrow" style={{ color: 'var(--good)' }}>
            Lock-screen keep-alive active
          </span>
        )}
      </div>

      {/* Analog FM Tuning Dial */}
      <div
        className={`fm-dial ${statusLabel ? 'is-tuning' : ''}`}
        style={{ '--needle-pos': String(needlePos) } as React.CSSProperties}
        aria-hidden="true"
      >
        <div className="fm-ticks" />
        <div className="fm-nums">
          <span style={{ left: '0%' }}>88</span>
          <span style={{ left: '20%' }}>92</span>
          <span style={{ left: '40%' }}>96</span>
          <span style={{ left: '60%' }}>100</span>
          <span style={{ left: '80%' }}>104</span>
          <span style={{ left: '100%' }}>108</span>
        </div>
        <div className="fm-needle" />
      </div>

      {/* Embedded Webview Sign-In Helper */}
      {showOpenInBrowser && !user && (
        <div className="notice-banner" role="alert">
          <strong>Sign in inside a full browser tab</strong>
          <p>
            Google Sign-In popups can be blocked inside embedded preview frames. Open your station in a regular
            browser tab to sign in and sync across your devices.
          </p>
          <a
            href={standaloneUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn small primary"
          >
            <ExternalLink size={15} />
            Open in Browser to Sign In
          </a>
        </div>
      )}

      {/* First-Time Key Setup Prompt */}
      {user && keyStatus && (!keyStatus.hasGemini || !keyStatus.hasYt) && tab === 'air' && (
        <div className="notice-banner">
          <strong>Two free keys and your station is live everywhere.</strong>
          <p>
            Your Gemini API key powers the song picker, all five hosts, Google Search briefings, and expressive
            voices. Your YouTube key cues the records. Save them once in Settings and every phone or computer you
            sign into is ready automatically.
          </p>
          <div className="btn-row">
            <button type="button" className="btn small primary" onClick={() => setTab('settings')}>
              <SettingsIcon size={15} />
              Open Settings & Key Setup
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => importInputRef.current?.click()}
            >
              <Upload size={15} />
              Import Lune FM v1 Backup
            </button>
          </div>
        </div>
      )}

      {/* ==================== TAB 1: ON AIR CONSOLE ==================== */}
      {tab === 'air' && (
        <main className="studio-grid">
          {/* Left Column: Broadcast Deck & Call-In */}
          <div>
            <section className="surface-card deck-surface">
              {displayedTrack?.albumArt && (
                <div
                  className="deck-ambient-art"
                  aria-hidden="true"
                  style={{ backgroundImage: `url("${displayedTrack.albumArt}")` }}
                />
              )}
              <div className="deck-status-row">
                <span className="eyebrow">
                  {customMood
                    ? 'Custom Crate Pop-Up'
                    : overrideBlockId
                    ? `On-Demand · ${activeBlock.name}`
                    : `On the Clock · Starts ${fmtHour(activeBlock.start)}`}
                </span>
                {(overrideBlockId || customMood) && (
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => switchShowOrMood(null, '')}
                  >
                    Return to Live Clock
                  </button>
                )}
              </div>

              <h2 className="show-headline">{customMood ? customMood : activeBlock.name}</h2>
              <p className="show-about">
                {customMood
                  ? `Curated live around your custom vibe with ${blockHostIds(activeBlock)
                      .map(hostName)
                      .join(' & ')}.`
                  : activeBlock.about}
              </p>

              <div className="host-roster">
                {blockHostIds(activeBlock).map((hid) => {
                  const h = hostById(hid);
                  if (!h) return null;
                  return (
                    <span
                      key={h.id}
                      className={`host-badge ${speakingHostId === h.id && !paused ? 'is-speaking' : ''}`}
                      style={{ '--host-color': h.color } as React.CSSProperties}
                    >
                      <span className="host-dot" />
                      {h.name}
                    </span>
                  );
                })}
              </div>

              {!onAir ? (
                <div style={{ marginTop: 18 }}>
                  <button type="button" id="btn-tune-in" className="btn primary large" onClick={tuneIn}>
                    <Play size={20} fill="currentColor" />
                    {user ? 'Tune In Live' : 'Sign In & Tune In'}
                  </button>
                  <p className="field-hint" style={{ marginTop: 9, textAlign: 'center' }}>
                    Next scheduled block: {nextScheduledBlock(station.schedule, activeBlock).name} at{' '}
                    {fmtHour(nextScheduledBlock(station.schedule, activeBlock).start)}
                  </p>
                </div>
              ) : (
                <div className="player-deck">
                  <div className="deck-status-row">
                    <span className="mic-pill">
                      <span className={`mic-led ${speakingHostId && !paused ? 'active' : ''}`} />
                      {paused
                        ? 'Paused'
                        : statusLabel
                        ? statusLabel
                        : speakingHostId
                        ? currentTrack
                          ? `${hostName(speakingHostId)} over the intro`
                          : `${hostName(speakingHostId)} on the mic`
                        : currentTrack
                        ? 'Spinning Now'
                        : 'Tuning'}
                    </span>

                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={() => setShowVideo((v) => !v)}
                    >
                      <Tv size={14} />
                      {showVideo ? 'Audio-First View' : 'Show Video'}
                    </button>
                  </div>

                  {/* Audio-First Album Art + Track Metadata */}
                  {displayedTrack && (
                    <div className="artwork-stage">
                      <div className="sleeve-vinyl-wrap">
                        <div
                          className={`peeking-vinyl ${onAir && !paused && currentTrack ? 'is-spinning' : ''}`}
                          aria-hidden="true"
                        />
                        <div className="album-sleeve">
                          {displayedTrack.albumArt ? (
                            <img
                              src={displayedTrack.albumArt}
                              alt={`${displayedTrack.title} cover art`}
                              loading="eager"
                            />
                          ) : (
                            <div className="vinyl-fallback" />
                          )}
                        </div>
                      </div>

                      <div className="track-meta">
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                          <span className="eyebrow" style={{ color: 'var(--accent)' }}>
                            {!currentTrack ? 'Up Next · ' : ''}
                            {displayedTrack.request
                              ? 'Your Call-In Request'
                              : `${hostName(displayedTrack.pickedBy)}'s Pick`}{' '}
                            · {displayedTrack.tag}
                          </span>
                          {displayedTrack.mood && (
                            <span className="mood-pill">{displayedTrack.mood}</span>
                          )}
                        </div>
                        <div className="track-title">{displayedTrack.title}</div>
                        <div className="track-artist">{displayedTrack.artist}</div>
                        {(displayedTrack.album || displayedTrack.year) && (
                          <div className="track-sub">
                            {[displayedTrack.album, displayedTrack.year].filter(Boolean).join(' · ')}
                          </div>
                        )}
                        {displayedTrack.why && <div className="track-why">{displayedTrack.why}</div>}
                        {displayedTrack.requestTake?.summary && (
                          <div
                            className={`request-take-pill is-${displayedTrack.requestTake.stance}`}
                          >
                            Booth take: {displayedTrack.requestTake.summary}
                          </div>
                        )}
                        <div style={{ marginTop: 4 }}>
                          <a
                            href={ytmLink(displayedTrack)}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ fontSize: '0.84rem', fontWeight: 600 }}
                          >
                            Open in YouTube Music ↗
                          </a>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Optional Expandable YouTube Video Stage */}
                  {showVideo && (
                    <div className="yt-stage-wrapper">
                      <div id="yt-player-mount" />
                    </div>
                  )}

                  {tapHint && (
                    <p className="field-hint" style={{ color: 'var(--warn)' }}>
                      If your browser held autoplay, tap Show Video and press play once — after that, Lune FM runs
                      hands-free.
                    </p>
                  )}

                  {/* Live Studio Audio Visualizer */}
                  <div className="visualizer-strip" aria-hidden="true">
                    {vizBars.map((val, idx) => (
                      <span
                        key={idx}
                        className="viz-bar"
                        style={{ height: `${Math.round(val * 100)}%` }}
                      />
                    ))}
                  </div>

                  {/* Live Booth Dialogue Captions */}
                  {captions.length > 0 && (speakingHostId || !currentTrack) && (
                    <div className="booth-transcript" aria-live="polite">
                      {captions.map((c, idx) => {
                        const h = hostById(c.host);
                        const isLatest = idx === captions.length - 1 && Boolean(speakingHostId);
                        return (
                          <div
                            key={`${c.host}_${idx}`}
                            className={`transcript-turn ${isLatest ? 'is-current' : ''}`}
                          >
                            <span className="turn-speaker">
                              <span
                                className="host-dot"
                                style={{ '--host-color': h?.color || 'var(--accent)' } as React.CSSProperties}
                              />
                              {h?.name || 'Host'}
                            </span>
                            <p>{c.say}</p>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Track Progress */}
                  {currentTrack && trackProgress.duration > 0 && (
                    <div className="progress-bar-wrap">
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{
                            width: `${Math.min(
                              100,
                              (trackProgress.current / Math.max(1, trackProgress.duration)) * 100
                            )}%`,
                          }}
                        />
                      </div>
                      <div className="progress-times">
                        <span>{fmtSec(trackProgress.current)}</span>
                        <span>{fmtSec(trackProgress.duration)}</span>
                      </div>
                    </div>
                  )}

                  {/* Transport Bar */}
                  <div className="transport-controls">
                    <button
                      type="button"
                      id="btn-play-pause"
                      className="btn primary grow"
                      onClick={togglePlayPause}
                    >
                      {paused ? <Play size={18} fill="currentColor" /> : <Pause size={18} fill="currentColor" />}
                      {paused ? 'Resume' : 'Pause'}
                    </button>
                    <button type="button" id="btn-skip" className="btn" onClick={skipCurrent}>
                      <SkipForward size={18} />
                      Skip
                    </button>
                    <label className="vol-control" aria-label="Music volume" title="Music volume">
                      <Volume2 size={15} color="var(--muted)" />
                      <span className="vol-label">Music</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={masterVolume}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMasterVolume(v);
                          masterVolRef.current = v;
                          ytDeck.setVolume(v);
                        }}
                      />
                      <span className="vol-pct">{masterVolume}%</span>
                    </label>
                    <label className="vol-control" aria-label="Host voice volume" title="Host voice volume">
                      <Mic size={15} color="var(--muted)" />
                      <span className="vol-label">Host</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={voiceVolume}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setVoiceVolume(v);
                          studioAudio.setVoiceVolume(v);
                          try {
                            localStorage.setItem('lune_voice_vol', String(v));
                          } catch {}
                        }}
                      />
                      <span className="vol-pct">{voiceVolume}%</span>
                    </label>
                  </div>

                  {/* Listener Verdicts */}
                  {currentTrack && (
                    <>
                      <div className="chip-bar">
                        <button
                          type="button"
                          className={`chip ${currentTrack.verdict === 'love' ? 'active' : ''}`}
                          onClick={() => toggleVerdict(currentTrack, 'love')}
                        >
                          <Heart
                            size={14}
                            fill={currentTrack.verdict === 'love' ? 'currentColor' : 'none'}
                          />
                          Love it
                        </button>
                        <button
                          type="button"
                          className={`chip ${currentTrack.verdict === 'more' ? 'active' : ''}`}
                          onClick={() => toggleVerdict(currentTrack, 'more')}
                        >
                          <Sparkles size={14} />
                          More like this
                        </button>
                        <button
                          type="button"
                          className={`chip ${currentTrack.verdict === 'skip' ? 'active' : ''}`}
                          onClick={() => toggleVerdict(currentTrack, 'skip')}
                        >
                          Not for me
                        </button>
                        <button
                          type="button"
                          className="chip dashed"
                          disabled={swappingVersion}
                          onClick={() => setWrongDrawerOpen((o) => !o)}
                        >
                          Wrong version
                        </button>
                      </div>

                      {wrongDrawerOpen && (
                        <div className="sub-drawer">
                          <span className="sub-drawer-title">
                            Swap upload at the same timestamp, or block an artist completely:
                          </span>
                          <button type="button" className="chip" onClick={() => handleWrongVersion('censored')}>
                            Censored / Clean edit
                          </button>
                          <button type="button" className="chip" onClick={() => handleWrongVersion('altered')}>
                            Slowed or remix
                          </button>
                          <button type="button" className="chip" onClick={() => handleWrongVersion('live')}>
                            Live version
                          </button>
                          <button
                            type="button"
                            className="chip"
                            onClick={() => handleWrongVersion('instrumental')}
                          >
                            Instrumental / Beat
                          </button>
                          <button type="button" className="chip" onClick={() => handleWrongVersion('song')}>
                            Wrong song
                          </button>

                          {currentCredited.map((artistName) => {
                            const armKey = `ban_${artistName}`;
                            const isArmed = armedAction === armKey;
                            return (
                              <button
                                key={artistName}
                                type="button"
                                className={`chip danger ${isArmed ? 'armed' : ''}`}
                                onClick={() => {
                                  if (isArmed) banArtistPermanently(artistName);
                                  else setArmedAction(armKey);
                                }}
                              >
                                {isArmed ? `Tap again: Block ${artistName}` : `Never play ${artistName}`}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>

            {/* Interactive Call-In & Push-to-Talk Request Line */}
            <section className="surface-card callin-card">
              <div className="deck-status-row">
                <span className="eyebrow">Studio Call-In Line</span>
                <div className="callin-modes">
                  <button
                    type="button"
                    className={`mode-pill ${callInMode === 'request' ? 'on' : ''}`}
                    onClick={() => setCallInMode('request')}
                  >
                    Request Song / Vibe
                  </button>
                  <button
                    type="button"
                    className={`mode-pill ${callInMode === 'riff' ? 'on' : ''}`}
                    onClick={() => setCallInMode('riff')}
                  >
                    Talk to Hosts
                  </button>
                </div>
              </div>

              <form
                className="input-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitCallIn();
                }}
              >
                <input
                  id="input-callin"
                  type="text"
                  value={callInInput}
                  onChange={(e) => setCallInInput(e.target.value)}
                  placeholder={
                    callInMode === 'request'
                      ? 'Name a song, artist, or mood ("rainy Lagos alté")...'
                      : 'Ask or roast the booth ("Dez defend your last pick")...'
                  }
                />
                <button
                  type="button"
                  id="btn-callin-mic"
                  className={`btn small mic-btn ${micRecording ? 'recording' : ''}`}
                  onClick={() => toggleMicCallIn()}
                  title="Push-to-Talk Voice Call-In"
                >
                  <Mic size={16} />
                </button>
                <button type="submit" id="btn-callin-send" className="btn small primary">
                  <Send size={15} />
                  Send
                </button>
              </form>
              <p className="field-hint">
                {callInMode === 'request'
                  ? 'Cues your song or vibe up next with an on-air shout-out.'
                  : 'Puts your message straight in the booth so the hosts riff back on the next break.'}
              </p>
            </section>
          </div>

          {/* Right Column: Up Next, Just Played, Briefing & Schedule */}
          <aside className="surface-card">
            <h3 className="section-heading">Coming Up</h3>
            <ol className="track-list">
              {upcoming.length > 0 ? (
                upcoming.slice(0, 6).map((t) => (
                  <li key={t.id} className="track-row">
                    <div className="row-thumb">
                      {t.albumArt ? <img src={t.albumArt} alt="" /> : <Disc3 size={18} color="var(--faint)" />}
                    </div>
                    <button
                      type="button"
                      className="row-main-btn"
                      onClick={() => jumpToQueuedTrack(t)}
                      title="Tap to spin right now"
                    >
                      <span className="row-title">{t.title}</span>
                      <span className="row-sub">
                        {t.artist} ·{' '}
                        {t.request ? (
                          <span style={{ color: 'var(--accent)' }}>your request</span>
                        ) : (
                          `${hostName(t.pickedBy)}'s pick`
                        )}
                      </span>
                    </button>
                    <span className={`tag-badge ${t.tag === 'new' ? 'is-new' : ''}`}>{t.tag}</span>
                    <span />
                  </li>
                ))
              ) : (
                <li style={{ padding: '12px 0', color: 'var(--muted)', fontSize: '0.9rem' }}>
                  {onAir ? 'Curating the next stretch of records...' : 'Tap Tune In to build today’s live set.'}
                </li>
              )}
            </ol>

            {playHistory.length > 0 && (
              <>
                <h3 className="section-heading">Just Played</h3>
                <ol className="track-list">
                  {playHistory.slice(0, 6).map((p) => {
                    const isLoved = feedbackList.some(
                      (f) => f.trackKey === p.trackKey && f.verdict === 'love'
                    );
                    return (
                      <li key={p.id || `${p.trackKey}_${p.playedAt}`} className="track-row">
                        <div className="row-thumb">
                          {p.albumArt ? (
                            <img src={p.albumArt} alt="" />
                          ) : (
                            <Disc3 size={18} color="var(--faint)" />
                          )}
                        </div>
                        <a
                          href={ytmLink(p)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="row-main-btn"
                          style={{ textDecoration: 'none', color: 'inherit' }}
                        >
                          <span className="row-title">{p.title}</span>
                          <span className="row-sub">
                            {p.artist} ·{' '}
                            {new Date(p.playedAt).toLocaleTimeString('en-US', {
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </span>
                        </a>
                        <span className={`tag-badge ${p.tag === 'new' ? 'is-new' : ''}`}>
                          {p.tag || 'spin'}
                        </span>
                        <button
                          type="button"
                          className={`icon-btn ${isLoved ? 'loved' : ''}`}
                          aria-label={`Love ${p.title}`}
                          onClick={() =>
                            toggleVerdict(
                              {
                                id: p.id || p.trackKey,
                                artist: p.artist,
                                title: p.title,
                                albumArt: p.albumArt,
                                tag: p.tag,
                                why: '',
                                pickedBy: p.pickedBy,
                                videoIds: p.videoId ? [p.videoId] : [],
                                verdict: isLoved ? 'love' : null,
                              },
                              'love'
                            )
                          }
                        >
                          <Heart size={17} fill={isLoved ? 'currentColor' : 'none'} />
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}

            {/* Today's News Briefing */}
            {briefing && briefing.items?.length > 0 && (
              <details className="accordion-card" style={{ marginTop: 22 }}>
                <summary>
                  <span>Today in Hip-Hop & R&B</span>
                  <span style={{ marginLeft: 'auto', fontSize: '0.8rem', color: 'var(--muted)' }}>
                    {briefing.items.length} stories · {hostName(briefing.host)}
                  </span>
                </summary>
                <div className="accordion-body">
                  {briefing.items.map((it, idx) => (
                    <div key={idx} style={{ display: 'grid', gap: 2 }}>
                      <span className="eyebrow" style={{ color: 'var(--accent)', fontSize: '0.64rem' }}>
                        {it.category}
                      </span>
                      <div style={{ fontWeight: 600, fontSize: '0.93rem' }}>
                        {it.url ? (
                          <a href={it.url} target="_blank" rel="noopener noreferrer">
                            {it.headline}
                          </a>
                        ) : (
                          it.headline
                        )}
                      </div>
                      {it.detail && (
                        <div style={{ fontSize: '0.86rem', color: 'var(--muted)' }}>{it.detail}</div>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}

            {/* Today's Lineup */}
            <h3 className="section-heading">Lineup on {station.stationName}</h3>
            <ul className="schedule-list">
              {station.schedule
                .slice()
                .sort((a, b) => a.start - b.start)
                .map((b) => {
                  const isCurrent = activeBlock.id === b.id && !customMood;
                  const dayTag =
                    b.days?.length === 1
                      ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][b.days[0]] + ' · '
                      : '';
                  return (
                    <li key={b.id} className={`schedule-item ${isCurrent ? 'is-active' : ''}`}>
                      <span className="sched-time">
                        {dayTag}
                        {fmtHour(b.start)}
                      </span>
                      <div>
                        <div className="sched-name">{b.name}</div>
                        <div className="sched-hosts">
                          {blockHostIds(b).map(hostName).join(', ')}
                        </div>
                      </div>
                      {isCurrent ? (
                        <span className="tag-badge is-new">On Now</span>
                      ) : (
                        <button
                          type="button"
                          className="btn small ghost"
                          onClick={() => switchShowOrMood(b.id, '')}
                        >
                          Spin
                        </button>
                      )}
                    </li>
                  );
                })}
            </ul>

            {keyStatus && (
              <div className="footer-telemetry">
                <span>
                  Today’s AI est: {fmtCost(keyStatus.spend?.total || 0)}
                </span>
                <span>
                  {keyStatus.ytQuota.exhausted
                    ? 'YouTube quota resting (playing cached crate)'
                    : `~${keyStatus.ytQuota.leftSongs} fresh YouTube lookups left today`}
                </span>
              </div>
            )}
          </aside>
        </main>
      )}

      {/* ==================== TAB 2: SHOWS & CUSTOM MOODS ==================== */}
      {tab === 'shows' && (
        <section className="settings-stack">
          <div className="surface-card">
            <span className="eyebrow">Instant Crate Pop-Up</span>
            <h2 className="show-headline">Spin a Custom Vibe Anytime</h2>
            <p className="show-about">
              Step off the daily clock whenever you want a specific sound, era, or city. Your hosts adapt right
              away.
            </p>

            <form
              className="input-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (customMoodInput.trim()) {
                  switchShowOrMood(overrideBlockId, customMoodInput.trim());
                  setTab('air');
                }
              }}
            >
              <input
                type="text"
                value={customMoodInput}
                onChange={(e) => setCustomMoodInput(e.target.value)}
                placeholder="e.g. Late-night 90s neo-soul & rainy Rhodes chords..."
              />
              <button type="submit" className="btn primary">
                Launch Crate
              </button>
            </form>

            <div className="chip-bar" style={{ marginTop: 14 }}>
              {QUICK_MOOD_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="chip"
                  onClick={() => {
                    switchShowOrMood(null, preset.mood);
                    setTab('air');
                  }}
                >
                  <Sparkles size={14} />
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="surface-card">
            <span className="eyebrow">On-Demand Show Switcher</span>
            <h2 className="show-headline" style={{ fontSize: '1.6rem' }}>
              All Station Shows (Weekday + Weekend Specials)
            </h2>
            <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
              {station.schedule
                .slice()
                .sort((a, b) => a.start - b.start)
                .map((b) => {
                  const isCurrent = activeBlock.id === b.id && !customMood;
                  const dayNote =
                    b.days?.length === 1
                      ? `${['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][b.days[0]]} at ${fmtHour(b.start)}`
                      : `Daily at ${fmtHour(b.start)}`;
                  return (
                    <div key={b.id} className="accordion-card">
                      <div className="deck-status-row">
                        <div>
                          <span className="eyebrow">{dayNote}</span>
                          <div style={{ fontWeight: 700, fontSize: '1.1rem', marginTop: 2 }}>{b.name}</div>
                        </div>
                        <button
                          type="button"
                          className={`btn small ${isCurrent ? 'primary' : ''}`}
                          onClick={() => {
                            switchShowOrMood(b.id, '');
                            setTab('air');
                          }}
                        >
                          {isCurrent ? 'Active Show' : 'Switch On-Demand'}
                        </button>
                      </div>
                      <p className="field-hint" style={{ margin: '8px 0 10px' }}>
                        {b.about}
                      </p>
                      <div className="host-roster">
                        {blockHostIds(b).map((hid) => {
                          const h = hostById(hid);
                          return h ? (
                            <span
                              key={h.id}
                              className="host-badge"
                              style={{ '--host-color': h.color } as React.CSSProperties}
                            >
                              <span className="host-dot" />
                              {h.name}
                            </span>
                          ) : null;
                        })}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </section>
      )}

      {/* ==================== TAB 3: LIBRARY & MIGRATION ==================== */}
      {tab === 'library' && (
        <section className="settings-stack">
          <div className="deck-status-row" style={{ flexWrap: 'wrap' }}>
            <div className="segmented" role="tablist">
              <button
                type="button"
                className={libTab === 'loved' ? 'on' : ''}
                onClick={() => setLibTab('loved')}
              >
                Loved Songs ({feedbackList.filter((f) => f.verdict === 'love' || f.verdict === 'more').length})
              </button>
              <button
                type="button"
                className={libTab === 'sessions' ? 'on' : ''}
                onClick={() => setLibTab('sessions')}
              >
                Show History ({sessions.length})
              </button>
              <button
                type="button"
                className={libTab === 'releases' ? 'on' : ''}
                onClick={() => setLibTab('releases')}
              >
                New Releases ({releases.length})
              </button>
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn small"
                onClick={() => importInputRef.current?.click()}
                disabled={importingBackup}
              >
                <Upload size={14} />
                {importingBackup ? 'Importing...' : 'Import Lune FM Backup'}
              </button>
              <button type="button" className="btn small ghost" onClick={exportFullBackupJson}>
                <Download size={14} />
                Backup JSON
              </button>
            </div>
          </div>

          {libTab === 'loved' && (
            <div className="surface-card">
              <div className="deck-status-row" style={{ flexWrap: 'wrap', marginBottom: 14 }}>
                <input
                  type="text"
                  value={lovedSearch}
                  onChange={(e) => setLovedSearch(e.target.value)}
                  placeholder="Filter loved tracks or artists..."
                  style={{ maxWidth: 320 }}
                />
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn small primary"
                    onClick={launchYouTubeQueue}
                    disabled={!lovedTracks.length}
                  >
                    <ExternalLink size={14} />
                    Play Loved Queue on YouTube
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={exportLovedCsv}
                    disabled={!lovedTracks.length}
                  >
                    <Download size={14} />
                    Export CSV
                  </button>
                </div>
              </div>

              {lovedTracks.length === 0 ? (
                <p className="field-hint">
                  Tap Love it or More like this on any record (or import your existing Lune FM v1 JSON backup) and
                  your collection syncs across every device automatically.
                </p>
              ) : (
                <ul className="track-list">
                  {lovedTracks.map((f) => (
                    <li key={f.id || f.trackKey} className="track-row">
                      <div className="row-thumb">
                        {f.albumArt ? <img src={f.albumArt} alt="" /> : <Disc3 size={18} color="var(--faint)" />}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div className="row-title">{f.title}</div>
                        <div className="row-sub">
                          {f.artist}
                          {f.album ? ` · ${f.album}` : ''}
                          {f.verdict === 'more' ? ' · more like this' : ''}
                        </div>
                      </div>
                      <a
                        href={ytmLink(f)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn small ghost"
                      >
                        YT Music ↗
                      </a>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Remove"
                        onClick={async () => {
                          if (!auth.currentUser || !f.id) return;
                          await deleteDoc(doc(db, 'feedback', f.id));
                        }}
                      >
                        <X size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {libTab === 'sessions' && (
            <div className="surface-card" style={{ display: 'grid', gap: 10 }}>
              {sessions.length === 0 ? (
                <p className="field-hint">Every show stretch you tune into is logged here with its tracklist.</p>
              ) : (
                sessions.map((s) => (
                  <details key={s.id || s.startedAt} className="accordion-card">
                    <summary>
                      <span>{s.showName}</span>
                      <span style={{ marginLeft: 'auto', fontSize: '0.8rem', color: 'var(--muted)' }}>
                        {new Date(s.startedAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}{' '}
                        · {s.tracks?.length || 0} songs
                      </span>
                    </summary>
                    <div className="accordion-body">
                      <ul className="track-list">
                        {(s.tracks || []).map((t, idx) => (
                          <li key={idx} className="track-row" style={{ gridTemplateColumns: '1fr auto' }}>
                            <div>
                              <span className="row-title">{t.title}</span>
                              <div className="row-sub">
                                {t.artist} · {hostName(t.pickedBy)}
                              </div>
                            </div>
                            <a href={ytmLink(t)} target="_blank" rel="noopener noreferrer" className="btn small ghost">
                              YT Music ↗
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </details>
                ))
              )}
            </div>
          )}

          {libTab === 'releases' && (
            <div className="surface-card">
              <div className="deck-status-row" style={{ marginBottom: 12 }}>
                <div>
                  <span className="eyebrow">Daily Google Search Radar</span>
                  <h3 style={{ margin: '4px 0 0' }}>Recent Releases in Your Lanes</h3>
                </div>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    authedFetch('/api/radio/releases', {
                      method: 'POST',
                      body: JSON.stringify({ station, force: true }),
                    })
                      .then((r) => {
                        if (r.releases?.items) {
                          setReleases(r.releases.items);
                          showToast('New releases radar refreshed.');
                        }
                      })
                      .catch((e) => showToast(e.message));
                  }}
                >
                  <RefreshCw size={14} />
                  Scan Now
                </button>
              </div>
              {releases.length === 0 ? (
                <p className="field-hint">
                  Tap Scan Now (or tune in) and Gemini searches the web for new singles, EPs, and album cuts from
                  your artists and adjacent scenes.
                </p>
              ) : (
                <ul className="track-list">
                  {releases.map((rel, i) => (
                    <li key={i} className="track-row" style={{ gridTemplateColumns: '1fr auto' }}>
                      <div>
                        <div className="row-title">{rel.title}</div>
                        <div className="row-sub">
                          {rel.artist}
                          {rel.project ? ` · ${rel.project}` : ''}
                          {rel.released ? ` (${rel.released})` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => {
                          submitCallIn(`${rel.artist} - ${rel.title}`, 'request');
                          setTab('air');
                        }}
                      >
                        Queue Next
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {/* ==================== TAB 4: SETTINGS ==================== */}
      {tab === 'settings' && (
        <section className="settings-stack">
          {/* Spend & YouTube Quota Telemetry Card */}
          {keyStatus && (
            <div className="surface-card" style={{ display: 'grid', gap: 10 }}>
              <div className="deck-status-row">
                <div>
                  <span className="eyebrow">Station Telemetry</span>
                  <div style={{ fontWeight: 700, fontSize: '1.05rem', marginTop: 2 }}>
                    Today’s Spend & YouTube Quota
                  </div>
                </div>
                {keyStatus.ytQuota.usingBackup && (
                  <span className="tag-badge is-new">Backup Key Active</span>
                )}
              </div>
              <div className="telemetry-grid">
                <div className="telemetry-stat">
                  <div className="telemetry-stat-label">Today Est. Total</div>
                  <div className="telemetry-stat-value">{fmtCost(keyStatus.spend?.total || 0)}</div>
                </div>
                <div className="telemetry-stat">
                  <div className="telemetry-stat-label">AI Text (Est.)</div>
                  <div className="telemetry-stat-value">
                    {fmtCost(Math.max(0, (keyStatus.spend?.total || 0) - (keyStatus.spend?.voice || 0)))}
                  </div>
                </div>
                <div className="telemetry-stat">
                  <div className="telemetry-stat-label">Voice TTS (Est.)</div>
                  <div className="telemetry-stat-value">{fmtCost(keyStatus.spend?.voice || 0)}</div>
                </div>
                <div className="telemetry-stat">
                  <div className="telemetry-stat-label">Fresh YT Lookups</div>
                  <div className="telemetry-stat-value">
                    {keyStatus.ytQuota.exhausted ? '0' : `~${keyStatus.ytQuota.leftSongs}`}
                  </div>
                </div>
              </div>
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '0.78rem',
                    color: 'var(--muted)',
                  }}
                >
                  <span>Daily YouTube Quota Remaining</span>
                  <span>{keyStatus.ytQuota.leftUnits.toLocaleString()} / 10,000 units</span>
                </div>
                <div className="quota-bar-track">
                  <div
                    className="quota-bar-fill"
                    style={{
                      width: `${Math.max(0, Math.min(100, (keyStatus.ytQuota.leftUnits / 10000) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Listener Profile ("About Me") & Auto-Updating Memory */}
          <div className="surface-card" style={{ display: 'grid', gap: 12 }}>
            <div>
              <span className="eyebrow">Personalization</span>
              <div style={{ fontWeight: 700, fontSize: '1.05rem', marginTop: 2 }}>
                About Me & Station Memory
              </div>
              <p className="field-hint" style={{ marginTop: 4 }}>
                Paste a quick snapshot of your interests, humor, or routine (e.g., from your Gemini app). Hosts weave
                this naturally into banter, and automatically remember durable notes from your call-ins.
              </p>
            </div>
            <label className="field-label">
              About Me Snapshot
              <textarea
                rows={3}
                value={station.listenerBio || ''}
                onChange={(e) => persistStation({ ...station, listenerBio: e.target.value })}
                placeholder="Night owl, loves late-night drives, sci-fi movies, coffee shops, dry sarcastic humor..."
              />
            </label>
            <label className="field-label">
              Topics to Avoid (hosts & news desk)
              <input
                type="text"
                value={station.avoidTopics || ''}
                onChange={(e) => persistStation({ ...station, avoidTopics: e.target.value })}
                placeholder="e.g., politics, celebrity gossip, sports scores"
              />
            </label>
            <div>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--muted)' }}>
                What the Booth Remembers ({(station.listenerMemory || []).length}/30)
              </div>
              <div className="memory-list">
                {(station.listenerMemory || []).length === 0 ? (
                  <span className="field-hint">
                    No saved memories yet — send a call-in or add a note below.
                  </span>
                ) : (
                  (station.listenerMemory || []).map((mem, idx) => (
                    <span key={`${mem}-${idx}`} className="memory-chip">
                      {mem}
                      <button
                        type="button"
                        aria-label={`Remove memory ${mem}`}
                        onClick={() => {
                          const next = (station.listenerMemory || []).filter((_, i) => i !== idx);
                          persistStation({ ...station, listenerMemory: next }, true);
                        }}
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))
                )}
              </div>
              <form
                className="input-row"
                style={{ marginTop: 10 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = newMemoryInput.trim().slice(0, 180);
                  if (!clean) return;
                  const existing = Array.isArray(station.listenerMemory) ? station.listenerMemory : [];
                  if (!existing.some((x) => norm(x) === norm(clean))) {
                    persistStation({ ...station, listenerMemory: [clean, ...existing].slice(0, 30) }, true);
                  }
                  setNewMemoryInput('');
                }}
              >
                <input
                  type="text"
                  value={newMemoryInput}
                  onChange={(e) => setNewMemoryInput(e.target.value)}
                  placeholder="Add a memory (e.g., Prefers driving beats on Fridays)..."
                />
                <button type="submit" className="btn small">
                  <Plus size={14} />
                  Add
                </button>
              </form>
            </div>
          </div>

          {/* Unlisted YouTube / YouTube Music Playlist Sync */}
          <div className="surface-card" style={{ display: 'grid', gap: 10 }}>
            <div>
              <span className="eyebrow">YouTube Music Sync</span>
              <div style={{ fontWeight: 700, fontSize: '1.05rem', marginTop: 2 }}>
                Sync an Unlisted Playlist
              </div>
              <p className="field-hint" style={{ marginTop: 4 }}>
                Paste any Unlisted or Public YouTube / YT Music playlist link to pull artists straight into your taste
                profile (uses only 1 quota unit per 50 songs, no extra sign-in required).
              </p>
            </div>
            <div className="input-row">
              <input
                type="url"
                value={playlistUrlInput || station.playlistUrl || ''}
                onChange={(e) => setPlaylistUrlInput(e.target.value)}
                placeholder="https://music.youtube.com/playlist?list=PL..."
              />
              <button
                type="button"
                className="btn small primary"
                disabled={syncingPlaylist}
                onClick={handleSyncPlaylist}
              >
                <RefreshCw size={14} className={syncingPlaylist ? 'spin' : ''} />
                {syncingPlaylist ? 'Syncing...' : 'Sync Now'}
              </button>
            </div>
            {station.playlistSyncedAt ? (
              <span className="field-hint">
                Last synced {new Date(station.playlistSyncedAt).toLocaleString()} ·{' '}
                {station.playlistTrackCount || 0} songs scanned.
              </span>
            ) : null}
          </div>

          {/* Account & Migration */}
          <div className="surface-card" style={{ display: 'grid', gap: 14 }}>
            <div className="deck-status-row" style={{ flexWrap: 'wrap' }}>
              <div>
                <span className="eyebrow">Synced Account</span>
                <div style={{ fontWeight: 700, fontSize: '1.05rem', marginTop: 2 }}>
                  {user ? user.email || 'Signed in with Google' : 'Not signed in'}
                </div>
              </div>
              <div className="btn-row">
                {user ? (
                  <button type="button" className="btn small ghost" onClick={signOutStation}>
                    Sign Out
                  </button>
                ) : (
                  <button type="button" className="btn small primary" onClick={handleSignInClick}>
                    Sign in with Google
                  </button>
                )}
              </div>
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn small"
                onClick={() => importInputRef.current?.click()}
                disabled={importingBackup}
              >
                <Upload size={14} />
                {importingBackup ? 'Migrating Backup...' : 'Import Lune FM v1 / v2 Backup JSON'}
              </button>
              <button type="button" className="btn small ghost" onClick={exportFullBackupJson}>
                <Download size={14} />
                Export Backup
              </button>
            </div>
            <p className="field-hint">
              Importing your old Lune FM backup automatically strips every legacy Claude setting, migrates your
              loved/skipped tracks, hosts, notebooks, and caches your existing YouTube song IDs in your account.
            </p>
          </div>

          {/* Server-Stored API Keys Vault */}
          <div className="surface-card" style={{ display: 'grid', gap: 15 }}>
            <span className="eyebrow">Server-Stored API Vault</span>
            <details className="accordion-card">
              <summary>How to get your free Gemini & YouTube keys</summary>
              <div className="accordion-body" style={{ fontSize: '0.9rem', color: 'var(--muted)' }}>
                <div>
                  <strong style={{ color: 'var(--fg)' }}>1. Gemini API key (Song picker, hosts, news & expressive voices)</strong>
                  <p style={{ margin: '4px 0 0' }}>
                    Visit{' '}
                    <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">
                      aistudio.google.com/apikey
                    </a>
                    , sign in, tap <em>Create API key</em>, and paste it below. One key powers everything.
                  </p>
                </div>
                <div>
                  <strong style={{ color: 'var(--fg)' }}>2. YouTube Data API v3 key (Finds the records, free)</strong>
                  <p style={{ margin: '4px 0 0' }}>
                    If you already had a YouTube key from Lune FM v1, paste that exact same key below (remember to
                    remove any old GitHub Pages website referrer restriction on it since the server now makes the
                    requests securely on your behalf!).
                  </p>
                </div>
              </div>
            </details>

            <label className="field-label">
              <span>
                Gemini API Key{' '}
                {keyStatus?.hasGemini && (
                  <span style={{ color: 'var(--good)', fontWeight: 500 }}>
                    (Saved: {keyStatus.masks.geminiKey})
                  </span>
                )}
              </span>
              <input
                type="password"
                value={keyDraft.geminiKey}
                onChange={(e) => setKeyDraft((d) => ({ ...d, geminiKey: e.target.value }))}
                placeholder={
                  keyStatus?.hasGemini ? 'Paste a new key to replace saved key...' : 'AIza... from Google AI Studio'
                }
                autoComplete="off"
              />
            </label>

            <label className="field-label">
              <span>
                Primary YouTube Data API v3 Key{' '}
                {keyStatus?.hasYt && (
                  <span style={{ color: 'var(--good)', fontWeight: 500 }}>
                    (Saved: {keyStatus.masks.ytKey})
                  </span>
                )}
              </span>
              <input
                type="password"
                value={keyDraft.ytKey}
                onChange={(e) => setKeyDraft((d) => ({ ...d, ytKey: e.target.value }))}
                placeholder={keyStatus?.hasYt ? 'Paste a new key to replace saved key...' : 'AIza...'}
                autoComplete="off"
              />
            </label>

            <label className="field-label">
              <span>
                Backup YouTube API Key (optional, doubles daily fresh lookups){' '}
                {keyStatus?.hasYt2 && (
                  <span style={{ color: 'var(--good)', fontWeight: 500 }}>
                    (Saved: {keyStatus.masks.ytKey2})
                  </span>
                )}
              </span>
              <input
                type="password"
                value={keyDraft.ytKey2}
                onChange={(e) => setKeyDraft((d) => ({ ...d, ytKey2: e.target.value }))}
                placeholder="Optional second Google project YouTube key"
                autoComplete="off"
              />
            </label>

            {station.voiceMode === 'chirp' && (
              <label className="field-label">
                <span>
                  Cloud Text-to-Speech Key (optional — leave blank to reuse YouTube key){' '}
                  {keyStatus?.hasTts && (
                    <span style={{ color: 'var(--good)', fontWeight: 500 }}>
                      (Saved: {keyStatus.masks.ttsKey})
                    </span>
                  )}
                </span>
                <input
                  type="password"
                  value={keyDraft.ttsKey}
                  onChange={(e) => setKeyDraft((d) => ({ ...d, ttsKey: e.target.value }))}
                  placeholder="Optional Cloud TTS key"
                  autoComplete="off"
                />
              </label>
            )}

            <div className="btn-row">
              <button
                type="button"
                id="btn-save-keys"
                className="btn small primary"
                disabled={savingKeys}
                onClick={() => handleSaveKeys()}
              >
                {savingKeys ? 'Saving...' : 'Save Keys to Account'}
              </button>
              <button
                type="button"
                id="btn-test-keys"
                className="btn small"
                disabled={testingKeys}
                onClick={handleTestKeys}
              >
                {testingKeys ? 'Testing...' : 'Test Keys & Voices'}
              </button>
            </div>

            {keyTestResults.length > 0 && (
              <div style={{ display: 'grid', gap: 5, fontSize: '0.88rem' }}>
                {keyTestResults.map((r, idx) => (
                  <div key={idx} style={{ color: r.ok ? 'var(--good)' : 'var(--live)' }}>
                    {r.ok ? '✓ Working: ' : '✕ Issue: '}
                    {r.label}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Station Identity, Models & Voices */}
          <div className="surface-card" style={{ display: 'grid', gap: 15 }}>
            <span className="eyebrow">Station Identity, Models & Voices</span>
            <div className="two-col">
              <label className="field-label">
                Station Name
                <input
                  type="text"
                  value={station.stationName}
                  onChange={(e) => persistStation({ ...station, stationName: e.target.value })}
                />
              </label>
              <label className="field-label">
                Frequency (88.1 – 107.9)
                <input
                  type="text"
                  value={station.freq}
                  onChange={(e) => persistStation({ ...station, freq: e.target.value })}
                />
              </label>
            </div>

            <div className="two-col">
              <label className="field-label">
                Your Name (used on air)
                <input
                  type="text"
                  value={station.listenerName}
                  onChange={(e) => persistStation({ ...station, listenerName: e.target.value })}
                />
              </label>
              <label className="field-label">
                Allowed Listener Emails (comma-separated)
                <input
                  type="text"
                  value={(station.allowedEmails || []).join(', ')}
                  onChange={(e) =>
                    persistStation({
                      ...station,
                      allowedEmails: e.target.value
                        .split(',')
                        .map((x) => x.trim().toLowerCase())
                        .filter(Boolean),
                    })
                  }
                  placeholder="your@email.com"
                />
              </label>
            </div>

            <label className="field-label">
              Host Voice Engine
              <select
                value={station.voiceMode}
                onChange={(e) =>
                  persistStation({ ...station, voiceMode: e.target.value as StationProfile['voiceMode'] }, true)
                }
              >
                <option value="expressive">
                  Gemini Expressive Voices (Primary — same Gemini key, laughs & pauses, auto-fallback)
                </option>
                <option value="chirp">Google Cloud Chirp 3 HD Natural Voices</option>
                <option value="browser">Device / Android System Voices (Zero API cost)</option>
                <option value="off">Captions Only (No spoken voices)</option>
              </select>
            </label>

            <div className="two-col">
              <label className="field-label">
                Program Director & Search Model
                <select
                  value={station.directorModel}
                  onChange={(e) => persistStation({ ...station, directorModel: e.target.value }, true)}
                >
                  {GEMINI_DIRECTOR_MODELS.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-label">
                Host Banter & Notebook Model
                <select
                  value={station.hostModel}
                  onChange={(e) => persistStation({ ...station, hostModel: e.target.value }, true)}
                >
                  {GEMINI_HOST_MODELS.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Taste & Variety Controls */}
          <div className="surface-card" style={{ display: 'grid', gap: 15 }}>
            <span className="eyebrow">Your Musical Taste & Rotation Rules</span>

            <label className="field-label">
              Artists You Love
              <textarea
                value={station.artists}
                onChange={(e) => persistStation({ ...station, artists: e.target.value })}
              />
            </label>

            <label className="field-label">
              What You Love About Music
              <textarea
                value={station.tasteNotes}
                onChange={(e) => persistStation({ ...station, tasteNotes: e.target.value })}
              />
            </label>

            <label className="field-label">
              Artists You Never Want to Hear (even on features)
              <textarea
                style={{ minHeight: 62 }}
                value={station.blockedArtists}
                onChange={(e) => persistStation({ ...station, blockedArtists: e.target.value })}
                placeholder="None blocked"
              />
            </label>

            <div className="two-col">
              <label className="field-label">
                Max Plays Per Artist
                <select
                  value={String(station.artistMax)}
                  onChange={(e) => persistStation({ ...station, artistMax: Number(e.target.value) }, true)}
                >
                  <option value="1">1 song</option>
                  <option value="2">2 songs</option>
                  <option value="3">3 songs</option>
                  <option value="4">4 songs</option>
                </select>
              </label>
              <label className="field-label">
                Within Rolling Window
                <select
                  value={String(station.artistHours)}
                  onChange={(e) => persistStation({ ...station, artistHours: Number(e.target.value) }, true)}
                >
                  <option value="0.5">30 minutes</option>
                  <option value="1">1 hour</option>
                  <option value="2">2 hours</option>
                  <option value="3">3 hours</option>
                </select>
              </label>
            </div>

            <label className="switch-row">
              <span>Prefer explicit studio versions over clean/radio edits</span>
              <input
                type="checkbox"
                checked={station.preferExplicit}
                onChange={(e) => persistStation({ ...station, preferExplicit: e.target.checked }, true)}
              />
            </label>

            <label className="switch-row">
              <span>Auto-add artists after I love two of their songs</span>
              <input
                type="checkbox"
                checked={station.growArtists}
                onChange={(e) => persistStation({ ...station, growArtists: e.target.checked }, true)}
              />
            </label>

            <label className="switch-row">
              <span>Daily Hip-Hop & R&B News Briefing (via Google Search)</span>
              <input
                type="checkbox"
                checked={station.briefingOn}
                onChange={(e) => persistStation({ ...station, briefingOn: e.target.checked }, true)}
              />
            </label>

            <label className="switch-row">
              <span>Daily New Releases Radar (via Google Search)</span>
              <input
                type="checkbox"
                checked={station.releasesOn}
                onChange={(e) => persistStation({ ...station, releasesOn: e.target.checked }, true)}
              />
            </label>

            <label className="field-label">
              News Desk Focus
              <textarea
                style={{ minHeight: 72 }}
                value={station.briefFocus}
                onChange={(e) => persistStation({ ...station, briefFocus: e.target.value })}
              />
            </label>

            <label className="field-label">
              Booth Banter Topics
              <textarea
                style={{ minHeight: 72 }}
                value={station.topics}
                onChange={(e) => persistStation({ ...station, topics: e.target.value })}
              />
            </label>

            <label className="field-label">
              Booth House Rules
              <textarea
                style={{ minHeight: 72 }}
                value={station.houseRules}
                onChange={(e) => persistStation({ ...station, houseRules: e.target.value })}
              />
            </label>
          </div>

          {/* Hosts Roster Editor */}
          <div className="surface-card" style={{ display: 'grid', gap: 14 }}>
            <div className="deck-status-row">
              <span className="eyebrow">Booth Hosts ({station.hosts.length})</span>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  if (station.hosts.length >= 8) return showToast('Max 8 hosts on the roster.');
                  const nextHost: HostProfile = {
                    id: `host_${Date.now().toString(36)}`,
                    name: 'New Host',
                    color: HOST_COLORS[station.hosts.length % HOST_COLORS.length],
                    enabled: true,
                    gvoice: GVOICES[station.hosts.length % GVOICES.length][0],
                    grate: 1,
                    delivery: 'Warm, quick-witted radio host.',
                    voiceName: '',
                    pitch: 1,
                    rate: 1,
                    personality: 'Describe their personality, sense of humor, and music lane.',
                    notebook: [],
                  };
                  persistStation({ ...station, hosts: [...station.hosts, nextHost] }, true);
                }}
              >
                <Plus size={14} />
                Add Host
              </button>
            </div>

            <label className="switch-row">
              <span>Hosts evolve their taste notes weekly from your reactions</span>
              <input
                type="checkbox"
                checked={station.hostsGrow}
                onChange={(e) => persistStation({ ...station, hostsGrow: e.target.checked }, true)}
              />
            </label>

            {station.hosts.map((h) => (
              <details key={h.id} className="accordion-card">
                <summary>
                  <span
                    className="host-dot"
                    style={{ '--host-color': h.color, width: 11, height: 11 } as React.CSSProperties}
                  />
                  <span>{h.name}</span>
                  <span style={{ marginLeft: 'auto', fontSize: '0.8rem', color: 'var(--muted)' }}>
                    {h.enabled ? h.gvoice : 'Off roster'}
                    {station.newsHost === h.id ? ' · News Desk' : ''}
                  </span>
                </summary>
                <div className="accordion-body">
                  <div className="two-col">
                    <label className="field-label">
                      Name
                      <input
                        type="text"
                        value={h.name}
                        onChange={(e) =>
                          persistStation({
                            ...station,
                            hosts: station.hosts.map((x) =>
                              x.id === h.id ? { ...x, name: e.target.value } : x
                            ),
                          })
                        }
                      />
                    </label>
                    <label className="field-label">
                      Voice Character
                      <select
                        value={h.gvoice}
                        onChange={(e) =>
                          persistStation(
                            {
                              ...station,
                              hosts: station.hosts.map((x) =>
                                x.id === h.id ? { ...x, gvoice: e.target.value } : x
                              ),
                            },
                            true
                          )
                        }
                      >
                        {GVOICES.map(([vName, desc, gender]) => (
                          <option key={vName} value={vName}>
                            {vName} — {desc} ({gender === 'f' ? 'female' : 'male'})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="field-label">
                    Personality & Musical Lane
                    <textarea
                      value={h.personality}
                      onChange={(e) =>
                        persistStation({
                          ...station,
                          hosts: station.hosts.map((x) =>
                            x.id === h.id ? { ...x, personality: e.target.value } : x
                          ),
                        })
                      }
                    />
                  </label>

                  <label className="field-label">
                    Expressive Voice Delivery Style
                    <input
                      type="text"
                      value={h.delivery}
                      onChange={(e) =>
                        persistStation({
                          ...station,
                          hosts: station.hosts.map((x) =>
                            x.id === h.id ? { ...x, delivery: e.target.value } : x
                          ),
                        })
                      }
                    />
                  </label>

                  <label className="field-label">
                    Lately Digging Into
                    <textarea
                      style={{ minHeight: 62 }}
                      value={h.lately || ''}
                      placeholder="Evolves automatically after a week of shows (or type a direction here)..."
                      onChange={(e) =>
                        persistStation({
                          ...station,
                          hosts: station.hosts.map((x) =>
                            x.id === h.id ? { ...x, lately: e.target.value } : x
                          ),
                        })
                      }
                    />
                  </label>

                  <div className="two-col">
                    <label className="switch-row">
                      <span>Active on roster</span>
                      <input
                        type="checkbox"
                        checked={h.enabled}
                        onChange={(e) => {
                          if (!e.target.checked && station.hosts.filter((x) => x.enabled).length <= 1) {
                            return showToast('Keep at least one active host.');
                          }
                          persistStation(
                            {
                              ...station,
                              hosts: station.hosts.map((x) =>
                                x.id === h.id ? { ...x, enabled: e.target.checked } : x
                              ),
                            },
                            true
                          );
                        }}
                      />
                    </label>

                    <label className="switch-row">
                      <span>Anchors the news desk</span>
                      <input
                        type="radio"
                        name="newsDeskHost"
                        checked={station.newsHost === h.id}
                        onChange={() => persistStation({ ...station, newsHost: h.id }, true)}
                      />
                    </label>
                  </div>

                  {h.notebook?.length > 0 && (
                    <div style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
                      <span className="eyebrow">Current Notebook</span>
                      <ul style={{ margin: '6px 0 0', paddingLeft: '1.1em' }}>
                        {h.notebook.map((n, i) => (
                          <li key={i}>{n}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="btn-row">
                    <button type="button" className="btn small" onClick={() => previewHostVoice(h)}>
                      <Volume2 size={14} />
                      Hear {h.name}
                    </button>
                    {h.notebook?.length > 0 && (
                      <button
                        type="button"
                        className="btn small ghost"
                        onClick={() =>
                          persistStation(
                            {
                              ...station,
                              hosts: station.hosts.map((x) =>
                                x.id === h.id ? { ...x, notebook: [] } : x
                              ),
                            },
                            true
                          )
                        }
                      >
                        Clear Notebook
                      </button>
                    )}
                  </div>
                </div>
              </details>
            ))}
          </div>

          {/* Shows Schedule Editor */}
          <div className="surface-card" style={{ display: 'grid', gap: 14 }}>
            <div className="deck-status-row">
              <span className="eyebrow">Shows Schedule ({station.schedule.length})</span>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  if (station.schedule.length >= 12) return showToast('Max 12 shows.');
                  const nextShow: ShowBlock = {
                    id: `show_${Date.now().toString(36)}`,
                    name: 'New Show',
                    start: 20,
                    hosts: [station.hosts[0]?.id || 'jules'],
                    talk: 'balanced',
                    about: 'Describe the mood, era, and energy of this show.',
                  };
                  persistStation({ ...station, schedule: [...station.schedule, nextShow] }, true);
                }}
              >
                <Plus size={14} />
                Add Show
              </button>
            </div>

            {station.schedule
              .slice()
              .sort((a, b) => a.start - b.start)
              .map((sh) => (
                <details key={sh.id} className="accordion-card">
                  <summary>
                    <span>{sh.name}</span>
                    <span style={{ marginLeft: 'auto', fontSize: '0.8rem', color: 'var(--muted)' }}>
                      {sh.days?.length === 1
                        ? `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][sh.days[0]]} · `
                        : ''}
                      {fmtHour(sh.start)}
                    </span>
                  </summary>
                  <div className="accordion-body">
                    <div className="two-col">
                      <label className="field-label">
                        Show Name
                        <input
                          type="text"
                          value={sh.name}
                          onChange={(e) =>
                            persistStation({
                              ...station,
                              schedule: station.schedule.map((x) =>
                                x.id === sh.id ? { ...x, name: e.target.value } : x
                              ),
                            })
                          }
                        />
                      </label>
                      <label className="field-label">
                        Start Hour
                        <select
                          value={sh.start}
                          onChange={(e) =>
                            persistStation(
                              {
                                ...station,
                                schedule: station.schedule.map((x) =>
                                  x.id === sh.id ? { ...x, start: Number(e.target.value) } : x
                                ),
                              },
                              true
                            )
                          }
                        >
                          {Array.from({ length: 24 }, (_, hr) => (
                            <option key={hr} value={hr}>
                              {fmtHour(hr)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="two-col">
                      <label className="field-label">
                        Airs On
                        <select
                          value={sh.days?.length === 1 ? String(sh.days[0]) : 'all'}
                          onChange={(e) => {
                            const val = e.target.value;
                            persistStation(
                              {
                                ...station,
                                schedule: station.schedule.map((x) =>
                                  x.id === sh.id
                                    ? { ...x, days: val === 'all' ? undefined : [Number(val)] }
                                    : x
                                ),
                              },
                              true
                            );
                          }}
                        >
                          <option value="all">Every Day</option>
                          <option value="5">Fridays Only (+ On-Demand)</option>
                          <option value="6">Saturdays Only (+ On-Demand)</option>
                          <option value="0">Sundays Only (+ On-Demand)</option>
                        </select>
                      </label>

                      <label className="field-label">
                        Talk Pacing
                        <select
                          value={sh.talk}
                          onChange={(e) =>
                            persistStation(
                              {
                                ...station,
                                schedule: station.schedule.map((x) =>
                                  x.id === sh.id
                                    ? { ...x, talk: e.target.value as ShowBlock['talk'] }
                                    : x
                                ),
                              },
                              true
                            )
                          }
                        >
                          <option value="chatty">Chatty (More booth banter)</option>
                          <option value="balanced">Balanced</option>
                          <option value="light">Mostly Music</option>
                        </select>
                      </label>
                    </div>

                    <label className="field-label">
                      Show Direction & Sound
                      <textarea
                        value={sh.about}
                        onChange={(e) =>
                          persistStation({
                            ...station,
                            schedule: station.schedule.map((x) =>
                              x.id === sh.id ? { ...x, about: e.target.value } : x
                            ),
                          })
                        }
                      />
                    </label>

                    <div className="chip-bar">
                      {station.hosts.map((h) => {
                        const checked = (sh.hosts || []).includes(h.id);
                        return (
                          <button
                            key={h.id}
                            type="button"
                            className={`chip ${checked ? 'active' : ''}`}
                            onClick={() => {
                              const set = new Set(sh.hosts || []);
                              if (checked) {
                                if (set.size <= 1) return showToast('Keep at least one host on a show.');
                                set.delete(h.id);
                              } else set.add(h.id);
                              persistStation(
                                {
                                  ...station,
                                  schedule: station.schedule.map((x) =>
                                    x.id === sh.id ? { ...x, hosts: [...set] } : x
                                  ),
                                },
                                true
                              );
                            }}
                          >
                            <span
                              className="host-dot"
                              style={{ '--host-color': h.color } as React.CSSProperties}
                            />
                            {h.name}
                          </button>
                        );
                      })}
                    </div>

                    {station.schedule.length > 1 && (
                      <div>
                        <button
                          type="button"
                          className="btn small ghost"
                          onClick={() =>
                            persistStation(
                              {
                                ...station,
                                schedule: station.schedule.filter((x) => x.id !== sh.id),
                              },
                              true
                            )
                          }
                        >
                          Remove Show
                        </button>
                      </div>
                    )}
                  </div>
                </details>
              ))}
          </div>
        </section>
      )}

      {/* Hidden File Input for Lune FM v1/v2 Backup Import */}
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImportLegacyOrV2Backup(f);
          e.target.value = '';
        }}
      />

      {/* Quick Show & Mood Switcher Modal */}
      {showSwitcherModal && (
        <div className="modal-backdrop" onClick={() => setShowSwitcherModal(false)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="deck-status-row">
              <h3 style={{ margin: 0, fontFamily: 'var(--f-display)', fontSize: '1.45rem' }}>
                Switch Show or Custom Vibe
              </h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowSwitcherModal(false)}
              >
                <X size={18} />
              </button>
            </div>

            <form
              className="input-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (customMoodInput.trim()) {
                  switchShowOrMood(overrideBlockId, customMoodInput.trim());
                }
              }}
            >
              <input
                type="text"
                value={customMoodInput}
                onChange={(e) => setCustomMoodInput(e.target.value)}
                placeholder="Type any custom mood, era, or seed vibe..."
              />
              <button type="submit" className="btn small primary">
                Spin
              </button>
            </form>

            <div className="chip-bar">
              {QUICK_MOOD_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="chip"
                  onClick={() => switchShowOrMood(null, p.mood)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'grid', gap: 8 }}>
              <span className="eyebrow">Station Shows</span>
              {station.schedule
                .slice()
                .sort((a, b) => a.start - b.start)
                .map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={`btn ${activeBlock.id === b.id && !customMood ? 'primary' : ''}`}
                    style={{ justifyContent: 'space-between' }}
                    onClick={() => switchShowOrMood(b.id, '')}
                  >
                    <span>{b.name}</span>
                    <span style={{ fontSize: '0.8rem', opacity: 0.8 }}>
                      {blockHostIds(b).map(hostName).join(', ')}
                    </span>
                  </button>
                ))}
              {(overrideBlockId || customMood) && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => switchShowOrMood(null, '')}
                >
                  Reset to Live Clock Schedule
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== CAR MODE & ANDROID POCKET / OLED DIM OVERLAY ==================== */}
      {carMode && (
        <div
          className={`car-overlay ${oledDim ? 'oled-dim' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label="Car Mode"
        >
          <div className="car-top">
            <div className="mic-pill">
              <span className={`mic-led ${speakingHostId && !paused ? 'active' : ''}`} />
              <span>
                {customMood ? 'Custom Crate' : activeBlock.name} · {station.freq} FM
              </span>
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn small"
                onClick={() => setOledDim((d) => !d)}
                title="Pure black OLED dim for night driving or unlocked pocket listening"
              >
                <Moon size={15} />
                {oledDim ? 'Brighten' : 'OLED Dim'}
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setCarMode(false);
                  setOledDim(false);
                }}
              >
                Exit
              </button>
            </div>
          </div>

          <div className="car-now" aria-live="polite">
            <span className="eyebrow" style={{ color: 'var(--accent)', fontSize: '0.82rem' }}>
              {!onAir
                ? 'Off Air'
                : paused
                ? 'Paused'
                : statusLabel
                ? statusLabel
                : currentTrack
                ? 'Now Playing'
                : 'On the Mic'}
            </span>
            <div className="car-title">
              {displayedTrack ? displayedTrack.title : station.stationName}
            </div>
            <div className="car-artist">
              {displayedTrack
                ? displayedTrack.artist
                : onAir
                ? activeBlock.name
                : 'Tap Tune In below'}
            </div>
            {speakingHostId && !paused && (
              <div style={{ color: 'var(--muted)', fontSize: '1.05rem', fontWeight: 600 }}>
                {hostName(speakingHostId)} on the mic
              </div>
            )}
          </div>

          <div className="car-pad">
            <div className="car-verdict-grid">
              <button
                type="button"
                className={`car-btn ${currentTrack?.verdict === 'love' ? 'active' : ''}`}
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleVerdict(currentTrack, 'love')}
              >
                Love it
              </button>
              <button
                type="button"
                className={`car-btn ${currentTrack?.verdict === 'more' ? 'active' : ''}`}
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleVerdict(currentTrack, 'more')}
              >
                More like
              </button>
              <button
                type="button"
                className={`car-btn ${currentTrack?.verdict === 'skip' ? 'active' : ''}`}
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleVerdict(currentTrack, 'skip')}
              >
                Skip song
              </button>
            </div>

            <div className="car-transport-grid">
              <button type="button" className="car-btn big primary" onClick={togglePlayPause}>
                {!onAir ? 'Tune In' : paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="car-btn big" disabled={!onAir} onClick={skipCurrent}>
                Next
              </button>
              <button
                type="button"
                className={`car-btn big ${micRecording ? 'active' : ''}`}
                onClick={() => toggleMicCallIn('request')}
                title="Voice Request"
              >
                <Mic size={26} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Docked Mini-Player Bar when browsing other tabs */}
      {onAir && tab !== 'air' && displayedTrack && (
        <div className="mini-player" role="region" aria-label="Mini player">
          <div className="mini-progress-rail">
            <div
              className="mini-progress-fill"
              style={{
                width:
                  trackProgress.duration > 0
                    ? `${Math.min(100, (trackProgress.current / trackProgress.duration) * 100)}%`
                    : '0%',
              }}
            />
          </div>
          <div className="mini-player-inner">
            {displayedTrack.albumArt ? (
              <img className="mini-art" src={displayedTrack.albumArt} alt="" />
            ) : (
              <div className="mini-art" />
            )}
            <button type="button" className="mini-meta" onClick={() => setTab('air')}>
              <div className="mini-title">{displayedTrack.title}</div>
              <div className="mini-artist">
                {displayedTrack.artist}
                {displayedTrack.mood ? ` · ${displayedTrack.mood}` : ''}
              </div>
            </button>
            <div className="mini-actions">
              {currentTrack && (
                <button
                  type="button"
                  className={`mini-btn ${currentTrack.verdict === 'love' ? 'active' : ''}`}
                  aria-label="Love track"
                  onClick={() => toggleVerdict(currentTrack, 'love')}
                >
                  <Heart
                    size={15}
                    fill={currentTrack.verdict === 'love' ? 'currentColor' : 'none'}
                  />
                </button>
              )}
              <button
                type="button"
                className="mini-btn primary"
                aria-label={paused ? 'Resume' : 'Pause'}
                onClick={togglePlayPause}
              >
                {paused ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />}
              </button>
              <button
                type="button"
                className="mini-btn"
                aria-label="Skip track"
                onClick={skipCurrent}
              >
                <SkipForward size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Navigation Bar */}
      <nav className="bottom-nav" aria-label="Main navigation">
        <div className="bottom-nav-inner">
          <button
            type="button"
            id="nav-tab-air"
            className={`nav-tab ${tab === 'air' ? 'on' : ''}`}
            onClick={() => setTab('air')}
          >
            <Radio size={17} />
            On Air
          </button>
          <button
            type="button"
            id="nav-tab-shows"
            className={`nav-tab ${tab === 'shows' ? 'on' : ''}`}
            onClick={() => setTab('shows')}
          >
            <Compass size={17} />
            Shows
          </button>
          <button
            type="button"
            id="nav-tab-library"
            className={`nav-tab ${tab === 'library' ? 'on' : ''}`}
            onClick={() => setTab('library')}
          >
            <Library size={17} />
            Library
          </button>
          <button
            type="button"
            id="nav-tab-settings"
            className={`nav-tab ${tab === 'settings' ? 'on' : ''}`}
            onClick={() => setTab('settings')}
          >
            <SettingsIcon size={17} />
            Settings
          </button>
        </div>
      </nav>

      {/* Toast Notification */}
      {toastMsg && (
        <div className="toast-banner" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
