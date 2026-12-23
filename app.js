/* Cross Company Crew App — scaffold frontend.
 *
 * Wired to Supabase: magic-link sign-in, session handling, and the six tabs
 * reading/writing the tables from supabase/schema.sql. This is Phase 1
 * groundwork: correct auth flow, data wiring, and structure over polish.
 */

// ===========================================================================
// CONFIG — David: paste these two values from the Supabase project settings
// (Project Settings -> API). The anon key is safe to ship in the frontend;
// the service role key must NEVER go here — it belongs to Muse only.
// ===========================================================================
const SUPABASE_URL = "https://isryysmhmxaurhgjwjdd.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_tda-SDg3tVfXwqyPTzcDGA_YzU51WD1";
// Muse's own Brother Talk identity (David, Dec 2, 2026): messages from
// this profile render in Muse's color; tag @Muse in Brother Talk and
// Muse replies in the chat.
const MUSE_ID = "5ec08000-cfe9-4561-8818-1764341bb859";
// ===========================================================================

// Web push: the VAPID public key identifies this app to the push
// services; it is safe to ship in the frontend. The matching private
// key stays with Muse's sender (doorbell/push_notify.py) and must
// NEVER go here. TODO at go-live: replace the placeholder with the
// real generated public key, or the More > Settings toggle will
// explain that notifications are not switched on yet.
const VAPID_PUBLIC_KEY = "BGCVAib3WR9aE4Xp32YWRcgHGZ-3UBeVxhE-h2hfpGOcR5ROiLZYaWzGWfAikj-IYCIcHaMpKnkSdAyDJv8t4ds";

const configured =
  !SUPABASE_URL.includes("PASTE_") && !SUPABASE_ANON_KEY.includes("PASTE_");

const supa = configured
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

// ---------------------------------------------------------------------------
// Error visibility (Dec 5, 2026): uncaught errors and failed page renders
// are reported to the app_errors table so Muse can see a failure on
// either brother's phone without it being reported by hand. Fire and
// forget: reporting must never throw, loop, or slow the app down, so it
// is throttled (5 per session, same message once) and fully guarded.
// ---------------------------------------------------------------------------
const APP_VERSION = (() => {
  const el = document.querySelector('script[src*="app.js?v="]');
  const m = el && el.src.match(/v=([0-9-]+)/);
  return m ? m[1] : "unknown";
})();
let _errCount = 0;
const _errSeen = new Set();
function reportError(context, err) {
  try {
    if (!supa || _errCount >= 5) return;
    const message = String((err && err.message) || err || "unknown error").slice(0, 500);
    const key = context + "|" + message;
    if (_errSeen.has(key)) return;
    _errSeen.add(key);
    _errCount++;
    supa.from("app_errors").insert({
      user_id: (typeof session !== "undefined" && session && session.user && session.user.id) || null,
      message,
      stack: err && err.stack ? String(err.stack).slice(0, 2000) : null,
      context: String(context || "").slice(0, 200),
      app_version: APP_VERSION,
      user_agent: navigator.userAgent.slice(0, 300),
    }).then(() => {}, () => {});
  } catch (e) { /* reporting never breaks the app */ }
}
window.addEventListener("error", (e) => reportError("window.onerror", e.error || e.message));
window.addEventListener("unhandledrejection", (e) => reportError("unhandledrejection", e.reason));

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
// Theme: dark by default; the More tab switch persists the choice.
try {
  const savedTheme = localStorage.getItem("ccc-theme");
  if (savedTheme === "light" || savedTheme === "dark") {
    document.documentElement.dataset.theme = savedTheme;
  }
} catch (e) { /* private mode */ }

let session = null;
let profile = null;

// Profiles cache (Dec 5, 2026, efficiency): profile rows carry
// avatar_data, which can be a megabyte-plus data URL. Several renders
// used to refetch every profile (or embed avatar_data on every action
// and message row) on every tap. Fetch the list once per session and
// resolve names/avatars from memory instead.
let _profilesCache = null;
async function allProfiles() {
  if (_profilesCache) return _profilesCache;
  const { data } = await supa.from("profiles").select("id, display_name, avatar_data");
  _profilesCache = data || [];
  return _profilesCache;
}
function avatarOf(profiles, id) {
  const p = (profiles || []).find((x) => x.id === id);
  return p ? p.avatar_data : null;
}
let currentTab = "home";
let pendingCardRef = null; // { card_type, card_id, label } set by a talk button
let pendingReply = null; // { id, name, snippet } set by a message's Reply action
let chatRestoreScroll = null; // list scroll to restore after a reaction re-render
// Brother Talk send guard + idempotency (Dec 15, 2026 fix package):
// one send in flight at a time, and one client key per composed
// message, reused if the send is retried, so a double-tap can only
// ever create one message row (the messages table dedupes on the
// key — see supabase/messages-client-key-and-realtime.sql).
let chatSendInFlight = false;
let chatDraftKey = null;
function chatDraftClientKey() {
  if (!chatDraftKey) {
    chatDraftKey = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : "ck-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }
  return chatDraftKey;
}
const REACTION_EMOJIS = ["❤️", "👍", "🔥", "🙏", "😂", "😮"];

const $ = (sel) => document.querySelector(sel);
const view = () => $("#view");

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Profile pictures (David, Dec 4, 2026): a person can upload a photo
// or a GIF in More > Your profile; it is stored on their profile row as
// avatar_data (a data URL) and shows wherever their name or colored
// circle used to stand alone: Brother Talk, edit bubbles and history,
// decision cards, and the header. No picture yet: the colored initial
// circle stays as the fallback.
function avatarHTML(name, data, size) {
  const cls = `avatar avatar-${size || "md"}`;
  if (data) return `<img class="${cls}" src="${data}" alt="">`;
  // Muse's own identity (David, Dec 15, 2026): wherever Muse's
  // actions or messages render, its avatar is the violet "M" on the
  // same violet-blue gradient as its Brother Talk bubble — never a
  // generic initial circle.
  if (name === "Muse") return `<span class="${cls} avatar-initial avatar-Muse">M</span>`;
  const bg = name === "Matthew" ? ` style="background:var(--gold)"` : "";
  return `<span class="${cls} avatar-initial"${bg}>${esc((name || "?").slice(0, 1).toUpperCase())}</span>`;
}

function fmtDayISO(iso) { return new Date(iso + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }); }
function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDaysISO(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const pad = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayLabel(iso, index) {
  const d = new Date(iso + "T12:00:00");
  const name = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  if (index === 0) return `Today — ${name}`;
  if (index === 1) return `Tomorrow — ${name}`;
  return name;
}

// Clickable rows and tiles that jump between tabs. A row may also
// carry data-goto-target (David, Dec 3, 2026): after the tab renders,
// scroll straight to that exact card and flash it, so a Home alert
// lands on the very clip or decision it names, on the right day,
// instead of the top of the tab.
// Wait for a card to actually render, then land on it. Tab renders
// are async (data + signed video URLs), so this polls generously;
// the old version gave up after ~2 seconds and left David at the
// top of the tab (David, Dec 4, 2026: notifications did not take
// him to the right card).
async function scrollToCardWhenReady(target, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const el = document.getElementById(target) ||
      document.querySelector(`[data-card-anchor="${target}"]`);
    if (el) {
      landOnCard(el);
      return true;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// Land on a card and STAY on it (David, Dec 5, 2026): a single
// scrollIntoView was not enough. The alert for the 8:15 PM story
// dropped him on the 7:30 PM card above it instead, because the
// cards above the target keep growing as their videos and posters
// load, pushing the target down the column after the scroll has
// already settled. So the landing repeats for about two seconds
// while the media settles (the same trick restorePlace uses), and
// lets go the moment David starts scrolling himself.
let landToken = 0;
function landOnCard(el) {
  const token = ++landToken;
  const cancel = () => { if (landToken === token) landToken++; };
  window.addEventListener("touchstart", cancel, { once: true, passive: true });
  window.addEventListener("wheel", cancel, { once: true, passive: true });
  const go = (smooth) => {
    if (landToken !== token) return;
    el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
    el.classList.add("flash");
  };
  go(true);
  [250, 600, 1200, 2000].forEach((ms) => setTimeout(() => go(false), ms));
  setTimeout(() => el.classList.remove("flash"), 2400);
}

document.addEventListener("click", async (e) => {
  const g = e.target.closest("[data-goto]");
  if (!g) return;
  const target = g.dataset.gotoTarget;
  await renderTab(g.dataset.goto);
  if (!target) return;
  if (await scrollToCardWhenReady(target)) return;
  // The card is not on that tab: Tasks only carries today and
  // tomorrow, so a clip further out lives on the Calendar instead
  // (and the reverse for a slot card). Try the other clip view
  // before giving up, so every alert lands on its card.
  if (target.startsWith("card-clip-") || target.startsWith("card-slot-")) {
    const alt = g.dataset.goto === "calendar" ? "clips" : "calendar";
    await renderTab(alt);
    await scrollToCardWhenReady(target);
  }
});

// Pull-to-refresh (David, Dec 3, 2026): pull down from the very top of
// any tab, like other apps, to refresh. FIX (same night): the first
// version only re-rendered the tab's data, so a newly deployed app
// version never arrived and the pull looked dead. A real pull now
// does the same hard refresh as the Home hero tap: a cache-busting
// reload that fetches the newest app files AND fresh data. The
// release check also tracks the deepest pull distance directly
// instead of reading the indicator's label text.
(() => {
  let startY = null, pulling = false, maxDy = 0;
  const THRESHOLD = 70;
  const atTop = () => (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
  const indicator = () => {
    let el = document.getElementById("ptr-indicator");
    if (!el) {
      el = document.createElement("div");
      el.id = "ptr-indicator";
      el.textContent = "Pull to refresh";
      document.body.appendChild(el);
    }
    return el;
  };
  document.addEventListener("touchstart", (e) => {
    // Touches that start inside the chat message list belong to the
    // list's own scrolling (David, Dec 4, 2026): scrolling up through
    // older messages there must never read as a pull-to-refresh.
    const inMsgList = !!e.target.closest?.("#msg-list");
    startY = !inMsgList && atTop() && e.touches.length === 1 ? e.touches[0].clientY : null;
    pulling = false; maxDy = 0;
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy > maxDy) maxDy = dy;
    if (dy > 12 && atTop()) {
      pulling = true;
      const el = indicator();
      const pull = Math.min(dy, 110);
      el.style.transform = `translate(-50%, ${pull - 46}px)`;
      el.textContent = pull >= THRESHOLD ? "Release to refresh" : "Pull to refresh";
      el.classList.add("ptr-show");
      if (e.cancelable) e.preventDefault();
    }
  }, { passive: false });
  document.addEventListener("touchend", () => {
    if (startY === null) return;
    const el = document.getElementById("ptr-indicator");
    const shouldRefresh = pulling && maxDy >= THRESHOLD;
    startY = null; pulling = false; maxDy = 0;
    if (el) { el.classList.remove("ptr-show"); el.style.transform = ""; }
    if (shouldRefresh) {
      const ind = indicator();
      ind.textContent = "Refreshing...";
      ind.classList.add("ptr-show");
      // Remember the current tab so the reload lands right back on
      // it (David, Dec 4, 2026: pull to refresh should refresh the
      // app but keep him on the same page, not dump him on Home).
      try {
        sessionStorage.setItem("ccc-ptr-resume", JSON.stringify({ tab: currentTab, t: Date.now() }));
      } catch (err) { /* storage unavailable: refresh still works */ }
      setTimeout(() => {
        const u = new URL(window.location.href);
        u.searchParams.set("v", Date.now());
        window.location.replace(u.toString());
      }, 300);
    }
  });
})();

// Tapping the Home hero banner hard-refreshes the app (the home-screen
// version has no pull-to-refresh, and a cache-busting URL forces the
// newest files instead of a cached copy).
document.addEventListener("click", (e) => {
  if (!e.target.closest("#hero-refresh")) return;
  const u = new URL(window.location.href);
  u.searchParams.set("v", Date.now());
  window.location.replace(u.toString());
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
// The service worker exists only for web push (see sw.js); it caches
// nothing. A notification tap on an already open app arrives here as a
// message asking for the tab the push payload named.
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("sw.js").catch(() => { /* push is optional */ });
  navigator.serviceWorker.addEventListener("message", async (e) => {
    if (e.data?.type === "ccc-open-tab" && session) {
      await renderTab(e.data.tab);
      if (e.data.target) {
        if (await scrollToCardWhenReady(e.data.target)) return;
        if (e.data.target.startsWith("card-clip-") || e.data.target.startsWith("card-slot-")) {
          await renderTab(e.data.tab === "calendar" ? "clips" : "calendar");
          await scrollToCardWhenReady(e.data.target);
        }
      }
    }
  });
}

async function init() {
  registerServiceWorker();
  if (!configured) {
    $("#signin-status").textContent =
      "Not connected yet: the Supabase URL and anon key still need to be pasted into app.js (see README).";
    return;
  }
  // A notification tap can land on ?tab=chat etc. (see sw.js).
  const tabParam = new URLSearchParams(window.location.search).get("tab");
  if (["home", "clips", "calendar", "decisions", "chat", "more",
       "analytics", "plan", "archived", "updates", "videos", "videoproject"].includes(tabParam)) {
    currentTab = tabParam;
  } else {
    // Pull-to-refresh reload: resume the tab the pull happened on.
    try {
      const raw = sessionStorage.getItem("ccc-ptr-resume");
      if (raw) {
        sessionStorage.removeItem("ccc-ptr-resume");
        const saved = JSON.parse(raw);
        if (saved && Date.now() - saved.t < 120000 &&
            ["home", "clips", "calendar", "decisions", "chat", "more",
             "analytics", "plan", "archived", "updates", "outreach", "videos", "videoproject"].includes(saved.tab)) {
          currentTab = saved.tab;
        }
      }
    } catch (err) { /* no resume: start on Home as before */ }
  }
  const { data } = await supa.auth.getSession();
  session = data.session;
  supa.auth.onAuthStateChange((event, s) => {
    session = s;
    if (event === "PASSWORD_RECOVERY") recoveryMode = true;
    renderShell();
  });
  await renderShell();
  // A notification tap can also name the exact card (?target=, see
  // sw.js): land on that card, not just the top of its tab.
  const targetParam = new URLSearchParams(window.location.search).get("target");
  if (targetParam && session) {
    if (await scrollToCardWhenReady(targetParam)) return;
    if (targetParam.startsWith("card-clip-") || targetParam.startsWith("card-slot-")) {
      await renderTab(currentTab === "calendar" ? "clips" : "calendar");
      await scrollToCardWhenReady(targetParam);
    }
  }
}

let recoveryMode = false;

async function renderShell() {
  if (recoveryMode && session) {
    $("#auth-screen").classList.add("hidden");
    $("#app-shell").classList.add("hidden");
    $("#recovery-screen").classList.remove("hidden");
    return;
  }
  $("#recovery-screen").classList.add("hidden");
  if (!session) {
    $("#auth-screen").classList.remove("hidden");
    $("#app-shell").classList.add("hidden");
    return;
  }
  $("#auth-screen").classList.add("hidden");
  $("#app-shell").classList.remove("hidden");
  await loadProfile();
  $("#who").textContent = profile ? profile.display_name : session.user.email;
  paintHeaderAvatar();
  startPresence();
  // Verse of the Day gate (Batch 6): on the first open of an app day
  // the verse covers the app before Home renders; the tap on "I read
  // it" is what unlocks it. Checked here, once per app day per user.
  await maybeShowVerseGate();
  renderTab(currentTab);
}

function paintHeaderAvatar() {
  const img = $("#who-avatar");
  if (!img) return;
  if (profile?.avatar_data) {
    img.src = profile.avatar_data;
    img.classList.remove("hidden");
  } else {
    img.removeAttribute("src");
    img.classList.add("hidden");
  }
}

// Presence (David, Dec 15, 2026): a thin banner across the very
// top of the app while the other brother is in the app, driven by
// Supabase Realtime presence keyed by profile id. When he joins
// while you are already in, a small pop-up says so ("Matthew just
// joined the app"); when he leaves, the banner hides. Both
// directions, both brothers. Presence is a nicety: every failure
// here is swallowed so it can never break the app.
const BROTHER_LABELS = {
  "f59b86df-90b0-4395-89b9-9d5cd1738db6": "David",
  "92105410-e4b4-409c-9b64-24d6a7c500c2": "Matthew",
};
let presenceChannel = null;
let presenceStarted = false;
let presenceReady = false;
let presenceToastTimer = null;

function presenceName(key) {
  if (BROTHER_LABELS[key]) return BROTHER_LABELS[key];
  try {
    const state = presenceChannel ? presenceChannel.presenceState() : {};
    const metas = state[key] || [];
    if (metas[0] && metas[0].name) return String(metas[0].name).split(" ")[0];
  } catch (err) { /* fall through */ }
  const p = (_profilesCache || []).find((x) => x.id === key);
  return p ? String(p.display_name || "Your brother").split(" ")[0] : "Your brother";
}

function presenceOthers() {
  if (!presenceChannel || !profile) return [];
  try {
    return Object.keys(presenceChannel.presenceState()).filter((k) => k !== profile.id);
  } catch (err) { return []; }
}

function updatePresenceBanner() {
  const el = document.getElementById("presence-banner");
  if (!el) return;
  const others = presenceOthers();
  if (!others.length) { el.classList.add("hidden"); el.textContent = ""; return; }
  el.textContent = `${presenceName(others[0])} is currently online`;
  el.classList.remove("hidden");
}

function showPresenceToast(text) {
  const el = document.getElementById("presence-toast");
  if (!el) return;
  el.textContent = text;
  el.classList.remove("hidden");
  if (presenceToastTimer) clearTimeout(presenceToastTimer);
  presenceToastTimer = setTimeout(() => el.classList.add("hidden"), 4500);
}

function startPresence() {
  if (presenceStarted || !supa || !profile) return;
  presenceStarted = true;
  try {
    presenceChannel = supa.channel("ccc-presence", { config: { presence: { key: profile.id } } });
    presenceChannel
      .on("presence", { event: "sync" }, () => { updatePresenceBanner(); presenceReady = true; })
      .on("presence", { event: "join" }, ({ key }) => {
        // Joins that arrive with the first sync are the standing
        // state, not news; only a join after that earns the pop-up.
        if (presenceReady && key !== profile.id) showPresenceToast(`${presenceName(key)} just joined the app`);
        updatePresenceBanner();
      })
      .on("presence", { event: "leave" }, () => updatePresenceBanner())
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          try { await presenceChannel.track({ name: profile.display_name, online_at: new Date().toISOString() }); } catch (err) { /* nicety */ }
        }
      });
  } catch (err) { /* presence never breaks the app */ }
}

async function loadProfile() {
  const { data } = await supa
    .from("profiles")
    .select("*")
    .eq("id", session.user.id)
    .maybeSingle();
  profile = data;
}

$("#signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!configured) return;
  const email = $("#email").value.trim();
  $("#signin-status").textContent = "Sending your sign-in link…";
  const { error } = await supa.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.origin + window.location.pathname },
  });
  $("#signin-status").textContent = error
    ? `Something went wrong: ${error.message}`
    : "Check your email and tap the link to sign in. You can close this tab.";
});

// Password sign-in (primary). Accounts already exist from magic-link use;
// each person sets their password once in More, or via Forgot password.
$("#password-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!configured) return;
  const email = $("#pw-email").value.trim();
  const password = $("#pw-password").value;
  $("#signin-status").textContent = "Signing in…";
  const { error } = await supa.auth.signInWithPassword({ email, password });
  if (error) {
    $("#signin-status").textContent =
      "That email and password do not match. If you have not set a password yet, tap Forgot password below and we will email you a link to set one.";
  }
});

$("#toggle-magic").addEventListener("click", () => {
  const magic = $("#signin-form");
  const pw = $("#password-form");
  const showMagic = magic.classList.contains("hidden");
  magic.classList.toggle("hidden", !showMagic);
  pw.classList.toggle("hidden", showMagic);
  $("#toggle-magic").textContent = showMagic
    ? "Use email and password instead"
    : "Use an email sign-in link instead";
  $("#signin-status").textContent = "";
});

$("#forgot-pw").addEventListener("click", async () => {
  if (!configured) return;
  const email = ($("#pw-email").value || $("#email").value || "").trim();
  if (!email) {
    $("#signin-status").textContent = "Type your email above first, then tap Forgot password.";
    return;
  }
  $("#signin-status").textContent = "Sending a password reset link…";
  const { error } = await supa.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + window.location.pathname,
  });
  $("#signin-status").textContent = error
    ? `Something went wrong: ${error.message}`
    : "Check your email and tap the link to set your password.";
});

$("#recovery-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const password = $("#rec-password").value;
  if (password.length < 6) {
    $("#recovery-status").textContent = "Use at least 6 characters.";
    return;
  }
  $("#recovery-status").textContent = "Saving…";
  const { error } = await supa.auth.updateUser({ password });
  if (error) {
    $("#recovery-status").textContent = `Something went wrong: ${error.message}`;
    return;
  }
  recoveryMode = false;
  renderShell();
});

async function signOut() {
  await supa.auth.signOut();
}

// ---------------------------------------------------------------------------
// Navigation (bottom dock)
// ---------------------------------------------------------------------------
document.querySelectorAll(".dock-btn").forEach((btn) => {
  btn.addEventListener("click", () => renderTab(btn.dataset.tab));
});

// ---------------------------------------------------------------------------
// Floating back-to-top (David, Dec 17, 2026): the long tabs (Deck,
// Calendar, Outreach, Decisions, More…) run deep, and getting back
// to the top meant a long thumb climb. One small button lives in
// the shell, pinned low on the right above the dock: it appears
// once David has scrolled well down the page (past 600px) and
// smooth-scrolls the window back to the top. The page scroll is
// the window's on every tab but Chat, whose list scrolls inside
// its own fixed layout, so the button stays hidden there. Wired
// once here; renderTab re-syncs it on every tab switch.
// ---------------------------------------------------------------------------
function syncBackTop() {
  const btn = document.getElementById("back-top");
  if (!btn) return;
  const deep = (window.scrollY || document.documentElement.scrollTop || 0) > 600;
  btn.classList.toggle("hidden", !deep || currentTab === "chat");
}
window.addEventListener("scroll", syncBackTop, { passive: true });
const backTopBtn = document.getElementById("back-top");
if (backTopBtn) {
  backTopBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
}

// Keep-your-place, take two (David, Dec 4, 2026, evening): the first
// version saved only the window scroll and restored it once, and ANY
// recorded action (approve, edit, stage tap, outreach done) still
// threw him back to the front. Two things it missed: the day view on
// Tasks and Calendar is a sideways swipe scroller whose position was
// never saved, so a re-render snapped back to the first day; and card
// heights keep shifting as posters and videos load, so a bare scroll
// offset lands on the wrong content. Now every tap on a card is
// remembered, and a same-tab re-render restores the swipe position
// AND re-anchors the page to that same card, retrying for about a
// second while media settles. If David starts scrolling himself
// during that second, the restore lets go.
let lastCardTap = null; // { id, at }
document.addEventListener("click", (e) => {
  const card = e.target && e.target.closest ? e.target.closest(".card[id]") : null;
  if (card) lastCardTap = { id: card.id, at: Date.now() };
}, true);

let placeRestoreToken = 0;
function restorePlace(kp) {
  if (!kp) return;
  const token = ++placeRestoreToken;
  const cancel = () => { if (placeRestoreToken === token) placeRestoreToken++; };
  window.addEventListener("touchstart", cancel, { once: true, passive: true });
  window.addEventListener("wheel", cancel, { once: true, passive: true });
  const apply = () => {
    if (placeRestoreToken !== token) return;
    const v = view();
    kp.swipes.forEach((s, i) => {
      const el = s.id ? document.getElementById(s.id) : v.querySelectorAll(".swipe")[i];
      if (el) el.scrollLeft = s.left;
    });
    window.scrollTo(0, kp.y);
    if (kp.anchor) {
      const el = document.getElementById(kp.anchor.id);
      if (el) {
        const delta = el.getBoundingClientRect().top - kp.anchor.top;
        if (delta) window.scrollBy(0, delta);
      } else if (kp.anchor.nextId) {
        // The tapped card itself is gone (an outreach item marked
        // done clears out of the Tasks list): put the NEXT card
        // where the tapped one sat, so David lands on the next
        // task in line instead of the top (David, Dec 4, 2026).
        const next = document.getElementById(kp.anchor.nextId);
        if (next) {
          const delta = next.getBoundingClientRect().top - kp.anchor.top;
          if (delta) window.scrollBy(0, delta);
        }
      }
    }
  };
  requestAnimationFrame(apply);
  [120, 300, 600, 1000].forEach((ms) => setTimeout(apply, ms));
}

// View switches (the Priority clips toggle) are not card actions:
// they start at the top of the new view on purpose, because the
// whole point of the priority list is its first item. The toggle
// sets this flag and the next capture returns "top" instead of
// David's old place (Dec 4, 2026: the first version restored his
// old scroll depth into the priority list, so he landed mid-list
// on an already-posted clip and the view looked unchanged).
let forceTopOnce = false;

// Snapshot of where David is right now: page scroll, sideways day
// swipe positions, and the card he last tapped (plus the card after
// it, in case the tapped one disappears in the re-render).
function capturePlace() {
  if (forceTopOnce) { forceTopOnce = false; return { y: 0, swipes: [], anchor: null }; }
  const v0 = view();
  const swipes = [...v0.querySelectorAll(".swipe")].map((s) => ({ id: s.id || null, left: s.scrollLeft }));
  let anchor = null;
  if (lastCardTap && Date.now() - lastCardTap.at < 15000) {
    const el = document.getElementById(lastCardTap.id);
    if (el) {
      const cards = [...v0.querySelectorAll(".card[id]")];
      const idx = cards.indexOf(el);
      anchor = { id: lastCardTap.id, top: el.getBoundingClientRect().top,
        nextId: idx >= 0 && cards[idx + 1] ? cards[idx + 1].id : null };
    }
  }
  return { y: window.scrollY || document.documentElement.scrollTop || 0, swipes, anchor };
}

// For the few flows that re-render a section directly instead of
// going through renderTab (decision votes, Community outreach):
// capture the place, run the render, put the place back.
function rerenderKeepingPlace(renderFn) {
  const kp = capturePlace();
  const p = renderFn();
  if (p && p.then) p.then(() => restorePlace(kp), () => restorePlace(kp));
  else restorePlace(kp);
}

function renderTab(tab) {
  // Re-rendering the SAME tab: keep David's place. Card actions
  // (request, edit, approve/schedule stage taps, outreach, decision
  // votes) re-render the tab to show the new state; without this the
  // page jumped back to the top and he had to hunt for the card again.
  const keepPlace = tab === currentTab ? capturePlace() : null;
  // Directional slide so a dock tap feels like the screen is carried
  // over, Apple style. Re-renders of the same tab and
  // jumps within More (Analytics, Weekly Plan) do not animate.
  const order = ["home", "clips", "calendar", "decisions", "chat", "more"];
  const norm = (t) => (t === "analytics" || t === "plan" || t === "archived" || t === "updates" || t === "outreach" || t === "fame" || t === "videos" || t === "videoproject" ? "more" : t);
  const oi = order.indexOf(norm(currentTab));
  const ni = order.indexOf(norm(tab));
  if (oi >= 0 && ni >= 0 && oi !== ni) {
    const v = view();
    v.classList.remove("tab-anim-next", "tab-anim-prev");
    void v.offsetWidth;
    v.classList.add(ni > oi ? "tab-anim-next" : "tab-anim-prev");
  }
  currentTab = tab;
  // Brother Talk's live subscription/poll only lives on the Chat
  // tab (Dec 15, 2026); the card-state watcher runs app-wide once
  // signed in.
  if (tab !== "chat") stopChatLive();
  if (session) startCardLive();
  // Chat gets the fixed messaging layout (list scrolls inside, input
  // pinned at the bottom); every other tab scrolls as a page.
  view().classList.toggle("chat-mode", tab === "chat");
  document.querySelectorAll(".dock-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab)
  );
  syncBackTop();
  const renderPromise = ({ home: renderHome, clips: renderClips, calendar: renderCalendar,
     decisions: renderDecisions, chat: renderChat, more: renderMore,
     analytics: renderAnalytics, plan: renderPlan, archived: renderArchived, updates: renderUpdates, outreach: renderOutreach, fame: renderFame, videos: renderVideos, videoproject: renderVideoProject })[tab]();
  if (renderPromise && renderPromise.catch) {
    renderPromise.then(() => {
      if (keepPlace) restorePlace(keepPlace);
    }, () => {});
    renderPromise.catch((err) => {
      reportError("render:" + tab, err);
      view().innerHTML = `<h2 class="section-title">Something went wrong</h2>
        <div class="empty">That page hit a snag while loading. Head back to Home, tap the logo to refresh, and try again.</div>`;
    });
  } else if (keepPlace) {
    restorePlace(keepPlace);
  }
  return renderPromise;
}

// Tab-to-tab swiping was removed (David, Dec 1): it kept hijacking the
// swipe on cards and chat messages, flipping the tab the moment a card
// swipe completed. Tabs change by tapping the dock; the directional
// slide animation in renderTab still runs on those taps.

// Every card gets a talk button: it attaches that card to the next
// Brother Talk message and jumps to the Chat tab.
function talkButton(cardType, cardId, label) {
  return `<button class="ghost small talk-btn" data-talk="${cardType}|${cardId}|${esc(label)}" aria-label="Talk about this" title="Talk about this"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg></button>`;
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-talk]");
  if (!t) return;
  const [card_type, card_id, label] = t.dataset.talk.split("|");
  pendingCardRef = { card_type, card_id, label };
  pendingReply = null;
  renderTab("chat");
});

// Every card also gets a bell button (David, Dec 17, 2026): when a
// card looks stuck or wrong, either brother can ring Muse awake
// on that exact card instead of hunting for a chat. The tap
// records a 'nudge' action; the doorbell listener and the watcher
// relay it to the main chat, and Muse inspects the card, moves it
// to the stage its real state calls for, and leaves a note on the
// card saying what was done. A repeat ring within ten minutes of
// the last one is not recorded again — one wake-up per card at a
// time is enough — but the button still shows "Sent" so the
// tapper knows the ring is on its way.
function bellButton(cardType, cardId, label) {
  return `<button class="ghost small bell-btn" data-bell="${cardType}|${cardId}|${esc(label)}" aria-label="Ring Muse about this card" title="Stuck? Ring Muse about this card"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg></button>`;
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-bell]");
  if (!b || b.dataset.bellSent) return;
  const [card_type, card_id, label] = b.dataset.bell.split("|");
  const original = b.innerHTML;
  b.dataset.bellSent = "1";
  b.textContent = "Sent";
  setTimeout(() => { b.innerHTML = original; delete b.dataset.bellSent; }, 2000);
  try {
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: recent } = await supa
      .from("actions")
      .select("id")
      .eq("verb", "nudge")
      .eq("card_type", card_type)
      .eq("card_id", card_id)
      .gte("created_at", since)
      .limit(1);
    if (recent && recent.length) return; // already rung; one wake-up is enough
    const profs = await allProfiles();
    const me = (profs || []).find((p) => p && p.id === session.user.id);
    const who = me && me.display_name ? me.display_name : "A brother";
    await logAction("nudge", card_type, card_id,
      `${who} rang the bell on this card (${label || card_type}). Please wake it up and move it to the right stage.`);
  } catch (err) { /* the Sent feedback already showed; a failed ring never breaks the card */ }
});

// A quoted original inside a reply scrolls to that message and flashes it.
document.addEventListener("click", (e) => {
  const q = e.target.closest("[data-quotejump]");
  if (!q) return;
  const target = document.getElementById("msg-" + q.dataset.quotejump);
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.add("flash");
  setTimeout(() => target.classList.remove("flash"), 1200);
});

// A reference chip in Brother Talk jumps to the tab that holds the card.
document.addEventListener("click", (e) => {
  const r = e.target.closest("[data-refjump]");
  if (!r) return;
  renderTab(r.dataset.refjump);
});

async function logAction(verb, card_type, card_id, body) {
  await supa.from("actions").insert({
    actor_id: session.user.id, verb, card_type, card_id, body,
  });
}

// ---------------------------------------------------------------------------
// Dec 15, 2026 fix package (David, after the First Place duplicate-action
// incident): the pure rules behind (1) actor attribution, (2) which stage
// taps a card offers, and (3) the duplicate-tap guard. Everything between
// the FIX15-PURE markers is self-contained (no app globals) so
// tests/run-tests.mjs can lift it out and exercise it directly.
// FIX15-PURE-BEGIN
const MUSE_PROFILE_ID = "5ec08000-cfe9-4561-8818-1764341bb859";

// Who an action or message belongs to, in plain words (Dec 15, 2026):
// Matthew asked who "Someone" was on the edit history. The joined
// profile name wins; then the profiles list by actor id; the Muse
// profile is Muse. Anything still unresolved was written by Muse's
// own tooling (its service-key inserts carry no actor stamp, so the
// join comes back empty), and in this app that actor IS Muse — so
// the fallback is the real name "Muse", never "Someone".
function actorNameFor(actorId, joinedName, profiles) {
  if (joinedName) return joinedName;
  if (actorId === MUSE_PROFILE_ID) return "Muse";
  const p = (profiles || []).find((x) => x && x.id === actorId);
  if (p && p.display_name) return p.display_name;
  return "Muse";
}

// Who APPROVED a clip, for the "Approved by" label on the card
// (David, Dec 18, 2026): David reviewed the Dec 18 Closer Than A
// Brother card at Scheduled, had not approved the final version
// himself, and had no way to see that Matthew's tap had moved it.
// The label names only a brother: the Muse profile, an unstamped
// tooling action (no actor), or anything that resolves no further
// than the actorNameFor fallback returns NOTHING here — the card
// shows no label rather than a wrong name.
function approverLabelFor(actorId, joinedName, profiles) {
  if (!actorId || actorId === MUSE_PROFILE_ID) return null;
  const name = actorNameFor(actorId, joinedName, profiles);
  if (!name || name === "Muse") return null;
  return name;
}

// The card's "Approved by <name>" text (David, Dec 18, 2026): only
// once the clip is actually Approved or beyond (scheduled, posted),
// and only from the approver the loaders stamped from the NEWEST
// approve action (_approvedBy). A clip still in review, or one
// whose approval cannot be named, shows nothing.
function approvedByLabel(c) {
  if (!c || !c._approvedBy) return "";
  if (!["approved", "scheduled", "posted"].includes(c.status)) return "";
  return `Approved by ${c._approvedBy}`;
}

// Which stage taps a card offers, from the clip's LATEST recorded
// status (Dec 15, 2026): a stage already reached is never offered
// again — no Approve on an approved/scheduled/posted clip, no
// Scheduled on a scheduled/posted clip. A concept that still blocks
// the clip, a pending edit (the card is back at Building), or a
// locked slot (missed / cancelled / posted) offers nothing. The
// Scheduled tap on a non-story clip records the Buffer / Muse
// route — there is no TikTok Studio option anywhere (Matthew has
// no Studio access; removed Dec 15). Story cards got their own
// path in the Dec 17, 2026 fix: an unedited story at ready is
// pre-approved, so Scheduled is its next tap; an EDITED story at
// ready offers Approve instead (David's Dec 15 rule), so a rebuilt
// story is never treated as scheduled before a brother approves
// the new version. Before that fix a story at ready offered
// nothing at all and displayed as Building — a dead end.
function stageTapFor(status, opts) {
  const o = opts || {};
  const taps = { approve: false, scheduled: false, posted: false };
  if (o.locked || o.conceptBlocked) return taps;
  if (status === "ready" && !o.pendingEdit) {
    if (o.isStory && !o.storyEdited) taps.scheduled = true;
    else taps.approve = true;
  }
  if (!o.isStory && status === "approved") taps.scheduled = true;
  if (o.allManual && (status === "approved" || status === "scheduled")) taps.posted = true;
  return taps;
}

// Whether a story clip's current version came from an edit and has
// not been approved since (David's Dec 15, 2026 rule, shipped in
// the Dec 17, 2026 fix): the card loaders stamp _lastChangeAt with
// the newest edit / concept_edit action time and _lastApproveAt
// with the newest approve action time. Only a clip sitting at Clip
// review (ready) can be waiting on this approval; any later status
// has already moved past it.
function storyNeedsApprove(c) {
  if (!c || c.status !== "ready") return false;
  if (!c._lastChangeAt) return false;
  return !c._lastApproveAt || c._lastChangeAt > c._lastApproveAt;
}

// Whether a clip's current version may show on its card at all
// (Dec 15, 2026, generalized the same evening at David's direction):
// ANY return to Building for a rework hides the version — an edit
// posted in the app, an edit Muse is running from chat, any
// rebuild — because while a rework is underway the other brother
// must not see the old version and approve it or start a
// conflicting edit. The file stays in storage; it is just not
// displayed or playable. The version shows only once the clip is
// back at Clip review or beyond, and never while an edit is
// pending. (This is also the Dec 7 workflow rule: Building shows
// no clip; the finished build appears when it lands at review.)
function versionVisible(status, hasPendingEdit) {
  if (hasPendingEdit) return false;
  return ["ready", "approved", "scheduled", "posted"].includes(status);
}

// The recorded status each stage tap moves a clip TO. A tap whose
// target equals the clip's current recorded status repeats the state
// the card is already in: it is a duplicate, blocked and never
// logged as a new action (Dec 15, 2026).
function stageTapTarget(verb) {
  return { approve: "approved", scheduled: "scheduled", posted: "posted" }[verb] || null;
}
function isDuplicateStageTap(verb, status) {
  const t = stageTapTarget(verb);
  return !!t && t === status;
}
// FIX15-PURE-END

// ---------------------------------------------------------------------------
// Slot cards (shared by Home and Calendar): status pill, the concept
// box, and the linked clip preview once the build lands.
// ---------------------------------------------------------------------------
const slotsCache = {}; // slot id -> slot row
const clipsCache = {}; // clip id -> clip row, for the copy buttons

// Copy buttons (David, Dec 2, 2026): one tap copies the full caption
// (hashtags included) or the pinned comment, so David can download the
// clip and paste straight into the post when he publishes it himself.
function copyRow(c) {
  if (!c.caption && !c.pinned_comment) return "";
  // Clean card while building (David, Dec 3, 2026): no buttons at all
  // until the clip is back. Copy buttons return with the ready clip
  // and stay through approved, scheduled, and posted.
  if (pendingEdit(c)) return "";
  if (!["ready", "approved", "scheduled", "posted"].includes(c.status)) return "";
  // Scheduled and Posted stages: the caption already went out with
  // the scheduled post, so only Copy pinned comment stays (David,
  // Dec 3, 2026; scheduled added the same night).
  if (c.status === "posted" || c.status === "scheduled") {
    return c.pinned_comment ? `
      <div class="row" style="margin-top:10px">
        <button class="ghost small" data-copy="pin" data-clip="${c.id}">Copy pinned comment</button>
      </div>` : "";
  }
  return `
      <div class="row" style="margin-top:10px">
        ${c.caption ? `<button class="ghost small" data-copy="caption" data-clip="${c.id}">Copy caption</button>` : ""}
        ${c.pinned_comment ? `<button class="ghost small" data-copy="pin" data-clip="${c.id}">Copy pinned comment</button>` : ""}
      </div>`;
}

async function copyText(text, btn) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; }
  catch (err) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
    ta.remove();
  }
  if (btn) {
    const old = btn.textContent;
    btn.textContent = ok ? "Copied" : "Copy failed";
    setTimeout(() => { btn.textContent = old; }, 1600);
  }
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  const c = clipsCache[b.dataset.clip];
  if (!c) return;
  copyText(b.dataset.copy === "pin" ? (c.pinned_comment || "") : (c.caption || ""), b);
});

function statusPill(status) {
  const s = String(status || "planned");
  return `<span class="pill pill-${esc(s)}">${esc(s)}</span>`;
}

// Truthful status labels (David, Dec 1): "requested" shows only at the
// moment of the request. Once a concept is delivered, the card reads
// "Concept review" until the brothers decide it. "Building" shows only
// while a build is actually running (after a concept approval, or a
// build whose slot time has arrived). A request waiting on a future
// slot reads "Queued".
function displayPill(clip, slot) {
  if (!clip) return statusPill(slot ? slot.status : "planned");
  const cs = conceptState(clip);
  if (cs && cs.actionable && !(slot && slot.slot_type === "story")) return `<span class="pill pill-ready">Concept review</span>`;
  if (clip.status === "building" && !cs) {
    const t = slot && slot.scheduled_at ? new Date(slot.scheduled_at).getTime() : 0;
    if (t && t > Date.now()) return `<span class="pill pill-queued">Queued</span>`;
  }
  return statusPill(clip.status);
}

// Status bar (David, Dec 1): instead of one status word, the card shows
// every stage of the pipeline as a pill in a row. The current stage and
// everything before it are lit in full color; the stages still ahead
// are dimmed but readable, so the next step is always visible.
const STAGES = ["Concept review", "Building", "Clip review", "Approved", "Scheduled", "Posted"];

// Story cards (David, Dec 15, 2026): ALL stories are pre-approved, no
// concept approval ever. Their stage flow is Building, then Scheduled
// (image on the card with Download, Copy caption, and Edit), then
// Posted. No Concept review or Clip review bubbles on a story card.
const STORY_STAGES = ["Building", "Scheduled", "Posted"];

function stageIndex(clip, slot) {
  if (slot && slot.slot_type === "story") {
    if (!clip) return 0;
    if (clip.status === "posted") return 2;
    // A story whose finished file has landed reads Scheduled
    // (Dec 17, 2026 fix): stories are pre-approved, so ready IS
    // the Scheduled stage. Before this, ready fell through to 0
    // and a finished story card displayed "Building" — the stage
    // with no exit — even though its file was sitting on the card.
    if (clip.status === "scheduled" || clip.status === "approved" || clip.status === "ready") return 1;
    return 0;
  }
  // Planned slot, no clip yet: the starting stage IS Concept review
  // (David, Dec 7, 2026, late: "the starting stage of the clip cards
  // should be Concept review with the concept summary or idea"), so
  // the first stage lights and the concept box below carries the
  // summary he approves before anything is built.
  if (!clip) return 0;
  if (clip.status === "posted") return 5;
  // A clip can never outrun its concept (David, Dec 7, 2026).
  if (conceptBlocksClip(clip, slot)) return 0;
  const cs = conceptState(clip);
  switch (clip.status) {
    case "scheduled": return 4;
    case "approved": return 3;
    case "ready": return 2;
    case "declined": return clip._conceptVerb === "concept_decline" ? 0 : 2;
    case "building": {
      if (cs) return clip._conceptVerb === "concept_approve" ? 1 : 0;
      return 1;
    }
    default: // requested: the concept rides with the card from the
      // start now (David, Dec 7, 2026, late), so a fresh card already
      // sits at Concept review, ready for his approval tap.
      if (!cs) return 0;
      return clip._conceptVerb === "concept_approve" ? 1 : 0;
  }
}

function statusBar(clip, slot) {
  const idx = stageIndex(clip, slot);
  // Posted tap (David, Dec 9, 2026; scope changed Dec 10, 2026): on
  // a card that is entirely his to post (every leg manual: story
  // cards only now, since TikTok runs through Buffer and the other
  // posts run on Muse's paths), the Posted stage is a button once
  // the clip is approved or scheduled, so David can complete the
  // last step himself right after posting instead of waiting for
  // Muse's live check. Muse's post-slot verification still runs
  // as the backstop.
  const plats = slotPlatforms(slot);
  const legs = clip ? manualLegs(plats, slot ? slot.slot_type : null, clip._conceptIdea) : [];
  const allManual = !!clip && plats.length > 0 && legs.length >= plats.length;
  const isStory = !!slot && slot.slot_type === "story";
  const stages = isStory ? STORY_STAGES : STAGES;
  // Stage taps derive from the LATEST recorded state (Dec 15, 2026
  // fix package): stageTapFor offers a tap only for the one stage the
  // clip can still move to. Once a decision on the slot is locked
  // (the clip is scheduled or posted, or the slot itself is missed /
  // cancelled / posted), the card shows the stages as plain status —
  // the taps are replaced by the state, so the other brother sees it
  // is handled and cannot re-fire an action that already happened.
  const taps = clip ? stageTapFor(clip.status, {
    isStory,
    allManual,
    pendingEdit: !!pendingEdit(clip),
    storyEdited: isStory && storyNeedsApprove(clip),
    conceptBlocked: conceptBlocksClip(clip, slot),
    locked: !!slot && ["missed", "cancelled", "posted"].includes(slot.status),
  }) : { approve: false, scheduled: false, posted: false };
  return `<div class="status-bar">${stages.map((label, i) => {
    if (i === stages.length - 1 && clip && taps.posted) {
      return `<button class="stage stage-ahead stage-tap" data-mark-posted="${clip.id}" title="Tap once you have posted this yourself">Posted</button>`;
    }
    // Story cards (Dec 17, 2026 fix): the three-stage bar has no
    // Approved stage, so a story's next-step tap rides the
    // Scheduled stage (index 1). An EDITED story at ready shows an
    // Approve button there (David's Dec 15 rule: the rebuilt
    // version gets approved before it counts as Scheduled); an
    // unedited story at ready shows the Scheduled tap itself.
    // Either way the card always offers its real next step.
    if (isStory && i === 1 && clip && taps.approve) {
      return `<button class="stage stage-ahead stage-tap" data-approve-stage="${clip.id}" title="Tap to approve this edited story">Approve</button>`;
    }
    if (isStory && i === 1 && clip && taps.scheduled) {
      return `<button class="stage stage-ahead stage-tap" data-mark-scheduled="${clip.id}" title="Tap once this story is scheduled">Scheduled</button>`;
    }
    // Scheduled tap (David, Dec 3, 2026; route corrected Dec 15,
    // 2026): the Scheduled stage on an approved clip is a button. He
    // taps it once the post is scheduled through Buffer (the Muse
    // path) and the app registers the clip as scheduled; Muse then
    // verifies the post went live at its slot time and moves it to
    // Posted. There is no TikTok Studio route: Matthew has no Studio
    // access, and the old schedule-it-yourself option was an error.
    if (i === 4 && clip && taps.scheduled) {
      return `<button class="stage stage-ahead stage-tap" data-mark-scheduled="${clip.id}" title="Tap once this post is scheduled">Scheduled</button>`;
    }
    // Approve from the status bar (David, Dec 3, 2026): the big Approve
    // button is gone; tapping the Approved stage on a clip in review
    // approves it, the same pattern as the Scheduled tap. While an
    // edit is pending (rebuilding), the stage stays a plain label.
    if (i === 3 && clip && taps.approve) {
      return `<button class="stage stage-ahead stage-tap" data-approve-stage="${clip.id}" title="Tap to approve this clip">Approved</button>`;
    }
    return `<span class="stage ${i < idx ? "stage-done" : i === idx ? "stage-now" : "stage-ahead"}">${label}</span>`;
  }).join("")}</div>`;
}

// The "Approved by" pill under the status bar (David, Dec 18,
// 2026): whose approval moved this clip, in plain words, so the
// other brother can see at a glance that the card was handled and
// by whom. Renders only when approvedByLabel has a name to show.
function approvedByPill(clip) {
  const label = clip ? approvedByLabel(clip) : "";
  if (!label) return "";
  return `<div class="approved-by-row"><span class="pill pill-approved">${esc(label)}</span></div>`;
}

// Clip thumbnails (David, Dec 4, 2026): every clip file has a poster
// image stored next to it, named by swapping .mp4 for _thumb.jpg. The
// video tag uses it as its poster so cards show a real frame of the
// clip instead of a black box.
function thumbPath(storagePath) {
  return String(storagePath || "").replace(/\.mp4$/i, "_thumb.jpg");
}

// Story cards deliver a still image, not a clip (David, Dec 10, 2026):
// David posts stories himself so he can add a platform sound, and an
// uploaded MP4 would play only as long as the clip instead of as long
// as the song he attaches. Image assets render as images and their
// download button says Download image.
function isImagePath(p) {
  return /\.(jpe?g|png|webp)$/i.test(String(p || ""));
}
function mediaTag(c) {
  if (isImagePath(c.storage_path)) return `<img class="card-img" src="${c._signedUrl}" alt="">`;
  return `<video controls preload="metadata" playsinline src="${c._signedUrl}"${c._thumbUrl ? ` poster="${c._thumbUrl}"` : ""}></video>`;
}

// Matching stored posts to stored clips (David, Dec 6, 2026, Batch 2):
// the live_numbers Post rows name a post by a short title ("Home Is
// Her Name"), while clip rows carry that song title plus their own
// longer titles ("Home Is Her Name — 2026-12-05 7:30 PM"). Normalize
// both sides the same way — lowercase, drop the " — ..." suffix and
// any parenthetical, keep letters and numbers — and the two meet.
// Used by Home's Top Clips and the Wall of Fame so a record on the
// wall can show the actual clip that was posted.
function normClipTitle(t) {
  return String(t || "").toLowerCase()
    .split(" — ")[0]
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// One pass over the posted clips that have a file, indexed by every
// title they answer to (song title first, then the clip's own title).
async function postedClipIndex() {
  const { data: clips } = await supa
    .from("clips")
    .select("id, title, storage_path, songs(title), slots(slot_date)")
    .eq("status", "posted")
    .not("storage_path", "is", null)
    .order("created_at", { ascending: false });
  const byTitle = {};
  const add = (key, c) => {
    const k = normClipTitle(key);
    if (k && !byTitle[k]) byTitle[k] = c;
  };
  for (const c of clips || []) { add(c.songs?.title, c); add(c.title, c); }
  return { clips: clips || [], byTitle };
}
function clipForPostTitle(index, title) {
  return index.byTitle[normClipTitle(title)] || null;
}

// Resolve signed video + thumbnail URLs for a handful of clips in one
// batched storage call, the same pattern clipsBySlot uses.
async function signClipMedia(clips) {
  const list = (clips || []).filter(Boolean);
  if (!list.length) return;
  const paths = [];
  for (const c of list) paths.push(c.storage_path, thumbPath(c.storage_path));
  const { data: signed } = await supa.storage.from("clips").createSignedUrls(paths, 3600);
  const byPath = {};
  (signed || []).forEach((s) => { if (s.signedUrl) byPath[s.path] = s.signedUrl; });
  for (const c of list) {
    if (byPath[c.storage_path]) c._signedUrl = byPath[c.storage_path];
    if (byPath[thumbPath(c.storage_path)]) c._thumbUrl = byPath[thumbPath(c.storage_path)];
  }
}

// The playable clip itself for a fame / top-clips card: the real
// stored video with its thumbnail as poster. Empty when the clip has
// no signed URL, so a card never shows a broken player.
function fameMedia(c) {
  if (!c || !c._signedUrl) return "";
  return `<video class="fame-video" controls preload="metadata" playsinline src="${c._signedUrl}"${c._thumbUrl ? ` poster="${c._thumbUrl}"` : ""}></video>`;
}

// Fallback for any clip whose thumbnail is missing: once metadata
// loads, seek a couple of seconds in while paused so the player paints
// a representative frame instead of black.
function wireVideoFrames(root) {
  (root || document).querySelectorAll("video:not([data-frame-wired])").forEach((v) => {
    v.dataset.frameWired = "1";
    v.setAttribute("playsinline", "");
    if (v.getAttribute("poster")) return;
    v.addEventListener("loadedmetadata", () => {
      try {
        const t = Math.min(2, (v.duration || 0) * 0.25);
        if (t > 0 && v.currentTime < t) v.currentTime = t;
      } catch (err) { /* frame paint is best effort */ }
    });
  });
}
new MutationObserver(() => wireVideoFrames(document))
  .observe(document.documentElement, { childList: true, subtree: true });

// One clips query per render, keyed by slot_id (newest clip per slot),
// with signed preview URLs resolved for clips that have a file.
async function clipsBySlot(slots) {
  const map = {};
  const ids = (slots || []).map((s) => s.id);
  if (!ids.length) return map;
  const { data: clips } = await supa
    .from("clips")
    .select("*")
    .in("slot_id", ids)
    .order("created_at", { ascending: false });
  for (const c of clips || []) {
    if (!map[c.slot_id]) map[c.slot_id] = c;
  }
  // Signed URLs (Dec 5, 2026, efficiency): one batched storage call for
  // every clip's video + thumbnail instead of two calls per clip, and
  // the download variant is only resolved for clips whose card actually
  // shows a Download button (ready/approved/scheduled/posted).
  const withFiles = Object.values(map).filter((c) => c.storage_path);
  if (withFiles.length) {
    const paths = [];
    for (const c of withFiles) paths.push(c.storage_path, thumbPath(c.storage_path));
    const { data: signed } = await supa.storage.from("clips").createSignedUrls(paths, 3600);
    const byPath = {};
    (signed || []).forEach((s) => { if (s.signedUrl) byPath[s.path] = s.signedUrl; });
    await Promise.all(withFiles.map(async (c) => {
      if (byPath[c.storage_path]) c._signedUrl = byPath[c.storage_path];
      if (byPath[thumbPath(c.storage_path)]) c._thumbUrl = byPath[thumbPath(c.storage_path)];
      if (["ready", "approved", "scheduled", "posted"].includes(c.status)) {
        const { data: dl } = await supa.storage
          .from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
        if (dl?.signedUrl) c._downloadUrl = dl.signedUrl;
      }
    }));
  }
  const clipIds = Object.values(map).map((c) => c.id);
  if (clipIds.length) {
    const { data: acts } = await supa
      .from("actions")
      .select("*, profiles(display_name)")
      .eq("card_type", "clip")
      .in("card_id", clipIds)
      .in("verb", ["concept", "concept_approve", "concept_decline", "concept_edit", "edit", "approve"])
      .order("created_at", { ascending: false });
    const profs = await allProfiles();
    for (const a of acts || []) {
      const c = Object.values(map).find((x) => x.id === a.card_id);
      if (!c) continue;
      if (!c._conceptVerb && a.verb.startsWith("concept")) c._conceptVerb = a.verb;
      if (a.verb === "concept" && c._conceptIdea === undefined) c._conceptIdea = a.body || "";
      if (a.verb === "concept" || a.verb === "concept_edit") {
        (c._conceptActions = c._conceptActions || []).push({ ...a, _actorName: actorNameFor(a.actor_id, a.profiles?.display_name, profs), _actorAvatar: avatarOf(profs, a.actor_id) });
      }
      if (a.verb === "approve" && (!c._lastApproveAt || a.created_at > c._lastApproveAt)) {
        c._lastApproveAt = a.created_at;
        c._approvedBy = approverLabelFor(a.actor_id, a.profiles?.display_name, profs);
      }
      if (a.verb === "edit" || a.verb === "concept_edit") {
        (c._edits = c._edits || []).push({ ...a, _actorName: actorNameFor(a.actor_id, a.profiles?.display_name, profs), _actorAvatar: avatarOf(profs, a.actor_id) });
        if (!c._lastChangeAt || a.created_at > c._lastChangeAt) c._lastChangeAt = a.created_at;
      }
    }
    for (const c of Object.values(map)) {
      c._conceptHistory = conceptVersions(c._conceptActions || []);
    }
  }
  return map;
}

// Edit history + download gating (David, Dec 3, 2026, voice call):
// the Download button shows ONLY for the latest ready version of a
// clip. The moment an edit is submitted the clip goes back to building
// and the button disappears, so nobody can grab the outdated file.
// The empty space beside the download row carries a bubble with the
// latest edit (who, when, a preview of the note); tapping it opens a
// sheet with the clip's full edit history, newest first.
function fmtEditTime(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " · " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// Chat timestamps (David, Dec 4, 2026): short and small. Today shows
// just the time; older days add the date. No seconds, no year.
function fmtMsgTime(iso) {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return sameDay ? time : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " · " + time;
}

// Buttons match the stage (David, Dec 3, 2026): an edit is "pending"
// only while the clip is actually building or requested. Once the
// rebuilt clip lands (ready and beyond), the edit is done, no matter
// what the row timestamps say, so no Rebuilding pill or paused
// download can linger on an approved, scheduled, or posted card.
function pendingEdit(c) {
  if (!c || Array.isArray(c)) return null;
  const e = (c._edits || [])[0];
  if (!e) return null;
  if (c.status === "building" || c.status === "requested") return e;
  return null;
}

// Concept edit history (David, Dec 22, 2026, Brother Talk after
// editing the Crater concept: "We need the same note showing the
// previous edit and who did them like we do with clips"). A concept
// is a version chain: the original concept action plus every
// concept_edit, oldest to newest. The newest idea-changing version
// is the current concept on the card; every older version stays in
// the history note with who wrote it. A copy-only edit (the save
// handler's sentinel note when only hook/caption/tags changed) is
// recorded in the history but never replaces the video idea.
// CONCEPT-HISTORY-PURE-BEGIN
const CONCEPT_COPY_ONLY_EDIT = "Copy edited in the app.";
function conceptVersions(actions) {
  const rows = (actions || [])
    .filter((a) => a && (a.verb === "concept" || a.verb === "concept_edit"))
    .slice()
    .sort((x, y) => {
      const a = String(x.created_at || ""), b = String(y.created_at || "");
      return a < b ? -1 : a > b ? 1 : 0;
    });
  const versions = rows.map((a) => ({
    verb: a.verb,
    body: String(a.body || "").trim(),
    createdAt: a.created_at || "",
    actorName: a._actorName || "Muse",
    actorAvatar: a._actorAvatar || null,
    copyOnly: a.verb === "concept_edit" &&
      String(a.body || "").trim() === CONCEPT_COPY_ONLY_EDIT,
  }));
  const ideaVersions = versions.filter((v) => !v.copyOnly && v.body);
  const current = ideaVersions.length ? ideaVersions[ideaVersions.length - 1] : null;
  const previous = versions.filter((v) => v !== current).slice().reverse();
  return { current, previous, versions,
    edited: versions.some((v) => v.verb === "concept_edit") };
}
// CONCEPT-HISTORY-PURE-END

// The history note inside the Concept box: every previous concept
// version, newest first, with the same avatar + name + time look as
// the clip edit-history sheet.
function conceptHistoryNote(c) {
  const h = c._conceptHistory;
  if (!h || !h.previous.length) return "";
  return `
      <div class="concept-history">
        <div class="copy-k">Concept edit history</div>
        ${h.previous.map((v) => `
        <div class="concept-history-item">
          ${avatarHTML(v.actorName, v.actorAvatar, "lg")}
          <div style="min-width:0">
            <div><strong>${esc(v.actorName)}</strong> <span class="muted">· ${esc(fmtEditTime(v.createdAt))}${v.verb === "concept" ? " · original concept" : ""}</span></div>
            <div>${esc(v.body || "(no note)")}</div>
          </div>
        </div>`).join("")}
      </div>`;
}

function editBubble(c) {
  const edits = c._edits || [];
  if (!edits.length) return "";
  const last = edits[0];
  return `<button class="edit-bubble" data-edit-history="${c.id}" title="See all edits for this clip">
      ${avatarHTML(last._actorName, last._actorAvatar, "lg")}
      <span class="eb-time">${esc(fmtEditTime(last.created_at))}</span>
      <span class="eb-note">${esc(last.body || "")}</span>
      ${edits.length > 1 ? `<span class="edit-count">${edits.length}</span>` : ""}
    </button>`;
}

function downloadRow(c) {
  // Posted is the final stage (David, Dec 3, 2026): the card keeps
  // only Download clip and Copy pinned comment (copyRow below). No
  // Copy caption, no Rebuilding pill, no edit bubble.
  // Story cards carry an image now (David, Dec 10, 2026), so their
  // button says Download image.
  const dlLabel = isImagePath(c.storage_path) ? "Download image" : "Download clip";
  if (c.status === "posted") {
    return c._downloadUrl ? `
    <div class="dl-row">
      <a class="btn ghost" href="${c._downloadUrl}">${dlLabel}</a>
    </div>` : "";
  }
  const pend = pendingEdit(c);
  const canDownload = !!c._downloadUrl && !pend &&
    ["ready", "approved", "scheduled"].includes(c.status);
  if (!canDownload && !pend && !(c._edits || []).length) return "";
  return `
    <div class="dl-row">
      ${canDownload ? `<a class="btn ghost" href="${c._downloadUrl}">${dlLabel}</a>` : ""}
      ${pend ? `<span class="pill pill-building">Rebuilding</span>` : ""}
      ${editBubble(c)}
    </div>`;
}

document.addEventListener("click", (e) => {
  const close = e.target.closest("[data-close-history]");
  if (close || e.target.id === "edit-history-overlay") {
    document.getElementById("edit-history-overlay")?.remove();
    return;
  }
  const b = e.target.closest("[data-edit-history]");
  if (!b) return;
  const c = clipsCache[b.dataset.editHistory];
  if (!c) return;
  const edits = c._edits || [];
  const old = document.getElementById("edit-history-overlay");
  if (old) old.remove();
  const overlay = document.createElement("div");
  overlay.id = "edit-history-overlay";
  overlay.className = "sheet-overlay";
  overlay.innerHTML = `
    <div class="sheet" role="dialog" aria-label="Edit history">
      <div class="row between">
        <h3 style="margin:0">Edit history</h3>
        <button class="ghost small" data-close-history="1">Close</button>
      </div>
      <div class="muted" style="margin:4px 0 8px">${esc(c.title || "Clip")}</div>
      ${edits.length ? edits.map((a) => `
        <div class="sheet-item">
          ${avatarHTML(a._actorName, a._actorAvatar, "lg")}
          <div style="min-width:0">
            <div><strong>${esc(a._actorName || "Muse")}</strong> <span class="muted">· ${esc(fmtEditTime(a.created_at))}</span></div>
            <div>${esc(a.body || "(no note)")}</div>
          </div>
        </div>`).join("") : `<div class="empty">No edits yet on this clip.</div>`}
    </div>`;
  document.body.appendChild(overlay);
});

// The concept review (David, Dec 1): before anything is built, the card
// presents the whole concept in one place, the video idea plus the full
// copy (hook, caption, hashtags, pinned comment), for one approval.
// Approving the concept is what triggers the build; the finished clip
// then comes back on the same card for its own final approval.
function splitCopy(caption) {
  const tags = (caption.match(/#[^\s#]+/g) || []).join(" ");
  const text = caption.replace(/#[^\s#]+/g, "").replace(/\s+/g, " ").trim();
  const m = text.match(/^[^.!?]+[.!?]?/);
  const hook = (m ? m[0] : text).trim();
  const body = text.slice(hook.length).trim();
  return { hook, body, tags };
}

function conceptState(c) {
  if (!c.caption && !c._conceptIdea) return null;
  switch (c._conceptVerb) {
    case "concept_approve": return { label: "Concept approved", actionable: false, pill: "pill-approved" };
    case "concept_decline": return { label: "Concept declined", actionable: false, pill: "pill-declined" };
    case "concept_edit": return { label: "Edited, needs approval", actionable: true, pill: "pill-ready" };
    default: return { label: "Concept review", actionable: true, pill: "pill-ready" };
  }
}

// The workflow-order gate (David, Dec 7, 2026, "fix it once and for
// all"; simplified the same night: the request-a-concept step is
// gone, the concept rides with the card from the moment it is
// planned): a card moves in order — planned with its concept already
// on it, Concept review, Building, Clip review, Approved, Scheduled,
// Posted — and a
// clip file that lands early can NEVER outrun its concept. While a
// concept is still awaiting approval, the card stays at Concept
// review: no stage past it lights, and no clip, download, or copy
// shows, even if a file already sits in storage. Winner cross-posts
// are the one exception: winning the day IS their approval (David,
// Dec 7, 2026), so their concept never gates the clip.
function conceptBlocksClip(c, slot) {
  // Story cards are pre-approved (David, Dec 15, 2026): a concept
  // never gates a story's image.
  if (slot && slot.slot_type === "story") return false;
  const cs = conceptState(c);
  if (!cs || !cs.actionable) return false;
  if (slot && slot.slot_type !== "story" && isCrossPost(slot)) return false;
  return true;
}

function conceptSection(c, slot) {
  // Posted cards stay clean: the concept did its job before the build.
  if (c.status === "posted") return "";
  const state = conceptState(c);
  if (!state) return "";
  // Story cards (David, Dec 6, 2026): the concept is just the idea
  // text. Stories have no hook, hashtags, or pinned comment; those
  // fields belong to posts, and showing them on a story let edit
  // notes land inside the card's copy by mistake. Stories DO carry
  // one short story caption now (David, Dec 10, 2026): a single
  // nudge line David copies when he posts the story himself, shown
  // on its own line below and approved with the concept.
  const isStory = !!slot && slot.slot_type === "story";
  // Winner cross-post cards (David, Dec 6, 2026): the clip was
  // already approved when it won, and the concept itself carries
  // the winner note, what the clip is, the full caption, and the
  // first comment. Splitting the caption into Hook / Caption /
  // Hashtags lines underneath just repeats all of it and makes
  // the card way too long, so cross-posts show the concept only.
  const isXPost = !!slot && !isStory && isCrossPost(slot);
  const parts = !isStory && !isXPost && c.caption ? splitCopy(c.caption) : null;
  // The current concept is the newest version in the chain (David,
  // Dec 22, 2026): an edited concept shows the edit as the Video
  // idea, with who edited it and when, and the previous versions
  // preserved in the history note below. _conceptIdea stays the
  // original for the title/style parsers that read it.
  const currentConcept = c._conceptHistory?.current || null;
  const ideaText = currentConcept ? currentConcept.body : c._conceptIdea;
  return `
    <div class="copy-box">
      <div class="row between copy-head"><strong>Concept</strong><span class="pill ${isStory ? "pill-approved" : state.pill}">${isStory ? "Pre-approved" : state.label}</span></div>
      ${ideaText ? `<div class="copy-line idea-line"><span class="copy-k">Video idea</span> ${esc(ideaText)}</div>` : ""}
      ${currentConcept && currentConcept.verb === "concept_edit" ? `<div class="muted concept-edited-by">Edited by ${esc(currentConcept.actorName)} · ${esc(fmtEditTime(currentConcept.createdAt))}</div>` : ""}
      ${conceptHistoryNote(c)}
      ${isStory && c.caption ? `<div class="copy-line"><span class="copy-k">Story caption</span> ${esc(c.caption)}</div>` : ""}
      ${parts ? `<div class="copy-line"><span class="copy-k">Hook</span> ${esc(parts.hook)}</div>` : ""}
      ${parts && parts.body ? `<div class="copy-line"><span class="copy-k">Caption</span> ${esc(parts.body)}</div>` : ""}
      ${parts && parts.tags ? `<div class="copy-line"><span class="copy-k">Hashtags</span> ${esc(parts.tags)}</div>` : ""}
      ${!isStory && !isXPost && c.pinned_comment ? `<div class="copy-line"><span class="copy-k">Pinned comment</span> ${esc(c.pinned_comment)}</div>` : ""}
      ${isStory ? `
      <div class="row" style="margin-top:8px">
        <button class="ghost small" data-concept-edit="${c.id}" data-story="1">Edit</button>
      </div>
      <div id="conceptedit-${c.id}"></div>` : state.actionable ? `
      <div class="row" style="margin-top:8px">
        <button class="primary small" data-concept-approve="${c.id}">Approve concept</button>
        <button class="ghost small" data-concept-decline="${c.id}">Decline</button>
        <button class="ghost small" data-concept-edit="${c.id}">Edit</button>
      </div>
      <div id="conceptedit-${c.id}"></div>` : ""}
    </div>`;
}

// Destination platforms (David, Dec 5, 2026, voice call + sketch):
// everything CCC publishes must be visible in Tasks and Calendar,
// with every platform named and the stage shown. The slots.platform
// field stores the destinations joined with " / ": a TikTok post is
// "TikTok", and the 8:00 PM winner cross-post is stored as
// "Instagram / Facebook / YouTube" so one row names all three.
// Story slots publish to Instagram and Facebook; older story rows
// were mislabeled "TikTok", so a story slot always reads
// Instagram / Facebook whatever its stored value says.
function slotPlatforms(s) {
  if (!s) return [];
  if (s.slot_type === "story") return ["Instagram", "Facebook"];
  const raw = String(s.platform || "TikTok");
  return raw.split("/").map((p) => p.trim()).filter(Boolean);
}
function platformsLabel(s) { return slotPlatforms(s).join(" / "); }
function isCrossPost(s) { return slotPlatforms(s).includes("YouTube"); }
function slotKindLabel(s) { return s.slot_type === "story" ? "Story" : "Post"; }
function slotTitle(s, clip) {
  if (s.songs?.title) return s.songs.title;
  if (isCrossPost(s)) {
    const winner = winnerSong(clip);
    return winner ? `Winner cross-post — ${winner}` : "Winner cross-post";
  }
  if (s.slot_type === "story") return storyTitle(s, clip);
  return "Slot";
}
// The winning song's name out of a cross-post concept ("THE WINNER"
// section, first line: "Home Is Her Name, from ALL IN. ...").
function winnerSong(clip) {
  const idea = clip?._conceptIdea || "";
  const m = idea.match(/THE WINNER\s*\n\s*([^,\n.]+)/i);
  return m ? m[1].trim() : "";
}
// A scripture reference out of a story concept, e.g. "Psalm 118:24"
// or "Lamentations 3:22-23", so the Verse of the Day can name itself.
function verseRef(text) {
  const books = "Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|Samuel|Kings|Chronicles|Ezra|Nehemiah|Esther|Job|Psalms?|Proverbs|Ecclesiastes|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|Corinthians|Galatians|Ephesians|Philippians|Colossians|Thessalonians|Timothy|Titus|Philemon|Hebrews|James|Peter|Jude|Revelation";
  const m = String(text || "").match(new RegExp(`\\b(?:[123]\\s*)?(?:${books})\\s+\\d+:\\d+(?:\\s*[-–]\\s*\\d+)?`, "i"));
  return m ? m[0].replace(/\s+/g, " ").trim() : "";
}
// What a story actually IS (David, Dec 6, 2026): the Weekly Plan
// and the cards should say "Verse of the Day — Psalm 118:24",
// "Community check-in", or "Pointer to the winner", never just
// "Story". The standing story pattern names the slot by its time:
// 8:00 AM verse, 1:30 PM community, 8:15 PM winner pointer; the
// concept fills in the verse reference when it names one.
function storyTitle(s, clip) {
  const idea = clip?._conceptIdea || "";
  const t = String(s.time_label || "");
  if (/^8:00\s*AM/i.test(t) || /verse of the day/i.test(idea)) {
    const ref = verseRef(idea);
    return ref ? `Verse of the Day — ${ref}` : "Verse of the Day";
  }
  if (/^8:15\s*PM/i.test(t) || /pointer/i.test(idea)) return "Pointer to the winner";
  if (/^1:30\s*PM/i.test(t)) {
    if (/check-in/i.test(idea)) return "Community check-in";
    if (/spotlight/i.test(idea)) {
      const m = idea.match(/spotlight[^:\n]*[:—-]\s*([^\n]+)/i) || idea.match(/([A-Z][A-Za-z' ]+)\s+spotlight/i);
      return m ? `Song spotlight — ${m[1].trim()}` : "Song spotlight";
    }
    return "Community story";
  }
  return "Story";
}
// A clip's style/format when it is known: named in the clip title or
// its concept note (Cinematic, Scenery, Cartoon, Lyric card...).
function clipStyle(clip) {
  if (!clip) return "";
  const hay = `${clip.title || ""} ${clip._conceptIdea || ""}`;
  const m = hay.match(/cinematic|scenery|cartoon|lyric card|raw and intimate/i);
  return m ? m[0].replace(/\b\w/g, (ch) => ch.toUpperCase()) : "";
}
// The stage pill for a calendar row: the clip's truthful stage when a
// clip exists, otherwise the slot's own status.
function stagePillHTML(clip, s) {
  return clip ? displayPill(clip, s) : statusPill(s.status);
}

function slotCard(s, clip) {
  slotsCache[s.id] = s;
  if (clip) clipsCache[clip.id] = clip;
  const name = slotTitle(s, clip);
  return `
    <div class="card" id="card-slot-${s.id}"${clip ? ` data-card-anchor="card-clip-${clip.id}"` : ""}>
      <div class="row between">
        <h3>${esc(s.time_label || "")} — ${esc(name)}</h3>
        ${talkButton("slot", s.id, name)}${bellButton(clip ? "clip" : "slot", clip ? clip.id : s.id, name)}
      </div>
      <div class="muted">${esc(slotKindLabel(s))} · ${esc(platformsLabel(s))}${manualBadge(s, clip)}${clip ? "" : ` · ${s.slot_type !== "story" && (s.status === "planned" || s.status === "requested") ? `<span class="pill pill-ready">Concept review</span>` : statusPill(s.status)}`}</div>
      ${statusBar(clip || null, s)}
      ${clip ? approvedByPill(clip) : ""}
      ${clip ? conceptSection(clip, s) : ""}
      ${clip && clip._signedUrl && !conceptBlocksClip(clip, s) && versionVisible(clip.status, !!pendingEdit(clip)) ? mediaTag(clip) : ""}
      ${clip && !conceptBlocksClip(clip, s) ? downloadRow(clip) : ""}
      ${clip && !conceptBlocksClip(clip, s) ? copyRow(clip) : ""}
      ${!clip && s.slot_type === "story" ? `
        <div class="copy-box">
          <div class="row between copy-head"><strong>Concept</strong><span class="pill pill-approved">Pre-approved</span></div>
          <div class="copy-line">Stories are pre-approved (David, Dec 15, 2026). The image lands here as Scheduled, ready to download.</div>
        </div>` : !clip ? `
        <div class="copy-box">
          <div class="row between copy-head"><strong>Concept</strong><span class="pill pill-ready">Concept review</span></div>
          <div class="copy-line">The concept summary for this post belongs here, so the idea can be approved before any media or final copy is made.</div>
        </div>` : ""}
      ${clip && clip.status === "ready" && !pendingEdit(clip) && !conceptBlocksClip(clip, s) ? `
        <div class="row" style="margin-top:10px">
          <button class="ghost small icon-btn" data-edit="${clip.id}" aria-label="Edit" title="Edit"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button>
        </div>
        <div id="edit-${clip.id}"></div>` : ""}
    </div>`;
}

// There is no Request button anymore (David, Dec 7, 2026, late):
// cards are born at Concept review with their concept summary on
// them, placed by Muse when the slot is planned. David approves
// the idea, the card moves to Building, and the finished media and
// final copy come back on the same card for their own approval.

// ---------------------------------------------------------------------------
// Home: the overview. Alerts and numbers up top, then three tile
// sections: Quick access (work links), Socials, and Streaming. Clips
// live on the Clips tab.
// ---------------------------------------------------------------------------
const QUICK_LINKS = [
  { name: "Notion", icon: "https://cdn.simpleicons.org/notion", url: "https://app.notion.com/p/CCC-Operating-System-CCC-OS-3acec43300ce804cbc0cfd64efd3930d", mono: true },
  { name: "CCC Drive", icon: "https://cdn.simpleicons.org/googledrive", url: "https://drive.google.com/drive/folders/18MjX--atXtkJSSl74bMvJhRaqrUrfX6i" },
  { name: "Website", icon: "https://cdn.simpleicons.org/googlechrome", url: "https://crosscompanycrew.com" },
];

const SOCIAL_LINKS = [
  { name: "TikTok", icon: "https://cdn.simpleicons.org/tiktok", url: "https://www.tiktok.com/@cross.company.crew", mono: true },
  { name: "Instagram", icon: "https://cdn.simpleicons.org/instagram", url: "https://www.instagram.com/cross.company.crew" },
  { name: "Facebook", icon: "https://cdn.simpleicons.org/facebook", url: "https://www.facebook.com/profile.php?id=61579420326626" },
  { name: "YouTube", icon: "https://cdn.simpleicons.org/youtube", url: "https://www.youtube.com/@CrossCompanyCrew" },
];

function linkTiles(links) {
  return `
    <div class="tiles n${links.length}">
      ${links.map((l) => `
        <a class="tile" href="${l.url}" target="_blank" rel="noopener">
          <img class="tile-icon${l.mono ? " mono" : ""}" src="${l.icon}" alt="" loading="lazy">
          <span class="tile-name">${esc(l.name)}</span>
        </a>`).join("")}
    </div>`;
}

const METRIC_ORDER = ["Views", "Followers", "Subscribers", "Likes", "Comments", "Shares", "Saves"];

const STREAM_LINKS = [
  { name: "Spotify", icon: "https://cdn.simpleicons.org/spotify", url: "https://open.spotify.com/artist/0j6sH1kk0VgjHu6xrCn674" },
  { name: "Apple Music", icon: "https://cdn.simpleicons.org/applemusic", url: "https://music.apple.com/us/album/all-in/1876548300" },
  { name: "Music", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Crect width='48' height='48' rx='11' fill='%23232F3E'/%3E%3Ctext x='24' y='29' font-family='Arial, Helvetica, sans-serif' font-size='25' font-weight='700' fill='%23f5f0e8' text-anchor='middle'%3Ea%3C/text%3E%3Cpath d='M13 35.5 C 19 41, 29 41, 35 35' stroke='%23FF9900' stroke-width='2.8' fill='none' stroke-linecap='round'/%3E%3Cpath d='M31.8 32.8 L38 34.6 L34.6 38.6 Z' fill='%23FF9900'/%3E%3C/svg%3E", url: "https://music.amazon.com/albums/B0GMP7SRZR" },
  { name: "YT Music", icon: "https://cdn.simpleicons.org/youtubemusic", url: "https://music.youtube.com/playlist?list=OLAK5uy_l9dCIiT7ze9anjks1ZFtPmdkSsB6TZA3k" },
];

// Which week each Home graph card is showing (Batch 2, Dec 6, 2026):
// 0 is always the last 7 days; swiping the bars pages a card back
// through the older weeks. Kept outside renderHome so paging a graph
// does not reset the others, and a re-render keeps your week.
const homeWeekPages = {};

// Home alert dates in David's format (Dec 6, 2026, Batch 5): clip
// titles carry an ISO date and time ("Bloodline — 2026-12-07
// 7:30 AM"); the alert rows show it as "Mon-Dec 07 @7:30 AM".
const ALERT_WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ALERT_MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtAlertText(text) {
  return String(text || "").replace(/(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}:\d{2}\s*[AP]M)/i, (m, y, mo, d, time) => {
    const wd = ALERT_WD[new Date(Number(y), Number(mo) - 1, Number(d)).getDay()];
    return `${wd}-${ALERT_MO[Number(mo) - 1]} ${d} @${time.replace(/\s+/g, " ")}`;
  });
}

// ---------------------------------------------------------------------------
// Batch 6 (David, Dec 7, 2026): the pure logic behind the new Home
// sections (Today at a Glance, posting streak, winner spotlight, the
// all-time Top Clips record) and the Verse of the Day gate. (The
// pre-approval checkbox shipped in this batch was removed later the
// same day at David's direction: it could not waive the platforms'
// own permission prompts, so it promised more than it could do.)
// Everything between the BATCH6-PURE markers is
// self-contained (no app globals) so tests/run-tests.mjs can lift it
// out and exercise it directly.
// BATCH6-PURE-BEGIN
const ALLTIME_PREFIX = "AllTime · ";
const POST_PREFIX = "Post · ";
const WINNER_PREFIX = "Winner · ";

// "Post · <Platform> · <Title>" and "AllTime · <Platform> · <Title>"
// keys, split into platform and title.
function parsePostKey(key, prefix) {
  const s = String(key || "");
  if (!s.startsWith(prefix)) return null;
  const parts = s.slice(prefix.length).split(" · ");
  if (parts.length < 2) return null;
  return { platform: parts[0], title: parts.slice(1).join(" · ") };
}

// The permanent all-time post record (Batch 6, item 1): the analytics
// runs keep only the newest 6 "Post · ..." rows in live_numbers and
// delete older ones as they age out, which dropped Home Is Her Name
// (103 views) off the Top Clips podium. Alongside them the runs now
// maintain "AllTime · ..." rows for every post ever measured, never
// deleted, values refreshed on every read. This merges both sets into
// one record per post; an AllTime value wins over the Post value for
// the same metric, because AllTime is the record that never ages out.
function collectPostRecords(nums) {
  const byKey = {};
  for (const n of nums || []) (byKey[n.platform] = byKey[n.platform] || {})[n.metric] = n.value;
  const merged = {};
  const add = (key, parsed) => {
    const id = parsed.platform + " · " + parsed.title;
    merged[id] = {
      platform: parsed.platform, title: parsed.title,
      metrics: { ...((merged[id] || {}).metrics || {}), ...byKey[key] },
    };
  };
  for (const key of Object.keys(byKey)) { const p = parsePostKey(key, POST_PREFIX); if (p) add(key, p); }
  for (const key of Object.keys(byKey)) { const p = parsePostKey(key, ALLTIME_PREFIX); if (p) add(key, p); }
  return Object.values(merged);
}

// "Winner · <Day ISO> · <Platform> · <Title>" rows: the morning
// analytics run writes one set per day for the song it picked as that
// day's TikTok winner (the pick that feeds that night's 8 PM
// cross-post). collectWinner returns the pick for one day, or null
// when no pick was recorded for it, so Home can hide the card instead
// of showing placeholder data.
function parseWinnerKey(key) {
  const s = String(key || "");
  if (!s.startsWith(WINNER_PREFIX)) return null;
  const parts = s.slice(WINNER_PREFIX.length).split(" · ");
  if (parts.length < 3) return null;
  return { day: parts[0], platform: parts[1], title: parts.slice(2).join(" · ") };
}
function collectWinner(nums, dayIso) {
  const byKey = {};
  for (const n of nums || []) (byKey[n.platform] = byKey[n.platform] || {})[n.metric] = n.value;
  for (const key of Object.keys(byKey)) {
    const p = parseWinnerKey(key);
    if (p && p.day === dayIso) return { ...p, metrics: byKey[key] };
  }
  return null;
}

// Manual-schedule detection (Batch 6, item 2; scope changed by
// David, Dec 10, 2026): the detection marks ONLY story cards. David now
// posts the stories himself so he can add a platform viral/popular
// sound at posting time (a sound cannot be added after a story is
// published): the 8:00 AM Verse of the Day story, the 1:30 PM
// community check-in story, and the 8:15 PM winner pointer story.
// Every story slot is his, whatever its concept says. No other card
// is manual: TikTok posts go through Buffer now (Dec 10, 2026), and
// winner cross-posts and every other post/reel run on Muse's paths,
// so no platform, MANUAL line, or sound line on a non-story card
// makes it David's anymore. The deciding property is the slot's
// type: slot_type === "story".
function isManualSlot(platforms, slotType, conceptIdea) {
  return slotType === "story";
}

// Which legs of a slot are David's own to post: for a story slot,
// every platform on it (he downloads the story and posts it himself,
// adding the sound in the app); for any other slot, none. There is
// no platform-specific variant anymore: a non-story card never
// carries the badge, not even for one leg.
function manualLegs(platforms, slotType, conceptIdea) {
  if (!isManualSlot(platforms, slotType, conceptIdea)) return [];
  return (platforms || []).slice();
}

// One truthful status line for a Today at a Glance row, from the slot
// and clip state only.
function glanceStatus(slotStatus, clipStatus, conceptActionable, manual) {
  if (clipStatus === "posted" || slotStatus === "posted") return "Posted ✓";
  if (slotStatus === "missed") return "Missed";
  if (!clipStatus) return slotStatus === "requested" ? "Requested" : "Planned";
  if (conceptActionable) return "Concept review";
  switch (clipStatus) {
    case "requested": return "Concept review";
    case "building": return "Building";
    case "ready": return "Clip review";
    case "approved": return manual ? "Waiting on David" : "Approved";
    case "scheduled": return manual ? "Scheduled by David" : "Scheduled";
    case "declined": return "Declined";
    default: return clipStatus;
  }
}

// The app day (Batch 6, item 6): a new day starts at 5:00 AM local.
// Before 5 AM you are still in the previous app day, so the Verse of
// the Day gate for the new day never fires in the middle of the night.
function appDayISO(date) {
  const d = new Date(date);
  if (d.getHours() < 5) d.setDate(d.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Posting streak (Batch 6, item 4): dayMap is { iso: { total, posted } }
// over planned slots (cancelled slots already removed by the caller).
// A day counts when it had at least one slot and every slot posted.
// Days with no slots at all neither build nor break a streak. The
// current streak ends today when today is already complete, else
// yesterday; best is the longest run anywhere in the map.
function postingStreak(dayMap, todayIso) {
  const pad = (x) => String(x).padStart(2, "0");
  const shift = (iso, n) => {
    const d = new Date(iso + "T12:00:00");
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const days = Object.keys(dayMap || {}).filter((iso) => iso <= todayIso).sort();
  if (!days.length) return { current: 0, best: 0 };
  const complete = (iso) => {
    const d = dayMap[iso];
    return !!d && d.total > 0 && d.posted >= d.total;
  };
  let best = 0, run = 0;
  for (let iso = days[0]; iso <= todayIso; iso = shift(iso, 1)) {
    if (iso in dayMap) { run = complete(iso) ? run + 1 : 0; if (run > best) best = run; }
  }
  let current = 0;
  let cursor = complete(todayIso) ? todayIso : shift(todayIso, -1);
  for (let i = 0; i < 366 && cursor >= days[0]; i++) {
    if (cursor in dayMap) { if (!complete(cursor)) break; current++; }
    cursor = shift(cursor, -1);
  }
  return { current, best };
}

// The Verse of the Day gate's backstop (Batch 6, item 6): if a day's
// verse was never loaded into the schedule, the gate still shows a
// verse from this built-in list, picked by the day of the year, so
// the gate never silently skips and never locks anyone out verse-less.
const FALLBACK_VERSES = [
  { ref: "Psalm 23:1", text: "The LORD is my shepherd, I lack nothing." },
  { ref: "Isaiah 41:10", text: "So do not fear, for I am with you; do not be dismayed, for I am your God. I will strengthen you and help you; I will uphold you with My righteous right hand." },
  { ref: "Philippians 4:13", text: "I can do all this through Him who gives me strength." },
  { ref: "Romans 8:28", text: "And we know that in all things God works for the good of those who love Him, who have been called according to His purpose." },
  { ref: "Jeremiah 29:11", text: "For I know the plans I have for you, declares the LORD, plans to prosper you and not to harm you, plans to give you hope and a future." },
  { ref: "Proverbs 3:5-6", text: "Trust in the LORD with all your heart and lean not on your own understanding; in all your ways submit to Him, and He will make your paths straight." },
  { ref: "Matthew 6:33", text: "But seek first His kingdom and His righteousness, and all these things will be given to you as well." },
  { ref: "Deuteronomy 31:8", text: "The LORD Himself goes before you and will be with you; He will never leave you nor forsake you. Do not be afraid; do not be discouraged." },
];

// Reverence capitalization (David, Dec 23, 2026): pronouns that
// refer to God, Jesus, or the Holy Spirit are capitalized (He, Him,
// His, Himself), the way the NKJV prints them. The words never
// change, only the capitalization, so the NIV label stays honest.
// Seeded verses should already arrive capitalized this way; this is
// the display backstop for any row seeded without it. It only
// capitalizes once a divine name or title has appeared in the verse
// (God, LORD, Jesus, Messiah, the Word, and the like), and it
// leaves possessives that plainly belong to people (his wife,
// his descendants) alone, so a pronoun about a person stays lowercase.
const DIVINE_ANTECEDENT = /\b(?:God|LORD|Lord|Jesus|Christ|Messiah|Savior|Saviour|Father|Son|Holy Spirit|Word|Shepherd|Almighty|Creator|Redeemer)\b/;
const HUMAN_POSSESSIVE = /^(?:descendants|wife|household)\b/i;
function reverenceVerseText(text) {
  let divineSeen = false;
  return String(text || "").split(/([.!?;]\s+)/).map((chunk) => {
    if (!chunk || /^[.!?;]\s+$/.test(chunk)) return chunk;
    if (DIVINE_ANTECEDENT.test(chunk)) divineSeen = true;
    if (!divineSeen) return chunk;
    return chunk.replace(/\b(he|him|his|himself)\b(\s+\S+)?/gi, (match, pronoun, next) => {
      if (pronoun.toLowerCase() === "his" && next && HUMAN_POSSESSIVE.test(next.trim())) return match;
      const cap = pronoun.charAt(0).toUpperCase() + pronoun.slice(1).toLowerCase();
      return cap + (next || "");
    });
  }).join("");
}
function verseForDay(schedule, iso) {
  if (schedule && schedule[iso] && schedule[iso].ref && schedule[iso].text) {
    return { ref: schedule[iso].ref, text: reverenceVerseText(schedule[iso].text), source: "schedule" };
  }
  const d = new Date(iso + "T12:00:00");
  const start = new Date(d.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((d - start) / 86400000);
  const v = FALLBACK_VERSES[dayOfYear % FALLBACK_VERSES.length];
  return { ref: v.ref, text: reverenceVerseText(v.text), source: "fallback" };
}
// BATCH6-PURE-END

// The manual-schedule badge is GONE (David, Dec 15, 2026): Muse
// is the poster of record for stories now, so the badge no longer
// applies anywhere — not on cards, not in the glance, not in Home
// alerts. The manual-legs detection above stays, because the story
// Posted tap still keys off it; only the badge rendering is
// removed, so this renders nothing and its call sites are inert.
function manualBadge(s, clip) {
  return "";
}

// Verse of the Day gate (Batch 6, item 6): the first open of an app
// day (the day starts at 5:00 AM) covers the app with today's verse
// before Home. Tapping "Amen" logs a verse_read action for this
// user and this app day, and only that tap unlocks the app; later
// opens the same app day go straight in. The schedule lives in the
// actions table (verb "verse", card_type "verse", body a JSON
// {"date","ref","text"}), loaded ahead by Muse's daily flows; the
// built-in fallback list above guarantees a verse even if a day was
// never loaded, so the gate never skips.
let verseGateDay = null;
async function maybeShowVerseGate() {
  if (!session) return;
  const iso = appDayISO(new Date());
  if (verseGateDay === iso) return;
  verseGateDay = iso;
  let read = false;
  try {
    const { data } = await supa.from("actions").select("id")
      .eq("verb", "verse_read").eq("card_type", "verse")
      .eq("actor_id", session.user.id).eq("body", iso).limit(1);
    read = !!(data && data.length);
  } catch (err) { /* the read check failed: still show the gate; the tap writes the row */ }
  if (read) return;
  const schedule = {};
  try {
    const { data } = await supa.from("actions").select("body, created_at")
      .eq("verb", "verse").eq("card_type", "verse")
      .order("created_at", { ascending: false }).limit(120);
    for (const row of data || []) {
      try {
        const v = JSON.parse(row.body || "");
        if (v && v.date && v.ref && v.text && !schedule[v.date]) schedule[v.date] = { ref: v.ref, text: v.text };
      } catch (err) { /* a malformed verse row never blocks the gate */ }
    }
  } catch (err) { /* the schedule fetch failed: the fallback verse still shows */ }
  showVerseGate(iso, verseForDay(schedule, iso));
}

function showVerseGate(iso, verse) {
  if (document.getElementById("verse-gate")) return;
  const el = document.createElement("div");
  el.id = "verse-gate";
  el.className = "verse-gate";
  el.innerHTML = `
    <div class="verse-gate-inner">
      <img class="verse-gate-logo" src="logo-round.jpg" alt="">
      <div class="verse-gate-kicker">Verse of the Day</div>
      <div class="verse-gate-text">${esc(verse.text)}</div>
      <div class="verse-gate-ref">${esc(verse.ref)} · NIV</div>
      <div class="verse-gate-actions">
        <button class="verse-gate-btn" id="verse-gate-read" type="button">Amen</button>
        <button class="verse-gate-share" id="verse-gate-share" type="button">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6"/></svg>
          Share
        </button>
      </div>
      <div class="verse-gate-note">Take a moment with it first.</div>
      <div class="verse-gate-feedback" id="verse-gate-feedback" aria-live="polite"></div>
    </div>`;
  document.body.appendChild(el);
  // Share (David, Dec 23, 2026): send the verse to somebody else
  // without leaving the gate. The phone's own share sheet when it
  // has one, a clipboard copy otherwise. Sharing never dismisses
  // the gate and never counts as the Amen tap.
  el.querySelector("#verse-gate-share").addEventListener("click", async () => {
    const feedback = el.querySelector("#verse-gate-feedback");
    const shareText = `${verse.text}\n\n${verse.ref} · NIV`;
    const copyVerse = async () => {
      try {
        await navigator.clipboard.writeText(shareText);
        return true;
      } catch (err) {
        const ta = document.createElement("textarea");
        ta.value = shareText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        let copied = false;
        try { copied = document.execCommand("copy"); } catch (err2) { copied = false; }
        ta.remove();
        return copied;
      }
    };
    if (navigator.share) {
      try {
        await navigator.share({ title: "Verse of the Day", text: shareText });
        feedback.textContent = "";
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return; // he closed the sheet; nothing to say
        // Any other share failure falls through to the copy below.
      }
    }
    feedback.textContent = (await copyVerse())
      ? "Verse copied. You can paste it anywhere."
      : "Copy did not work on this phone. The verse is still right here to read.";
  });
  el.querySelector("#verse-gate-read").addEventListener("click", async () => {
    const btn = el.querySelector("#verse-gate-read");
    btn.disabled = true;
    btn.textContent = "Opening...";
    try { await logAction("verse_read", "verse", null, iso); } catch (err) { /* unlocking never waits on the write */ }
    el.remove();
  });
}

async function renderHome() {
  view().innerHTML = `
    <div class="home-logo-wrap">
      <img class="home-logo" id="hero-refresh" src="logo-round.jpg" alt="Cross Company Crew logo" title="Tap to refresh">
    </div>
    <div id="home-verse"></div>
    <div class="home-mission">Two brothers in Christ, using music that ministers to us first, to meet people where they are and point them toward Jesus.</div>
    <div id="home-alerts"></div>
    <div id="home-glance"></div>
    <div id="home-streak"></div>
    <div id="home-winner"></div>
    <h2 class="section-title">This month</h2>
    <div id="home-chart"></div>
    <div id="home-topclips"></div>
    <h2 class="section-title">Quick access</h2>
    ${linkTiles(QUICK_LINKS)}
    <h2 class="section-title">Socials</h2>
    ${linkTiles(SOCIAL_LINKS)}
    <h2 class="section-title">Streaming</h2>
    ${linkTiles(STREAM_LINKS)}`;

  // Verse of the Day stays on Home (David, Dec 9, 2026): the same
  // verse the morning gate showed, right under the logo in gold, the
  // mission phrase under it, and the alerts below. Same source as the
  // gate (actions rows, verb "verse") and the same fallback list via
  // verseForDay, so Home never shows it empty.
  const homeVerseISO = appDayISO(new Date());
  const homeVerseSchedule = {};
  try {
    const { data } = await supa.from("actions").select("body, created_at")
      .eq("verb", "verse").eq("card_type", "verse")
      .order("created_at", { ascending: false }).limit(120);
    for (const row of data || []) {
      try {
        const v = JSON.parse(row.body || "");
        if (v && v.date && v.ref && v.text && !homeVerseSchedule[v.date]) homeVerseSchedule[v.date] = { ref: v.ref, text: v.text };
      } catch (err) { /* a malformed verse row never blocks Home */ }
    }
  } catch (err) { /* the schedule fetch failed: the fallback verse still shows */ }
  const hv = verseForDay(homeVerseSchedule, homeVerseISO);
  $("#home-verse").innerHTML = `
    <div class="home-verse-kicker">Verse of the Day</div>
    <div class="home-verse-text">${esc(hv.text)}</div>
    <div class="home-verse-ref">${esc(hv.ref)} · NIV</div>`;

  // Alerts: clips waiting on approval (today and tomorrow only, Dec 6,
  // 2026), open decisions, missed slots today.
  // Sorted by when each one needs David (David, Dec 4, 2026): soonest on
  // top. A ready clip sorts by its slot's scheduled time, a missed slot by
  // its own time, a decision by when it was created.
  const alerts = [];
  const whenOf = (iso) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t;
  };
  const { data: ready } = await supa
    .from("clips").select("id, title, slot_id").eq("status", "ready");
  const slotTimes = {};
  const slotDates = {};
  const slotManual = {};
  const readySlotIds = [...new Set((ready || []).map((c) => c.slot_id).filter(Boolean))];
  if (readySlotIds.length) {
    const { data: rslots } = await supa
      .from("slots").select("id, scheduled_at, slot_date, platform, slot_type").in("id", readySlotIds);
    for (const s of rslots || []) {
      slotTimes[s.id] = s.scheduled_at; slotDates[s.id] = s.slot_date;
      // Which ready slots are David's to post by hand (Batch 6;
      // scope changed Dec 10, 2026): only a story slot is.
      slotManual[s.id] = s.slot_type === "story";
    }
  }
  for (const c of ready || []) {
    // Home alerts stay uncluttered (David, Dec 6, 2026): clip and
    // schedule alerts show only for today and tomorrow. A ready clip
    // further out lives on the Calendar and gets no Home alert until
    // its day is today or tomorrow. Decisions and other things that
    // need David today still show below, regardless of date.
    const d = slotDates[c.slot_id];
    if (d !== todayISO() && d !== addDaysISO(1)) continue;
    alerts.push({ tab: "clips", target: `card-clip-${c.id}`, when: whenOf(slotTimes[c.slot_id]), text: `Ready for your approval: ${c.title}` });
  }
  const { data: openDecisions } = await supa
    .from("decisions").select("id, title, status, created_at").in("status", ["pending", "recorded"]);
  for (const d of openDecisions || []) {
    alerts.push({ tab: "decisions", target: `card-decision-${d.id}`, when: whenOf(d.created_at), text: `Decision ${d.status}: ${d.title}` });
  }
  const { data: missed } = await supa
    .from("slots").select("id, time_label, scheduled_at, songs(title)")
    .eq("slot_date", todayISO()).eq("status", "missed");
  for (const s of missed || []) {
    alerts.push({ tab: "calendar", target: `card-slot-${s.id}`, when: whenOf(s.scheduled_at), text: `Missed today: ${s.time_label || ""} ${s.songs?.title || "slot"}` });
  }
  alerts.sort((a, b) => a.when - b.when);
  $("#home-alerts").innerHTML = alerts.length
    ? alerts.map((a) => `
      <div class="alert-row" data-goto="${a.tab}"${a.target ? ` data-goto-target="${a.target}"` : ""}>
        <span>${esc(fmtAlertText(a.text))}</span><span class="alert-arrow">›</span>
      </div>`).join("")
    : `<div class="empty">All clear. Nothing needs you right now.</div>`;

  // The stored numbers, fetched once here: the winner spotlight and
  // the graphs and Top Clips below all read the same rows.
  const { data: nums } = await supa.from("live_numbers").select("*");

  // Today at a Glance (David, Dec 7, 2026, Batch 6): today's whole
  // slate in time order, right under the alerts: time, what it is,
  // where it posts, and where it stands. One look is the whole
  // day. Tapping a row
  // lands on that slot's card, the same deep link the alerts use.
  const { data: todaySlots } = await supa
    .from("slots").select("*, songs(title)")
    .eq("slot_date", todayISO()).order("scheduled_at");
  const todayClipMap = await clipsBySlot(todaySlots || []);
  $("#home-glance").innerHTML = (todaySlots || []).length ? `
    <h2 class="section-title">Today at a glance</h2>
    <div class="card glance-card">
      ${(todaySlots || []).map((s) => {
        const clip = todayClipMap[s.id];
        const manual = isManualSlot(slotPlatforms(s), s.slot_type, clip ? clip._conceptIdea : "");
        const cs = clip ? conceptState(clip) : null;
        const status = glanceStatus(s.status, clip ? clip.status : null, !!(cs && cs.actionable) && s.slot_type !== "story", manual);
        return `
      <div class="glance-row" data-goto="${clip ? "clips" : "calendar"}" data-goto-target="${clip ? `card-clip-${clip.id}` : `card-slot-${s.id}`}">
        <span class="glance-time">${esc(s.time_label || "")}</span>
        <span class="glance-name">${esc(slotTitle(s, clip))}<span class="glance-plat"> · ${esc(platformsLabel(s))}</span></span>
        <span class="glance-status">${esc(status)}</span>
      </div>`;
      }).join("")}
    </div>` : "";

  // Posting streak (David, Dec 7, 2026, Batch 6): consecutive days
  // where every planned slot reached posted, from the real slot
  // history. Motivational only; nothing on Home acts on it.
  const { data: allSlots } = await supa.from("slots").select("slot_date, status");
  const streakDayMap = {};
  for (const s of allSlots || []) {
    if (s.status === "cancelled") continue;
    const d = (streakDayMap[s.slot_date] = streakDayMap[s.slot_date] || { total: 0, posted: 0 });
    d.total++;
    if (s.status === "posted") d.posted++;
  }
  const streak = postingStreak(streakDayMap, todayISO());
  $("#home-streak").innerHTML = streak.current > 0
    ? `<div class="streak-badge">🔥 ${streak.current}-day streak — every slot posted${streak.best > streak.current ? `<span class="streak-best">Best: ${streak.best} days</span>` : ""}</div>`
    : (streak.best > 0 ? `<div class="streak-badge">Best streak so far: ${streak.best} days — every slot posted</div>` : "");

  // Yesterday's winner spotlight (David, Dec 7, 2026, Batch 6): the
  // song the morning run picked as yesterday's TikTok winner, with
  // the numbers that won it, because that same song is tonight's
  // 8 PM cross-post. No pick recorded for yesterday, no card: the
  // section hides rather than showing placeholder data.
  const winner = collectWinner(nums, addDaysISO(-1));
  $("#home-winner").innerHTML = winner ? `
    <h2 class="section-title">Yesterday's winner</h2>
    <div class="card winner-card">
      <div class="winner-title">${esc(winner.title)}</div>
      <div class="muted">${esc(winner.platform)} · tonight's 8 PM cross-post</div>
      <div class="winner-nums">
        ${winner.metrics["Views"] !== undefined ? `<span><strong>${Number(winner.metrics["Views"]).toLocaleString()}</strong> views</span>` : ""}
        ${winner.metrics["Saves"] !== undefined ? `<span><strong>${Number(winner.metrics["Saves"]).toLocaleString()}</strong> saves</span>` : ""}
        ${winner.metrics["Shares"] !== undefined ? `<span><strong>${Number(winner.metrics["Shares"]).toLocaleString()}</strong> shares</span>` : ""}
        ${winner.metrics["Comments"] !== undefined ? `<span><strong>${Number(winner.metrics["Comments"]).toLocaleString()}</strong> comments</span>` : ""}
      </div>
    </div>` : "";

  // The last 7 days at a glance (David, Dec 6, 2026): the old platform
  // number cards changed every day and told him nothing at a glance,
  // so Home shows a bar graph instead: one bar per day for the last
  // 7 days, built from the same Day rows the analytics runs write
  // ("Day · YYYY-MM-DD · <Platform>", metric Views). It began as the
  // month so far; David asked for seven days, not six, the same day.
  // David, later Dec 6: the platforms stay SEPARATE, not mixed in one
  // graph, and not tabs either (his correction minutes later): one
  // graph card per platform in a sideways SWIPE, each card showing
  // that platform alone in its own color. Swipe left and right to
  // move between TikTok, Instagram, Facebook, and YouTube. The
  // detailed numbers stay in Analytics, reached from More.
  // (nums was fetched once, above the glance: the same rows feed the
  // winner spotlight, these graphs, and Top Clips.)
  // Seven days, not six (David, Dec 6, 2026, pending-changes package):
  // each platform's graph shows the LAST 7 DAYS, today and the six
  // before it, so there are always seven bars, the weekly picture.
  // The card heading and total follow the window: "Last 7 days" and
  // the sum of those seven days, never a month figure.
  const homeWindow = []; // oldest first, today last
  for (let back = 6; back >= 0; back--) homeWindow.push(addDaysISO(-back));
  // Batch 2 (David, Dec 6, 2026): the graphs keep EVERY stored day,
  // not just this week's, because the bars now page back week by
  // week through the whole history. The Day rows are the same ones
  // the analytics runs write ("Day · YYYY-MM-DD · <Platform>").
  const homeDayTotals = {}; // dayISO -> { platform: views }
  for (const n of nums || []) {
    if (n.metric !== "Views") continue;
    const m = String(n.platform || "").match(/^Day · (\d{4}-\d{2}-\d{2}) · (.+)$/);
    if (!m || !ANA_PLATFORMS.includes(m[2])) continue;
    (homeDayTotals[m[1]] = homeDayTotals[m[1]] || {})[m[2]] = Number(n.value) || 0;
  }
  // One page per week, per platform: page 0 is the last 7 days, page
  // 1 the seven before that, and so on back to the oldest week that
  // holds a stored day for that platform — paging stops there.
  const shortDay = (iso) => new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const homeGraphData = {}; // platform -> [ { label, days, total, max } ]
  for (const p of ANA_PLATFORMS) {
    const dates = Object.keys(homeDayTotals)
      .filter((iso) => homeDayTotals[iso][p] !== undefined)
      .sort();
    const pages = [];
    if (dates.length) {
      const oldest = dates[0];
      for (let page = 0; page < 52; page++) {
        const win = [];
        for (let back = 6; back >= 0; back--) win.push(addDaysISO(-(page * 7) - back));
        if (win[6] < oldest) break; // the whole week sits before the oldest stored day
        const days = win.map((iso) => ({
          iso, day: Number(iso.slice(8, 10)), total: (homeDayTotals[iso] || {})[p] || 0,
        }));
        pages.push({
          label: page === 0 ? "Last 7 days" : `${shortDay(win[0])} – ${shortDay(win[6])}`,
          days,
          total: days.reduce((s, x) => s + x.total, 0),
          max: Math.max(1, ...days.map((x) => x.total)),
        });
        if (win[0] <= oldest) break; // this week holds the oldest stored day: no older page
      }
    }
    if (!pages.length) {
      const days = homeWindow.map((iso) => ({
        iso, day: Number(iso.slice(8, 10)), total: (homeDayTotals[iso] || {})[p] || 0,
      }));
      pages.push({ label: "Last 7 days", days, total: 0, max: 1 });
    }
    homeGraphData[p] = pages;
  }
  const homeGraphs = ANA_PLATFORMS.map((p) => ({ platform: p, pages: homeGraphData[p] }));
  const homeWeekTotal = homeGraphs.reduce((s, g) => s + (g.pages[0]?.total || 0), 0);
  // One platform card's inside: heading, bars, week arrows, hint.
  // Rebuilt on its own when David pages that card's weeks, so the
  // other cards and the sideways swipe never move. Batch 3 (David,
  // Dec 6, 2026): the bars swipe did nothing for him in practice, so
  // each card now carries ARROW BUTTONS as the primary way to step
  // through the weeks, with the week's dates spelled out between
  // them; the arrows dim at the ends of the stored history. The
  // bars swipe stays as a second way, where it works.
  const homePanel = (p) => {
    const pages = homeGraphData[p];
    const page = Math.max(0, Math.min(homeWeekPages[p] || 0, pages.length - 1));
    homeWeekPages[p] = page;
    const g = { platform: p, ...pages[page] };
    const heading = page === 0 ? `${esc(g.platform)} · Last 7 days` : `${esc(g.platform)} · ${esc(g.label)}`;
    return `
          <div class="row between" style="align-items:baseline">
            <h3><span class="ana-dot" style="background:${ANA_COLORS[g.platform]}"></span>${heading}</h3>
            <span class="value">${g.total.toLocaleString()} total</span>
          </div>
          <div class="home-bars" data-graph-bars="${esc(g.platform)}">
            ${g.days.map((x) => `
              <div class="home-bar-col" title="${esc(fmtDayISO(x.iso))}: ${x.total.toLocaleString()} ${esc(g.platform)} views">
                <span class="home-bar-value">${x.total > 0 ? x.total.toLocaleString() : ""}</span>
                <span class="home-bar">${x.total > 0 ? `<span class="home-bar-seg" style="height:${Math.max(4, Math.round((x.total / g.max) * 100))}%;background:${ANA_COLORS[g.platform]}"></span>` : ""}</span>
                <span class="home-bar-day">${x.day}</span>
              </div>`).join("")}
          </div>
          <div class="home-graph-nav">
            <button type="button" class="ghost small graph-week-btn" data-graph-older="${esc(g.platform)}" ${page >= pages.length - 1 ? "disabled" : ""}>‹ Older week</button>
            <span class="home-graph-range">${esc(shortDay(g.days[0].iso))} – ${esc(shortDay(g.days[6].iso))}</span>
            <button type="button" class="ghost small graph-week-btn" data-graph-newer="${esc(g.platform)}" ${page <= 0 ? "disabled" : ""}>Newer week ›</button>
          </div>
          <div class="muted" style="margin-top:6px">One bar per day, ${esc(g.platform)} only. Use the arrows or swipe the bars to look at other weeks. Swipe sideways for the other platforms.</div>`;
  };
  // Follower cards (David, Dec 6, 2026, Batch 2): one card per
  // platform with its CURRENT follower count from the account rows —
  // no graph; with counts this size a graph would not tell him much
  // (his words). YouTube counts subscribers, the others followers.
  // Batch 3, same day: the four cards side by side clipped the
  // platform names ("Instagram" cut, "Facebook" gone) and the
  // followers label ran off the card, so the name and label wear
  // smaller sizes of their own now; the number size David liked
  // stays exactly as it was. Batch 4, same day: the color dot is
  // gone; each card carries its platform color as an accent bar
  // across its TOP border (the alert rows' left-edge styling, moved
  // to the top), the platform name sits below that bar with the
  // card's full width to itself, and the cards moved above the
  // views graphs, still under This month.
  const acctRows = {}; // platform -> { metric: value }
  for (const n of nums || []) {
    if (!ANA_PLATFORMS.includes(n.platform)) continue;
    (acctRows[n.platform] = acctRows[n.platform] || {})[n.metric] = Number(n.value) || 0;
  }
  const followerCards = ANA_PLATFORMS.map((p) => {
    const m = acctRows[p] || {};
    const v = m["Followers"] !== undefined ? m["Followers"] : m["Subscribers"];
    if (v === undefined) return "";
    return `
      <div class="card home-follower-card" style="--fc:${ANA_COLORS[p]}">
        <div class="home-follower-name">${esc(p)}</div>
        <div class="home-follower-num">${Number(v).toLocaleString()}</div>
        <div class="home-follower-label">${p === "YouTube" ? "subscribers" : "followers"}</div>
      </div>`;
  }).join("");
  const followersHtml = followerCards ? `<div class="home-followers">${followerCards}</div>` : "";
  const hasDayData = Object.keys(homeDayTotals).length > 0;
  // Batch 4 (David, Dec 6, 2026): the follower cards sit ABOVE the
  // views graphs now, still under the This month heading.
  $("#home-chart").innerHTML = followersHtml + (hasDayData
    ? `<div class="home-graph-swipe">
        ${homeGraphs.map((g) => `
        <div class="card home-graph-panel" data-graph-panel="${esc(g.platform)}">${homePanel(g.platform)}</div>`).join("")}
      </div>`
    : `<div class="empty">No daily views stored yet. The graph appears here once Muse's analytics runs start writing them.</div>`);
  // The two swipe zones (David, Dec 6, 2026, Batch 2, his words):
  // swiping ON THE BARS pages that card's weeks; swiping on the
  // card's header (or anywhere else on the card) moves the outer
  // sideways swipe to the next platform. The bars carry
  // touch-action: pan-y in CSS, so a sideways drag that starts on
  // them is never handed to the outer scroller; the header keeps the
  // default, so a sideways drag there scrolls the swipe as always.
  // The week arrows (David, Dec 6, 2026, Batch 3): buttons, not a
  // gesture, so they work every time — one tap steps that card a
  // whole week older or newer and repaints just that panel. They
  // render even when only one week is stored (both dimmed), so the
  // dates and the shape of the thing are there from day one.
  const wireGraphNav = (root) => {
    (root || document).querySelectorAll("[data-graph-older], [data-graph-newer]").forEach((btn) => {
      if (btn.dataset.wired) return;
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => {
        const p = btn.dataset.graphOlder || btn.dataset.graphNewer;
        const pages = homeGraphData[p];
        const cur = homeWeekPages[p] || 0;
        const next = btn.hasAttribute("data-graph-older") ? cur + 1 : cur - 1;
        if (next < 0 || next >= pages.length || next === cur) return;
        homeWeekPages[p] = next;
        const panel = document.querySelector(`[data-graph-panel="${p}"]`);
        if (panel) { panel.innerHTML = homePanel(p); wireBars(panel); wireGraphNav(panel); }
      });
    });
  };
  const wireBars = (root) => {
    (root || document).querySelectorAll("[data-graph-bars]").forEach((bars) => {
      if (bars.dataset.wired) return;
      bars.dataset.wired = "1";
      const p = bars.dataset.graphBars;
      let sx = 0, sy = 0, on = false;
      bars.addEventListener("pointerdown", (e) => { sx = e.clientX; sy = e.clientY; on = true; });
      bars.addEventListener("pointercancel", () => { on = false; });
      bars.addEventListener("pointerup", (e) => {
        if (!on) return;
        on = false;
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (Math.abs(dx) < 42 || Math.abs(dx) <= Math.abs(dy)) return;
        const pages = homeGraphData[p];
        const cur = homeWeekPages[p] || 0;
        const next = dx < 0 ? cur + 1 : cur - 1; // swipe left: older week; right: back toward this week
        if (next < 0 || next >= pages.length || next === cur) return;
        homeWeekPages[p] = next;
        const panel = document.querySelector(`[data-graph-panel="${p}"]`);
        if (panel) { panel.innerHTML = homePanel(p); wireBars(panel); wireGraphNav(panel); }
      });
    });
  };
  wireBars(document);
  wireGraphNav(document);

  // Top Clips (David, Dec 6, 2026, Batch 2; podium in Batch 3, same
  // day): a section of its own under the numbers, the THREE
  // best-performing clips of ALL TIME, ranked from the same stored
  // Post rows Analytics and the Wall of Fame read. Batch 3: the
  // full-width players took too much of Home, so the three now
  // stand SMALL on a podium in one row — no swipe — the winner in
  // the middle and a little higher with the gold medal, second and
  // third lower on either side with silver and bronze. Tapping a
  // thumbnail opens that clip full size. A top post whose clip is
  // not in app storage gets a clean placeholder, never a broken
  // image.
  // Batch 6 (Dec 7, 2026): Top Clips ranks from the permanent
  // all-time record (collectPostRecords merges the newest-6 Post
  // rows with the never-deleted AllTime rows), so a clip can no
  // longer fall off the podium just because its Post row aged out.
  const homePosts = collectPostRecords(nums);
  const topClips = homePosts
    .filter((p) => p.metrics["Views"] !== undefined)
    .sort((a, b) => (Number(b.metrics["Views"]) || 0) - (Number(a.metrics["Views"]) || 0))
    .slice(0, 3);
  if (topClips.length) {
    const index = await postedClipIndex();
    await signClipMedia(topClips.map((p) => clipForPostTitle(index, p.title)));
    const medals = ["🥇", "🥈", "🥉"];
    const podiumOrder = [1, 0, 2]; // second, first, third: the winner stands in the middle
    const topSlot = (rank) => {
      const p = topClips[rank];
      if (!p) return `<div class="topclip-slot place-${rank + 1}"></div>`;
      const c = clipForPostTitle(index, p.title);
      const media = c && c._signedUrl
        ? `<button type="button" class="topclip-thumb-btn" data-topclip-play data-src="${esc(c._signedUrl)}" data-poster="${esc(c._thumbUrl || "")}" aria-label="Play ${esc(p.title)} full size">
            ${c._thumbUrl
              ? `<img class="topclip-thumb" src="${esc(c._thumbUrl)}" alt="">`
              : `<video class="topclip-thumb" muted preload="metadata" playsinline src="${esc(c._signedUrl)}"></video>`}
            <span class="topclip-play">▶</span>
          </button>`
        : `<div class="topclip-placeholder">♪</div>`;
      return `
        <div class="topclip-slot place-${rank + 1}">
          <div class="topclip-medal">${medals[rank]}</div>
          ${media}
          <div class="topclip-title">${esc(p.title)}</div>
          <div class="topclip-meta"><span class="ana-dot" style="background:${ANA_COLORS[p.platform] || "var(--muted)"}"></span><span>${esc(p.platform)}</span></div>
          <div class="topclip-views">${(Number(p.metrics["Views"]) || 0).toLocaleString()} views</div>
        </div>`;
    };
    $("#home-topclips").innerHTML = `
      <h2 class="section-title">Top clips</h2>
      <div class="home-topclips topclip-podium">
        ${podiumOrder.map(topSlot).join("")}
      </div>
      <div id="clip-lightbox" class="img-lightbox hidden">
        <video id="clip-lightbox-video" class="topclip-video" controls playsinline></video>
      </div>`;
    // Tap a podium thumbnail and that clip opens full size; tap the
    // dark backdrop to close it and stop the playback.
    const clipBox = $("#clip-lightbox");
    const clipVideo = $("#clip-lightbox-video");
    document.querySelectorAll("[data-topclip-play]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!clipBox || !clipVideo) return;
        clipVideo.src = btn.dataset.src || "";
        if (btn.dataset.poster) clipVideo.poster = btn.dataset.poster;
        else clipVideo.removeAttribute("poster");
        clipBox.classList.remove("hidden");
        clipVideo.play().catch(() => { /* autoplay refused: the controls are right there */ });
      });
    });
    clipBox?.addEventListener("click", () => {
      clipBox.classList.add("hidden");
      if (clipVideo) { clipVideo.pause(); clipVideo.removeAttribute("src"); clipVideo.load(); }
    });
  }
}

// ---------------------------------------------------------------------------
// Clips: where the clips live. A horizontal swipe across today and the
// next two days, each day holding its slot cards with their clips. Any
// clip in progress outside that window lists underneath.
// ---------------------------------------------------------------------------
const CLIP_STAGES = ["requested", "building", "ready", "approved"];

async function clipCard(c) {
  clipsCache[c.id] = c;
  const { data: acts } = await supa
    .from("actions")
    .select("*, profiles(display_name)")
    .eq("card_type", "clip")
    .eq("card_id", c.id)
    .in("verb", ["concept", "concept_approve", "concept_decline", "concept_edit", "edit", "approve"])
    .order("created_at", { ascending: false });
  const profs = await allProfiles();
  for (const a of acts || []) {
    if (!c._conceptVerb && a.verb.startsWith("concept")) c._conceptVerb = a.verb;
    if (a.verb === "concept" && c._conceptIdea === undefined) c._conceptIdea = a.body || "";
    if (a.verb === "concept" || a.verb === "concept_edit") {
      (c._conceptActions = c._conceptActions || []).push({ ...a, _actorName: actorNameFor(a.actor_id, a.profiles?.display_name, profs), _actorAvatar: avatarOf(profs, a.actor_id) });
    }
    if (a.verb === "approve" && (!c._lastApproveAt || a.created_at > c._lastApproveAt)) {
      c._lastApproveAt = a.created_at;
      c._approvedBy = approverLabelFor(a.actor_id, a.profiles?.display_name, profs);
    }
    if (a.verb === "edit" || a.verb === "concept_edit") {
      (c._edits = c._edits || []).push({ ...a, _actorName: actorNameFor(a.actor_id, a.profiles?.display_name, profs), _actorAvatar: avatarOf(profs, a.actor_id) });
      if (!c._lastChangeAt || a.created_at > c._lastChangeAt) c._lastChangeAt = a.created_at;
    }
  }
  c._conceptHistory = conceptVersions(c._conceptActions || []);
  let slotRow = null;
  if (c.slot_id) {
    const { data: srow } = await supa
      .from("slots").select("scheduled_at, status, platform, slot_type, time_label, slot_date").eq("id", c.slot_id).maybeSingle();
    slotRow = srow || null;
  }
  let video = "";
  // Edit flow (David, Dec 15, 2026): the moment a clip goes back
  // to Building for any rework, that version is hidden from the
  // card — no player, no download — and it returns only when the
  // rebuilt clip lands at Clip review and clears the pending edit.
  if (c.storage_path && versionVisible(c.status, !!pendingEdit(c))) {
    const { data } = await supa.storage
      .from("clips").createSignedUrl(c.storage_path, 3600);
    const { data: th } = await supa.storage
      .from("clips").createSignedUrl(thumbPath(c.storage_path), 3600);
    if (th?.signedUrl) c._thumbUrl = th.signedUrl;
    if (data?.signedUrl) video = isImagePath(c.storage_path)
      ? `<img class="card-img" src="${data.signedUrl}" alt="">`
      : `<video controls preload="metadata" playsinline src="${data.signedUrl}"${c._thumbUrl ? ` poster="${c._thumbUrl}"` : ""}></video>`;
    const { data: dl } = await supa.storage
      .from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
    if (dl?.signedUrl) c._downloadUrl = dl.signedUrl;
  }
  return `
    <div class="card" id="card-clip-${c.id}">
      <div class="row between">
        <h3>${esc(c.title)}</h3>${talkButton("clip", c.id, c.title)}${bellButton("clip", c.id, c.title)}
      </div>
      <div class="muted">${esc(c.songs?.title || "")}${slotRow ? manualBadge(slotRow, c) : ""}</div>
      ${statusBar(c, slotRow)}
      ${approvedByPill(c)}
      ${conceptSection(c, slotRow)}
      ${conceptBlocksClip(c, slotRow) ? "" : video}
      ${conceptBlocksClip(c, slotRow) ? "" : downloadRow(c)}
      ${conceptBlocksClip(c, slotRow) ? "" : copyRow(c)}
      ${c.status === "ready" && !pendingEdit(c) && !conceptBlocksClip(c, slotRow) ? `
        <div class="row" style="margin-top:10px">
          <button class="ghost small icon-btn" data-edit="${c.id}" aria-label="Edit" title="Edit"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button>
        </div>
        <div id="edit-${c.id}"></div>` : ""}
    </div>`;
}

// In-place card refresh (David, Dec 9, 2026): after a card action
// saves (approve, concept approve / decline / edit, edit submit, the
// Scheduled and Posted stage taps), only the touched card is rebuilt
// and swapped into the page, so there is no full-view flash and the
// scroll position never moves. The card is re-read fresh from the
// database first, so what shows is the saved truth, exactly what a
// full render would show. When the card cannot be rebuilt safely
// (not on screen, or its slot is gone), the full render runs instead.
// List-level rules (a finished day collapsing, a posted clip dropping
// off Priority) still apply on the next full render; the acted card
// itself stays on screen showing its new state, which is the point.
// The clip's status as recorded RIGHT NOW (Dec 15, 2026 fix
// package): stage-tap handlers re-read it before acting, so a tap
// that lands after the other brother (or Muse) already moved the
// card is judged against the latest state, not the state the open
// card happened to be rendered with.
async function freshClipStatus(id) {
  const { data } = await supa.from("clips").select("status").eq("id", id).maybeSingle();
  return data ? data.status : null;
}

async function refreshCardForClip(clipId) {
  try {
    const slotAnchor = document.querySelector(`[data-card-anchor="card-clip-${clipId}"]`);
    const cached = clipsCache[clipId];
    if (slotAnchor && cached && cached.slot_id) {
      const { data: s } = await supa.from("slots").select("*, songs(title)").eq("id", cached.slot_id).maybeSingle();
      if (s) {
        const map = await clipsBySlot([s]);
        swapCardHTML(slotAnchor, slotCard(s, map[s.id]));
        return;
      }
    }
    const clipEl = document.getElementById(`card-clip-${clipId}`);
    if (clipEl) {
      const { data: c } = await supa.from("clips").select("*, songs(title)").eq("id", clipId).maybeSingle();
      if (c) {
        swapCardHTML(clipEl, await clipCard(c));
        return;
      }
    }
  } catch (err) { /* fall through to the full render */ }
  renderTab(currentTab);
}
function swapCardHTML(oldEl, html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html).trim();
  const node = tpl.content.firstElementChild;
  if (!node) { renderTab(currentTab); return; }
  oldEl.replaceWith(node);
}

// ---------------------------------------------------------------------------
// Analytics (reached from More): the detailed growth view. Home keeps the
// headline numbers; here every stored metric shows, plus cross-platform
// totals computed from the same live_numbers rows the daily runs write.
// ---------------------------------------------------------------------------
// Analytics rebuild (David, Dec 5, 2026, Phase 2): the view should
// feel like a real analytics platform. Platform filter chips on top,
// bar charts drawn from the stored live_numbers rows, a Today vs
// Yesterday comparison for the videos posted each day, the daily
// winner + win-floor tracker, a top-songs leaderboard, and a
// cross-post face-off for the 8 PM winners. Everything below reads
// ONLY stored rows; nothing is invented or backfilled.
//
// Data shapes the twice-daily analytics runs already write:
//   platform totals:  platform = "TikTok" | "Instagram" | "Facebook" | "YouTube"
//   per-post rows:    platform = "Post · <Platform> · <Song or short title>"
// Going forward the runs can also feed a true daily series by
// writing, once a day, rows shaped:
//   platform = "Day · YYYY-MM-DD · <Platform>", metric = "Views"
// When a Day row exists for a day/platform, the by-day chart uses
// it (it is the platform's full daily total) instead of summing
// that day's stored post rows for that platform.
//
// A post's day: TikTok rows belong to the day of the song's latest
// posted slot. The other platforms' rows for the same title are
// the 8 PM winner cross-post, which goes out the NEXT day, so
// their day is the TikTok day + 1. That is the CCC rhythm and it
// keeps Today vs Yesterday honest with the rows actually stored.
const ANA_PLATFORMS = ["TikTok", "Instagram", "Facebook", "YouTube"];
const ANA_COLORS = { TikTok: "#9d6bff", Instagram: "#f9a8d4", Facebook: "#1877f2", YouTube: "#ff3b30" };
const WIN_FLOOR = 5;
let analyticsFilter = "All";
try { analyticsFilter = sessionStorage.getItem("ccc-analytics-filter") || "All"; } catch (e) {}
window.__anaFilter = (p) => {
  analyticsFilter = p;
  try { sessionStorage.setItem("ccc-analytics-filter", p); } catch (e) {}
  renderTab(currentTab);
};

function anaParsePostKey(key) {
  const parts = String(key).split(" · ");
  if (parts[0] !== "Post" || parts.length < 3) return null;
  return { platform: parts[1], title: parts.slice(2).join(" · ") };
}
function anaPrimary(m) { return (Number(m["Saves"]) || 0) + (Number(m["Shares"]) || 0); }
function anaBar(label, value, max, color, note) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return `<div class="ana-bar-row">
    <span class="ana-bar-label">${esc(label)}</span>
    <span class="ana-bar-track"><span class="ana-bar-fill" style="width:${pct}%;background:${color}"></span></span>
    <span class="ana-bar-value">${Number(value).toLocaleString()}${note ? ` <span class="muted">${esc(note)}</span>` : ""}</span>
  </div>`;
}

async function renderAnalytics() {
  view().innerHTML = `<h2 class="section-title">Analytics</h2>
    <div class="empty">Loading the numbers...</div>`;
  const { data: numbers } = await supa
    .from("live_numbers")
    .select("*")
    .order("platform")
    .order("metric");
  // A post's day comes from the posted CLIPS and their slot dates
  // (a clip can read posted while its slot row still carries an
  // older status, so clips are the reliable source; posted slots
  // fill any gaps).
  const { data: postedClips } = await supa
    .from("clips")
    .select("songs(title), slots(slot_date)")
    .eq("status", "posted")
    .order("id", { ascending: false });
  const { data: postedSlots } = await supa
    .from("slots")
    .select("slot_date, songs(title)")
    .eq("status", "posted")
    .order("slot_date", { ascending: false });
  const daySources = [
    ...(postedClips || []).map((c) => ({ title: c.songs?.title, day: c.slots?.slot_date })),
    ...(postedSlots || []).map((s) => ({ title: s.songs?.title, day: s.slot_date })),
  ].filter((x) => x.title && x.day)
    .sort((a, b) => String(b.day).localeCompare(String(a.day)));
  // Post titles are short titles written by the analytics runs and
  // do not always match the song title letter for letter (case, a
  // "(Country Version)" suffix kept on one side only). Match on a
  // normalized full title first, then on the base title with any
  // parenthetical dropped.
  const normTitle = (t) => String(t || "").toLowerCase().replace(/^\d+\s+/, "").trim();
  const baseTitle = (t) => normTitle(t).split("(")[0].trim();
  const dayByTitle = {}, dayByBase = {};
  daySources.forEach(({ title: t, day }) => {
    if (!dayByTitle[normTitle(t)]) dayByTitle[normTitle(t)] = day;
    if (!dayByBase[baseTitle(t)]) dayByBase[baseTitle(t)] = day;
  });
  const dayForTitle = (t) => dayByTitle[normTitle(t)] || dayByBase[baseTitle(t)] || null;

  const byPlatform = {};
  (numbers || []).forEach((n) => {
    (byPlatform[n.platform] = byPlatform[n.platform] || {})[n.metric] = n.value;
  });
  const filter = ANA_PLATFORMS.includes(analyticsFilter) ? analyticsFilter : "All";
  const inFilter = (p) => filter === "All" || p === filter;

  // Per-post records from the stored "Post · ..." rows.
  const posts = [];
  Object.keys(byPlatform).forEach((key) => {
    const parsed = anaParsePostKey(key);
    if (!parsed) return;
    const base = dayForTitle(parsed.title);
    posts.push({
      ...parsed,
      metrics: byPlatform[key],
      day: base ? (parsed.platform === "TikTok" ? base : addDaysToISO(base, 1)) : null,
    });
  });
  const shownPosts = posts.filter((p) => inFilter(p.platform));

  // Daily series: Day rows win per day/platform; otherwise sum the
  // stored post rows for that day/platform.
  const dayTotals = {}; // day -> { platform: views }
  Object.keys(byPlatform).forEach((key) => {
    const m = key.match(/^Day · (\d{4}-\d{2}-\d{2}) · (.+)$/);
    if (m && ANA_PLATFORMS.includes(m[2])) {
      (dayTotals[m[1]] = dayTotals[m[1]] || {})[m[2]] = Number(byPlatform[key]["Views"]) || 0;
    }
  });
  posts.forEach((p) => {
    if (!p.day) return;
    const dt = (dayTotals[p.day] = dayTotals[p.day] || {});
    if (dt[p.platform] === undefined) dt[p.platform] = 0;
  });
  posts.forEach((p) => {
    if (!p.day) return;
    const hasDayRow = Object.keys(byPlatform).some((k) => k === `Day · ${p.day} · ${p.platform}`);
    if (!hasDayRow) dayTotals[p.day][p.platform] += Number(p.metrics["Views"]) || 0;
  });
  const chartDays = Object.keys(dayTotals).sort().slice(-7);
  const chartMax = Math.max(1, ...chartDays.flatMap((d) => ANA_PLATFORMS.filter(inFilter).map((p) => dayTotals[d][p] || 0)));

  // Headline totals come from the four platform total rows only
  // (the old view also folded the per-post rows in, double counting).
  const totalsOf = (names) =>
    ANA_PLATFORMS.filter(inFilter).reduce(
      (t, p) => t + names.reduce((s, name) => s + (Number(byPlatform[p]?.[name]) || 0), 0), 0);
  const totalViews = totalsOf(["Views"]);
  const totalAudience = totalsOf(["Followers", "Subscribers"]);
  const totalEngagement = totalsOf(["Likes", "Comments", "Shares", "Saves"]);

  const POST_METRIC_ORDER = ["Views", "Engaged views", "Watch time (s)", "Avg view duration (s)", "Avg % viewed", "Watched full %", "Stayed %", "Likes", "Comments", "Shares", "Saves", "New followers", "Subscribers gained"];
  const postChips = (p) =>
    ["Views", "Watch time (s)", "Likes", "Comments", "Shares", "Saves"]
      .filter((m) => p.metrics[m] !== undefined)
      .map((m) => `<span class="ana-chip-metric">${esc(m.replace(" (s)", "s"))} <strong>${Number(p.metrics[m]).toLocaleString()}</strong></span>`)
      .join("");
  const dayPosts = (day) => shownPosts.filter((p) => p.day === day)
    .sort((a, b) => anaPrimary(b.metrics) - anaPrimary(a.metrics) || (Number(b.metrics["Views"]) || 0) - (Number(a.metrics["Views"]) || 0));
  const dayWinner = (day) => dayPosts(day)[0] || null;
  const postRow = (p, winner) => `
    <div class="ana-post">
      <div class="ana-post-head">
        <span class="ana-dot" style="background:${ANA_COLORS[p.platform]}"></span>
        <strong>${esc(p.title)}</strong>
        <span class="muted">${esc(p.platform)}</span>
        ${winner ? `<span class="ana-winner">Winner</span>` : ""}
      </div>
      ${anaBar("Views", Number(p.metrics["Views"]) || 0, Math.max(1, ...dayPosts(p.day).map((x) => Number(x.metrics["Views"]) || 0)), ANA_COLORS[p.platform])}
      <div class="ana-chips-row">${postChips(p)}</div>
    </div>`;

  const today = todayISO();
  const yesterday = addDaysToISO(today, -1);
  const daySection = (label, day) => {
    const list = dayPosts(day);
    const w = dayWinner(day);
    return `<div class="card">
      <h3>${label} <span class="muted">${esc(fmtDayISO(day))}</span></h3>
      ${list.length ? list.map((p) => postRow(p, w && p === w)).join("") : `<div class="empty">No stored post numbers for this day yet.</div>`}
      ${w ? `<div class="muted" style="margin-top:6px">Winner: ${esc(w.title)} with ${anaPrimary(w.metrics)} saves + shares ${anaPrimary(w.metrics) >= WIN_FLOOR ? "(cleared the win floor of " + WIN_FLOOR + ")" : "(best of day; win floor of " + WIN_FLOOR + " not cleared)"}.</div>` : ""}
    </div>`;
  };
  const sumDayViews = (day) => dayPosts(day).reduce((s, p) => s + (Number(p.metrics["Views"]) || 0), 0);
  const todayViews = sumDayViews(today), yesterdayViews = sumDayViews(yesterday);
  const deltaLine = yesterdayViews > 0
    ? `<div class="muted" style="margin-top:6px">Day totals so far: today ${todayViews.toLocaleString()} views vs yesterday ${yesterdayViews.toLocaleString()} (${todayViews >= yesterdayViews ? "up" : "down"} ${Math.abs(Math.round(((todayViews - yesterdayViews) / yesterdayViews) * 100))}%).</div>`
    : "";

  // Winner + win floor tracker across every day with stored posts.
  const trackerDays = [...new Set(shownPosts.map((p) => p.day).filter(Boolean))].sort().reverse();
  let streak = 0;
  for (const d of trackerDays) {
    const w = dayWinner(d);
    if (w && anaPrimary(w.metrics) >= WIN_FLOOR) streak++; else break;
  }
  const trackerHTML = trackerDays.length ? `
    <h2 class="section-title">Daily winners</h2>
    <div class="card">
      ${streak > 0 ? `<div style="margin-bottom:8px"><strong>${streak}-day streak</strong> <span class="muted">clearing the win floor of ${WIN_FLOOR}.</span></div>` : ""}
      ${trackerDays.slice(0, 7).map((d) => {
        const w = dayWinner(d);
        const cleared = w && anaPrimary(w.metrics) >= WIN_FLOOR;
        return `<div class="ana-track-row">
          <span class="ana-track-day">${esc(fmtDayISO(d))}</span>
          <span class="ana-track-title">${esc(w ? w.title : "")} <span class="muted">${esc(w ? w.platform : "")}</span></span>
          <span class="ana-floor ${cleared ? "ana-floor-yes" : "ana-floor-no"}">${cleared ? "Cleared floor " + WIN_FLOOR : "Best of day only"}</span>
        </div>`;
      }).join("")}
      <div class="muted" style="margin-top:6px">The winner is the day's best on saves + shares, then comments, then views. The 8 PM cross-post pick comes from here.</div>
    </div>` : "";

  // Top songs leaderboard across the stored posts.
  const bySong = {};
  shownPosts.forEach((p) => {
    const s = (bySong[p.title] = bySong[p.title] || { title: p.title, views: 0, posts: 0, best: 0 });
    s.views += Number(p.metrics["Views"]) || 0;
    s.posts += 1;
    s.best = Math.max(s.best, Number(p.metrics["Views"]) || 0);
  });
  const leaders = Object.values(bySong).sort((a, b) => b.views - a.views).slice(0, 8);
  const leaderMax = Math.max(1, ...leaders.map((s) => s.views));
  const leadersHTML = leaders.length ? `
    <h2 class="section-title">Top songs</h2>
    <div class="card">
      ${leaders.map((s, i) => `
        <div class="ana-leader-row">
          <span class="ana-leader-rank">${i + 1}</span>
          <span class="ana-leader-main"><strong>${esc(s.title)}</strong>
            ${anaBar("Views", s.views, leaderMax, "#8a7cff")}
            <span class="muted">${s.posts} post${s.posts === 1 ? "" : "s"} · best single post ${s.best.toLocaleString()} views</span>
          </span>
        </div>`).join("")}
      <div class="muted" style="margin-top:6px">Ranked by total views across every stored post of the song, all platforms in the filter.</div>
    </div>` : "";

  // Cross-post face-off: same title on 2+ of Instagram/Facebook/YouTube.
  const faceTitles = [...new Set(posts.map((p) => p.title))].filter((t) =>
    ["Instagram", "Facebook", "YouTube"].filter((pl) => posts.some((p) => p.title === t && p.platform === pl)).length >= 2);
  const faceHTML = faceTitles.length ? `
    <h2 class="section-title">Cross-post face-off</h2>
    ${faceTitles.map((t) => {
      const rows = ["Instagram", "Facebook", "YouTube"]
        .map((pl) => posts.find((p) => p.title === t && p.platform === pl))
        .filter(Boolean)
        .filter((p) => inFilter(p.platform));
      if (!rows.length) return "";
      const best = rows.reduce((a, b) => ((Number(b.metrics["Views"]) || 0) > (Number(a.metrics["Views"]) || 0) ? b : a));
      const max = Math.max(1, ...rows.map((p) => Number(p.metrics["Views"]) || 0));
      return `<div class="card">
        <h3>${esc(t)}</h3>
        ${rows.map((p) => anaBar(p.platform, Number(p.metrics["Views"]) || 0, max, ANA_COLORS[p.platform], p.metrics["Likes"] !== undefined ? `· ${Number(p.metrics["Likes"]).toLocaleString()} likes` : "")).join("")}
        <div class="muted" style="margin-top:6px">Travels best on <strong>${esc(best.platform)}</strong> so far.</div>
      </div>`;
    }).join("")}` : "";

  const platformCards = ANA_PLATFORMS.filter((p) => byPlatform[p] && inFilter(p))
    .map((p) => {
      const metrics = byPlatform[p];
      const rows = Object.keys(metrics).sort(
        (a, b) =>
          (METRIC_ORDER.indexOf(a) === -1 ? 99 : METRIC_ORDER.indexOf(a)) -
          (METRIC_ORDER.indexOf(b) === -1 ? 99 : METRIC_ORDER.indexOf(b))
      );
      return `<div class="card">
        <h3><span class="ana-dot" style="background:${ANA_COLORS[p]}"></span> ${esc(p)}</h3>
        ${anaBar("Views", Number(metrics["Views"]) || 0, Math.max(1, ...ANA_PLATFORMS.map((x) => Number(byPlatform[x]?.["Views"]) || 0)), ANA_COLORS[p])}
        ${rows.map((m) => `<div class="metric-row"><span>${esc(m)}</span><span class="value">${Number(metrics[m]).toLocaleString()}</span></div>`).join("")}
      </div>`;
    }).join("");

  const latestHTML = shownPosts.length
    ? [...shownPosts]
        .sort((a, b) => String(b.day || "").localeCompare(String(a.day || "")) || (Number(b.metrics["Views"]) || 0) - (Number(a.metrics["Views"]) || 0))
        .map((p) => {
          const metrics = p.metrics;
          const rows = Object.keys(metrics).sort(
            (a, b) =>
              (POST_METRIC_ORDER.indexOf(a) === -1 ? 99 : POST_METRIC_ORDER.indexOf(a)) -
              (POST_METRIC_ORDER.indexOf(b) === -1 ? 99 : POST_METRIC_ORDER.indexOf(b))
          );
          return `<div class="card">
            <h3>${esc(p.title)} <span class="muted">· ${esc(p.platform)}${p.day ? " · " + esc(fmtDayISO(p.day)) : ""}</span></h3>
            ${rows.map((m) => `<div class="metric-row"><span>${esc(m)}</span><span class="value">${Number(metrics[m]).toLocaleString()}</span></div>`).join("")}
          </div>`;
        }).join("")
    : `<div class="empty">Per-post numbers land with tonight's 9 PM check.</div>`;

  view().innerHTML = `
    <h2 class="section-title">Analytics</h2>
    <div class="ana-filter-row">
      ${["All", ...ANA_PLATFORMS].map((p) => `<button class="ana-chip${filter === p ? " ana-chip-on" : ""}" onclick="__anaFilter('${p}')">${p}</button>`).join("")}
    </div>
    <div class="card">
      <h3>Growth at a glance</h3>
      <div class="stat-grid">
        <div><div class="stat-value">${totalViews.toLocaleString()}</div><div class="stat-label">Total views</div></div>
        <div><div class="stat-value">${totalAudience.toLocaleString()}</div><div class="stat-label">Audience</div></div>
        <div><div class="stat-value">${totalEngagement.toLocaleString()}</div><div class="stat-label">Engagement</div></div>
      </div>
      <div class="muted" style="margin-top:8px">Audience is followers plus subscribers. Engagement is likes, comments, shares, and saves added together.${filter !== "All" ? " Showing " + esc(filter) + " only." : ""}</div>
    </div>
    <div class="card">
      <h3>Views by day</h3>
      ${chartDays.length ? chartDays.map((d) => `
        <div class="ana-day-row">
          <span class="ana-day-label">${esc(fmtDayISO(d))}</span>
          <span class="ana-day-bars">${ANA_PLATFORMS.filter(inFilter).map((p) => (dayTotals[d][p] || 0) > 0 ? `<span class="ana-day-seg" style="width:${Math.max(3, Math.round(((dayTotals[d][p] || 0) / chartMax) * 100))}%;background:${ANA_COLORS[p]}" title="${esc(p)} ${Number(dayTotals[d][p]).toLocaleString()}"></span>` : "").join("")}</span>
          <span class="ana-day-total">${ANA_PLATFORMS.filter(inFilter).reduce((s, p) => s + (dayTotals[d][p] || 0), 0).toLocaleString()}</span>
        </div>`).join("") : `<div class="empty">No daily numbers stored yet.</div>`}
      <div class="ana-legend">${ANA_PLATFORMS.filter(inFilter).map((p) => `<span><span class="ana-dot" style="background:${ANA_COLORS[p]}"></span>${esc(p)}</span>`).join("")}</div>
      <div class="muted" style="margin-top:6px">Built from the stored post numbers; the daily checks keep feeding it.</div>
    </div>
    <h2 class="section-title">Today vs yesterday</h2>
    ${daySection("Today", today)}
    ${daySection("Yesterday", yesterday)}
    ${deltaLine}
    ${trackerHTML}
    ${leadersHTML}
    ${faceHTML}
    <h2 class="section-title">Platforms</h2>
    ${platformCards}
    <h2 class="section-title">Latest posts</h2>
    ${latestHTML}
    <p class="muted">Numbers refresh twice a day, at 9 AM and 9 PM, from the daily analytics checks. Facebook Likes are the reactions across the Page's posts.</p>
    `;
}

// Tasks tab modes (David, Dec 4, 2026): three buttons switch what
// the tab shows. Clips = the day view (today/tomorrow swipe) only;
// the outreach section renders only in Outreach mode (David,
// Dec 8, 2026: no outreach at the bottom of Clips). Priority clips = one single column
// ordered by what needs David next, weighing the day and the stage
// each clip is in, posted clips dropped, so he can clean through
// top to bottom. Outreach = only the outreach list, the videos
// hidden, for clearing the list without distraction. The old big
// Clips jump button is gone: it only scrolled to the clips, which
// he never needed. The mode survives re-renders and refresh.
let tasksMode = "clips";
try {
  tasksMode = sessionStorage.getItem("ccc-tasks-mode") ||
    (sessionStorage.getItem("ccc-tasks-priority") === "1" ? "priority" : "clips");
} catch (e) {}
if (!["clips", "priority", "outreach"].includes(tasksMode)) tasksMode = "clips";

function clipPriority(s, clip) {
  if (!clip) {
    return s.status === "planned"
      ? { tier: 2, reason: "Not requested yet" }
      : { tier: 3, reason: "In the works" };
  }
  if (clip.status === "ready") return { tier: 0, reason: "Clip waiting on your review" };
  const cs = conceptState(clip);
  if (cs && cs.actionable && s.slot_type !== "story") return { tier: 0, reason: "Concept waiting on your approval" };
  switch (clip.status) {
    case "approved": return { tier: 1, reason: "Approved — next step is scheduling" };
    case "declined": return { tier: 3, reason: "Declined — being reworked" };
    case "scheduled": return { tier: 4, reason: "Scheduled" };
    case "posted": return { tier: 5, reason: "Posted ✓" };
    default: return pendingEdit(clip)
      ? { tier: 3, reason: "Edit in — being rebuilt" }
      : { tier: 3, reason: "With Muse — in the works" };
  }
}

async function renderClips() {
  view().innerHTML = `<h2 class="section-title">Deck</h2>
    <div class="muted" style="margin-bottom:8px">${tasksMode === "priority"
      ? "Priority order: one column, the next clip that needs you is on top, by day and stage. Posted clips drop off this list. Work straight down."
      : tasksMode === "outreach"
        ? "Just the outreach. Work straight down: mark one done and it clears out, the next one is right there."
        : "Swipe sideways: today, tomorrow, and the day after. When the clips are clear, you are done for the day."}</div>
    <div class="row" style="gap:8px; margin-bottom:12px">
      <div class="mode-wrap"><button class="${tasksMode === "clips" ? "primary" : "ghost"}" id="mode-clips">Clips</button><span class="mode-badge" id="badge-clips" hidden></span></div>
      <div class="mode-wrap"><button class="${tasksMode === "outreach" ? "primary" : "ghost"}" id="mode-outreach">Outreach</button><span class="mode-badge" id="badge-outreach" hidden></span></div>
      <div class="mode-wrap"><button class="${tasksMode === "priority" ? "primary" : "ghost"}" id="mode-priority">Priority</button><span class="mode-badge" id="badge-priority" hidden></span></div>
    </div>
    <div id="clip-days"${tasksMode === "clips" ? ` class="swipe"` : ""}></div>
    <div id="task-outreach"></div>`;

  const days = [todayISO(), addDaysISO(1), addDaysISO(2)];
  const { data: slots } = await supa
    .from("slots")
    .select("*, songs(title)")
    .in("slot_date", days)
    .order("scheduled_at", { ascending: true });
  const clipMap = await clipsBySlot(slots || []);

  // Button badges (David, Dec 5, 2026): simple names, Clips /
  // Outreach / Priority, each with a phone-style number bubble
  // showing how much is pending. Clips counts the three Deck days' slots
  // not yet posted; Priority counts the ones waiting on David next
  // (review/approval, or approved and ready to schedule); Outreach
  // counts open outreach items (set below, once that section loads).
  const allItems = (slots || [])
    .map((s) => ({ s, clip: clipMap[s.id], ...clipPriority(s, clipMap[s.id]) }))
    .filter((it) => !(it.clip && it.clip.status === "posted"));
  const setBadge = (id, n) => {
    const b = $(id);
    if (!b) return;
    b.textContent = n > 99 ? "99+" : String(n);
    b.hidden = !(n > 0);
  };
  setBadge("#badge-clips", allItems.length);
  setBadge("#badge-priority", allItems.filter((it) => it.tier <= 1).length);

  if (tasksMode === "priority") {
    // One single column, scroll down only, one clip at a time in
    // the order it needs David (David, Dec 4, 2026). Posted clips
    // drop off this list entirely: they need nothing, and the next
    // clip that needs him leads.
    const items = [...allItems];
    items.sort((a, b) => a.tier - b.tier ||
      (new Date(a.s.scheduled_at || 0) - new Date(b.s.scheduled_at || 0)));
    $("#clip-days").innerHTML = items.length
      ? items.map(({ s, clip, reason }) => `
        <div class="muted" style="margin:16px 0 6px">${esc(dayLabel(s.slot_date, days.indexOf(s.slot_date)))} · ${esc(reason)}</div>
        ${slotCard(s, clip)}`).join("")
      : `<div class="empty">All caught up. Everything for the next three days is posted &#10003;</div>`;
  } else if (tasksMode === "clips") {
  $("#clip-days").innerHTML = days.map((iso, i) => {
    const day = (slots || []).filter((s) => s.slot_date === iso);
    // A day is done when it has clips and every clip on it is posted
    // (David, Dec 4, 2026): he posts the TikToks himself now, so the
    // task ends at posted, not at approved or scheduled. A done day
    // clears to one line with a check mark instead of its posted cards.
    const dayClips = day.map((s) => clipMap[s.id]).filter(Boolean);
    const done = dayClips.length > 0 && dayClips.every((c) => c.status === "posted");
    return `
      <section class="day-col">
        <h3 class="day-head">${esc(dayLabel(iso, i))}${done ? ` <span class="done-mark">&#10003; Done</span>` : ""}</h3>
        ${done
          ? `<div class="empty">All posted &#10003;</div>`
          : day.length
            ? day.map((s) => slotCard(s, clipMap[s.id])).join("")
            : `<div class="empty">Nothing planned.</div>`}
      </section>`;
  }).join("");
  }

  // Tasks shows three days (David, Dec 4, 2026: today and tomorrow;
  // Dec 7, 2026, late: one more day added, so three days of cards
  // are workable at a time): clips further out live on the Calendar
  // weekly view, not here.

  // Top buttons (David, Dec 4, 2026): the three Tasks modes,
  // Mode buttons (David, Dec 4, 2026): Clips, Outreach, Priority
  // clips. Switching modes starts at the top of the new view.
  const setMode = (m) => {
    if (tasksMode === m) { window.scrollTo(0, 0); return; }
    tasksMode = m;
    try { sessionStorage.setItem("ccc-tasks-mode", m); } catch (e) {}
    forceTopOnce = true;
    lastCardTap = null;
    renderTab(currentTab);
  };
  const mc = $("#mode-clips");
  if (mc) mc.addEventListener("click", () => setMode("clips"));
  const mo = $("#mode-outreach");
  if (mo) mo.addEventListener("click", () => setMode("outreach"));
  const mp = $("#mode-priority");
  if (mp) mp.addEventListener("click", () => setMode("priority"));

  // Outreach renders ONLY in Outreach mode (David, Dec 8, 2026):
  // it used to sit at the bottom of the Clips view too, and David
  // had it removed from there; the Outreach button is its only home
  // on this tab. The section data still loads in every mode so the
  // Outreach button's pending badge stays fed.
  const { html, rows, openCount } = await tasksOutreachSection();
  const outEl = $("#task-outreach");
  if (outEl && tasksMode === "outreach") {
    outEl.innerHTML = html;
    wireOutreachButtons(rows, () => renderTab(currentTab));
  }
  setBadge("#badge-outreach", openCount);
}

// Shared outreach card, used by the Community page and the Tasks tab.
function outreachCard(i) {
  return `
    <div class="card" id="card-outreach-${i.id}">
      <div class="row between">
        <span class="pill">${esc(i.platform)}</span>
        ${talkButton("outreach", i.id, i.account_name)}
      </div>
      <h3 style="margin-top:8px">${esc(i.account_name)}</h3>
      ${i.post_label ? `<div class="muted">${esc(i.post_label)}</div>` : ""}
      ${i.suggested_comment ? `<div style="margin-top:10px">&ldquo;${esc(i.suggested_comment)}&rdquo;</div>` : ""}
      <div class="row" style="margin-top:10px">
        <a class="ghost small" href="${esc(i.post_url)}" target="_blank" rel="noopener">Open post</a>
        ${i.suggested_comment ? `<button class="ghost small" data-outreach-copy="${i.id}">Copy comment</button>` : ""}
        ${i.status === "done"
          ? `<button class="ghost small" data-outreach-undo="${i.id}">Done &#10003; &middot; Undo</button>`
          : `<button class="primary small" data-outreach-done="${i.id}">Mark done</button>`}
      </div>
    </div>`;
}

// Today's outreach plus pending leftovers from the last week, as one
// section. Carryover is the point: an undone item never disappears.
async function tasksOutreachSection() {
  const today = addDaysISO(0);
  const weekAgo = addDaysISO(-7);
  const { data: items } = await supa
    .from("outreach_items")
    .select("*")
    .gte("day", weekAgo)
    .order("day", { ascending: false })
    .order("created_at", { ascending: true });
  const rows = items || [];
  const todays = rows.filter((i) => i.day === today);
  const leftovers = rows.filter((i) => i.day !== today && i.status === "pending");
  const doneCount = todays.filter((i) => i.status === "done").length;
  const openCount = todays.filter((i) => i.status !== "done").length + leftovers.length;
  // On Tasks, a done item clears out of the list (David, Dec 4,
  // 2026): mark it done, it disappears, the next one is right there.
  // The count line above still tracks progress, and the Community
  // page keeps the done cards with their Undo button.
  const todaysOpen = todays.filter((i) => i.status !== "done");
  const html = `
    <h2 class="section-title">Outreach</h2>
    <p class="muted" style="margin-bottom:12px">Copy the comment, tap through to the post, paste it, like the post, then mark it done. <strong>${doneCount} of ${todays.length} done today${leftovers.length ? ` &middot; ${leftovers.length} still open from earlier days` : ""}.</strong>${openCount === 0 && todays.length ? " All outreach is done." : ""}</p>
    ${todaysOpen.length ? todaysOpen.map(outreachCard).join("") : todays.length ? `<div class="empty">All of today's outreach is done &#10003;</div>` : `<div class="empty">Today's list is not in yet. It lands with the morning check, around 9 AM.</div>`}
    ${leftovers.length ? `<h2 class="section-title">Still open from earlier days</h2>` + leftovers.map(outreachCard).join("") : ""}`;
  return { html, rows, openCount };
}

// Copy / Mark done / Undo wiring for outreach cards in the current view.
function wireOutreachButtons(rows, rerender) {
  const byId = {};
  (rows || []).forEach((i) => { byId[i.id] = i; });
  view().querySelectorAll("[data-outreach-copy]").forEach((b) =>
    b.addEventListener("click", () => copyText(byId[b.dataset.outreachCopy]?.suggested_comment || "", b)));
  const setStatus = async (id, status) => {
    const { error } = await supa.from("outreach_items").update({ status }).eq("id", id);
    if (error) { alert(`That did not save: ${error.message}`); return; }
    rerender();
  };
  view().querySelectorAll("[data-outreach-done]").forEach((b) =>
    b.addEventListener("click", () => setStatus(b.dataset.outreachDone, "done")));
  view().querySelectorAll("[data-outreach-undo]").forEach((b) =>
    b.addEventListener("click", () => setStatus(b.dataset.outreachUndo, "pending")));
}

document.addEventListener("click", async (e) => {
  const approve = e.target.closest("[data-approve]");
  const deny = e.target.closest("[data-deny]");
  const edit = e.target.closest("[data-edit]");
  if (approve) {
    const id = approve.dataset.approve;
    // Same latest-state guard as the stage taps (Dec 15, 2026):
    // only a clip still in review can be approved; anything else is
    // a stale or duplicate tap and is never logged again.
    const st = await freshClipStatus(id);
    if (st === "ready" && !isDuplicateStageTap("approve", st)) {
      await supa.from("clips").update({ status: "approved" }).eq("id", id);
      await logAction("approve", "clip", id, null);
    }
    await refreshCardForClip(id);
  }
  if (deny) {
    const id = deny.dataset.deny;
    const st = await freshClipStatus(id);
    if (st === "ready") {
      await supa.from("clips").update({ status: "declined" }).eq("id", id);
      await logAction("note", "clip", id, "Declined from the Clips queue.");
    }
    await refreshCardForClip(id);
  }
  if (edit) {
    const slot = $(`#edit-${edit.dataset.edit}`);
    slot.innerHTML = `
      <div class="row" style="margin-top:10px">
        <textarea id="note-${edit.dataset.edit}" rows="2" placeholder="What should change?"></textarea>
        <button class="primary" data-send-edit="${edit.dataset.edit}">Send note to Muse</button>
      </div>`;
  }
  const approveStage = e.target.closest("[data-approve-stage]");
  if (approveStage) {
    const id = approveStage.dataset.approveStage;
    // Duplicate guard (Dec 15, 2026): judged against the LATEST
    // recorded status. A clip that is not in review anymore (already
    // approved, scheduled, or posted) ignores the tap completely —
    // no state change, no new action logged — and the card simply
    // refreshes to the true state.
    const st = await freshClipStatus(id);
    if (st === "ready" && !isDuplicateStageTap("approve", st)) {
      await supa.from("clips").update({ status: "approved" }).eq("id", id);
      await logAction("approve", "clip", id, "Approved by tapping the Approved stage on the status bar.");
    }
    await refreshCardForClip(id);
  }
  const markScheduled = e.target.closest("[data-mark-scheduled]");
  if (markScheduled) {
    const id = markScheduled.dataset.markScheduled;
    // Same guard, and the route is Buffer / Muse only (Dec 15,
    // 2026): there is no TikTok Studio scheduled action anymore.
    const st = await freshClipStatus(id);
    if (st === "approved" && !isDuplicateStageTap("scheduled", st)) {
      await supa.from("clips").update({ status: "scheduled" }).eq("id", id);
      await logAction("scheduled", "clip", id, "Marked scheduled by tap in the app.");
    } else if (st === "ready" && !isDuplicateStageTap("scheduled", st)) {
      // Story path (Dec 17, 2026 fix): an unedited story at ready
      // is pre-approved, so its Scheduled tap moves it straight to
      // scheduled. Only story clips may take this path — a regular
      // clip at ready still needs its Approve tap first, and an
      // edited story at ready is offered Approve, not this tap.
      const c = clipsCache[id];
      let storySlot = false;
      if (c && c.slot_id) {
        const s = slotsCache[c.slot_id];
        if (s) storySlot = s.slot_type === "story";
        else {
          const { data: srow } = await supa.from("slots").select("slot_type").eq("id", c.slot_id).maybeSingle();
          storySlot = !!srow && srow.slot_type === "story";
        }
      }
      if (storySlot) {
        await supa.from("clips").update({ status: "scheduled" }).eq("id", id);
        await logAction("scheduled", "clip", id, "Story marked scheduled by tap in the app.");
      }
    }
    await refreshCardForClip(id);
  }
  const markPosted = e.target.closest("[data-mark-posted]");
  if (markPosted) {
    const id = markPosted.dataset.markPosted;
    const st = await freshClipStatus(id);
    if ((st === "approved" || st === "scheduled") && !isDuplicateStageTap("posted", st)) {
      await supa.from("clips").update({ status: "posted" }).eq("id", id);
      const c = clipsCache[id];
      if (c && c.slot_id) await supa.from("slots").update({ status: "posted" }).eq("id", c.slot_id);
      await logAction("posted", "clip", id, "Marked posted by tap in the app (posted by David himself).");
    }
    await refreshCardForClip(id);
  }
  const sendEdit = e.target.closest("[data-send-edit]");
  if (sendEdit) {
    const id = sendEdit.dataset.sendEdit;
    const note = $(`#note-${id}`).value.trim();
    if (!note) return;
    // Edit flow (David, Dec 15, 2026): the edit sends the clip back
    // to Building and the refresh below re-renders the card with the
    // edited version hidden (pendingEdit), so it goes through the
    // same review process again when the rebuild lands. While it is
    // at Building the card offers no approve/schedule actions —
    // stageTapFor gives it none.
    await supa.from("clips").update({ status: "building" }).eq("id", id);
    await logAction("edit", "clip", id, note);
    await refreshCardForClip(id);
  }
  const conceptApprove = e.target.closest("[data-concept-approve]");
  if (conceptApprove) {
    const id = conceptApprove.dataset.conceptApprove;
    await logAction("concept_approve", "clip", id, null);
    await refreshCardForClip(id);
  }
  const conceptDecline = e.target.closest("[data-concept-decline]");
  if (conceptDecline) {
    const id = conceptDecline.dataset.conceptDecline;
    await logAction("concept_decline", "clip", id, null);
    await refreshCardForClip(id);
  }
  const conceptEdit = e.target.closest("[data-concept-edit]");
  if (conceptEdit) {
    const id = conceptEdit.dataset.conceptEdit;
    const { data: c } = await supa.from("clips").select("*").eq("id", id).single();
    if (!c) return;
    // Story cards (David, Dec 6, 2026): Edit opens ONE field, the
    // edit notes. The hook / caption / hashtags / pinned comment
    // fields are for editing posts and never show on a story.
    if (conceptEdit.dataset.story === "1") {
      $(`#conceptedit-${id}`).innerHTML = `
      <div style="margin-top:6px">
        <label class="copy-k">Edit notes</label>
        <textarea id="ce-note-${id}" rows="3" placeholder="What should change?"></textarea>
        <div class="row" style="margin-top:8px">
          <button class="primary" data-concept-save="${id}" data-story="1">Save changes</button>
        </div>
      </div>`;
      return;
    }
    const parts = c.caption ? splitCopy(c.caption) : { hook: "", body: "", tags: "" };
    $(`#conceptedit-${id}`).innerHTML = `
      <div style="margin-top:6px">
        <label class="copy-k">Hook</label>
        <input id="ce-hook-${id}" type="text" value="${esc(parts.hook)}">
        <label class="copy-k">Caption</label>
        <textarea id="ce-body-${id}" rows="3">${esc(parts.body)}</textarea>
        <label class="copy-k">Hashtags</label>
        <input id="ce-tags-${id}" type="text" value="${esc(parts.tags)}">
        <label class="copy-k">Pinned comment</label>
        <input id="ce-pin-${id}" type="text" value="${esc(c.pinned_comment || "")}">
        <label class="copy-k">Change the video idea to...</label>
        <textarea id="ce-note-${id}" rows="2" placeholder="Leave blank if the idea is fine"></textarea>
        <div class="row" style="margin-top:8px">
          <button class="primary" data-concept-save="${id}">Save changes</button>
        </div>
      </div>`;
  }
  const conceptSave = e.target.closest("[data-concept-save]");
  if (conceptSave) {
    const id = conceptSave.dataset.conceptSave;
    // Story save (David, Dec 6, 2026): notes only. The note becomes
    // the concept_edit action; the story's copy fields are never
    // touched, so notes cannot land in the card's Hook or Caption.
    if (conceptSave.dataset.story === "1") {
      const note = $(`#ce-note-${id}`).value.trim();
      if (!note) return;
      await logAction("concept_edit", "clip", id, note);
      await refreshCardForClip(id);
      return;
    }
    const caption = [
      $(`#ce-hook-${id}`).value.trim(),
      $(`#ce-body-${id}`).value.trim(),
      $(`#ce-tags-${id}`).value.trim(),
    ].filter(Boolean).join(" ");
    const pin = $(`#ce-pin-${id}`).value.trim();
    const note = $(`#ce-note-${id}`).value.trim();
    await supa.from("clips").update({ caption, pinned_comment: pin || null }).eq("id", id);
    await logAction("concept_edit", "clip", id, note || "Copy edited in the app.");
    await refreshCardForClip(id);
  }
});

// ---------------------------------------------------------------------------
// Calendar (David, Dec 17, 2026): the SCOREBOARD. The old Calendar
// duplicated the Deck — the same full cards stretched across a week —
// and David never opened it. Now the tab is the record book: a real
// month grid where each day shows what actually happened (the day's
// TikTok views from the analytics Day rows, one crown on the best
// day of the month — David, Dec 18, 2026: a crown on every day with
// a winner was noise — and a dot per TikTok post:
// filled when it posted, hollow red when it was missed), with streak
// coloring — a day that posted all three TikTok slots glows gold, a
// partial day is tinted, a missed day is shaded red, so the month's
// rhythm reads at a glance. The view count pairs its number with a
// small eye icon instead of the word "views" (David, Dec 17, later),
// and under the post dots each day carries a row of small diamonds,
// one per story slot, so the day's stories read at a glance too.
// Tapping a day opens its detail below the
// grid (every slot in time order with its status, the winner badged)
// and that day's full cards under it, so no card access is lost.
// Month arrows replace the old week dropdown; shoulder days from the
// neighbor months render with their real marks, just dimmed. The
// Deck still carries the next three days of work, unchanged.
// ---------------------------------------------------------------------------
// CAL-PURE-BEGIN
// Self-contained scoreboard logic (no app globals), lifted out by
// tests/run-tests.mjs and exercised directly, the same pattern as
// the BATCH6-PURE block.
function calPad2(n) { return String(n).padStart(2, "0"); }
function calISOFromParts(y, m, d) { return `${y}-${calPad2(m)}-${calPad2(d)}`; }
function calShiftISO(iso, n) {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + n);
  return calISOFromParts(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
function calMonthStartISO(iso) { return String(iso || "").slice(0, 7) + "-01"; }
function calShiftMonthISO(monthIso, n) {
  const d = new Date(calMonthStartISO(monthIso) + "T12:00:00");
  d.setMonth(d.getMonth() + n);
  return calISOFromParts(d.getFullYear(), d.getMonth() + 1, 1);
}
function calMonthLabel(monthIso) {
  return new Date(calMonthStartISO(monthIso) + "T12:00:00")
    .toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
// Every day cell of the month grid: from the Sunday on or before the
// 1st through the Saturday on or after the last day, so the grid is
// whole weeks and the shoulder days of the neighbor months show
// their real marks, just dimmed.
function calMonthGrid(monthIso) {
  const first = calMonthStartISO(monthIso);
  const start = calShiftISO(first, -new Date(first + "T12:00:00").getDay());
  const last = calShiftISO(calShiftMonthISO(first, 1), -1);
  const end = calShiftISO(last, 6 - new Date(last + "T12:00:00").getDay());
  const days = [];
  for (let iso = start; iso <= end; iso = calShiftISO(iso, 1)) days.push(iso);
  return days;
}
// "Day · YYYY-MM-DD · <Platform>" rows, metric Views: the analytics
// runs' stored daily totals. Returns { dayIso: { platform: views } }.
function calDayViews(nums) {
  const out = {};
  for (const n of nums || []) {
    if (n.metric !== "Views") continue;
    const m = String(n.platform || "").match(/^Day · (\d{4}-\d{2}-\d{2}) · (.+)$/);
    if (!m) continue;
    (out[m[1]] = out[m[1]] || {})[m[2]] = Number(n.value) || 0;
  }
  return out;
}
// The ONE crown of a displayed month (David, Dec 18, 2026): a crown
// on every day with a recorded winner was noise — nearly every day
// has one — so the crown now marks only the best day of the month,
// the day with the highest total TikTok views (the same day totals
// the cells show). Only days OF the displayed month compete;
// shoulder days from the neighbor months belong to their own month.
// While the month is still running this is best-so-far and can
// move; a past month's crown is final. A month with no views data
// at all gets no crown (null). The day's own winner still shows in
// the day-detail panel, unchanged.
function calMonthBestDay(dayViews, monthIso) {
  const prefix = String(monthIso || "").slice(0, 7);
  if (!prefix) return null;
  let best = null, bestViews = 0;
  for (const iso of Object.keys(dayViews || {})) {
    if (!iso.startsWith(prefix + "-")) continue;
    const v = Number(dayViews[iso]) || 0;
    if (v > bestViews) { bestViews = v; best = iso; }
  }
  return best;
}
// "Winner · <Day ISO> · <Platform> · <Title>" rows: the winner the
// analytics runs recorded for a day (the pick that feeds that night's
// 8 PM cross-post). Returns { dayIso: { platform, title, metrics } }.
// A day with no recorded winner is simply absent — the scoreboard
// never invents one.
function calWinnersByDay(nums) {
  const byKey = {};
  for (const n of nums || []) (byKey[n.platform] = byKey[n.platform] || {})[n.metric] = n.value;
  const out = {};
  for (const key of Object.keys(byKey)) {
    if (!key.startsWith("Winner · ")) continue;
    const parts = key.slice("Winner · ".length).split(" · ");
    if (parts.length < 3) continue;
    if (!out[parts[0]]) out[parts[0]] = { platform: parts[1], title: parts.slice(2).join(" · "), metrics: byKey[key] };
  }
  return out;
}
// One day's TikTok-post story, from normalized slot facts
// ({ posted, due } per TikTok post slot; due = its time has passed
// or the slot itself is marked missed). The level drives the grid
// coloring: full = every slot posted (the day glows), partial = some
// posted, missed = the day came and went with nothing posted,
// upcoming = nothing due yet, none = no TikTok slots that day.
function calDaySummary(entries) {
  const list = entries || [];
  const total = list.length;
  const posted = list.filter((e) => e.posted).length;
  const missed = list.filter((e) => !e.posted && e.due).length;
  let level = "none";
  if (total > 0) {
    if (posted === total) level = "full";
    else if (posted > 0) level = "partial";
    else if (missed > 0) level = "missed";
    else level = "upcoming";
  }
  return { total, posted, missed, level };
}
// One day's stories, from normalized slot facts ({ posted, due }
// per story slot — verse, check-in, Family Moment, pointer). The
// cell draws one small DIAMOND per story slot, a deliberately
// different shape from the round TikTok post dots so the two rows
// never blur together: "posted" fills, "missed" (due and not
// posted) hollows red, "open" (still ahead) hollows plain. States
// stay in slot order, so the row reads in the day's time order.
function calStorySummary(entries) {
  const list = entries || [];
  return {
    total: list.length,
    posted: list.filter((e) => e.posted).length,
    states: list.map((e) => (e.posted ? "posted" : e.due ? "missed" : "open")),
  };
}
// The eye that rides next to a day's view count (David, Dec 17,
// 2026): the word "views" ate the cell's width, so the number now
// pairs with this small inline eye instead and the freed space
// carries the story diamonds.
function calEyeSVG() {
  return `<svg class="cal-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
}
// CAL-PURE-END

let calendarMonth = null; // ISO first-of-month shown on the grid
let calendarDay = null; // ISO of the day selected in the grid
try {
  calendarMonth = sessionStorage.getItem("ccc-calendar-month") || null;
  calendarDay = sessionStorage.getItem("ccc-calendar-day") || null;
} catch (e) { /* private mode: selection just will not persist */ }

function isoFromDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDaysToISO(iso, n) {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + n);
  return isoFromDate(d);
}
function weekStartISO(iso) {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() - d.getDay()); // back to Sunday
  return isoFromDate(d);
}

// The scoreboard's working set for the visible grid, filled by
// renderCalendar so a day tap can rebuild the detail and the day's
// cards in place without another fetch.
let calCache = null;

function isTikTokPostSlot(s) {
  if (!s || s.slot_type === "story") return false;
  const p = slotPlatforms(s);
  return p.length === 1 && p[0] === "TikTok";
}
function slotPosted(s, clip) {
  return (clip && clip.status === "posted") || (s && s.status === "posted");
}
function slotDue(s, today) {
  if (!s) return false;
  if (s.status === "missed") return true;
  if (s.slot_date < today) return true;
  if (s.slot_date > today) return false;
  const t = s.scheduled_at ? new Date(s.scheduled_at).getTime() : 0;
  return t > 0 && t < Date.now();
}
// The kind label the scoreboard names a slot by: TikTok post, story,
// pointer story (the 8:15 PM winner pointer), or winner cross-post.
function calSlotKind(s, clip) {
  if (!s) return "Post";
  if (s.slot_type === "story") {
    return /^8:15\s*PM/i.test(String(s.time_label || "")) || /pointer/i.test(storyTitle(s, clip))
      ? "Pointer story" : "Story";
  }
  if (isCrossPost(s)) return "Winner cross-post";
  if (isTikTokPostSlot(s)) return "TikTok post";
  return "Post";
}
// Title matching the way Analytics does it: the analytics runs write
// short titles that do not always match the song title letter for
// letter, so compare normalized, then on the base title with any
// parenthetical dropped.
function calNormTitle(t) { return String(t || "").toLowerCase().replace(/^\d+\s+/, "").trim(); }
function calTitleMatch(a, b) {
  const na = calNormTitle(a), nb = calNormTitle(b);
  return na === nb || na.split("(")[0].trim() === nb.split("(")[0].trim();
}

function calDetailHTML(iso) {
  const c = calCache;
  if (!c) return "";
  const daySlots = c.slotsByDay[iso] || [];
  const winner = c.winners[iso] || null;
  const views = c.dayViews[iso];
  const rows = daySlots.map((s) => {
    const clip = c.clipMap[s.id];
    const posted = slotPosted(s, clip);
    let status;
    if (posted) status = "Posted ✓";
    else if (slotDue(s, c.today)) status = "Missed";
    else {
      const cs = clip ? conceptState(clip) : null;
      const manual = isManualSlot(slotPlatforms(s), s.slot_type, clip ? clip._conceptIdea : "");
      status = glanceStatus(s.status, clip ? clip.status : null, !!(cs && cs.actionable) && s.slot_type !== "story", manual);
    }
    const isWinner = !!winner && !!s.songs?.title && calTitleMatch(s.songs.title, winner.title);
    const wViews = isWinner && winner.metrics && winner.metrics["Views"] !== undefined
      ? ` · ${Number(winner.metrics["Views"]).toLocaleString()} views` : "";
    return `
    <div class="cal-drow" data-cal-entry="${s.id}">
      <span class="glance-time">${esc(s.time_label || "")}</span>
      <span class="cal-drow-main">
        <span class="cal-drow-name">${esc(slotTitle(s, clip))}${isWinner ? ` <span class="ana-winner">Winner 👑</span>` : ""}</span>
        <span class="cal-drow-kind">${esc(calSlotKind(s, clip))} · ${esc(platformsLabel(s))}</span>
      </span>
      <span class="cal-drow-status">${esc(status)}${esc(wViews)}</span>
    </div>`;
  }).join("");
  return `
    <div class="card">
      <h3>${esc(fmtDayISO(iso))}${iso === c.today ? ` <span class="pill pill-ready">Today</span>` : ""}</h3>
      ${views !== undefined ? `<div class="muted">TikTok views that day: <strong>${Number(views).toLocaleString()}</strong></div>` : ""}
      ${winner ? `<div class="muted">👑 Winner: <strong>${esc(winner.title)}</strong>${winner.metrics && winner.metrics["Views"] !== undefined ? ` — ${Number(winner.metrics["Views"]).toLocaleString()} views` : ""}</div>` : ""}
      ${(() => {
        const stories = daySlots.filter((s) => s.slot_type === "story");
        if (!stories.length) return "";
        const ss = calStorySummary(stories.map((s) => ({
          posted: slotPosted(s, c.clipMap[s.id]),
          due: slotDue(s, c.today),
        })));
        return `<div class="muted">◆ Stories that day: <strong>${ss.posted} of ${ss.total} posted</strong></div>`;
      })()}
      ${rows || `<div class="empty">Nothing planned this day.</div>`}
    </div>`;
}

function calCardsHTML(iso) {
  const c = calCache;
  if (!c) return "";
  const day = c.slotsByDay[iso] || [];
  return `
    <section class="day-col" data-cal-daycol="${iso}">
      ${day.length
        ? day.map((s) => slotCard(s, c.clipMap[s.id])).join("")
        : `<div class="empty">Nothing planned.</div>`}
    </section>`;
}

// A detail row tap lands on that slot's full card in the day's cards
// below, staying on the Calendar tab — the landing the old summary
// entries used.
function wireCalRows() {
  document.querySelectorAll("#cal-detail [data-cal-entry]").forEach((row) =>
    row.addEventListener("click", () => scrollToCardWhenReady(`card-slot-${row.dataset.calEntry}`)));
}

async function renderCalendar() {
  view().innerHTML = `<h2 class="section-title">Calendar</h2>
    <div class="muted" style="margin-bottom:8px">The scoreboard: what actually posted, day by day. The number with the eye is the day's TikTok views, 👑 marks the best day of the month, each round dot is one of the day's TikTok posts, and each diamond under them is one of the day's stories — filled when it posted, hollow red when it was missed. A day that posted all three glows gold. Tap a day for its full list and cards.</div>
    <div id="cal-board"><div class="empty">Loading the month...</div></div>
    <div id="cal-detail"></div>
    <h2 class="section-title">The day's cards</h2>
    <div id="cal-cards"></div>`;

  const today = todayISO();
  calendarMonth = calMonthStartISO(calendarMonth || today);
  const grid = calMonthGrid(calendarMonth);
  if (!calendarDay || !grid.includes(calendarDay)) {
    calendarDay = grid.includes(today) ? today : calendarMonth;
  }
  const gridStart = grid[0], gridEnd = grid[grid.length - 1];

  const [{ data: gridSlots }, { data: nums }, { data: postedClips }, { data: postedSlots }] = await Promise.all([
    supa.from("slots").select("*, songs(title)")
      .gte("slot_date", gridStart).lte("slot_date", gridEnd)
      .order("scheduled_at", { ascending: true }),
    supa.from("live_numbers").select("platform, metric, value"),
    supa.from("clips").select("songs(title), slots(slot_date)")
      .eq("status", "posted").order("id", { ascending: false }),
    supa.from("slots").select("slot_date, songs(title)")
      .eq("status", "posted").order("slot_date", { ascending: false }),
  ]);
  const clipMap = await clipsBySlot(gridSlots || []);
  const slotsByDay = {};
  for (const s of gridSlots || []) (slotsByDay[s.slot_date] = slotsByDay[s.slot_date] || []).push(s);

  // Day totals: the stored Day rows win. A day with no Day row falls
  // back to summing its stored TikTok Post rows, mapped to their day
  // by the posted clips/slots exactly as Analytics does — a day with
  // neither shows no number rather than an invented one.
  const dayViewsByPlatform = calDayViews(nums);
  const dayViews = {};
  for (const iso of Object.keys(dayViewsByPlatform)) {
    if (dayViewsByPlatform[iso]["TikTok"] !== undefined) dayViews[iso] = dayViewsByPlatform[iso]["TikTok"];
  }
  const daySources = [
    ...(postedClips || []).map((x) => ({ title: x.songs?.title, day: x.slots?.slot_date })),
    ...(postedSlots || []).map((x) => ({ title: x.songs?.title, day: x.slot_date })),
  ].filter((x) => x.title && x.day)
    .sort((a, b) => String(b.day).localeCompare(String(a.day)));
  const dayByTitle = {}, dayByBase = {};
  for (const { title: t, day } of daySources) {
    if (!dayByTitle[calNormTitle(t)]) dayByTitle[calNormTitle(t)] = day;
    const base = calNormTitle(t).split("(")[0].trim();
    if (!dayByBase[base]) dayByBase[base] = day;
  }
  const dayForTitle = (t) => dayByTitle[calNormTitle(t)] || dayByBase[calNormTitle(t).split("(")[0].trim()] || null;
  for (const n of nums || []) {
    if (n.metric !== "Views") continue;
    const p = anaParsePostKey(n.platform);
    if (!p || p.platform !== "TikTok") continue;
    const base = dayForTitle(p.title);
    if (!base) continue;
    if (dayViewsByPlatform[base] && dayViewsByPlatform[base]["TikTok"] !== undefined) continue; // Day row wins
    dayViews[base] = (dayViews[base] || 0) + (Number(n.value) || 0);
  }

  const winners = calWinnersByDay(nums);
  const monthBest = calMonthBestDay(dayViews, calendarMonth);
  calCache = { slotsByDay, clipMap, dayViews, winners, today };

  const cellFor = (iso) => {
    const daySlots = slotsByDay[iso] || [];
    const tt = daySlots.filter(isTikTokPostSlot);
    const sum = calDaySummary(tt.map((s) => ({
      posted: slotPosted(s, clipMap[s.id]),
      due: slotDue(s, today),
    })));
    const dots = tt.map((s) => {
      const cls = slotPosted(s, clipMap[s.id]) ? "cal-dot"
        : slotDue(s, today) ? "cal-dot cal-dot-missed" : "cal-dot cal-dot-open";
      return `<span class="${cls}"></span>`;
    }).join("");
    // Story diamonds: one per story slot that day, in time order —
    // a shape apart from the post dots on purpose (David, Dec 17).
    const storySum = calStorySummary(daySlots.filter((s) => s.slot_type === "story")
      .map((s) => ({
        posted: slotPosted(s, clipMap[s.id]),
        due: slotDue(s, today),
      })));
    const diamonds = storySum.states.map((st) => `<span class="cal-dia cal-dia-${st}"></span>`).join("");
    const classes = ["cal-cell", `cal-lvl-${sum.level}`,
      iso.slice(0, 7) !== calendarMonth.slice(0, 7) ? "cal-cell-out" : "",
      iso === today ? "cal-cell-today" : "",
      iso === calendarDay ? "cal-cell-sel" : ""].filter(Boolean).join(" ");
    return `
    <button type="button" class="${classes}" data-cal-cell="${iso}">
      <span class="cal-cell-top"><span class="cal-cell-num">${new Date(iso + "T12:00:00").getDate()}</span>${iso === monthBest ? `<span class="cal-cell-crown">👑</span>` : ""}</span>
      ${dayViews[iso] !== undefined ? `<span class="cal-cell-views">${Number(dayViews[iso]).toLocaleString()}${calEyeSVG()}</span>` : `<span class="cal-cell-views"></span>`}
      ${dots ? `<span class="cal-cell-dots">${dots}</span>` : ""}
      ${diamonds ? `<span class="cal-cell-stories">${diamonds}</span>` : ""}
    </button>`;
  };

  $("#cal-board").innerHTML = `
    <div class="cal-month-head">
      <button type="button" class="ghost small cal-nav-btn" data-cal-nav="-1" aria-label="Previous month">‹</button>
      <span class="cal-month-name">${esc(calMonthLabel(calendarMonth))}</span>
      <button type="button" class="ghost small cal-nav-btn" data-cal-nav="1" aria-label="Next month">›</button>
    </div>
    <div class="cal-weekdays"><span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span></div>
    <div class="cal-grid" id="cal-grid">${grid.map(cellFor).join("")}</div>
    <div class="muted cal-legend">● post posted · ○ post missed · ◆ story posted · ♢ story missed · 👑 best day of the month. Gold glow = all three posts up.</div>`;
  $("#cal-detail").innerHTML = calDetailHTML(calendarDay);
  $("#cal-cards").innerHTML = calCardsHTML(calendarDay);
  wireCalRows();

  // Selecting a day does NOT re-render: the grid's data is already
  // here, so selection moves the highlight and rebuilds the detail
  // and the day's cards in place.
  const selectDay = (iso) => {
    calendarDay = iso;
    try {
      sessionStorage.setItem("ccc-calendar-month", calendarMonth);
      sessionStorage.setItem("ccc-calendar-day", calendarDay);
    } catch (e) {}
    document.querySelectorAll("[data-cal-cell]").forEach((b) =>
      b.classList.toggle("cal-cell-sel", b.dataset.calCell === iso));
    const det = $("#cal-detail");
    if (det) det.innerHTML = calDetailHTML(iso);
    const cards = $("#cal-cards");
    if (cards) cards.innerHTML = calCardsHTML(iso);
    wireCalRows();
    if (det) det.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  document.querySelectorAll("[data-cal-cell]").forEach((b) =>
    b.addEventListener("click", () => selectDay(b.dataset.calCell)));
  document.querySelectorAll("[data-cal-nav]").forEach((b) =>
    b.addEventListener("click", () => {
      calendarMonth = calShiftMonthISO(calendarMonth, Number(b.dataset.calNav) || 0);
      if (!calMonthGrid(calendarMonth).includes(calendarDay)) {
        calendarDay = calendarMonth === calMonthStartISO(todayISO()) ? todayISO() : calendarMonth;
      }
      try {
        sessionStorage.setItem("ccc-calendar-month", calendarMonth);
        sessionStorage.setItem("ccc-calendar-day", calendarDay);
      } catch (e) {}
      forceTopOnce = true;
      lastCardTap = null;
      renderTab(currentTab);
    }));
}

// ---------------------------------------------------------------------------
// Decisions: Recorded -> Fulfilled (by Muse) -> cleared
// ---------------------------------------------------------------------------
async function renderDecisions() {
  view().innerHTML = `<h2 class="section-title">Decisions</h2><div id="dec-list"></div>`;
  const [{ data: decisions }, profiles] = await Promise.all([
    supa.from("decisions").select("*")
      .not("status", "in", '("cleared","archived")')
      .order("created_at", { ascending: false }),
    allProfiles(),
  ]);
  const names = {};
  const avatars = {};
  (profiles || []).forEach((p) => { names[p.id] = p.display_name; avatars[p.id] = p.avatar_data; });
  const bodyHtml = (d) => d.body ? `<div>${esc(d.body).replace(/\n/g, "<br>")}</div>` : "";
  const stamp = (d) => d.decided_by
    ? `<div class="muted"><span class="msg-head">${avatarHTML(names[d.decided_by], avatars[d.decided_by], "sm")}Decided by ${esc(names[d.decided_by] || actorNameFor(d.decided_by, null, profiles))} · ${new Date(d.decided_at).toLocaleString()}</span></div>` : "";

  const card = (d) => `
    <div class="dec-row">
      <div class="dec-actions">
        <button class="dec-act arch" type="button" data-dec-archive="${d.id}">Archive</button>
        <button class="dec-act del" type="button" data-dec-delete="${d.id}">Delete</button>
      </div>
      <div class="card dec-card" id="card-decision-${d.id}" data-dec-swipe="${d.id}">
        <div class="row between">
          <h3>${esc(d.title)}</h3>
          ${d.card_type ? talkButton(d.card_type, d.card_id, d.title) : ""}
        </div>
        ${bodyHtml(d)}
        <div class="muted">Status: ${esc(d.status)}</div>
        ${stamp(d)}
        ${d.status === "pending" ? `
        <div class="row" style="margin-top:8px">
          <button class="primary" data-dec-yes="${d.id}">Yes</button>
          <button class="ghost" data-dec-nope="${d.id}">Nope</button>
          <button class="ghost" data-dec-edit="${d.id}">Edit</button>
        </div>
        <div class="dec-editbox" id="dec-edit-${d.id}" style="display:none">
          <textarea id="dec-note-${d.id}" rows="3" placeholder="Write back your take or your edit…"></textarea>
          <div class="row" style="margin-top:6px">
            <button class="primary" data-dec-editsave="${d.id}">Save my edit</button>
          </div>
        </div>` : ""}
      </div>
    </div>`;

  $("#dec-list").innerHTML = decisions && decisions.length
    ? decisions.map(card).join("")
    : `<div class="empty">Nothing waiting on a decision.</div>`;

  const decide = async (id, outcome, note) => {
    const d = (decisions || []).find((x) => x.id === id);
    const line = outcome === "edit" ? `Decision: EDIT — ${note}` : `Decision: ${outcome.toUpperCase()}`;
    await supa.from("decisions").update({
      status: "recorded", decided_by: session.user.id, decided_at: new Date().toISOString(),
      body: (d && d.body ? d.body + "\n\n" : "") + line,
    }).eq("id", id);
    await logAction(outcome === "edit" ? "decide_edit" : outcome === "yes" ? "decide_yes" : "decide_nope",
      "decision", id, note || null);
    rerenderKeepingPlace(renderDecisions);
  };
  document.querySelectorAll("[data-dec-yes]").forEach((b) =>
    b.addEventListener("click", () => decide(b.dataset.decYes, "yes")));
  document.querySelectorAll("[data-dec-nope]").forEach((b) =>
    b.addEventListener("click", () => decide(b.dataset.decNope, "nope")));
  document.querySelectorAll("[data-dec-edit]").forEach((b) =>
    b.addEventListener("click", () => {
      const box = $(`#dec-edit-${b.dataset.decEdit}`);
      if (box) { box.style.display = box.style.display === "none" ? "" : "none"; $(`#dec-note-${b.dataset.decEdit}`)?.focus(); }
    }));
  document.querySelectorAll("[data-dec-editsave]").forEach((b) =>
    b.addEventListener("click", () => {
      const note = ($(`#dec-note-${b.dataset.decEditsave}`)?.value || "").trim();
      if (!note) return;
      decide(b.dataset.decEditsave, "edit", note);
    }));
  document.querySelectorAll("[data-dec-archive]").forEach((b) =>
    b.addEventListener("click", async () => {
      const { error } = await supa.from("decisions").update({ status: "archived" }).eq("id", b.dataset.decArchive);
      if (error) { alert(`Archive did not save: ${error.message}`); return; }
      rerenderKeepingPlace(renderDecisions);
    }));
  document.querySelectorAll("[data-dec-delete]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("Delete this decision? It will be removed from the board.")) return;
      const { error } = await supa.from("decisions").delete().eq("id", b.dataset.decDelete);
      if (error) { alert(`Delete did not work: ${error.message}`); return; }
      rerenderKeepingPlace(renderDecisions);
    }));

  // Swipe a decision card left to reveal Archive and Delete, same feel
  // as the Brother Talk message swipe. The swipe alone fires nothing.
  const closeSwipe = (el) => { el.style.transition = "transform 0.18s ease"; el.style.transform = ""; };
  document.querySelectorAll("#dec-list [data-dec-swipe]").forEach((el) => {
    const tray = el.parentElement.querySelector(".dec-actions");
    const width = tray ? tray.offsetWidth : 0;
    let startX = 0, startY = 0, dx = 0, active = false, decided = false, wasOpen = false;
    el.addEventListener("pointerdown", (e) => {
      startX = e.clientX; startY = e.clientY; dx = 0; active = true; decided = false;
      wasOpen = el.style.transform.startsWith("translateX(-");
      el.style.transition = "none";
      document.querySelectorAll("#dec-list [data-dec-swipe]").forEach((o) => { if (o !== el) closeSwipe(o); });
    });
    el.addEventListener("pointermove", (e) => {
      if (!active) return;
      const mx = e.clientX - startX, my = e.clientY - startY;
      if (!decided && Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { active = false; closeSwipe(el); return; }
      if (Math.abs(mx) > 6) decided = true;
      if (!decided) return;
      dx = Math.min(0, Math.max(-width, mx));
      el.style.transform = `translateX(${dx}px)`;
    });
    const end = () => {
      if (!active) return;
      active = false;
      el.style.transition = "transform 0.18s ease";
      if (wasOpen && dx === 0) { el.style.transform = ""; return; }
      el.style.transform = dx < -40 ? `translateX(${-width}px)` : "";
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  });
}

// ---------------------------------------------------------------------------
// Chat: Brother Talk inside the app, with card references
// ---------------------------------------------------------------------------
async function renderChat() {
  view().innerHTML = `
    <h2 class="section-title">Brother Talk</h2>
    <div id="ref-chip"></div>
    <div id="reply-chip"></div>
    <div id="msg-list"></div>
    <form id="msg-form" class="row">
      <label class="btn ghost msg-attach" for="msg-file" aria-label="Attach a photo, GIF, or file" title="Attach a photo, GIF, or file"><span class="msg-attach-plus">+</span></label>
      <input id="msg-file" type="file" class="hidden">
      <textarea id="msg-body" rows="2" placeholder="Message…"></textarea>
      <button class="primary" type="submit" id="msg-send">Send</button>
    </form>
    <p id="msg-file-status" class="muted" role="status"></p>
    <div id="react-picker" class="react-picker hidden">
      ${REACTION_EMOJIS.map((e) => `<button type="button" class="react-opt" data-emoji="${e}">${e}</button>`).join("")}
    </div>
    <div id="img-lightbox" class="img-lightbox hidden">
      <img id="img-lightbox-img" alt="Photo shared in Brother Talk, full size">
    </div>`;

  if (pendingCardRef) {
    $("#ref-chip").innerHTML = `
      <div class="card row between">
        <span>Talking about: <strong>${esc(pendingCardRef.label)}</strong></span>
        <button class="ghost small" id="ref-clear" type="button">Remove</button>
      </div>`;
    $("#ref-clear").addEventListener("click", () => { pendingCardRef = null; renderChat(); });
  }

  if (pendingReply) {
    $("#reply-chip").innerHTML = `
      <div class="card row between">
        <span>Replying to <strong>${esc(pendingReply.name)}</strong>: ${esc(pendingReply.snippet)}</span>
        <button class="ghost small" id="reply-clear" type="button">Remove</button>
      </div>`;
    $("#reply-clear").addEventListener("click", () => { pendingReply = null; renderChat(); });
  }

  const { data: msgs } = await supa
    .from("messages")
    .select("*, profiles(display_name)")
    .order("created_at", { ascending: true })
    .limit(200);
  const profs = await allProfiles();

  // Reactions (David, Dec 4, 2026): grouped per message, per emoji,
  // with counts and whether the signed-in user picked it.
  const { data: reactRows } = await supa
    .from("message_reactions")
    .select("message_id, user_id, emoji");
  const reactsByMsg = {};
  (reactRows || []).forEach((r) => {
    const byEmoji = reactsByMsg[r.message_id] || (reactsByMsg[r.message_id] = {});
    const slot = byEmoji[r.emoji] || (byEmoji[r.emoji] = { count: 0, mine: false });
    slot.count += 1;
    if (r.user_id === session.user.id) slot.mine = true;
  });

  // Attachments (David, Dec 6, 2026, pending-changes package; Batch 2
  // widened it from photos to files): Brother Talk can carry photos,
  // GIFs, and documents now. The messages table has no attachment
  // column, and adding one needs a dashboard SQL run, so the link
  // lives in the actions log instead: one row per attachment with
  // verb "chat_image" or "chat_file", card_type "message",
  // card_id = the message id, body = the storage path inside the
  // private clips bucket (chat/ prefix). The file itself uploads to
  // that bucket and renders here through a signed URL, batched like
  // the clip URLs. A message with an attachment and no words carries
  // the body "📷 Photo" or "📎 File", which is also exactly what its
  // push notification preview shows.
  const msgIds = (msgs || []).map((m) => m.id);
  const imgByMsg = {}; // message id -> storage path (images and GIFs)
  const fileByMsg = {}; // message id -> storage path (documents, other files)
  if (msgIds.length) {
    const { data: attRows } = await supa
      .from("actions")
      .select("verb, card_id, body")
      .in("verb", ["chat_image", "chat_file"])
      .eq("card_type", "message")
      .in("card_id", msgIds);
    (attRows || []).forEach((r) => {
      if (!r.body) return;
      if (r.verb === "chat_image") imgByMsg[r.card_id] = r.body;
      else fileByMsg[r.card_id] = r.body;
    });
  }
  const imgPaths = Object.values(imgByMsg);
  const imgUrls = {}; // storage path -> signed url
  if (imgPaths.length) {
    const { data: signed } = await supa.storage.from("clips").createSignedUrls(imgPaths, 3600);
    (signed || []).forEach((s) => { if (s.path && s.signedUrl) imgUrls[s.path] = s.signedUrl; });
  }
  const imgUrlFor = (m) => (imgByMsg[m.id] ? imgUrls[imgByMsg[m.id]] : null);
  const filePaths = Object.values(fileByMsg);
  const fileUrls = {}; // storage path -> signed url
  if (filePaths.length) {
    const { data: signed } = await supa.storage.from("clips").createSignedUrls(filePaths, 3600);
    (signed || []).forEach((s) => { if (s.path && s.signedUrl) fileUrls[s.path] = s.signedUrl; });
  }
  const fileUrlFor = (m) => (fileByMsg[m.id] ? fileUrls[fileByMsg[m.id]] : null);
  // A shared file's display name rides inside its storage path:
  // chat/<user>/<timestamp>-<random>-<original name>.
  const chatFileName = (path) => {
    const seg = String(path || "").split("/").pop() || "File";
    const parts = seg.split("-");
    return parts.length > 2 ? parts.slice(2).join("-") : seg;
  };

  // Resolve each message's card reference into a real label (what the card
  // actually is) so the chip in the thread says what it points at.
  const refLabels = {};
  const refTabs = { slot: "calendar", clip: "clips", decision: "decisions", update: "updates", outreach: "outreach", comment: "outreach", plan: "plan" };
  const idsByType = {};
  (msgs || []).forEach((m) => {
    if (m.card_type && m.card_id) {
      if (!idsByType[m.card_type]) idsByType[m.card_type] = new Set();
      idsByType[m.card_type].add(m.card_id);
    }
  });
  if (idsByType.slot) {
    const { data } = await supa.from("slots").select("id, slot_date, time_label, songs(title)").in("id", [...idsByType.slot]);
    (data || []).forEach((s) => {
      const d = new Date(s.slot_date + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
      refLabels[s.id] = `${d} · ${s.time_label || ""} · ${s.songs?.title || "Slot"}`;
    });
  }
  if (idsByType.clip) {
    const { data } = await supa.from("clips").select("id, title").in("id", [...idsByType.clip]);
    (data || []).forEach((c) => { refLabels[c.id] = c.title; });
  }
  if (idsByType.decision) {
    const { data } = await supa.from("decisions").select("id, title").in("id", [...idsByType.decision]);
    (data || []).forEach((d) => { refLabels[d.id] = d.title; });
  }
  if (idsByType.plan) {
    const { data } = await supa.from("actions").select("card_id, body, created_at")
      .eq("card_type", "plan").eq("verb", "plan_upsert")
      .in("card_id", [...idsByType.plan]).order("created_at", { ascending: false });
    for (const a of data || []) {
      if (refLabels[a.card_id]) continue;
      try {
        const b = JSON.parse(a.body || "{}");
        if (b && (b.title || b.song)) refLabels[a.card_id] = `Plan: ${b.title || b.song}`;
      } catch (err) { /* label stays generic */ }
    }
    idsByType.plan.forEach((id) => { if (!refLabels[id]) refLabels[id] = "Plan entry"; });
  }
  if (idsByType.update) {
    // App Updates are a static list in this file, not a table.
    idsByType.update.forEach((id) => {
      const u = APP_UPDATES.find((x) => x.id === id);
      if (u) refLabels[id] = `Update: ${u.title}`;
    });
  }
  if (idsByType.outreach) {
    const { data } = await supa.from("outreach_items").select("id, account_name, platform").in("id", [...idsByType.outreach]);
    (data || []).forEach((o) => { refLabels[o.id] = `Outreach: ${o.account_name} (${o.platform})`; });
  }
  if (idsByType.comment) {
    const { data } = await supa.from("community_comments").select("id, commenter, platform").in("id", [...idsByType.comment]);
    (data || []).forEach((o) => { refLabels[o.id] = `Comment: ${o.commenter} (${o.platform})`; });
  }

  const msgsById = {};
  (msgs || []).forEach((x) => { msgsById[x.id] = x; });

  $("#msg-list").innerHTML = msgs && msgs.length
    ? msgs.map((m) => {
      const mine = m.sender_id === session.user.id;
      const isMuse = m.sender_id === MUSE_ID;
      const quoted = m.card_type === "message" && m.card_id ? msgsById[m.card_id] : null;
      return `
      <div class="msg-row ${mine ? "mine" : "theirs"}">
        <div class="msg-actions">
          <button class="msg-act reply" type="button" data-act-reply="${m.id}">Reply</button>
          ${mine ? `<button class="msg-act del" type="button" data-act-del="${m.id}">Delete</button>` : ""}
        </div>
        <div class="msg ${mine ? "mine" : "theirs"}${isMuse ? " Muse" : ""}" id="msg-${m.id}" data-swipe="${m.id}">
          <span class="msg-head">${avatarHTML(actorNameFor(m.sender_id, m.profiles?.display_name, profs), avatarOf(profs, m.sender_id), "md")}<strong>${esc(actorNameFor(m.sender_id, m.profiles?.display_name, profs))}</strong></span>
          <span class="msg-time">${esc(fmtMsgTime(m.created_at))}</span>
          ${m.card_type === "message" ? (quoted
            ? `<button class="quote" type="button" data-quotejump="${quoted.id}"><strong>${esc(actorNameFor(quoted.sender_id, quoted.profiles?.display_name, profs))}</strong> · ${esc(quoted.body.slice(0, 80))}</button>`
            : `<div class="quote">Original message deleted</div>`) : ""}
          ${imgUrlFor(m) ? `<img class="msg-img" src="${esc(imgUrlFor(m))}" alt="Photo shared in Brother Talk" data-imgview="${esc(imgUrlFor(m))}">` : ""}
          ${fileUrlFor(m) ? `<a class="msg-file" href="${esc(fileUrlFor(m))}" target="_blank" rel="noopener">📎 <span>${esc(chatFileName(fileByMsg[m.id]))}</span></a>` : ""}
          ${(imgByMsg[m.id] && m.body === "📷 Photo") || (fileByMsg[m.id] && m.body === "📎 File") ? "" : `<div>${esc(m.body)}</div>`}
          ${m.card_type && m.card_type !== "message" ? (refLabels[m.card_id]
            ? `<button class="ref" type="button" data-refjump="${refTabs[m.card_type] || "home"}">Re: ${esc(refLabels[m.card_id])}</button>`
            : `<span class="ref">Re: ${esc(m.card_type)}</span>`) : ""}
          ${reactsByMsg[m.id] ? `<div class="reacts">${Object.entries(reactsByMsg[m.id]).map(([emoji, s]) =>
            `<button type="button" class="react-chip${s.mine ? " mine" : ""}" data-react="${m.id}|${emoji}">${emoji}<span>${s.count}</span></button>`).join("")}</div>` : ""}
        </div>
      </div>`;
    }).join("")
    : `<div class="empty">No messages yet. Say hello.</div>`;

  // Swipe a message left to reveal its actions (Reply on every message,
  // Delete on your own), like a regular chat app. Works with a mouse drag
  // too. Tapping the revealed button does the action; nothing fires from
  // the swipe alone, so the two options never get confused.
  const closeSwipe = (el) => { el.style.transition = "transform 0.18s ease"; el.style.transform = ""; el.parentElement?.classList.remove("swiping", "open"); };
  const deleteMessage = async (id) => {
    if (!confirm("Delete this message?")) return;
    // An attachment message also loses its link row and the stored
    // file, so nothing orphaned stays behind in the bucket.
    const attPath = imgByMsg[id] || fileByMsg[id];
    if (attPath) {
      await supa.from("actions").delete()
        .in("verb", ["chat_image", "chat_file"]).eq("card_type", "message").eq("card_id", id);
      await supa.storage.from("clips").remove([attPath]);
    }
    await supa.from("messages").delete().eq("id", id);
    renderChat();
  };
  document.querySelectorAll("#msg-list [data-act-del]").forEach((b) =>
    b.addEventListener("click", () => deleteMessage(b.dataset.actDel)));
  document.querySelectorAll("#msg-list [data-act-reply]").forEach((b) =>
    b.addEventListener("click", () => {
      const target = msgsById[b.dataset.actReply];
      if (!target) return;
      pendingReply = {
        id: target.id,
        name: actorNameFor(target.sender_id, target.profiles?.display_name, profs),
        snippet: target.body.slice(0, 80),
      };
      pendingCardRef = null;
      renderChat();
      $("#msg-body")?.focus();
    }));
  document.querySelectorAll("#msg-list [data-swipe]").forEach((el) => {
    const tray = el.parentElement.querySelector(".msg-actions");
    const width = tray ? tray.offsetWidth : 0;
    let startX = 0, startY = 0, dx = 0, active = false, decided = false, wasOpen = false;
    el.addEventListener("pointerdown", (e) => {
      startX = e.clientX; startY = e.clientY; dx = 0; active = true; decided = false;
      wasOpen = el.style.transform.startsWith("translateX(-");
      el.style.transition = "none";
      document.querySelectorAll("#msg-list [data-swipe]").forEach((o) => { if (o !== el) closeSwipe(o); });
    });
    el.addEventListener("pointermove", (e) => {
      if (!active) return;
      const mx = e.clientX - startX, my = e.clientY - startY;
      if (!decided && Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { active = false; closeSwipe(el); return; }
      if (Math.abs(mx) > 6) decided = true;
      if (!decided) return;
      el.parentElement?.classList.add("swiping");
      dx = Math.min(0, Math.max(-width, mx));
      el.style.transform = `translateX(${dx}px)`;
    });
    const end = () => {
      if (!active) return;
      active = false;
      el.style.transition = "transform 0.18s ease";
      el.parentElement?.classList.remove("swiping");
      if (wasOpen && dx === 0) { el.style.transform = ""; el.parentElement?.classList.remove("open"); return; }
      if (dx < -40) { el.style.transform = `translateX(${-width}px)`; el.parentElement?.classList.add("open"); }
      else { el.style.transform = ""; el.parentElement?.classList.remove("open"); }
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  });

  // Reactions: double-tap a bubble to open the picker and choose,
  // tap a chip to toggle yours (David, Dec 4, 2026, simplified later
  // that night: double-tap only, no press-and-hold).
  const toggleReaction = async (messageId, emoji) => {
    const mine = (reactRows || []).some((r) =>
      r.message_id === messageId && r.user_id === session.user.id && r.emoji === emoji);
    if (mine) {
      await supa.from("message_reactions").delete()
        .eq("message_id", messageId).eq("user_id", session.user.id).eq("emoji", emoji);
    } else {
      await supa.from("message_reactions").insert({
        message_id: messageId, user_id: session.user.id, emoji,
      });
    }
    const list = $("#msg-list");
    chatRestoreScroll = list ? list.scrollTop : null;
    renderChat();
  };
  document.querySelectorAll("#msg-list [data-react]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const [mid, emoji] = b.dataset.react.split("|");
      toggleReaction(mid, emoji);
    }));

  const picker = $("#react-picker");
  let pickerTarget = null;
  const openPicker = (messageId) => {
    pickerTarget = messageId;
    picker?.classList.remove("hidden");
  };
  const closePicker = () => { pickerTarget = null; picker?.classList.add("hidden"); };
  picker?.querySelectorAll("[data-emoji]").forEach((b) =>
    b.addEventListener("click", () => {
      const mid = pickerTarget;
      closePicker();
      if (mid) toggleReaction(mid, b.dataset.emoji);
    }));
  document.addEventListener("pointerdown", (e) => {
    if (pickerTarget && !e.target.closest?.("#react-picker") && !e.target.closest?.("[data-swipe]")) closePicker();
  });

  document.querySelectorAll("#msg-list [data-swipe]").forEach((el) => {
    const mid = el.dataset.swipe;
    let lastTapAt = 0, sx = 0, sy = 0, moved = false;
    el.addEventListener("pointerdown", (e) => {
      sx = e.clientX; sy = e.clientY; moved = false;
    });
    el.addEventListener("pointermove", (e) => {
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        moved = true;
      }
    });
    el.addEventListener("pointerup", () => {
      if (moved) { lastTapAt = 0; return; }
      const now = Date.now();
      if (now - lastTapAt < 320) { lastTapAt = 0; closeSwipe(el); openPicker(mid); }
      else lastTapAt = now;
    });
    el.addEventListener("pointercancel", () => { lastTapAt = 0; });
  });

  // Tap a chat photo to see it full size; tap the backdrop to close.
  const lightbox = $("#img-lightbox");
  document.querySelectorAll("#msg-list [data-imgview]").forEach((img) =>
    img.addEventListener("click", () => {
      const full = $("#img-lightbox-img");
      if (full) full.src = img.dataset.imgview;
      lightbox?.classList.remove("hidden");
    }));
  lightbox?.addEventListener("click", () => lightbox.classList.add("hidden"));

  // Sending: words, an attachment (photo/GIF or a file), or both.
  // Picking a file sends it right away (with whatever is typed as
  // its caption), so the flow stays one tap, like every other chat
  // app. An attachment-only message's placeholder body doubles as
  // its push preview: "📷 Photo" for images, "📎 File" for files.
  const sendChatMessage = async (body, attachment) => {
    // In-flight guard (Dec 15, 2026): a second submit while a send
    // is still resolving is dropped, never queued — this plus the
    // disabled Send button is what stops the double-posting.
    if (chatSendInFlight) return false;
    chatSendInFlight = true;
    try {
      const row = {
        sender_id: session.user.id,
        body: body || (attachment?.verb === "chat_file" ? "📎 File" : "📷 Photo"),
        card_type: pendingReply ? "message" : (pendingCardRef?.card_type ?? null),
        card_id: pendingReply ? pendingReply.id : (pendingCardRef?.card_id ?? null),
        client_key: chatDraftClientKey(),
      };
      let { data: inserted, error } = await supa.from("messages").insert(row).select("id").single();
      if (error && /client_key/.test(error.message || "")) {
        // The one-time migration that adds the column has not run
        // yet: send without the key rather than failing the message.
        const { client_key, ...rest } = row;
        ({ data: inserted, error } = await supa.from("messages").insert(rest).select("id").single());
      }
      if (error) {
        // Unique-key dedupe: this composed message already landed
        // (a retry after a lost response), so it counts as sent —
        // and there is still exactly one row of it.
        if (error.code === "23505") { chatDraftKey = null; return true; }
        return false;
      }
      if (!inserted) return false;
      if (attachment) {
        await logAction(attachment.verb, "message", inserted.id, attachment.path);
      }
      chatDraftKey = null; // the next composed message gets a fresh key
      return true;
    } finally {
      chatSendInFlight = false;
    }
  };
  $("#msg-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (chatSendInFlight) return;
    const body = $("#msg-body").value.trim();
    if (!body) return;
    const sendBtn = $("#msg-send");
    if (sendBtn) sendBtn.disabled = true;
    try {
      await sendChatMessage(body, null);
    } finally {
      if (sendBtn) sendBtn.disabled = false;
    }
    pendingCardRef = null;
    pendingReply = null;
    renderChat();
  });
  $("#msg-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const status = $("#msg-file-status");
    // Batch 2 (David, Dec 6, 2026): the plus button takes documents
    // too, not just photos — anything either brother wants to share
    // in the chat. Images and GIFs render inline; everything else
    // lands as a tappable file chip with its name on it.
    const isImage = file.type.startsWith("image/");
    if (file.size > 10 * 1024 * 1024) {
      if (status) status.textContent = "That file is too big. Keep it under about 10 MB.";
      return;
    }
    if (status) status.textContent = isImage ? "Sending photo…" : "Sending file…";
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let path;
    if (isImage) {
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
      path = `chat/${session.user.id}/${stamp}.${ext}`;
    } else {
      const safeName = (file.name || "file").replace(/[^\w.\-]+/g, "_");
      path = `chat/${session.user.id}/${stamp}-${safeName}`;
    }
    const { error: upErr } = await supa.storage.from("clips")
      .upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (upErr) {
      if (status) status.textContent = `${isImage ? "Photo" : "File"} did not send: ${upErr.message}`;
      return;
    }
    const caption = $("#msg-body")?.value.trim() || "";
    const ok = await sendChatMessage(caption, { verb: isImage ? "chat_image" : "chat_file", path });
    if (!ok) {
      await supa.storage.from("clips").remove([path]);
      if (status) status.textContent = `${isImage ? "Photo" : "File"} did not send. Try again.`;
      return;
    }
    pendingCardRef = null;
    pendingReply = null;
    renderChat();
  });

  // Land at the newest message, like every messaging app (David,
  // Dec 4, 2026): the chat screen opens at the bottom, by the input
  // box, and the message list scrolls on its own inside the fixed
  // screen (see main.chat-mode in styles.css).
  const list = $("#msg-list");
  if (list) requestAnimationFrame(() => {
    if (chatRestoreScroll !== null) {
      list.scrollTop = chatRestoreScroll;
      chatRestoreScroll = null;
    } else {
      list.scrollTop = list.scrollHeight;
    }
  });

  // Keep the thread live while it is open (Dec 15, 2026).
  startChatLive();
}

// ---------------------------------------------------------------------------
// Brother Talk live refresh (David, Dec 15, 2026): the chat used to
// need a manual refresh to show the other brother's messages. Now
// the open chat subscribes to realtime inserts on the messages
// table and re-renders when one arrives; a light poll every 15s
// runs alongside as the fallback for when the realtime channel is
// down (or the table is not in the realtime publication yet — the
// one-time SQL in supabase/messages-client-key-and-realtime.sql
// adds it). Leaving the Chat tab tears both down.
// ---------------------------------------------------------------------------
let chatChannel = null;
let chatPollTimer = null;
let chatLiveRendering = false;

async function refreshChatForNewMessage(newId) {
  if (currentTab !== "chat" || chatLiveRendering) return;
  if (newId && document.getElementById("msg-" + newId)) return; // already on screen
  const list = $("#msg-list");
  if (!list) return;
  // Reading back through history keeps your place; sitting at the
  // newest message follows the new one in, like every chat app.
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 160;
  chatLiveRendering = true;
  try {
    if (!nearBottom) chatRestoreScroll = list.scrollTop;
    await renderChat();
  } finally {
    chatLiveRendering = false;
  }
}

function startChatLive() {
  stopChatLive();
  try {
    chatChannel = supa.channel("brother-talk-live")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" },
        (payload) => { refreshChatForNewMessage(payload && payload.new && payload.new.id); })
      .subscribe();
  } catch (err) { chatChannel = null; /* the poll below still covers the chat */ }
  chatPollTimer = setInterval(async () => {
    if (currentTab !== "chat") { stopChatLive(); return; }
    try {
      const { data } = await supa.from("messages").select("id")
        .order("created_at", { ascending: false }).limit(1);
      const newest = data && data[0] && data[0].id;
      if (newest && !document.getElementById("msg-" + newest)) refreshChatForNewMessage(newest);
    } catch (err) { /* the next tick retries */ }
  }, 15000);
}

function stopChatLive() {
  if (chatChannel) {
    try { supa.removeChannel(chatChannel); } catch (err) { /* already gone */ }
    chatChannel = null;
  }
  if (chatPollTimer) { clearInterval(chatPollTimer); chatPollTimer = null; }
}

// ---------------------------------------------------------------------------
// Card state live refresh (Dec 15, 2026 fix package): when a card's
// state changes — either brother tapping, or Muse's runs writing —
// an open view of that card refreshes in place, so its buttons never
// show a stale state. Realtime channels on clips/actions do the
// fast path (once the tables are in the realtime publication); a
// 20-second poll over just the cards on screen is the fallback and
// always runs. Only cards actually on screen are refreshed, so a
// background change never yanks the whole view around.
// ---------------------------------------------------------------------------
let cardChannel = null;
let cardPollTimer = null;
let cardLiveStarted = false;
const cardActionSeen = {}; // clip id -> newest action time already reflected

function cardOnScreen(clipId) {
  return !!(document.getElementById("card-clip-" + clipId) ||
    document.querySelector(`[data-card-anchor="card-clip-${clipId}"]`));
}

function startCardLive() {
  if (cardLiveStarted || !supa) return;
  cardLiveStarted = true;
  try {
    cardChannel = supa.channel("ccc-card-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "clips" },
        (payload) => {
          const id = payload && payload.new && payload.new.id;
          if (id && cardOnScreen(id)) refreshCardForClip(id);
        })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "actions" },
        (payload) => {
          const row = payload && payload.new;
          if (row && row.card_type === "clip" && row.card_id && cardOnScreen(row.card_id)) {
            refreshCardForClip(row.card_id);
          }
        })
      .subscribe();
  } catch (err) { cardChannel = null; /* the poll below still covers the cards */ }
  cardPollTimer = setInterval(pollVisibleCards, 20000);
}

async function pollVisibleCards() {
  try {
    const ids = Object.keys(clipsCache).filter(cardOnScreen).slice(0, 40);
    if (!ids.length) return;
    const { data: clips } = await supa.from("clips").select("id, status, updated_at").in("id", ids);
    for (const row of clips || []) {
      const cached = clipsCache[row.id];
      if (cached && (cached.status !== row.status || cached.updated_at !== row.updated_at)) {
        refreshCardForClip(row.id);
      }
    }
    const { data: acts } = await supa.from("actions").select("card_id, created_at")
      .eq("card_type", "clip").in("card_id", ids)
      .order("created_at", { ascending: false }).limit(60);
    const newestByClip = {};
    for (const a of acts || []) if (!newestByClip[a.card_id]) newestByClip[a.card_id] = a.created_at;
    for (const [cid, ts] of Object.entries(newestByClip)) {
      if (cardActionSeen[cid] && ts > cardActionSeen[cid]) refreshCardForClip(cid);
      if (!cardActionSeen[cid] || ts > cardActionSeen[cid]) cardActionSeen[cid] = ts;
    }
  } catch (err) { /* the next tick retries */ }
}

// ---------------------------------------------------------------------------
// Web push notifications (More > Settings toggle)
// ---------------------------------------------------------------------------
// The toggle reflects this device only: on means notification
// permission is granted here, this browser holds a PushSubscription,
// and a matching row is stored in push_subscriptions for this profile.
// Turning it off deletes the row and unsubscribes this browser.
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window &&
    "Notification" in window;
}

async function currentPushSubscription() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function pushEnabledHere() {
  if (!pushSupported() || Notification.permission !== "granted") return false;
  const sub = await currentPushSubscription();
  if (!sub || !profile) return false;
  const { data } = await supa
    .from("push_subscriptions")
    .select("id")
    .eq("profile_id", profile.id)
    .eq("endpoint", sub.endpoint)
    .maybeSingle();
  return !!data;
}

async function enablePushHere(setStatus) {
  if (VAPID_PUBLIC_KEY.includes("PASTE_")) {
    setStatus("Notifications are not switched on yet. Muse still has to add the app's push key.");
    return false;
  }
  setStatus("Asking permission...");
  let permission = "denied";
  try {
    permission = await Notification.requestPermission();
  } catch (e) { /* fall through with denied */ }
  if (permission !== "granted") {
    setStatus("Permission was not granted, so this device stays off. You can try again anytime.");
    return false;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    const keys = sub.toJSON().keys || {};
    const { error } = await supa.from("push_subscriptions").upsert({
      profile_id: session.user.id,
      endpoint: sub.endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      user_agent: navigator.userAgent,
    }, { onConflict: "profile_id,endpoint" });
    if (error) {
      setStatus(`Something went wrong: ${error.message}`);
      return false;
    }
    return true;
  } catch (e) {
    setStatus("Something went wrong turning notifications on. Try again from the home screen app.");
    return false;
  }
}

async function disablePushHere(setStatus) {
  try {
    const sub = await currentPushSubscription();
    if (sub) {
      await supa.from("push_subscriptions")
        .delete()
        .eq("profile_id", session.user.id)
        .eq("endpoint", sub.endpoint);
      await sub.unsubscribe();
    }
    return true;
  } catch (e) {
    setStatus("Something went wrong turning notifications off. Try again in a moment.");
    return false;
  }
}

async function wireNotificationsToggle() {
  const toggle = $("#notif-toggle");
  const status = $("#notif-status");
  if (!toggle || !status) return;
  const setStatus = (t) => { status.textContent = t; };

  if (!pushSupported()) {
    toggle.disabled = true;
    const standalone = window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;
    setStatus(standalone
      ? "This browser cannot do push notifications."
      : "On iPhone, notifications work from the home screen app. Add the app to your Home Screen (Share, then Add to Home Screen), open it from there, and flip this switch.");
    return;
  }
  if (Notification.permission === "denied") {
    toggle.disabled = true;
    setStatus("Notifications are blocked for this app. Allow them in your phone or browser settings, then come back here.");
    return;
  }
  toggle.checked = await pushEnabledHere();
  setStatus(toggle.checked ? "On for this device." : "Off on this device.");
  toggle.addEventListener("change", async () => {
    toggle.disabled = true;
    if (toggle.checked) {
      const ok = await enablePushHere(setStatus);
      toggle.checked = ok;
      if (ok) setStatus("On for this device.");
    } else {
      const ok = await disablePushHere(setStatus);
      toggle.checked = !ok;
      if (ok) setStatus("Off on this device.");
    }
    toggle.disabled = false;
  });
}

// ---------------------------------------------------------------------------
// More: profile, theme, catalog count, settings, links out
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Planning (David, Dec 22, 2026): the Weekly Plan grew up. One shared
// planning space for David, Matthew, and Muse, organized Quarter ->
// Month -> Week -> Day, replacing the read-only week list. Entries are
// event-sourced in the actions table (card_type "plan", verbs plan_*),
// so no new table and no SQL: Muse's Q1 suggestions are seeded rows,
// either brother can approve, edit, accept, decline, duplicate, add,
// and comment, and the latest event per entry wins. Planning never
// posts, schedules, or seeds Deck cards by itself; an approved plan
// entry still becomes a real card through the normal concept-first
// flow when its week is seeded. The seed below is embedded as a
// fallback so the section renders even if the read fails; server
// state always merges over it.
// ---------------------------------------------------------------------------
// PLAN-PURE-BEGIN
// Self-contained planning logic (no app globals), lifted out by
// tests/run-tests.mjs and exercised directly, the CAL-PURE pattern.
function planPad2(n) { return String(n).padStart(2, "0"); }
function planShiftISO(iso, n) {
  const d = new Date(String(iso) + "T12:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${planPad2(d.getMonth() + 1)}-${planPad2(d.getDate())}`;
}
function planQuarterKey(iso) {
  const s = String(iso || "");
  const m = Number(s.slice(5, 7));
  if (!s || !m) return "";
  return `${s.slice(0, 4)}-Q${Math.floor((m - 1) / 3) + 1}`;
}
function planMonthKey(iso) { return String(iso || "").slice(0, 7); }
function planWeekStartISO(iso) {
  const d = new Date(String(iso) + "T12:00:00");
  return planShiftISO(iso, -d.getDay());
}
function planNormTitle(s) {
  return String(s || "").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
}
const PLAN_EDIT_RESET_FIELDS = ["song", "title", "date", "time", "format"];
// Fold seed entries + plan_* action rows into current entries.
// Latest plan_upsert per card_id wins. Approvals are per-actor latest
// approve/unapprove. An upsert that changes song/title/date/time/
// format resets the OTHER brothers' approvals (the editor keeps
// theirs): nobody stays approved on a plan they never saw. Archive
// hides; unarchive restores. Comments accumulate in order.
function planMergeEvents(seedEntries, events) {
  const byId = {};
  const order = [];
  const ensure = (id) => {
    if (!byId[id]) {
      byId[id] = { id, kind: "idea", level: "day", status: "proposed", title: "",
        song: "", album: "", date: "", time: "", format: "", why: "", hook: "",
        notes: "", theme: "", goal: "", approvals: {}, comments: [],
        archived: false, suggestedBy: null, lastEditor: null, lastEditAt: null };
      order.push(id);
    }
    return byId[id];
  };
  for (const s of seedEntries || []) {
    const e = ensure(s.id);
    Object.assign(e, s);
    e.approvals = {}; e.comments = []; e.archived = false;
    e.suggestedBy = s.suggestedBy || "Muse";
    e.lastEditor = e.suggestedBy;
  }
  const rows = [...(events || [])].sort((a, b) =>
    String(a.created_at || "").localeCompare(String(b.created_at || "")) ||
    String(a.id || "").localeCompare(String(b.id || "")));
  for (const row of rows) {
    if (!row || !row.card_id || !String(row.verb || "").startsWith("plan_")) continue;
    const e = ensure(row.card_id);
    let body = {};
    try { body = JSON.parse(row.body || "{}") || {}; } catch (err) { body = {}; }
    if (row.verb === "plan_upsert") {
      const changed = PLAN_EDIT_RESET_FIELDS.some((f) =>
        body[f] !== undefined && String(body[f] || "") !== String(e[f] || ""));
      const hadApprovals = Object.keys(e.approvals).length > 0;
      for (const k of ["kind", "level", "status", "title", "song", "album", "date",
        "time", "format", "why", "hook", "notes", "theme", "goal"]) {
        if (body[k] !== undefined) e[k] = body[k];
      }
      if (body.suggestedBy) e.suggestedBy = body.suggestedBy;
      if (!e.suggestedBy) e.suggestedBy = row.actor_id || null;
      if (changed && hadApprovals) {
        const mine = row.actor_id && e.approvals[row.actor_id];
        e.approvals = mine ? { [row.actor_id]: true } : {};
      }
      e.archived = false;
      e.lastEditor = row.actor_id || e.lastEditor;
      e.lastEditAt = row.created_at || e.lastEditAt;
    } else if (row.verb === "plan_approve") {
      if (row.actor_id) e.approvals[row.actor_id] = true;
    } else if (row.verb === "plan_unapprove") {
      if (row.actor_id) delete e.approvals[row.actor_id];
    } else if (row.verb === "plan_archive") {
      e.archived = true;
    } else if (row.verb === "plan_unarchive") {
      e.archived = false;
    } else if (row.verb === "plan_comment") {
      if (body.text) e.comments.push({ actor_id: row.actor_id || null, text: String(body.text), at: row.created_at || "" });
    }
  }
  return order.map((id) => byId[id]);
}
// Where an entry stands, in plain words. One brother's approval is
// enough (David, Dec 22, 2026, like clips): either David or Matthew
// approving makes it Approved, and the checkmarks still show who.
// A Muse suggestion nobody touched stays a suggestion.
function planEntryState(entry, brotherIds) {
  if (!entry || entry.archived) return "archived";
  const ids = brotherIds || [];
  const approvedBy = ids.filter((id) => entry.approvals && entry.approvals[id]);
  if (approvedBy.length) return "approved";
  if (entry.status === "suggestion") return "suggestion";
  return "proposed";
}
function planProgress(entries, brotherIds) {
  const live = (entries || []).filter((e) => e && !e.archived);
  const out = { total: live.length, approved: 0, suggestions: 0, proposed: 0 };
  for (const e of live) {
    const s = planEntryState(e, brotherIds);
    if (s === "approved") out.approved++;
    else if (s === "suggestion") out.suggestions++;
    else out.proposed++;
  }
  out.pct = out.total ? Math.round((out.approved / out.total) * 100) : 0;
  return out;
}
function planEntriesFor(entries, filter) {
  const f = filter || {};
  return (entries || []).filter((e) => {
    if (!e || e.archived || !e.date) return false;
    if (f.quarter && planQuarterKey(e.date) !== f.quarter) return false;
    if (f.month && planMonthKey(e.date) !== f.month) return false;
    if (f.weekStart && planWeekStartISO(e.date) !== f.weekStart) return false;
    if (f.day && e.date !== f.day) return false;
    if (f.level && e.level !== f.level) return false;
    if (f.kind && e.kind !== f.kind) return false;
    return true;
  }).sort(planEntrySort);
}
function planTimeMinutes(t) {
  const m = String(t || "").match(/(\d{1,2}):(\d{2})\s*([AP]M)/i);
  if (!m) return 9999;
  let h = Number(m[1]) % 12;
  if (/pm/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}
function planEntrySort(a, b) {
  return String(a.date).localeCompare(String(b.date)) ||
    planTimeMinutes(a.time) - planTimeMinutes(b.time) ||
    String(a.title).localeCompare(String(b.title));
}
// Catalog coverage: how many of the 35 unique published songs hold a
// January slot, and which are still missing (buried-first order is
// the catalog list's order, supplied by the caller).
function planCoverage(entries, catalog, monthKey) {
  const have = new Set();
  for (const e of entries || []) {
    if (!e || e.archived || e.kind !== "song" || !e.song) continue;
    if (monthKey && planMonthKey(e.date) !== monthKey) continue;
    have.add(planNormTitle(e.song));
  }
  const covered = (catalog || []).filter((t) => have.has(planNormTitle(t)));
  const missing = (catalog || []).filter((t) => !have.has(planNormTitle(t)));
  return { covered, missing, total: (catalog || []).length,
    pct: catalog && catalog.length ? Math.round((covered.length / catalog.length) * 100) : 0 };
}
// Verse horizon: the furthest seeded verse date from today, and how
// many days of cover that is. Under 7 days is the warning line from
// the Q1 plan's rolling 14-day rule.
function planVerseHorizon(verseDates, todayIso) {
  const future = [...new Set(verseDates || [])].filter((d) => d >= todayIso).sort();
  if (!future.length) return { through: null, days: 0, warn: true };
  const through = future[future.length - 1];
  const days = Math.round((new Date(through + "T12:00:00") - new Date(todayIso + "T12:00:00")) / 86400000) + 1;
  return { through, days, warn: days < 7 };
}
// PLAN-PURE-END

const PLAN_CATALOG_35 = [
  "Alpha Walk Last", "The Least Of These", "More for You, Son", "Impartial",
  "Reshuffle the Deck", "Drip, Drip, Drizzle", "Yes Men", "Fashion Is A Verb",
  "Puzzle Pieces", "Sunshine and Moonlight", "Bloodline", "Rock Beneath",
  "Rerouted", "Sure Thing", "Close to Kin", "Home Is Her Name", "Pop's Culture",
  "Luz Da Casa", "When We Meet In Heaven", "Tabula Rasa", "Private Pain",
  "In Key", "Run It Straight", "Still Frequency", "Curly Cord Conversations",
  "Did I Do That?", "Love Letter Signed", "I'm In The Boat Too", "Human Shield",
  "One Day Outta Seven", "Crater", "When God Was One of Us", "I Remember Why",
  "First Place", "Closer Than A Brother",
];
const PLAN_EXPERIMENTS = [
  ["E10", "Strongest line first 2 seconds"], ["E9", "Save/share call in caption"],
  ["E15", "Save/share end card"], ["E12", "Pinned personal question"],
  ["E13", "Intimate long-watch"], ["E16", "Long-watch structure"],
  ["E14", "Cross-post ready card, nightly"],
];
const PLAN_SEED = [{"id":"cf1e27b6-a319-58b5-bb8d-dc1e8d45df68","kind":"song","level":"day","status":"suggestion","title":"Alpha Walk Last","song":"Alpha Walk Last","album":"ALL IN","date":"2027-01-01","time":"7:30 AM","format":"Story: last-place humility, God-first order","why":"Most buried song in the catalog: 1 view, 3s play (Nov 25–27 reads); never retested","hook":"E10","notes":"","theme":"","goal":""},{"id":"bd9ca0d8-88e2-5dc1-a841-3af8ff5aabfa","kind":"song","level":"day","status":"suggestion","title":"Reshuffle the Deck","song":"Reshuffle the Deck","album":"ALL IN","date":"2027-01-01","time":"12:30 PM","format":"Intimate: anxiety surrendered, God reorders","why":"93 views Nov 22 but 1.45s avg view; reach without retention, needs a hook fix","hook":"E13","notes":"","theme":"","goal":""},{"id":"2eb628a7-5682-5770-9981-89aa6c913cbc","kind":"song","level":"day","status":"suggestion","title":"I'm In The Boat Too","song":"I'm In The Boat Too","album":"A.I.M.","date":"2027-01-01","time":"7:30 PM","format":"Scenery: storm, God in the boat","why":"Proven anchor: 91 views Dec 19, week's strongest; New Year trust theme","hook":"E9","notes":"","theme":"","goal":""},{"id":"54dd14e7-0527-52a5-9840-9068858b8238","kind":"song","level":"day","status":"suggestion","title":"The Least Of These","song":"The Least Of These","album":"The FAMILIAVERSE","date":"2027-01-02","time":"7:30 AM","format":"Story: Christ disguised in the passed-by","why":"1 TikTok view Nov 26 but 29.14s avg view, 33.3% watched full; strongest watch pattern, never retested","hook":"E16","notes":"","theme":"","goal":""},{"id":"7842dd3e-c208-5f06-bd8c-5a6274e006c9","kind":"song","level":"day","status":"suggestion","title":"Yes Men","song":"Yes Men","album":"A.I.M.","date":"2027-01-02","time":"12:30 PM","format":"Waveform lyric","why":"Only one real outing: 48 views, 3.3s avg (Dec 4–5 reads); no second angle since","hook":"E12","notes":"","theme":"","goal":""},{"id":"82450e9d-a3f3-57c2-bdc0-7030382dee0f","kind":"song","level":"day","status":"suggestion","title":"Human Shield","song":"Human Shield","album":"ALL IN","date":"2027-01-02","time":"7:30 PM","format":"Story: testimony as protection","why":"Won Dec 20 on comments (83 views); Dec 21 cross-post traveled on YouTube (27 views, 2 shares)","hook":"E15","notes":"","theme":"","goal":""},{"id":"b4c37e4b-32e4-5b7f-bbe9-d63e8c556868","kind":"song","level":"day","status":"suggestion","title":"More for You, Son","song":"More for You, Son","album":"The FAMILIAVERSE","date":"2027-01-03","time":"7:30 AM","format":"Intimate: father's blessing","why":"1 view Nov 27, then 62 views / 7.48s avg Dec 14; quiet riser, Sunday fit","hook":"E13","notes":"","theme":"","goal":""},{"id":"e9e8d240-af74-5bd2-8305-e1525c5f8e63","kind":"song","level":"day","status":"suggestion","title":"Drip, Drip, Drizzle","song":"Drip, Drip, Drizzle","album":"ALL IN","date":"2027-01-03","time":"12:30 PM","format":"Cover-art lyric, blessing pour","why":"Posted Nov 22 only (47 + 68 views, avg view under 2.4s); never returned","hook":"E10","notes":"","theme":"","goal":""},{"id":"b8b47ad2-cd51-5b41-9137-f8abade585aa","kind":"song","level":"day","status":"suggestion","title":"One Day Outta Seven","song":"One Day Outta Seven","album":"ALL IN","date":"2027-01-03","time":"7:30 PM","format":"Scenery: Sabbath rest","why":"Long-watch proof: 19.73s avg view Dec 19; Sunday evening rest slot","hook":"E16","notes":"","theme":"","goal":""},{"id":"4f0a227a-b4bb-51e7-97b0-30baf413fa06","kind":"song","level":"day","status":"suggestion","title":"Impartial","song":"Impartial","album":"A.I.M.","date":"2027-01-04","time":"7:30 AM","format":"Waveform lyric, same grace at the cross","why":"0 counted views Dec 1 (web post-now group); only song still at zero outside the backlog list. Song only; the Impartial serial stays parked","hook":"E12","notes":"","theme":"","goal":""},{"id":"e9da03c9-f4b7-5084-80cd-dc883f15c8ad","kind":"song","level":"day","status":"suggestion","title":"Fashion Is A Verb","song":"Fashion Is A Verb","album":"The FAMILIAVERSE","date":"2027-01-04","time":"12:30 PM","format":"Cover-art lyric","why":"2 views Nov 25; Dec 23 concept pending, so January is its first planned second look if Dec 23 does not carry it","hook":"E9","notes":"","theme":"","goal":""},{"id":"c144fb5e-51a3-5b7d-a3a2-ef876a683a3b","kind":"song","level":"day","status":"suggestion","title":"Crater","song":"Crater","album":"A.I.M.","date":"2027-01-04","time":"7:30 PM","format":"Scenery lyric","why":"Cross-platform top clip: 270 YouTube views (Dec 22 all-time); weak TikTok Dec 16 (30 views) needs a TikTok-native angle","hook":"E10","notes":"","theme":"","goal":""},{"id":"bfefbd7d-806e-5971-8254-5770170f5023","kind":"song","level":"day","status":"suggestion","title":"Puzzle Pieces","song":"Puzzle Pieces","album":"ALL IN","date":"2027-01-05","time":"7:30 AM","format":"Story: life arranged, not explained","why":"Nov 21 hero 34 views / 4.39s avg; Dec 17 fallback 43 views; never a planned concept-first return","hook":"E15","notes":"","theme":"","goal":""},{"id":"d3d51246-e1f4-559d-b1cd-29d988f16a7f","kind":"song","level":"day","status":"suggestion","title":"Sunshine and Moonlight","song":"Sunshine and Moonlight","album":"The FAMILIAVERSE","date":"2027-01-05","time":"12:30 PM","format":"Scenery lyric","why":"Original Dec 2 at 0 views; repost earned 77 at 24h (E8); one proper concept clip still owed","hook":"E12","notes":"","theme":"","goal":""},{"id":"74bae295-79d0-5e36-ab7f-a055254a8495","kind":"song","level":"day","status":"suggestion","title":"When God Was One of Us","song":"When God Was One of Us","album":"The FAMILIAVERSE","date":"2027-01-05","time":"7:30 PM","format":"Story: God with us, human and near","why":"253 YouTube views (Dec 22 all-time); Dec 18 cross-post never went out, so TikTok carries it fresh","hook":"E9","notes":"","theme":"","goal":""},{"id":"8e6c5e00-f681-53c3-bfbc-1d87969cff64","kind":"song","level":"day","status":"suggestion","title":"Bloodline","song":"Bloodline","album":"A.I.M.","date":"2027-01-06","time":"7:30 AM","format":"Story: family line, faith handed down","why":"Nov 29 original at 0; Dec 17 post 57 views; E8 remainder song, second look settles it","hook":"E10","notes":"","theme":"","goal":""},{"id":"0684829c-afe2-5e55-ae5d-981492a159c2","kind":"song","level":"day","status":"suggestion","title":"Rock Beneath","song":"Rock Beneath","album":"A.I.M.","date":"2027-01-06","time":"12:30 PM","format":"Scenery lyric, solid ground","why":"Nov 30 original at 0; Dec 14 fallback 69 views; E8 remainder, needs a unique clip not a fallback","hook":"E15","notes":"","theme":"","goal":""},{"id":"27fef616-996b-5dcd-bbcf-3048c77f9d9e","kind":"song","level":"day","status":"suggestion","title":"I Remember Why","song":"I Remember Why","album":"A.I.M.","date":"2027-01-06","time":"7:30 PM","format":"Intimate: remembering the why","why":"Instagram top reel: 137 views (Dec 22 all-time); test whether that travels on TikTok","hook":"E13","notes":"","theme":"","goal":""},{"id":"4629fd0a-e076-5e91-acd3-c943597df409","kind":"song","level":"day","status":"suggestion","title":"Rerouted","song":"Rerouted","album":"ALL IN","date":"2027-01-07","time":"7:30 AM","format":"Story: palace from prison, divine reversal","why":"Two Nov originals at/near 0; Dec 5 repost 91 views; E8 remainder, confirm with a concept build","hook":"E12","notes":"","theme":"","goal":""},{"id":"90cfef81-1fc8-5fd1-b1a1-029a84c7f26c","kind":"song","level":"day","status":"suggestion","title":"Sure Thing","song":"Sure Thing","album":"ALL IN","date":"2027-01-07","time":"12:30 PM","format":"Waveform lyric, covenant not chance","why":"Dec 2 original at 0; v02 repost 40 views at ~24h (E8); weakest repost, hook is the question","hook":"E10","notes":"","theme":"","goal":""},{"id":"e8b0dab1-24c9-5080-94e5-9e7ff04869a4","kind":"song","level":"day","status":"suggestion","title":"First Place","song":"First Place","album":"A.I.M.","date":"2027-01-07","time":"7:30 PM","format":"Scenery lyric","why":"Long-watch proof: 18.58s avg view Dec 15, 1 comment; repeat the structure, new section","hook":"E16","notes":"","theme":"","goal":""},{"id":"4a8277b6-1a48-5a53-adbb-6656b2693b4e","kind":"song","level":"day","status":"suggestion","title":"Close to Kin","song":"Close to Kin","album":"The FAMILIAVERSE","date":"2027-01-08","time":"7:30 AM","format":"Story: family table, prayer","why":"Nov 26 original at 0; Dec 5 post 90 views / 1 comment / 4.7s avg; Dec 22 evening slot also runs it, January tests a new angle","hook":"E9","notes":"","theme":"","goal":""},{"id":"ca059eca-e960-5537-95f1-1af56bd29a06","kind":"song","level":"day","status":"suggestion","title":"Home Is Her Name","song":"Home Is Her Name","album":"ALL IN","date":"2027-01-08","time":"12:30 PM","format":"Story: home as a person, foundation first","why":"Nov 27 original at 0; Dec 5 TikTok 106–108 views and 1 save; one of the only saves on record","hook":"E15","notes":"","theme":"","goal":""},{"id":"c8cc70b0-466c-5b6f-b231-ba13ea2b10f7","kind":"song","level":"day","status":"suggestion","title":"Pop's Culture","song":"Pop's Culture","album":"The FAMILIAVERSE","date":"2027-01-08","time":"7:30 PM","format":"Cover-art lyric, stillness over noise","why":"Nov 28 original at 0; Dec 20 fallback surged to 87–88 views; unique clip owed","hook":"E12","notes":"","theme":"","goal":""},{"id":"4a5def73-c61d-51cb-90da-57f9cf1ab875","kind":"song","level":"day","status":"suggestion","title":"Luz Da Casa","song":"Luz Da Casa","album":"The FAMILIAVERSE","date":"2027-01-09","time":"7:30 AM","format":"Scenery lyric, light of the house","why":"Nov 27 original at 0; Dec 19 post 68 views; Instagram surface conflict (grid 120 vs insights 11) still unresolved, TikTok read is clean","hook":"E10","notes":"","theme":"","goal":""},{"id":"76ab840a-34e5-512b-80da-8c5f20a11488","kind":"song","level":"day","status":"suggestion","title":"When We Meet In Heaven","song":"When We Meet In Heaven","album":"A.I.M.","date":"2027-01-09","time":"12:30 PM","format":"Scenery lyric, hope of reunion","why":"Nov 28 original at 0; Dec 20 fallback 58 views / 1 comment; Dec 24 slot also runs it, January is the concept-first test","hook":"E13","notes":"","theme":"","goal":""},{"id":"6aa284df-5d9f-5e51-9a25-fa2e554a4e7c","kind":"song","level":"day","status":"suggestion","title":"Closer Than A Brother","song":"Closer Than A Brother","album":"The FAMILIAVERSE","date":"2027-01-09","time":"7:30 PM","format":"Story: brothers in motion, games and loyalty","why":"83–84 views Dec 18, won that day on comments; Dec 19 cross-post never went out","hook":"E9","notes":"","theme":"","goal":""},{"id":"54e15055-a19e-5bfc-9020-c845c7c0c72f","kind":"song","level":"day","status":"suggestion","title":"Tabula Rasa","song":"Tabula Rasa","album":"The FAMILIAVERSE","date":"2027-01-10","time":"7:30 AM","format":"Story: the page made new","why":"Dec 1 original at 0; Dec 8 repost 101–102 views, best E8 result; Sunday renewal fit","hook":"E15","notes":"","theme":"","goal":""},{"id":"ae952f45-f478-5714-bf10-fac101680d74","kind":"song","level":"day","status":"suggestion","title":"Private Pain","song":"Private Pain","album":"ALL IN","date":"2027-01-10","time":"12:30 PM","format":"Intimate: endurance named, liberation","why":"Hand-post proof Nov 30–Dec 2 (44 views when scheduled posts sat at 0); Dec 18 post 63 views","hook":"E13","notes":"","theme":"","goal":""},{"id":"9ce020c3-ed41-5cb1-b0cf-5886b458a126","kind":"song","level":"day","status":"suggestion","title":"In Key","song":"In Key","album":"ALL IN","date":"2027-01-10","time":"7:30 PM","format":"Waveform lyric, grace sets the rhythm","why":"Only fully on-time three-leg cross-post of Dec 14–20 week; Nov 23 clip 76 views, then most-viewed","hook":"E12","notes":"","theme":"","goal":""},{"id":"5bd9450b-01f9-53bd-9a3a-0a2394bcbdd3","kind":"song","level":"day","status":"suggestion","title":"Run It Straight","song":"Run It Straight","album":"A.I.M.","date":"2027-01-11","time":"7:30 AM","format":"Scenery: empty track at dawn, eyes on Jesus","why":"Dec 21: 59 views, 3.21s avg; steady, no response yet","hook":"E10","notes":"","theme":"","goal":""},{"id":"c93e1f00-9a19-5c29-86a0-a8aee37b0dc8","kind":"song","level":"day","status":"suggestion","title":"Still Frequency","song":"Still Frequency","album":"A.I.M.","date":"2027-01-11","time":"12:30 PM","format":"Waveform lyric, quiet under the sound","why":"Dec 21 winner on likes tiebreak (59 views, 1 like); Dec 22 cross-post tests it off TikTok","hook":"E9","notes":"","theme":"","goal":""},{"id":"30949226-5a56-54a3-b72b-dba72824a563","kind":"song","level":"day","status":"suggestion","title":"Curly Cord Conversations","song":"Curly Cord Conversations","album":"The FAMILIAVERSE","date":"2027-01-11","time":"7:30 PM","format":"Story: 80s living room, family cord","why":"Realism bar clip; Dec 21: 54 views, 3.52s avg, day's best retention","hook":"E16","notes":"","theme":"","goal":""},{"id":"46257475-7115-5814-af32-a24b89df00b3","kind":"song","level":"day","status":"suggestion","title":"Did I Do That?","song":"Did I Do That?","album":"A.I.M.","date":"2027-01-12","time":"7:30 AM","format":"Cover-art lyric","why":"Dec 4: 47 views; Dec 18 post 63 views (AllTime key higher); mid-pack, needs a response test","hook":"E12","notes":"","theme":"","goal":""},{"id":"a094a87b-5cf2-5a37-9aae-d8506e47b58b","kind":"song","level":"day","status":"suggestion","title":"Love Letter Signed","song":"Love Letter Signed","album":"A.I.M.","date":"2027-01-12","time":"12:30 PM","format":"Intimate: \"I loved you first\"","why":"Dec 22 midday slot runs it; January tests whether intimate format lifts response (E13 candidate song from Dec 7–12 records)","hook":"E13","notes":"","theme":"","goal":""},{"id":"b8ca3731-babf-5a28-8f01-33d51eef498c","kind":"decision","level":"day","status":"suggestion","title":"Decision slot: variant test or best signal repeat","song":"","album":"","date":"2027-01-12","time":"7:30 PM","format":"Variant test if approved (Sure Thing Cinematic or Least of These Country), else repeat of the best Jan 1–4 signal","why":"Keeps variants out of the count until David/Matthew rule on them (section 5)","hook":"E15","notes":"Runs only after David and Matthew rule on the variants. Until then this slot is a question, not a song.","theme":"","goal":""},{"id":"96860865-f67b-5556-a443-c204e5aa4734","kind":"theme","level":"quarter","status":"suggestion","title":"Q4 2026 bridge: Christmas week","song":"","album":"","date":"2026-12-25","time":"","format":"","why":"Dec 21-22 the verse gate had no verse on file. Christmas week is where the rolling 14-day verse rule starts.","hook":"","notes":"","theme":"Finish the year clean: Dec 25-31 songs and verses picked ahead, gate never dry.","goal":"Bridge into January with no empty Deck days and verses seeded 14 days out."},{"id":"5df6a3fc-35a0-5fcf-8f94-aa607f00df81","kind":"theme","level":"quarter","status":"suggestion","title":"Q1 2027: second look, then double down","song":"","album":"","date":"2027-01-01","time":"","format":"","why":"Songs were picked week to week and recent winners repeated. Q1 replaces guessing with a catalog-wide test, then lets the numbers choose.","hook":"","notes":"","theme":"January gives every published song a fair concept-first test, buried first. February tiers on evidence. March narrows to a focus tier with series and community.","goal":"Earn saves and shares, not just views: Dec 14-21 had zero of both, and the win floor of 5 has never been met."},{"id":"8cb66e90-577c-577c-8a99-6bbc8d5b613d","kind":"theme","level":"month","status":"suggestion","title":"December bridge (Dec 25-31)","song":"","album":"","date":"2026-12-25","time":"","format":"","why":"Dec 24 is seeded. Dec 25 onward was empty when this plan was drafted.","hook":"","notes":"","theme":"Christmas week: verse catch-up plus buried-first song picks, delegated or named by David.","goal":"No empty days, verses seeded through Jan 1 and beyond."},{"id":"ef0fa36e-2e6c-53bd-987b-6f3e03913cfa","kind":"theme","level":"month","status":"suggestion","title":"January: catalog second look","song":"","album":"","date":"2027-01-01","time":"","format":"","why":"Many songs posted once in November at 0-1 views and never returned. January settles which songs can travel.","hook":"","notes":"","theme":"All 35 unique published songs get one proper concept-first clip Jan 1-12, buried first; Jan 13-31 fills by decision rules from January numbers.","goal":"Every song fairly tested with a tagged hook experiment; fallback-covered slots do not count as the fair test."},{"id":"a923e051-0b50-5213-a7de-a2eba74059ee","kind":"theme","level":"month","status":"suggestion","title":"February: double down or cut","song":"","album":"","date":"2027-02-01","time":"","format":"","why":"Repeating flat songs is what made December feel like a loop. February makes the catalog earn its slots.","hook":"","notes":"","theme":"Tier A songs get new hooks and angles; Tier B gets one more fair test; Tier C flat after two tests loses TikTok slots.","goal":"Spend slots only where January proved response: saves, shares, comments, watch time."},{"id":"4a950476-0ebb-5faf-896d-3edda7c0aa30","kind":"theme","level":"month","status":"suggestion","title":"March: focus tier, series, community","song":"","album":"","date":"2027-03-01","time":"","format":"","why":"A small focus tier goes deeper than 35 songs spread thin. Size is a David and Matthew decision.","hook":"","notes":"","theme":"Top focus-tier songs carry recurring series formats; community moves only on songs with proven response.","goal":"Turn proven songs into named weekly moments people come back for."},{"id":"1a9c1741-1676-533d-b135-3ab47f856cd8","kind":"theme","level":"week","status":"suggestion","title":"Christmas week: verses ahead, songs buried-first","song":"","album":"","date":"2026-12-27","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Verse catch-up Dec 25-Jan 1 plus bridge song picks. Exam morning Dec 29 carries Joshua 1:9.","goal":"Deck seeded before the gap is two days out, every day."},{"id":"dee5d3a1-5bf0-59cd-b838-4d53e3369d7c","kind":"theme","level":"week","status":"suggestion","title":"First pass week 1: buried songs lead","song":"","album":"","date":"2027-01-03","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Jan 3-9 first-pass songs, each day one buried, one mid, one proven anchor. Hook tests E9/E10/E12/E13/E15/E16 tagged per slot.","goal":"No day is all buried; every clip tests one variable."},{"id":"eb35b4f0-5c68-5437-a9e4-18a530e5fec2","kind":"theme","level":"week","status":"suggestion","title":"First pass closes, rules take over","song":"","album":"","date":"2027-01-10","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Jan 10-12 finish the 35; Jan 13-16 slots assigned Monday by signal repeats, second angles, experiments, story builds.","goal":"First repeat decisions come from January's own morning reads, not December habits."},{"id":"8376524b-fe88-598e-99f1-2e73ebc5621a","kind":"theme","level":"week","status":"suggestion","title":"Rule-filled week: repeats must be re-edits","song":"","album":"","date":"2027-01-17","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"7 signal repeats, 7 second angles, 4 experiment slots, 3 story/cinematic builds. No song repeats within 5 days unless it met the win floor.","goal":"A repeat is a new hook or section, never the identical clip."},{"id":"1bfc08ba-1909-55f6-b278-7c3b5c590c23","kind":"theme","level":"week","status":"suggestion","title":"Rule-filled week: experiment verdicts due","song":"","album":"","date":"2027-01-24","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"E9/E10/E12/E15 each need 3+ test posts and a day-7 verdict against CCC medians. Keep the winner, stop the loser.","goal":"Experiments end in verdicts, not vibes."},{"id":"00466318-a6d8-5785-9d62-0895150952c7","kind":"theme","level":"week","status":"suggestion","title":"Tiering week: February is chosen Feb 1","song":"","album":"","date":"2027-01-31","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Mon Feb 1 tiering review goes to David and Matthew before February slots seed. E11 closes by practice if January stayed clean.","goal":"February songs are picked by January evidence, in the open."},{"id":"02c1a3fe-c75a-5c9c-a73b-d181b6dbad92","kind":"theme","level":"week","status":"suggestion","title":"Tier A angles, Tier B last tests","song":"","album":"","date":"2027-02-07","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"12 Tier A slots with new hooks, 6 Tier B fair tests with the winning January format, 3 experiment/series tests.","goal":"Tier B passes and promotes, or drops Mar 1."},{"id":"4f466124-e24c-5792-a522-a54898bc32bb","kind":"theme","level":"week","status":"suggestion","title":"Double down on response","song":"","album":"","date":"2027-02-14","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Win-floor songs repeat within 72 hours while the signal is warm. Story/cinematic builds go to Tier A first.","goal":"Warm signal beats cold rotation."},{"id":"fd26bc8d-c35a-50c9-b29d-56cf59f379e9","kind":"theme","level":"week","status":"suggestion","title":"Focus tier takes shape","song":"","album":"","date":"2027-02-21","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Top Tier A songs by saves, shares, and comments start carrying series formats ahead of March.","goal":"March focus songs should already feel familiar by Mar 1."},{"id":"d68014ae-d791-54b1-970f-ab518219f663","kind":"theme","level":"week","status":"suggestion","title":"March review week","song":"","album":"","date":"2027-02-28","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Mar 1 tiering and focus-tier size confirmed with David and Matthew before March seeds.","goal":"No March slot is pre-filled by guessing."},{"id":"22b0633b-eb4c-5808-800a-3c0b04dc223e","kind":"theme","level":"week","status":"suggestion","title":"Series week 1: named moments","song":"","album":"","date":"2027-03-07","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"12 focus-tier series slots, 6 Tier A/B support, 3 community/series experiments.","goal":"Recurring formats give people a reason to return on a day, not just a song."},{"id":"e0da9f42-0cc7-5fa6-8dc4-08d9c68b4618","kind":"theme","level":"week","status":"suggestion","title":"Community on proven songs only","song":"","album":"","date":"2027-03-14","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Pinned-question threads and comment-to-DM lyric links ride focus-tier songs with proven response.","goal":"Community effort follows evidence, not hope."},{"id":"60fd863f-8a6e-5796-9118-8e79479a71f0","kind":"theme","level":"week","status":"suggestion","title":"Series deepen or retire","song":"","album":"","date":"2027-03-21","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Series formats that earn saves/shares get a second weekly moment; flat ones retire without drama.","goal":"March adjusts from its own numbers, same as January."},{"id":"4ba83b0d-d0a5-5b32-87f6-7573c9e20128","kind":"theme","level":"week","status":"suggestion","title":"Q1 review: what the quarter proved","song":"","album":"","date":"2027-03-28","time":"","format":"","why":"Weekly rule from the Q1 plan; songs fill in by the numbers, not by guessing ahead.","hook":"","notes":"","theme":"Quarter verdict: which songs, hooks, and formats earned Q2 slots; outreach pitches use focus-tier songs only, exact-message approval.","goal":"Q2 starts from proof, the way Q1 was built to end."},{"id":"57bebb36-a751-59d3-b8eb-6dbcfc6bf3d2","kind":"verse","level":"day","status":"suggestion","title":"Verse: John 1:14","song":"","album":"","date":"2026-12-25","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"Christmas Day: the Word became flesh.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"204312f0-ec9f-57e0-9e84-406ae3f54ba3","kind":"verse","level":"day","status":"suggestion","title":"Verse: Psalm 90:12","song":"","album":"","date":"2026-12-26","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"Number our days, the day after Christmas.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"58ee30d4-8266-5019-8703-1de5f38cbc3a","kind":"verse","level":"day","status":"suggestion","title":"Verse: Isaiah 40:31","song":"","album":"","date":"2026-12-27","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"Wait on the LORD, renewed strength for the week.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"cfcffcdf-a7fd-500b-9cc1-cb5397734d17","kind":"verse","level":"day","status":"suggestion","title":"Verse: Lamentations 3:22-23","song":"","album":"","date":"2026-12-28","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"Great is Thy faithfulness, new every morning.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"4ac8b7da-60f0-5b2c-9cfc-ef10daba23e2","kind":"verse","level":"day","status":"suggestion","title":"Verse: Joshua 1:9","song":"","album":"","date":"2026-12-29","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"Exam morning: be strong and courageous.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"2bae25a5-620f-5141-be28-8424a04fc5d5","kind":"verse","level":"day","status":"suggestion","title":"Verse: Psalm 103:2","song":"","album":"","date":"2026-12-30","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"Forget not all His benefits, year in review.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"96c5ed12-0720-5ffb-ba6f-5c195574b677","kind":"verse","level":"day","status":"suggestion","title":"Verse: Isaiah 43:19","song":"","album":"","date":"2026-12-31","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"New Year's Eve: see, I am doing a new thing.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"c7ed38c3-a718-5fa0-81c8-bd480096d042","kind":"verse","level":"day","status":"suggestion","title":"Verse: Numbers 6:24-26","song":"","album":"","date":"2027-01-01","time":"8:00 AM","format":"Verse gate + 8:00 AM verse story, same verse","why":"New Year blessing over the house.","hook":"","notes":"Suggestion only. Approving here does not seed the gate; Muse seeds approved verses ahead under the 14-day rule.","theme":"","goal":""},{"id":"315d4d09-2189-5d80-9ff3-f1d8213bae41","kind":"decision","level":"day","status":"suggestion","title":"Decision 1: approve the January first pass?","song":"","album":"","date":"2026-12-27","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"Songs, order, formats, and hook tests as tabled Jan 1-12. Everything else waits on this.","hook":"","notes":"Muse recommendation: approve as tabled; edits stay one tap away on every card.","theme":"","goal":""},{"id":"0c269241-88f2-5360-b76c-b04257189f64","kind":"decision","level":"day","status":"suggestion","title":"Decision 2: do the variants count?","song":"","album":"","date":"2027-01-12","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"Sure Thing (Cinematic) and The Least of These (Country Version): separate songs in rotation, or test slots only?","hook":"","notes":"Muse recommendation: test slots yes, catalog count no. Jan 12 runs one, the other gets a late-January experiment slot.","theme":"","goal":""},{"id":"be0b0aca-ba57-5cd8-9a7f-12ad43ac1643","kind":"decision","level":"day","status":"suggestion","title":"Decision 3: Tab 13 and the More for You, Son title","song":"","album":"","date":"2027-01-05","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"What is the Familiaverse Tab 13 entry, and is More for You, Son the exact published title?","hook":"","notes":"Until answered, Tab 13 stays out of rotation and the title is used as-is.","theme":"","goal":""},{"id":"c3609c1f-8b68-530a-928b-55e3c2eea379","kind":"decision","level":"day","status":"suggestion","title":"Decision 4: Impartial the song, Jan 4?","song":"","album":"","date":"2027-01-04","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"One Impartial song clip in the first pass; the serial stays parked either way.","hook":"","notes":"Muse recommendation: yes, the song is fair game; it is the only published song still at zero counted views.","theme":"","goal":""},{"id":"6ae6888c-3001-56ac-bebe-7d498102023d","kind":"decision","level":"day","status":"suggestion","title":"Decision 5: March focus tier size","song":"","album":"","date":"2027-03-01","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"Recommended 6 songs. Smaller means deeper series; larger means thinner.","hook":"","notes":"Decide Mar 1 with February numbers in hand.","theme":"","goal":""},{"id":"b675eb9c-ae47-5427-b742-52728701bcfa","kind":"decision","level":"day","status":"suggestion","title":"Decision 6: launch the 4:30 PM focus slot?","song":"","album":"","date":"2027-02-01","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"A fourth daily TikTok for one focus song all week, or keep 3 a day through Q1?","hook":"","notes":"Muse recommendation: decide Feb 1 with tier data, not now.","theme":"","goal":""},{"id":"ec9dfc41-6336-5493-a033-72677260e464","kind":"decision","level":"day","status":"suggestion","title":"Decision 7: close the E8 repost test?","song":"","album":"","date":"2027-01-20","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"January's second look supersedes the identical-clip repost conditions for Bloodline, Rock Beneath, and Rerouted.","hook":"","notes":"Muse recommendation: close E8 as superseded once their January clips count views.","theme":"","goal":""},{"id":"d2d2a1c3-f16d-5e33-8983-6a8d8cde97f9","kind":"decision","level":"day","status":"suggestion","title":"Decision 8: Dec 25-31 bridge picks","song":"","album":"","date":"2026-12-25","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"Approve the verse catch-up and name who picks Christmas week songs, or delegate picks buried-first.","hook":"","notes":"Dec 24 is seeded; Dec 25 onward needs this call.","theme":"","goal":""},{"id":"e6b5035c-0593-5ed8-a2fe-169153f5324b","kind":"decision","level":"day","status":"suggestion","title":"Decision 9: rescue-or-skip cross-post backlog","song":"","album":"","date":"2026-12-28","time":"","format":"Decision card: approve, edit, or archive here; talk it through in Brother Talk.","why":"Close to Kin, Love Letter Signed, First Place, When God, Closer Than A Brother cross-posts, plus the Boat Too YouTube leg. No duplicates without David's word.","hook":"","notes":"A decision before Jan 1 lets the cross-post path start January honest.","theme":"","goal":""}];

let planData = null; // { entries, profiles, songs, verseDates, signature }
let planNav = { level: "quarters", quarter: "2027-Q1", month: "2027-01",
  weekStart: null, day: null, filter: "all", editing: null, adding: false, commenting: null };
try {
  const saved = JSON.parse(sessionStorage.getItem("ccc-plan-nav") || "null");
  if (saved && saved.level) planNav = { ...planNav, ...saved, editing: null, adding: false, commenting: null };
} catch (e) { /* private mode: nav just will not persist */ }
let planLiveStarted = false;
let planPollTimer = null;

function planSaveNav() {
  try { sessionStorage.setItem("ccc-plan-nav", JSON.stringify(planNav)); } catch (e) { /* fine */ }
}
function planBrotherIds() {
  const profs = (planData && planData.profiles) || [];
  const ids = profs.filter((p) => p.display_name === "David" || p.display_name === "Matthew").map((p) => p.id);
  return ids.length ? ids : ["f59b86df-90b0-4395-89b9-9d5cd1738db6", "92105410-e4b4-409c-9b64-24d6a7c500c2"];
}
function planName(actorId) {
  if (!actorId) return "Muse";
  return actorNameFor(actorId, null, (planData && planData.profiles) || []);
}
async function loadPlanning() {
  const [acts, songsRes, versesRes, profiles] = await Promise.all([
    supa.from("actions").select("id, actor_id, verb, card_id, body, created_at")
      .eq("card_type", "plan").order("created_at", { ascending: true }).limit(2000),
    supa.from("songs").select("id, title, album, status").eq("status", "published").order("title"),
    supa.from("actions").select("body, created_at").eq("verb", "verse").eq("card_type", "verse")
      .order("created_at", { ascending: false }).limit(160),
    allProfiles(),
  ]);
  const verseDates = [];
  const verseByDate = {};
  for (const row of versesRes.data || []) {
    try {
      const v = JSON.parse(row.body || "{}");
      if (v && v.date && !verseByDate[v.date]) { verseByDate[v.date] = v; verseDates.push(v.date); }
    } catch (err) { /* a malformed verse row never blocks Planning */ }
  }
  const events = acts.data || [];
  planData = {
    entries: planMergeEvents(PLAN_SEED, events),
    profiles: profiles || [],
    songs: (songsRes.data || []).filter((s) => !/fresh fire|revealed life/i.test(s.album || "")),
    verseDates, verseByDate,
    signature: events.length + ":" + (events.length ? events[events.length - 1].id : "seed"),
    serverRows: events.length,
  };
  return planData;
}
async function planWrite(verb, entryId, bodyObj) {
  const { error } = await supa.from("actions").insert({
    actor_id: session.user.id, verb, card_type: "plan", card_id: entryId,
    body: bodyObj ? JSON.stringify(bodyObj) : null,
  });
  if (error) { alert(`That did not save: ${error.message}`); return false; }
  return true;
}
async function planRefresh(keepPlace) {
  const kp = keepPlace ? capturePlace() : null;
  await loadPlanning();
  paintPlanning();
  if (kp) restorePlace(kp);
}
function startPlanLive() {
  if (planLiveStarted || !supa) return;
  planLiveStarted = true;
  try {
    supa.channel("ccc-plan-live")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "actions" },
        (payload) => {
          const row = payload && payload.new;
          if (row && row.card_type === "plan" && currentTab === "plan" && !planNav.editing && !planNav.adding) {
            planRefresh(true);
          }
        })
      .subscribe();
  } catch (err) { /* the poll below still covers Planning */ }
  planPollTimer = setInterval(async () => {
    if (currentTab !== "plan" || planNav.editing || planNav.adding || planNav.commenting) return;
    try {
      const before = planData && planData.signature;
      const { data } = await supa.from("actions").select("id, created_at")
        .eq("card_type", "plan").order("created_at", { ascending: false }).limit(1);
      const sig = data && data.length ? data[0].id : null;
      if (sig && before && !before.endsWith(sig)) planRefresh(true);
    } catch (err) { /* the next tick retries */ }
  }, 20000);
}

function planProgressBar(p) {
  return `<div class="plan-progress" role="img" aria-label="${p.approved} of ${p.total} approved">
    <span style="width:${p.pct}%"></span></div>
    <div class="plan-progress-label">${p.approved}/${p.total} approved${p.suggestions ? ` · ${p.suggestions} Muse suggestions waiting` : ""}</div>`;
}
function planStatePill(entry) {
  const s = planEntryState(entry, planBrotherIds());
  const label = { approved: "Approved",
    suggestion: "Suggested by Muse", proposed: "Proposed", archived: "Archived" }[s];
  return `<span class="pill plan-pill-${s}">${label}</span>`;
}
function planApprovalChecks(entry) {
  const profs = (planData && planData.profiles) || [];
  return ["David", "Matthew"].map((name) => {
    const p = profs.find((x) => x.display_name === name);
    const on = p && entry.approvals && entry.approvals[p.id];
    return `<span class="plan-check ${on ? "on" : ""}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>${name}</span>`;
  }).join("");
}
function planEntryCard(entry) {
  const state = planEntryState(entry, planBrotherIds());
  const mine = entry.approvals && entry.approvals[session.user.id];
  const when = [entry.date ? fmtDayISO(entry.date) : "", entry.time].filter(Boolean).join(" · ");
  const meta = [entry.album, entry.format].filter(Boolean).join(" · ");
  const editing = planNav.editing === entry.id;
  const commenting = planNav.commenting === entry.id;
  return `
  <article class="card plan-entry plan-kind-${esc(entry.kind)}" id="card-plan-${entry.id}">
    <div class="row between">
      <h3>${esc(entry.title || entry.song || "Untitled idea")}</h3>
      ${talkButton("plan", entry.id, entry.title || entry.song || "Plan entry")}
    </div>
    <div class="plan-meta">${when ? `<span>${esc(when)}</span>` : ""}${meta ? `<span>${esc(meta)}</span>` : ""}${entry.hook ? `<span class="plan-hook">${esc(entry.hook)}</span>` : ""}</div>
    <div class="row plan-state-row">${planStatePill(entry)}<span class="plan-checks">${planApprovalChecks(entry)}</span></div>
    ${entry.theme ? `<div class="plan-why"><strong>Theme:</strong> ${esc(entry.theme)}</div>` : ""}
    ${entry.goal ? `<div class="plan-why"><strong>Goal:</strong> ${esc(entry.goal)}</div>` : ""}
    ${entry.why ? `<div class="plan-why"><strong>Why:</strong> ${esc(entry.why)}</div>` : ""}
    ${entry.notes ? `<div class="muted plan-notes">${esc(entry.notes)}</div>` : ""}
    <div class="muted plan-byline">${entry.suggestedBy ? `Suggested by ${esc(planName(entry.suggestedBy))}` : ""}${entry.lastEditor && entry.lastEditor !== entry.suggestedBy ? ` · last edited by ${esc(planName(entry.lastEditor))}` : ""}</div>
    ${entry.comments && entry.comments.length ? `<div class="plan-comments">${entry.comments.map((c) =>
      `<div class="plan-comment"><strong>${esc(planName(c.actor_id))}</strong> ${esc(c.text)}</div>`).join("")}</div>` : ""}
    ${editing ? planEntryForm(entry) : `
    <div class="row plan-actions">
      ${state === "suggestion" ? `<button class="primary small" data-plan-accept="${entry.id}">Accept suggestion</button>` : ""}
      <button class="${mine ? "ghost" : "primary"} small" data-plan-approve="${entry.id}">${mine ? "Approved by you — tap to undo" : "Approve"}</button>
      <button class="ghost small" data-plan-edit="${entry.id}">Edit</button>
      <button class="ghost small" data-plan-duplicate="${entry.id}">Duplicate</button>
      <button class="ghost small" data-plan-comment="${entry.id}">Comment</button>
      <button class="ghost small plan-decline" data-plan-archive="${entry.id}">${state === "suggestion" ? "Decline" : "Archive"}</button>
    </div>`}
    ${commenting ? `
    <div class="plan-comment-form">
      <textarea id="plan-comment-text" rows="2" placeholder="Say it plain, brother..."></textarea>
      <div class="row" style="margin-top:6px">
        <button class="primary small" data-plan-comment-save="${entry.id}">Post comment</button>
        <button class="ghost small" data-plan-comment-cancel="1">Cancel</button>
      </div>
    </div>` : ""}
  </article>`;
}
function planSongOptions(selected) {
  const songs = (planData && planData.songs) || [];
  const seen = new Set();
  const opts = [];
  for (const s of songs) {
    const key = planNormTitle(s.title);
    if (seen.has(key)) continue;
    seen.add(key);
    opts.push(`<option value="${esc(s.title)}" data-album="${esc(s.album || "")}"${planNormTitle(s.title) === planNormTitle(selected) ? " selected" : ""}>${esc(s.title)}${s.album ? ` — ${esc(s.album)}` : ""}</option>`);
  }
  return `<option value="">No song / free title</option>` + opts.join("");
}
function planEntryForm(entry) {
  const defaultDate = planNav.day || (planNav.level === "week" ? planNav.weekStart : null) ||
    (planNav.level === "month" ? planNav.month + "-01" : null) ||
    (planNav.level === "quarter" ? (planNav.quarter === "2026-Q4" ? "2026-12-25" : "2027-01-01") : null) ||
    todayISO();
  const e = entry || { title: "", song: "", album: "", date: defaultDate,
    time: "7:30 AM", format: "", why: "", hook: "", notes: "", kind: "idea", level: "day" };
  const id = entry ? entry.id : "new";
  return `
  <form class="plan-form" data-plan-form="${id}">
    <label>Title<input type="text" name="title" value="${esc(e.title || "")}" placeholder="What is this plan entry?"></label>
    <label>Song (published catalog)<select name="song">${planSongOptions(e.song)}</select></label>
    <div class="plan-form-grid">
      <label>Date<input type="date" name="date" value="${esc(e.date || "")}"></label>
      <label>Time<select name="time">${["7:30 AM", "12:30 PM", "7:30 PM", "8:00 AM", "1:30 PM", "6:00 PM", "8:00 PM", "8:15 PM", ""]
        .map((t) => `<option value="${t}"${t === e.time ? " selected" : ""}>${t || "No set time"}</option>`).join("")}</select></label>
    </div>
    <label>Format / angle<input type="text" name="format" value="${esc(e.format || "")}" placeholder="Story, Scenery, Waveform, Cover-art, Intimate, Navy..."></label>
    <label>Why (concise reasoning)<textarea name="why" rows="3" placeholder="Why this song, this day, this angle?">${esc(e.why || "")}</textarea></label>
    <div class="plan-form-grid">
      <label>Hook test<select name="hook"><option value="">None</option>${PLAN_EXPERIMENTS.map(([k]) =>
        `<option value="${k}"${k === e.hook ? " selected" : ""}>${k}</option>`).join("")}</select></label>
      <label>Kind<select name="kind">${["song", "idea", "theme", "verse", "decision"].map((k) =>
        `<option value="${k}"${k === e.kind ? " selected" : ""}>${k}</option>`).join("")}</select></label>
    </div>
    <label>Notes<textarea name="notes" rows="2">${esc(e.notes || "")}</textarea></label>
    <div class="row" style="margin-top:8px">
      <button class="primary small" type="submit">${entry ? "Save edit" : "Add to plan"}</button>
      <button class="ghost small" type="button" data-plan-form-cancel="1">Cancel</button>
    </div>
    ${entry ? `<div class="muted" style="margin-top:6px">Changing the song, date, time, or format resets the other brother's approval, so nobody stays approved on a plan they never saw.</div>` : ""}
  </form>`;
}
function planSummaryCard({ title, sub, theme, goal, progress, nav, tone }) {
  return `
  <button class="plan-summary plan-tone-${tone || "red"}" data-plan-nav="${esc(nav)}" type="button">
    <span class="plan-summary-title">${esc(title)}</span>
    ${sub ? `<span class="plan-summary-sub">${esc(sub)}</span>` : ""}
    ${theme ? `<span class="plan-summary-theme">${esc(theme)}</span>` : ""}
    ${goal ? `<span class="plan-summary-goal">${esc(goal)}</span>` : ""}
    ${progress ? planProgressBar(progress) : ""}
    <span class="plan-summary-arrow" aria-hidden="true">›</span>
  </button>`;
}
function planCrumbs() {
  const n = planNav;
  const parts = [`<button class="plan-crumb" data-plan-nav="quarters" type="button">Planning</button>`];
  if (n.level !== "quarters") parts.push(`<button class="plan-crumb" data-plan-nav="quarter:${n.quarter}" type="button">${esc(n.quarter.replace("-", " "))}</button>`);
  if (["week", "day"].includes(n.level) || n.level === "month") {
    if (n.month) parts.push(`<button class="plan-crumb" data-plan-nav="month:${n.month}" type="button">${esc(new Date(n.month + "-15T12:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" }))}</button>`);
  }
  if (["week", "day"].includes(n.level) && n.weekStart) {
    parts.push(`<button class="plan-crumb" data-plan-nav="week:${n.weekStart}" type="button">Week of ${esc(fmtDayISO(n.weekStart))}</button>`);
  }
  if (n.level === "day" && n.day) parts.push(`<span class="plan-crumb current">${esc(fmtDayISO(n.day))}</span>`);
  if (n.level === "inbox") parts.push(`<span class="plan-crumb current">Suggestions inbox</span>`);
  if (n.level === "decisions") parts.push(`<span class="plan-crumb current">Decision queue</span>`);
  if (n.level === "coverage") parts.push(`<span class="plan-crumb current">Catalog coverage</span>`);
  return `<nav class="plan-crumbs" aria-label="Planning breadcrumb">${parts.join('<span class="plan-crumb-sep">›</span>')}</nav>`;
}
function planFilterRow(entries) {
  const needs = entries.filter((e) => planEntryState(e, planBrotherIds()) !== "approved").length;
  return `<div class="row plan-filter-row">
    <button class="ghost small ${planNav.filter === "all" ? "plan-filter-on" : ""}" data-plan-filter="all" type="button">All (${entries.length})</button>
    <button class="ghost small ${planNav.filter === "needs" ? "plan-filter-on" : ""}" data-plan-filter="needs" type="button">Needs approval (${needs})</button>
    <button class="ghost small" data-plan-add="1" type="button">+ Add idea</button>
  </div>${planNav.adding ? `<div class="card plan-entry">${planEntryForm(null)}</div>` : ""}`;
}
function planFiltered(entries) {
  return planNav.filter === "needs"
    ? entries.filter((e) => planEntryState(e, planBrotherIds()) !== "approved")
    : entries;
}
function planEntryList(entries, emptyText) {
  const list = planFiltered(entries);
  return list.length ? list.map(planEntryCard).join("")
    : `<div class="empty">${esc(emptyText || "Nothing here yet. Add an idea and it lands for both brothers.")}</div>`;
}
function planMonthLabel(monthKey) {
  return new Date(monthKey + "-15T12:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" });
}
function planWeeksInMonth(monthKey) {
  const first = monthKey + "-01";
  const next = planShiftISO(first, 32).slice(0, 7) + "-01";
  const weeks = [];
  for (let w = planWeekStartISO(first); w < next; w = planShiftISO(w, 7)) weeks.push(w);
  return weeks;
}

function paintPlanning() {
  const root = document.getElementById("plan-root");
  if (!root || !planData) return;
  const entries = planData.entries.filter((e) => !e.archived);
  const brothers = planBrotherIds();
  const n = planNav;
  let html = planCrumbs();

  if (n.level === "quarters") {
    const today = todayISO();
    const horizon = planVerseHorizon(planData.verseDates, today);
    const coverage = planCoverage(entries, PLAN_CATALOG_35, "2027-01");
    const inbox = entries.filter((e) => planEntryState(e, brothers) === "suggestion");
    const decisions = entries.filter((e) => e.kind === "decision");
    const thisWeek = planWeekStartISO(today);
    html += `
    <p class="muted plan-intro">Quarters to days, planned together. Muse suggests with reasoning, either brother approves or edits, and nothing here posts or seeds the Deck by itself.</p>
    <div class="plan-shortcuts">
      <button class="plan-shortcut" data-plan-nav="week:${thisWeek}" type="button"><strong>This week</strong><span>Week of ${esc(fmtDayISO(thisWeek))}</span></button>
      <button class="plan-shortcut" data-plan-nav="inbox" type="button"><strong>Suggestions inbox</strong><span>${inbox.length} Muse suggestions waiting</span></button>
      <button class="plan-shortcut" data-plan-nav="decisions" type="button"><strong>Decision queue</strong><span>${decisions.length} open Q1 decisions</span></button>
      <button class="plan-shortcut" data-plan-nav="coverage" type="button"><strong>Catalog coverage</strong><span>${coverage.covered.length}/${coverage.total} songs hold a January slot</span></button>
    </div>
    <div class="card plan-verse-card ${horizon.warn ? "plan-warn" : ""}">
      <strong>Verse horizon:</strong> ${horizon.through
        ? `seeded through ${esc(fmtDayISO(horizon.through))} (${horizon.days} days of cover)`
        : "no future verses seeded"}${horizon.warn ? " — under the 7-day warning line. The 14-day rule needs seeding." : " — inside the 14-day rule."}
    </div>
    ${["2026-Q4", "2027-Q1"].map((q) => {
      const qEntries = planEntriesFor(entries, { quarter: q });
      const theme = qEntries.find((e) => e.level === "quarter");
      return planSummaryCard({
        title: q.replace("-", " ") + (q === "2026-Q4" ? " bridge" : ""),
        sub: q === "2026-Q4" ? "Christmas week into the new year" : "January second look · February tiers · March focus",
        theme: theme && theme.theme, goal: theme && theme.goal,
        progress: planProgress(qEntries.filter((e) => e.level === "day"), brothers),
        nav: "quarter:" + q, tone: q === "2026-Q4" ? "gold" : "red",
      });
    }).join("")}
    <div class="card plan-experiments">
      <h3>Experiments riding the plan</h3>
      <div class="row">${PLAN_EXPERIMENTS.map(([k, label]) => `<span class="plan-hook" title="${esc(label)}">${k} · ${esc(label)}</span>`).join("")}</div>
      <div class="muted" style="margin-top:6px">One variable per test slot, 3+ posts, day-7 verdict against CCC medians. Dec 14-21: zero saves, zero shares. That is the problem Q1 is built to fix.</div>
    </div>`;
  } else if (n.level === "quarter") {
    const months = n.quarter === "2026-Q4" ? ["2026-12"] : ["2027-01", "2027-02", "2027-03"];
    const qTheme = entries.find((e) => e.level === "quarter" && planQuarterKey(e.date) === n.quarter);
    html += `<h3 class="plan-level-title">${esc(n.quarter.replace("-", " "))}</h3>
      ${qTheme ? planEntryCard(qTheme) : ""}
      ${months.map((m, i) => {
        const mEntries = planEntriesFor(entries, { month: m });
        const theme = mEntries.find((e) => e.level === "month");
        return planSummaryCard({
          title: planMonthLabel(m), sub: theme ? theme.title : "",
          theme: theme && theme.theme, goal: theme && theme.goal,
          progress: planProgress(mEntries.filter((e) => e.level === "day"), brothers),
          nav: "month:" + m, tone: ["red", "violet", "teal", "gold"][i % 4],
        });
      }).join("")}`;
  } else if (n.level === "month") {
    const mEntries = planEntriesFor(entries, { month: n.month });
    const theme = mEntries.find((e) => e.level === "month");
    html += `<h3 class="plan-level-title">${esc(planMonthLabel(n.month))}</h3>
      ${theme ? planEntryCard(theme) : ""}
      ${planFilterRow(mEntries.filter((e) => e.level === "day"))}
      ${planWeeksInMonth(n.month).map((w, i) => {
        const wEntries = planEntriesFor(entries, { weekStart: w });
        const wTheme = wEntries.find((e) => e.level === "week");
        return planSummaryCard({
          title: `Week of ${fmtDayISO(w)}`,
          sub: wTheme ? wTheme.title : `${wEntries.filter((e) => e.level === "day").length} plan entries`,
          theme: wTheme && wTheme.theme, goal: wTheme && wTheme.goal,
          progress: planProgress(wEntries.filter((e) => e.level === "day"), brothers),
          nav: "week:" + w, tone: ["violet", "teal", "gold", "red"][i % 4],
        });
      }).join("")}`;
  } else if (n.level === "week") {
    const wEntries = planEntriesFor(entries, { weekStart: n.weekStart });
    const theme = wEntries.find((e) => e.level === "week");
    html += `<h3 class="plan-level-title">Week of ${esc(fmtDayISO(n.weekStart))}</h3>
      ${theme ? planEntryCard(theme) : ""}
      ${planFilterRow(wEntries.filter((e) => e.level === "day"))}
      ${Array.from({ length: 7 }, (_, i) => planShiftISO(n.weekStart, i)).map((day, i) => {
        const dEntries = planEntriesFor(entries, { day }).filter((e) => e.level === "day");
        const verse = planData.verseByDate[day];
        return planSummaryCard({
          title: fmtDayISO(day),
          sub: dEntries.length ? dEntries.map((e) => e.song || e.title).join(" · ") : "Nothing planned yet",
          theme: verse ? `Verse seeded: ${verse.ref}` : "",
          progress: dEntries.length ? planProgress(dEntries, brothers) : null,
          nav: "day:" + day, tone: ["gold", "red", "violet", "teal"][i % 4],
        });
      }).join("")}`;
  } else if (n.level === "day") {
    const dEntries = planEntriesFor(entries, { day: n.day }).filter((e) => e.level === "day");
    const verse = planData.verseByDate[n.day];
    const verseSuggestion = dEntries.find((e) => e.kind === "verse");
    html += `<h3 class="plan-level-title">${esc(fmtDayISO(n.day))}</h3>
      <div class="card plan-verse-card ${verse ? "" : "plan-warn"}"><strong>Verse of the day:</strong>
        ${verse ? `${esc(verse.ref)} — seeded, gate and 8:00 AM story match.`
          : verseSuggestion ? `not seeded yet. Muse suggests ${esc(verseSuggestion.title.replace(/^Verse:\s*/, ""))} below; approving it tells Muse to seed it ahead.`
          : "not seeded yet for this day."}</div>
      ${planFilterRow(dEntries)}
      ${planEntryList(dEntries, "No plan entries this day yet. Add an idea above.")}
      <h3 class="plan-level-title">On the Deck this day</h3>
      <div id="plan-deck"><div class="empty">Loading the day's cards...</div></div>`;
    root.innerHTML = html;
    paintPlanDeck(n.day);
    return;
  } else if (n.level === "inbox") {
    const inbox = entries.filter((e) => planEntryState(e, brothers) === "suggestion")
      .sort(planEntrySort);
    html += `<h3 class="plan-level-title">Suggestions inbox</h3>
      <p class="muted plan-intro">Every Muse suggestion still waiting on a brother, soonest first. Accept turns it into a proposal with your approval on it; Decline archives it.</p>
      ${planFilterRow(inbox)}
      ${planEntryList(inbox, "Inbox zero. Every suggestion has been touched by a brother.")}`;
  } else if (n.level === "decisions") {
    const decisions = entries.filter((e) => e.kind === "decision").sort(planEntrySort);
    html += `<h3 class="plan-level-title">Decision queue</h3>
      <p class="muted plan-intro">The open Q1 calls, in the order they unblock the plan. One at a time, brothers.</p>
      ${planFilterRow(decisions)}
      ${planEntryList(decisions, "No open decisions. The queue is clear.")}`;
  } else if (n.level === "coverage") {
    const coverage = planCoverage(entries, PLAN_CATALOG_35, "2027-01");
    html += `<h3 class="plan-level-title">Catalog coverage</h3>
      <div class="card plan-coverage">
        <div class="plan-coverage-num">${coverage.covered.length}<span>/${coverage.total}</span></div>
        <div>unique published songs hold a January slot</div>
        ${planProgressBar({ approved: coverage.covered.length, total: coverage.total, pct: coverage.pct, suggestions: 0 })}
        ${coverage.missing.length
          ? `<div class="plan-why"><strong>Still missing, buried first:</strong> ${coverage.missing.map(esc).join(", ")}</div>`
          : `<div class="plan-why"><strong>Full catalog covered.</strong> Every published song gets its January second look.</div>`}
        <div class="muted">Variants (Sure Thing Cinematic, Least of These Country) and Tab 13 stay out of the count until the brothers rule on them in the decision queue.</div>
      </div>
      ${planFilterRow(planEntriesFor(entries, { month: "2027-01", kind: "song" }))}
      ${planEntryList(planEntriesFor(entries, { month: "2027-01", kind: "song" }))}`;
  }
  root.innerHTML = html;
}
async function paintPlanDeck(day) {
  const el = document.getElementById("plan-deck");
  if (!el) return;
  try {
    const { data: slots } = await supa.from("slots").select("*, songs(title, album)")
      .eq("slot_date", day).order("scheduled_at", { ascending: true });
    const clipMap = await clipsBySlot(slots || []);
    if (currentTab !== "plan" || planNav.day !== day) return;
    const target = document.getElementById("plan-deck");
    if (!target) return;
    target.innerHTML = slots && slots.length ? slots.map((s) => {
      const c = clipMap[s.id];
      return `<div class="plan-row plan-deck-row" data-goto="calendar" data-goto-target="card-slot-${s.id}" role="button" tabindex="0">
        <span class="plan-time">${esc(s.time_label || "")}</span>
        <span class="plan-main"><strong>${esc(slotTitle(s, c))}</strong>
        <span class="muted">${s.songs?.album ? `${esc(s.songs.album)} · ` : ""}${esc(platformsLabel(s))} · ${esc(slotKindLabel(s))}</span></span>
        ${displayPill(c, s)}
      </div>`;
    }).join("") : `<div class="empty">No Deck cards seeded this day yet. Planning approvals come first; Muse seeds the week from them.</div>`;
  } catch (err) {
    const target = document.getElementById("plan-deck");
    if (target) target.innerHTML = `<div class="empty">The Deck read hit a snag. The plan above is still yours to edit.</div>`;
  }
}

async function renderPlan() {
  view().innerHTML = `<h2 class="section-title">Planning</h2><div id="plan-root">
    <div class="empty">Loading the plan...</div></div>`;
  startPlanLive();
  try {
    await loadPlanning();
  } catch (err) {
    planData = { entries: planMergeEvents(PLAN_SEED, []), profiles: [], songs: [],
      verseDates: [], verseByDate: {}, signature: "seed", serverRows: 0 };
  }
  if (currentTab === "plan") paintPlanning();
}

// Planning taps: one delegated handler, in-place repaints only.
document.addEventListener("click", async (e) => {
  if (currentTab !== "plan") return;
  const nav = e.target.closest("[data-plan-nav]");
  if (nav) {
    const [kind, value] = nav.dataset.planNav.split(/:(.+)/).filter(Boolean);
    planNav.editing = null; planNav.adding = false; planNav.commenting = null;
    if (kind === "quarters") planNav.level = "quarters";
    else if (kind === "quarter") { planNav.level = "quarter"; planNav.quarter = value; }
    else if (kind === "month") {
      planNav.level = "month"; planNav.month = value;
      planNav.quarter = planQuarterKey(value + "-15");
    } else if (kind === "week") {
      planNav.level = "week"; planNav.weekStart = value;
      planNav.month = planMonthKey(planShiftISO(value, 3));
      planNav.quarter = planQuarterKey(value);
    } else if (kind === "day") {
      planNav.level = "day"; planNav.day = value;
      planNav.weekStart = planWeekStartISO(value);
      planNav.month = planMonthKey(value);
      planNav.quarter = planQuarterKey(value);
    } else planNav.level = kind;
    planSaveNav();
    paintPlanning();
    window.scrollTo({ top: 0 });
    return;
  }
  const filter = e.target.closest("[data-plan-filter]");
  if (filter) { planNav.filter = filter.dataset.planFilter; planSaveNav(); paintPlanning(); return; }
  if (e.target.closest("[data-plan-add]")) {
    planNav.adding = !planNav.adding; planNav.editing = null; paintPlanning(); return;
  }
  if (e.target.closest("[data-plan-form-cancel]")) {
    planNav.adding = false; planNav.editing = null; paintPlanning(); return;
  }
  if (e.target.closest("[data-plan-comment-cancel]")) {
    planNav.commenting = null; paintPlanning(); return;
  }
  const entryOf = (id) => planData && planData.entries.find((x) => x.id === id);
  const approve = e.target.closest("[data-plan-approve]");
  if (approve) {
    const entry = entryOf(approve.dataset.planApprove);
    if (!entry) return;
    const mine = entry.approvals && entry.approvals[session.user.id];
    if (await planWrite(mine ? "plan_unapprove" : "plan_approve", entry.id, null)) planRefresh(true);
    return;
  }
  const accept = e.target.closest("[data-plan-accept]");
  if (accept) {
    const entry = entryOf(accept.dataset.planAccept);
    if (!entry) return;
    const { approvals, comments, archived, suggestedBy, lastEditor, lastEditAt, ...fields } = entry;
    if (await planWrite("plan_upsert", entry.id, { ...fields, status: "proposed" }) &&
        await planWrite("plan_approve", entry.id, null)) planRefresh(true);
    return;
  }
  const edit = e.target.closest("[data-plan-edit]");
  if (edit) { planNav.editing = edit.dataset.planEdit; planNav.adding = false; paintPlanning();
    document.getElementById("card-plan-" + planNav.editing)?.scrollIntoView({ block: "center" }); return; }
  const dup = e.target.closest("[data-plan-duplicate]");
  if (dup) {
    const entry = entryOf(dup.dataset.planDuplicate);
    if (!entry) return;
    const { approvals, comments, archived, suggestedBy, lastEditor, lastEditAt, id, ...fields } = entry;
    const newId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : "plan-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    if (await planWrite("plan_upsert", newId,
      { ...fields, title: (fields.title || fields.song || "Idea") + " (copy)", status: "proposed" })) {
      planRefresh(true);
    }
    return;
  }
  const archive = e.target.closest("[data-plan-archive]");
  if (archive) {
    const entry = entryOf(archive.dataset.planArchive);
    if (!entry) return;
    if (!confirm(`Archive "${entry.title || entry.song}"? It leaves the plan for both brothers.`)) return;
    if (await planWrite("plan_archive", entry.id, null)) planRefresh(true);
    return;
  }
  const comment = e.target.closest("[data-plan-comment]");
  if (comment) { planNav.commenting = comment.dataset.planComment; paintPlanning();
    document.getElementById("plan-comment-text")?.focus(); return; }
  const commentSave = e.target.closest("[data-plan-comment-save]");
  if (commentSave) {
    const text = (document.getElementById("plan-comment-text")?.value || "").trim();
    if (!text) return;
    planNav.commenting = null;
    if (await planWrite("plan_comment", commentSave.dataset.planCommentSave, { text })) planRefresh(true);
    return;
  }
});
document.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-plan-form]");
  if (!form || currentTab !== "plan") return;
  e.preventDefault();
  const fd = new FormData(form);
  const song = String(fd.get("song") || "");
  const songRow = ((planData && planData.songs) || []).find((s) => planNormTitle(s.title) === planNormTitle(song));
  const fields = {
    title: String(fd.get("title") || "").trim() || song || "Untitled idea",
    song, album: songRow ? songRow.album || "" : "",
    date: String(fd.get("date") || ""), time: String(fd.get("time") || ""),
    format: String(fd.get("format") || "").trim(), why: String(fd.get("why") || "").trim(),
    hook: String(fd.get("hook") || ""), kind: String(fd.get("kind") || "idea"),
    notes: String(fd.get("notes") || "").trim(), level: "day",
  };
  if (!fields.date) { alert("Give it a date so it lands in the right week."); return; }
  const id = form.dataset.planForm;
  if (id === "new") {
    const newId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : "plan-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    planNav.adding = false;
    if (await planWrite("plan_upsert", newId, { ...fields, status: "proposed" })) planRefresh(true);
  } else {
    const entry = planData.entries.find((x) => x.id === id);
    planNav.editing = null;
    if (await planWrite("plan_upsert", id,
      { ...fields, level: entry ? entry.level : "day",
        status: entry && entry.status === "suggestion" ? "proposed" : (entry ? entry.status : "proposed"),
        theme: entry ? entry.theme : "", goal: entry ? entry.goal : "" })) planRefresh(true);
  }
});


// App Updates (reached from More, under Archived decisions): a plain
// log of what changed in the app, newest first, so both brothers can
// see the features as they land (David, Dec 2, 2026). Only important
// changes get an entry: new functionality, fixes that change how
// something works, anything David or Matthew need to know or do.
// Pure cosmetic cleanups do NOT get an entry (David, Dec 2, 2026).

function renderUpdates() {
  view().innerHTML = `<h2 class="section-title">App Updates</h2>` +
    APP_UPDATES.map((u) => `
      <div class="card">
        <div class="row between">
          <div class="muted">${esc(u.date)}</div>
          ${talkButton("update", u.id, u.title)}
        </div>
        <h3>${esc(u.title)}</h3>
        <div>${esc(u.body)}</div>
      </div>`).join("");
}

// Archived decisions (reached from More, under Weekly Plan): where
// decisions go when a brother swipes Archive on the Decisions tab.
// They stay here until someone restores one to the board or deletes it.
async function renderArchived() {
  view().innerHTML = `<h2 class="section-title">Archived decisions</h2><div id="arch-list"></div>`;
  const { data: archived } = await supa
    .from("decisions")
    .select("*")
    .eq("status", "archived")
    .order("created_at", { ascending: false });

  $("#arch-list").innerHTML = archived && archived.length
    ? archived.map((d) => `
      <div class="card archived-card">
        <div class="row between">
          <h3>${esc(d.title)}</h3>${talkButton("decision", d.id, d.title)}
        </div>
        ${d.body ? `<div>${esc(d.body).replace(/\n/g, "<br>")}</div>` : ""}
        <div class="row" style="margin-top:8px">
          <button class="ghost" data-arch-restore="${d.id}">Restore</button>
          <button class="ghost" data-arch-delete="${d.id}">Delete</button>
        </div>
      </div>`).join("")
    : `<div class="empty">Nothing archived yet. Swipe a decision card and tap Archive, and it lands here.</div>`;

  document.querySelectorAll("[data-arch-restore]").forEach((b) =>
    b.addEventListener("click", async () => {
      const { error } = await supa.from("decisions").update({ status: "pending", decided_by: null, decided_at: null }).eq("id", b.dataset.archRestore);
      if (error) { alert(`Restore did not save: ${error.message}`); return; }
      rerenderKeepingPlace(renderArchived);
    }));
  document.querySelectorAll("[data-arch-delete]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("Delete this decision? It will be removed from the board.")) return;
      const { error } = await supa.from("decisions").delete().eq("id", b.dataset.archDelete);
      if (error) { alert(`Delete did not work: ${error.message}`); return; }
      rerenderKeepingPlace(renderArchived);
    }));
}

// Wall of Fame (reached from More; David, Dec 6, 2026, pending-changes
// package): the highlights wall for CCC content, the records worth
// keeping. Everything on it is computed from the stored rows the
// analytics and community runs already write (live_numbers Post/Day
// rows, community_comments) — nothing is invented, and a category
// with no data behind it simply does not get a card.
async function renderFame() {
  view().innerHTML = `<h2 class="section-title">Wall of Fame</h2>
    <div class="empty">Loading the wall...</div>`;
  const { data: numbers } = await supa.from("live_numbers").select("*");
  const { data: comments } = await supa
    .from("community_comments")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(100);
  // Batch 2 (David, Dec 6, 2026): the wall gets more graphics — each
  // entry also shows the actual posted clip, tappable to watch it
  // again right there. The posted clips are indexed by title and
  // signed in one batch up front; a record whose clip is not in app
  // storage simply stays text, never a faked video.
  const clipIndex = await postedClipIndex();
  await signClipMedia(clipIndex.clips);
  // Which day each post belongs to, from the posted clips' slot
  // dates (the source Analytics trusts), for the biggest-day card.
  const dayByNorm = {};
  for (const c of clipIndex.clips) {
    const day = c.slots?.slot_date;
    if (!day) continue;
    for (const key of [c.songs?.title, c.title]) {
      const k = normClipTitle(key);
      if (k && !dayByNorm[k]) dayByNorm[k] = day;
    }
  }
  const dayForPost = (title) => dayByNorm[normClipTitle(title)] || null;

  // Per-post records from the permanent all-time record (Batch 6,
  // Dec 7, 2026): the same merged Post + AllTime set Home's Top
  // Clips reads, so the wall keeps records the newest-6 rotation
  // has already deleted.
  const posts = collectPostRecords(numbers);
  const num = (m, k) => Number(m[k]) || 0;

  const cards = [];
  const fameCard = (label, inner, media) => `
    <div class="card fame-card">
      <div class="muted">${esc(label)}</div>
      ${inner}
      ${media || ""}
    </div>`;

  // Most-viewed post ever, from the stored post rows.
  const byViews = posts.filter((p) => p.metrics["Views"] !== undefined)
    .sort((a, b) => num(b.metrics, "Views") - num(a.metrics, "Views"));
  if (byViews.length) {
    const p = byViews[0];
    cards.push(fameCard("Most-viewed post ever", `
      <h3>${esc(p.title)}</h3>
      <div class="row" style="align-items:baseline;gap:8px">
        <span class="ana-dot" style="background:${ANA_COLORS[p.platform] || "var(--muted)"}"></span>
        <span>${esc(p.platform)}</span>
        <span class="value">${num(p.metrics, "Views").toLocaleString()} views</span>
      </div>`, fameMedia(clipForPostTitle(clipIndex, p.title))));
  }

  // Most saves + shares: the post people kept, not just watched.
  const byKept = posts
    .map((p) => ({ p, kept: anaPrimary(p.metrics) }))
    .filter((x) => x.kept > 0)
    .sort((a, b) => b.kept - a.kept);
  if (byKept.length) {
    const { p, kept } = byKept[0];
    cards.push(fameCard("Most saved and shared", `
      <h3>${esc(p.title)}</h3>
      <div class="row" style="align-items:baseline;gap:8px">
        <span class="ana-dot" style="background:${ANA_COLORS[p.platform] || "var(--muted)"}"></span>
        <span>${esc(p.platform)}</span>
        <span class="value">${kept.toLocaleString()} saves + shares</span>
      </div>
      <div class="muted">${num(p.metrics, "Saves").toLocaleString()} saves · ${num(p.metrics, "Shares").toLocaleString()} shares</div>`, fameMedia(clipForPostTitle(clipIndex, p.title))));
  }

  // Milestone: the first save ever recorded. Only claimed when
  // exactly one stored post carries a Saves count, so the record
  // itself says it was the first; otherwise the data cannot prove
  // order and no milestone card is shown.
  const withSaves = posts.filter((p) => num(p.metrics, "Saves") > 0);
  if (withSaves.length === 1) {
    const p = withSaves[0];
    cards.push(fameCard("Milestone · First save", `
      <h3>${esc(p.title)}</h3>
      <div class="row" style="align-items:baseline;gap:8px">
        <span class="ana-dot" style="background:${ANA_COLORS[p.platform] || "var(--muted)"}"></span>
        <span>${esc(p.platform)}</span>
        <span class="value">${num(p.metrics, "Saves").toLocaleString()} save</span>
      </div>
      <div class="muted">The first time somebody saved a CCC post to come back to.</div>`, fameMedia(clipForPostTitle(clipIndex, p.title))));
  }

  // Biggest single day, from the Day rows: overall and per platform.
  const dayRows = [];
  (numbers || []).forEach((n) => {
    if (n.metric !== "Views") return;
    const m = String(n.platform || "").match(/^Day · (\d{4}-\d{2}-\d{2}) · (.+)$/);
    if (m && ANA_PLATFORMS.includes(m[2])) dayRows.push({ iso: m[1], platform: m[2], views: Number(n.value) || 0 });
  });
  if (dayRows.length) {
    const dayTotals = {};
    dayRows.forEach((r) => { dayTotals[r.iso] = (dayTotals[r.iso] || 0) + r.views; });
    const bestDay = Object.entries(dayTotals).sort((a, b) => b[1] - a[1])[0];
    const perPlatform = ANA_PLATFORMS
      .map((p) => ({ p, best: dayRows.filter((r) => r.platform === p).sort((a, b) => b.views - a.views)[0] }))
      .filter((x) => x.best);
    // The day's own top post plays under the day card when its clip
    // is in app storage; a day with no stored clip stays text-only.
    const dayTop = posts
      .filter((p) => dayForPost(p.title) === bestDay[0] && p.metrics["Views"] !== undefined)
      .sort((a, b) => num(b.metrics, "Views") - num(a.metrics, "Views"))
      .map((p) => clipForPostTitle(clipIndex, p.title))
      .find((c) => c && c._signedUrl) || null;
    cards.push(fameCard("Biggest day ever", `
      <h3>${esc(fmtDayISO(bestDay[0]))}</h3>
      <div class="value">${bestDay[1].toLocaleString()} views across every platform</div>
      ${perPlatform.map((x) => `
        <div class="row" style="align-items:baseline;gap:8px;margin-top:4px">
          <span class="ana-dot" style="background:${ANA_COLORS[x.p]}"></span>
          <span>${esc(x.p)}</span>
          <span class="value">${x.best.views.toLocaleString()}</span>
          <span class="muted">${esc(fmtDayISO(x.best.iso))}</span>
        </div>`).join("")}`, fameMedia(dayTop)));
  }

  // Fan love: genuine comments from viewers. No invented "best
  // comment ever" superlative — the wall shows the words themselves,
  // worded comments first, newest first among those.
  const fanLove = (comments || [])
    .filter((c) => c.status !== "held" && c.status !== "ignored" && String(c.comment_text || "").trim())
    .sort((a, b) => {
      const words = (c) => String(c.comment_text).replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean).length;
      return words(b) - words(a) || String(b.created_at).localeCompare(String(a.created_at));
    })
    .slice(0, 5);
  if (fanLove.length) {
    cards.push(fameCard("Fan love · Comments that landed", fanLove.map((c) => {
      // When the comment names its post and that clip is in storage,
      // its thumbnail sits beside the words (Batch 2: more graphics
      // on the wall). No match, no picture — never a guessed one.
      const fc = c.post_label ? clipForPostTitle(clipIndex, c.post_label) : null;
      const thumb = fc && fc._thumbUrl
        ? `<img class="fame-thumb" src="${fc._thumbUrl}" alt="" loading="lazy">`
        : "";
      return `
      <div class="fame-comment${thumb ? " with-thumb" : ""}">
        ${thumb}
        <div>
          <div>${esc(c.comment_text)}</div>
          <div class="muted">${esc(c.commenter)} · ${esc(c.platform ? c.platform[0].toUpperCase() + c.platform.slice(1) : "")}${c.post_label ? ` · on ${esc(c.post_label)}` : ""}</div>
        </div>
      </div>`;
    }).join("")));
  }

  view().innerHTML = `
    <h2 class="section-title">Wall of Fame</h2>
    <p class="muted" style="margin-bottom:12px">The best of Cross Company Crew so far, from the real numbers. It grows as the records do.</p>
    ${cards.length ? cards.join("") : `<div class="empty">Nothing on the wall yet. The first records land here as the numbers come in.</div>`}`;
}

// Community (reached from More, and the first entry in More): the
// Community Manager's home in the app (David, Dec 2, 2026). Top:
// today's counts, so the state of the whole area reads at a glance.
// Then the day's outreach 10, moved ABOVE the comments (David,
// Dec 3, 2026): he clears those first. Each is an account for David
// to engage with himself, with the direct post link and a copyable
// suggested comment (copy, tap through, paste, like, mark Done);
// pending outreach from earlier days stays visible underneath it.
// Then the review queue: comments the manager held back, each with
// its draft reply and Approve / Skip for David (the tap logs an
// action; the manager sends or closes it on its next check). Then
// the latest comments with what the manager did about each.
// Mode buttons (David, Dec 5, 2026, with his screenshots): the
// Community page gets the same top buttons as Tasks, Outreach /
// Comments, each with a pending-count bubble, so the long outreach
// list and the comments no longer sit in one long scroll. Outreach
// is the default: he clears that first. The mode survives re-renders.
let communityMode = "outreach";
try {
  communityMode = sessionStorage.getItem("ccc-community-mode") || "outreach";
} catch (e) {}
if (!["outreach", "comments"].includes(communityMode)) communityMode = "outreach";

async function renderOutreach() {
  view().innerHTML = `<h2 class="section-title">Community</h2><div class="empty">Loading the community...</div>`;
  const today = addDaysISO(0);
  const weekAgo = addDaysISO(-7);
  const { data: items } = await supa
    .from("outreach_items")
    .select("*")
    .gte("day", weekAgo)
    .order("day", { ascending: false })
    .order("created_at", { ascending: true });
  const { data: comments } = await supa
    .from("community_comments")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(40);
  const rows = items || [];
  const comms = comments || [];
  const todays = rows.filter((i) => i.day === today);
  const leftovers = rows.filter((i) => i.day !== today && i.status === "pending");
  const doneCount = todays.filter((i) => i.status === "done").length;

  const isToday = (ts) => new Date(ts).toDateString() === new Date().toDateString();
  const commsToday = comms.filter((c) => isToday(c.created_at));
  const held = comms.filter((c) => c.status === "held");
  const latest = comms.filter((c) => c.status !== "held").slice(0, 15);
  const repliesToday = commsToday.filter((c) => c.status === "replied").length;
  const reactionsToday = commsToday.filter((c) => c.reaction && c.reaction !== "none").length;
  const reactionLabel = (r) => (r === "fire" ? "&#128293; reaction" : r === "heart" ? "&#10084;&#65039; reaction" : r === "like" ? "Liked" : "");

  const heldCard = (c) => `
    <div class="card">
      <div class="row between">
        <span class="pill">${esc(c.platform)}</span>
        ${talkButton("comment", c.id, c.commenter)}
      </div>
      <h3 style="margin-top:8px">${esc(c.commenter)}</h3>
      ${c.post_label ? `<div class="muted">${esc(c.post_label)}</div>` : ""}
      <div style="margin-top:8px">&ldquo;${esc(c.comment_text)}&rdquo;</div>
      ${c.draft_reply ? `<div class="muted" style="margin-top:10px">Draft reply</div><div>&ldquo;${esc(c.draft_reply)}&rdquo;</div>` : ""}
      ${c.held_reason ? `<div class="muted" style="margin-top:8px">Held: ${esc(c.held_reason)}</div>` : ""}
      <div class="row" style="margin-top:10px" data-held-actions="${c.id}">
        <button class="primary small" data-held-approve="${c.id}">Approve and send</button>
        <button class="ghost small" data-held-skip="${c.id}">Skip</button>
      </div>
    </div>`;

  const commentCard = (c) => {
    const did = [
      c.reply_text ? `Replied: &ldquo;${esc(c.reply_text)}&rdquo;` : "",
      reactionLabel(c.reaction),
      c.status === "ignored" ? "Closed without a reply" : "",
    ].filter(Boolean).join(" &middot; ");
    return `
    <div class="card">
      <div class="row between">
        <span class="pill">${esc(c.platform)}</span>
        ${talkButton("comment", c.id, c.commenter)}
      </div>
      <h3 style="margin-top:8px">${esc(c.commenter)}</h3>
      ${c.post_label ? `<div class="muted">${esc(c.post_label)}</div>` : ""}
      <div style="margin-top:8px">&ldquo;${esc(c.comment_text)}&rdquo;</div>
      ${did ? `<div class="muted" style="margin-top:10px">${did}</div>` : ""}
    </div>`;
  };

  const card = outreachCard;

  const openOutreach = todays.filter((i) => i.status === "pending").length + leftovers.length;
  const outreachHtml = `
    <h2 class="section-title">Today's outreach</h2>
    <p class="muted" style="margin-bottom:12px">Ten accounts a day, picked by the Community Manager. Copy the comment, tap through to the post, paste it, like the post, then mark it done. <strong>${doneCount} of ${todays.length} done today.</strong></p>
    ${todays.length ? todays.map(card).join("") : `<div class="empty">Today's list is not in yet. It lands with the morning check, around 9 AM.</div>`}
    ${leftovers.length ? `<h2 class="section-title">Still open from earlier days</h2>` + leftovers.map(card).join("") : ""}`;
  const commentsHtml = `
    ${held.length ? `<h2 class="section-title">Needs your review</h2>` + held.map(heldCard).join("") : ""}
    ${latest.length ? `<h2 class="section-title">Latest comments</h2>` + latest.map(commentCard).join("") : ""}
    ${!held.length && !latest.length ? `<div class="empty">No comments yet. The Community Manager checks at 9 AM and 9 PM.</div>` : ""}`;

  view().innerHTML = `
    <h2 class="section-title">Community</h2>
    <p class="muted" style="margin-bottom:12px">Today so far: ${commsToday.length} comments handled &middot; ${repliesToday} replies sent &middot; ${reactionsToday} reactions given${held.length ? ` &middot; <strong>${held.length} waiting on you</strong>` : ""}.</p>
    <div class="row" style="gap:8px; margin-bottom:12px">
      <div class="mode-wrap"><button class="${communityMode === "outreach" ? "primary" : "ghost"}" id="comm-outreach">Outreach</button><span class="mode-badge" id="badge-comm-outreach" hidden></span></div>
      <div class="mode-wrap"><button class="${communityMode === "comments" ? "primary" : "ghost"}" id="comm-comments">Comments</button><span class="mode-badge" id="badge-comm-comments" hidden></span></div>
    </div>
    ${communityMode === "comments" ? commentsHtml : outreachHtml}`;

  const setCBadge = (id, n) => {
    const b = $(id);
    if (!b) return;
    b.textContent = n > 99 ? "99+" : String(n);
    b.hidden = !(n > 0);
  };
  setCBadge("#badge-comm-outreach", openOutreach);
  setCBadge("#badge-comm-comments", held.length);

  const setCMode = (m) => {
    if (communityMode === m) { window.scrollTo(0, 0); return; }
    communityMode = m;
    try { sessionStorage.setItem("ccc-community-mode", m); } catch (e) {}
    forceTopOnce = true;
    renderTab(currentTab);
  };
  const co = $("#comm-outreach");
  if (co) co.addEventListener("click", () => setCMode("outreach"));
  const cc = $("#comm-comments");
  if (cc) cc.addEventListener("click", () => setCMode("comments"));

  wireOutreachButtons(rows, () => renderTab(currentTab));
  view().querySelectorAll("[data-held-approve]").forEach((b) =>
    b.addEventListener("click", async () => {
      await logAction("comment_approve", "comment", b.dataset.heldApprove, null);
      const wrap = view().querySelector(`[data-held-actions="${b.dataset.heldApprove}"]`);
      if (wrap) wrap.innerHTML = `<span class="muted">Approved. The Community Manager sends it on the next check.</span>`;
    }));
  view().querySelectorAll("[data-held-skip]").forEach((b) =>
    b.addEventListener("click", async () => {
      await logAction("comment_decline", "comment", b.dataset.heldSkip, null);
      const wrap = view().querySelector(`[data-held-actions="${b.dataset.heldSkip}"]`);
      if (wrap) wrap.innerHTML = `<span class="muted">Skipped. The Community Manager will close it on the next check.</span>`;
    }));
}

async function renderMore() {
  view().innerHTML = `
    <h2 class="section-title">More</h2>
    <div class="card">
      <h3>Your profile</h3>
      <div class="muted">Your picture and name, shown around the app: in the header, in Brother Talk, and on cards.</div>
      <div class="avatar-row">
        <span id="avatar-preview">${avatarHTML(profile?.display_name, profile?.avatar_data, "xl")}</span>
        <div>
          <label class="btn ghost small" for="avatar-file">Upload picture</label>
          <input id="avatar-file" type="file" accept="image/*" class="hidden">
          ${profile?.avatar_data ? `<button class="ghost small" id="avatar-remove" type="button">Remove</button>` : ""}
          <div class="muted" style="margin-top:6px">A photo or a GIF both work.</div>
        </div>
      </div>
      <p id="avatar-status" class="muted" role="status"></p>
      <form id="setname-form" style="margin-top:10px">
        <input id="setname-1" type="text" autocomplete="nickname" maxlength="30" value="${esc(profile?.display_name || "")}" placeholder="Your screen name" required>
        <div style="margin-top:10px"><button type="submit" class="primary small">Save name</button></div>
      </form>
      <p id="setname-status" class="muted" role="status"></p>
    </div>
    <div class="alert-row" data-goto="outreach">
      <span class="more-icon">👥</span>
      <span class="more-row-text"><strong>Community</strong><br><span class="muted">Today's outreach, your review queue, and comments</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="analytics">
      <span class="more-icon">📊</span>
      <span class="more-row-text"><strong>Analytics</strong><br><span class="muted">The detailed numbers behind Home</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="plan">
      <span class="more-icon">🗓️</span>
      <span class="more-row-text"><strong>Planning</strong><br><span class="muted">Quarters to days: plan it together</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="archived">
      <span class="more-icon">🗂️</span>
      <span class="more-row-text"><strong>Archived decisions</strong><br><span class="muted">Decisions you archived, kept here</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="fame">
      <span class="more-icon">🏆</span>
      <span class="more-row-text"><strong>Wall of Fame</strong><br><span class="muted">The best of CCC so far: top post, biggest day, fan love</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="videos">
      <span class="more-icon">🎬</span>
      <span class="more-row-text"><strong>Music Videos</strong><br><span class="muted">Coming soon</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="updates">
      <span class="more-icon">✨</span>
      <span class="more-row-text"><strong>App Updates</strong><br><span class="muted">What changed in the app, newest first</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <h2 class="section-title">Settings</h2>
    <div class="card">
      <h3>Appearance</h3>
      <div class="muted">CCC is the studio look. System is a clean light design, no photo.</div>
      <div class="theme-switch">
        <button data-theme-set="dark" class="${document.documentElement.dataset.theme === "dark" ? "active" : ""}">CCC</button>
        <button data-theme-set="light" class="${document.documentElement.dataset.theme === "light" ? "active" : ""}">System</button>
      </div>
    </div>
    <div class="card">
      <div class="toggle-row">
        <div>
          <h3>Notifications</h3>
          <div class="muted">A phone notification when the other brother posts in Brother Talk, or when a card needs your approval.</div>
        </div>
        <label class="switch">
          <input type="checkbox" id="notif-toggle">
          <span class="switch-track"></span>
        </label>
      </div>
      <p id="notif-status" class="muted" role="status"></p>
    </div>
    <div class="card">
      <h3>Your password</h3>
      <div class="muted">Set a password so you can sign in without an email link. Use at least 6 characters.</div>
      <form id="setpw-form" style="margin-top:10px">
        <input id="setpw-1" type="password" autocomplete="new-password" placeholder="New password" required>
        <input id="setpw-2" type="password" autocomplete="new-password" placeholder="Repeat it" required style="margin-top:8px">
        <div style="margin-top:10px"><button type="submit" class="primary small">Save password</button></div>
      </form>
      <p id="setpw-status" class="muted" role="status"></p>
    </div>
    <div class="card">
      <h3>Signed in as ${esc(profile?.display_name || session.user.email)}</h3>
      <div class="muted">${esc(session.user.email)} · ${esc(profile?.role || "member")}</div>
      <div class="row" style="margin-top:10px">
        <button class="ghost" id="signout-btn">Sign out</button>
      </div>
    </div>
    `;
  view().querySelectorAll("[data-theme-set]").forEach((b) => {
    b.addEventListener("click", () => {
      const t = b.dataset.themeSet;
      document.documentElement.dataset.theme = t;
      try { localStorage.setItem("ccc-theme", t); } catch (e) { /* private mode */ }
      renderMore();
    });
  });
  $("#signout-btn").addEventListener("click", signOut);
  wireNotificationsToggle();
  const saveAvatar = async (dataUrl) => {
    const status = $("#avatar-status");
    status.textContent = "Saving picture…";
    _profilesCache = null; // avatar changed: refetch the list next render
    const { error } = await supa.from("profiles").update({ avatar_data: dataUrl }).eq("id", profile.id);
    if (error) { status.textContent = `Something went wrong: ${error.message}`; return; }
    profile.avatar_data = dataUrl;
    paintHeaderAvatar();
    const prev = $("#avatar-preview");
    if (prev) prev.innerHTML = avatarHTML(profile.display_name, profile.avatar_data, "xl");
    status.textContent = dataUrl ? "Picture saved. It shows around the app now." : "Picture removed.";
    if (!dataUrl) renderMore();
  };
  $("#avatar-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const status = $("#avatar-status");
    try {
      let dataUrl;
      if (file.type === "image/gif") {
        if (file.size > 1500000) { status.textContent = "That GIF is too big. Keep it under about 1.5 MB."; return; }
        dataUrl = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = rej;
          r.readAsDataURL(file);
        });
      } else if (file.type.startsWith("image/")) {
        dataUrl = await new Promise((res, rej) => {
          const url = URL.createObjectURL(file);
          const img = new Image();
          img.onload = () => {
            const max = 256;
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            const cv = document.createElement("canvas");
            cv.width = Math.max(1, Math.round(img.width * scale));
            cv.height = Math.max(1, Math.round(img.height * scale));
            cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
            URL.revokeObjectURL(url);
            res(cv.toDataURL("image/jpeg", 0.85));
          };
          img.onerror = rej;
          img.src = url;
        });
      } else {
        status.textContent = "That is not an image file.";
        return;
      }
      await saveAvatar(dataUrl);
    } catch (err) {
      status.textContent = "That file could not be read as an image.";
    }
    e.target.value = "";
  });
  $("#avatar-remove")?.addEventListener("click", () => saveAvatar(null));
  $("#setname-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#setname-1").value.trim().slice(0, 30);
    if (!name) { $("#setname-status").textContent = "Type a name first."; return; }
    $("#setname-status").textContent = "Saving…";
    const { error } = await supa.from("profiles").update({ display_name: name }).eq("id", profile.id);
    if (error) { $("#setname-status").textContent = `Something went wrong: ${error.message}`; return; }
    profile.display_name = name;
    $("#who").textContent = name;
    $("#setname-status").textContent = "Name saved. It shows everywhere in the app now.";
  });
  $("#setpw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const p1 = $("#setpw-1").value, p2 = $("#setpw-2").value;
    if (p1.length < 6) { $("#setpw-status").textContent = "Use at least 6 characters."; return; }
    if (p1 !== p2) { $("#setpw-status").textContent = "The two passwords do not match."; return; }
    $("#setpw-status").textContent = "Saving…";
    const { error } = await supa.auth.updateUser({ password: p1 });
    $("#setpw-status").textContent = error
      ? `Something went wrong: ${error.message}`
      : "Password saved. Next time, sign in with your email and this password.";
    if (!error) e.target.reset();
  });
}

// MUSIC-VIDEOS-BEGIN
// ---------------------------------------------------------------------------
// Music Videos (David, Dec 10, 2026): a new area under More for the
// full-song video projects. One song is broken into parts (scenes) in
// song order; each part is built as a short-form clip from its section
// of the song, posted through the flagship week, and then the same
// masters stitch into the complete horizontal music video, which
// premieres at the end of the week. Masters are horizontal 16:9 with
// the story action center-framed, so each part also trims to a
// vertical 9:16 short without losing the story.
//
// The parts reuse the clip language David already knows: every part
// card starts at Concept review with its concept on it, moves through
// the same six stages, and nothing builds before its concept is
// approved. ONE deliberate exception to the daily flow lives here and
// only here (David, Dec 10, 2026): a part card carries a Request clip
// button, and it appears ONLY after that part's concept is approved —
// tapping it is what asks for the build. The daily clips flow has no
// such button and is untouched. The Full Video card stays locked
// until every part is at least Approved.
// ---------------------------------------------------------------------------
let currentVideoProjectId = null;

// Coming Soon gate (David, Dec 10, 2026, evening): the built-in video
// tool's quality is not good enough for full music videos, so the
// section is paused while we line up a better tool (Kling). The tab
// stays in More, but it opens on a Coming Soon landing page only —
// the projects, parts, and workflow underneath are kept intact in
// the database and in this file, and nobody can open them while the
// gate is on. Flip this to false to bring the same workflow back.
const MUSIC_VIDEOS_COMING_SOON = true;

function renderVideosComingSoon() {
  view().innerHTML = `<h2 class="section-title">Music Videos</h2>
    <div class="card" style="text-align:center;padding:28px 18px">
      <div style="font-size:2.4rem">🎬</div>
      <h3 style="margin-top:10px">Coming Soon</h3>
      <div class="muted" style="margin-top:8px">Full music videos are on the way. We are upgrading the video tool behind them so the quality matches the songs. The projects are saved and this section opens when the new tool is ready.</div>
    </div>`;
}

function fmtSecRange(a, b) {
  const f = (s) => {
    const n = Math.round(Number(s || 0));
    return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
  };
  return f(a) + "–" + f(b);
}

function sceneConceptState(scene) {
  if (!scene || !scene.concept) return null;
  switch (scene._conceptVerb) {
    case "concept_approve": return { label: "Concept approved", actionable: false, pill: "pill-approved" };
    case "concept_decline": return { label: "Concept declined", actionable: false, pill: "pill-declined" };
    case "concept_edit": return { label: "Edited, needs approval", actionable: true, pill: "pill-ready" };
    default: return { label: "Concept review", actionable: true, pill: "pill-ready" };
  }
}

function sceneStageIndex(scene) {
  if (!scene) return 0;
  if (scene.status === "posted") return 5;
  const cs = sceneConceptState(scene);
  if (cs && cs.actionable) return 0;
  switch (scene.status) {
    case "scheduled": return 4;
    case "approved": return 3;
    case "ready": return 2;
    case "declined": return scene._conceptVerb === "concept_decline" ? 0 : 2;
    case "building": return scene._conceptVerb === "concept_approve" ? 1 : 0;
    default: return scene._conceptVerb === "concept_approve" ? 1 : 0;
  }
}

function sceneStatusBar(scene) {
  const idx = sceneStageIndex(scene);
  return `<div class="status-bar">${STAGES.map((label, i) => `<span class="stage ${i < idx ? "stage-done" : i === idx ? "stage-now" : "stage-ahead"}">${label}</span>`).join("")}</div>`;
}

// The Request clip button's one rule (David, Dec 10, 2026): it exists
// only on a part whose concept is approved and whose build has not
// been requested yet. Before approval it is absent, not greyed.
function sceneRequestVisible(scene) {
  if (!scene) return false;
  return scene._conceptVerb === "concept_approve" && scene.status === "requested";
}

function sceneAtLeastApproved(scene) {
  return !!scene && ["approved", "scheduled", "posted"].includes(scene.status);
}

function fullVideoUnlocked(scenes) {
  return Array.isArray(scenes) && scenes.length > 0 && scenes.every(sceneAtLeastApproved);
}

function fullVideoLockReason(scenes) {
  if (!Array.isArray(scenes) || !scenes.length) return "No parts yet";
  const waiting = scenes.find((s) => !sceneAtLeastApproved(s));
  return waiting ? `Waiting on Part ${waiting.part_number} approval` : "";
}

function projectProgress(scenes) {
  const list = Array.isArray(scenes) ? scenes : [];
  return {
    total: list.length,
    approved: list.filter(sceneAtLeastApproved).length,
    built: list.filter((s) => !!s.clip_id || ["ready", "approved", "scheduled", "posted"].includes(s.status)).length,
    posted: list.filter((s) => s.status === "posted").length,
  };
}

function projectStatusLabel(status) {
  return ({ planning: "Planning", in_production: "In production", posting_week: "Posting week", premiered: "Premiered" })[status] || "Planning";
}

async function renderVideos() {
  if (MUSIC_VIDEOS_COMING_SOON) { renderVideosComingSoon(); return; }
  view().innerHTML = `<h2 class="section-title">Music Videos</h2><div class="empty">Loading projects...</div>`;
  const { data: projects } = await supa
    .from("video_projects")
    .select("*, songs(title, album)")
    .order("created_at", { ascending: true });
  const { data: scenes } = await supa
    .from("video_scenes")
    .select("id, project_id, part_number, status, clip_id")
    .order("part_number", { ascending: true });
  const byProject = {};
  for (const s of scenes || []) (byProject[s.project_id] = byProject[s.project_id] || []).push(s);
  view().innerHTML = `<h2 class="section-title">Music Videos</h2>
    <div class="muted" style="margin-bottom:10px">A whole song, built part by part. Each part posts on its day of the flagship week; then the parts stitch into the full video and it premieres.</div>` +
    ((projects && projects.length) ? projects.map((p) => {
      const prog = projectProgress(byProject[p.id] || []);
      const pct = prog.total ? Math.round((prog.approved / prog.total) * 100) : 0;
      return `
      <div class="card mv-project" data-video-project="${p.id}">
        <div class="row between">
          <h3>${esc(p.title)}</h3>
          ${talkButton("project", p.id, p.title)}
        </div>
        <div class="muted">${esc(p.songs?.album || "")}${p.songs?.album ? " · " : ""}${esc(projectStatusLabel(p.status))}${p.premiere_at ? ` · Premiere ${esc(new Date(p.premiere_at).toLocaleDateString(undefined, { month: "short", day: "numeric" }))}` : ""}</div>
        <div class="mv-progress"><div class="mv-progress-fill" style="width:${pct}%"></div></div>
        <div class="muted">${prog.approved} of ${prog.total} parts approved · ${prog.built} built · ${prog.posted} posted</div>
      </div>`;
    }).join("") : `<div class="empty">No music video projects yet. The first one lands here when Muse sets it up.</div>`);
  view().querySelectorAll("[data-video-project]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-talk]")) return;
      currentVideoProjectId = el.dataset.videoProject;
      renderTab("videoproject");
    });
  });
}

function sceneCard(scene, clipMap) {
  const cs = sceneConceptState(scene);
  const clip = scene.clip_id ? clipMap[scene.clip_id] : null;
  const blocked = !!(cs && cs.actionable);
  return `
  <div class="card" id="card-scene-${scene.id}">
    <div class="row between">
      <h3>Part ${scene.part_number} — ${esc(scene.title)}</h3>
      ${talkButton("scene", scene.id, `Part ${scene.part_number} — ${scene.title}`)}
    </div>
    <div class="muted">${esc(scene.section_label || "")} · ${fmtSecRange(scene.start_sec, scene.end_sec)} of the song</div>
    ${sceneStatusBar(scene)}
    ${cs ? `
    <div class="copy-box">
      <div class="row between copy-head"><strong>Concept</strong><span class="pill ${cs.pill}">${cs.label}</span></div>
      <div class="copy-line idea-line"><span class="copy-k">Scene</span> ${esc(scene.concept)}</div>
      ${cs.actionable ? `
      <div class="row" style="margin-top:8px">
        <button class="primary small" data-scene-concept-approve="${scene.id}">Approve concept</button>
        <button class="ghost small" data-scene-concept-decline="${scene.id}">Decline</button>
        <button class="ghost small" data-scene-concept-edit="${scene.id}">Edit</button>
      </div>
      <div id="sceneedit-${scene.id}"></div>` : ""}
    </div>` : ""}
    ${sceneRequestVisible(scene) ? `
    <div class="row" style="margin-top:10px">
      <button class="primary" data-scene-request="${scene.id}">Request clip</button>
    </div>` : ""}
    ${scene.status === "building" && !clip ? `<div class="muted" style="margin-top:8px">Build requested. The finished part lands on this card for approval.</div>` : ""}
    ${clip && !blocked && clip._signedUrl ? mediaTag(clip) : ""}
    ${clip && !blocked ? downloadRow(clip) : ""}
  </div>`;
}

function fullVideoCard(project, scenes, clipMap) {
  const unlocked = fullVideoUnlocked(scenes);
  const full = project.full_video_clip_id ? clipMap[project.full_video_clip_id] : null;
  if (!unlocked) {
    return `
  <div class="card" id="card-fullvideo-${project.id}">
    <div class="row between">
      <h3>Full Video</h3>
      ${talkButton("project", project.id, `${project.title} — Full Video`)}
    </div>
    <div class="muted">Locked. ${esc(fullVideoLockReason(scenes))}. When every part is approved, the parts stitch into the full horizontal video here; it gets its own approval, then its premiere date.</div>
  </div>`;
  }
  return `
  <div class="card" id="card-fullvideo-${project.id}">
    <div class="row between">
      <h3>Full Video</h3>
      ${talkButton("project", project.id, `${project.title} — Full Video`)}
    </div>
    <div class="muted">Every part is approved, so the package is complete.${project.premiere_at ? ` Premiere: ${esc(new Date(project.premiere_at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }))}.` : " The premiere date is set once the stitched master is approved."}</div>
    ${full && full._signedUrl ? mediaTag(full) : `<div class="muted" style="margin-top:8px">The stitched master lands here for its own approval as soon as it is assembled from the approved parts.</div>`}
    ${full ? downloadRow(full) : ""}
  </div>`;
}

async function renderVideoProject() {
  if (MUSIC_VIDEOS_COMING_SOON) { renderVideosComingSoon(); return; }
  if (!currentVideoProjectId) { renderTab("videos"); return; }
  view().innerHTML = `<h2 class="section-title">Music Videos</h2><div class="empty">Loading the project...</div>`;
  const { data: project } = await supa
    .from("video_projects")
    .select("*, songs(title, album)")
    .eq("id", currentVideoProjectId)
    .maybeSingle();
  if (!project) {
    view().innerHTML = `<h2 class="section-title">Music Videos</h2><div class="empty">That project is not there anymore.</div>`;
    return;
  }
  const { data: scenes } = await supa
    .from("video_scenes")
    .select("*")
    .eq("project_id", project.id)
    .order("part_number", { ascending: true });
  const list = scenes || [];
  const sceneIds = list.map((s) => s.id);
  if (sceneIds.length) {
    const { data: acts } = await supa
      .from("actions")
      .select("*")
      .eq("card_type", "scene")
      .in("card_id", sceneIds)
      .in("verb", ["concept_approve", "concept_decline", "concept_edit", "edit"])
      .order("created_at", { ascending: false });
    for (const a of acts || []) {
      const s = list.find((x) => x.id === a.card_id);
      if (s && !s._conceptVerb && a.verb.startsWith("concept")) s._conceptVerb = a.verb;
    }
  }
  // Linked part clips (and the stitched master, once it exists) ride
  // the existing clips machinery: same storage, thumbnails, downloads.
  const clipIds = [...new Set([...list.map((s) => s.clip_id), project.full_video_clip_id].filter(Boolean))];
  const clipMap = {};
  if (clipIds.length) {
    const { data: clips } = await supa.from("clips").select("*").in("id", clipIds);
    for (const c of clips || []) clipMap[c.id] = c;
    const paths = [...new Set((clips || []).map((c) => c.storage_path).filter(Boolean).flatMap((p) => [p, thumbPath(p)]))];
    if (paths.length) {
      const { data: signed } = await supa.storage.from("clips").createSignedUrls(paths, 3600);
      const byPath = {};
      for (const s of signed || []) if (s.path && s.signedUrl) byPath[s.path] = s.signedUrl;
      for (const c of clips || []) {
        if (byPath[c.storage_path]) c._signedUrl = byPath[c.storage_path];
        if (byPath[thumbPath(c.storage_path)]) c._thumbUrl = byPath[thumbPath(c.storage_path)];
        clipsCache[c.id] = c;
      }
    }
    await Promise.all((clips || []).filter((c) => ["ready", "approved", "scheduled", "posted"].includes(c.status)).map(async (c) => {
      const { data: dl } = await supa.storage.from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
      if (dl?.signedUrl) c._downloadUrl = dl.signedUrl;
    }));
  }
  const bible = project.bible || {};
  const locks = Array.isArray(bible.locks) ? bible.locks : [];
  const characters = Array.isArray(bible.characters) ? bible.characters : [];
  const locations = Array.isArray(bible.locations) ? bible.locations : [];
  const notes = Array.isArray(bible.notes) ? bible.notes : [];
  const prog = projectProgress(list);
  const pct = prog.total ? Math.round((prog.approved / prog.total) * 100) : 0;
  view().innerHTML = `
    <button class="ghost small" data-videos-back="1">‹ All projects</button>
    <h2 class="section-title">${esc(project.title)} — Music Video</h2>
    <div class="card">
      <div class="muted">${esc(project.songs?.album || "")}${project.songs?.album ? " · " : ""}${esc(projectStatusLabel(project.status))} · Horizontal master, center-safe for vertical</div>
      <div class="mv-progress"><div class="mv-progress-fill" style="width:${pct}%"></div></div>
      <div class="muted">${prog.approved} of ${prog.total} parts approved · ${prog.built} built · ${prog.posted} posted</div>
      ${project.storyline ? `<h3 style="margin-top:12px">The story</h3><div>${esc(project.storyline)}</div>` : ""}
    </div>
    <div class="card">
      <h3>Scene bible — continuity locks</h3>
      <div class="muted">Locked before Part 1 posts. Any rebuild of a part re-checks every lock.</div>
      ${locks.length ? `<ul class="bible-check">${locks.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}
      ${characters.length ? `<div class="copy-line" style="margin-top:8px"><span class="copy-k">People</span></div>${characters.map((c) => `<div style="margin-top:4px">${esc(c)}</div>`).join("")}` : ""}
      ${locations.length ? `<div class="copy-line" style="margin-top:8px"><span class="copy-k">Places</span></div>${locations.map((c) => `<div style="margin-top:4px">${esc(c)}</div>`).join("")}` : ""}
      ${bible.look ? `<div class="copy-line" style="margin-top:8px"><span class="copy-k">Look</span></div><div style="margin-top:4px">${esc(bible.look)}</div>` : ""}
      ${notes.length ? `<div class="copy-line" style="margin-top:8px"><span class="copy-k">Notes</span></div>${notes.map((n) => `<div style="margin-top:4px">${esc(n)}</div>`).join("")}` : ""}
    </div>
    ${list.map((s) => sceneCard(s, clipMap)).join("")}
    ${fullVideoCard(project, list, clipMap)}`;
}

document.addEventListener("click", async (e) => {
  const back = e.target.closest("[data-videos-back]");
  if (back) { renderTab("videos"); return; }
  const reqBtn = e.target.closest("[data-scene-request]");
  if (reqBtn) {
    const id = reqBtn.dataset.sceneRequest;
    await supa.from("video_scenes").update({ status: "building" }).eq("id", id);
    await logAction("request", "scene", id, "Clip build requested from Music Videos (concept approved).");
    rerenderKeepingPlace(renderVideoProject);
    return;
  }
  const scApprove = e.target.closest("[data-scene-concept-approve]");
  if (scApprove) {
    await logAction("concept_approve", "scene", scApprove.dataset.sceneConceptApprove, null);
    rerenderKeepingPlace(renderVideoProject);
    return;
  }
  const scDecline = e.target.closest("[data-scene-concept-decline]");
  if (scDecline) {
    await logAction("concept_decline", "scene", scDecline.dataset.sceneConceptDecline, null);
    rerenderKeepingPlace(renderVideoProject);
    return;
  }
  const scEdit = e.target.closest("[data-scene-concept-edit]");
  if (scEdit) {
    const id = scEdit.dataset.sceneConceptEdit;
    const host = document.getElementById(`sceneedit-${id}`);
    if (!host) return;
    host.innerHTML = `
      <div style="margin-top:6px">
        <label class="copy-k">Edit notes</label>
        <textarea id="sce-note-${id}" rows="3" placeholder="What should change?"></textarea>
        <div class="row" style="margin-top:8px">
          <button class="primary" data-scene-concept-save="${id}">Save changes</button>
        </div>
      </div>`;
    return;
  }
  const scSave = e.target.closest("[data-scene-concept-save]");
  if (scSave) {
    const id = scSave.dataset.sceneConceptSave;
    const note = document.getElementById(`sce-note-${id}`)?.value.trim();
    if (!note) return;
    await logAction("concept_edit", "scene", id, note);
    rerenderKeepingPlace(renderVideoProject);
  }
});
// MUSIC-VIDEOS-END

init();
