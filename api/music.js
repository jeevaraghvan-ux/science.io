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

function collectYtmVideoIds(node, out = []) {
  if (!node || typeof node !== "object" || out.length >= 8) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectYtmVideoIds(item, out);
    return out;
  }
  const vid = node.watchEndpoint?.videoId;
  if (typeof vid === "string" && /^[A-Za-z0-9_-]{11}$/.test(vid) && !out.includes(vid)) {
    out.push(vid);
  }
  for (const val of Object.values(node)) collectYtmVideoIds(val, out);
  return out;
}

async function resolveYouTubeIds(title, artist) {
  const q = `${artist || ""} ${title || ""}`.trim();
  if (!q) return { youtubeIds: [], x8rrStreamUrl: "" };

  let youtubeIds = [];
  try {
    const data = await fetchJson(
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
          query: q,
          params: "EgWKAQIIAWoKEAkQBRALEAoQBA==",
        }),
      },
      6000,
    );
    youtubeIds = collectYtmVideoIds(data, []);
  } catch (_) {}

  // Fallback to YouTube HTML/innertube web search if WEB_REMIX rate-limits
  if (youtubeIds.length === 0) {
    try {
      const htmlRes = await fetch(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(`${q} official audio`)}`,
        {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
          signal: AbortSignal.timeout(5500),
        },
      );
      if (htmlRes.ok) {
        const html = await htmlRes.text();
        const matches = html.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g);
        for (const m of matches) {
          if (!youtubeIds.includes(m[1])) youtubeIds.push(m[1]);
          if (youtubeIds.length >= 6) break;
        }
      }
    } catch (_) {}
  }

  const x8rrStreamUrl =
    X8RR_MUSIC_BASE && youtubeIds[0]
      ? `${X8RR_MUSIC_BASE}/api/music/stream?id=${encodeURIComponent(youtubeIds[0])}&source=ytm&title=${encodeURIComponent(title || "")}&artist=${encodeURIComponent(artist || "")}`
      : "";

  return { youtubeIds, x8rrStreamUrl };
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
      return res.status(200).json(await resolveYouTubeIds(query.title || "", query.artist || ""));
    }

    return res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Music API error" });
  }
};
