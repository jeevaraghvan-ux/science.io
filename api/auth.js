// skience.io Authentication & 6-Digit Email Verification API for Vercel
// Stores salted scrypt credentials and 6-digit OTP verification state in Supabase,
// and dispatches verification emails via Resend (RESEND_API_KEY).
const crypto = require("node:crypto");

const SUPABASE_URL = "https://nidkkbsmptiyixvealum.supabase.co";
const SUPABASE_KEY = "sb_publishable_VIbgYVwvFU2bcPJNLWg4Qg_Be4paQ_6";

function getSessionSecret() {
  if (process.env.AUTH_SESSION_SECRET) return process.env.AUTH_SESSION_SECRET;
  const seed = process.env.RESEND_API_KEY || SUPABASE_KEY;
  return crypto.createHash("sha256").update(`${seed}:skience_session_key_v1`).digest("hex");
}

function userDocId(email) {
  const hash = crypto.createHash("sha256").update(String(email || "").toLowerCase().trim()).digest("hex").slice(0, 24);
  return `auth_user_${hash}`;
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

async function readSupaDoc(id) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/science_notes?id=eq.${encodeURIComponent(id)}&select=notes,updated_at`, {
    cache: "no-store",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Cache-Control": "no-cache",
    },
  });
  if (!res.ok) return null;
  const rows = await res.json();
  if (Array.isArray(rows) && rows.length > 0 && Array.isArray(rows[0].notes)) {
    return rows[0].notes[0] || null;
  }
  return null;
}

async function writeSupaDoc(id, doc) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/science_notes`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify({
      id,
      notes: [doc],
      updated_at: new Date().toISOString(),
    }),
  });
  if (!res.ok) {
    throw new Error(`Database error (${res.status})`);
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHex) {
  const actual = crypto.scryptSync(String(password), String(salt || ""), 64);
  const expected = Buffer.from(String(expectedHex || ""), "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function hashOtp(code, salt) {
  return crypto.createHash("sha256").update(`${String(code)}:${String(salt)}`).digest("hex");
}

function issueSessionToken(user, remember = true) {
  const isRemembered = remember !== false;
  const ttlMs = isRemembered ? 365 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const payload = {
    uid: user.uid,
    email: user.email,
    name: user.name || user.email.split("@")[0],
    rem: isRemembered,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifySessionToken(reqOrToken) {
  let token = "";
  if (typeof reqOrToken === "string") {
    token = reqOrToken;
  } else if (reqOrToken && reqOrToken.headers) {
    const authHdr = String(reqOrToken.headers.authorization || reqOrToken.headers.Authorization || "");
    if (authHdr.startsWith("Bearer ")) token = authHdr.slice(7).trim();
  }
  if (!token || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload?.uid || !payload?.email || Number(payload.exp) < Date.now()) return null;
    return {
      uid: payload.uid,
      email: payload.email,
      name: payload.name || payload.email.split("@")[0],
      rem: payload.rem !== false,
    };
  } catch (_) {
    return null;
  }
}

async function sendEmail({ email, name, subject, html }) {
  const safeName = String(name || "there").replace(/[<>&]/g, "");
  const brevoKey = process.env.BREVO_API_KEY;
  if (brevoKey) {
    const rawSender = process.env.BREVO_SENDER_EMAIL || process.env.AUTH_FROM_EMAIL || "";
    const angleMatch = rawSender.match(/<([^>]+)>/);
    const senderEmail = (angleMatch ? angleMatch[1] : rawSender).trim();
    if (!senderEmail) {
      const err = new Error("Brevo sender email is not configured. Add BREVO_SENDER_EMAIL in Vercel Environment Variables.");
      err.statusCode = 503;
      throw err;
    }
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": brevoKey,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { name: "skience.io", email: senderEmail },
        to: [{ email, name: safeName || email.split("@")[0] }],
        subject,
        htmlContent: html,
      }),
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => "");
      const err = new Error(`Failed to send email via Brevo (${res.status}): ${msg.slice(0, 140)}`);
      err.statusCode = 502;
      throw err;
    }
    return;
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    const err = new Error("Email sender is not configured yet. Add BREVO_API_KEY (or RESEND_API_KEY) in Vercel Environment Variables.");
    err.statusCode = 503;
    throw err;
  }
  const fromAddr = process.env.AUTH_FROM_EMAIL || "skience.io <onboarding@resend.dev>";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromAddr,
      to: [email],
      subject,
      html,
    }),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => "");
    const err = new Error(`Failed to send email (${res.status}): ${msg.slice(0, 140)}`);
    err.statusCode = 502;
    throw err;
  }
}

async function sendVerificationCodeEmail(email, name, code) {
  const safeName = String(name || "there").replace(/[<>&]/g, "");
  const siteUrl = "https://skienceisthebest.vercel.app";
  const brandLink = `<a href="${siteUrl}" style="color:#60a5fa; text-decoration:underline;">skience.io</a>`;
  const html = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#09090d; color:#f4f4f5; padding:28px; border-radius:14px; max-width:460px; margin:0 auto;">
          <h2 style="margin:0 0 8px; color:#ffffff;">Verify your email for ${brandLink}</h2>
          <p style="margin:0 0 18px; color:#a1a1aa; font-size:14px;">Hi ${safeName}, enter this 6-digit code on <a href="${siteUrl}" style="color:#93c5fd;">${siteUrl}</a> to verify your email and unlock playlists &amp; imports:</p>
          <div style="font-size:32px; font-weight:800; letter-spacing:8px; text-align:center; padding:16px; background:#14151c; border:1px solid rgba(255,255,255,0.14); border-radius:12px; color:#60a5fa;">${code}</div>
          <p style="margin:16px 0 0; color:#71717a; font-size:12px;">This code expires in 10 minutes.</p>
        </div>
      `;
  await sendEmail({
    email,
    name,
    subject: `Verify your email for skience.io — code ${code}`,
    html,
  });
}

function hashResetToken(token, salt) {
  return crypto.createHash("sha256").update(`${salt}:${token}`).digest("hex");
}

function getResetBaseUrl(req) {
  const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "").trim();
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
    return `http://${host}`;
  }
  return "https://skienceisthebest.vercel.app";
}

async function sendPasswordResetEmail(email, name, resetUrl) {
  const safeName = String(name || "there").replace(/[<>&]/g, "");
  const htmlHref = String(resetUrl || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
  const brandLink = `<a href="https://skienceisthebest.vercel.app" style="color:#60a5fa; text-decoration:underline;">skience.io</a>`;
  const html = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#09090d; color:#f4f4f5; padding:28px; border-radius:14px; max-width:460px; margin:0 auto;">
          <h2 style="margin:0 0 8px; color:#ffffff;">Reset your password for ${brandLink}</h2>
          <p style="margin:0 0 20px; color:#a1a1aa; font-size:14px;">Hi ${safeName}, click the button below to choose a new password for your account:</p>
          <div style="text-align:center; margin:20px 0;">
            <a href="${htmlHref}" style="display:inline-block; background:#3b82f6; color:#ffffff; text-decoration:none; font-weight:700; font-size:15px; padding:12px 24px; border-radius:10px;">Reset Password</a>
          </div>
          <p style="margin:16px 0 0; color:#71717a; font-size:12px;">Or open this link: <a href="${htmlHref}" style="color:#93c5fd; word-break:break-all;">${htmlHref}</a></p>
          <p style="margin:12px 0 0; color:#71717a; font-size:12px;">This link expires in 15 minutes and works only once. If you didn't request this, you can safely ignore this email.</p>
        </div>
      `;
  await sendEmail({
    email,
    name,
    subject: "Reset your password for skience.io",
    html,
  });
}

async function handleRequest(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");

  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    const query = req.query || {};
    const action = String(query.action || "").toLowerCase();

    if (req.method === "GET" && action === "me") {
      const user = verifySessionToken(req);
      if (!user) return res.status(401).json({ error: "Not signed in" });
      return res.status(200).json({
        user: { uid: user.uid, email: user.email, name: user.name },
        token: issueSessionToken(user, user.rem),
        rememberMe: user.rem,
      });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const body = await readJsonBody(req);
    const act = action || String(body.action || "").toLowerCase();

    if (act === "signup") {
      const email = String(body.email || "").toLowerCase().trim();
      const password = String(body.password || "");
      const name = String(body.name || email.split("@")[0] || "Listener").trim().slice(0, 40);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "Enter a valid email address." });
      }
      if (password.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters." });
      }

      const docId = userDocId(email);
      const existing = await readSupaDoc(docId);
      if (existing && existing.verified) {
        return res.status(409).json({ error: "An account with this email already exists. Please sign in." });
      }

      const code = String(crypto.randomInt(100000, 1000000));
      const { salt, hash } = hashPassword(password);
      const otpSalt = crypto.randomBytes(8).toString("hex");
      const doc = {
        uid: existing?.uid || crypto.createHash("sha256").update(email).digest("hex").slice(0, 20),
        email,
        name,
        passwordSalt: salt,
        passwordHash: hash,
        verified: false,
        otpSalt,
        otpHash: hashOtp(code, otpSalt),
        otpExpiresAt: Date.now() + 10 * 60 * 1000,
        otpSentAt: Date.now(),
        otpAttempts: 0,
        createdAt: existing?.createdAt || new Date().toISOString(),
      };

      await sendVerificationCodeEmail(email, name, code);
      await writeSupaDoc(docId, doc);
      return res.status(200).json({ success: true, message: `6-digit verification code sent to ${email}.` });
    }

    if (act === "resend") {
      const email = String(body.email || "").toLowerCase().trim();
      const docId = userDocId(email);
      const userDoc = await readSupaDoc(docId);
      if (!userDoc) return res.status(404).json({ error: "Account not found. Please sign up first." });
      if (userDoc.verified) return res.status(400).json({ error: "Email is already verified. Please sign in." });
      if (Date.now() - Number(userDoc.otpSentAt || 0) < 25000) {
        return res.status(429).json({ error: "Wait 25 seconds before requesting another code." });
      }

      const code = String(crypto.randomInt(100000, 1000000));
      const otpSalt = crypto.randomBytes(8).toString("hex");
      userDoc.otpSalt = otpSalt;
      userDoc.otpHash = hashOtp(code, otpSalt);
      userDoc.otpExpiresAt = Date.now() + 10 * 60 * 1000;
      userDoc.otpSentAt = Date.now();
      userDoc.otpAttempts = 0;

      await sendVerificationCodeEmail(email, userDoc.name, code);
      await writeSupaDoc(docId, userDoc);
      return res.status(200).json({ success: true, message: `New code sent to ${email}.` });
    }

    if (act === "verify") {
      const email = String(body.email || "").toLowerCase().trim();
      const code = String(body.code || "").replace(/\s+/g, "");
      if (!email || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: "Enter the 6-digit verification code." });
      }

      const docId = userDocId(email);
      const userDoc = await readSupaDoc(docId);
      if (!userDoc) return res.status(404).json({ error: "No pending account found for that email." });
      if (Number(userDoc.otpAttempts || 0) >= 6) {
        return res.status(429).json({ error: "Too many failed code attempts. Click Resend Code." });
      }
      if (Date.now() > Number(userDoc.otpExpiresAt || 0)) {
        return res.status(400).json({ error: "Verification code expired. Click Resend Code." });
      }

      const expected = Buffer.from(String(userDoc.otpHash || ""), "hex");
      const actual = Buffer.from(hashOtp(code, userDoc.otpSalt), "hex");
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        userDoc.otpAttempts = Number(userDoc.otpAttempts || 0) + 1;
        await writeSupaDoc(docId, userDoc);
        return res.status(400).json({ error: "Incorrect verification code." });
      }

      userDoc.verified = true;
      userDoc.verifiedAt = new Date().toISOString();
      delete userDoc.otpHash;
      delete userDoc.otpSalt;
      delete userDoc.otpExpiresAt;
      await writeSupaDoc(docId, userDoc);

      const rememberMe = body.rememberMe !== false;
      const user = { uid: userDoc.uid, email: userDoc.email, name: userDoc.name };
      return res.status(200).json({ success: true, token: issueSessionToken(user, rememberMe), user, rememberMe });
    }

    if (act === "signin") {
      const email = String(body.email || "").toLowerCase().trim();
      const password = String(body.password || "");
      const docId = userDocId(email);
      const userDoc = await readSupaDoc(docId);
      if (!userDoc || !verifyPassword(password, userDoc.passwordSalt, userDoc.passwordHash)) {
        return res.status(401).json({ error: "Invalid email or password." });
      }
      if (!userDoc.verified) {
        return res.status(403).json({
          error: "Please verify your email with the 6-digit code sent to your inbox.",
          needsVerification: true,
        });
      }

      const rememberMe = body.rememberMe !== false;
      const user = { uid: userDoc.uid, email: userDoc.email, name: userDoc.name };
      return res.status(200).json({ success: true, token: issueSessionToken(user, rememberMe), user, rememberMe });
    }

    if (act === "forgot-password") {
      const email = String(body.email || "").toLowerCase().trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "Enter a valid email address." });
      }
      const docId = userDocId(email);
      const userDoc = await readSupaDoc(docId);
      if (userDoc) {
        if (Date.now() - Number(userDoc.resetSentAt || 0) < 25000) {
          return res.status(429).json({ error: "Wait 25 seconds before requesting another reset link." });
        }
        const rawToken = crypto.randomBytes(32).toString("hex");
        const resetSalt = crypto.randomBytes(8).toString("hex");
        userDoc.resetTokenSalt = resetSalt;
        userDoc.resetTokenHash = hashResetToken(rawToken, resetSalt);
        userDoc.resetExpiresAt = Date.now() + 15 * 60 * 1000;
        userDoc.resetSentAt = Date.now();
        userDoc.resetAttempts = 0;

        const resetUrl = `${getResetBaseUrl(req)}/?resetToken=${encodeURIComponent(rawToken)}&email=${encodeURIComponent(email)}`;
        await sendPasswordResetEmail(email, userDoc.name, resetUrl);
        await writeSupaDoc(docId, userDoc);
      }
      return res.status(200).json({
        success: true,
        message: "Please check your inbox for your password reset link.",
      });
    }

    if (act === "reset-password") {
      const email = String(body.email || "").toLowerCase().trim();
      const token = String(body.token || "").trim();
      const password = String(body.newPassword || body.password || "");
      if (!email || !/^[a-f0-9]{32,128}$/i.test(token)) {
        return res.status(400).json({ error: "This reset link is invalid or incomplete." });
      }
      if (password.length < 6) {
        return res.status(400).json({ error: "New password must be at least 6 characters." });
      }

      const docId = userDocId(email);
      const userDoc = await readSupaDoc(docId);
      if (!userDoc || !userDoc.resetTokenHash || !userDoc.resetTokenSalt) {
        return res.status(400).json({ error: "This reset link has already been used or expired. Request a new one." });
      }
      if (Date.now() > Number(userDoc.resetExpiresAt || 0)) {
        return res.status(400).json({ error: "This reset link expired. Request a new password reset link." });
      }

      const expected = Buffer.from(String(userDoc.resetTokenHash), "hex");
      const actual = Buffer.from(hashResetToken(token, userDoc.resetTokenSalt), "hex");
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        userDoc.resetAttempts = Number(userDoc.resetAttempts || 0) + 1;
        if (userDoc.resetAttempts >= 5) {
          delete userDoc.resetTokenHash;
          delete userDoc.resetTokenSalt;
          delete userDoc.resetExpiresAt;
        }
        await writeSupaDoc(docId, userDoc);
        return res.status(400).json({ error: "Invalid reset link. Request a new password reset link." });
      }

      const { salt, hash } = hashPassword(password);
      userDoc.passwordSalt = salt;
      userDoc.passwordHash = hash;
      userDoc.verified = true;
      userDoc.verifiedAt = userDoc.verifiedAt || new Date().toISOString();
      delete userDoc.resetTokenHash;
      delete userDoc.resetTokenSalt;
      delete userDoc.resetExpiresAt;
      delete userDoc.resetAttempts;
      delete userDoc.otpHash;
      delete userDoc.otpSalt;
      delete userDoc.otpExpiresAt;
      await writeSupaDoc(docId, userDoc);

      const rememberMe = body.rememberMe !== false;
      const user = { uid: userDoc.uid, email: userDoc.email, name: userDoc.name };
      return res.status(200).json({ success: true, token: issueSessionToken(user, rememberMe), user, rememberMe });
    }

    return res.status(400).json({ error: `Unknown auth action: ${act}` });
  } catch (err) {
    return res.status(err?.statusCode || 500).json({ error: err?.message || "Auth error" });
  }
}

module.exports = handleRequest;
module.exports.verifySessionToken = verifySessionToken;
module.exports.readSupaDoc = readSupaDoc;
module.exports.writeSupaDoc = writeSupaDoc;
