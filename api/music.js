// skience.io Music API for Vercel
// Aggregates daily-updated catalogs (Tidal New Releases, Deezer Global Charts/Search,
// Audius full-length MP3 streams) and resolves official YouTube Music IDs for full-length playback.

const TIDAL_CLIENT_ID = process.env.TIDAL_CLIENT_ID || "txNoH4kkV41MfH25";
const TIDAL_CLIENT_SECRET =
  process.env.TIDAL_CLIENT_SECRET ||
  "dQjy0MinCEvxi1O4UmxvxWnDjt4cgHBPw8ll6nYBk98=";
const TIDAL_BASE = process.env.TIDAL_PROXY || "https://api.tidal.com";
const DEEZER_BASE = "https://api.deezer.com";
const AUDIUS_BASE = "https://discoveryprovider.audius.co/v1";
const YTM_BASE = "https://music.youtube.com";
const X8RR_MUSIC_BASE = (process.env.X8RR_MUSIC_BASE || "").replace(/\/+$/, "");

let tidalTokenCache = { token: "", exp: 0 };

function tidalCoverUrl(uuid, size = 640) {
  if (!uuid) return "";
  return `https://resources.tidal.com/images/${String(uuid).replace(/-/g, "/")}/${size}x${size}.jpg`;
}

async function fetchJson(url, options = {}, timeoutMs = 6000) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function getTidalToken() {
  if (tidalTokenCache.token && Date.now() < tidalTokenCache.exp) {
    return tidalTokenCache.token;
  }
  const auth = Buffer.from(`${TIDAL_CLIENT_ID}:${TIDAL_CLIENT_SECRET}`).toString("base64");
  const data = await fetchJson(
    "https://auth.tidal.com/v1/oauth2/token",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${auth}`,
      },
      body: new URLSearchParams({
        client_id: TIDAL_CLIENT_ID,
        client_secret: TIDAL_CLIENT_SECRET,
        grant_type: "client_credentials",
      }),
    },
    5500,
  );
  tidalTokenCache = {
    token: data.access_token || "",
    exp: Date.now() + ((data.expires_in || 3600) - 60) * 1000,
  };
  return tidalTokenCache.token;
}

async function tidalGet(path, params = {}) {
  const token = await getTidalToken();
  const u = new URL(`${TIDAL_BASE}${path}`);
  u.searchParams.set("countryCode", "US");
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  return fetchJson(
    u.toString(),
    { headers: { Authorization: `Bearer ${token}` } },
    6000,
  );
}

function dedupeTidalAlbums(albums) {
  const map = new Map();
  for (const a of albums || []) {
    if (!a?.id || !a?.title) continue;
    const artistName = a.artist?.name || a.artists?.[0]?.name || "Unknown";
    const key = `${artistName}|${a.title}|${a.releaseDate || ""}`.toLowerCase();
    const prev = map.get(key);
    if (!prev || (a.explicit && !prev.explicit)) {
      map.set(key, a);
    }
  }
  return [...map.values()].map((a) => ({
    id: String(a.id),
    source: "tidal",
    title: a.title,
    artist: a.artist?.name || (a.artists || []).map((x) => x.name).join(", ") || "Unknown",
    artistId: a.artist?.id ? String(a.artist.id) : "",
    releaseDate: a.releaseDate || "",
    year: a.releaseDate ? String(a.releaseDate).slice(0, 4) : String(new Date().getFullYear()),
    cover: tidalCoverUrl(a.cover, 640),
  }));
}

function normalizeTidalTrack(t) {
  if (!t?.id || !t?.title) return null;
  const artist =
    (t.artists && t.artists.length ? t.artists.map((a) => a.name).join(", ") : t.artist?.name) ||
    "Unknown";
  return {
    id: `tidal:${t.id}`,
    rawId: String(t.id),
    source: "tidal",
    title: t.title + (t.version ? ` (${t.version})` : ""),
    artist,
    artistId: t.artist?.id ? `tidal:${t.artist.id}` : "",
    album: t.album?.title || "",
    albumId: t.album?.id ? `tidal:${t.album.id}` : "",
    cover: tidalCoverUrl(t.album?.cover, 320),
    duration: Number(t.duration) || 0,
    explicit: Boolean(t.explicit),
    streamType: "youtube",
    previewUrl: "",
  };
}

function normalizeDeezerTrack(t) {
  if (!t?.id || !t?.title) return null;
  return {
    id: `deezer:${t.id}`,
    rawId: String(t.id),
    source: "deezer",
    title: t.title,
    artist: t.artist?.name || "Unknown",
    artistId: t.artist?.id ? `deezer:${t.artist.id}` : "",
    album: t.album?.title || "",
    albumId: t.album?.id ? `deezer:${t.album.id}` : "",
    cover: t.album?.cover_medium || t.album?.cover_big || t.album?.cover || "",
    duration: Number(t.duration) || 0,
    explicit: Boolean(t.explicit_lyrics),
    streamType: "youtube",
    previewUrl: t.preview || "",
  };
}

function normalizeDeezerAlbum(a) {
  if (!a?.id || !a?.title) return null;
  const rd = a.release_date || "";
  return {
    id: `deezer:${a.id}`,
    rawId: String(a.id),
    source: "deezer",
    title: a.title,
    artist: a.artist?.name || "Unknown",
    artistId: a.artist?.id ? `deezer:${a.artist.id}` : "",
    releaseDate: rd,
    year: rd ? String(rd).slice(0, 4) : String(new Date().getFullYear()),
    cover: a.cover_big || a.cover_medium || a.cover || "",
  };
}

function normalizeAudiusTrack(t) {
  if (!t?.id || !t?.title) return null;
  return {
    id: `audius:${t.id}`,
    rawId: String(t.id),
    source: "audius",
    title: t.title,
    artist: t.user?.name || "Independent Artist",
    artistId: t.user?.id ? `audius:${t.user.id}` : "",
    album: t.album_name || "Audius Full MP3",
    albumId: "",
    cover: t.artwork?.["480x480"] || t.artwork?.["150x150"] || "",
    duration: Number(t.duration) || 0,
    explicit: false,
    streamType: "mp3",
    streamUrl: `${AUDIUS_BASE}/tracks/${encodeURIComponent(t.id)}/stream?app_name=skience`,
    previewUrl: "",
  };
}

async function handleBrowse() {
  const [tidalRelRes, dzRelRes, dzHitsRes, audiusRes] = await Promise.allSettled([
    tidalGet("/v1/featured/new/albums", { limit: 18 }),
    fetchJson(`${DEEZER_BASE}/chart/0/albums?limit=18`),
    fetchJson(`${DEEZER_BASE}/chart/0/tracks?limit=24`),
    fetchJson(`${AUDIUS_BASE}/tracks/trending?limit=12&app_name=skience`),
  ]);

  let newReleases = [];
  if (tidalRelRes.status === "fulfilled" && Array.isArray(tidalRelRes.value?.items)) {
    newReleases = dedupeTidalAlbums(tidalRelRes.value.items).slice(0, 16);
  }
  if (newReleases.length === 0 && dzRelRes.status === "fulfilled") {
    newReleases = (dzRelRes.value?.data || []).map(normalizeDeezerAlbum).filter(Boolean).slice(0, 16);
  }

  let topHits = [];
  if (dzHitsRes.status === "fulfilled" && Array.isArray(dzHitsRes.value?.data)) {
    topHits = dzHitsRes.value.data.map(normalizeDeezerTrack).filter(Boolean);
  }
  if (topHits.length === 0 && audiusRes.status === "fulfilled") {
    topHits = (audiusRes.value?.data || []).map(normalizeAudiusTrack).filter(Boolean);
  }

  const freshMp3 =
    audiusRes.status === "fulfilled" && Array.isArray(audiusRes.value?.data)
      ? audiusRes.value.data.map(normalizeAudiusTrack).filter(Boolean)
      : [];

  return { newReleases, topHits, freshMp3 };
}

async function handleSearch(q) {
  const query = String(q || "").trim();
  if (!query) return { tracks: [], albums: [], artists: [], mp3Tracks: [] };

  const enc = encodeURIComponent(query);
  const [dzTracksRes, dzAlbumsRes, dzArtistsRes, audiusRes] = await Promise.allSettled([
    fetchJson(`${DEEZER_BASE}/search/track?q=${enc}&limit=24`),
    fetchJson(`${DEEZER_BASE}/search/album?q=${enc}&limit=16`),
    fetchJson(`${DEEZER_BASE}/search/artist?q=${enc}&limit=12`),
    fetchJson(`${AUDIUS_BASE}/tracks/search?query=${enc}&limit=12&app_name=skience`),
  ]);

  const tracks =
    dzTracksRes.status === "fulfilled"
      ? (dzTracksRes.value?.data || []).map(normalizeDeezerTrack).filter(Boolean)
      : [];
  const albums =
    dzAlbumsRes.status === "fulfilled"
      ? (dzAlbumsRes.value?.data || []).map(normalizeDeezerAlbum).filter(Boolean)
      : [];
  const artists =
    dzArtistsRes.status === "fulfilled"
      ? (dzArtistsRes.value?.data || [])
          .filter((a) => a?.id && a?.name)
          .map((a) => ({
            id: `deezer:${a.id}`,
            rawId: String(a.id),
            source: "deezer",
            name: a.name,
            picture: a.picture_big || a.picture_medium || a.picture || "",
            fans: a.nb_fan || 0,
          }))
      : [];
  const mp3Tracks =
    audiusRes.status === "fulfilled"
      ? (audiusRes.value?.data || []).map(normalizeAudiusTrack).filter(Boolean)
      : [];

  return { tracks, albums, artists, mp3Tracks };
}

async function handleAlbum(rawIdParam) {
  const [source, id] = String(rawIdParam || "").includes(":")
    ? String(rawIdParam).split(":")
    : ["tidal", String(rawIdParam || "")];
  if (!id) throw new Error("Missing album id");

  if (source === "tidal") {
    const [albumRaw, itemsRaw] = await Promise.all([
      tidalGet(`/v1/albums/${encodeURIComponent(id)}`),
      tidalGet(`/v1/albums/${encodeURIComponent(id)}/items`, { limit: 100 }),
    ]);
    const album = {
      id: `tidal:${albumRaw.id}`,
      source: "tidal",
      title: albumRaw.title,
      artist: albumRaw.artist?.name || (albumRaw.artists || []).map((x) => x.name).join(", ") || "Unknown",
      artistId: albumRaw.artist?.id ? `tidal:${albumRaw.artist.id}` : "",
      releaseDate: albumRaw.releaseDate || "",
      year: albumRaw.releaseDate ? String(albumRaw.releaseDate).slice(0, 4) : "",
      cover: tidalCoverUrl(albumRaw.cover, 640),
    };
    const tracks = (itemsRaw?.items || [])
      .filter((item) => item?.type === "track" && item.item)
      .map((item) => normalizeTidalTrack({ ...item.item, album: item.item.album || albumRaw }))
      .filter(Boolean);
    return { album, tracks };
  }

  const albumRaw = await fetchJson(`${DEEZER_BASE}/album/${encodeURIComponent(id)}`);
  const album = normalizeDeezerAlbum(albumRaw);
  const tracks = (albumRaw?.tracks?.data || [])
    .map((t) => normalizeDeezerTrack({ ...t, album: albumRaw }))
    .filter(Boolean);
  return { album, tracks };
}

async function handleArtist(rawIdParam) {
  const [source, id] = String(rawIdParam || "").includes(":")
    ? String(rawIdParam).split(":")
    : ["deezer", String(rawIdParam || "")];
  if (!id) throw new Error("Missing artist id");

  if (source === "tidal") {
    const [artistRaw, topRaw, albumsRaw] = await Promise.all([
      tidalGet(`/v1/artists/${encodeURIComponent(id)}`),
      tidalGet(`/v1/artists/${encodeURIComponent(id)}/toptracks`, { limit: 20 }),
      tidalGet(`/v1/artists/${encodeURIComponent(id)}/albums`, { limit: 24 }),
    ]);
    return {
      artist: {
        id: `tidal:${artistRaw.id}`,
        source: "tidal",
        name: artistRaw.name,
        picture: tidalCoverUrl(artistRaw.picture, 480),
      },
      tracks: (topRaw?.items || []).map(normalizeTidalTrack).filter(Boolean),
      albums: dedupeTidalAlbums(albumsRaw?.items || []).slice(0, 18),
    };
  }

  const [artistRaw, topRaw, albumsRaw] = await Promise.all([
    fetchJson(`${DEEZER_BASE}/artist/${encodeURIComponent(id)}`),
    fetchJson(`${DEEZER_BASE}/artist/${encodeURIComponent(id)}/top?limit=25`),
    fetchJson(`${DEEZER_BASE}/artist/${encodeURIComponent(id)}/albums?limit=24`),
  ]);
  return {
    artist: {
      id: `deezer:${artistRaw.id}`,
      source: "deezer",
      name: artistRaw.name,
      picture: artistRaw.picture_big || artistRaw.picture_medium || artistRaw.picture || "",
      fans: artistRaw.nb_fan || 0,
    },
    tracks: (topRaw?.data || []).map(normalizeDeezerTrack).filter(Boolean),
    albums: (albumsRaw?.data || [])
      .map((a) => normalizeDeezerAlbum({ ...a, artist: artistRaw }))
      .filter(Boolean),
  };
}

function stripSongDecorations(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\((?:feat\.?|ft\.?|with|prod\.?|explicit|clean|official[^)]*|lyric[^)]*|audio|video|album version|remaster[^)]*)\b[^)]*\)/gi, " ")
    .replace(/\[(?:official[^]]*|lyric[^]]*|audio|video|explicit|clean|hd|4k|visualizer)[^\]]*\]/gi, " ")
    .replace(/\b(?:feat\.?|ft\.?|official\s+audio|official\s+music\s+video|official\s+visualizer|lyric\s+video|lyrics|audio)\b/gi, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9'\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTokens(s) {
  return stripSongDecorations(s)
    .replace(/['-]/g, "")
    .split(/\s+/)
    .filter(Boolean);
}

function parseClockDuration(text) {
  const parts = String(text || "").trim().split(":").map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(Number.isNaN)) return 0;
  return parts.length === 2
    ? parts[0] * 60 + parts[1]
    : parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function collectYtmCandidates(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectYtmCandidates(item, out);
    return out;
  }
  const r = node.musicResponsiveListItemRenderer;
  if (r) {
    const col0Runs = r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
    const col1Runs = r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
    const videoId =
      r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
      col0Runs.find((run) => run.navigationEndpoint?.watchEndpoint?.videoId)?.navigationEndpoint?.watchEndpoint?.videoId;
    const title = col0Runs.map((x) => x.text).join("").trim();
    if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) && title) {
      const metaFields = col1Runs
        .map((x) => x.text)
        .join("")
        .split(" • ")
        .map((x) => x.trim())
        .filter(Boolean);
      let duration = 0;
      const nonDur = [];
      for (const f of metaFields) {
        if (!duration && /^\d+(:\d{2}){1,2}$/.test(f)) duration = parseClockDuration(f);
        else if (!/^\d{4}$/.test(f) && !/^(song|video)$/i.test(f)) nonDur.push(f);
      }
      out.push({
        videoId,
        title,
        artist: nonDur[0] || "",
        album: nonDur[1] || "",
        duration,
        source: "ytm",
      });
    }
  }
  for (const val of Object.values(node)) collectYtmCandidates(val, out);
  return out;
}

function collectYtWebCandidates(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectYtWebCandidates(item, out);
    return out;
  }
  const v = node.videoRenderer;
  if (v && typeof v.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(v.videoId)) {
    const title = (v.title?.runs || []).map((r) => r.text).join("").trim();
    const channel = (v.ownerText?.runs || []).map((r) => r.text).join("").trim();
    const duration = parseClockDuration(v.lengthText?.simpleText || "");
    if (title) {
      out.push({
        videoId: v.videoId,
        title,
        artist: channel,
        album: "",
        duration,
        source: "yt_web",
      });
    }
  }
  for (const val of Object.values(node)) collectYtWebCandidates(val, out);
  return out;
}

function scoreYouTubeCandidate(cand, req) {
  const reqTitleTokens = normalizeTokens(req.title);
  if (!reqTitleTokens.length) return -1;

  const primaryArtistRaw = String(req.artist || "")
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\bwith\b)\s*/i)[0]
    .trim();
  const reqArtistTokens = normalizeTokens(primaryArtistRaw);
  const fullArtistTokens = normalizeTokens(req.artist);

  // Reject altered audio edits unless user explicitly asked for that version
  const variantRegex = /\b(slowed|reverb|sped\s*up|nightcore|8d|432\s*hz|432\s*hertz|bass\s*boosted|instrumental|karaoke|acoustic cover|cover|reaction|type\s+beat|remix|mashup|clean\s+version)\b/i;
  const variantMatch = cand.title.match(variantRegex);
  if (variantMatch && !new RegExp(variantMatch[1].replace(/\s+/g, "\\s+"), "i").test(req.title)) {
    return -1;
  }

  // Extract the song segment if candidate title uses "Artist - Song Title"
  const rawLower = String(cand.title || "").toLowerCase();
  const splitParts = String(cand.title || "").split(/\s+[-–—:]\s+/);
  const segmentTitle = splitParts.length >= 2 ? splitParts.slice(1).join(" ") : cand.title;

  const candTitleTokens = normalizeTokens(cand.title);
  const segTitleTokens = normalizeTokens(segmentTitle);
  const candArtistTokens = normalizeTokens(cand.artist);

  const reqCompact = reqTitleTokens.join("");
  const candCompact = candTitleTokens.join("");
  const segCompact = segTitleTokens.join("");

  const exactCore = candCompact === reqCompact || segCompact === reqCompact;
  const allTokensPresent =
    reqTitleTokens.every((t) => candTitleTokens.includes(t)) ||
    reqTitleTokens.every((t) => segTitleTokens.includes(t));

  if (!exactCore && !allTokensPresent) return -1;

  // Reject partial matches for single-word titles (e.g. "Velvet Smoke" != "Smoke")
  if (!exactCore && reqTitleTokens.length === 1) return -1;

  // Reject bloated mashup / full-album titles that happen to include a short word
  const shortestMatchLen = Math.min(
    reqTitleTokens.every((t) => segTitleTokens.includes(t)) ? segTitleTokens.length : 999,
    reqTitleTokens.every((t) => candTitleTokens.includes(t)) ? candTitleTokens.length : 999,
  );
  if (!exactCore && shortestMatchLen > reqTitleTokens.length + 2) {
    return -1;
  }

  // Artist verification: primary artist tokens must appear in candidate artist, channel, or title
  const haystackArtistTokens = new Set([...candArtistTokens, ...candTitleTokens]);
  const hasArtist =
    reqArtistTokens.length === 0 ||
    reqArtistTokens.every((t) => haystackArtistTokens.has(t)) ||
    (fullArtistTokens.length > 0 && fullArtistTokens.some((t) => t.length > 2 && candArtistTokens.includes(t)));
  if (!hasArtist) return -1;

  // Duration sanity check: reject clips/compilations wildly far from track duration
  const reqDur = Number(req.duration) || 0;
  const candDur = Number(cand.duration) || 0;
  if (reqDur > 0 && candDur > 0) {
    const diff = Math.abs(reqDur - candDur);
    if (diff > Math.max(45, reqDur * 0.45)) return -1;
  }

  let score = exactCore ? 120 : 80;
  if (reqArtistTokens.length > 0 && reqArtistTokens.every((t) => candArtistTokens.includes(t))) {
    score += 45;
  }
  if (/\[clean\]|\(clean\)/i.test(rawLower) && !/\bclean\b/i.test(req.title)) score -= 35;
  if (/official audio/i.test(rawLower)) score += 32;
  if (/-\s*topic$/i.test(cand.artist || "")) score += 22;
  if (cand.source === "yt_web" && reqArtistTokens.every((t) => candArtistTokens.includes(t))) score += 18;
  if (/\blyrics?\b/i.test(rawLower)) score += 10;

  if (req.album && cand.album) {
    const reqAlb = normalizeTokens(req.album).join("");
    const candAlb = normalizeTokens(cand.album).join("");
    if (reqAlb && candAlb && (candAlb.includes(reqAlb) || reqAlb.includes(candAlb))) {
      score += 26;
    }
  }

  if (reqDur > 0 && candDur > 0) {
    const diff = Math.abs(reqDur - candDur);
    if (diff <= 4) score += 40;
    else if (diff <= 12) score += 20;
  }

  return score;
}

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function stripMovieFromTag(s) {
  return decodeHtmlEntities(s)
    .replace(/\s*\((?:from|ost|original\s+motion\s+picture[^)]*|bonus\s+track)\b[^)]*\)/gi, " ")
    .replace(/\s*-\s*(?:tamil|hindi|telugu|malayalam|kannada)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isStrictAudioMatch(candTitle, candArtists, candDuration, reqTitle, reqArtist, reqDuration) {
  const ctRaw = decodeHtmlEntities(candTitle).trim();
  const reqBase = stripMovieFromTag(reqTitle);
  const candBase = stripMovieFromTag(ctRaw);
  const reqTokens = normalizeTokens(reqBase);
  const candTokens = normalizeTokens(candBase);
  if (!reqTokens.length || !candTokens.length) return false;

  const variantRegex = /\b(slowed|reverb|sped\s*up|nightcore|8d|lofi|432\s*hz|bass\s*boosted|instrumental|karaoke|cover|reaction|type\s+beat|remix|mashup)\b/i;
  const vMatch = ctRaw.match(variantRegex);
  if (vMatch && !new RegExp(vMatch[1].replace(/\s+/g, "\\s+"), "i").test(reqTitle)) {
    return false;
  }

  const reqCompact = reqTokens.join("");
  const candCompact = candTokens.join("");
  const exact = candCompact === reqCompact || candTokens.slice(0, reqTokens.length).join("") === reqCompact;
  const allMatch = reqTokens.every((t) => candTokens.includes(t)) && candTokens.length <= reqTokens.length + 2;
  if (!exact && (reqTokens.length === 1 || !allMatch)) return false;

  const primaryArtistRaw = String(reqArtist || "")
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\bwith\b)\s*/i)[0]
    .trim();
  const reqArtistTokens = normalizeTokens(primaryArtistRaw);
  const candArtistTokens = normalizeTokens(decodeHtmlEntities(candArtists));
  if (reqArtistTokens.length && !reqArtistTokens.every((t) => candArtistTokens.includes(t))) {
    return false;
  }

  if (reqDuration > 0 && candDuration > 0) {
    const diff = Math.abs(reqDuration - candDuration);
    if (diff > Math.max(30, reqDuration * 0.35)) return false;
  }
  return true;
}

async function findDirectAudioStream(title, artist, duration = 0) {
  const cleanTitle = stripMovieFromTag(title);
  const coreTitle = stripSongDecorations(cleanTitle) || cleanTitle;
  const primaryArtist = String(artist || "")
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\bwith\b)\s*/i)[0]
    ?.trim() || artist;
  const query = `${primaryArtist} ${coreTitle}`.trim();
  if (!query) return "";

  const ua = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" };

  const jioSaavnTry = (async () => {
    const sRes = await fetch(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&n=5&q=${encodeURIComponent(query)}`,
      { headers: ua, signal: AbortSignal.timeout(3500) },
    );
    if (!sRes.ok) return "";
    const data = await sRes.json();
    const hit = (data?.results || []).find((item) => {
      if (!item?.encrypted_media_url || !item?.song) return false;
      const artists = item.primary_artists || item.music || item.singers || "";
      return isStrictAudioMatch(item.song, artists, Number(item.duration) || 0, cleanTitle, artist, duration);
    });
    if (!hit) return "";

    const tokRes = await fetch(
      `https://www.jiosaavn.com/api.php?__call=song.generateAuthToken&url=${encodeURIComponent(hit.encrypted_media_url)}&bitrate=320&api_version=4&_format=json&ctx=web6dot0&_marker=0`,
      { headers: ua, signal: AbortSignal.timeout(3000) },
    );
    if (!tokRes.ok) return "";
    const tokJson = await tokRes.json();
    if (!tokJson?.auth_url) return "";
    const cdn320 = tokJson.auth_url.split("?")[0].replace(/^https?:\/\/[^/]+/, "https://aac.saavncdn.com");
    const h320 = await fetch(cdn320, { method: "HEAD", headers: ua, signal: AbortSignal.timeout(2500) }).catch(() => null);
    if (h320?.ok) return cdn320;
    const cdn160 = cdn320.replace(/_320\.mp4$/i, "_160.mp4");
    const h160 = await fetch(cdn160, { method: "HEAD", headers: ua, signal: AbortSignal.timeout(2500) }).catch(() => null);
    return h160?.ok ? cdn160 : "";
  })().catch(() => "");

  const audiusTry = (async () => {
    const aRes = await fetch(
      `${AUDIUS_BASE}/tracks/search?query=${encodeURIComponent(query)}&limit=5&app_name=skience`,
      { signal: AbortSignal.timeout(3500) },
    );
    if (!aRes.ok) return "";
    const aJson = await aRes.json();
    const hit = (aJson?.data || []).find((tr) =>
      tr?.id && tr?.title && isStrictAudioMatch(tr.title, tr.user?.name || "", Number(tr.duration) || 0, cleanTitle, artist, duration),
    );
    return hit ? `${AUDIUS_BASE}/tracks/${encodeURIComponent(hit.id)}/stream?app_name=skience` : "";
  })().catch(() => "");

  const [saavnUrl, audiusUrl] = await Promise.all([jioSaavnTry, audiusTry]);
  return saavnUrl || audiusUrl || "";
}

async function fetchInvidiousAudioFormatUrl(videoId) {
  if (!videoId) return "";
  try {
    const res = await fetch(
      `https://yt.chocolatemoo53.com/api/v1/videos/${encodeURIComponent(videoId)}?local=true`,
      {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
        signal: AbortSignal.timeout(4800),
      },
    );
    if (!res.ok) return "";
    const info = await res.json();
    const fmts = (info?.adaptiveFormats || []).filter(
      (f) => f?.url && String(f.type || "").includes("audio") && !/^https?:\/\/yt-comp/i.test(String(f.url))
    );
    const best =
      fmts.find((f) => String(f.itag) === "140") ||
      fmts.find((f) => String(f.type || "").includes("audio/mp4")) ||
      fmts[0];
    return best?.url || "";
  } catch (_) {
    return "";
  }
}

async function resolveYouTubeIds(title, artist, album = "", duration = 0) {
  const cleanTitle = String(title || "").trim();
  const cleanArtist = String(artist || "").trim();
  const baseTitle = stripMovieFromTag(cleanTitle) || cleanTitle;
  const coreTitle = stripSongDecorations(baseTitle) || baseTitle;
  const primaryArtist = cleanArtist.split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b)\s*/i)[0]?.trim() || cleanArtist;
  const ytmQuery = `${primaryArtist} ${coreTitle}`.trim();
  if (!ytmQuery) return { youtubeIds: [], x8rrStreamUrl: "", directStreamUrl: "" };

  const webQuery = `${primaryArtist} - ${coreTitle} official audio`.trim();

  const [ytmRes, webRes, directRes] = await Promise.allSettled([
    fetchJson(
      `${YTM_BASE}/youtubei/v1/search?prettyPrint=false`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Youtube-Client-Name": "67",
          "X-Youtube-Client-Version": "1.20260927.17.00",
          Origin: YTM_BASE,
          Referer: `${YTM_BASE}/`,
        },
        body: JSON.stringify({
          context: {
            client: { clientName: "WEB_REMIX", clientVersion: "1.20260927.17.00" },
          },
          query: ytmQuery,
          params: "EgWKAQIIAWoKEAkQBRALEAoQBA==",
        }),
      },
      6000,
    ),
    fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(webQuery)}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: AbortSignal.timeout(5500),
    }).then((r) => (r.ok ? r.text() : "")),
    findDirectAudioStream(cleanTitle, cleanArtist, Number(duration) || 0),
  ]);

  const rawCandidates = [];
  if (ytmRes.status === "fulfilled" && ytmRes.value) {
    collectYtmCandidates(ytmRes.value, rawCandidates);
  }
  if (webRes.status === "fulfilled" && webRes.value) {
    const m = webRes.value.match(/var ytInitialData = (\{.*?\});<\/script>/s);
    if (m) {
      try {
        collectYtWebCandidates(JSON.parse(m[1]), rawCandidates);
      } catch (_) {}
    }
  }

  const reqMeta = {
    title: cleanTitle,
    artist: cleanArtist,
    album: String(album || "").trim(),
    duration: Number(duration) || 0,
  };

  const scored = new Map();
  for (const cand of rawCandidates) {
    const score = scoreYouTubeCandidate(cand, reqMeta);
    if (score <= 0) continue;
    const prev = scored.get(cand.videoId);
    if (!prev || score > prev.score) {
      scored.set(cand.videoId, { ...cand, score });
    }
  }

  const verified = [...scored.values()].sort((a, b) => b.score - a.score);
  const youtubeIds = verified.slice(0, 6).map((x) => x.videoId);
  let directStreamUrl = directRes.status === "fulfilled" ? (directRes.value || "") : "";
  if (!directStreamUrl && youtubeIds[0]) {
    directStreamUrl = await fetchInvidiousAudioFormatUrl(youtubeIds[0]);
  }

  const x8rrStreamUrl =
    X8RR_MUSIC_BASE && youtubeIds[0]
      ? `${X8RR_MUSIC_BASE}/api/music/stream?id=${encodeURIComponent(youtubeIds[0])}&source=ytm&title=${encodeURIComponent(cleanTitle)}&artist=${encodeURIComponent(cleanArtist)}`
      : "";

  return {
    youtubeIds,
    matches: verified.slice(0, 6).map((x) => ({ id: x.videoId, title: x.title, artist: x.artist, duration: x.duration })),
    x8rrStreamUrl,
    directStreamUrl,
  };
}

function collectYtmPlaylistTracks(node, out = []) {
  const items = [];
  collectYtmCandidates(node, items);
  return items.map((x, idx) => ({
    id: `ytm:${x.videoId}_${idx}`,
    source: "ytm",
    videoId: x.videoId,
    title: x.title,
    artist: x.artist || "Unknown",
    album: x.album || "",
    cover: `https://i.ytimg.com/vi/${x.videoId}/hqdefault.jpg`,
    duration: Number(x.duration) || 0,
    explicit: false,
    streamType: "youtube",
    previewUrl: "",
  }));
}

function collectYtWebPlaylistTracks(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectYtWebPlaylistTracks(item, out);
    return out;
  }
  const v = node.playlistVideoRenderer;
  if (v && typeof v.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(v.videoId)) {
    const title = (v.title?.runs || []).map((r) => r.text).join("").trim();
    const artist = (v.shortBylineText?.runs || []).map((r) => r.text).join("").replace(/\s*-\s*Topic$/i, "").trim() || "Unknown";
    const duration = Number(v.lengthSeconds) || parseClockDuration(v.lengthText?.simpleText || "");
    if (title) {
      out.push({
        id: `yt:${v.videoId}`,
        source: "yt",
        videoId: v.videoId,
        title,
        artist,
        album: "",
        cover: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        duration,
        explicit: false,
        streamType: "youtube",
        previewUrl: "",
      });
    }
  }
  for (const val of Object.values(node)) collectYtWebPlaylistTracks(val, out);
  return out;
}

function makeApiError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parseIsoDuration(iso) {
  const m = String(iso || "").match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0);
}

function pickTidalArtworkUrl(artNode) {
  const files = artNode?.attributes?.files;
  if (!Array.isArray(files) || !files.length) return "";
  const medium = files.find((f) => Number(f?.meta?.width) >= 300 && Number(f?.meta?.width) <= 640);
  return (medium || files[Math.min(1, files.length - 1)] || files[0])?.href || "";
}

async function importTidalPlaylistV2(uuid, cursor = "") {
  const token = await getTidalToken();
  const headers = { Authorization: `Bearer ${token}`, accept: "application/vnd.api+json" };
  const startedAt = Date.now();
  const includedMap = new Map();
  const ingestIncluded = (list) => {
    for (const obj of list || []) {
      if (obj?.type && obj?.id) includedMap.set(`${obj.type}:${obj.id}`, obj);
    }
  };

  let plAttr = {};
  let plCover = "";
  const itemRefs = [];
  let nextPath = "";

  if (cursor && cursor.startsWith("tidalv2:")) {
    nextPath = cursor.slice(8);
  } else {
    const first = await fetchJson(
      `https://openapi.tidal.com/v2/playlists/${encodeURIComponent(uuid)}?countryCode=US&include=items,items.artists,items.albums,items.albums.coverArt,coverArt`,
      { headers },
      5500,
    );
    ingestIncluded(first?.included);
    plAttr = first?.data?.attributes || {};
    const plArtRef = first?.data?.relationships?.coverArt?.data?.[0];
    plCover = plArtRef ? pickTidalArtworkUrl(includedMap.get(`${plArtRef.type}:${plArtRef.id}`)) : "";
    if (Array.isArray(first?.data?.relationships?.items?.data)) {
      itemRefs.push(...first.data.relationships.items.data);
    }
    nextPath = first?.data?.relationships?.items?.links?.next || "";
  }

  const seenCursors = new Set();
  while (nextPath && !seenCursors.has(nextPath) && Date.now() - startedAt < 5500) {
    seenCursors.add(nextPath);
    const nextUrl = nextPath.startsWith("http")
      ? nextPath
      : `https://openapi.tidal.com/v2${nextPath.startsWith("/") ? "" : "/"}${nextPath}`;
    const u = new URL(nextUrl);
    if (!u.searchParams.has("include")) {
      u.searchParams.set("include", "items,items.artists,items.albums,items.albums.coverArt");
    }
    const page = await fetchJson(u.toString(), { headers }, 4500);
    ingestIncluded(page?.included);
    if (Array.isArray(page?.data)) itemRefs.push(...page.data);
    nextPath = page?.links?.next || "";
  }

  const tracks = [];
  for (const ref of itemRefs) {
    if (!ref?.id) continue;
    const tr = includedMap.get(`${ref.type || "tracks"}:${ref.id}`);
    const attr = tr?.attributes;
    if (!attr?.title) continue;

    const artistNames = (tr?.relationships?.artists?.data || [])
      .map((ar) => includedMap.get(`${ar.type || "artists"}:${ar.id}`)?.attributes?.name)
      .filter(Boolean);
    const albRef = tr?.relationships?.albums?.data?.[0];
    const albObj = albRef ? includedMap.get(`${albRef.type || "albums"}:${albRef.id}`) : null;
    const albArtRef = albObj?.relationships?.coverArt?.data?.[0];
    const cover =
      (albArtRef ? pickTidalArtworkUrl(includedMap.get(`${albArtRef.type}:${albArtRef.id}`)) : "") || plCover;

    tracks.push({
      id: `tidal:${tr.id}`,
      rawId: String(tr.id),
      source: "tidal",
      title: attr.title + (attr.version && !attr.title.includes(attr.version) ? ` (${attr.version})` : ""),
      artist: artistNames.join(", ") || "Unknown",
      album: albObj?.attributes?.title || "",
      albumId: albObj?.id ? `tidal:${albObj.id}` : "",
      cover,
      duration: parseIsoDuration(attr.duration),
      explicit: Boolean(attr.explicit),
      streamType: "youtube",
      previewUrl: "",
    });
  }

  return {
    name: plAttr.name || "Tidal Playlist",
    cover: plCover || tracks[0]?.cover || "",
    tracks,
    nextCursor: nextPath && !seenCursors.has(nextPath) ? `tidalv2:${nextPath}` : "",
  };
}

async function importSpotifyPlaylist(rawInput) {
  let working = rawInput;
  if (/https?:\/\/(?:spotify\.link|spotify\.app\.link|spoti\.fi)\//i.test(working)) {
    try {
      const redir = await fetch(working, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        redirect: "follow",
        signal: AbortSignal.timeout(5000),
      });
      if (redir?.url) working = redir.url;
    } catch (_) {}
  }

  const spMatch =
    working.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(?:user\/[^/]+\/)?playlist\/([A-Za-z0-9]+)/i) ||
    working.match(/spotify:playlist:([A-Za-z0-9]+)/i);
  if (!spMatch) return null;

  const spId = spMatch[1];
  const ua = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" };

  let plName = "Spotify Playlist";
  let plCover = "";
  let tracks = [];

  try {
    const embedRes = await fetch(`https://open.spotify.com/embed/playlist/${encodeURIComponent(spId)}`, {
      headers: ua,
      signal: AbortSignal.timeout(7000),
    });
    if (embedRes.ok) {
      const html = await embedRes.text();
      const m = html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
      if (m) {
        const entity = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
        plName = entity?.name || plName;
        plCover = entity?.coverArt?.sources?.[0]?.url || "";
        tracks = (entity?.trackList || [])
          .filter((t) => t?.title)
          .map((t, idx) => ({
            id: `spotify:${t.uid || t.uri || idx}`,
            source: "spotify",
            title: t.title,
            artist: String(t.subtitle || "Unknown").replace(/\u00a0/g, " "),
            album: plName,
            cover: plCover,
            duration: Math.round((Number(t.duration) || 0) / 1000),
            explicit: Boolean(t.isExplicit),
            streamType: "youtube",
            previewUrl: t.audioPreview?.url || "",
          }));
      }
    }
  } catch (_) {}

  // Fallback for playlists whose /embed/ SSR payload lacks trackList: read public playlist page music:song tags + embed/track
  if (!tracks.length) {
    try {
      const pageRes = await fetch(`https://open.spotify.com/playlist/${encodeURIComponent(spId)}`, {
        headers: ua,
        signal: AbortSignal.timeout(6000),
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        plName = html.match(/property="og:title"\s+content="([^"]+)"/i)?.[1] || plName;
        plCover = html.match(/property="og:image"\s+content="([^"]+)"/i)?.[1] || plCover;
        const songIds = [...html.matchAll(/music:song"\s+content="https:\/\/open\.spotify\.com\/track\/([A-Za-z0-9]+)"/gi)]
          .map((x) => x[1])
          .slice(0, 30);
        if (songIds.length) {
          const settled = await Promise.allSettled(
            songIds.map(async (tid, idx) => {
              const trHtml = await fetch(`https://open.spotify.com/embed/track/${encodeURIComponent(tid)}`, {
                headers: ua,
                signal: AbortSignal.timeout(4500),
              }).then((r) => (r.ok ? r.text() : ""));
              const tm = trHtml.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
              if (!tm) return null;
              const ent = JSON.parse(tm[1])?.props?.pageProps?.state?.data?.entity;
              if (!ent?.name) return null;
              const artists = (ent.artists || []).map((a) => a.name).filter(Boolean).join(", ") || ent.subtitle || "Unknown";
              return {
                id: `spotify:${tid}_${idx}`,
                source: "spotify",
                title: ent.name,
                artist: String(artists).replace(/\u00a0/g, " "),
                album: plName,
                cover: ent.visualIdentity?.image?.[0]?.url || plCover,
                duration: Math.round((Number(ent.duration) || 0) / 1000),
                explicit: Boolean(ent.isExplicit),
                streamType: "youtube",
                previewUrl: ent.audioPreview?.url || "",
              };
            }),
          );
          tracks = settled.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
        }
      }
    } catch (_) {}
  }

  if (!tracks.length) {
    throw makeApiError(
      "Could not read tracks from that Spotify playlist. Make sure it is a Public playlist (Private playlists and personalized Made For You mixes require Spotify login).",
      400,
    );
  }

  return {
    playlist: {
      name: plName,
      source: "spotify",
      cover: plCover || tracks[0]?.cover || "",
      tracks,
    },
  };
}

function findFirstNode(node, key) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findFirstNode(item, key);
      if (hit) return hit;
    }
    return null;
  }
  if (node[key]) return node[key];
  for (const v of Object.values(node)) {
    const hit = findFirstNode(v, key);
    if (hit) return hit;
  }
  return null;
}

function extractShelfContinuation(shelf) {
  if (!shelf || typeof shelf !== "object") return "";
  const direct = shelf.continuations?.[0]?.nextContinuationData?.continuation;
  if (direct) return direct;
  const items = shelf.contents || shelf.continuationItems || [];
  for (let i = items.length - 1; i >= 0; i--) {
    const tok = items[i]?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (tok) return tok;
  }
  return "";
}

function extractYtmPlaylistPage(data, isContinuation = false) {
  if (!isContinuation) {
    const shelf = findFirstNode(data, "musicPlaylistShelfRenderer");
    if (shelf) {
      return {
        tracks: collectYtmPlaylistTracks(shelf.contents || shelf),
        nextToken: extractShelfContinuation(shelf),
      };
    }
    return { tracks: [], nextToken: "" };
  }

  const contShelf =
    data?.continuationContents?.musicPlaylistShelfContinuation ||
    findFirstNode(data, "musicPlaylistShelfContinuation");
  if (contShelf) {
    return {
      tracks: collectYtmPlaylistTracks(contShelf.contents || contShelf),
      nextToken: extractShelfContinuation(contShelf),
    };
  }
  const appended = data?.onResponseReceivedActions?.[0]?.appendContinuationItemsAction?.continuationItems;
  if (Array.isArray(appended)) {
    return {
      tracks: collectYtmPlaylistTracks(appended),
      nextToken: extractShelfContinuation({ contents: appended }),
    };
  }
  return { tracks: [], nextToken: "" };
}

async function handleImportPlaylist(rawUrl, cursor = "") {
  const input = String(rawUrl || "").trim();
  if (!input) throw makeApiError("Paste a YouTube Music, Tidal, or Spotify playlist URL.", 400);

  // 1. Spotify playlist URL / short link / URI
  const spotifyResult = await importSpotifyPlaylist(input);
  if (spotifyResult) return spotifyResult;

  // 2. Tidal playlist URL / URI (supports 1 to unlimited tracks via continuation cursor)
  const tidalMatch =
    input.match(/(?:listen\.)?tidal\.com\/(?:browse\/)?playlist\/([a-f0-9-]{16,})/i) ||
    input.match(/tidal:playlist:([a-f0-9-]{16,})/i);
  if (tidalMatch) {
    const uuid = tidalMatch[1];
    try {
      const v2 = await importTidalPlaylistV2(uuid, cursor);
      if (v2.tracks.length || v2.nextCursor) {
        return {
          playlist: {
            name: v2.name,
            source: "tidal",
            cover: v2.cover,
            tracks: v2.tracks,
          },
          nextCursor: v2.nextCursor || "",
        };
      }
    } catch (_) {}

    if (!cursor) {
      for (const country of ["US", "GB"]) {
        try {
          const startedAt = Date.now();
          const plMeta = await tidalGet(`/v1/playlists/${encodeURIComponent(uuid)}`, { countryCode: country });
          const plCover = tidalCoverUrl(plMeta?.squareImage || plMeta?.image, 640);
          const allV1 = [];
          let offset = 0;
          let total = 100;
          while (offset < total && Date.now() - startedAt < 5500) {
            const page = await tidalGet(`/v1/playlists/${encodeURIComponent(uuid)}/items`, {
              countryCode: country,
              limit: 100,
              offset,
            });
            total = Number(page?.totalNumberOfItems) || offset;
            const items = (page?.items || [])
              .map((entry) => entry?.item || entry)
              .map(normalizeTidalTrack)
              .filter(Boolean);
            allV1.push(...items);
            if (!items.length || items.length < 100) break;
            offset += 100;
          }
          if (allV1.length) {
            return {
              playlist: {
                name: plMeta?.title || "Tidal Playlist",
                source: "tidal",
                cover: plCover || allV1[0]?.cover || "",
                tracks: allV1,
              },
              nextCursor: "",
            };
          }
        } catch (_) {}
      }
    }
    throw makeApiError("Tidal playlist not found or set to Private. Make sure the playlist is Public.", 404);
  }

  // 3. YouTube Music / YouTube playlist URL (supports 1 to unlimited tracks via continuation cursor)
  let listId = "";
  try {
    const u = new URL(input.startsWith("http") ? input : `https://${input}`);
    if (/youtu/i.test(u.hostname)) listId = u.searchParams.get("list") || "";
  } catch (_) {}
  if (!listId) {
    const lm = input.match(/[?&]list=([A-Za-z0-9_-]+)/);
    if (lm) listId = lm[1];
  }
  if (listId) {
    const browseId = listId.startsWith("VL") ? listId : `VL${listId}`;
    let name = "";
    let cover = "";
    const tracks = [];
    const seenCont = new Set();
    let contToken = cursor && cursor.startsWith("ytm:") ? cursor.slice(4) : "";
    const startedAt = Date.now();
    const ytmHeaders = {
      "Content-Type": "application/json",
      "X-Youtube-Client-Name": "67",
      "X-Youtube-Client-Version": "1.20260927.17.00",
      Origin: YTM_BASE,
    };
    const ytmCtx = { context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20260927.17.00" } } };

    try {
      let data;
      let isContPage = false;
      if (contToken) {
        seenCont.add(contToken);
        isContPage = true;
        data = await fetchJson(
          `${YTM_BASE}/youtubei/v1/browse?prettyPrint=false&continuation=${encodeURIComponent(contToken)}`,
          { method: "POST", headers: ytmHeaders, body: JSON.stringify(ytmCtx) },
          6000,
        );
      } else {
        data = await fetchJson(
          `${YTM_BASE}/youtubei/v1/browse?prettyPrint=false`,
          { method: "POST", headers: ytmHeaders, body: JSON.stringify({ ...ytmCtx, browseId }) },
          6500,
        );
        const headerNode =
          data?.header?.musicResponsiveHeaderRenderer ||
          data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer;
        name = (headerNode?.title?.runs || []).map((r) => r.text).join("").trim();
        cover = headerNode?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.at(-1)?.url || "";
      }

      if (data) {
        const seenVideoIds = new Set();
        const pushUnique = (list) => {
          for (const tr of list) {
            if (tr.videoId && seenVideoIds.has(tr.videoId)) continue;
            if (tr.videoId) seenVideoIds.add(tr.videoId);
            tracks.push(tr);
          }
        };
        const firstParsed = extractYtmPlaylistPage(data, isContPage);
        pushUnique(firstParsed.tracks);
        contToken = firstParsed.nextToken;

        while (contToken && !seenCont.has(contToken) && Date.now() - startedAt < 5500) {
          seenCont.add(contToken);
          const nextPage = await fetchJson(
            `${YTM_BASE}/youtubei/v1/browse?prettyPrint=false&continuation=${encodeURIComponent(contToken)}`,
            { method: "POST", headers: ytmHeaders, body: JSON.stringify(ytmCtx) },
            5000,
          );
          const parsed = extractYtmPlaylistPage(nextPage, true);
          if (!parsed.tracks.length) {
            contToken = "";
            break;
          }
          const beforeCount = tracks.length;
          pushUnique(parsed.tracks);
          if (tracks.length === beforeCount) {
            contToken = "";
            break;
          }
          contToken = parsed.nextToken;
        }
      }
    } catch (_) {
      contToken = "";
    }

    if (!cursor && tracks.length === 0) {
      const ytHtml = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        signal: AbortSignal.timeout(7000),
      }).then((r) => (r.ok ? r.text() : ""));
      const jm = ytHtml.match(/var ytInitialData = (\{.*?\});<\/script>/s);
      if (jm) {
        const jd = JSON.parse(jm[1]);
        name = name || jd?.metadata?.playlistMetadataRenderer?.title || "";
        tracks.push(...collectYtWebPlaylistTracks(jd));
      }
    }

    if (!cursor && !tracks.length) {
      throw makeApiError("Could not read tracks from that YouTube / YouTube Music playlist. Make sure it is Public or Unlisted.", 404);
    }
    return {
      playlist: {
        name: name || "YouTube Music Playlist",
        source: "ytm",
        cover: cover || tracks[0]?.cover || "",
        tracks,
      },
      nextCursor: contToken && !seenCont.has(contToken) ? `ytm:${contToken}` : "",
    };
  }

  throw makeApiError("Unsupported playlist link. Paste a public Spotify, YouTube Music, or Tidal playlist URL.", 400);
}

function parseYamlScalar(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch (_) {
      return s.slice(1, -1);
    }
  }
  return s;
}

function parseLrcLibLyricsFile(yamlText) {
  const rawLines = String(yamlText || "").split(/\r?\n/);
  const parsed = [];
  let inLines = false;
  let inWords = false;
  let curLine = null;
  let curWord = null;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (!inLines) {
      if (trimmed === "lines:") inLines = true;
      continue;
    }

    if (rawLine.startsWith("- text:")) {
      if (curLine) parsed.push(curLine);
      curWord = null;
      inWords = false;
      curLine = {
        timeMs: 0,
        endMs: 0,
        text: parseYamlScalar(rawLine.slice(7)),
        words: [],
      };
      continue;
    }
    if (!curLine) continue;

    if (trimmed === "words:") {
      inWords = true;
      curWord = null;
      continue;
    }

    if (inWords && rawLine.startsWith("  - text:")) {
      curWord = {
        text: parseYamlScalar(rawLine.slice(9)),
        startMs: 0,
        endMs: 0,
      };
      curLine.words.push(curWord);
      continue;
    }

    if (inWords && curWord && rawLine.startsWith("    ")) {
      if (trimmed.startsWith("start_ms:")) {
        curWord.startMs = Math.max(0, Number(trimmed.slice(9).trim()) || 0);
      } else if (trimmed.startsWith("end_ms:")) {
        curWord.endMs = Math.max(0, Number(trimmed.slice(7).trim()) || 0);
      }
      continue;
    }

    if (rawLine.startsWith("  ")) {
      inWords = false;
      if (trimmed.startsWith("start_ms:")) {
        curLine.timeMs = Math.max(0, Number(trimmed.slice(9).trim()) || 0);
      } else if (trimmed.startsWith("end_ms:")) {
        curLine.endMs = Math.max(0, Number(trimmed.slice(7).trim()) || 0);
      }
    }
  }
  if (curLine) parsed.push(curLine);

  const lines = [];
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    const cleanTxt = String(entry.text || "").trim();
    if (!cleanTxt) {
      if (lines.length && entry.timeMs > lines[lines.length - 1].timeMs) {
        const prev = lines[lines.length - 1];
        prev.endMs = prev.endMs > prev.timeMs ? Math.min(prev.endMs, entry.timeMs) : entry.timeMs;
        prev._explicitEnd = true;
      }
      continue;
    }
    entry._explicitEnd = Boolean(entry.endMs && entry.endMs > entry.timeMs);
    lines.push(entry);
  }

  const estimateVocalEnd = (line, nextTime) => {
    const span = nextTime - line.timeMs;
    if (span <= 6200) return Math.max(line.timeMs + 350, nextTime);
    const estDur = Math.max(2200, Math.min(5000, line.text.length * 65 + 850));
    return Math.min(nextTime - 1800, line.timeMs + estDur);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1];
    const fallbackEnd = nextLine ? estimateVocalEnd(line, nextLine.timeMs) : line.timeMs + 4500;

    if (Array.isArray(line.words) && line.words.length) {
      for (let w = 0; w < line.words.length; w++) {
        const word = line.words[w];
        const nextWord = line.words[w + 1];
        if (!word.endMs || word.endMs <= word.startMs) {
          word.endMs = nextWord
            ? Math.max(word.startMs + 80, nextWord.startMs)
            : Math.min(line.endMs || fallbackEnd, word.startMs + Math.max(280, (word.text || "").length * 85));
        }
      }
      const lastWordEnd = line.words[line.words.length - 1].endMs;
      if (!line._explicitEnd) {
        line.endMs = Math.max(line.timeMs + 350, lastWordEnd);
      } else if (nextLine && line.endMs >= nextLine.timeMs - 300 && lastWordEnd + 1600 < nextLine.timeMs) {
        // LRCLIB YAML occasionally pads line end_ms up to next line despite early last word finish
        line.endMs = Math.max(line.timeMs + 350, lastWordEnd + 250);
      }
    } else {
      delete line.words;
      if (!line._explicitEnd) {
        line.endMs = fallbackEnd;
      } else if (nextLine && line.endMs >= nextLine.timeMs && nextLine.timeMs - line.timeMs > 6500) {
        line.endMs = fallbackEnd;
      }
    }
    delete line._explicitEnd;
  }
  return lines;
}

function parseInlineEnhancedWords(rawBody) {
  const inlineRe = /<(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?>([^<]*)/g;
  const words = [];
  let m;
  while ((m = inlineRe.exec(rawBody)) !== null) {
    const mins = Number(m[1]) || 0;
    const secs = Number(m[2]) || 0;
    const fracRaw = String(m[3] || "0");
    const ms = fracRaw.length === 3 ? Number(fracRaw) : fracRaw.length === 2 ? Number(fracRaw) * 10 : Number(fracRaw) * 100;
    const startMs = mins * 60000 + secs * 1000 + (ms || 0);
    const seg = String(m[4] || "");
    if (!seg.trim()) continue;
    // Split multi-word segment proportionally if multiple space-separated tokens follow one tag
    const parts = seg.trim().split(/\s+/).filter(Boolean);
    words.push({ parts, startMs });
  }
  if (words.length < 2) return null;

  const flatWords = [];
  for (let i = 0; i < words.length; i++) {
    const cur = words[i];
    const nextStart = i + 1 < words.length ? words[i + 1].startMs : cur.startMs + Math.max(320, cur.parts.join(" ").length * 75);
    const segDur = Math.max(120, nextStart - cur.startMs);
    const totalChars = cur.parts.reduce((s, p) => s + p.length, 0) || 1;
    let cursor = cur.startMs;
    cur.parts.forEach((tok, idx) => {
      const wDur = Math.max(60, Math.round((tok.length / totalChars) * segDur));
      const end = idx === cur.parts.length - 1 ? Math.max(cursor + 60, nextStart) : cursor + wDur;
      flatWords.push({
        text: tok,
        startMs: cursor,
        endMs: end,
      });
      cursor = end;
    });
  }
  return {
    text: flatWords.map((w) => w.text).join(" ").trim(),
    words: flatWords,
  };
}

function parseSyncedLrcText(lrcText) {
  const rawEvents = [];
  const rawLines = String(lrcText || "").split(/\r?\n/);
  const tagRe = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const raw of rawLines) {
    const timestamps = [];
    let match;
    tagRe.lastIndex = 0;
    while ((match = tagRe.exec(raw)) !== null) {
      const mins = Number(match[1]) || 0;
      const secs = Number(match[2]) || 0;
      const fracRaw = String(match[3] || "0");
      const ms = fracRaw.length === 3 ? Number(fracRaw) : fracRaw.length === 2 ? Number(fracRaw) * 10 : Number(fracRaw) * 100;
      timestamps.push(mins * 60000 + secs * 1000 + (ms || 0));
    }
    if (!timestamps.length) continue;
    const body = raw.replace(/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g, "");
    const enhanced = parseInlineEnhancedWords(body);
    const cleanText = enhanced ? enhanced.text : body.replace(/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/g, "").trim();
    for (const timeMs of timestamps) {
      rawEvents.push({
        timeMs,
        text: cleanText,
        words: enhanced && timestamps.length === 1 ? enhanced.words : null,
      });
    }
  }
  rawEvents.sort((a, b) => a.timeMs - b.timeMs);

  const out = [];
  for (const ev of rawEvents) {
    if (!ev.text) {
      if (out.length && ev.timeMs > out[out.length - 1].timeMs) {
        const prev = out[out.length - 1];
        prev.endMs = prev.endMs > prev.timeMs ? Math.min(prev.endMs, ev.timeMs) : ev.timeMs;
        prev._explicitEnd = true;
      }
      continue;
    }
    out.push({
      timeMs: ev.timeMs,
      endMs: 0,
      text: ev.text,
      ...(ev.words ? { words: ev.words } : {}),
    });
  }

  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    const next = out[i + 1];
    if (!cur._explicitEnd) {
      if (next) {
        const span = next.timeMs - cur.timeMs;
        if (span > 6200) {
          const estDur = Math.max(2200, Math.min(5000, cur.text.length * 65 + 850));
          cur.endMs = Math.min(next.timeMs - 1800, cur.timeMs + estDur);
        } else {
          cur.endMs = Math.max(cur.timeMs + 350, next.timeMs);
        }
      } else {
        cur.endMs = cur.timeMs + 4500;
      }
    }
    delete cur._explicitEnd;
  }
  return out;
}

function buildLyricsResultFromLrcLib(item, sourceName = "lrclib") {
  if (!item || typeof item !== "object") return null;
  const wordLines = item.lyricsfile ? parseLrcLibLyricsFile(item.lyricsfile) : [];
  const lrcLines = !wordLines.length && item.syncedLyrics ? parseSyncedLrcText(item.syncedLyrics) : [];
  const lines = wordLines.length ? wordLines : lrcLines;
  const hasWordSync = lines.some((l) => Array.isArray(l.words) && l.words.length > 0);
  const plain = String(item.plainLyrics || "").trim() || lines.map((l) => l.text).join("\n");
  const instrumental = Boolean(item.instrumental) && !lines.length && !plain;
  if (!lines.length && !plain && !instrumental) return null;
  return {
    found: true,
    source: sourceName,
    trackName: item.trackName || item.name || "",
    artistName: item.artistName || "",
    instrumental,
    hasWordSync,
    lines,
    plain,
  };
}

function scoreLrcLibCandidate(cand, cleanTitle, primaryArtist, targetDuration) {
  if (!cand || (!cand.lyricsfile && !cand.syncedLyrics && !cand.plainLyrics && !cand.instrumental)) return -1;
  const candTitle = normalizeTokens(cand.trackName || cand.name || "").join(" ");
  const reqTitle = normalizeTokens(cleanTitle).join(" ");
  const candArtist = stripSongDecorations(cand.artistName || "");
  const reqArtist = stripSongDecorations(primaryArtist || "");

  let score = 0;
  if (reqTitle && candTitle === reqTitle) score += 60;
  else if (reqTitle && (candTitle.includes(reqTitle) || reqTitle.includes(candTitle))) score += 35;
  else {
    const reqSet = new Set(reqTitle.split(" ").filter(Boolean));
    const candToks = candTitle.split(" ").filter(Boolean);
    const hits = candToks.filter((t) => reqSet.has(t)).length;
    if (!hits) return -1;
    score += hits * 10;
  }

  if (reqArtist && (candArtist === reqArtist || candArtist.includes(reqArtist) || reqArtist.includes(candArtist))) {
    score += 45;
  }
  if (targetDuration > 0 && Number(cand.duration) > 0) {
    const diff = Math.abs(Number(cand.duration) - targetDuration);
    if (diff <= 4) score += 25;
    else if (diff <= 12) score += 10;
    else if (diff > 45) score -= 25;
  }
  const lf = String(cand.lyricsfile || "");
  if (lf.includes("words:")) score += 32;
  else if (lf) score += 20;
  else if (cand.syncedLyrics) score += 12;
  return score;
}

async function fetchYtmLyricsFallback(videoId) {
  const vid = String(videoId || "").trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return null;
  try {
    const ytmHeaders = {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Origin: YTM_BASE,
    };
    const nextData = await fetchJson(
      `${YTM_BASE}/youtubei/v1/next?prettyPrint=false`,
      {
        method: "POST",
        headers: ytmHeaders,
        body: JSON.stringify({
          context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20241127.01.00" } },
          videoId: vid,
        }),
      },
      4500,
    );
    const match = JSON.stringify(nextData).match(/MPLYt_[^"\\]+/);
    if (!match) return null;
    const browseData = await fetchJson(
      `${YTM_BASE}/youtubei/v1/browse?prettyPrint=false`,
      {
        method: "POST",
        headers: ytmHeaders,
        body: JSON.stringify({
          context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20241127.01.00" } },
          browseId: match[0],
        }),
      },
      4500,
    );
    const text = (browseData?.contents?.sectionListRenderer?.contents || [])
      .map((c) => (c?.musicDescriptionShelfRenderer?.description?.runs || []).map((r) => r?.text || "").join(""))
      .filter(Boolean)
      .join("\n")
      .trim();
    if (!text) return null;
    return {
      found: true,
      source: "ytm",
      trackName: "",
      artistName: "",
      instrumental: false,
      hasWordSync: false,
      lines: [],
      plain: text,
    };
  } catch (_) {
    return null;
  }
}

async function handleLyrics(title, artist, album = "", duration = 0, videoId = "") {
  const cleanTitle = stripMovieFromTag(String(title || "").trim()) || String(title || "").trim();
  const baseTitle = cleanTitle.replace(/\s*[\(\[][^\)\]]*[\)\]]\s*/g, " ").replace(/\s+/g, " ").trim() || cleanTitle;
  const cleanArtist = String(artist || "").replace(/\s*-\s*Topic$/i, "").trim();
  const primaryArtist = cleanArtist.split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|•)\s*/i)[0]?.trim() || cleanArtist;
  const targetDur = Math.round(Number(duration) || 0);
  if (!baseTitle && !videoId) {
    return { found: false, source: "", instrumental: false, hasWordSync: false, lines: [], plain: "" };
  }

  const headers = { "User-Agent": "skience.io/1.0 (https://skienceisthebest.vercel.app)" };

  let directFallback = null;

  // 1. Direct exact LRCLIB lookup
  if (baseTitle && primaryArtist) {
    try {
      const u = new URL("https://lrclib.net/api/get");
      u.searchParams.set("artist_name", primaryArtist);
      u.searchParams.set("track_name", baseTitle);
      if (album) u.searchParams.set("album_name", String(album).trim());
      if (targetDur > 0) u.searchParams.set("duration", String(targetDur));
      const direct = await fetchJson(u.toString(), { headers }, 4500);
      const parsed = buildLyricsResultFromLrcLib(direct, "lrclib");
      if (parsed && parsed.hasWordSync) return parsed;
      if (parsed && (parsed.lines.length || parsed.plain || parsed.instrumental)) {
        directFallback = parsed;
      }
    } catch (_) {}
  }

  // 2. Scored LRCLIB search fallback (upgrades to word-sync at close duration or recovers feat./remix/non-English titles)
  try {
    const searches = [];
    if (baseTitle && primaryArtist) {
      const su = new URL("https://lrclib.net/api/search");
      su.searchParams.set("track_name", baseTitle);
      su.searchParams.set("artist_name", primaryArtist);
      searches.push(fetchJson(su.toString(), { headers }, 4500));
    }
    const qUrl = new URL("https://lrclib.net/api/search");
    qUrl.searchParams.set("q", `${primaryArtist} ${baseTitle}`.trim());
    searches.push(fetchJson(qUrl.toString(), { headers }, 4500));

    const results = await Promise.allSettled(searches);
    const allCands = [];
    for (const r of results) {
      if (r.status === "fulfilled" && Array.isArray(r.value)) allCands.push(...r.value);
    }
    const ranked = allCands
      .map((c) => ({ c, s: scoreLrcLibCandidate(c, baseTitle, primaryArtist, targetDur) }))
      .filter((x) => x.s >= 35)
      .sort((a, b) => b.s - a.s);
    for (const entry of ranked) {
      const parsed = buildLyricsResultFromLrcLib(entry.c, "lrclib");
      if (!parsed) continue;
      if (directFallback?.lines?.length) {
        const candDur = Number(entry.c?.duration) || 0;
        const durClose = !targetDur || !candDur || Math.abs(candDur - targetDur) <= 8;
        if (parsed.hasWordSync && durClose) return parsed;
        continue;
      }
      if (directFallback && !parsed.lines.length) continue;
      return parsed;
    }
  } catch (_) {}

  if (directFallback) return directFallback;

  // 3. YouTube Music lyrics tab fallback
  let fallbackVid = String(videoId || "").trim();
  if (!fallbackVid && baseTitle) {
    try {
      const resolved = await resolveYouTubeIds(baseTitle, primaryArtist, album, targetDur);
      fallbackVid = resolved?.youtubeIds?.[0] || "";
    } catch (_) {}
  }
  if (fallbackVid) {
    const ytmLyrics = await fetchYtmLyricsFallback(fallbackVid);
    if (ytmLyrics) return ytmLyrics;
  }

  return { found: false, source: "", instrumental: false, hasWordSync: false, lines: [], plain: "" };
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  try {
    const query = req.query || {};
    const action = String(query.action || "browse").toLowerCase();

    if (action === "browse") {
      return res.status(200).json(await handleBrowse());
    }
    if (action === "search") {
      return res.status(200).json(await handleSearch(query.q || ""));
    }
    if (action === "album") {
      return res.status(200).json(await handleAlbum(query.id || ""));
    }
    if (action === "artist") {
      return res.status(200).json(await handleArtist(query.id || ""));
    }
    if (action === "resolve") {
      return res.status(200).json(
        await resolveYouTubeIds(query.title || "", query.artist || "", query.album || "", Number(query.duration) || 0),
      );
    }
    if (action === "lyrics") {
      return res.status(200).json(
        await handleLyrics(
          query.title || "",
          query.artist || "",
          query.album || "",
          Number(query.duration) || 0,
          query.videoId || "",
        ),
      );
    }
    if (action === "import-playlist") {
      return res.status(200).json(await handleImportPlaylist(query.url || "", query.cursor || ""));
    }

    return res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (err) {
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({ error: err?.message || "Music API error" });
  }
};
