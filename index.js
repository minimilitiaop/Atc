const express = require("express");
const axios = require("axios");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "5mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------- Conversion Utilities ----------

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

    const cookieParts = [];
    for (const item of appstate) {
      const key = item.key || "";
      const value = item.value || "";
      if (key) cookieParts.push(`${key}=${value}`);
    }

    return { success: true, cookie: cookieParts.join("; ") };
  } catch (e) {
    return { success: false, error: `Invalid JSON format: ${e.message}` };
  }
}

function cookieToAppstate(cookieString) {
  try {
    const appstate = [];
    const now = new Date().toISOString().replace("Z", ".000Z");

    const parts = cookieString.trim().split("; ");
    for (const part of parts) {
      const eqIndex = part.indexOf("=");
      if (eqIndex !== -1) {
        const key = part.slice(0, eqIndex).trim();
        const value = part.slice(eqIndex + 1).trim();
        if (!key) continue;

        appstate.push({
          key,
          value,
          domain: "facebook.com",
          path: "/",
          hostOnly: false,
          creation: now,
          lastAccessed: now,
        });
      }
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

// ---------- Validation ----------

async function validateCookie(cookieString) {
  const log = [];
  const push = (type, msg) => log.push({ type, msg });

  try {
    // Parse cookies
    const cookies = {};
    for (const part of cookieString.trim().split("; ")) {
      const eq = part.indexOf("=");
      if (eq !== -1) {
        cookies[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
    }

    // Required cookies
    const required = ["c_user", "xs", "datr", "sb"];
    const missing = required.filter((r) => !cookies[r]);

    if (missing.length > 0) {
      push("error", `LASPAG — Missing required cookies: ${missing.join(", ")}`);
      return { valid: false, status: "invalid", log };
    }

    push("success", `c_user: ${cookies.c_user}`);
    push(
      "success",
      `xs: ${(cookies.xs || "").slice(0, 30)}...`
    );

    // Expiry check for xs
    const xs = cookies.xs || "";
    try {
      const xsDecoded = decodeURIComponent(xs);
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
            push(
              "success",
              `Cookie expires on: ${expiryDate.toLocaleString()}`
            );
          }
        }
      }
    } catch (e) {
      push("warn", `Could not parse xs expiry: ${e.message}`);
    }

    // Live check with Facebook
    push("info", "Testing with Facebook API...");
    try {
      const res = await axios.get("https://www.facebook.com/me", {
        headers: {
          Cookie: cookieString,
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
        timeout: 15000,
        maxRedirects: 5,
        validateStatus: () => true,
      });

      const finalUrl = res.request?.res?.responseUrl || "";
      if (finalUrl.includes("login") || finalUrl.includes("checkpoint")) {
        push("error", "LASPAG — Redirected to login/checkpoint (invalid cookie)");
        return { valid: false, status: "invalid", log };
      } else if (res.status === 200) {
        push("success", "VALID — Cookie is working!");
        return { valid: true, status: "valid", log };
      } else {
        push("warn", `Unexpected response: HTTP ${res.status}`);
        return { valid: false, status: "unknown", log };
      }
    } catch (e) {
      push("warn", `Network error during validation: ${e.message}`);
      push("info", "Cookie format looks valid (offline check passed)");
      return { valid: null, status: "offline", log };
    }
  } catch (e) {
    push("error", `Validation error: ${e.message}`);
    return { valid: false, status: "error", log };
  }
}

// ---------- API Routes ----------

app.post("/api/appstate-to-cookie", async (req, res) => {
  const { appstate } = req.body;
  if (!appstate) {
    return res.status(400).json({ success: false, error: "Missing appstate input" });
  }

  const result = appstateToCookie(appstate);
  if (!result.success) {
    return res.status(400).json(result);
  }

  const validation = await validateCookie(result.cookie);
  res.json({ ...result, validation });
});

app.post("/api/cookie-to-appstate", async (req, res) => {
  const { cookie } = req.body;
  if (!cookie) {
    return res.status(400).json({ success: false, error: "Missing cookie input" });
  }

  const result = cookieToAppstate(cookie);
  if (!result.success) {
    return res.status(400).json(result);
  }

  const validation = await validateCookie(cookie);
  res.json({
    success: true,
    appstate: result.appstate,
    validation,
  });
});

app.post("/api/validate", async (req, res) => {
  const { cookie } = req.body;
  if (!cookie) {
    return res.status(400).json({ success: false, error: "Missing cookie input" });
  }
  const validation = await validateCookie(cookie);
  res.json({ success: true, validation });
});

// ---------- Serve frontend ----------

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ---------- Start server ----------

app.listen(PORT, () => {
  console.log(`\n🚀 FB Cookie Converter running at http://localhost:${PORT}`);
  console.log(`📦 Environment: ${process.env.NODE_ENV || "development"}\n`);
});
