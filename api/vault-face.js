// Encrypted Face ID Storage & Server-Side Matching API for skience.io Admin Vault
// PRIVACY INVARIANTS:
// - Never accepts, stores, or returns raw photos or video frames.
// - Stores only AES-256-GCM encrypted 128-D numeric face descriptors in Supabase.
// - Public GET ?action=status exposes ONLY { hasFaces, count, strictness, livenessRequired }.
// - Matching runs strictly server-side; descriptors never leave the server once enrolled.
// - Enrollment/deletion/listing require a signed vault session token (except one-time count===0 bootstrap).
const crypto = require("node:crypto");

const SUPABASE_URL = "https://nidkkbsmptiyixvealum.supabase.co";
const SUPABASE_KEY = "sb_publishable_VIbgYVwvFU2bcPJNLWg4Qg_Be4paQ_6";
const VAULT_DOC_ID = "vault_face_profiles_v1";

const DEFAULT_SETTINGS = {
  strictness: 0.48,
  livenessRequired: true,
};

function getMasterSeed() {
  return (
    process.env.VAULT_FACE_SECRET ||
    process.env.AUTH_SESSION_SECRET ||
    process.env.RESEND_API_KEY ||
    SUPABASE_KEY
  );
}

function getEncryptionKey() {
  return crypto.createHash("sha256").update(`${getMasterSeed()}:skience_face_enc_v1`).digest();
}

function getTokenSecret() {
  return crypto.createHash("sha256").update(`${getMasterSeed()}:skience_vault_tok_v1`).digest("hex");
}

function encryptJson(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(obj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    data: encrypted.toString("base64url"),
  };
}

function decryptJson(blob) {
  if (!blob || blob.v !== 1 || !blob.iv || !blob.tag || !blob.data) return null;
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(blob.iv, "base64url")
  );
  decipher.setAuthTag(Buffer.from(blob.tag, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.data, "base64url")),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString("utf8"));
}

function issueVaultToken(faceLabel = "Admin") {
  const payload = {
    scope: "vault_admin",
    label: String(faceLabel || "Admin").slice(0, 40),
    iat: Date.now(),
    exp: Date.now() + 2 * 60 * 60 * 1000, // 2-hour vault session
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", getTokenSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyVaultToken(req) {
  const authHdr = String(req?.headers?.authorization || req?.headers?.Authorization || "");
  if (!authHdr.startsWith("Bearer ")) return null;
  const token = authHdr.slice(7).trim();
  if (!token || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return null;
  const expected = crypto.createHmac("sha256", getTokenSecret()).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (payload?.scope !== "vault_admin" || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch (_) {
    return null;
  }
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

async function readVaultStore() {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/science_notes?id=eq.${encodeURIComponent(VAULT_DOC_ID)}&select=notes,updated_at`,
    {
      cache: "no-store",
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Cache-Control": "no-cache",
      },
    }
  );
  if (!res.ok) return { faces: [], settings: { ...DEFAULT_SETTINGS } };
  const rows = await res.json();
  const doc = Array.isArray(rows) && rows.length > 0 && Array.isArray(rows[0].notes) ? rows[0].notes[0] : null;
  if (!doc) return { faces: [], settings: { ...DEFAULT_SETTINGS } };

  const settings = {
    strictness: clampStrictness(doc.settings?.strictness),
    livenessRequired: doc.settings?.livenessRequired !== false,
  };

  if (doc.encryptedFaces) {
    try {
      const faces = decryptJson(doc.encryptedFaces);
      return { faces: Array.isArray(faces) ? faces : [], settings };
    } catch (_) {
      return { faces: [], settings, decryptError: true };
    }
  }
  return { faces: [], settings };
}

async function writeVaultStore(store) {
  const safeSettings = {
    strictness: clampStrictness(store.settings?.strictness),
    livenessRequired: store.settings?.livenessRequired !== false,
  };
  const payloadDoc = {
    version: 1,
    faceCount: Array.isArray(store.faces) ? store.faces.length : 0,
    settings: safeSettings,
    encryptedFaces: encryptJson(Array.isArray(store.faces) ? store.faces : []),
    updatedAt: new Date().toISOString(),
  };

  const res = await fetch(`${SUPABASE_URL}/rest/v1/science_notes`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify({
      id: VAULT_DOC_ID,
      notes: [payloadDoc],
      updated_at: payloadDoc.updatedAt,
    }),
  });
  if (!res.ok) {
    throw new Error(`Supabase error (${res.status})`);
  }
  return safeSettings;
}

function clampStrictness(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.strictness;
  return Math.max(0.36, Math.min(0.58, Math.round(n * 100) / 100));
}

function isValidDescriptor(vec) {
  return (
    Array.isArray(vec) &&
    vec.length === 128 &&
    vec.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 10)
  );
}

function sanitizeDescriptor(vec) {
  return vec.map((x) => Math.round(Number(x) * 1000000) / 1000000);
}

function euclideanDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function findBestFaceMatch(faces, probeDescriptors, threshold) {
  let bestFace = null;
  let bestDist = Infinity;

  for (const face of faces) {
    const samples = Array.isArray(face.descriptors) ? face.descriptors : [];
    for (const storedVec of samples) {
      if (!isValidDescriptor(storedVec)) continue;
      for (const probe of probeDescriptors) {
        if (!isValidDescriptor(probe)) continue;
        const dist = euclideanDistance(storedVec, probe);
        if (dist < bestDist) {
          bestDist = dist;
          bestFace = face;
        }
      }
    }
  }

  if (bestFace && bestDist <= threshold) {
    return { matched: true, face: bestFace, distance: Math.round(bestDist * 1000) / 1000 };
  }
  return { matched: false, face: null, distance: Number.isFinite(bestDist) ? Math.round(bestDist * 1000) / 1000 : null };
}

function toPublicFaceSummary(face) {
  return {
    id: face.id,
    label: face.label,
    sampleCount: Array.isArray(face.descriptors) ? face.descriptors.length : 0,
    createdAt: face.createdAt || null,
    updatedAt: face.updatedAt || null,
  };
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");

  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    const query = req.query || {};
    const action = String(query.action || "status").toLowerCase();

    // Public status check: leaks ZERO face names, IDs, or descriptors
    if (req.method === "GET" && action === "status") {
      const store = await readVaultStore();
      return res.status(200).json({
        hasFaces: store.faces.length > 0,
        count: store.faces.length,
        strictness: store.settings.strictness,
        livenessRequired: store.settings.livenessRequired,
      });
    }

    // Authenticated face list (metadata only — descriptors NEVER sent back to browser)
    if (req.method === "GET" && action === "list") {
      const session = verifyVaultToken(req);
      if (!session) return res.status(401).json({ error: "Vault Face ID session required." });
      const store = await readVaultStore();
      return res.status(200).json({
        faces: store.faces.map(toPublicFaceSummary),
        settings: store.settings,
      });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const body = await readJsonBody(req);
    const act = action || String(body.action || "").toLowerCase();

    // Server-side Face ID verification
    if (act === "verify") {
      const probes = Array.isArray(body.descriptors)
        ? body.descriptors.filter(isValidDescriptor).slice(0, 5)
        : isValidDescriptor(body.descriptor)
          ? [body.descriptor]
          : [];
      if (!probes.length) {
        return res.status(400).json({ error: "Valid 128-D face descriptor required." });
      }
      const store = await readVaultStore();
      if (!store.faces.length) {
        return res.status(409).json({ error: "No Face ID profiles enrolled yet.", needsBootstrap: true });
      }
      const result = findBestFaceMatch(store.faces, probes, store.settings.strictness);
      if (!result.matched) {
        return res.status(200).json({ matched: false, distance: result.distance, threshold: store.settings.strictness });
      }
      const token = issueVaultToken(result.face.label);
      return res.status(200).json({
        matched: true,
        label: result.face.label,
        distance: result.distance,
        threshold: store.settings.strictness,
        token,
      });
    }

    // One-time first-face bootstrap enrollment (ONLY allowed when 0 faces are enrolled)
    if (act === "bootstrap-enroll") {
      const store = await readVaultStore();
      if (store.faces.length > 0) {
        return res.status(403).json({
          error: "Face ID is already configured. Unlock with an enrolled face to add more faces.",
        });
      }
      const label = String(body.label || "Admin").trim().slice(0, 32) || "Admin";
      const rawSamples = Array.isArray(body.descriptors) ? body.descriptors : [];
      const validSamples = rawSamples.filter(isValidDescriptor).slice(0, 10).map(sanitizeDescriptor);
      if (validSamples.length < 1) {
        return res.status(400).json({ error: "At least one valid face scan descriptor is required." });
      }
      const newFace = {
        id: `face_${crypto.randomBytes(6).toString("hex")}`,
        label,
        descriptors: validSamples,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      store.faces = [newFace];
      await writeVaultStore(store);
      const token = issueVaultToken(newFace.label);
      return res.status(200).json({
        success: true,
        face: toPublicFaceSummary(newFace),
        faces: store.faces.map(toPublicFaceSummary),
        settings: store.settings,
        token,
      });
    }

    // All remaining mutations require an authenticated vault Face ID session token
    const session = verifyVaultToken(req);
    if (!session) return res.status(401).json({ error: "Vault Face ID session required." });

    if (act === "enroll") {
      const label = String(body.label || "Authorized Face").trim().slice(0, 32) || "Authorized Face";
      const replaceId = String(body.replaceId || "").trim();
      const rawSamples = Array.isArray(body.descriptors) ? body.descriptors : [];
      const validSamples = rawSamples.filter(isValidDescriptor).slice(0, 10).map(sanitizeDescriptor);
      if (validSamples.length < 1) {
        return res.status(400).json({ error: "At least one valid face scan descriptor is required." });
      }
      const store = await readVaultStore();
      if (store.faces.length >= 12 && !replaceId) {
        return res.status(400).json({ error: "Maximum of 12 authorized faces reached." });
      }
      const now = new Date().toISOString();
      let savedFace = null;
      if (replaceId) {
        const idx = store.faces.findIndex((f) => f.id === replaceId);
        if (idx < 0) return res.status(404).json({ error: "Face profile not found." });
        store.faces[idx] = {
          ...store.faces[idx],
          label,
          descriptors: validSamples,
          updatedAt: now,
        };
        savedFace = store.faces[idx];
      } else {
        savedFace = {
          id: `face_${crypto.randomBytes(6).toString("hex")}`,
          label,
          descriptors: validSamples,
          createdAt: now,
          updatedAt: now,
        };
        store.faces.push(savedFace);
      }
      await writeVaultStore(store);
      return res.status(200).json({
        success: true,
        face: toPublicFaceSummary(savedFace),
        faces: store.faces.map(toPublicFaceSummary),
        settings: store.settings,
      });
    }

    if (act === "delete") {
      const id = String(body.id || "").trim();
      const store = await readVaultStore();
      const next = store.faces.filter((f) => f.id !== id);
      if (next.length === store.faces.length) {
        return res.status(404).json({ error: "Face profile not found." });
      }
      store.faces = next;
      await writeVaultStore(store);
      return res.status(200).json({
        success: true,
        faces: store.faces.map(toPublicFaceSummary),
        settings: store.settings,
      });
    }

    if (act === "settings") {
      const store = await readVaultStore();
      store.settings = {
        strictness: body.strictness !== undefined ? clampStrictness(body.strictness) : store.settings.strictness,
        livenessRequired:
          body.livenessRequired !== undefined ? Boolean(body.livenessRequired) : store.settings.livenessRequired,
      };
      const saved = await writeVaultStore(store);
      return res.status(200).json({ success: true, settings: saved });
    }

    return res.status(400).json({ error: `Unknown action: ${act}` });
  } catch (err) {
    const causeCode = err?.cause?.code || err?.code || "";
    const msg = String(err?.message || "");
    if (causeCode === "ENOTFOUND" || /fetch failed/i.test(msg)) {
      return res.status(503).json({
        error: "Supabase database is currently paused or unreachable. Restore/unpause project nidkkbsmptiyixvealum in your Supabase dashboard, then retry Face ID.",
        code: "SUPABASE_UNREACHABLE",
      });
    }
    return res.status(500).json({ error: msg || "Face ID vault error" });
  }
};
