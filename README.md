# Lune FM v2 (88.7 FM)

Personal late-night hi-fi radio station for R&B, hip-hop, Afro-R&B / alté, neo-soul, and deep crate discovery — powered 100% by **Gemini** and **YouTube** with real multi-device account sync.

## Highlights

- **100% Gemini Brain & Voices (Zero Claude Dependencies):**
  - **Program Director (`gemini-3.8-flash`):** Curates live sets with rolling artist-variety caps, 4-day repeat guards, weekly heavy-rotation breathers, and daily **Google Search** new-release scans.
  - **Booth Crew (`gemini-3.5-flash-lite`):** Jules, Dez, Ada, Milo, and Nova share the mic with evolving notebooks, weekly taste growth, and daily grounded Hip-Hop & R&B news briefings.
  - **Gemini Expressive Voices (`gemini-3.8-flash-tts`):** Single API key powers natural laughs, chuckles, pauses, and per-host delivery styles, with automatic fallback to browser/Android voices or optional Cloud Chirp 3 HD.
- **Smarter Discovery & Quota Protection:**
  - Pre-verifies songs against free music metadata APIs (iTunes / Deezer) for canonical titles, release years, explicitness, studio durations, and 600×600 square album artwork before spending YouTube quota.
  - Caches resolved YouTube video IDs per account in Firestore (`0` repeat lookup cost), supports primary + backup YouTube keys, and includes instant **Wrong Version** timestamp swapping + station-wide artist blocking.
- **Weekday + Weekend Shows & On-Demand Crate Switcher:**
  - *The Wake Up*, *Fresh Finds*, *Friday New Music Drop*, *Sunday Crate Sessions*, *Rewind*, and *After Hours* — plus an on-demand show switcher and instant **Custom Mood / Crate** pop-ups anytime.
- **Audio-First Console, Push-to-Talk Call-In & Android Background Lock-Screen Engine:**
  - Sub-audible 25 Hz looping keep-alive stream + Web Audio voice bus + zero-dead-air pre-buffering + full `MediaSession` lock-screen & Bluetooth controls + nocturnal **Car Mode** with **OLED Dim**.
  - Text + **Push-to-Talk Mic** call-in line to request tracks/vibes or riff directly with the hosts on air.
- **Lune FM v1 Migration & YouTube Queue Export:**
  - One-click JSON backup importer migrates your original Lune FM v1 loved/skipped songs, play history, hosts, notebooks, and cached YouTube IDs while stripping all legacy Claude fields.

## Local Development

```bash
npm install
npm run build
npm start
```

The server listens on `PORT` (default `8080`). Sign in with Google, add your Gemini API key (from [Google AI Studio](https://aistudio.google.com/apikey)) and YouTube Data API v3 key in **Settings**, and tap **Tune In Live**.
