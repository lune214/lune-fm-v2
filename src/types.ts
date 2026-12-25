export type VoiceMode = 'expressive' | 'chirp' | 'browser' | 'off';
export type Verdict = 'love' | 'more' | 'skip';
export type TalkLevel = 'chatty' | 'balanced' | 'light';
export type SongMood =
  | 'late-night'
  | 'hype'
  | 'chill'
  | 'melancholy'
  | 'groove'
  | 'nostalgic'
  | 'dreamy';

export interface RequestTake {
  stance: 'loved' | 'teased' | 'split';
  summary: string;
  hostNotes?: { hostId: string; note: string }[];
}

export interface HostProfile {
  id: string;
  name: string;
  color: string;
  enabled: boolean;
  gvoice: string;
  grate: number;
  delivery: string;
  voiceName: string;
  pitch: number;
  rate: number;
  personality: string;
  lately?: string;
  latelyAt?: number;
  latelyChange?: string;
  notebook: string[];
}

export interface ShowBlock {
  id: string;
  name: string;
  start: number; // 0 - 23
  days?: number[]; // 0=Sun..6=Sat; empty or undefined = every day
  hosts: string[];
  talk: TalkLevel;
  about: string;
}

export interface StationProfile {
  ownerId: string;
  ownerEmail: string;
  stationName: string;
  freq: string;
  listenerName: string;
  artists: string;
  blockedArtists: string;
  autoAdded: string[];
  tasteNotes: string;
  topics: string;
  houseRules: string;
  briefFocus: string;
  briefingOn: boolean;
  releasesOn: boolean;
  preferExplicit: boolean;
  growArtists: boolean;
  hostsGrow: boolean;
  artistMax: number;
  artistHours: number;
  voiceMode: VoiceMode;
  directorModel: string;
  hostModel: string;
  newsHost: string;
  allowedEmails: string[];
  hosts: HostProfile[];
  schedule: ShowBlock[];
  listenerBio?: string;
  avoidTopics?: string;
  listenerMemory?: string[];
  playlistUrl?: string;
  playlistSyncedAt?: number;
  playlistTrackCount?: number;
  updatedAt: number;
}

export interface RadioTrack {
  id: string;
  artist: string;
  title: string;
  album?: string;
  year?: string;
  albumArt?: string;
  durationSec?: number;
  explicit?: boolean;
  metadataVerified?: boolean;
  tag: string;
  mood?: SongMood;
  why: string;
  pickedBy: string;
  request?: string | null;
  requestTake?: RequestTake | null;
  verdict?: Verdict | null;
  videoIds?: string[];
  vi?: number;
  playedAt?: number;
  cut?: boolean;
  status?: 'queued' | 'playing' | 'played' | 'missing';
}

export interface DialogueLine {
  host: string;
  say: string;
  speak?: string;
  news?: boolean;
  final?: boolean;
  over?: boolean;
  canned?: boolean;
  audioPromise?: Promise<AudioClip | null> | null;
}

export interface AudioClip {
  base64: string;
  mimeType: string;
  buffer?: AudioBuffer | null;
  objectUrl?: string;
}

export interface BriefingItem {
  category: string;
  headline: string;
  detail: string;
  url: string;
}

export interface DailyBriefing {
  date: string;
  script: string;
  items: BriefingItem[];
  host: string;
  aired: boolean;
  cost?: number;
}

export interface ReleaseItem {
  artist: string;
  title: string;
  project: string;
  released: string;
}

export interface TrackFeedbackDoc {
  id?: string;
  ownerId: string;
  trackKey: string;
  artist: string;
  title: string;
  verdict: Verdict;
  videoId: string;
  albumArt: string;
  album: string;
  year: string;
  createdAt: number;
  updatedAt: number;
}

export interface PlayRecordDoc {
  id?: string;
  ownerId: string;
  trackKey: string;
  artist: string;
  title: string;
  videoId: string;
  albumArt: string;
  showId: string;
  showName: string;
  pickedBy: string;
  tag: string;
  playedAt: number;
}

export interface BroadcastSessionDoc {
  id?: string;
  ownerId: string;
  showId: string;
  showName: string;
  date: string;
  startedAt: number;
  lastAt: number;
  notebooked: boolean;
  cost: number;
  tracks: {
    artist: string;
    title: string;
    tag: string;
    pickedBy: string;
    verdict?: Verdict | null;
    videoId?: string;
    albumArt?: string;
    request?: string | null;
  }[];
  log: { h: string; t: string }[];
}

export interface KeyStatusResponse {
  hasGemini: boolean;
  hasYt: boolean;
  hasYt2: boolean;
  hasTts: boolean;
  masks: {
    geminiKey: string;
    ytKey: string;
    ytKey2: string;
    ttsKey: string;
  };
  ytQuota: {
    leftSongs: number;
    leftUnits: number;
    exhausted: boolean;
    usingBackup: boolean;
    hasBackup: boolean;
  };
  spend: {
    total: number;
    voice: number;
  };
}
