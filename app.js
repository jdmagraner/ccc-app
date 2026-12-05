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
let currentTab = "home";
let pendingCardRef = null; // { card_type, card_id, label } set by a talk button
let pendingReply = null; // { id, name, snippet } set by a message's Reply action
let chatRestoreScroll = null; // list scroll to restore after a reaction re-render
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
  const bg = name === "Matthew" ? ` style="background:var(--gold)"` : "";
  return `<span class="${cls} avatar-initial"${bg}>${esc((name || "?").slice(0, 1).toUpperCase())}</span>`;
}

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
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 1800);
      return true;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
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
       "analytics", "plan", "archived", "updates"].includes(tabParam)) {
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
             "analytics", "plan", "archived", "updates", "outreach"].includes(saved.tab)) {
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
  const norm = (t) => (t === "analytics" || t === "plan" || t === "archived" || t === "updates" || t === "outreach" ? "more" : t);
  const oi = order.indexOf(norm(currentTab));
  const ni = order.indexOf(norm(tab));
  if (oi >= 0 && ni >= 0 && oi !== ni) {
    const v = view();
    v.classList.remove("tab-anim-next", "tab-anim-prev");
    void v.offsetWidth;
    v.classList.add(ni > oi ? "tab-anim-next" : "tab-anim-prev");
  }
  currentTab = tab;
  // Chat gets the fixed messaging layout (list scrolls inside, input
  // pinned at the bottom); every other tab scrolls as a page.
  view().classList.toggle("chat-mode", tab === "chat");
  document.querySelectorAll(".dock-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab)
  );
  const renderPromise = ({ home: renderHome, clips: renderClips, calendar: renderCalendar,
     decisions: renderDecisions, chat: renderChat, more: renderMore,
     analytics: renderAnalytics, plan: renderPlan, archived: renderArchived, updates: renderUpdates, outreach: renderOutreach })[tab]();
  if (renderPromise && renderPromise.catch) {
    renderPromise.then(() => {
      if (keepPlace) restorePlace(keepPlace);
    }, () => {});
    renderPromise.catch(() => {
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
// Slot cards (shared by Home and Calendar): status pill, linked clip
// preview, and the Request clip/story button that starts Muse's loop.
// ---------------------------------------------------------------------------
const slotsCache = {}; // slot id -> slot row, for the request handler
const clipsCache = {}; // clip id -> clip row, for the copy buttons

// Copy buttons (David, Dec 2, 2026): one tap copies the full caption
// (hashtags included) or the pinned comment, so David can download the
// clip and paste straight into TikTok Studio when he schedules posts
// himself.
function copyRow(c) {
  if (!c.caption && !c.pinned_comment) return "";
  // Clean card while building (David, Dec 3, 2026): no buttons at all
  // until the clip is back. Copy buttons return with the ready clip
  // and stay through approved, scheduled, and posted.
  if (pendingEdit(c)) return "";
  if (!["ready", "approved", "scheduled", "posted"].includes(c.status)) return "";
  // Scheduled and Posted stages: the caption already went into
  // TikTok Studio when the post was scheduled, so only Copy pinned
  // comment stays (David, Dec 3, 2026; scheduled added the same night).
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
  if (cs && cs.actionable) return `<span class="pill pill-ready">Concept review</span>`;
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
const STAGES = ["Concept requested", "Concept review", "Building", "Clip review", "Approved", "Scheduled", "Posted"];

function stageIndex(clip, slot) {
  if (!clip) return -1;
  const cs = conceptState(clip);
  switch (clip.status) {
    case "posted": return 6;
    case "scheduled": return 5;
    case "approved": return 4;
    case "ready": return 3;
    case "declined": return clip._conceptVerb === "concept_decline" ? 1 : 3;
    case "building": {
      if (cs) return clip._conceptVerb === "concept_approve" ? 2 : 1;
      const t = slot && slot.scheduled_at ? new Date(slot.scheduled_at).getTime() : 0;
      return t && t > Date.now() ? 0 : 2;
    }
    default: return 0; // requested
  }
}

function statusBar(clip, slot) {
  const idx = stageIndex(clip, slot);
  return `<div class="status-bar">${STAGES.map((label, i) => {
    // Self-schedule tap (David, Dec 3, 2026): while David schedules
    // TikTok posts himself, the Scheduled stage on an approved clip is
    // a button. He taps it right after scheduling in TikTok Studio and
    // the app registers the clip as scheduled; Muse then verifies the
    // post went live at its slot time and moves it to Posted.
    if (i === 5 && clip.status === "approved") {
      return `<button class="stage stage-ahead stage-tap" data-mark-scheduled="${clip.id}" title="Tap once you have scheduled this post yourself">Scheduled</button>`;
    }
    // Approve from the status bar (David, Dec 3, 2026): the big Approve
    // button is gone; tapping the Approved stage on a clip in review
    // approves it, the same pattern as the Scheduled tap. While an
    // edit is pending (rebuilding), the stage stays a plain label.
    if (i === 4 && clip.status === "ready" && !pendingEdit(clip)) {
      return `<button class="stage stage-ahead stage-tap" data-approve-stage="${clip.id}" title="Tap to approve this clip">Approved</button>`;
    }
    return `<span class="stage ${i < idx ? "stage-done" : i === idx ? "stage-now" : "stage-ahead"}">${label}</span>`;
  }).join("")}</div>`;
}

// Clip thumbnails (David, Dec 4, 2026): every clip file has a poster
// image stored next to it, named by swapping .mp4 for _thumb.jpg. The
// video tag uses it as its poster so cards show a real frame of the
// clip instead of a black box.
function thumbPath(storagePath) {
  return String(storagePath || "").replace(/\.mp4$/i, "_thumb.jpg");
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
  await Promise.all(Object.values(map).map(async (c) => {
    if (c.storage_path) {
      const { data } = await supa.storage
        .from("clips").createSignedUrl(c.storage_path, 3600);
      if (data?.signedUrl) c._signedUrl = data.signedUrl;
      const { data: th } = await supa.storage
        .from("clips").createSignedUrl(thumbPath(c.storage_path), 3600);
      if (th?.signedUrl) c._thumbUrl = th.signedUrl;
      const { data: dl } = await supa.storage
        .from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
      if (dl?.signedUrl) c._downloadUrl = dl.signedUrl;
    }
  }));
  const clipIds = Object.values(map).map((c) => c.id);
  if (clipIds.length) {
    const { data: acts } = await supa
      .from("actions")
      .select("*, profiles(display_name, avatar_data)")
      .eq("card_type", "clip")
      .in("card_id", clipIds)
      .in("verb", ["concept", "concept_approve", "concept_decline", "concept_edit", "edit"])
      .order("created_at", { ascending: false });
    for (const a of acts || []) {
      const c = Object.values(map).find((x) => x.id === a.card_id);
      if (!c) continue;
      if (!c._conceptVerb && a.verb.startsWith("concept")) c._conceptVerb = a.verb;
      if (a.verb === "concept" && c._conceptIdea === undefined) c._conceptIdea = a.body || "";
      if (a.verb === "edit" || a.verb === "concept_edit") {
        (c._edits = c._edits || []).push({ ...a, _actorName: a.profiles?.display_name || "Someone", _actorAvatar: a.profiles?.avatar_data || null });
      }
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
  if (c.status === "posted") {
    return c._downloadUrl ? `
    <div class="dl-row">
      <a class="btn ghost" href="${c._downloadUrl}">Download clip</a>
    </div>` : "";
  }
  const pend = pendingEdit(c);
  const canDownload = !!c._downloadUrl && !pend &&
    ["ready", "approved", "scheduled"].includes(c.status);
  if (!canDownload && !pend && !(c._edits || []).length) return "";
  return `
    <div class="dl-row">
      ${canDownload ? `<a class="btn ghost" href="${c._downloadUrl}">Download clip</a>` : ""}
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
            <div><strong>${esc(a._actorName || "Someone")}</strong> <span class="muted">· ${esc(fmtEditTime(a.created_at))}</span></div>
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
    case "concept_edit": return { label: "Concept edited, needs approval", actionable: true, pill: "pill-ready" };
    default: return { label: "Concept review", actionable: true, pill: "pill-ready" };
  }
}

function conceptSection(c) {
  // Posted cards stay clean: the concept did its job before the build.
  if (c.status === "posted") return "";
  const state = conceptState(c);
  if (!state) return "";
  const parts = c.caption ? splitCopy(c.caption) : null;
  return `
    <div class="copy-box">
      <div class="row between"><strong>Concept</strong><span class="pill ${state.pill}">${state.label}</span></div>
      ${c._conceptIdea ? `<div class="copy-line"><span class="copy-k">Video idea</span> ${esc(c._conceptIdea)}</div>` : ""}
      ${parts ? `<div class="copy-line"><span class="copy-k">Hook</span> ${esc(parts.hook)}</div>` : ""}
      ${parts && parts.body ? `<div class="copy-line"><span class="copy-k">Caption</span> ${esc(parts.body)}</div>` : ""}
      ${parts && parts.tags ? `<div class="copy-line"><span class="copy-k">Hashtags</span> ${esc(parts.tags)}</div>` : ""}
      ${c.pinned_comment ? `<div class="copy-line"><span class="copy-k">Pinned comment</span> ${esc(c.pinned_comment)}</div>` : ""}
      ${state.actionable ? `
      <div class="row" style="margin-top:8px">
        <button class="primary small" data-concept-approve="${c.id}">Approve concept</button>
        <button class="ghost small" data-concept-decline="${c.id}">Decline</button>
        <button class="ghost small" data-concept-edit="${c.id}">Edit</button>
      </div>
      <div id="conceptedit-${c.id}"></div>` : ""}
    </div>`;
}

function slotCard(s, clip) {
  slotsCache[s.id] = s;
  if (clip) clipsCache[clip.id] = clip;
  const name = s.songs?.title || "Slot";
  return `
    <div class="card" id="card-slot-${s.id}"${clip ? ` data-card-anchor="card-clip-${clip.id}"` : ""}>
      <div class="row between">
        <h3>${esc(s.time_label || "")} — ${esc(name)}</h3>
        ${talkButton("slot", s.id, name)}
      </div>
      <div class="muted">${esc(s.platform || "")} · ${esc(s.slot_type)}${clip ? "" : ` · ${statusPill(s.status)}`}</div>
      ${clip ? statusBar(clip, s) : ""}
      ${clip ? conceptSection(clip) : ""}
      ${clip?._signedUrl ? `<video controls preload="metadata" playsinline src="${clip._signedUrl}"${clip._thumbUrl ? ` poster="${clip._thumbUrl}"` : ""}></video>` : ""}
      ${clip ? downloadRow(clip) : ""}
      ${clip ? copyRow(clip) : ""}
      ${!clip && s.status === "planned" ? `
        <div class="row" style="margin-top:10px">
          <button class="primary small" data-request="${s.id}">${s.slot_type === "story" ? "Request story" : "Request clip"}</button>
        </div>` : ""}
      ${clip && clip.status === "ready" && !pendingEdit(clip) ? `
        <div class="row" style="margin-top:10px">
          <button class="ghost small icon-btn" data-edit="${clip.id}" aria-label="Edit" title="Edit"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button>
        </div>
        <div id="edit-${clip.id}"></div>` : ""}
    </div>`;
}

// Request clip/story: create the clip row, flip the slot to 'requested',
// and log the pick. The ccc-app-watch job on Muse's side picks it up,
// acks it, and starts the build.
document.addEventListener("click", async (e) => {
  const req = e.target.closest("[data-request]");
  if (!req) return;
  const s = slotsCache[req.dataset.request];
  if (!s || s.status !== "planned") return;
  // Guard: never create a second clip for a slot that already has one.
  // The button is hidden when a clip exists, but if a stale render still
  // shows it, a tap must not reset the card or duplicate the request.
  const { data: existing } = await supa.from("clips").select("id").eq("slot_id", s.id).limit(1);
  if (existing && existing.length) { renderTab(currentTab); return; }
  req.disabled = true;
  const songName = s.songs?.title || "Story";
  const title = `${songName} — ${s.slot_date} ${s.time_label || ""}`.trim();
  const { error } = await supa.from("clips").insert({
    slot_id: s.id,
    song_id: s.song_id ?? null,
    title,
    status: "requested",
    created_by: session.user.id,
  });
  if (error) { req.disabled = false; return; }
  await supa.from("slots").update({ status: "requested" }).eq("id", s.id);
  await logAction("pick", "slot", s.id,
    `${s.slot_type === "story" ? "Request story" : "Request clip"}: ${s.slot_date} ${s.time_label || ""} ${songName}`);
  renderTab(currentTab);
});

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

async function renderHome() {
  view().innerHTML = `
    <div class="home-logo-wrap">
      <img class="home-logo" id="hero-refresh" src="logo-round.jpg" alt="Cross Company Crew logo" title="Tap to refresh">
    </div>
    <div id="home-alerts"></div>
    <h2 class="section-title">Numbers</h2>
    <div id="home-numbers" class="numbers"></div>
    <h2 class="section-title">Quick access</h2>
    ${linkTiles(QUICK_LINKS)}
    <h2 class="section-title">Socials</h2>
    ${linkTiles(SOCIAL_LINKS)}
    <h2 class="section-title">Streaming</h2>
    ${linkTiles(STREAM_LINKS)}`;

  // Alerts: clips waiting on approval, open decisions, missed slots today.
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
  const readySlotIds = [...new Set((ready || []).map((c) => c.slot_id).filter(Boolean))];
  if (readySlotIds.length) {
    const { data: rslots } = await supa
      .from("slots").select("id, scheduled_at, slot_date").in("id", readySlotIds);
    for (const s of rslots || []) { slotTimes[s.id] = s.scheduled_at; slotDates[s.id] = s.slot_date; }
  }
  for (const c of ready || []) {
    // Tasks carries only today and tomorrow; a ready clip further
    // out lives on the Calendar, so send its alert there directly.
    const d = slotDates[c.slot_id];
    const tab = (d === todayISO() || d === addDaysISO(1)) ? "clips" : "calendar";
    alerts.push({ tab, target: `card-clip-${c.id}`, when: whenOf(slotTimes[c.slot_id]), text: `Ready for your approval: ${c.title}` });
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
        <span>${esc(a.text)}</span><span class="alert-arrow">›</span>
      </div>`).join("")
    : `<div class="empty">All clear. Nothing needs you right now.</div>`;

  const { data: nums } = await supa.from("live_numbers").select("*");
  const platforms = [...new Set((nums || []).map((n) => n.platform))]
    .filter((p) => ["TikTok", "YouTube", "Instagram", "Facebook"].includes(p));
  $("#home-numbers").innerHTML = platforms.length
    ? platforms.map((p) => `
      <div class="card number-card">
        <div class="muted" style="margin-bottom:4px">${esc(p)}</div>
        ${(nums.filter((n) => n.platform === p)
          .sort((a, b) => {
            const ia = METRIC_ORDER.indexOf(a.metric), ib = METRIC_ORDER.indexOf(b.metric);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
          })
          .map((n) =>
          `<div class="metric-row"><span>${esc(n.metric)}</span><span class="value">${esc(n.value)}</span></div>`).join(""))}
      </div>`).join("")
    : `<div class="empty">No numbers yet. They appear here once Muse's analytics runs start writing them.</div>`;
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
    .select("*, profiles(display_name, avatar_data)")
    .eq("card_type", "clip")
    .eq("card_id", c.id)
    .in("verb", ["concept", "concept_approve", "concept_decline", "concept_edit", "edit"])
    .order("created_at", { ascending: false });
  for (const a of acts || []) {
    if (!c._conceptVerb && a.verb.startsWith("concept")) c._conceptVerb = a.verb;
    if (a.verb === "concept" && c._conceptIdea === undefined) c._conceptIdea = a.body || "";
    if (a.verb === "edit" || a.verb === "concept_edit") {
      (c._edits = c._edits || []).push({ ...a, _actorName: a.profiles?.display_name || "Someone", _actorAvatar: a.profiles?.avatar_data || null });
    }
  }
  let slotRow = null;
  if (c.slot_id) {
    const { data: srow } = await supa
      .from("slots").select("scheduled_at, status").eq("id", c.slot_id).maybeSingle();
    slotRow = srow || null;
  }
  let video = "";
  if (c.storage_path) {
    const { data } = await supa.storage
      .from("clips").createSignedUrl(c.storage_path, 3600);
    const { data: th } = await supa.storage
      .from("clips").createSignedUrl(thumbPath(c.storage_path), 3600);
    if (th?.signedUrl) c._thumbUrl = th.signedUrl;
    if (data?.signedUrl) video = `<video controls preload="metadata" playsinline src="${data.signedUrl}"${c._thumbUrl ? ` poster="${c._thumbUrl}"` : ""}></video>`;
    const { data: dl } = await supa.storage
      .from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
    if (dl?.signedUrl) c._downloadUrl = dl.signedUrl;
  }
  return `
    <div class="card" id="card-clip-${c.id}">
      <div class="row between">
        <h3>${esc(c.title)}</h3>${talkButton("clip", c.id, c.title)}
      </div>
      <div class="muted">${esc(c.songs?.title || "")}</div>
      ${statusBar(c, slotRow)}
      ${conceptSection(c)}
      ${video}
      ${downloadRow(c)}
      ${copyRow(c)}
      ${c.status === "ready" && !pendingEdit(c) ? `
        <div class="row" style="margin-top:10px">
          <button class="ghost small icon-btn" data-edit="${c.id}" aria-label="Edit" title="Edit"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button>
        </div>
        <div id="edit-${c.id}"></div>` : ""}
    </div>`;
}

// ---------------------------------------------------------------------------
// Analytics (reached from More): the detailed growth view. Home keeps the
// headline numbers; here every stored metric shows, plus cross-platform
// totals computed from the same live_numbers rows the daily runs write.
// ---------------------------------------------------------------------------
async function renderAnalytics() {
  view().innerHTML = `<h2 class="section-title">Analytics</h2>
    <div class="empty">Loading the numbers...</div>`;
  const { data: numbers } = await supa
    .from("live_numbers")
    .select("*")
    .order("platform")
    .order("metric");
  const byPlatform = {};
  (numbers || []).forEach((n) => {
    (byPlatform[n.platform] = byPlatform[n.platform] || {})[n.metric] = n.value;
  });
  const sumMetric = (names) =>
    Object.values(byPlatform).reduce(
      (total, metrics) =>
        total + names.reduce((s, name) => s + (Number(metrics[name]) || 0), 0),
      0
    );
  const totalViews = sumMetric(["Views"]);
  const totalAudience = sumMetric(["Followers", "Subscribers"]);
  const totalEngagement = sumMetric(["Likes", "Comments", "Shares", "Saves"]);
  const platformOrder = ["TikTok", "YouTube", "Instagram", "Facebook"];
  const platforms = platformOrder.filter((p) => byPlatform[p]);
  const POST_METRIC_ORDER = ["Views", "Engaged views", "Watch time (s)", "Avg view duration (s)", "Avg % viewed", "Watched full %", "Stayed %", "Likes", "Comments", "Shares", "Saves", "New followers", "Subscribers gained"];
  const postKeys = Object.keys(byPlatform).filter((p) => p.startsWith("Post · "));
  view().innerHTML = `
    <h2 class="section-title">Analytics</h2>
    <div class="card">
      <h3>Growth at a glance</h3>
      <div class="stat-grid">
        <div><div class="stat-value">${totalViews.toLocaleString()}</div><div class="stat-label">Total views</div></div>
        <div><div class="stat-value">${totalAudience.toLocaleString()}</div><div class="stat-label">Audience</div></div>
        <div><div class="stat-value">${totalEngagement.toLocaleString()}</div><div class="stat-label">Engagement</div></div>
      </div>
      <div class="muted" style="margin-top:8px">Audience is followers plus subscribers. Engagement is likes, comments, shares, and saves added together.</div>
    </div>
    ${platforms
      .map((p) => {
        const metrics = byPlatform[p];
        const rows = Object.keys(metrics).sort(
          (a, b) =>
            (METRIC_ORDER.indexOf(a) === -1 ? 99 : METRIC_ORDER.indexOf(a)) -
            (METRIC_ORDER.indexOf(b) === -1 ? 99 : METRIC_ORDER.indexOf(b))
        );
        return `<div class="card">
          <h3>${esc(p)}</h3>
          ${rows
            .map(
              (m) => `<div class="metric-row"><span>${esc(m)}</span><span class="value">${Number(metrics[m]).toLocaleString()}</span></div>`
            )
            .join("")}
        </div>`;
      })
      .join("")}
    <h2 class="section-title">Latest posts</h2>
    ${postKeys.length
      ? postKeys
          .map((key) => {
            const metrics = byPlatform[key];
            const rows = Object.keys(metrics).sort(
              (a, b) =>
                (POST_METRIC_ORDER.indexOf(a) === -1 ? 99 : POST_METRIC_ORDER.indexOf(a)) -
                (POST_METRIC_ORDER.indexOf(b) === -1 ? 99 : POST_METRIC_ORDER.indexOf(b))
            );
            return `<div class="card">
              <h3>${esc(key.slice(5))}</h3>
              ${rows
                .map(
                  (m) => `<div class="metric-row"><span>${esc(m)}</span><span class="value">${Number(metrics[m]).toLocaleString()}</span></div>`
                )
                .join("")}
            </div>`;
          })
          .join("")
      : `<div class="empty">Per-post numbers land with tonight's 9 PM check.</div>`}
    <p class="muted">Numbers refresh twice a day, at 9 AM and 9 PM, from the daily analytics checks. Facebook Likes are the reactions across the Page's posts.</p>
    `;
}

// Tasks tab modes (David, Dec 4, 2026): three buttons switch what
// the tab shows. Clips = the day view (today/tomorrow swipe) with
// the outreach at the bottom. Priority clips = one single column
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
  if (cs && cs.actionable) return { tier: 0, reason: "Concept waiting on your approval" };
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
  view().innerHTML = `<h2 class="section-title">Tasks</h2>
    <div class="muted" style="margin-bottom:8px">${tasksMode === "priority"
      ? "Priority order: one column, the next clip that needs you is on top, by day and stage. Posted clips drop off this list. Work straight down."
      : tasksMode === "outreach"
        ? "Just the outreach. Work straight down: mark one done and it clears out, the next one is right there."
        : "Swipe sideways: today and tomorrow. Your outreach is at the bottom. When the clips and the outreach are both clear, you are done for the day."}</div>
    <div class="row" style="gap:8px; margin-bottom:12px">
      <button class="${tasksMode === "clips" ? "primary" : "ghost"}" id="mode-clips" style="flex:1">Clips</button>
      <button class="${tasksMode === "outreach" ? "primary" : "ghost"}" id="mode-outreach" style="flex:1">Outreach</button>
      <button class="${tasksMode === "priority" ? "primary" : "ghost"}" id="mode-priority" style="flex:1">Priority clips</button>
    </div>
    <div id="clip-days"${tasksMode === "clips" ? ` class="swipe"` : ""}></div>
    <div id="task-outreach"></div>`;

  const days = [todayISO(), addDaysISO(1)];
  const { data: slots } = await supa
    .from("slots")
    .select("*, songs(title)")
    .in("slot_date", days)
    .order("scheduled_at", { ascending: true });
  const clipMap = await clipsBySlot(slots || []);

  if (tasksMode === "priority") {
    // One single column, scroll down only, one clip at a time in
    // the order it needs David (David, Dec 4, 2026). Posted clips
    // drop off this list entirely: they need nothing, and the next
    // clip that needs him leads.
    const items = (slots || [])
      .map((s) => ({ s, clip: clipMap[s.id], ...clipPriority(s, clipMap[s.id]) }))
      .filter((it) => !(it.clip && it.clip.status === "posted"));
    items.sort((a, b) => a.tier - b.tier ||
      (new Date(a.s.scheduled_at || 0) - new Date(b.s.scheduled_at || 0)));
    $("#clip-days").innerHTML = items.length
      ? items.map(({ s, clip, reason }) => `
        <div class="muted" style="margin:16px 0 6px">${esc(dayLabel(s.slot_date, days.indexOf(s.slot_date)))} · ${esc(reason)}</div>
        ${slotCard(s, clip)}`).join("")
      : `<div class="empty">All caught up. Everything for today and tomorrow is posted &#10003;</div>`;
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

  // Tasks shows ONLY today and tomorrow (David, Dec 4, 2026): clips
  // further out live on the Calendar weekly view, not here.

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

  // Outreach at the bottom of Tasks (David, Dec 4, 2026): today's list
  // plus anything still pending from earlier days, so nothing hides in
  // the Community page. Same cards and buttons as the Community page.
  // In Outreach mode it is the whole tab.
  const { html, rows, openCount } = await tasksOutreachSection();
  const outEl = $("#task-outreach");
  if (outEl) {
    outEl.innerHTML = html;
    wireOutreachButtons(rows, () => renderTab(currentTab));
  }
  if (mo) mo.textContent = openCount ? `Outreach · ${openCount} open` : "Outreach · all done";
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
    await supa.from("clips").update({ status: "approved" }).eq("id", approve.dataset.approve);
    await logAction("approve", "clip", approve.dataset.approve, null);
    renderTab(currentTab);
  }
  if (deny) {
    await supa.from("clips").update({ status: "declined" }).eq("id", deny.dataset.deny);
    await logAction("note", "clip", deny.dataset.deny, "Declined from the Clips queue.");
    renderTab(currentTab);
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
    await supa.from("clips").update({ status: "approved" }).eq("id", id);
    await logAction("approve", "clip", id, "Approved by tapping the Approved stage on the status bar.");
    renderTab(currentTab);
  }
  const markScheduled = e.target.closest("[data-mark-scheduled]");
  if (markScheduled) {
    const id = markScheduled.dataset.markScheduled;
    await supa.from("clips").update({ status: "scheduled" }).eq("id", id);
    await logAction("scheduled", "clip", id, "Marked scheduled by tap in the app (self-scheduled in TikTok Studio).");
    renderTab(currentTab);
  }
  const sendEdit = e.target.closest("[data-send-edit]");
  if (sendEdit) {
    const id = sendEdit.dataset.sendEdit;
    const note = $(`#note-${id}`).value.trim();
    if (!note) return;
    await supa.from("clips").update({ status: "building" }).eq("id", id);
    await logAction("edit", "clip", id, note);
    renderTab(currentTab);
  }
  const conceptApprove = e.target.closest("[data-concept-approve]");
  if (conceptApprove) {
    await logAction("concept_approve", "clip", conceptApprove.dataset.conceptApprove, null);
    renderTab(currentTab);
  }
  const conceptDecline = e.target.closest("[data-concept-decline]");
  if (conceptDecline) {
    await logAction("concept_decline", "clip", conceptDecline.dataset.conceptDecline, null);
    renderTab(currentTab);
  }
  const conceptEdit = e.target.closest("[data-concept-edit]");
  if (conceptEdit) {
    const id = conceptEdit.dataset.conceptEdit;
    const { data: c } = await supa.from("clips").select("*").eq("id", id).single();
    if (!c) return;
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
    const caption = [
      $(`#ce-hook-${id}`).value.trim(),
      $(`#ce-body-${id}`).value.trim(),
      $(`#ce-tags-${id}`).value.trim(),
    ].filter(Boolean).join(" ");
    const pin = $(`#ce-pin-${id}`).value.trim();
    const note = $(`#ce-note-${id}`).value.trim();
    await supa.from("clips").update({ caption, pinned_comment: pin || null }).eq("id", id);
    await logAction("concept_edit", "clip", id, note || "Copy edited in the app.");
    renderTab(currentTab);
  }
});

// ---------------------------------------------------------------------------
// Calendar: today first. A horizontal swipe across the week starting
// today; past days below as the record of what posted.
// ---------------------------------------------------------------------------
async function renderCalendar() {
  view().innerHTML = `<h2 class="section-title">Calendar</h2>
    <div class="muted" style="margin-bottom:8px">Swipe sideways through the week, starting today.</div>
    <div id="cal-week" class="swipe"></div>
    <h2 class="section-title">History</h2>
    <div id="cal-history"></div>`;

  const week = [0, 1, 2, 3, 4, 5, 6].map((n) => addDaysISO(n));
  const { data: weekSlots } = await supa
    .from("slots")
    .select("*, songs(title)")
    .in("slot_date", week)
    .order("scheduled_at", { ascending: true });
  const weekMap = await clipsBySlot(weekSlots || []);
  $("#cal-week").innerHTML = week.map((iso, i) => {
    const day = (weekSlots || []).filter((s) => s.slot_date === iso);
    return `
      <section class="day-col">
        <h3 class="day-head">${esc(dayLabel(iso, i))}</h3>
        ${day.length
          ? day.map((s) => slotCard(s, weekMap[s.id])).join("")
          : `<div class="empty">Nothing planned.</div>`}
      </section>`;
  }).join("");

  const { data: past } = await supa
    .from("slots")
    .select("*, songs(title)")
    .lt("slot_date", todayISO())
    .order("slot_date", { ascending: false })
    .order("scheduled_at", { ascending: true })
    .limit(120);
  if (!past || !past.length) {
    $("#cal-history").innerHTML = `<div class="empty">Nothing posted yet.</div>`;
    return;
  }
  const pastMap = await clipsBySlot(past);
  const byDate = {};
  for (const s of past) (byDate[s.slot_date] ||= []).push(s);
  $("#cal-history").innerHTML = Object.entries(byDate).map(([date, day]) => `
    <h3 class="section-title">${esc(dayLabel(date, -1))}</h3>
    ${day.map((s) => slotCard(s, pastMap[s.id])).join("")}`).join("");
}

// ---------------------------------------------------------------------------
// Decisions: Recorded -> Fulfilled (by Muse) -> cleared
// ---------------------------------------------------------------------------
async function renderDecisions() {
  view().innerHTML = `<h2 class="section-title">Decisions</h2><div id="dec-list"></div>`;
  const [{ data: decisions }, { data: profiles }] = await Promise.all([
    supa.from("decisions").select("*")
      .not("status", "in", '("cleared","archived")')
      .order("created_at", { ascending: false }),
    supa.from("profiles").select("id, display_name, avatar_data"),
  ]);
  const names = {};
  const avatars = {};
  (profiles || []).forEach((p) => { names[p.id] = p.display_name; avatars[p.id] = p.avatar_data; });
  const bodyHtml = (d) => d.body ? `<div>${esc(d.body).replace(/\n/g, "<br>")}</div>` : "";
  const stamp = (d) => d.decided_by
    ? `<div class="muted"><span class="msg-head">${avatarHTML(names[d.decided_by], avatars[d.decided_by], "sm")}Decided by ${esc(names[d.decided_by] || "…")} · ${new Date(d.decided_at).toLocaleString()}</span></div>` : "";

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
      <textarea id="msg-body" rows="2" placeholder="Message…"></textarea>
      <button class="primary" type="submit">Send</button>
    </form>
    <div id="react-picker" class="react-picker hidden">
      ${REACTION_EMOJIS.map((e) => `<button type="button" class="react-opt" data-emoji="${e}">${e}</button>`).join("")}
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
    .select("*, profiles(display_name, avatar_data)")
    .order("created_at", { ascending: true })
    .limit(200);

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

  // Resolve each message's card reference into a real label (what the card
  // actually is) so the chip in the thread says what it points at.
  const refLabels = {};
  const refTabs = { slot: "calendar", clip: "clips", decision: "decisions", update: "updates", outreach: "outreach", comment: "outreach" };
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
          <span class="msg-head">${avatarHTML(m.profiles?.display_name, m.profiles?.avatar_data, "md")}<strong>${esc(m.profiles?.display_name || "…")}</strong></span>
          <span class="msg-time">${esc(fmtMsgTime(m.created_at))}</span>
          ${m.card_type === "message" ? (quoted
            ? `<button class="quote" type="button" data-quotejump="${quoted.id}"><strong>${esc(quoted.profiles?.display_name || "…")}</strong> · ${esc(quoted.body.slice(0, 80))}</button>`
            : `<div class="quote">Original message deleted</div>`) : ""}
          <div>${esc(m.body)}</div>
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
        name: target.profiles?.display_name || "…",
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

  // Reactions: double-tap a bubble to heart it, press and hold for
  // the picker, tap a chip to toggle yours (David, Dec 4, 2026).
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
    let lastTapAt = 0, pressTimer = null, sx = 0, sy = 0, moved = false;
    el.addEventListener("pointerdown", (e) => {
      sx = e.clientX; sy = e.clientY; moved = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => { if (!moved) { closeSwipe(el); openPicker(mid); } }, 480);
    });
    el.addEventListener("pointermove", (e) => {
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        moved = true;
        clearTimeout(pressTimer);
      }
    });
    el.addEventListener("pointerup", () => {
      clearTimeout(pressTimer);
      if (moved) { lastTapAt = 0; return; }
      const now = Date.now();
      if (now - lastTapAt < 320) { lastTapAt = 0; toggleReaction(mid, "👍"); }
      else lastTapAt = now;
    });
    el.addEventListener("pointercancel", () => clearTimeout(pressTimer));
  });

  $("#msg-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = $("#msg-body").value.trim();
    if (!body) return;
    await supa.from("messages").insert({
      sender_id: session.user.id,
      body,
      card_type: pendingReply ? "message" : (pendingCardRef?.card_type ?? null),
      card_id: pendingReply ? pendingReply.id : (pendingCardRef?.card_id ?? null),
    });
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
// Weekly Plan (reached from More): the week ahead rendered from the
// slots themselves, day by day. It is for looking, not approving; David
// asked to stop reviewing weekly plans, so Muse keeps the plan in the
// background and approvals happen on the daily cards in Clips.
async function renderPlan() {
  view().innerHTML = `<h2 class="section-title">Weekly Plan</h2>
    <div class="empty">Loading the week...</div>`;
  const days = Array.from({ length: 7 }, (_, i) => addDaysISO(i));
  const { data: slots } = await supa
    .from("slots")
    .select("*, songs(title, album)")
    .in("slot_date", days)
    .order("scheduled_at", { ascending: true });
  const clipMap = await clipsBySlot(slots || []);
  const fmt = (iso) => new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  view().innerHTML = `
    <h2 class="section-title">Weekly Plan</h2>
    <p class="muted" style="margin-bottom:12px">${fmt(days[0])} to ${fmt(days[6])}. What is coming, day by day. Approvals happen on the daily cards in Tasks.</p>
    ${days.map((iso, i) => {
      const day = (slots || []).filter((s) => s.slot_date === iso);
      return `
      <section class="plan-day ${i === 0 ? "plan-today" : ""}">
        <h3 class="day-head">${esc(dayLabel(iso, i))}</h3>
        ${day.length ? day.map((s) => {
          const c = clipMap[s.id];
          const cs = c ? conceptState(c) : null;
          return `
          <div class="plan-row">
            <span class="plan-time">${esc(s.time_label || "")}</span>
            <span class="plan-main">
              <strong>${esc(s.songs?.title || "Slot")}</strong>
              <span class="muted">${esc(s.songs?.album || "")} · ${esc(s.platform || "")} ${esc(s.slot_type || "")}</span>
            </span>
            ${cs && cs.actionable ? `<span class="pill pill-ready">Concept review</span>` : statusPill(s.status)}
          </div>`;
        }).join("") : `<div class="empty">Nothing planned yet.</div>`}
      </section>`;
    }).join("")}`;
}

// App Updates (reached from More, under Archived decisions): a plain
// log of what changed in the app, newest first, so both brothers can
// see the features as they land (David, Dec 2, 2026). Only important
// changes get an entry: new functionality, fixes that change how
// something works, anything David or Matthew need to know or do.
// Pure cosmetic cleanups do NOT get an entry (David, Dec 2, 2026).
const APP_UPDATES = [
  { id: "2026-12-04-tasks-modes", title: "Tasks has three modes: Clips, Outreach, Priority clips", date: "Dec 4, 2026",
    body: "The big red Clips button is gone; it only scrolled you to the clips. In its place, three mode buttons sit at the top of Tasks. Clips is the day view you know. Priority clips is the single column ordered by what needs you next, starting at the top, posted clips off the list. Outreach shows only the outreach list with the videos hidden, so you can clear it without distraction. Switching modes starts you at the top of the new view." },
  { id: "2026-12-04-priority-next", title: "Priority clips leads with the next one", date: "Dec 4, 2026",
    body: "Two fixes to Priority clips. Tapping it now lands you at the top of the priority list instead of restoring your old scroll spot mid-list, and clips that are already posted drop off the list completely, so the first card is always the next clip that actually needs you. The list is one single column: scroll down, one at a time." },
  { id: "2026-12-04-priority-clips", title: "Priority clips on Tasks", date: "Dec 4, 2026",
    body: "The Tasks tab has a new button layout: one big Clips button on top, with Outreach and Priority clips side by side under it. Tap Priority clips and the tab drops the day swipe for a single list in the order things need you: clips and concepts waiting on your review first, then approved clips ready to schedule, then anything not requested yet, with building, scheduled, and posted settling below, each labeled with its day and what it is waiting on. Work straight down the list. Tap Priority clips again to go back to the day view." },
  { id: "2026-12-04-outreach-flow", title: "Outreach on Tasks: done means gone, and you stay put", date: "Dec 4, 2026",
    body: "On the Tasks tab, marking an outreach card done now clears it out of the list and you stay right where you are, with the next card in front of you, instead of being sent to the top. The progress count at the top of the section still tracks how many are done, and the Community page keeps the done cards in case you need Undo. The same stay-where-you-are fix now covers the Community page and decision votes too, which were quietly re-loading without it." },
  { id: "2026-12-04-keep-place-actions", title: "Acting on a card keeps your place", date: "Dec 4, 2026",
    body: "Fixed for real this time: tapping anything on a card, Approve, an edit, a stage tap, Mark done on outreach, records the action and you stay right where you were. The app now remembers which day you were swiped to and which card you were on, and settles you back on that same card instead of sending you to the top or back to the first day." },
  { id: "2026-12-04-reactions", title: "Reactions in Brother Talk", date: "Dec 4, 2026",
    body: "You can react to messages now. Double-tap a message bubble to give it a thumbs up, or press and hold a bubble to pick from ❤️ 👍 🔥 🙏 😂 😮. Reactions show as small chips under the message with a count, and tapping a chip adds or removes yours." },
  { id: "2026-12-04-chat-no-ptr", title: "Scrolling chat no longer triggers a refresh", date: "Dec 4, 2026",
    body: "In Brother Talk, scrolling up to read older messages no longer gets mistaken for a pull-to-refresh. The message list handles its own scrolling now; pull-to-refresh still works on the other screens." },
  { id: "2026-12-04-chat-like-messaging", title: "Brother Talk works like a messaging app", date: "Dec 4, 2026",
    body: "The Chat screen is now fixed like a regular messaging app: it opens at the newest message, the messages scroll inside the screen, and the input box stays pinned at the bottom. The timestamps on messages are smaller and shorter too, just the time for today and the date plus time for older days, so the name line no longer looks cramped." },
  { id: "2026-12-04-stay-in-place", title: "The app keeps your place", date: "Dec 4, 2026",
    body: "Three fixes in one. Tapping a Home alert or a notification now waits for the card and lands on the exact card it names, checking the Calendar too when the clip is further out than tomorrow. Pulling down to refresh reloads the app but brings you back to the same tab you were on. And acting on a clip card, requesting, adding an edit, or tapping Approve or Scheduled on the status bar, now keeps you right where you were on the page instead of jumping to the top." },
  { id: "2026-12-04-edit-bubble-cleaner", title: "Cleaner edit bubble", date: "Dec 4, 2026",
    body: "The edit bubble on clip cards no longer spells out a name in text. The profile picture is bigger and says who it was, and the bubble now shows when that edit was posted, next to the note." },
  { id: "2026-12-04-reply-on-swipe", title: "Reply hides until you swipe", date: "Dec 4, 2026",
    body: "In Brother Talk, the Reply button no longer sits next to every message, where it was easy to tap by accident while scrolling. It stays hidden and only appears when you swipe a message to the left. Delete on your own messages works the same way." },
  { id: "2026-12-04-no-request-on-review", title: "Fixed: Request clip on review cards", date: "Dec 4, 2026",
    body: "The Request clip button no longer shows on a card that already has a clip, so a card in Clip review keeps just its review buttons. Tapping it used to risk resetting the card back to the start; now the button only appears on empty slots that still need a clip requested." },
  { id: "2026-12-04-tasks-today-tomorrow", title: "Tasks is just today and tomorrow", date: "Dec 4, 2026",
    body: "Tasks now shows only today and tomorrow. The extra in-progress clips are gone from this tab; anything further out lives on the Calendar weekly view, like before. And a day finishes when its clips are posted, since you post them yourselves now: once every clip for the day is posted, the day gets a check mark and clears to one line, and tomorrow carries on." },
  { id: "2026-12-04-tasks-tab", title: "Clips is now Tasks", date: "Dec 4, 2026",
    body: "The Clips tab is now Tasks. Two buttons at the very top let you jump straight to the clips or straight to the outreach. The clips are today and tomorrow, the ones that need your approval. The outreach is today's ten plus anything still open from earlier days, so nothing hides in the Community page. When the clips and the outreach are both clear, you are done for the day. The Calendar is still there as the backup view." },
  { id: "2026-12-04-home-alerts-sorted", title: "Home alerts in time order", date: "Dec 4, 2026",
    body: "The alerts on Home are now sorted by when they need you: the soonest slot on top, later ones below, by date and time. Work the list top to bottom and you are working in priority order." },
  { id: "2026-12-04-profile-pictures", title: "Profile pictures", date: "Dec 4, 2026",
    body: "In More > Your profile you can now upload a picture, a photo or a GIF. It shows next to your name in the header, beside your messages in Brother Talk, and on edit bubbles and decision cards, anywhere your name or colored circle showed before." },
  { id: "2026-12-04-clip-thumbnails", title: "Thumbnails on every clip", date: "Dec 4, 2026",
    body: "Clip cards now show a real frame from the video as a thumbnail, so you can see and remember each clip at a glance instead of a black box. Tap the video whenever you want to play it." },
  { id: "2026-12-03-ptr-hard-refresh", title: "Pull to refresh now really refreshes", date: "Dec 3, 2026",
    body: "Pulling down from the top of any tab now reloads the whole app, newest version and fresh data together, the same as tapping the Home banner. Before, the pull only reloaded the tab's data, so app updates never arrived that way." },
  { id: "2026-12-03-scheduled-no-caption-even-stages", title: "Scheduled cards drop Copy caption, status bar is even", date: "Dec 3, 2026",
    body: "Once a clip is scheduled, its caption is already in TikTok Studio, so Scheduled cards now keep just Download clip and Copy pinned comment, same as Posted. And the status bar pills are all one even size now, including the tappable Approved and Scheduled bubbles." },
  { id: "2026-12-03-community-first", title: "Community outreach comes first", date: "Dec 3, 2026",
    body: "Community is now the first entry in More, and inside the Community page, Today's outreach sits at the top, above the review queue and the latest comments, so you can clear the day's outreach first and get to comments after." },
  { id: "2026-12-03-buttons-match-stage", title: "Card buttons now match the stage", date: "Dec 3, 2026",
    body: "Each clip card now shows only what its stage needs. While a clip is building, there is no Edit button, so two edits can never pile up on the same clip. And once a post is live, its card keeps just Download clip and Copy pinned comment: Copy caption, the Rebuilding note, and the Last edit bubble are gone, because that stage is done." },
  { id: "2026-12-03-clean-building-card", title: "Clean cards while a clip builds", date: "Dec 3, 2026",
    body: "While a clip is building or rebuilding, its card stays clean: just the blue Rebuilding note and the Last edit bubble, no buttons. When the clip comes back, the Copy caption and Copy pinned comment buttons return, the Approved bubble on the status bar lights up for approval, and Edit is now a small pencil button." },
  { id: "2026-12-03-approve-stage-tap", title: "Approve from the status bar, roomier edit bubble", date: "Dec 3, 2026",
    body: "The big Approve button is gone. To approve a clip in review, tap the Approved bubble on its status bar, the same way the Scheduled bubble works. The Last edit bubble now takes the full width of the card so the note is easy to read, and while a clip is rebuilding, the Edit button steps aside until the new version lands." },
  { id: "2026-12-03-self-schedule-tap", title: "Tap Scheduled when you schedule a clip", date: "Dec 3, 2026",
    body: "Since you schedule the TikTok posts yourselves for now, the Scheduled step on an approved clip's status bar is now a button with a dashed outline. Tap it right after you schedule the post in TikTok Studio and the card registers as Scheduled. Muse then double-checks the post went live at its slot time and moves the card to Posted." },
  { id: "2026-12-03-alert-deep-links-ptr", title: "Alerts land on the exact card, and pull to refresh", date: "Dec 3, 2026",
    body: "Tapping a Home alert now takes you straight to the exact card it names, the right day and the right clip, and flashes its outline so you see where you landed. And on every tab, pull down from the top of the screen to refresh that page, just like other apps." },
  { id: "2026-12-03-edit-history", title: "Edit history on every clip", date: "Dec 3, 2026",
    body: "The Download button now appears only when the clip on the card is the latest ready version. Submit an edit and it disappears until the rebuilt clip lands, so nobody downloads an outdated file by mistake. Next to it, a bubble shows the last edit and who made it; tap it to see the clip's full edit history with times." },
  { id: "2026-12-02-muse-in-brother-talk", title: "Muse is in Brother Talk", date: "Dec 2, 2026",
    body: "Tag @Muse in any Brother Talk message and Muse replies right in the chat, in violet bubbles under the name Muse. Ask a question, request a change, or pull Muse into the conversation without leaving the app." },
  { id: "2026-12-02-community-page", title: "The Community page", date: "Dec 2, 2026",
    body: "Community Outreach grew into the Community page, the Community Manager's home in the app. At the top: today's counts. Then Needs your review, where comments the manager held back wait with a draft reply and Approve or Skip buttons. Then the latest comments with what the manager did about each one. Your daily outreach 10 are still there underneath." },
  { id: "2026-12-02-community-outreach", title: "Community Outreach, in More", date: "Dec 2, 2026",
    body: "More now has Community Outreach: every morning the Community Manager lines up 10 accounts in our lane, each with a link to a specific post and a suggested comment. Copy the comment, tap through to the post, paste it, like the post, then mark it Done. A few minutes a day of showing up in the community, already picked out for you." },
  { id: "2026-12-02-scheduled-stage", title: "Scheduled shows on the bar", date: "Dec 2, 2026",
    body: "When a post is scheduled, by Muse or by hand in TikTok Studio, its card now moves to the Scheduled step on the status bar instead of sitting at Approved." },
  { id: "2026-12-02-archive-fix", title: "Fixed: archiving decisions", date: "Dec 2, 2026",
    body: "Archiving a decision card was not saving on the back end, so the card stayed on the board. That is fixed now, and the app will say so plainly if a save ever fails instead of failing quietly." },
  { id: "2026-12-02-screen-name", title: "Set your screen name", date: "Dec 2, 2026",
    body: "More > Settings now has a Your profile card where you can change the name shown around the app, in the header, in Brother Talk, and on cards. Matthew, yours currently shows as your email address; set it to Matthew there." },
  { id: "2026-12-02-app-icon", title: "App icon fills the square", date: "Dec 2, 2026",
    body: "The home screen icon no longer shows white corners around the round logo. It now uses the full logo art edge to edge, so the whole icon is covered. Remove the old home screen shortcut and add it again to pick up the new icon." },
  { id: "2026-12-02-talk-bubbles", title: "Talk about any update", date: "Dec 2, 2026",
    body: "Every App Update card now carries the talk bubble, like the clip and decision cards, so either brother can pull an update straight into Brother Talk and discuss it. Archived decision cards have the bubble too." },
  { id: "2026-12-02-system-theme", title: "System theme, redesigned", date: "Dec 2, 2026",
    body: "The light theme is now a clean modern design with the studio photo removed, solid white cards on a soft backdrop. The theme switch in More > Appearance now reads CCC and System." },
  { id: "2026-12-02-copy-buttons", title: "Copy buttons on clip cards", date: "Dec 2, 2026",
    body: "Every clip card now has Copy caption and Copy pinned comment next to Download clip, so a caption can be pasted straight into TikTok Studio when scheduling a post by hand." },
  { id: "2026-12-02-notifications", title: "Notifications are ready", date: "Dec 2, 2026",
    body: "The last piece behind the Notifications switch in More > Settings is in place. Flip it on and your phone buzzes when the other brother posts in Brother Talk, or when a card needs your approval." },
  { id: "2026-12-01-status-bar", title: "Status bar on every card", date: "Dec 1, 2026",
    body: "Cards now show the whole journey: Concept requested, Concept review, Building, Clip review, Approved, Scheduled, Posted. Finished steps stay lit, so you can see where a post is and what comes next at a glance." },
  { id: "2026-12-01-concepts", title: "Concepts before clips", date: "Dec 1, 2026",
    body: "Every post now starts as a concept on its card, the video idea plus the full caption, hashtags, and pinned comment, for one approval before anything gets built. The finished clip comes back to the same card for a final approval." },
  { id: "2026-12-01-decision-verdicts", title: "Decision cards got verdicts", date: "Dec 1, 2026",
    body: "Decision cards now carry Yes, Nope, and Edit buttons, so the actual call is recorded, not just that someone decided. Swipe a card left to archive or delete it; archived decisions live under More." },
  { id: "2026-12-01-password-signin", title: "Password sign-in", date: "Dec 1, 2026",
    body: "Sign-in now leads with email and password. Set yours once under More > Your password and skip the email link; the link stays as a backup, with a forgot-password reset." },
  { id: "2026-12-01-launch", title: "The app opens its doors", date: "Dec 1, 2026",
    body: "First version of the CCC app: Home with live numbers, Clips, Calendar, Decisions, Brother Talk, and More, wrapped in the studio look with dark and light themes. Tag a message @decision in Brother Talk and it becomes a decision card." },
];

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

  view().innerHTML = `
    <h2 class="section-title">Community</h2>
    <p class="muted" style="margin-bottom:12px">Today so far: ${commsToday.length} comments handled &middot; ${repliesToday} replies sent &middot; ${reactionsToday} reactions given${held.length ? ` &middot; <strong>${held.length} waiting on you</strong>` : ""}.</p>
    <h2 class="section-title">Today's outreach</h2>
    <p class="muted" style="margin-bottom:12px">Ten accounts a day, picked by the Community Manager. Copy the comment, tap through to the post, paste it, like the post, then mark it done. <strong>${doneCount} of ${todays.length} done today.</strong></p>
    ${todays.length ? todays.map(card).join("") : `<div class="empty">Today's list is not in yet. It lands with the morning check, around 9 AM.</div>`}
    ${leftovers.length ? `<h2 class="section-title">Still open from earlier days</h2>` + leftovers.map(card).join("") : ""}
    ${held.length ? `<h2 class="section-title">Needs your review</h2>` + held.map(heldCard).join("") : ""}
    ${latest.length ? `<h2 class="section-title">Latest comments</h2>` + latest.map(commentCard).join("") : ""}`;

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
      <span><strong>Community</strong><br><span class="muted">Today's outreach, your review queue, and comments</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="analytics">
      <span><strong>Analytics</strong><br><span class="muted">The detailed numbers behind Home</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="plan">
      <span><strong>Weekly Plan</strong><br><span class="muted">The week ahead, day by day</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="archived">
      <span><strong>Archived decisions</strong><br><span class="muted">Decisions you archived, kept here</span></span>
      <span class="alert-arrow">›</span>
    </div>
    <div class="alert-row" data-goto="updates">
      <span><strong>App Updates</strong><br><span class="muted">What changed in the app, newest first</span></span>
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

init();
