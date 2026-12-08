// skience.io Per-User Playlists API for Vercel
// Stores authenticated user playlists & imported YouTube Music / Tidal / Spotify playlists in Supabase.
const { verifySessionToken, readSupaDoc, writeSupaDoc } = require("./auth.js");

function sanitizeTrack(t) {
  if (!t || !t.title) return null;
  const out = {
    id: String(t.id || `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    source: String(t.source || "deezer"),
    title: String(t.title).slice(0, 180),
    artist: String(t.artist || "Unknown").slice(0, 140),
    duration: Number(t.duration) || 0,
    explicit: Boolean(t.explicit),
    streamType: t.streamType === "mp3" ? "mp3" : "youtube",
  };
  if (t.album) out.album = String(t.album).slice(0, 160);
  if (t.cover) out.cover = String(t.cover).slice(0, 500);
  if (t.streamUrl) out.streamUrl = String(t.streamUrl).slice(0, 500);
  if (t.videoId) out.videoId = String(t.videoId).slice(0, 32);
  if (t.previewUrl) out.previewUrl = String(t.previewUrl).slice(0, 500);
  return out;
}

function sanitizePlaylist(p) {
  if (!p || !p.name) return null;
  const tracks = Array.isArray(p.tracks) ? p.tracks.map(sanitizeTrack).filter(Boolean) : [];
  return {
    id: String(p.id || `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    name: String(p.name).trim().slice(0, 100),
    source: String(p.source || "custom").slice(0, 32),
    cover: String(p.cover || tracks[0]?.cover || "").slice(0, 500),
    tracks,
    updatedAt: new Date().toISOString(),
  };
}

async function readJsonBody(req) {
  let body = req.body;
  if (!body && typeof req.on === "function") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length > 0) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch (_) {}
    }
  } else if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (_) {}
  }
  return body && typeof body === "object" ? body : {};
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");

  if (req.method === "OPTIONS") return res.status(200).end();

  const user = verifySessionToken(req);
  if (!user) return res.status(401).json({ error: "Please sign in to manage playlists." });

  const docId = `playlists_${user.uid}`;

  try {
    const stored = await readSupaDoc(docId);
    let playlists = Array.isArray(stored?.playlists) ? stored.playlists : [];

    if (req.method === "GET") {
      return res.status(200).json({ playlists });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const body = await readJsonBody(req);
    const action = String(body.action || "saveAll");

    if (action === "saveAll") {
      playlists = (Array.isArray(body.playlists) ? body.playlists : [])
        .map(sanitizePlaylist)
        .filter(Boolean)
        .slice(0, 50);
    } else if (action === "create") {
      const next = sanitizePlaylist({
        id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: body.name || "Untitled Playlist",
        source: body.source || "custom",
        cover: body.cover || "",
        tracks: Array.isArray(body.tracks) ? body.tracks : [],
      });
      if (next) playlists.unshift(next);
      playlists = playlists.slice(0, 50);
    } else if (action === "delete") {
      const targetId = String(body.playlistId || "");
      playlists = playlists.filter((p) => String(p.id) !== targetId);
    } else if (action === "addTrack") {
      const targetId = String(body.playlistId || "");
      const track = sanitizeTrack(body.track);
      const pl = playlists.find((p) => String(p.id) === targetId);
      if (pl && track) {
        if (!pl.tracks.some((t) => String(t.id) === String(track.id))) {
          pl.tracks.push(track);
          if (!pl.cover && track.cover) pl.cover = track.cover;
          pl.updatedAt = new Date().toISOString();
        }
      }
    } else if (action === "removeTrack") {
      const targetId = String(body.playlistId || "");
      const idx = Number(body.trackIndex);
      const pl = playlists.find((p) => String(p.id) === targetId);
      if (pl && Number.isInteger(idx) && idx >= 0 && idx < pl.tracks.length) {
        pl.tracks.splice(idx, 1);
        pl.updatedAt = new Date().toISOString();
      }
    }

    await writeSupaDoc(docId, { uid: user.uid, playlists });
    return res.status(200).json({ success: true, playlists });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Playlist storage error" });
  }
};
