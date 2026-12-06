const express = require("express");
const axios = require("axios");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ============================================================
//  CORE HELPERS
// ============================================================

function parseCookieString(cookieString) {
  const cookies = {};
  for (const part of cookieString.trim().split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq !== -1) {
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (key) cookies[key] = value;
    }
  }
  return cookies;
}

function buildCookieStringFromPairs(pairs) {
  return pairs.map((p) => `${p.key}=${p.value}`).join("; ");
}

// Compute expiry (unix seconds) from `xs` cookie if present
function computeExpiryFromXs(cookies) {
  try {
    const xs = cookies.xs;
    if (!xs) return null;
    const decoded = decodeURIComponent(xs);
    const parts = decoded.split(":");
    if (parts.length >= 4) {
      const ts = parseInt(parts[3], 10);
      if (!isNaN(ts) && ts > 0) return ts;
    }
  } catch (e) {}
  return null;
}

// ============================================================
//  APPSTATE <-> COOKIE
// ============================================================

function appstateToCookie(appstateInput) {
  try {
    let appstate;
    if (typeof appstateInput === "string") {
      appstate = JSON.parse(appstateInput);
    } else {
      appstate = appstateInput;
    }

    if (!Array.isArray(appstate)) {
      return { success: false, error: "AppState must be a JSON array" };
    }

    const pairs = [];
    for (const item of appstate) {
      const key = item.key || "";
      const value = item.value || "";
      if (key) pairs.push({ key, value });
    }

    return { success: true, cookie: buildCookieStringFromPairs(pairs) };
  } catch (e) {
    return { success: false, error: `Invalid JSON format: ${e.message}` };
  }
}

function cookieToAppstate(cookieString) {
  try {
    const cookies = parseCookieString(cookieString);
    const xsExpiry = computeExpiryFromXs(cookies);
    const now = new Date().toISOString().replace("Z", ".000Z");

    const appstate = [];
    for (const [key, value] of Object.entries(cookies)) {
      const entry = {
        key,
        value,
        domain: "facebook.com",
        path: "/",
        hostOnly: false,
        creation: now,
        lastAccessed: now,
      };
      if (xsExpiry && (key === "xs" || key === "c_user")) {
        entry.expirationDate = xsExpiry * 1000;
      }
      appstate.push(entry);
    }

    return {
      success: true,
      appstate: JSON.stringify(appstate, null, 4),
      appstateArray: appstate,
    };
  } catch (e) {
    return { success: false, error: `Error converting: ${e.message}` };
  }
}

// ============================================================
//  NETSCAPE (JSON) <-> COOKIE / APPSTATE
// ============================================================

function parseNetscapeJson(input) {
  let arr;
  if (typeof input === "string") {
    arr = JSON.parse(input);
  } else {
    arr = input;
  }
  if (!Array.isArray(arr)) {
    throw new Error("Netscape must be a JSON array");
  }
  for (const c of arr) {
    if (typeof c !== "object" || c === null || !("name" in c)) {
      throw new Error("Each Netscape entry must have a 'name' field");
    }
  }
  return arr;
}

function netscapeToCookie(netscapeInput) {
  try {
    const arr = parseNetscapeJson(netscapeInput);
    const parts = arr
      .filter((c) => c.name)
      .map((c) => `${c.name}=${c.value ?? ""}`);
    return { success: true, cookie: parts.join("; ") };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function cookieToNetscape(cookieString) {
  try {
    const cookies = parseCookieString(cookieString);
    const xsExpiry = computeExpiryFromXs(cookies);
    const nowSec = Math.floor(Date.now() / 1000);
    const defaultExpiry = nowSec + 365 * 24 * 3600;

    const result = [];
    for (const [name, value] of Object.entries(cookies)) {
      const sessionKeys = new Set([
        "m_pixel_ratio",
        "wd",
        "x-referer",
        "presence",
      ]);
      const isSession = sessionKeys.has(name);

      const entry = {
        name,
        value,
        domain: ".facebook.com",
        hostOnly: false,
        path: "/",
        secure: true,
        httpOnly: ["xs", "datr", "sb", "fr", "pas", "ps_l", "ps_n"].includes(
          name
        ),
        sameSite: "no_restriction",
        session: isSession,
        firstPartyDomain: "",
        partitionKey: null,
        storeId: null,
      };

      if (!isSession) {
        if ((name === "xs" || name === "c_user") && xsExpiry) {
          entry.expirationDate = xsExpiry;
        } else {
          entry.expirationDate = defaultExpiry;
        }
      }

      result.push(entry);
    }

    return {
      success: true,
      netscape: JSON.stringify(result, null, 4),
      netscapeArray: result,
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function appstateToNetscape(appstateInput) {
  try {
    let appstate;
    if (typeof appstateInput === "string") {
      appstate = JSON.parse(appstateInput);
    } else {
      appstate = appstateInput;
    }
    if (!Array.isArray(appstate)) {
      throw new Error("AppState must be a JSON array");
    }

    const result = appstate.map((item) => {
      const name = item.key || item.name || "";
      const value = item.value ?? "";
      const expiry = item.expirationDate
        ? item.expirationDate > 1e12
          ? item.expirationDate / 1000
          : item.expirationDate
        : undefined;

      const entry = {
        name,
        value,
        domain: item.domain || ".facebook.com",
        hostOnly: item.hostOnly ?? false,
        path: item.path || "/",
        secure: true,
        httpOnly: ["xs", "datr", "sb", "fr", "pas", "ps_l", "ps_n"].includes(
          name
        ),
        sameSite: "no_restriction",
        session: !expiry,
        firstPartyDomain: "",
        partitionKey: null,
        storeId: null,
      };
      if (expiry) entry.expirationDate = expiry;
      return entry;
    });

    return {
      success: true,
      netscape: JSON.stringify(result, null, 4),
      netscapeArray: result,
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function netscapeToAppstate(netscapeInput) {
  try {
    const arr = parseNetscapeJson(netscapeInput);
    const now = new Date().toISOString().replace("Z", ".000Z");

    const result = arr.map((c) => {
      const entry = {
        key: c.name,
        value: c.value ?? "",
        domain: (c.domain || "facebook.com").replace(/^\./, ""),
        path: c.path || "/",
        hostOnly: c.hostOnly ?? false,
        creation: now,
        lastAccessed: now,
      };
      if (c.expirationDate) {
        entry.expirationDate =
          c.expirationDate > 1e12 ? c.expirationDate : c.expirationDate * 1000;
      }
      return entry;
    });

    return {
      success: true,
      appstate: JSON.stringify(result, null, 4),
      appstateArray: result,
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ============================================================
//  VALIDATION  (improved — honest about missing cookies)
// ============================================================

async function validateCookie(cookieString) {
  const log = [];
  const push = (type, msg) => log.push({ type, msg });

  try {
    const cookies = parseCookieString(cookieString);

    // Tier 1: absolutely required for any FB session
    const required = ["c_user", "xs", "datr", "sb"];
    // Tier 2: strongly recommended (missing = likely fails)
    const recommended = ["dbln", "oo", "fr", "pas"];
    // Tier 3: session-state cookies (nice to have)
    const sessionCookies = ["ps_l", "ps_n", "wd", "dpr", "locale"];

    const missing = required.filter((r) => !cookies[r]);
    if (missing.length > 0) {
      push("error", `LASPAG — Missing required cookies: ${missing.join(", ")}`);
      return { valid: false, status: "invalid", log };
    }

    push("success", `c_user: ${cookies.c_user}`);
    push("success", `xs: ${(cookies.xs || "").slice(0, 30)}...`);
    if (cookies.sb) push("success", `sb: ${cookies.sb}`);
    if (cookies.datr) push("success", `datr: ${cookies.datr.slice(0, 12)}...`);

    // Check recommended cookies
    const missingRecommended = recommended.filter((r) => !cookies[r]);
    if (missingRecommended.length > 0) {
      push(
        "warn",
        `Missing recommended cookies: ${missingRecommended.join(
          ", "
        )} — session may fail validation`
      );
    } else {
      push("success", `All recommended cookies present (dbln, oo, fr, pas)`);
    }

    // Report session cookies present
    const presentSession = sessionCookies.filter((c) => cookies[c]);
    if (presentSession.length > 0) {
      push("info", `Session cookies present: ${presentSession.join(", ")}`);
    }

    // Expiry check via xs timestamp
    try {
      const xsDecoded = decodeURIComponent(cookies.xs);
      const xsParts = xsDecoded.split(":");
      if (xsParts.length >= 4) {
        const expiry = parseInt(xsParts[3], 10);
        const current = Math.floor(Date.now() / 1000);
        if (!isNaN(expiry)) {
          const expiryDate = new Date(expiry * 1000);
          if (expiry < current) {
            push(
              "error",
              `LASPAG — Cookie expired on ${expiryDate.toLocaleString()}`
            );
            return { valid: false, status: "expired", log };
          } else {
            const daysLeft = Math.floor((expiry - current) / 86400);
            push(
              "success",
              `xs expiry: ${expiryDate.toLocaleString()} (${daysLeft} days left)`
            );
          }
        }
      }
    } catch (e) {
      push("warn", `Could not parse xs expiry: ${e.message}`);
    }

    // If recommended cookies are missing, short-circuit with a hint
    if (missingRecommended.length > 0) {
      push(
        "warn",
        "Skipping live API check — incomplete cookie set will almost certainly fail"
      );
      return {
        valid: false,
        status: "unknown",
        log,
        hint:
          "Your cookie is missing " +
          missingRecommended.join(" / ") +
          ". Re-export from a full logged-in browser session (DevTools → Application → Cookies → facebook.com), or copy the complete Cookie header from a working request.",
      };
    }

    // Live check with Facebook
    push("info", "Testing with Facebook API...");
    try {
      const res = await axios.get("https://www.facebook.com/me", {
        headers: {
          Cookie: cookieString,
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        timeout: 15000,
        maxRedirects: 5,
        validateStatus: () => true,
      });

      const finalUrl = res.request?.res?.responseUrl || "";
      if (finalUrl.includes("login") || finalUrl.includes("checkpoint")) {
        push("error", "LASPAG — Redirected to login/checkpoint");
        return { valid: false, status: "invalid", log };
      } else if (res.status === 200) {
        const body = typeof res.data === "string" ? res.data : "";
        const userIdMatch = body.match(/"USER_ID":"(\d+)"/);
        if (userIdMatch) {
          push("success", `Confirmed account ID: ${userIdMatch[1]}`);
        }
        push("success", "VALID — Cookie is working!");
        return { valid: true, status: "valid", log };
      } else {
        push("warn", `Unexpected response: HTTP ${res.status}`);
        return { valid: false, status: "unknown", log };
      }
    } catch (e) {
      push("warn", `Network error during validation: ${e.message}`);
      push(
        "warn",
        "Live check failed — this does not mean the cookie is invalid, just that FB couldn't be reached"
      );
      return { valid: null, status: "offline", log };
    }
  } catch (e) {
    push("error", `Validation error: ${e.message}`);
    return { valid: false, status: "error", log };
  }
}

// ============================================================
//  COOKIE DIFF TOOL
// ============================================================

function diffCookies(cookieA, cookieB) {
  const a = parseCookieString(cookieA);
  const b = parseCookieString(cookieB);

  const keysA = new Set(Object.keys(a));
  const keysB = new Set(Object.keys(b));
  const allKeys = new Set([...keysA, ...keysB]);

  const missingInB = []; // present in A, missing in B
  const missingInA = []; // present in B, missing in A
  const differentValues = [];
  const matching = [];

  for (const k of allKeys) {
    const inA = keysA.has(k);
    const inB = keysB.has(k);
    if (inA && !inB) missingInB.push(k);
    else if (!inA && inB) missingInA.push(k);
    else {
      if (a[k] === b[k]) matching.push(k);
      else
        differentValues.push({
          key: k,
          valueA: a[k],
          valueB: b[k],
        });
    }
  }

  // Critical cookie presence check
  const critical = ["c_user", "xs", "sb", "datr", "dbln", "oo", "fr", "pas"];
  const criticalStatus = critical.map((k) => ({
    key: k,
    inA: keysA.has(k),
    inB: keysB.has(k),
  }));

  return {
    totalA: keysA.size,
    totalB: keysB.size,
    missingInB,
    missingInA,
    matching: matching.sort(),
    differentValues,
    criticalStatus,
  };
}

// ============================================================
//  API ROUTES
// ============================================================

app.post("/api/appstate-to-cookie", async (req, res) => {
  const { appstate } = req.body;
  if (!appstate)
    return res.status(400).json({ success: false, error: "Missing appstate" });
  const result = appstateToCookie(appstate);
  if (!result.success) return res.status(400).json(result);
  const validation = await validateCookie(result.cookie);
  res.json({ ...result, validation });
});

app.post("/api/cookie-to-appstate", async (req, res) => {
  const { cookie } = req.body;
  if (!cookie)
    return res.status(400).json({ success: false, error: "Missing cookie" });
  const result = cookieToAppstate(cookie);
  if (!result.success) return res.status(400).json(result);
  const validation = await validateCookie(cookie);
  res.json({ ...result, validation });
});

app.post("/api/netscape-to-cookie", async (req, res) => {
  const { netscape } = req.body;
  if (!netscape)
    return res.status(400).json({ success: false, error: "Missing netscape" });
  const result = netscapeToCookie(netscape);
  if (!result.success) return res.status(400).json(result);
  const validation = await validateCookie(result.cookie);
  res.json({ ...result, validation });
});

app.post("/api/cookie-to-netscape", async (req, res) => {
  const { cookie } = req.body;
  if (!cookie)
    return res.status(400).json({ success: false, error: "Missing cookie" });
  const result = cookieToNetscape(cookie);
  if (!result.success) return res.status(400).json(result);
  const validation = await validateCookie(cookie);
  res.json({ ...result, validation });
});

app.post("/api/appstate-to-netscape", async (req, res) => {
  const { appstate } = req.body;
  if (!appstate)
    return res.status(400).json({ success: false, error: "Missing appstate" });
  const result = appstateToNetscape(appstate);
  if (!result.success) return res.status(400).json(result);
  const cookieRes = appstateToCookie(appstate);
  const validation = cookieRes.success
    ? await validateCookie(cookieRes.cookie)
    : null;
  res.json({ ...result, validation });
});

app.post("/api/netscape-to-appstate", async (req, res) => {
  const { netscape } = req.body;
  if (!netscape)
    return res.status(400).json({ success: false, error: "Missing netscape" });
  const result = netscapeToAppstate(netscape);
  if (!result.success) return res.status(400).json(result);
  const cookieRes = netscapeToCookie(netscape);
  const validation = cookieRes.success
    ? await validateCookie(cookieRes.cookie)
    : null;
  res.json({ ...result, validation });
});

app.post("/api/validate", async (req, res) => {
  const { cookie } = req.body;
  if (!cookie)
    return res.status(400).json({ success: false, error: "Missing cookie" });
  const validation = await validateCookie(cookie);
  res.json({ success: true, validation });
});

app.post("/api/diff", async (req, res) => {
  const { cookieA, cookieB } = req.body;
  if (!cookieA || !cookieB) {
    return res
      .status(400)
      .json({ success: false, error: "Provide cookieA and cookieB" });
  }
  try {
    const diff = diffCookies(cookieA, cookieB);
    res.json({ success: true, diff });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

// ============================================================
//  SERVE FRONTEND
// ============================================================

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`\n🚀 FB Converter running at http://localhost:${PORT}\n`);
});
