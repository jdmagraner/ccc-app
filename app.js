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
// ===========================================================================

const configured =
  !SUPABASE_URL.includes("PASTE_") && !SUPABASE_ANON_KEY.includes("PASTE_");

const supa = configured
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let session = null;
let profile = null;
let currentTab = "home";
let pendingCardRef = null; // { card_type, card_id, label } set by a talk button

const $ = (sel) => document.querySelector(sel);
const view = () => $("#view");

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
async function init() {
  if (!configured) {
    $("#signin-status").textContent =
      "Not connected yet: the Supabase URL and anon key still need to be pasted into app.js (see README).";
    return;
  }
  const { data } = await supa.auth.getSession();
  session = data.session;
  supa.auth.onAuthStateChange((_event, s) => {
    session = s;
    renderShell();
  });
  renderShell();
}

async function renderShell() {
  if (!session) {
    $("#auth-screen").classList.remove("hidden");
    $("#app-shell").classList.add("hidden");
    return;
  }
  $("#auth-screen").classList.add("hidden");
  $("#app-shell").classList.remove("hidden");
  await loadProfile();
  $("#who").textContent = profile ? profile.display_name : session.user.email;
  renderTab(currentTab);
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

async function signOut() {
  await supa.auth.signOut();
}

// ---------------------------------------------------------------------------
// Navigation (bottom dock)
// ---------------------------------------------------------------------------
document.querySelectorAll(".dock-btn").forEach((btn) => {
  btn.addEventListener("click", () => renderTab(btn.dataset.tab));
});

function renderTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".dock-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab)
  );
  ({ home: renderHome, clips: renderClips, calendar: renderCalendar,
     decisions: renderDecisions, chat: renderChat, more: renderMore })[tab]();
}

// Every card gets a talk button: it attaches that card to the next
// Brother Talk message and jumps to the Chat tab.
function talkButton(cardType, cardId, label) {
  return `<button class="ghost small" data-talk="${cardType}|${cardId}|${esc(label)}">Talk</button>`;
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-talk]");
  if (!t) return;
  const [card_type, card_id, label] = t.dataset.talk.split("|");
  pendingCardRef = { card_type, card_id, label };
  renderTab("chat");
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

function statusPill(status) {
  const s = String(status || "planned");
  return `<span class="pill pill-${esc(s)}">${esc(s)}</span>`;
}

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
      const { data: dl } = await supa.storage
        .from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
      if (dl?.signedUrl) c._downloadUrl = dl.signedUrl;
    }
  }));
  return map;
}

function slotCard(s, clip) {
  slotsCache[s.id] = s;
  const name = s.songs?.title || "Slot";
  return `
    <div class="card">
      <div class="row between">
        <h3>${esc(s.time_label || "")} — ${esc(name)}</h3>
        ${talkButton("slot", s.id, name)}
      </div>
      <div class="muted">${esc(s.platform || "")} · ${esc(s.slot_type)} · ${statusPill(s.status)}</div>
      ${clip ? `<div class="muted" style="margin-top:6px">Clip: ${statusPill(clip.status)}</div>` : ""}
      ${clip?._signedUrl ? `<video controls preload="metadata" src="${clip._signedUrl}"></video>` : ""}
      ${clip?._downloadUrl ? `
        <div class="row" style="margin-top:10px">
          <a class="btn ghost" href="${clip._downloadUrl}">Download clip</a>
        </div>` : ""}
      ${s.status === "planned" ? `
        <div class="row" style="margin-top:10px">
          <button class="primary small" data-request="${s.id}">${s.slot_type === "story" ? "Request story" : "Request clip"}</button>
        </div>` : ""}
      ${clip && clip.status === "ready" ? `
        <div class="row" style="margin-top:10px">
          <button class="primary" data-approve="${clip.id}">Approve</button>
          <button class="ghost" data-deny="${clip.id}">Deny</button>
          <button class="ghost" data-edit="${clip.id}">Edit</button>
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
// Home: today + Live Numbers
// ---------------------------------------------------------------------------
async function renderHome() {
  view().innerHTML = `<h2 class="section-title">Today</h2><div id="home-slots"></div>
    <h2 class="section-title">Live Numbers</h2><div id="home-numbers" class="numbers"></div>`;

  const { data: slots } = await supa
    .from("slots")
    .select("*, songs(title)")
    .eq("slot_date", todayISO())
    .order("scheduled_at", { ascending: true });

  const clipMap = await clipsBySlot(slots || []);
  $("#home-slots").innerHTML = slots && slots.length
    ? slots.map((s) => slotCard(s, clipMap[s.id])).join("")
    : `<div class="empty">Nothing scheduled for today yet.</div>`;

  const { data: nums } = await supa.from("live_numbers").select("*");
  const platforms = [...new Set((nums || []).map((n) => n.platform))];
  $("#home-numbers").innerHTML = platforms.length
    ? platforms.map((p) => `
      <div class="card number-card">
        <div class="muted">${esc(p)}</div>
        ${(nums.filter((n) => n.platform === p).map((n) =>
          `<div>${esc(n.metric)} <span class="value">${esc(n.value)}</span></div>`).join(""))}
      </div>`).join("")
    : `<div class="empty">No numbers yet. They appear here once Muse's analytics runs start writing them.</div>`;
}

// ---------------------------------------------------------------------------
// Clips: the production queue (work in progress)
// ---------------------------------------------------------------------------
const CLIP_STAGES = ["requested", "building", "ready", "approved"];

async function renderClips() {
  view().innerHTML = `<h2 class="section-title">Clips queue</h2><div id="clip-list"></div>`;
  const { data: clips } = await supa
    .from("clips")
    .select("*, songs(title)")
    .in("status", CLIP_STAGES)
    .order("created_at", { ascending: false });

  if (!clips || !clips.length) {
    $("#clip-list").innerHTML = `<div class="empty">No clips in the queue. Request one from a slot and it lands here.</div>`;
    return;
  }

  const cards = [];
  for (const c of clips) {
    let video = "";
    if (c.storage_path) {
      const { data } = await supa.storage
        .from("clips").createSignedUrl(c.storage_path, 3600);
      if (data?.signedUrl) video = `<video controls preload="metadata" src="${data.signedUrl}"></video>`;
      const { data: dl } = await supa.storage
        .from("clips").createSignedUrl(c.storage_path, 3600, { download: true });
      if (dl?.signedUrl) video += `
        <div class="row" style="margin-top:10px">
          <a class="btn ghost" href="${dl.signedUrl}">Download clip</a>
        </div>`;
    }
    cards.push(`
      <div class="card">
        <div class="row between">
          <h3>${esc(c.title)}</h3>${talkButton("clip", c.id, c.title)}
        </div>
        <div class="muted">${esc(c.songs?.title || "")} · ${statusPill(c.status)}</div>
        ${video}
        ${c.status === "ready" ? `
          <div class="row" style="margin-top:10px">
            <button class="primary" data-approve="${c.id}">Approve</button>
            <button class="ghost" data-deny="${c.id}">Deny</button>
            <button class="ghost" data-edit="${c.id}">Edit</button>
          </div>
          <div id="edit-${c.id}"></div>` : ""}
      </div>`);
  }
  $("#clip-list").innerHTML = cards.join("");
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
  const sendEdit = e.target.closest("[data-send-edit]");
  if (sendEdit) {
    const id = sendEdit.dataset.sendEdit;
    const note = $(`#note-${id}`).value.trim();
    if (!note) return;
    await supa.from("clips").update({ status: "building" }).eq("id", id);
    await logAction("edit", "clip", id, note);
    renderTab(currentTab);
  }
});

// ---------------------------------------------------------------------------
// Calendar: the record. Today first, past days as the archive.
// ---------------------------------------------------------------------------
async function renderCalendar() {
  view().innerHTML = `<h2 class="section-title">Calendar</h2><div id="cal-list"></div>`;
  const { data: slots } = await supa
    .from("slots")
    .select("*, songs(title)")
    .order("slot_date", { ascending: false })
    .order("scheduled_at", { ascending: true })
    .limit(120);

  if (!slots || !slots.length) {
    $("#cal-list").innerHTML = `<div class="empty">No slots yet. As days are planned and posted, they are kept here as the record.</div>`;
    return;
  }
  const clipMap = await clipsBySlot(slots);
  const byDate = {};
  for (const s of slots) (byDate[s.slot_date] ||= []).push(s);
  $("#cal-list").innerHTML = Object.entries(byDate).map(([date, day]) => `
    <h3 class="section-title">${date === todayISO() ? "Today — " : ""}${esc(date)}</h3>
    ${day.map((s) => slotCard(s, clipMap[s.id])).join("")}`).join("");
}

// ---------------------------------------------------------------------------
// Decisions: Recorded -> Fulfilled (by Muse) -> cleared
// ---------------------------------------------------------------------------
async function renderDecisions() {
  view().innerHTML = `<h2 class="section-title">Decisions</h2><div id="dec-list"></div>`;
  const { data: decisions } = await supa
    .from("decisions")
    .select("*")
    .neq("status", "cleared")
    .order("created_at", { ascending: false });

  $("#dec-list").innerHTML = decisions && decisions.length
    ? decisions.map((d) => `
      <div class="card">
        <div class="row between">
          <h3>${esc(d.title)}</h3>
          ${d.card_type ? talkButton(d.card_type, d.card_id, d.title) : ""}
        </div>
        ${d.body ? `<div>${esc(d.body)}</div>` : ""}
        <div class="muted">Status: ${esc(d.status)}</div>
        <div class="row" style="margin-top:8px">
          ${d.status === "pending"
            ? `<button class="primary" data-decide="${d.id}">Record my decision</button>` : ""}
          ${d.status === "fulfilled"
            ? `<button class="ghost" data-clear="${d.id}">Clear</button>` : ""}
        </div>
      </div>`).join("")
    : `<div class="empty">Nothing waiting on a decision.</div>`;
}

document.addEventListener("click", async (e) => {
  const decide = e.target.closest("[data-decide]");
  const clear = e.target.closest("[data-clear]");
  if (decide) {
    await supa.from("decisions").update({
      status: "recorded", decided_by: session.user.id, decided_at: new Date().toISOString(),
    }).eq("id", decide.dataset.decide);
    await logAction("pick", "decision", decide.dataset.decide, null);
    renderDecisions();
  }
  if (clear) {
    await supa.from("decisions").update({ status: "cleared" }).eq("id", clear.dataset.clear);
    renderDecisions();
  }
});

// ---------------------------------------------------------------------------
// Chat: Brother Talk inside the app, with card references
// ---------------------------------------------------------------------------
async function renderChat() {
  view().innerHTML = `
    <h2 class="section-title">Brother Talk</h2>
    <div id="ref-chip"></div>
    <div id="msg-list"></div>
    <form id="msg-form" class="row">
      <textarea id="msg-body" rows="2" placeholder="Message…"></textarea>
      <button class="primary" type="submit">Send</button>
    </form>`;

  if (pendingCardRef) {
    $("#ref-chip").innerHTML = `
      <div class="card row between">
        <span>Talking about: <strong>${esc(pendingCardRef.label)}</strong></span>
        <button class="ghost small" id="ref-clear" type="button">Remove</button>
      </div>`;
    $("#ref-clear").addEventListener("click", () => { pendingCardRef = null; renderChat(); });
  }

  const { data: msgs } = await supa
    .from("messages")
    .select("*, profiles(display_name)")
    .order("created_at", { ascending: true })
    .limit(200);

  $("#msg-list").innerHTML = msgs && msgs.length
    ? msgs.map((m) => `
      <div class="msg">
        <strong>${esc(m.profiles?.display_name || "…")}</strong>
        <span class="muted">${new Date(m.created_at).toLocaleString()}</span>
        <div>${esc(m.body)}</div>
        ${m.card_type ? `<span class="ref">Re: ${esc(m.card_type)}</span>` : ""}
      </div>`).join("")
    : `<div class="empty">No messages yet. Say hello.</div>`;

  $("#msg-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = $("#msg-body").value.trim();
    if (!body) return;
    await supa.from("messages").insert({
      sender_id: session.user.id,
      body,
      card_type: pendingCardRef?.card_type ?? null,
      card_id: pendingCardRef?.card_id ?? null,
    });
    pendingCardRef = null;
    renderChat();
  });
}

// ---------------------------------------------------------------------------
// More: profile, theme, catalog count, settings, links out
// ---------------------------------------------------------------------------
async function renderMore() {
  const { count } = await supa
    .from("songs").select("*", { count: "exact", head: true });
  view().innerHTML = `
    <h2 class="section-title">More</h2>
    <div class="card">
      <h3>Signed in as ${esc(profile?.display_name || session.user.email)}</h3>
      <div class="muted">${esc(session.user.email)} · ${esc(profile?.role || "member")}</div>
      <div class="row" style="margin-top:10px">
        <button class="ghost" id="theme-btn">Switch light / dark</button>
        <button class="ghost" id="signout-btn">Sign out</button>
      </div>
    </div>
    <div class="card">
      <h3>Catalog</h3>
      <div class="muted">${count ?? 0} songs. Full catalog browsing lands in a later phase.</div>
    </div>
    <div class="card">
      <h3>Creative Hub</h3>
      <div class="muted">Ideas and the Creation Studio live here in a later phase.</div>
    </div>`;
  $("#theme-btn").addEventListener("click", () => {
    const html = document.documentElement;
    html.dataset.theme = html.dataset.theme === "dark" ? "light" : "dark";
  });
  $("#signout-btn").addEventListener("click", signOut);
}

init();
