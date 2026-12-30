import { HostProfile, ShowBlock, StationProfile } from './types';

// Curated non-purple hi-fi console accent colors for each host
export const HOST_COLORS = [
  '#e59a45', // Warm amber (Jules)
  '#df6456', // Studio coral red (Dez)
  '#3bb39b', // Seafoam jade (Ada)
  '#4f96d8', // Ice steel blue (Milo)
  '#d4b04c', // Vintage brass gold (Nova)
  '#6cb875', // Moss green
  '#d9804e', // Copper rust
  '#56b4c2', // Turntable cyan
];

export const GVOICES: [string, string, 'm' | 'f'][] = [
  ['Achernar', 'soft', 'f'],
  ['Achird', 'friendly', 'm'],
  ['Algenib', 'gravelly', 'm'],
  ['Algieba', 'smooth', 'm'],
  ['Alnilam', 'firm', 'm'],
  ['Aoede', 'breezy', 'f'],
  ['Autonoe', 'bright', 'f'],
  ['Callirrhoe', 'easy-going', 'f'],
  ['Charon', 'informative', 'm'],
  ['Despina', 'smooth', 'f'],
  ['Enceladus', 'breathy', 'm'],
  ['Erinome', 'clear', 'f'],
  ['Fenrir', 'excitable', 'm'],
  ['Gacrux', 'mature', 'f'],
  ['Iapetus', 'clear', 'm'],
  ['Kore', 'firm', 'f'],
  ['Laomedeia', 'upbeat', 'f'],
  ['Leda', 'youthful', 'f'],
  ['Orus', 'firm', 'm'],
  ['Puck', 'upbeat', 'm'],
  ['Pulcherrima', 'forward', 'f'],
  ['Rasalgethi', 'informative', 'm'],
  ['Sadachbia', 'lively', 'm'],
  ['Sadaltager', 'knowledgeable', 'm'],
  ['Schedar', 'even', 'm'],
  ['Sulafat', 'warm', 'f'],
  ['Umbriel', 'easy-going', 'm'],
  ['Vindemiatrix', 'gentle', 'f'],
  ['Zephyr', 'bright', 'f'],
  ['Zubenelgenubi', 'casual', 'm'],
];

export const GEMINI_DIRECTOR_MODELS: [string, string][] = [
  ['gemini-3.8-flash', 'Gemini 3.8 Flash (Recommended — smart discovery + Google Search)'],
  ['gemini-3.6-flash', 'Gemini 3.6 Flash (Balanced)'],
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite (Fastest & lowest cost)'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen (Frontier curation)'],
];

export const GEMINI_HOST_MODELS: [string, string][] = [
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite (Recommended — instant banter & cheapest)'],
  ['gemini-3.8-flash', 'Gemini 3.8 Flash (Richer banter)'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen (Frontier wit)'],
];

export const DEFAULT_HOSTS: HostProfile[] = [
  {
    id: 'jules',
    name: 'Jules',
    color: HOST_COLORS[0],
    enabled: true,
    gvoice: 'Algieba',
    grate: 1,
    voiceName: '',
    pitch: 1,
    rate: 1,
    delivery: 'Smooth, warm late-night radio voice. Relaxed and unhurried, with a smile in it. Chuckles easily.',
    personality:
      'The anchor. Smooth late-night R&B voice, warm and unhurried. Obsessed with studio craft: who produced it, the vocal layering, what classic record got flipped. Plays cool referee when Dez and Milo spiral, laughing the whole time. Music lane: intimate R&B, slow jams, quiet storm, lush duets.',
    notebook: [],
  },
  {
    id: 'dez',
    name: 'Dez',
    color: HOST_COLORS[1],
    enabled: true,
    gvoice: 'Puck',
    grate: 1.06,
    voiceName: '',
    pitch: 1.1,
    rate: 1.07,
    delivery: 'Hype hip-hop DJ energy. Loud, quick and playful. Laughs at his own jokes and gets worked up about a good beat.',
    personality:
      'Hype energy. Quick-witted, playful, lives for drum pockets, beat switches, and hungry verses. Takes it hilariously personally when one of his picks gets skipped, and hypes it up when Lune hits Love It. Music lane: hip-hop from melodic rap and boom bap to rising underground spitters.',
    notebook: [],
  },
  {
    id: 'ada',
    name: 'Ada',
    color: HOST_COLORS[2],
    enabled: true,
    gvoice: 'Kore',
    grate: 1,
    voiceName: '',
    pitch: 1.04,
    rate: 1,
    delivery: 'Cool, calm and dry. Deadpan and low-key, with a sly little smile in her voice when she wins an argument.',
    personality:
      'Cool, razor-sharp, and dry. Never raises her voice and still wins every booth debate in one sentence. Deeply plugged into Lagos, London, and diaspora scenes, and anchors the daily news desk. Music lane: Afro-R&B, alté, Afrobeats, UK soul, and Canadian R&B.',
    notebook: [],
  },
  {
    id: 'milo',
    name: 'Milo',
    color: HOST_COLORS[3],
    enabled: true,
    gvoice: 'Fenrir',
    grate: 1.04,
    voiceName: '',
    pitch: 1.16,
    rate: 1.05,
    delivery: 'Excited nerd energy. Quick and animated, and his voice climbs when he gets going on a tangent.',
    personality:
      'The booth crate-hacker and nerd. Connects synth patches and chord changes to anime, retro games, and weird tech. Drops terrible puns, gets roasted by Ada and Dez, and thrives on finding bedroom artists six months before they blow up. Music lane: alt-R&B, internet-born soul, lo-fi grooves, soulful soundtracks.',
    notebook: [],
  },
  {
    id: 'nova',
    name: 'Nova',
    color: HOST_COLORS[4],
    enabled: true,
    gvoice: 'Sulafat',
    grate: 0.96,
    voiceName: '',
    pitch: 0.9,
    rate: 0.95,
    delivery: 'Soulful and a little dramatic, like reading poetry at a jazz bar. Slower, smoky and expressive.',
    personality:
      'Old-soul vinyl collector and jazz head. Speaks with smoky, slightly poetic flair that the crew teases her about—right until she drops the funniest deadpan one-liner in the room. Knows every Rhodes chord and sample lineage. Music lane: neo-soul, modern jazz, jazz-rap crossovers, and classic soul pressings.',
    notebook: [],
  },
];

export const DEFAULT_SCHEDULE: ShowBlock[] = [
  {
    id: 'wakeup',
    name: 'The Wake Up',
    start: 6,
    hosts: ['jules', 'dez', 'ada'],
    talk: 'chatty',
    about:
      'The morning table. Full trio chemistry, lively back-and-forth, and a warm blend of beloved favorites and fresh finds that eases from coffee tempo into head-nod grooves.',
  },
  {
    id: 'fresh',
    name: 'Fresh Finds',
    start: 11,
    hosts: ['milo', 'ada'],
    talk: 'balanced',
    about:
      'Discovery radar. At least four out of five spins are rising or under-the-radar artists Lune probably has not heard yet, branching off beloved textures across R&B, alté, and melodic hip-hop.',
  },
  {
    id: 'fridaydrop',
    name: 'Friday New Music Drop',
    start: 14,
    days: [5], // Fridays! Also launchable on-demand any day
    hosts: ['dez', 'ada', 'milo'],
    talk: 'chatty',
    about:
      'Friday release radar. Spotlights brand-new singles, EPs, and standout album cuts from the last few weeks across hip-hop, R&B, and the diaspora, with first-listen booth reactions.',
  },
  {
    id: 'cratesessions',
    name: 'Sunday Crate Sessions',
    start: 13,
    days: [0], // Sundays! Also launchable on-demand any day
    hosts: ['nova', 'jules'],
    talk: 'balanced',
    about:
      'Deep wax, Rhodes keys, and lineage. Warm neo-soul, jazz-rap crossovers, live-room R&B, and the original soul records behind classic hip-hop samples.',
  },
  {
    id: 'rewind',
    name: 'Rewind',
    start: 16,
    hosts: ['nova', 'dez'],
    talk: 'balanced',
    about:
      'Throwbacks and catalog cornerstones. Classic cuts and deeper album tracks mostly seven or more years old, connecting eras, producers, and sample flips.',
  },
  {
    id: 'afterhours',
    name: 'After Hours',
    start: 21,
    hosts: ['jules', 'nova'],
    talk: 'light',
    about:
      'Late-night low glow. Intimate R&B, atmospheric slow jams, mellow neo-soul, and nocturnal jazz. Unhurried music flow with soft, low-key studio intros.',
  },
];

export const QUICK_MOOD_PRESETS = [
  {
    label: 'Lagos to London Alté Night',
    mood: 'Atmospheric Afro-R&B, alté, and UK soul with warm percussion and intimate dual vocals',
    hosts: ['ada', 'jules'],
  },
  {
    label: 'Velvet 2AM Duets & Slow Jams',
    mood: 'Nocturnal, melodic R&B deep cuts where two voices share an intimate register',
    hosts: ['jules', 'nova'],
  },
  {
    label: 'Jazz-Rap & Dusty Rhodes',
    mood: 'Soulful jazz-infused hip-hop, Robert Glasper / Mac Miller / Isaiah Rashad textures, warm live keys',
    hosts: ['nova', 'dez'],
  },
  {
    label: 'Under-100K Underground Radar',
    mood: 'Brand-new and emerging R&B and melodic hip-hop artists before they blow up',
    hosts: ['milo', 'ada'],
  },
];

export function createDefaultStation(uid = '', email = ''): StationProfile {
  return {
    ownerId: uid,
    ownerEmail: email,
    stationName: 'Lune FM',
    freq: '88.7',
    listenerName: 'Lune',
    artists:
      'Brent Faiyaz, Lucky Daye, dvsn, GIVĒON, Ovi Wood, Odeal, Isaiah Falls, Olivia Dean, Mac Miller, Kendrick Lamar, 6LACK, Isaiah Rashad, Robert Glasper',
    blockedArtists: '',
    autoAdded: [],
    tasteNotes:
      'R&B at the core with a deep hip-hop foundation. Loves the most melodic, atmospheric cuts in any catalog, and songs where two voices share the same intimate register. Strong Nigerian and diaspora thread. Into jazz and vinyl culture. Likes finding artists before they blow up.',
    topics:
      'tech and gadgets, anime, video games, snack and food hot takes, silly would-you-rather questions, movies and shows, music gear and production, weird hypotheticals',
    houseRules:
      "Keep it fun and loose. Light cursing is fine. Tease each other all you want, but be good to the listener: never compare them to anyone, never rush them, always use their name. No jokes about real people's looks or identities.",
    briefFocus:
      "Don't center the news on Kendrick Lamar, 6LACK, dvsn or Isaiah Rashad. Cover similar artists and the whole hip-hop and R&B world: new music, tours and shows, movies and TV, fashion and culture.",
    briefingOn: true,
    releasesOn: true,
    preferExplicit: true,
    growArtists: true,
    hostsGrow: true,
    artistMax: 2,
    artistHours: 1,
    voiceMode: 'expressive',
    directorModel: 'gemini-3.8-flash',
    hostModel: 'gemini-3.5-flash-lite',
    newsHost: 'ada',
    allowedEmails: email ? [email.toLowerCase()] : [],
    hosts: JSON.parse(JSON.stringify(DEFAULT_HOSTS)),
    schedule: JSON.parse(JSON.stringify(DEFAULT_SCHEDULE)),
    updatedAt: Date.now(),
  };
}

export const norm = (s: string) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const trackKey = (t: { artist: string; title: string }) => `${norm(t.artist)}|${norm(t.title)}`;

export const mainArtist = (artist: string) =>
  norm(String(artist || '').split(/\s*(?:,|&|\bx\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b)\s*/i)[0]) ||
  norm(artist);

export const coreTitle = (title: string) =>
  norm(
    String(title || '')
      .replace(/[([]\s*(?:feat\.?|ft\.?|featuring|with)\b[^)\]]*[)\]]/gi, '')
      .replace(
        /[([]\s*(?:explicit|dirty|clean|censored|edited|uncensored|radio edit|album version|single version|official (?:audio|music video|video)|lyric video|visuali[sz]er|bonus track|deluxe(?: edition)?)\s*[)\]]/gi,
        ''
      )
      .replace(/\s*[-–—]\s*(?:explicit|dirty|clean|censored|edited|radio edit|single version|album version)\s*$/i, '')
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
  );

export const coreTrackKey = (t: { artist: string; title: string }) =>
  `${mainArtist(t.artist)}|${coreTitle(t.title) || norm(t.title)}`;

export function creditedArtists(t: { artist: string; title: string }): string[] {
  const feat =
    (String(t.title || '').match(/[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]/i) || [])[1] || '';
  const names = [
    t.artist,
    ...String(t.artist || '').split(/\s*(?:,|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b)\s*/i),
    ...feat.split(/\s*(?:,|&|\band\b)\s*/i),
  ];
  return [...new Set(names.map((x) => String(x || '').trim()).filter(Boolean))];
}

export function isTrackBlocked(t: { artist: string; title: string }, blockedArtistsCsv: string): string {
  const blocked = new Set(
    String(blockedArtistsCsv || '')
      .split(',')
      .map((x) => norm(x))
      .filter(Boolean)
  );
  if (!blocked.size) return '';
  return creditedArtists(t).find((n) => blocked.has(norm(n))) || '';
}

export function fmtHour(h: number): string {
  const x = ((Math.round(h) % 24) + 24) % 24;
  return x === 0 ? 'Midnight' : x === 12 ? 'Noon' : `${x % 12} ${x < 12 ? 'AM' : 'PM'}`;
}

export function fmtCost(c: number): string {
  if (!c || c <= 0) return 'nothing yet';
  if (c < 0.01) return 'under 1¢';
  if (c < 1) return `${Math.round(c * 100)}¢`;
  return `$${c.toFixed(2)}`;
}

export function resolveScheduledBlock(schedule: ShowBlock[], now = new Date()): ShowBlock {
  const day = now.getDay();
  const todays = schedule
    .filter((b) => !b.days || !b.days.length || b.days.includes(day))
    .sort((a, b) => a.start - b.start);
  const list = todays.length ? todays : schedule.slice().sort((a, b) => a.start - b.start);
  if (!list.length) return DEFAULT_SCHEDULE[0];
  const h = now.getHours() + now.getMinutes() / 60;
  let cur = list[list.length - 1];
  for (const b of list) {
    if (h >= b.start) cur = b;
  }
  return cur;
}

export function nextScheduledBlock(schedule: ShowBlock[], current: ShowBlock, now = new Date()): ShowBlock {
  const day = now.getDay();
  const list = schedule
    .filter((b) => !b.days || !b.days.length || b.days.includes(day))
    .sort((a, b) => a.start - b.start);
  if (!list.length) return current;
  const idx = list.findIndex((x) => x.id === current.id);
  return idx >= 0 ? list[(idx + 1) % list.length] : list[0];
}

export function ytmLink(t: { artist: string; title: string; videoId?: string; videoIds?: string[]; vi?: number }): string {
  const vid = t.videoId || (t.videoIds && t.videoIds[t.vi || 0]);
  return vid
    ? `https://music.youtube.com/watch?v=${encodeURIComponent(vid)}`
    : `https://music.youtube.com/search?q=${encodeURIComponent(`${t.artist} ${t.title}`)}`;
}
