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

function escapeEmailHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function authEmailShell({ preheader, eyebrow, title, body, footer }) {
  return `
    <!doctype html>
    <html lang="en">
      <body style="margin:0;padding:0;background:#070b16;color:#f4f7ff;font-family:Arial,Helvetica,sans-serif;">
        <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeEmailHtml(preheader)}</div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#070b16;padding:28px 12px;">
          <tr><td align="center">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#0d1424;border:1px solid #202b43;border-radius:20px;overflow:hidden;">
              <tr><td style="padding:24px 30px 18px;background:#101a2e;border-bottom:1px solid #263653;">
                <div style="font-size:11px;font-weight:800;letter-spacing:2.2px;color:#67e8f9;">SKIENCE <span style="color:#697b9b;">//</span> SECURE LAB NETWORK</div>
                <div style="margin-top:15px;height:3px;width:100%;background:#172640;"><div style="height:3px;width:36%;background:#22d3ee;"></div></div>
              </td></tr>
              <tr><td style="padding:32px 30px 12px;">
                <div style="display:inline-block;padding:7px 10px;border:1px solid #29415e;border-radius:999px;color:#a5f3fc;font-size:10px;font-weight:800;letter-spacing:1.5px;">${escapeEmailHtml(eyebrow)}</div>
                <h1 style="margin:18px 0 10px;color:#ffffff;font-size:28px;line-height:1.2;letter-spacing:-.5px;">${escapeEmailHtml(title)}</h1>
                ${body}
              </td></tr>
              <tr><td style="padding:18px 30px 26px;">
                <div style="height:1px;background:#202b43;margin-bottom:16px;"></div>
                <p style="margin:0;color:#8795ad;font-size:12px;line-height:1.7;">${footer}</p>
                <p style="margin:18px 0 0;color:#64748b;font-size:10px;letter-spacing:1.3px;">SKIENCE.IO · KEEP EXPLORING</p>
              </td></tr>
            </table>
          </td></tr>
        </table>
      </body>
    </html>
  `;
}

async function sendVerificationCodeEmail(email, name, code) {
  const safeName = escapeEmailHtml(name || "there");
  const siteUrl = "https://skienceisthebest.vercel.app";
  const digits = String(code).split("").map((digit) => `<td align="center" style="width:44px;height:54px;background:#111d31;border:1px solid #2a4765;border-radius:10px;color:#e6fbff;font-size:28px;font-weight:800;letter-spacing:0;">${escapeEmailHtml(digit)}</td>`).join('<td style="width:7px;"></td>');
  const body = `
    <p style="margin:0 0 22px;color:#b8c4d9;font-size:15px;line-height:1.7;">Hi ${safeName} — run this clearance check to activate your Skience account and unlock your playlists.</p>
    <div style="padding:18px;background:#09101d;border:1px solid #263653;border-radius:16px;text-align:center;">
      <div style="margin-bottom:13px;color:#8192ad;font-size:10px;font-weight:800;letter-spacing:1.8px;">YOUR ONE-TIME ACCESS CODE</div>
      <table role="presentation" align="center" cellspacing="0" cellpadding="0" border="0"><tr>${digits}</tr></table>
      <p style="margin:14px 0 0;color:#8292aa;font-size:12px;">Code expires in <strong style="color:#cbd5e1;">10 minutes</strong>.</p>
    </div>
    <p style="margin:20px 0 0;color:#aab7ca;font-size:13px;line-height:1.7;">Enter the code in the Skience sign-in window. <a href="${siteUrl}" style="color:#67e8f9;font-weight:700;text-decoration:none;">Open Skience&nbsp;↗</a></p>
  `;
  const html = authEmailShell({
    preheader: "Your Skience access code is ready. It expires in 10 minutes.",
    eyebrow: "CLEARANCE CHECK",
    title: "One quick scan, then you’re in.",
    body,
    footer: "If you didn’t start this sign-up, you can ignore this message. No account changes will happen unless the code is entered.",
  });
  await sendEmail({
    email,
    name,
    subject: "Your Skience verification code is ready",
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
  const safeName = escapeEmailHtml(name || "there");
  const htmlHref = escapeEmailHtml(resetUrl || "");
  const body = `
    <p style="margin:0 0 22px;color:#b8c4d9;font-size:15px;line-height:1.7;">Hi ${safeName} — a password reset was requested for your Skience account. Use the secure link below to set a new password.</p>
    <div style="padding:20px;background:#09101d;border:1px solid #263653;border-radius:16px;text-align:center;">
      <div style="margin-bottom:16px;color:#8192ad;font-size:10px;font-weight:800;letter-spacing:1.8px;">ACCOUNT RECOVERY · SINGLE USE</div>
      <a href="${htmlHref}" style="display:inline-block;padding:14px 22px;border-radius:10px;background:#22d3ee;color:#06111c;text-decoration:none;font-size:14px;font-weight:800;letter-spacing:.5px;">RESET LAB ACCESS&nbsp; ↗</a>
      <p style="margin:15px 0 0;color:#8292aa;font-size:12px;">Link expires in <strong style="color:#cbd5e1;">15 minutes</strong> and works once.</p>
    </div>
    <p style="margin:20px 0 0;color:#8292aa;font-size:12px;line-height:1.7;">Button not opening? Copy this secure link into your browser:<br><a href="${htmlHref}" style="color:#67e8f9;word-break:break-all;">${htmlHref}</a></p>
  `;
  const html = authEmailShell({
    preheader: "A secure, single-use link to reset your Skience password.",
    eyebrow: "ACCOUNT RECOVERY",
    title: "Let’s get you back in.",
    body,
    footer: "If you didn’t request a reset, ignore this message. Your password stays the same, and the recovery link will expire automatically.",
  });
  await sendEmail({
    email,
    name,
    subject: "Secure link to reset your Skience password",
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
