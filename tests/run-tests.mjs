// CCC app regression tests: one check per bug that already bit us.
// Plain Node, no dependencies. Run: node tests/run-tests.mjs
// Every test names the incident it guards so a future failure explains
// itself. Static checks only; live data checks live in smoke.mjs.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const app = read("app.js");
const index = read("index.html");
const sw = read("sw.js");

let passed = 0, failed = 0;
function test(name, incident, fn) {
  try {
    fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     guards: ${incident}\n     ${e.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function includes(hay, needle, msg) {
  assert(hay.includes(needle), msg || `missing expected code: ${needle.slice(0, 80)}`);
}
function excludes(hay, needle, msg) {
  assert(!hay.includes(needle), msg || `found code that must not come back: ${needle.slice(0, 80)}`);
}

test("app.js parses", "a syntax slip shipped live would blank the app for both brothers", () => {
  execFileSync("node", ["--check", join(root, "app.js")]);
});

test("index.html version tags agree", "Dec 4: mismatched tags meant the phone cached old code and fixes 'didn't take'", () => {
  const tags = [...index.matchAll(/\?v=([0-9]{8}-\d+)/g)].map((m) => m[1]);
  assert(tags.length >= 2, `expected at least 2 version tags, found ${tags.length}`);
  assert(new Set(tags).size === 1, `version tags disagree: ${tags.join(", ")}`);
});

test("no merge-conflict markers", "a stray marker in a hand-uploaded file would break the page", () => {
  for (const f of ["app.js", "index.html", "styles.css", "sw.js"]) {
    excludes(read(f), "<<<<<<<", `${f} contains a conflict marker`);
    excludes(read(f), ">>>>>>>", `${f} contains a conflict marker`);
  }
});

test("no Request button: cards start at Concept review with the concept box", "Dec 7 late (David): 'I can't tell what I am requesting. The starting stage of the clip cards should be Concept review with the concept summary or idea.' The Request clip/story button and its handler are removed; a planned card shows the Concept box from the start. Dec 10, 2026 (David): ONE scoped exception — inside the new Music Videos section only, a part card carries a Request clip button that appears only after its concept is approved. The exclusion is therefore scoped to the app outside the MUSIC-VIDEOS markers, the same way the MANUAL SCHEDULE badge test was rescoped on Dec 10", () => {
  const mvStart = app.indexOf("// MUSIC-VIDEOS-BEGIN");
  const mvEnd = app.indexOf("// MUSIC-VIDEOS-END");
  assert(mvStart !== -1 && mvEnd > mvStart, "the Music Videos block markers are missing, so the Request exclusion cannot be scoped");
  const outside = app.slice(0, mvStart) + app.slice(mvEnd);
  excludes(outside, "data-request", "the Request button came back outside Music Videos");
  excludes(app, "Request story", "the Request story button came back");
  excludes(outside, "Request clip", "the Request clip button came back outside Music Videos");
  includes(app, "The concept summary for this", "planned cards no longer carry the concept box");
});

test("reactions: double-tap opens the picker, no press-and-hold", "Dec 4 (v-21): David asked for one simple gesture; the press-and-hold picker and double-tap-like were both removed on purpose", () => {
  excludes(app, "pressTimer", "press-and-hold reaction timer came back");
  includes(app, "openPicker(mid)", "double-tap no longer opens the reaction picker");
  includes(app, "< 320", "double-tap window (320ms) changed");
});

test("Priority clips excludes posted clips", "Dec 4 (v-19): David tapped Priority and landed on a clip that was already posted", () => {
  includes(app, 'it.clip.status === "posted"', "priority list no longer filters out posted clips");
});

test("clip thumbnails derive from the storage path", "Dec 4 (v-01): cards showed no preview until the _thumb.jpg convention was wired in", () => {
  includes(app, 'replace(/\\.mp4$/i, "_thumb.jpg")', "thumbnail path derivation changed");
});

test("status bar carries the six true stages", "Dec 3: cards claimed states the workflow was not in; the stage list is the contract. Dec 7 late (David): the Concept requested step is removed, cards are planned with the concept already on them, so Concept review is the first stage", () => {
  includes(app, 'const STAGES = ["Concept review", "Building", "Clip review", "Approved", "Scheduled", "Posted"]',
    "the stage list changed; if that is deliberate, update this test in the same commit");
  excludes(app, '"Concept requested"', "the removed Concept requested stage came back");
});

test("deck shows three days", "Dec 7 late (David): Deck gains a day, three days of cards workable at a time", () => {
  includes(app, "const days = [todayISO(), addDaysISO(1), addDaysISO(2)];", "Deck no longer spans three days");
});

test("push notifications carry their target card", "Dec 4 (v-10): 'every notification should take me to the right card' (David)", () => {
  includes(sw, "data.target || null", "service worker no longer passes the notification target through");
  includes(sw, "ccc-open-tab", "service worker no longer messages the open app with the target");
});

test("Tasks modes are clips / outreach / priority", "Dec 4 (v-20): David's final layout, three equal buttons, tested and loved; do not let a refactor resurrect the big Clips button", () => {
  includes(app, '["clips", "priority", "outreach"]', "tasks mode list changed");
  includes(app, 'id="mode-priority"', "Priority clips button missing");
  includes(app, 'id="mode-outreach"', "Outreach button missing");
});

test("errors report themselves to app_errors", "Dec 5: a failure on Matthew's phone was invisible unless he reported it; the app now phones home", () => {
  includes(app, 'supa.from("app_errors").insert', "error reporting insert is gone");
  includes(app, 'reportError("render:" + tab, err)', "failed page renders no longer report");
  includes(app, 'addEventListener("unhandledrejection"', "unhandled rejection handler is gone");
});

test("no query embeds avatar_data on rows", "Dec 5 efficiency fix: avatar_data can be a megabyte-plus data URL; embedding it on every action/message row refetched it on every render", () => {
  excludes(app, "profiles(display_name, avatar_data)", "an avatar_data embed came back");
  includes(app, "async function allProfiles()", "the once-per-session profiles cache is gone");
});

test("signed URLs are batched in clipsBySlot", "Dec 5 efficiency fix: two storage calls per clip per render became one batched call", () => {
  includes(app, "createSignedUrls(paths, 3600)", "batched signed-URL call is gone");
});

test("updates.js loads before app.js", "Dec 5 split: app.js reads the APP_UPDATES global, so the updates script tag must come first in index.html", () => {
  const ui = index.indexOf("updates.js?v=");
  const ai = index.indexOf("app.js?v=");
  assert(ui !== -1 && ai !== -1 && ui < ai, "updates.js script tag missing or after app.js");
  includes(read("updates.js"), "const APP_UPDATES = [", "updates.js no longer defines APP_UPDATES");
});

test("Tasks buttons have simple names and pending badges", "Dec 5: David asked for just Clips / Outreach / Priority, with a phone-style number bubble for pending counts; the old 'Outreach · N open' text inside the button is gone", () => {
  includes(app, 'id="mode-priority">Priority</button>', "Priority button label is not the simple name");
  includes(app, 'id="badge-clips"', "Clips badge missing");
  includes(app, 'id="badge-outreach"', "Outreach badge missing");
  includes(app, 'id="badge-priority"', "Priority badge missing");
  includes(app, 'setBadge("#badge-outreach", openCount)', "Outreach badge is not fed by the open count");
  excludes(app, "Outreach · ${openCount} open", "the in-button open-count text came back");
});

test("tablet view widens the app, phone view untouched", "Dec 5: on David's iPad the app sat in a narrow 640px phone column mid-screen with the day cards squeezed; the fix is CSS-only, above the 760px line, and the phone rules must not move", () => {
  const css = read("styles.css");
  includes(css, "flex: 0 0 86%", "phone day-column width changed");
  includes(css, "max-width: 640px", "phone content width changed");
  includes(css, "@media (min-width: 760px)", "tablet breakpoint missing");
  includes(css, "main { max-width: 1080px", "tablet content width missing");
  includes(css, ".swipe .day-col { flex: 0 0 calc(50% - 8px); }", "tablet two-day swipe missing");
});

test("alert landing repeats while media settles", "Dec 5: the Home alert for the 8:15 PM story landed David on the 7:30 PM card above it; one scrollIntoView settles before the videos above the target finish loading and push it down", () => {
  includes(app, "function landOnCard(el)", "the settling landing helper is gone");
  includes(app, "[250, 600, 1200, 2000]", "the landing no longer repeats while media settles");
});

test("calendar is a month scoreboard grid, not a second Deck", "Dec 17, 2026 (David): he never used the Calendar tab because it duplicated the Deck (the same full cards across a 7-day week view). It is now the record book: a real month grid with prev/next month arrows, a detail panel below the grid, and the selected day's full cards under that — the week dropdown, the week strip, and the seven-day card swipe are gone", () => {
  includes(app, 'id="cal-grid"', "month grid container missing");
  includes(app, 'data-cal-cell="${iso}"', "day cells no longer carry their day");
  includes(app, "calMonthGrid(calendarMonth)", "the grid is not built from the month grid helper");
  includes(app, 'data-cal-nav="-1"', "previous-month arrow missing");
  includes(app, 'data-cal-nav="1"', "next-month arrow missing");
  includes(app, "calShiftMonthISO(calendarMonth", "month arrows do not shift the month");
  includes(app, 'id="cal-detail"', "day detail panel missing below the grid");
  includes(app, 'id="cal-cards"', "selected day's cards container missing");
  excludes(app, 'id="cal-week-select"', "the week dropdown came back");
  excludes(app, 'class="cal-strip"', "the week strip came back");
  excludes(app, 'id="cal-days"', "the seven-day card swipe came back");
  excludes(app, "function calEntry(", "the old per-slot week entry renderer came back");
  excludes(app, "calendarWeekStart", "the week-selection state came back");
});

test("calendar scoreboard pure logic: month grid, day views, winners, day levels", "Dec 17, 2026: the scoreboard's numbers must come only from what the analytics runs actually stored — Day rows for daily totals, Winner rows for recorded winners (never an invented winner), and slot/clip truth for posted vs missed — so the pure helpers are exercised directly", () => {
  const m = app.match(/\/\/ CAL-PURE-BEGIN([\s\S]*?)\/\/ CAL-PURE-END/);
  assert(m, "could not extract the CAL-PURE block");
  const cal = new Function(`${m[1]}; return { calMonthGrid, calShiftMonthISO, calMonthStartISO, calDayViews, calWinnersByDay, calDaySummary, calStorySummary, calEyeSVG };`)();
  // December 2026: the 1st is a Tuesday, so the grid runs from
  // Sunday Nov 29 through Saturday Jan 2 — 35 cells.
  const dec = cal.calMonthGrid("2026-12-01");
  assert(dec.length === 35 && dec[0] === "2026-11-29" && dec[dec.length - 1] === "2027-01-02", `December 2026 grid wrong: ${dec.length} cells, ${dec[0]}..${dec[dec.length - 1]}`);
  assert(dec.includes("2026-12-25"), "the grid lost Christmas Day");
  // February 2026 starts on a Sunday and ends on a Saturday: the
  // grid is exactly the month, 28 cells, no shoulder days.
  const feb = cal.calMonthGrid("2026-02-01");
  assert(feb.length === 28 && feb[0] === "2026-02-01" && feb[27] === "2026-02-28", `February 2026 grid wrong: ${feb.length} cells`);
  assert(cal.calShiftMonthISO("2026-12-01", 1) === "2027-01-01", "month shift forward across the year broke");
  assert(cal.calShiftMonthISO("2026-12-01", -1) === "2026-11-01", "month shift backward broke");
  assert(cal.calMonthStartISO("2026-12-17") === "2026-12-01", "month start normalization broke");
  const views = cal.calDayViews([
    { platform: "Day · 2026-12-16 · TikTok", metric: "Views", value: 173 },
    { platform: "Day · 2026-12-16 · TikTok", metric: "Likes", value: 9 },
    { platform: "Post · TikTok · In Key", metric: "Views", value: 75 },
  ]);
  assert(views["2026-12-16"] && views["2026-12-16"]["TikTok"] === 173, "Day row TikTok total not read");
  assert(Object.keys(views).length === 1, "non-Day rows or non-Views metrics leaked into the day totals");
  const winners = cal.calWinnersByDay([
    { platform: "Winner · 2026-12-16 · TikTok · In Key", metric: "Views", value: 75 },
    { platform: "Winner · 2026-12-16 · TikTok · In Key", metric: "Saves", value: 0 },
    { platform: "Day · 2026-12-16 · TikTok", metric: "Views", value: 173 },
  ]);
  assert(winners["2026-12-16"] && winners["2026-12-16"].title === "In Key" && winners["2026-12-16"].metrics.Views === 75, "recorded winner not read with its metrics");
  assert(winners["2026-12-15"] === undefined, "a winner was invented for a day with no Winner row");
  const P = { posted: true, due: true }, M = { posted: false, due: true }, U = { posted: false, due: false };
  assert(cal.calDaySummary([P, P, P]).level === "full", "three posted slots must read full");
  assert(cal.calDaySummary([P, M, U]).level === "partial", "some posted must read partial");
  assert(cal.calDaySummary([M, M, M]).level === "missed", "a past day with nothing posted must read missed");
  assert(cal.calDaySummary([U, U, U]).level === "upcoming", "a future day must read upcoming");
  assert(cal.calDaySummary([]).level === "none", "a day with no TikTok slots must read none");
  // Story diamonds (Dec 17, later): one state per story slot, in
  // slot order — posted fills, due-and-unposted reads missed, still
  // ahead reads open; a day with no story slots has no row at all.
  const story = cal.calStorySummary([P, M, U, P]);
  assert(story.total === 4 && story.posted === 2, "story summary lost its counts");
  assert(story.states.join(",") === "posted,missed,open,posted", `story states wrong or out of order: ${story.states.join(",")}`);
  assert(cal.calStorySummary([]).total === 0 && cal.calStorySummary([]).states.length === 0, "a day with no stories must produce no diamonds");
  assert(cal.calStorySummary().total === 0, "story summary must tolerate a missing list");
  // The eye that replaced the word "views" next to the count.
  const eye = cal.calEyeSVG();
  assert(eye.includes('class="cal-eye"') && eye.includes("<svg") && eye.includes('viewBox="0 0 24 24"'), "the eye icon is missing or malformed");
});

test("calendar crown: exactly one, on the best day of the displayed month", "Dec 18, 2026 (David): a crown on every day with a recorded winner was noise — nearly every day has one — so the crown now marks only the day with the highest total TikTok views in the displayed month. Shoulder days belong to their own month and never compete; a month with no views data gets no crown. The day-detail winner badge is untouched", () => {
  const m = app.match(/\/\/ CAL-PURE-BEGIN([\s\S]*?)\/\/ CAL-PURE-END/);
  assert(m, "could not extract the CAL-PURE block");
  const cal = new Function(`${m[1]}; return { calMonthBestDay };`)();
  const totals = { "2026-11-30": 999, "2026-12-16": 173, "2026-12-17": 162, "2026-12-02": 40, "2027-01-02": 500 };
  assert(cal.calMonthBestDay(totals, "2026-12-01") === "2026-12-16", "the crown must sit on December's highest-views day, not a shoulder day");
  assert(cal.calMonthBestDay(totals, "2026-11-01") === "2026-11-30", "November's crown is its own best day");
  assert(cal.calMonthBestDay({}, "2026-12-01") === null, "a month with no views data gets no crown");
  assert(cal.calMonthBestDay({ "2026-12-16": 0 }, "2026-12-01") === null, "a month of zero-view days gets no crown");
  assert(cal.calMonthBestDay(null, "2026-12-01") === null, "missing totals must not throw or invent a crown");
  includes(app, "calMonthBestDay(dayViews, calendarMonth)", "the grid does not compute the month's best day");
  includes(app, "iso === monthBest", "the crown does not render from the month's best day");
  excludes(app, "winners[iso] ? `<span class=\"cal-cell-crown\">", "the crown is back on every recorded-winner day");
  includes(app, "calWinnersByDay(nums)", "the day-detail winner data was removed with the daily crown");
});

test("calendar streak coloring: full days glow gold in both themes", "Dec 17, 2026 (David's pick: the scoreboard with option 2's coloring): a day that posted all three TikTok slots lights up, a partial day tints, a missed day shades red — in the CCC dark theme and the System light theme alike", () => {
  includes(app, "cal-lvl-${sum.level}", "grid cells do not carry their day level");
  includes(app, "cal-cell-crown", "winner crown missing from the day cells");
  includes(app, "cal-dot-missed", "missed-post dot missing from the day cells");
  const css = read("styles.css");
  includes(css, ".cal-lvl-full {", "full-day glow style missing");
  includes(css, ".cal-lvl-partial", "partial-day tint missing");
  includes(css, ".cal-lvl-missed", "missed-day shade missing");
  includes(css, 'html[data-theme="light"] .cal-lvl-full', "full-day glow has no light-theme treatment");
  includes(css, ".cal-grid {", "month grid layout missing");
});

test("calendar day cells: eye icon instead of the word views, diamonds for the day's stories", "Dec 17, 2026 (David): the word 'views' ate the little day cell's width — the count now pairs with a small eye icon, and the freed space carries a row of diamonds, one per story slot that day, deliberately a different shape from the round post dots so the two rows never blur. A day with no story slots shows no diamond row", () => {
  includes(app, "${calEyeSVG()}", "day cells no longer pair the view count with the eye icon");
  excludes(app, 'dayViews[iso]).toLocaleString()} views', "the word views came back next to the calendar day count");
  includes(app, "calStorySummary(daySlots.filter((s) => s.slot_type === \"story\")", "day cells do not summarize the day's story slots");
  includes(app, "cal-dia cal-dia-${st}", "story diamonds are not rendered per story state");
  includes(app, 'class="cal-cell-stories"', "the story diamond row container is missing from the cell");
  includes(app, "Stories that day:", "the day detail lost its stories summary line");
  const css = read("styles.css");
  includes(css, ".cal-eye {", "eye icon sizing missing");
  includes(css, ".cal-dia {", "story diamond style missing");
  includes(css, ".cal-dia-missed", "missed-story diamond style missing");
  includes(css, ".cal-dia-open", "upcoming-story diamond style missing");
  includes(css, "transform: rotate(45deg)", "the diamonds are not diamonds (no 45-degree rotation)");
});

test("floating back-to-top button: in the shell, deep-scroll only, above the dock", "Dec 17, 2026 (David): the long tabs (Deck, Calendar, Outreach, Decisions, More) run deep and getting back to the top was a long thumb climb. One shell-level button, pinned low on the right above the dock, appears only past 600px of scroll, smooth-scrolls to the top, hides again near the top, and stays hidden on Chat (which scrolls inside its own layout)", () => {
  includes(index, 'id="back-top"', "the back-to-top button is missing from the app shell");
  includes(index, 'class="back-top hidden"', "the button does not start hidden");
  includes(index, 'aria-label="Back to top"', "the button lost its accessible label");
  includes(app, "function syncBackTop()", "the show/hide sync is missing");
  includes(app, "> 600", "the deep-scroll threshold is missing or changed");
  includes(app, 'currentTab === "chat"', "the button is not kept out of the Chat tab");
  includes(app, 'window.addEventListener("scroll", syncBackTop, { passive: true })', "the scroll listener is not wired");
  includes(app, 'window.scrollTo({ top: 0, behavior: "smooth" })', "the tap no longer smooth-scrolls to the top");
  const css = read("styles.css");
  includes(css, ".back-top {", "back-to-top styles missing");
  includes(css, "position: fixed", "the button is not pinned to the screen");
  includes(css, "env(safe-area-inset-bottom)", "the button ignores the iPhone safe area above the dock");
});

test("calendar day tap opens the detail; a detail row lands on the day's full card", "Dec 17, 2026: tapping a day shows that day's slots in time order with their status and the winner badged, and the day's full cards render below (card access is not lost with the week view); tapping a detail row lands on the slot's full card, staying on Calendar, the way the old summary entries did", () => {
  includes(app, "function calDetailHTML(iso)", "day detail renderer missing");
  includes(app, "function calCardsHTML(iso)", "day cards renderer missing");
  includes(app, 'data-cal-entry="${s.id}"', "detail rows no longer carry their slot id");
  includes(app, "scrollToCardWhenReady(`card-slot-${row.dataset.calEntry}`)", "detail row tap no longer lands on the slot's card");
  includes(app, "day.map((s) => slotCard(s, c.clipMap[s.id]))", "the day's cards no longer use the Tasks card design");
  includes(app, "Winner 👑", "the winner badge is missing from the day detail");
  includes(app, 'class="cal-cell-crown">👑', "the crown is missing from winner day cells");
});

test("platforms helper covers TikTok post, story, and 8 PM cross-post", "Dec 5: stories go to Instagram/Facebook and the 8 PM winner cross-post to Instagram/Facebook/YouTube; a story row mislabeled TikTok in old data must still read Instagram/Facebook", () => {
  includes(app, "function slotPlatforms(s)", "platforms helper missing");
  includes(app, 'if (s.slot_type === "story") return ["Instagram", "Facebook"]', "story platforms are not Instagram/Facebook");
  includes(app, 'raw.split("/")', "multi-platform slot values are not split into named platforms");
  includes(app, 'function isCrossPost(s) { return slotPlatforms(s).includes("YouTube"); }', "cross-post detection (YouTube in the destinations) missing");
  includes(app, "Winner cross-post", "song-less cross-post slots have no readable title");
});

test("analytics platform filter chips filter the whole view", "Dec 5 Phase 2: David wants to filter Analytics by platform (All / TikTok / Instagram / Facebook / YouTube) and have everything below follow the filter", () => {
  includes(app, "window.__anaFilter", "analytics filter handler missing");
  includes(app, '["All", ...ANA_PLATFORMS]', "filter chips are not All + the four platforms");
  includes(app, "const inFilter = (p) => filter === \"All\" || p === filter;", "filter predicate missing");
  includes(app, "shownPosts", "per-post sections no longer run through the filter");
  includes(app, "ccc-analytics-filter", "filter choice no longer survives re-renders");
});

test("analytics today vs yesterday compares each day's posts with a winner", "Dec 5 Phase 2: David wants yesterday's videos compared with today's, per post, with the day's winner marked and the win floor called out", () => {
  includes(app, "Today vs yesterday", "today vs yesterday section missing");
  includes(app, "daySection(\"Today\", today)", "today section not built from stored posts");
  includes(app, "daySection(\"Yesterday\", yesterday)", "yesterday section not built from stored posts");
  includes(app, "anaPrimary", "winner ranking (saves + shares) helper missing");
  includes(app, "WIN_FLOOR = 5", "win floor of 5 missing from analytics");
  includes(app, "ana-winner", "winner badge missing on the day's best post");
});

test("analytics extras: winner tracker, top songs, cross-post face-off", "Dec 5 Phase 2: Muse's additions David approved — daily winner + floor tracker, top songs leaderboard, and the IG/FB/YT face-off for each 8 PM winner", () => {
  includes(app, "Daily winners", "winner + win floor tracker missing");
  includes(app, "Top songs", "top songs leaderboard missing");
  includes(app, "Cross-post face-off", "cross-post face-off missing");
  includes(app, "Travels best on", "face-off does not name the winning platform");
  includes(app, "Day · ", "daily-series feed convention for the analytics runs missing");
});

test("community page has Outreach / Comments mode buttons with badges", "Dec 5: David sent screenshots of the long Community scroll next to the Tasks buttons and asked for the same buttons on Community, so outreach and comments each get their own view", () => {
  includes(app, 'id="comm-outreach"', "Community Outreach button missing");
  includes(app, 'id="comm-comments"', "Community Comments button missing");
  includes(app, 'id="badge-comm-outreach"', "Community outreach badge missing");
  includes(app, 'id="badge-comm-comments"', "Community comments badge missing");
  includes(app, "ccc-community-mode", "community mode no longer survives re-renders");
  includes(app, 'communityMode === "comments" ? commentsHtml : outreachHtml', "community modes do not switch the sections");
});

test("story concept edit is notes-only; post fields stay on posts", "Dec 6: David edited the 1:30 PM story concept and his feedback landed in the card's Hook and Caption, because the story Edit form showed the post fields (hook, caption, hashtags, pinned comment) and saving wrote them into the clip's caption", () => {
  includes(app, "function conceptSection(c, slot)", "concept section no longer receives the slot, so it cannot tell a story from a post");
  includes(app, 'slot.slot_type === "story"', "story detection missing from the concept section");
  includes(app, "const parts = !isStory && !isXPost && c.caption ? splitCopy(c.caption) : null", "story cards still split the caption into hook/caption/hashtags lines");
  includes(app, 'data-story="1"', "the story flag no longer reaches the edit/save buttons");
  includes(app, '<label class="copy-k">Edit notes</label>', "story edit form lost its single Edit notes field");
  includes(app, 'if (conceptSave.dataset.story === "1")', "story save no longer branches away from the copy fields");
  const css = read("styles.css");
  includes(css, ".copy-line.idea-line { white-space: pre-line; }", "concept idea no longer keeps its line breaks, so sectioned concepts read cramped again");
});

test("winner cross-post cards show the concept only, no repeated copy lines", "Dec 6: David read the 8 PM Home Is Her Name cross-post card end to end and said it was way too long: the concept already carried the winner note, the clip, the full caption and the first comment, and then Hook / Caption / Hashtags / Pinned comment repeated the same copy underneath", () => {
  includes(app, "const isXPost = !!slot && !isStory && isCrossPost(slot)", "cross-post detection missing from the concept section");
  includes(app, "!isStory && !isXPost && c.pinned_comment", "cross-post cards still repeat the pinned comment line under the concept");
});

test("planning deck rows name what the thing is, never the bare word Slot", "Dec 6: David read the Weekly Plan and asked why a posted story just said 'Slot'; the row title fell back to 'Slot' whenever a slot had no song attached, and the kind sat buried in the small gray line", () => {
  includes(app, "<strong>${esc(slotTitle(s, c))}</strong>", "planning deck rows no longer name the actual post or story");
  excludes(app, '<strong>${esc(s.songs?.title || "Slot")}</strong>', "the planning deck row title still falls back to the bare word Slot");
  includes(app, "esc(slotKindLabel(s))", "planning deck rows lost the plain Story / Post kind label");
});

test("story titles say what the story is, with the verse when known", "Dec 6: David corrected himself mid-call: 'Story' alone still told him nothing; the 8 AM row should read Verse of the Day with the verse itself (Psalm 118:24 today), the 1:30 PM row should say what that story is (community check-in), and the 8:15 PM row should say Pointer to the winner", () => {
  includes(app, "function storyTitle(s, clip)", "story titling helper missing");
  includes(app, "Verse of the Day — ${ref}", "the verse story no longer names its verse reference");
  includes(app, "function verseRef(text)", "scripture reference extraction missing");
  includes(app, '"Pointer to the winner"', "the 8:15 PM pointer story lost its plain name");
  includes(app, '"Community check-in"', "the 1:30 PM community story lost its plain name");
  includes(app, "function winnerSong(clip)", "cross-post titles no longer name the winning song");
});

test("concept pill stays in one piece and the label is short", "Dec 6: the 'Concept edited, needs approval' pill was squeezed beside the Concept title into a tall two-line green blob; David asked for the bubble fixed", () => {
  includes(app, '"Edited, needs approval"', "the shortened edited label is gone");
  excludes(app, "Concept edited, needs approval", "the long wrapping label came back");
  includes(app, "row between copy-head", "concept header lost its wrapping row class");
  const css = read("styles.css");
  includes(css, ".row.between.copy-head { flex-wrap: wrap;", "concept header can no longer wrap the pill to its own line");
  includes(css, ".copy-head .pill { white-space: nowrap;", "the concept pill can wrap internally again");
});

test("home clip alerts only for today and tomorrow", "Dec 6: David saw Home notifications running out to Dec 9 and asked to keep Home uncluttered: clip/schedule alerts only for today and tomorrow, while decisions and today's missed slots still show", () => {
  includes(app, "if (d !== todayISO() && d !== addDaysISO(1)) continue;", "home ready-clip alerts are no longer limited to today and tomorrow");
  excludes(app, '? "clips" : "calendar";\n    alerts.push({ tab, target: `card-clip-', "far-out ready clips are routed to Calendar alerts on Home again");
});

test("home monthly graphs are separate per platform in a sideways swipe, no tabs, no mixed graph", "Dec 6: David liked the monthly graph but not all platforms mixed into one; he first asked for tabs, then corrected himself minutes later: a swipe is easier. One graph card per platform, swipe sideways between them", () => {
  includes(app, 'class="home-graph-swipe"', "home graphs are not in a sideways swipe container");
  includes(app, "home-graph-panel", "per-platform graph panels missing");
  includes(app, "homeGraphs = ANA_PLATFORMS.map", "graphs are no longer built one per platform");
  includes(app, "Swipe sideways for the other platforms", "swipe hint missing from the graph cards");
  excludes(app, "__homePlatform", "the tab version David replaced came back");
  excludes(app, "views stacked by platform", "the mixed stacked graph came back");
  const css = read("styles.css");
  includes(css, ".home-graph-swipe {", "home graph swipe styling missing");
  includes(css, "scroll-snap-type: x mandatory", "home graph swipe lost its snap scrolling");
});

test("home shows a bar graph, not the platform number cards", "Dec 6: David said the Home numbers changed every day and told him nothing; he asked for a bar graph, one bar per day, so he can see progress at a glance", () => {
  includes(app, 'id="home-chart"', "home chart container missing");
  includes(app, "home-bars", "bar graph markup missing");
  includes(app, "homeWeekTotal", "7-day total computation missing");
  excludes(app, "Best day so far", "David asked for the best-day sentence off the Home graph cards; it was taking up space (Dec 6, v-11)");
  excludes(app, 'id="home-numbers"', "the old Home numbers section came back");
  const css = read("styles.css");
  includes(css, ".home-bar {", "home bar styling missing");
});

test("home graphs show the last 7 days, seven bars per platform", "Dec 6 (pending-changes package): the month-so-far graph showed six bars on Dec 6 and David asked for seven, the weekly picture, on every platform card. Batch 2 the same day: the Day rows are no longer filtered to the current window, because the bars page back through every stored week; the current week still renders first, seven bars, headed Last 7 days", () => {
  includes(app, "for (let back = 6; back >= 0; back--) homeWindow.push(addDaysISO(-back));", "the rolling 7-day window is not built from today backwards");
  includes(app, "homeGraphData", "per-platform week pages are not built from all the stored Day rows");
  includes(app, "${esc(g.platform)} · Last 7 days", "graph heading no longer names the 7-day window truthfully");
  excludes(app, "daysInMonthSoFar", "the month-so-far bar count came back");
});

test("home graph bars page the weeks; the header swipes platforms", "Dec 6 (Batch 2): David's zones — swiping ON THE BARS moves the graph week by week through all the stored days; swiping on the card header, where the platform name sits, moves to the next platform. If the bars ever hand their sideways drags to the outer scroller again, the weeks stop moving and the platforms jump instead. Batch 3, same day, deliberately changed the hint: the swipe did nothing for David in practice, so arrow buttons became the primary week control and the hint names them first — the swipe itself is unchanged", () => {
  includes(app, 'data-graph-bars="${esc(g.platform)}"', "the bars lost their paging zone marker");
  includes(app, 'data-graph-panel="${esc(g.platform)}"', "graph panels lost the marker the pager repaints through");
  includes(app, "homeWeekPages", "the per-platform week position is not kept across renders");
  includes(app, "const next = dx < 0 ? cur + 1 : cur - 1;", "bar swipes no longer page by whole weeks");
  includes(app, "Use the arrows or swipe the bars to look at other weeks. Swipe sideways for the other platforms.", "the graph hint no longer names the arrows and both swipe zones");
  const css = read("styles.css");
  includes(css, ".home-bars { touch-action: pan-y;", "the bars can hand sideways drags to the outer platform swipe again");
});

test("home graph cards carry week arrow buttons with the dates between them", "Dec 6 (Batch 3): David swiped inside the bars on the TikTok card and nothing happened for him, and he wanted to see all the dates; his instruction was arrows as buttons if the swipe would not do it. The arrows are the primary week control now — one tap steps a card a whole week, the week's dates sit between them, and an arrow dims at the end of the stored history instead of vanishing (with Day rows only from Dec 2 there is one week today, and the control must still render)", () => {
  includes(app, 'data-graph-older="${esc(g.platform)}"', "graph cards lost their Older week arrow");
  includes(app, 'data-graph-newer="${esc(g.platform)}"', "graph cards lost their Newer week arrow");
  includes(app, "wireGraphNav", "the arrow buttons are not wired to step the weeks");
  includes(app, "home-graph-range", "the week's dates are not spelled out on the graph card");
  includes(app, 'page >= pages.length - 1 ? "disabled" : ""', "the Older arrow no longer dims at the oldest stored week");
  includes(app, 'page <= 0 ? "disabled" : ""', "the Newer arrow no longer dims on the current week");
  const css = read("styles.css");
  includes(css, ".graph-week-btn[disabled] { opacity: 0.35; }", "dimmed end-of-history arrows lost their styling");
  includes(css, ".home-graph-nav {", "graph week navigation row styling missing");
});

test("home follower cards sit above the views graphs, one per platform", "Dec 6 (Batch 2): David asked for follower cards, one per platform, current counts, YouTube read as subscribers — with counts this small a graph tells him nothing. Batch 4, same day: he moved the four cards ABOVE the views graphs, still under This month", () => {
  includes(app, 'class="home-followers"', "follower cards container missing from Home");
  includes(app, "home-follower-card", "per-platform follower cards missing");
  includes(app, 'm["Followers"] !== undefined ? m["Followers"] : m["Subscribers"]', "follower counts no longer fall back to the YouTube subscribers row");
  includes(app, '"subscribers" : "followers"', "the YouTube card no longer calls its count subscribers");
  includes(app, "followersHtml + (hasDayData", "the follower cards no longer render above the views graphs");
});

test("home follower cards wear their platform color across the top, no dot", "Dec 6 (Batch 4): David drew it on a screenshot — the dot beside the platform name goes away and the platform color runs across the card's TOP border instead, the same accent styling the Home alert rows use on their left edge, so the name sits below the bar with the card's full width and fits", () => {
  includes(app, 'home-follower-card" style="--fc:${ANA_COLORS[p]}"', "follower cards no longer carry their platform color");
  const css = read("styles.css");
  includes(css, "border-top: 4px solid var(--fc, var(--accent))", "the platform color bar across the follower card's top border is missing");
});

test("home follower card text fits: smaller name and label, number size unchanged", "Dec 6 (Batch 3): David opened the Batch 2 follower cards on his phone and could not see Instagram completely or Facebook at all — four cards side by side clipped the platform names at the old sizes and the followers/subscribers label ran off the card. His fix: the name and the label get smaller, the number size stays exactly as it was because it looked good", () => {
  includes(app, 'class="home-follower-label"', "the followers/subscribers label lost its own smaller class");
  const css = read("styles.css");
  includes(css, ".home-follower-name { font-size: 0.6rem;", "platform names on the follower cards are not at the smaller size");
  includes(css, ".home-follower-label { font-size: 0.62rem;", "the followers/subscribers label is not at the smaller size");
  includes(css, ".home-follower-num { font-size: 1.4rem;", "the follower count size changed; David said the number size was good");
});

test("home top clips shows the three best clips of all time with their media", "Dec 6 (Batch 2): David asked for a Top Clips section — the three best-performing clips ever posted, thumbnail and views, so he can see them at a glance; ranked from the stored Post rows, media resolved from the stored clips, placeholder when a top post has no clip in storage", () => {
  includes(app, 'id="home-topclips"', "Top Clips container missing from Home");
  includes(app, "<h2 class=\"section-title\">Top clips</h2>", "Top Clips section heading missing");
  includes(app, ".slice(0, 3)", "Top Clips is not limited to three");
  includes(app, "postedClipIndex()", "Top Clips no longer resolves posts to stored clips");
  includes(app, 'class="topclip-video"', "top clips do not render their playable clip");
  includes(app, 'class="topclip-placeholder"', "a top post without a stored clip lost its clean placeholder");
  const css = read("styles.css");
  includes(css, ".topclip-video {", "top clip video styling missing");
  includes(css, ".home-followers {", "follower cards styling missing");
});

test("top clips stand on a podium: three small, winner in the middle, medals on", "Dec 6 (Batch 3): the Batch 2 Top Clips were three full-width players eating Home; David asked for all three small in one row with no swipe, podium style — first place in the middle and a little higher with the gold medal, second and third lower on the sides with silver and bronze — and a tap on a thumbnail still opens that clip full size", () => {
  includes(app, 'class="home-topclips topclip-podium"', "Top Clips lost its podium row");
  includes(app, "podiumOrder = [1, 0, 2]", "the podium no longer stands second, first, third, so the winner would not sit in the middle");
  includes(app, "🥇", "the gold medal is gone");
  includes(app, "🥈", "the silver medal is gone");
  includes(app, "🥉", "the bronze medal is gone");
  includes(app, "data-topclip-play", "podium thumbnails lost their full-size tap target");
  includes(app, 'id="clip-lightbox"', "the full-size clip view is missing");
  const css = read("styles.css");
  includes(css, ".topclip-slot.place-2, .topclip-slot.place-3 { margin-top: 26px; }", "second and third place no longer stand lower than the winner");
  includes(css, ".topclip-thumb {", "podium thumbnail styling missing");
});

test("wall of fame renders from stored data under More", "Dec 6 (pending-changes package): David asked for a Wall of Fame subtab under More showing CCC's best content moments, from the real stored numbers only", () => {
  includes(app, "async function renderFame()", "Wall of Fame renderer missing");
  includes(app, 'fame: renderFame', "Wall of Fame is not routed in renderTab");
  includes(app, 'data-goto="fame"', "More has no Wall of Fame row");
  includes(app, "Most-viewed post ever", "most-viewed card missing from the wall");
  includes(app, "Biggest day ever", "biggest-day card missing from the wall");
  includes(app, "Fan love", "fan comments card missing from the wall");
  includes(app, 'from("community_comments")', "the wall no longer reads the stored comments");
});

test("brother talk carries photo and GIF messages", "Dec 6 (pending-changes package): David asked for image uploads in Brother Talk to give the chat more life; the messages table has no attachment column, so the link rides the actions log (verb chat_image) and the file lives in the clips bucket under chat/", () => {
  includes(app, 'id="msg-file"', "chat attach file input missing");
  includes(app, '"chat_image"', "attachment link rows are not written to the actions log");
  includes(app, "createSignedUrls(imgPaths, 3600)", "chat images are not resolved through batched signed URLs");
  includes(app, 'class="msg-img"', "chat images do not render inline in the bubble");
  includes(app, "data-imgview", "chat images lost their full-size tap target");
  includes(app, '"📷 Photo"', "image-only messages lost their photo placeholder body (also the push preview)");
  includes(app, "supa.storage.from(\"clips\")\n      .upload(path, file", "chat image upload to storage missing");
  const css = read("styles.css");
  includes(css, ".msg-img {", "chat image styling missing");
  includes(css, ".img-lightbox {", "full-size image view styling missing");
});

test("brother talk attach is a plus and takes files, not just photos", "Dec 6 (Batch 2): David looked at the camera icon and asked for a plus instead, because the button is not just for photos — documents and files get shared in the chat too. The input must not go back to image-only, and files ride the same actions-log link (verb chat_file) as a tappable name chip", () => {
  includes(app, 'class="msg-attach-plus"', "the attach button lost its plus icon");
  includes(app, '<input id="msg-file" type="file" class="hidden">', "the chat attach input picked up a type restriction again; documents can no longer be picked (the avatar input keeps its own image-only accept, that one is fine)");
  includes(app, '"chat_file"', "file attachments are not linked through the actions log");
  includes(app, '"📎 File"', "file-only messages lost their placeholder body (also the push preview)");
  includes(app, 'class="msg-file"', "shared files do not render as a name chip in the bubble");
  includes(app, "chatFileName", "the file chip does not recover the shared file's name");
  const css = read("styles.css");
  includes(css, ".msg-file {", "file chip styling missing");
});

test("wall of fame entries show the actual posted clip", "Dec 6 (Batch 2): David liked every Wall of Fame category and asked to SEE the clip on it — tap and watch it again right there, with more graphics overall. Each fame card resolves its post to the stored clip by title; a record with no stored clip stays text, never a faked video", () => {
  includes(app, "fameMedia(clipForPostTitle(clipIndex, p.title))", "fame cards no longer resolve their post to the stored clip");
  includes(app, 'class="fame-video"', "the playable clip is missing from fame cards");
  includes(app, "dayForPost", "the biggest-day card no longer finds that day's own top post");
  includes(app, 'class="fame-thumb"', "fan comments lost their post thumbnails");
  includes(app, "signClipMedia(clipIndex.clips)", "fame clip URLs are not resolved in one batch");
  const css = read("styles.css");
  includes(css, ".fame-video {", "fame video styling missing");
  includes(css, ".fame-thumb {", "fame thumbnail styling missing");
});

test("more rows carry unique icons, wall of fame above app updates, updates last", "Dec 6 (Batch 5): David asked for a unique icon on each More subtab row, Wall of Fame moved above App Updates, and App Updates kept at the very end of the list", () => {
  const order = ["outreach", "analytics", "plan", "archived", "fame", "updates"].map((g) => app.indexOf(`data-goto="${g}"`));
  assert(order.every((i) => i >= 0), "a More row is missing");
  assert(order.every((v, i) => i === 0 || v > order[i - 1]), "More rows are out of order: Community, Analytics, Planning, Archived decisions, Wall of Fame, App Updates");
  for (const icon of ["👥", "📊", "🗓️", "🗂️", "🏆", "✨"]) includes(app, `<span class="more-icon">${icon}</span>`, `More icon missing: ${icon}`);
  const css = read("styles.css");
  includes(css, ".more-icon {", "More icon styling missing");
  includes(css, ".more-row-text {", "More row text flex styling missing");
});

test("home alerts write dates as Mon-Dec 07 @7:30 AM", "Dec 6 (Batch 5): the Home alert rows showed the raw ISO date from the clip titles (2026-12-07 7:30 AM); David wants his short format, weekday and month names with the time joined by an @ sign", () => {
  includes(app, "function fmtAlertText(text)", "the alert date formatter is missing");
  includes(app, "fmtAlertText(a.text)", "Home alerts do not run their text through the date formatter");
  includes(app, "@${time", "the formatter does not join the time with an @ sign");
  const m = app.match(/const ALERT_WD[\s\S]*?\n\}/);
  assert(m, "could not extract fmtAlertText to exercise it");
  const fmt = new Function(`${m[0]}; return fmtAlertText;`)();
  assert(fmt("Ready for your approval: Bloodline — 2026-12-07 7:30 AM") === "Ready for your approval: Bloodline — Mon-Dec 07 @7:30 AM", "Dec 7, 2026 alert does not render as Mon-Dec 07 @7:30 AM");
  assert(fmt("Ready for your approval: Story — 2026-12-06 8:00 AM") === "Ready for your approval: Story — Sun-Dec 06 @8:00 AM", "Dec 6, 2026 alert does not render as Sun-Dec 06 @8:00 AM");
  assert(fmt("Decision pending: Test") === "Decision pending: Test", "text without an ISO date must pass through untouched");
});

// --- Batch 6 (Dec 7, 2026) -------------------------------------------------
// The pure Batch 6 logic is lifted out of app.js between its markers
// and exercised directly, the same trick as the alert-date test.
function batch6() {
  const m = app.match(/\/\/ BATCH6-PURE-BEGIN([\s\S]*?)\/\/ BATCH6-PURE-END/);
  assert(m, "could not extract the Batch 6 pure block");
  return new Function(`${m[1]}; return { collectPostRecords, collectWinner, isManualSlot, manualLegs, glanceStatus, appDayISO, postingStreak, verseForDay, reverenceVerseText, FALLBACK_VERSES };`)();
}

test("top clips and wall of fame rank from the permanent all-time record", "Dec 7 (Batch 6): Top Clips ranked only the newest 6 stored Post rows; when Home Is Her Name's 103-view TikTok row aged out and was deleted, it fell off the podium. The AllTime rows never age out and both Home and the Wall of Fame now merge them in", () => {
  includes(app, "collectPostRecords(nums)", "Home Top Clips no longer reads the merged all-time record");
  includes(app, "collectPostRecords(numbers)", "Wall of Fame no longer reads the merged all-time record");
  includes(app, 'ALLTIME_PREFIX = "AllTime · "', "the AllTime key prefix is gone");
  const b6 = batch6();
  const records = b6.collectPostRecords([
    { platform: "Post · TikTok · Luz Da Casa", metric: "Views", value: 97 },
    { platform: "AllTime · TikTok · Home Is Her Name", metric: "Views", value: 103 },
    { platform: "AllTime · TikTok · Home Is Her Name", metric: "Saves", value: 1 },
    { platform: "AllTime · TikTok · Luz Da Casa", metric: "Views", value: 97 },
  ]);
  const hi = records.find((r) => r.title === "Home Is Her Name");
  assert(hi && hi.metrics.Views === 103 && hi.metrics.Saves === 1, "the aged-out Home Is Her Name record did not survive the merge");
  const top = records.filter((r) => r.metrics.Views !== undefined).sort((a, b) => b.metrics.Views - a.metrics.Views)[0];
  assert(top.title === "Home Is Her Name", "the all-time merge does not put the 103-view post back on top");
});

test("manual schedule badge is removed everywhere; manual legs still drive the story Posted tap", "Dec 15, 2026 (David): Muse is the poster of record for stories now, so the purple manual-schedule badge no longer applies anywhere: not on cards, not in the glance, not in Home alerts. The manual-legs detection stays because the story Posted tap keys off it (supersedes the Dec 10 badge scope)", () => {
  assert(!app.includes("MANUAL SCHEDULE"), "the badge text still renders somewhere in app.js");
  includes(app, "function manualBadge(s, clip) {\n  return \"\";", "manualBadge no longer renders nothing");
  includes(app, "function manualLegs(platforms, slotType, conceptIdea)", "the manual-legs resolver is gone");
  const b6 = batch6();
  // The detection is unchanged: every story leg is manual (so the
  // story Posted tap works), and no non-story card has manual legs.
  const xp = ["Instagram", "Facebook", "YouTube"];
  assert(JSON.stringify(b6.manualLegs(xp, "post", "MANUAL SCHEDULE: David posts the Instagram leg tonight")) === "[]", "a cross-post has no manual legs, not even one named leg");
  assert(JSON.stringify(b6.manualLegs(["TikTok"], "post", "")) === "[]", "a TikTok card has no manual legs");
  assert(JSON.stringify(b6.manualLegs(["Instagram", "Facebook"], "story", "SOUND: none")) === '["Instagram","Facebook"]', "a story card is manual on every leg, so its Posted tap works");
  assert(JSON.stringify(b6.manualLegs(["Instagram", "Facebook"], "story", "")) === '["Instagram","Facebook"]', "every story leg is manual");
});

test("today at a glance renders today's slate with truthful statuses", "Dec 7 (Batch 6): David wanted the whole day in one look on Home, time order, with where each thing stands, tapping a row landing on its card", () => {
  includes(app, 'id="home-glance"', "the glance container is missing from Home");
  includes(app, "Today at a glance", "the glance heading is missing");
  includes(app, 'class="glance-row"', "glance rows do not render");
  const b6 = batch6();
  assert(b6.glanceStatus("planned", "posted", false, false) === "Posted ✓", "a posted clip must read Posted");
  assert(b6.glanceStatus("planned", "approved", false, true) === "Waiting on David", "an approved manual card is waiting on David");
  assert(b6.glanceStatus("planned", "approved", false, false) === "Approved", "an approved Muse card reads Approved");
  assert(b6.glanceStatus("planned", "ready", false, false) === "Clip review", "a ready clip is in clip review");
  assert(b6.glanceStatus("planned", "building", true, false) === "Concept review", "an actionable concept outranks building");
  assert(b6.glanceStatus("missed", null, false, false) === "Missed", "a missed slot reads Missed");
});

test("posting streak counts full days only and keeps the best", "Dec 7 (Batch 6): the streak badge is a scoreboard David protects; it must count only days where every planned slot posted, skip days with nothing planned, and remember the best run", () => {
  includes(app, 'id="home-streak"', "the streak container is missing from Home");
  includes(app, "postingStreak(streakDayMap, todayISO())", "Home no longer computes the streak from slot history");
  const b6 = batch6();
  const map = {
    "2026-12-03": { total: 3, posted: 3 },
    "2026-12-04": { total: 3, posted: 3 },
    "2026-12-05": { total: 5, posted: 5 },
    "2026-12-06": { total: 4, posted: 3 },
  };
  const s = b6.postingStreak(map, "2026-12-07");
  assert(s.current === 0 && s.best === 3, `expected current 0 (Dec 6 missed one) and best 3, got ${JSON.stringify(s)}`);
  const s2 = b6.postingStreak({ ...map, "2026-12-06": { total: 4, posted: 4 } }, "2026-12-07");
  assert(s2.current === 4 && s2.best === 4, `expected a live 4-day streak, got ${JSON.stringify(s2)}`);
  const s3 = b6.postingStreak({ "2026-12-05": { total: 2, posted: 2 }, "2026-12-07": { total: 1, posted: 1 } }, "2026-12-07");
  assert(s3.current === 2, "a day with no slots planned must not break the streak");
});

test("yesterday's winner spotlight reads the recorded pick and hides without one", "Dec 7 (Batch 6): the spotlight shows yesterday's winning song with the numbers that won it, and shows nothing at all when no pick was recorded, never placeholder data", () => {
  includes(app, 'id="home-winner"', "the winner container is missing from Home");
  includes(app, "collectWinner(nums, addDaysISO(-1))", "Home no longer looks up yesterday's pick");
  const b6 = batch6();
  const nums = [
    { platform: "Winner · 2026-12-05 · TikTok · Home Is Her Name", metric: "Views", value: 103 },
    { platform: "Winner · 2026-12-05 · TikTok · Home Is Her Name", metric: "Saves", value: 1 },
  ];
  const w = b6.collectWinner(nums, "2026-12-05");
  assert(w && w.title === "Home Is Her Name" && w.metrics.Views === 103, "the recorded pick did not come back");
  assert(b6.collectWinner(nums, "2026-12-06") === null, "a day with no pick must return null so the card hides");
});

test("verse gate: the app day starts at 5 AM and a verse always exists", "Dec 7 (Batch 6): David's gate shows today's verse on the first open after 5 AM, never waits on the 8 AM post, and is never skipped; the fallback list guarantees a verse even when a day was never loaded", () => {
  includes(app, 'el.id = "verse-gate"', "the verse gate overlay is missing");
  includes(app, "maybeShowVerseGate()", "the gate is never checked");
  includes(app, '"verse_read"', "marking the verse read does not log its action");
  includes(app, '"verse"', "the verse schedule is not read from the actions log");
  includes(app, "Amen", "the gate's Amen button wording is gone");
  const b6 = batch6();
  assert(b6.appDayISO(new Date(2026, 11, 7, 4, 59)) === "2026-12-06", "4:59 AM still belongs to the previous app day");
  assert(b6.appDayISO(new Date(2026, 11, 7, 5, 0)) === "2026-12-07", "5:00 AM starts the new app day");
  assert(b6.appDayISO(new Date(2026, 11, 7, 0, 30)) === "2026-12-06", "just after midnight is still the previous app day");
  assert(b6.appDayISO(new Date(2026, 11, 7, 23, 30)) === "2026-12-07", "late evening is the same app day");
  const scheduled = b6.verseForDay({ "2026-12-07": { ref: "Isaiah 41:10", text: "So do not fear" } }, "2026-12-07");
  assert(scheduled.source === "schedule" && scheduled.ref === "Isaiah 41:10", "the loaded verse must win over the fallback");
  const fallback = b6.verseForDay({}, "2026-12-25");
  assert(fallback.source === "fallback" && fallback.ref && fallback.text, "an unloaded day must still produce a verse");
  assert(b6.FALLBACK_VERSES.length >= 7, "the fallback list is too thin to be a real backstop");
  const css = read("styles.css");
  includes(css, ".verse-gate {", "verse gate styling missing");
});

test("workflow order: a clip can never outrun its concept", "Dec 7 (David, workflow fix): on the 8:15 PM pointer card the clip showed ready before its concept was approved. The order is fixed: planned with the concept already on the card, Concept review (concept copy only, no clip), Building, Clip review, Approved, Scheduled, Posted — and only the right buttons exist at each stage. Dec 7 late: the Concept requested step was removed entirely", () => {
  includes(app, "function conceptBlocksClip(c, slot)", "the concept gate is gone");
  includes(app, "if (conceptBlocksClip(clip, slot)) return 0;", "stageIndex no longer caps at Concept review");
  includes(app, "${statusBar(clip || null, s)}", "planned slots no longer show the empty progress bar");
  // Exercise the real functions lifted out of app.js.
  const grab = (name) => {
    const m = app.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`));
    assert(m, `could not extract ${name}`);
    return m[0];
  };
  const factory = new Function(`
    ${grab("slotPlatforms")}
    ${grab("isCrossPost")}
    ${grab("conceptState")}
    ${grab("conceptBlocksClip")}
    ${grab("stageIndex")}
    return { stageIndex, conceptBlocksClip };`);
  const { stageIndex, conceptBlocksClip } = factory();
  const post = { slot_type: "post", platform: "TikTok" };
  const pending = { status: "ready", caption: "x", _conceptIdea: "idea", storage_path: "a/b.mp4" };
  assert(conceptBlocksClip(pending, post) === true, "an unapproved concept must block the clip");
  assert(stageIndex(pending, post) === 0, "a ready file with an unapproved concept must still read Concept review");
  const approved = { status: "building", caption: "x", _conceptIdea: "idea", _conceptVerb: "concept_approve" };
  assert(stageIndex(approved, post) === 1, "concept approved + building must read Building");
  const inReview = { status: "ready", caption: "x", _conceptIdea: "idea", _conceptVerb: "concept_approve", storage_path: "a/b.mp4" };
  assert(stageIndex(inReview, post) === 2, "approved concept + ready clip must read Clip review");
  const requested = { status: "requested" };
  assert(stageIndex(requested, post) === 0, "a fresh card must read Concept review, its concept rides with it");
  assert(stageIndex(null, post) === 0, "a planned slot starts at Concept review, its starting stage");
  // Dec 15, 2026 (David): ALL story cards are pre-approved, no concept
  // approval. A story is never concept-gated, and its stages are
  // Building (0), Scheduled (1), Posted (2).
  const story = { slot_type: "story", platform: "Instagram / Facebook" };
  assert(conceptBlocksClip(pending, story) === false, "story cards are pre-approved: a concept never blocks a story");
  assert(stageIndex({ status: "building" }, story) === 0, "a story being built reads Building");
  assert(stageIndex({ status: "scheduled" }, story) === 1, "a story with its image on the card reads Scheduled");
  assert(stageIndex({ status: "posted" }, story) === 2, "a posted story reads Posted");
  const xpost = { slot_type: "post", platform: "Instagram / Facebook / YouTube" };
  const winner = { status: "ready", caption: "x", _conceptIdea: "THE WINNER", storage_path: "a/b.mp4" };
  assert(conceptBlocksClip(winner, xpost) === false, "winner cross-posts are exempt: winning is the approval");
  assert(stageIndex(winner, xpost) === 2, "a winner cross-post at ready must read Clip review");
});

test("pre-approval checkbox is removed from clip cards", "Dec 7 (later, David's direction): the Batch 6 checkbox could not waive the platforms' own permission prompts (Facebook still popped its Allow card), so David had it removed from the cards entirely", () => {
  excludes(app, "preapprovalRow", "the pre-approval row came back");
  excludes(app, "data-preapprove", "the pre-approval checkbox came back");
  excludes(app, "preapprovalState", "the pre-approval gating came back");
  excludes(app, '"preapprove"', "checking a box still logs an action");
  const css = read("styles.css");
  excludes(css, ".preapprove-row", "pre-approval styling came back");
});

test("verse gate note is one sentence", "Dec 8 (David): the line at the bottom of the verse gate must match the button it points at. Dec 23, 2026 (David, with screenshot): remove the second sentence, leaving only 'Take a moment with it first.'", () => {
  includes(app, '<div class="verse-gate-note">Take a moment with it first.</div>', "the verse gate note is not the single sentence David asked for");
  excludes(app, "The app opens when you tap Amen.", "the removed second sentence came back");
  excludes(app, "The app opens when you mark it read.", "the old verse gate wording came back");
});

test("verse gate capitalizes God's pronouns and can share the verse", "Dec 23, 2026 (David, with screenshot of Romans 15:13): use a version that capitalizes God's pronouns (Him, His, etc.), and add a share option so he can share the verse with other people. Sharing must not dismiss the gate or skip Amen", () => {
  const b6 = batch6();
  assert(b6.reverenceVerseText("May the God of hope fill you with all joy and peace as you trust in him, so that you may overflow with hope by the power of the Holy Spirit.") === "May the God of hope fill you with all joy and peace as you trust in Him, so that you may overflow with hope by the power of the Holy Spirit.", "Romans 15:13 must read 'trust in Him'");
  assert(b6.reverenceVerseText("Today in the town of David a Savior has been born to you; he is the Messiah, the Lord.") === "Today in the town of David a Savior has been born to you; He is the Messiah, the Lord.", "Luke 2:11 must read 'He is the Messiah'");
  assert(b6.reverenceVerseText("The Word became flesh and made his dwelling among us. We have seen his glory, the glory of the one and only Son, who came from the Father, full of grace and truth.") === "The Word became flesh and made His dwelling among us. We have seen His glory, the glory of the one and only Son, who came from the Father, full of grace and truth.", "John 1:14 must read 'His dwelling' and 'His glory'");
  assert(b6.reverenceVerseText("The shepherds returned, glorifying and praising God for all the things they had heard and seen, which were just as they had been told.") === "The shepherds returned, glorifying and praising God for all the things they had heard and seen, which were just as they had been told.", "Luke 2:20 pronouns are about the shepherds and must stay lowercase");
  assert(b6.reverenceVerseText("God blessed Abraham and his descendants.") === "God blessed Abraham and his descendants.", "a possessive about a person must stay lowercase");
  const scheduled = b6.verseForDay({ "2026-12-23": { ref: "Romans 15:13", text: "as you trust in him" } }, "2026-12-23");
  assert(scheduled.text === "as you trust in him", "no divine antecedent, no capitalization");
  for (const v of b6.FALLBACK_VERSES) {
    assert(!/\b(he|him|his|himself)\b/.test(v.text), `fallback verse ${v.ref} still has a lowercase divine pronoun`);
  }
  includes(app, 'id="verse-gate-share"', "the verse gate has no Share button");
  includes(app, "navigator.share", "sharing does not use the phone share sheet");
  includes(app, "navigator.clipboard.writeText", "sharing has no clipboard fallback");
  includes(app, "Verse copied. You can paste it anywhere.", "the copy fallback gives David no feedback");
  const shareAt = app.indexOf('el.querySelector("#verse-gate-share")');
  const amenAt = app.indexOf('el.querySelector("#verse-gate-read")');
  assert(shareAt > -1 && amenAt > shareAt, "the share handler is missing or out of place");
  assert(!app.slice(shareAt, amenAt).includes("el.remove()"), "sharing must never dismiss the gate");
  assert(!app.slice(shareAt, amenAt).includes("verse_read"), "sharing must never count as the Amen tap");
  const css = read("styles.css");
  includes(css, ".verse-gate-share {", "Share button styling missing");
});

test("outreach section renders only in Outreach mode on Deck", "Dec 8 (David): the OUTREACH section sat at the bottom of the Clips view; David had it removed from there — outreach shows only when the Outreach button is tapped, while its pending badge stays fed in every mode", () => {
  includes(app, 'if (outEl && tasksMode === "outreach") {', "the outreach section is no longer gated to Outreach mode");
  includes(app, 'setBadge("#badge-outreach", openCount)', "Outreach badge is not fed by the open count");
  excludes(app, "Your outreach is at the bottom.", "the Clips header still promises outreach at the bottom");
});


test("Home keeps the Verse of the Day and the mission phrase", "Dec 9 (David, voice call): 'Actually implement that now. I would love to see those two things in the homepage.' After the Amen tap the verse stays on Home under the logo in gold, the mission phrase under it, alerts below both", () => {
  includes(app, 'id="home-verse"', "the Home verse block is gone");
  includes(app, "Two brothers in Christ, using music that ministers to us first, to meet people where they are and point them toward Jesus.", "the mission phrase changed or is gone");
  includes(app, "verseForDay(homeVerseSchedule, homeVerseISO)", "Home no longer resolves the verse the same way the gate does");
  const o = [app.indexOf('id="home-verse"'), app.indexOf('class="home-mission"'), app.indexOf('id="home-alerts"')];
  assert(o[0] > -1 && o[0] < o[1] && o[1] < o[2], "Home order changed: verse, then mission, then alerts");
});



test("Posted stage is tappable on fully manual clips", "Dec 9 (David): 'Please allow me to tap Posted on the clips that are manually posted.' He could tap Approved and Scheduled but not the last step, so he had to wait for Muse's live check after posting a TikTok himself", () => {
  includes(app, 'data-mark-posted="${clip.id}"', "the Posted tap button is gone from the status bar");
  includes(app, "legs.length >= plats.length", "the Posted tap is no longer limited to fully manual cards");
  includes(app, 'e.target.closest("[data-mark-posted]")', "the Posted tap handler is gone");
  includes(app, '"Marked posted by tap in the app (posted by David himself)."', "the Posted tap no longer logs its action");
});


test("card actions refresh only the touched card, no full-view flash", "Dec 9 (David, voice call): approving a card redrew the whole page with a visible flash, even though the stay-in-place fix kept his spot. Card actions now rebuild just that card in place; the full render is only the fallback", () => {
  includes(app, "async function refreshCardForClip(clipId)", "the in-place card refresh is gone");
  includes(app, 'data-card-anchor="card-clip-${clipId}"', "the refresh no longer finds the slot card by its clip anchor");
  const h = app.indexOf('const approve = e.target.closest("[data-approve]")');
  const seg = app.slice(h, app.indexOf('data-concept-save') + 1800);
  assert(!seg.includes("renderTab(currentTab)"), "a card action in the global click handler still re-renders the whole view");
  assert(seg.includes("await refreshCardForClip(id);"), "card actions no longer refresh in place");
});



test("verse runs two points smaller; mission stays white and small", "Dec 9 (David, correction with screenshot): the two-points-smaller note was about the scripture, not the mission. v20261209-05 grew the mission into the verse font by mistake; the verse text is the one that shrinks, and the mission stays small simple text under it", () => {
  const css = read("styles.css");
  const v = css.split(".home-verse-text {")[1].split("}")[0];
  assert(v.includes("font-size: 1.33rem"), "the Home verse text is not at the reduced size");
  assert(v.includes("color: #e9a13b"), "the Home verse lost its gold");
  const m = css.split(".home-mission {")[1].split("}")[0];
  assert(m.includes("font-size: 0.92rem"), "the mission line is not small again");
  assert(m.includes("color: var(--muted)"), "the mission line is not back to simple muted text");
  assert(!m.includes("#e9a13b"), "the mission line is gold again; it must stay white and small");
});

test("story cards deliver an image with a story caption line", "Dec 10: David posts stories himself to add a platform sound, and an MP4 upload would run only as long as the clip instead of the song, so story cards carry the still image (Download image) plus one short story caption shown with the concept and copyable from the card", () => {
  includes(app, "function isImagePath(p)", "image asset detection missing");
  includes(app, "function mediaTag(c)", "slot cards no longer branch image vs video media");
  includes(app, "? mediaTag(clip) : \"\"", "slot card media does not use the image branch");
  includes(app, '"Download image" : "Download clip"', "download button does not switch its label for image assets");
  includes(app, "isStory && c.caption", "story cards do not show their story caption line");
  includes(app, '<span class="copy-k">Story caption</span>', "story caption line label missing");
  const css = read("styles.css");
  includes(css, ".card img.card-img", "story image styling missing from the card");
});


test("music videos section renders from More", "Dec 10, 2026 (David): the Music Videos area ships under More (🎬, above App Updates) with a project list (status + parts progress) and a project view (storyline, bible checklist, part cards in song order, Full Video card); the daily clips flow must stay untouched", () => {
  includes(app, "function renderVideos()", "the Music Videos project list is gone");
  includes(app, "function renderVideoProject()", "the Music Videos project view is gone");
  includes(app, 'from("video_projects")', "the project list no longer reads video_projects");
  includes(app, 'from("video_scenes")', "the project view no longer reads video_scenes");
  includes(app, 'videos: renderVideos, videoproject: renderVideoProject', "the Music Videos views are not wired into the tab renderer");
  const row = app.indexOf('data-goto="videos"');
  const upd = app.indexOf('data-goto="updates"');
  assert(row !== -1 && upd !== -1 && row < upd, "the Music Videos row in More must sit above App Updates");
  includes(app, "function projectProgress(scenes)", "the parts progress helper is gone");
  includes(app, 'class="mv-progress"', "the parts progress bar no longer renders");
  const css = read("styles.css");
  includes(css, ".mv-progress {", "progress bar styling missing");
  includes(css, ".bible-check {", "continuity checklist styling missing");
});

test("scene Request clip button appears only after concept approval", "Dec 10, 2026 (David): on a Music Videos part card the Request clip button appears ONLY after the part's concept is approved; before that it is absent, not greyed. It is the one scoped exception to the removed daily-flow Request button", () => {
  const grab = (name) => {
    const m = app.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`));
    assert(m, `could not extract ${name}`);
    return m[0];
  };
  const factory = new Function(`
    ${grab("sceneConceptState")}
    ${grab("sceneRequestVisible")}
    return { sceneRequestVisible };`);
  const { sceneRequestVisible } = factory();
  assert(sceneRequestVisible({ concept: "idea", status: "requested" }) === false, "the button shows before any concept decision");
  assert(sceneRequestVisible({ concept: "idea", status: "requested", _conceptVerb: "concept_edit" }) === false, "the button shows while an edit still needs approval");
  assert(sceneRequestVisible({ concept: "idea", status: "requested", _conceptVerb: "concept_decline" }) === false, "the button shows on a declined concept");
  assert(sceneRequestVisible({ concept: "idea", status: "requested", _conceptVerb: "concept_approve" }) === true, "the button is missing after concept approval");
  assert(sceneRequestVisible({ concept: "idea", status: "building", _conceptVerb: "concept_approve" }) === false, "the button lingers after the build was already requested");
  includes(app, 'data-scene-request="${scene.id}"', "the scene request button is not rendered");
  includes(app, "${sceneRequestVisible(scene) ?", "the scene card does not gate the button on concept approval");
  includes(app, 'logAction("request", "scene", id', "tapping the button no longer logs the scene build request");
});

test("full video card stays locked until every part is approved", "Dec 10, 2026 (spec): the Full Video card is locked until all parts are at least Approved, with the reason in plain words; only then does it carry the stitched master through its own approval and premiere scheduling", () => {
  const grab = (name) => {
    const m = app.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`));
    assert(m, `could not extract ${name}`);
    return m[0];
  };
  const factory = new Function(`
    ${grab("sceneAtLeastApproved")}
    ${grab("fullVideoUnlocked")}
    ${grab("fullVideoLockReason")}
    return { fullVideoUnlocked, fullVideoLockReason };`);
  const { fullVideoUnlocked, fullVideoLockReason } = factory();
  const scenes = [
    { part_number: 1, status: "approved" },
    { part_number: 2, status: "ready" },
    { part_number: 3, status: "approved" },
    { part_number: 4, status: "posted" },
  ];
  assert(fullVideoUnlocked(scenes) === false, "the full video unlocked while Part 2 was still in clip review");
  assert(fullVideoLockReason(scenes) === "Waiting on Part 2 approval", `the lock reason should name the waiting part, got: ${fullVideoLockReason(scenes)}`);
  scenes[1].status = "scheduled";
  assert(fullVideoUnlocked(scenes) === true, "the full video stayed locked with every part at least approved");
  assert(fullVideoUnlocked([]) === false, "an empty project must read locked");
  includes(app, "function fullVideoCard(project, scenes, clipMap)", "the Full Video card is gone");
  includes(app, "fullVideoUnlocked(scenes)", "the Full Video card no longer checks the lock");
});

test("music videos gated to coming soon", "Dec 10, 2026 evening (David): the built-in tool's quality is not good enough for full music videos, so the section pauses behind a Coming Soon landing page while a better tool (Kling) is lined up. The tab stays in More and the projects/workflow stay intact underneath; nobody can open a project while the gate is on", () => {
  includes(app, "const MUSIC_VIDEOS_COMING_SOON = true", "the Coming Soon gate is off or missing");
  includes(app, "function renderVideosComingSoon()", "the Coming Soon landing page is gone");
  includes(app, "<h3 style=\"margin-top:10px\">Coming Soon</h3>", "the landing page no longer says Coming Soon");
  const rv = app.indexOf("async function renderVideos()");
  const gate = app.indexOf("if (MUSIC_VIDEOS_COMING_SOON) { renderVideosComingSoon(); return; }", rv);
  assert(gate !== -1 && gate < app.indexOf('from("video_projects")'), "renderVideos must show Coming Soon before it ever reads the projects");
  const rp = app.indexOf("async function renderVideoProject()");
  assert(app.indexOf("if (MUSIC_VIDEOS_COMING_SOON) { renderVideosComingSoon(); return; }", rp) !== -1, "the project view must also be gated to Coming Soon");
  includes(app, "function sceneCard(scene, clipMap)", "the part-card workflow was deleted instead of kept underneath the gate");
  includes(app, "function fullVideoCard(project, scenes, clipMap)", "the Full Video card was deleted instead of kept underneath the gate");
});

test("fix package: actor names resolve to a real name, never Someone", "Dec 15, 2026: Matthew asked who 'Someone' was on the edit history. Actions Muse's tooling writes carry no actor stamp, so the profile join came back empty and the fallback printed Someone. actorNameFor resolves joined name, then the profiles list, then Muse (the Muse profile, and any row only Muse's tooling could have written)", () => {
  const m = app.match(/\/\/ FIX15-PURE-BEGIN([\s\S]*?)\/\/ FIX15-PURE-END/);
  assert(m, "could not extract the FIX15 pure block");
  const f = new Function(`${m[1]}; return { actorNameFor, stageTapFor, isDuplicateStageTap, MUSE_PROFILE_ID };`)();
  const profs = [
    { id: "d1", display_name: "David" },
    { id: "m1", display_name: "howe.d.doodatt" },
    { id: f.MUSE_PROFILE_ID, display_name: "Muse" },
  ];
  assert(f.actorNameFor("d1", "David", profs) === "David", "the joined name must win");
  assert(f.actorNameFor("m1", null, profs) === "howe.d.doodatt", "the profiles list must resolve by actor id");
  assert(f.actorNameFor(f.MUSE_PROFILE_ID, null, profs) === "Muse", "the Muse profile must read Muse");
  assert(f.actorNameFor(f.MUSE_PROFILE_ID, null, []) === "Muse", "the Muse profile must read Muse even with no profiles loaded");
  assert(f.actorNameFor(null, null, profs) === "Muse", "an unstamped (tooling-written) action must read Muse, not Someone");
  assert(f.actorNameFor("unknown-id", null, profs) === "Muse", "an unresolved actor must fall back to a real name");
  excludes(app, '|| "Someone"', "the Someone fallback came back in code");
  includes(app, "_actorName: actorNameFor(a.actor_id, a.profiles?.display_name, profs)", "edit history no longer resolves names through actorNameFor");
});

test("approved-by label: the card names the brother who approved it", "Dec 18, 2026 (David): the Closer Than A Brother card sat at Scheduled and David had not approved the final version himself — Matthew's 5:24 AM tap had, which counts as David's, but nothing on the card showed it. The label resolves the newest approve action's actor to a brother's name only: the Muse profile, an unstamped tooling action, or an unresolved actor shows NOTHING rather than a wrong name, and the label appears only at Approved or beyond", () => {
  const m = app.match(/\/\/ FIX15-PURE-BEGIN([\s\S]*?)\/\/ FIX15-PURE-END/);
  assert(m, "could not extract the FIX15 pure block");
  const f = new Function(`${m[1]}; return { approverLabelFor, approvedByLabel, MUSE_PROFILE_ID };`)();
  const profs = [
    { id: "d1", display_name: "David" },
    { id: "m1", display_name: "Matthew" },
    { id: f.MUSE_PROFILE_ID, display_name: "Muse" },
  ];
  assert(f.approverLabelFor("m1", "Matthew", profs) === "Matthew", "a brother's approval must resolve to his name");
  assert(f.approverLabelFor("d1", null, profs) === "David", "the profiles list must resolve the approver by actor id");
  assert(f.approverLabelFor(f.MUSE_PROFILE_ID, "Muse", profs) === null, "the Muse profile is never the approver label");
  assert(f.approverLabelFor(null, null, profs) === null, "an unstamped tooling action shows no approver");
  assert(f.approverLabelFor("unknown-id", null, profs) === null, "an unresolved actor shows no approver rather than a wrong name");
  assert(f.approvedByLabel({ status: "scheduled", _approvedBy: "Matthew" }) === "Approved by Matthew", "a scheduled clip must read Approved by Matthew");
  assert(f.approvedByLabel({ status: "posted", _approvedBy: "David" }) === "Approved by David", "the label must stay after posting");
  assert(f.approvedByLabel({ status: "approved", _approvedBy: "Matthew" }) === "Approved by Matthew", "an approved clip must carry the label");
  assert(f.approvedByLabel({ status: "ready", _approvedBy: "Matthew" }) === "", "a clip still in review shows no label");
  assert(f.approvedByLabel({ status: "scheduled", _approvedBy: null }) === "", "no named approver, no label");
  assert(f.approvedByLabel({ status: "scheduled" }) === "", "a clip with no approve stamp shows no label");
  includes(app, "c._approvedBy = approverLabelFor(a.actor_id, a.profiles?.display_name, profs)", "the loaders no longer stamp the approver from the newest approve action");
  includes(app, "approvedByPill(clip)", "slot cards do not render the approved-by pill");
  includes(app, "approvedByPill(c)", "clip cards do not render the approved-by pill");
  includes(app, 'class="pill pill-approved"', "the approved-by pill lost its approved styling");
});

test("fix package: stage taps derive from the latest recorded state", "Dec 15, 2026 (First Place incident): Matthew's Approve and Scheduled taps landed on cards whose flow was already decided, and a duplicate approve was misread as a final approval. stageTapFor offers only the one stage a clip can still move to, and the handlers re-read the status and block duplicate taps without logging them", () => {
  const m = app.match(/\/\/ FIX15-PURE-BEGIN([\s\S]*?)\/\/ FIX15-PURE-END/);
  assert(m, "could not extract the FIX15 pure block");
  const f = new Function(`${m[1]}; return { stageTapFor, isDuplicateStageTap };`)();
  const none = { approve: false, scheduled: false, posted: false };
  assert(JSON.stringify(f.stageTapFor("ready", {})) === JSON.stringify({ approve: true, scheduled: false, posted: false }), "a clip in review offers Approve only");
  assert(JSON.stringify(f.stageTapFor("ready", { pendingEdit: true })) === JSON.stringify(none), "a rebuilding clip offers nothing");
  assert(JSON.stringify(f.stageTapFor("ready", { conceptBlocked: true })) === JSON.stringify(none), "a concept-blocked clip offers nothing");
  assert(JSON.stringify(f.stageTapFor("approved", {})) === JSON.stringify({ approve: false, scheduled: true, posted: false }), "an approved clip offers Scheduled only");
  assert(JSON.stringify(f.stageTapFor("approved", { isStory: true })) === JSON.stringify(none), "a story never offers the Scheduled stage tap");
  assert(JSON.stringify(f.stageTapFor("approved", { allManual: true })) === JSON.stringify({ approve: false, scheduled: true, posted: true }), "a fully manual approved clip offers Scheduled and Posted");
  assert(JSON.stringify(f.stageTapFor("scheduled", { allManual: true })) === JSON.stringify({ approve: false, scheduled: false, posted: true }), "a scheduled manual clip offers Posted only, never Scheduled again");
  assert(JSON.stringify(f.stageTapFor("scheduled", {})) === JSON.stringify(none), "a scheduled clip offers no stage taps");
  assert(JSON.stringify(f.stageTapFor("posted", { allManual: true })) === JSON.stringify(none), "a posted clip offers no stage taps");
  assert(JSON.stringify(f.stageTapFor("building", {})) === JSON.stringify(none), "a building clip offers no stage taps");
  assert(JSON.stringify(f.stageTapFor("approved", { locked: true })) === JSON.stringify(none), "a locked slot shows state, not taps");
  assert(f.isDuplicateStageTap("approve", "approved") === true, "approve on an approved clip is a duplicate");
  assert(f.isDuplicateStageTap("scheduled", "scheduled") === true, "scheduled on a scheduled clip is a duplicate");
  assert(f.isDuplicateStageTap("posted", "posted") === true, "posted on a posted clip is a duplicate");
  assert(f.isDuplicateStageTap("approve", "ready") === false, "approve on a clip in review is the real action");
  includes(app, "const taps = clip ? stageTapFor(clip.status, {", "the status bar no longer derives its taps from stageTapFor");
  includes(app, "async function freshClipStatus(id)", "stage handlers no longer re-read the latest status");
  includes(app, 'isDuplicateStageTap("approve", st)', "the approve handler lost its duplicate guard");
  includes(app, 'isDuplicateStageTap("scheduled", st)', "the scheduled handler lost its duplicate guard");
  includes(app, 'isDuplicateStageTap("posted", st)', "the posted handler lost its duplicate guard");
});

test("fix package: the TikTok Studio scheduled action is removed", "Dec 15, 2026 (David, Brother Talk): 'that's an error because Matthew doesn't have access to TikTok Studio.' The self-scheduled option is removed from every card; scheduling is Buffer / Muse path only", () => {
  excludes(app, "self-scheduled", "the self-scheduled Studio action came back");
  excludes(app, "(self-scheduled in TikTok Studio)", "the Studio scheduled log body came back");
  includes(app, '"Marked scheduled by tap in the app."', "the scheduled tap no longer logs its plain action body");
});

test("fix package: Brother Talk sends cannot double-post", "Dec 15, 2026 (Matthew): his messages each landed twice. The submit handler had no in-flight guard and never disabled Send, so a double-tap fired two inserts. Now the send locks in flight, the button disables, and every composed message carries one client key the table dedupes on", () => {
  includes(app, "let chatSendInFlight = false;", "the chat send in-flight flag is gone");
  includes(app, "if (chatSendInFlight) return false;", "sendChatMessage lost its in-flight guard");
  includes(app, 'id="msg-send"', "the Send button lost its id, so it cannot be disabled in flight");
  includes(app, "sendBtn.disabled = true", "the submit handler no longer disables Send while sending");
  includes(app, "client_key: chatDraftClientKey()", "composed messages no longer carry their client key");
  includes(app, 'error.code === "23505"', "the unique-key dedupe hit is no longer treated as delivered");
  includes(app, "chatDraftKey = null; // the next composed message gets a fresh key", "a sent message's key is not retired");
  // The migration SQL lives in the build folder only (the supabase/
  // folder is not tracked in the app repo), so its content checks
  // run where the file exists and skip in the CI checkout.
  if (existsSync(join(root, "supabase/messages-client-key-and-realtime.sql"))) {
    const sql = read("supabase/messages-client-key-and-realtime.sql");
    includes(sql, "messages_client_key_unique", "the migration lost the dedupe unique index");
    includes(sql, "add column if not exists client_key", "the migration lost the client_key column");
  }
});

test("fix package: Brother Talk and cards refresh live", "Dec 15, 2026 (David): Brother Talk needed a manual refresh tap to show new messages, and open cards showed stale buttons after the other brother acted. The chat subscribes to realtime inserts with a 15s poll fallback; cards watch clips/actions the same way with a 20s poll over on-screen cards", () => {
  includes(app, "function startChatLive()", "the chat live starter is gone");
  includes(app, 'table: "messages"', "the chat no longer subscribes to message inserts");
  includes(app, '"postgres_changes"', "the realtime subscriptions are gone");
  includes(app, "}, 15000);", "the chat poll fallback interval changed or is gone");
  includes(app, "function startCardLive()", "the card live starter is gone");
  includes(app, 'table: "clips"', "the card watcher no longer subscribes to clip changes");
  includes(app, 'table: "actions"', "the card watcher no longer subscribes to action inserts");
  includes(app, "setInterval(pollVisibleCards, 20000)", "the card poll fallback is gone");
  includes(app, 'if (tab !== "chat") stopChatLive();', "leaving chat no longer tears down its live watch");
  if (existsSync(join(root, "supabase/messages-client-key-and-realtime.sql"))) {
    const sql = read("supabase/messages-client-key-and-realtime.sql");
    includes(sql, "alter publication supabase_realtime add table public.messages", "the migration no longer enables realtime on messages");
  }
});

test("fix package: an edit hides the clip and returns the card to Building", "Dec 15, 2026 (David): 'the moment an edit is posted on a clip, that clip version goes away, the card returns to Building and goes through the same process again, and the card only offers the actions necessary at its current stage.' Media is gated on pendingEdit in both card renderers, and stageTapFor gives a building clip no taps", () => {
  includes(app, "!conceptBlocksClip(clip, s) && versionVisible(clip.status, !!pendingEdit(clip)) ? mediaTag(clip)", "the slot card shows the old version while an edit is pending");
  includes(app, "if (c.storage_path && versionVisible(c.status, !!pendingEdit(c))) {", "the clip card builds the player while an edit is pending");
  const sendEditAt = app.indexOf('const sendEdit = e.target.closest("[data-send-edit]")');
  assert(sendEditAt !== -1, "the send-edit handler is gone");
  const seg = app.slice(sendEditAt, sendEditAt + 1200);
  includes(seg, 'update({ status: "building" })', "sending an edit no longer returns the clip to Building");
  includes(seg, 'logAction("edit", "clip", id, note)', "sending an edit no longer logs the edit");
});

test("fix package 2: any return to Building hides the current version", "Dec 15, 2026, evening (David): the hide is not only for edits posted in the app. Any rework that takes a clip back to Building (including one Muse runs from chat, like animating the Sunshine and Moonlight frames into a new version) hides the old version so the other brother cannot approve it or start a conflicting edit; the rebuilt version is the only one that shows when it lands at Clip review", () => {
  const m = app.match(/\/\/ FIX15-PURE-BEGIN([\s\S]*?)\/\/ FIX15-PURE-END/);
  assert(m, "could not extract the FIX15 pure block");
  const f = new Function(`${m[1]}; return { versionVisible };`)();
  assert(f.versionVisible("building", false) === false, "a version shows while the clip is at Building");
  assert(f.versionVisible("building", true) === false, "a version shows at Building with an edit pending");
  assert(f.versionVisible("requested", false) === false, "a version shows before the first build lands");
  assert(f.versionVisible("ready", false) === true, "the rebuilt version does not show at Clip review");
  assert(f.versionVisible("ready", true) === false, "a version shows at Clip review while a newer edit is pending");
  assert(f.versionVisible("approved", false) === true, "an approved version vanished from its card");
  assert(f.versionVisible("scheduled", false) === true, "a scheduled version vanished from its card");
  assert(f.versionVisible("posted", false) === true, "a posted version vanished from its card");
});

test("fix package 2: Muse's avatar is its own violet M everywhere", "Dec 15, 2026 (David): the Muse edit note on the Sunshine card still rendered as 'Someone' with a red S circle. Muse shows as itself: the name Muse (fixed in the attribution test above) and a violet M avatar matching its Brother Talk bubble, in card history and Brother Talk alike", () => {
  includes(app, 'if (name === "Muse") return `<span class="${cls} avatar-initial avatar-Muse">M</span>`;', "the Muse avatar special case is gone");
  includes(read("styles.css"), ".avatar-Muse { background: linear-gradient(135deg, #7c3aed, #2563eb);", "the Muse avatar lost its violet gradient");
});

test("fix package 2: presence banner and join pop-up", "Dec 15, 2026 (David): a thin banner across the very top of the app shows the other brother is currently online, and a small pop-up appears when he joins while you are already in. Supabase Realtime presence keyed by profile id, both directions", () => {
  includes(index, 'id="presence-banner"', "the presence banner element is gone from the shell");
  includes(index, 'id="presence-toast"', "the presence pop-up element is gone from the shell");
  includes(app, 'supa.channel("ccc-presence", { config: { presence: { key: profile.id } } })', "the presence channel is no longer keyed by profile");
  includes(app, "startPresence();", "presence never starts at boot");
  includes(app, "is currently online", "the standing banner text is gone");
  includes(app, "just joined the app", "the join pop-up text is gone");
  includes(app, 'presenceChannel.track({ name: profile.display_name', "the app no longer announces itself to presence");
  includes(read("styles.css"), ".presence-banner {", "the banner lost its styling");
});

test("story cards: a finished story reads Scheduled and always offers its next step", "Dec 16-17, 2026: story cards were born at Building (the doorbell acked them on insert) and had NO exit — stageIndex mapped a story at ready to Building (0) and the three-stage bar rendered no tap for it, so the Dec 16 verse story and the Dec 17 Family Moment sat stuck until Muse patched them from outside the app. The Dec 15 edited-story Approve rule was logged in pending-changes.md but never shipped. Now: story ready reads Scheduled, an unedited story at ready offers the Scheduled tap, an edited story at ready offers Approve instead, and a scheduled story offers Posted", () => {
  const m = app.match(/\/\/ FIX15-PURE-BEGIN([\s\S]*?)\/\/ FIX15-PURE-END/);
  assert(m, "could not extract the FIX15 pure block");
  const f = new Function(`${m[1]}; return { stageTapFor, storyNeedsApprove };`)();
  const none = { approve: false, scheduled: false, posted: false };
  assert(JSON.stringify(f.stageTapFor("ready", { isStory: true })) === JSON.stringify({ approve: false, scheduled: true, posted: false }), "an unedited story at ready must offer the Scheduled tap");
  assert(JSON.stringify(f.stageTapFor("ready", { isStory: true, storyEdited: true })) === JSON.stringify({ approve: true, scheduled: false, posted: false }), "an edited story at ready must offer Approve, not Scheduled");
  assert(JSON.stringify(f.stageTapFor("ready", { isStory: true, pendingEdit: true })) === JSON.stringify(none), "a rebuilding story offers nothing");
  assert(JSON.stringify(f.stageTapFor("scheduled", { isStory: true, allManual: true })) === JSON.stringify({ approve: false, scheduled: false, posted: true }), "a scheduled story offers Posted only");
  assert(f.storyNeedsApprove({ status: "ready", _lastChangeAt: "2026-12-17T10:00:00Z" }) === true, "an edited story with no approve since must need approval");
  assert(f.storyNeedsApprove({ status: "ready", _lastChangeAt: "2026-12-17T10:00:00Z", _lastApproveAt: "2026-12-17T11:00:00Z" }) === false, "an approve after the edit clears the need");
  assert(f.storyNeedsApprove({ status: "ready" }) === false, "a story with no edits needs no approval");
  assert(f.storyNeedsApprove({ status: "scheduled", _lastChangeAt: "2026-12-17T10:00:00Z" }) === false, "only a story at ready can be waiting on approval");
  assert(f.storyNeedsApprove({ status: "ready", _lastChangeAt: "2026-12-17T10:00:00Z", _lastApproveAt: "2026-12-17T09:00:00Z" }) === true, "an edit after the last approve needs a fresh approval");
  includes(app, 'if (clip.status === "scheduled" || clip.status === "approved" || clip.status === "ready") return 1;', "stageIndex no longer maps a finished story to the Scheduled stage");
  includes(app, 'title="Tap to approve this edited story"', "the edited-story Approve button is not rendered on the story bar");
  includes(app, "storyEdited: isStory && storyNeedsApprove(clip)", "the status bar no longer passes the edited-story state to stageTapFor");
  includes(app, '"Story marked scheduled by tap in the app."', "the scheduled handler lost its story ready->scheduled path");
});

test("ring bell: every card can wake Muse with a nudge action", "Dec 17, 2026 (David): a card that looks stuck should be wakeable from the card itself. The bell next to the talk bubble records a 'nudge' action; the doorbell listener and the watcher relay it to the main chat, which wakes the card and notes what it did. A repeat ring inside ten minutes is not recorded twice, though the button still shows Sent", () => {
  includes(app, "function bellButton(cardType, cardId, label)", "the bell button helper is gone");
  includes(app, 'data-bell="${cardType}|${cardId}|${esc(label)}"', "the bell no longer carries its card reference");
  includes(app, 'bellButton(clip ? "clip" : "slot", clip ? clip.id : s.id, name)', "slot cards do not render the bell next to the talk bubble");
  includes(app, 'bellButton("clip", c.id, c.title)', "clip cards do not render the bell next to the talk bubble");
  includes(app, 'await logAction("nudge", card_type, card_id,', "ringing the bell no longer records a nudge action");
  includes(app, '.eq("verb", "nudge")', "the ten-minute duplicate-ring guard is gone");
  includes(read("styles.css"), ".bell-btn svg {", "the bell lost its icon styling");
});

test("doorbell never flips a story card to Building", "Dec 17, 2026: the doorbell acked every requested clip insert, story cards included, so pre-approved stories seeded days ahead were born at Building — the one state that had no in-app exit. The listener now looks up the slot first and skips story clips entirely; regular clip requests keep the instant ack", () => {
  // doorbell/ lives in the build folder only (not tracked in the
  // app repo), so its content checks run where the file exists and
  // skip in the CI checkout — the Dec 15 CI lesson.
  if (existsSync(join(root, "doorbell/doorbell.py"))) {
    const db = read("doorbell/doorbell.py");
    includes(db, 'slots[0].get("slot_type") == "story"', "the doorbell no longer checks the slot type before acking");
    includes(db, "skipping ack/building flip", "the doorbell story skip is not logged");
  }
});

test("finish tool: one verified step lands a build", "Dec 17, 2026 morning: uploading a finished clip and flipping its row to ready were two separate manual steps; when the flip was skipped or silently failed, every card froze at Building with its file invisible. finish_clip.py uploads video + thumbnail, PATCHes storage_path + status + updated_at, then GET-verifies the row and exits non-zero on any mismatch. Stories finish at scheduled unless their version came from an unapproved edit, when they finish at ready so the Approve button surfaces", () => {
  // hidden_files/ is build-folder-only too; same existsSync guard.
  if (existsSync(join(root, "hidden_files/finish_clip.py"))) {
    const fin = read("hidden_files/finish_clip.py");
    includes(fin, '"scheduled" if is_story and not edited_unapproved else "ready"', "the finish tool's status rule changed");
    includes(fin, "VERIFY FAILED", "the finish tool no longer verifies the row after the PATCH");
    includes(fin, '"updated_at": datetime.now(timezone.utc).isoformat()', "the finish tool no longer stamps updated_at");
  }
});

test("planning: merge, approvals, edit reset, archive, comments", "Dec 22, 2026 (David): Weekly Plan becomes an interactive Planning section the brothers and Muse edit and approve together, quarters to days. Plan state is event-sourced in actions (card_type plan, plan_* verbs) so watcher and doorbell clip flows never see it; an edit must reset the other brother's approval so nobody stays approved on a plan they never saw", () => {
  const m = app.match(/\/\/ PLAN-PURE-BEGIN([\s\S]*?)\/\/ PLAN-PURE-END/);
  assert(m, "could not extract the PLAN-PURE block");
  const P = new Function(`${m[1]}; return { planMergeEvents, planEntryState, planProgress, planEntriesFor, planCoverage, planVerseHorizon, planQuarterKey, planWeekStartISO };`)();
  const seed = [{ id: "e1", kind: "song", level: "day", status: "suggestion", title: "Alpha Walk Last", song: "Alpha Walk Last", date: "2027-01-01", time: "7:30 AM", format: "Story" }];
  const david = "david-id", matthew = "matthew-id";
  let entries = P.planMergeEvents(seed, []);
  assert(P.planEntryState(entries[0], [david, matthew]) === "suggestion", "untouched Muse seed is not a suggestion");
  entries = P.planMergeEvents(seed, [
    { id: "a1", verb: "plan_approve", card_id: "e1", actor_id: david, body: null, created_at: "2026-12-22T01:00:00Z" },
  ]);
  assert(P.planEntryState(entries[0], [david, matthew]) === "approved", "one brother approval is not enough (David Dec 22: either brother approves, like clips)");
  assert(P.planProgress(entries, [david, matthew]).approved === 1, "progress does not count a one-brother approval as approved");
  entries = P.planMergeEvents(seed, [
    { id: "a1", verb: "plan_approve", card_id: "e1", actor_id: david, body: null, created_at: "2026-12-22T01:00:00Z" },
    { id: "a2", verb: "plan_approve", card_id: "e1", actor_id: matthew, body: null, created_at: "2026-12-22T02:00:00Z" },
    { id: "a3", verb: "plan_upsert", card_id: "e1", actor_id: david, created_at: "2026-12-22T03:00:00Z",
      body: JSON.stringify({ ...seed[0], date: "2027-01-02", status: "proposed" }) },
  ]);
  assert(entries[0].approvals[david] === true && !entries[0].approvals[matthew],
    "editing the date did not reset the other brother's approval while keeping the editor's");
  assert(P.planEntryState(entries[0], [david, matthew]) === "approved", "edited entry lost the editor approval that keeps it approved");
  entries = P.planMergeEvents(seed, [
    { id: "a1", verb: "plan_comment", card_id: "e1", actor_id: matthew, created_at: "2026-12-22T01:00:00Z", body: JSON.stringify({ text: "Love it" }) },
    { id: "a2", verb: "plan_archive", card_id: "e1", actor_id: david, body: null, created_at: "2026-12-22T02:00:00Z" },
  ]);
  assert(entries[0].comments.length === 1 && entries[0].archived, "comment or archive event lost in merge");
  assert(P.planQuarterKey("2027-02-14") === "2027-Q1" && P.planQuarterKey("2026-12-25") === "2026-Q4", "quarter grouping wrong");
  assert(P.planWeekStartISO("2027-01-01") === "2026-12-27", "week start (Sunday) wrong for Jan 1 2027");
  const cov = P.planCoverage(entries, ["Alpha Walk Last", "Yes Men"], "2027-01");
  assert(cov.covered.length === 0 && cov.missing.length === 2, "archived entry still counts toward coverage");
  const horizon = P.planVerseHorizon(["2026-12-23", "2026-12-24"], "2026-12-22");
  assert(horizon.through === "2026-12-24" && horizon.warn, "verse horizon under 7 days does not warn");
  includes(app, "<strong>Planning</strong>", "More row does not say Planning");
  includes(app, "Quarters to days: plan it together", "Planning subtitle missing");
  includes(app, 'data-plan-accept', "accept-suggestion action missing");
  assert(!app.includes("needs-brother") && !app.includes("Needs a brother"), "the removed Needs a brother state is back");
  includes(app, 'talkButton("plan"', "plan entries carry no Brother Talk button");
  const seedMatch = app.match(/const PLAN_SEED = (\[.*?\]);/);
  assert(seedMatch, "embedded plan seed missing");
  const seeded = JSON.parse(seedMatch[1]);
  assert(seeded.length === 73, `expected 73 seeded plan entries, found ${seeded.length}`);
  const janSongs = seeded.filter((e) => e.kind === "song");
  assert(janSongs.length === 35 && new Set(janSongs.map((e) => e.song)).size === 35,
    "January seed does not cover all 35 unique published songs exactly once");
  assert(!seeded.some((e) => /fresh fire|walk up/i.test(JSON.stringify(e))),
    "unpublished Walk Up / Fresh Fire leaked into the plan seed");
});

test("concept edits show current version plus previous versions with who edited", "Dec 22, 2026 (David, Brother Talk after editing the Crater concept): 'We need the same note showing the previous edit and who did them like we do with clips.' Before this the card kept showing Muse's original scenery idea and David's edit was invisible while the concept awaited approval", () => {
  const m = app.match(/\/\/ CONCEPT-HISTORY-PURE-BEGIN([\s\S]*?)\/\/ CONCEPT-HISTORY-PURE-END/);
  assert(m, "could not extract the CONCEPT-HISTORY-PURE block");
  const conceptVersions = new Function(`${m[1]}; return conceptVersions;`)();
  // The Crater case, actions arriving newest-first like the loaders fetch them.
  let h = conceptVersions([
    { verb: "concept_edit", body: "Post the plain lyrics video. The one we use for fallback.", created_at: "2026-12-23T01:51:03Z", _actorName: "David" },
    { verb: "concept", body: "Scenery lyric: the lowest place you have ever been.", created_at: "2026-12-21T06:06:17Z", _actorName: "Muse" },
  ]);
  assert(h.current.body.startsWith("Post the plain lyrics video") && h.current.actorName === "David",
    "newest concept edit is not the current concept");
  assert(h.previous.length === 1 && h.previous[0].verb === "concept" && h.previous[0].actorName === "Muse",
    "original concept is not preserved as the previous version with its author");
  // Multiple edits: every older version kept, newest first.
  h = conceptVersions([
    { verb: "concept", body: "v1", created_at: "2026-12-20T00:00:00Z", _actorName: "Muse" },
    { verb: "concept_edit", body: "v2", created_at: "2026-12-21T00:00:00Z", _actorName: "Matthew" },
    { verb: "concept_edit", body: "v3", created_at: "2026-12-22T00:00:00Z", _actorName: "David" },
  ]);
  assert(h.current.body === "v3" && h.previous.map((v) => v.body).join(",") === "v2,v1",
    "multiple concept edits do not keep every previous version newest-first");
  assert(h.previous[0].actorName === "Matthew" && h.previous[1].actorName === "Muse",
    "previous versions lost who edited them");
  // No edits: current is the original, no history note.
  h = conceptVersions([{ verb: "concept", body: "only", created_at: "2026-12-20T00:00:00Z", _actorName: "Muse" }]);
  assert(h.current.body === "only" && h.previous.length === 0 && !h.edited,
    "unedited concept should have no previous versions");
  // Copy-only edit is recorded but never replaces the video idea.
  h = conceptVersions([
    { verb: "concept", body: "the idea", created_at: "2026-12-20T00:00:00Z", _actorName: "Muse" },
    { verb: "concept_edit", body: "Copy edited in the app.", created_at: "2026-12-21T00:00:00Z", _actorName: "David" },
  ]);
  assert(h.current.body === "the idea", "copy-only edit replaced the video idea");
  assert(h.previous.length === 1 && h.previous[0].copyOnly && h.previous[0].actorName === "David",
    "copy-only edit is not recorded in the history with its editor");
  includes(app, "Concept edit history", "the history note is not rendered on concept cards");
  includes(app, "Edited by ${esc(currentConcept.actorName)}", "current concept does not name who edited it");
  includes(app, "c._conceptHistory = conceptVersions(c._conceptActions || [])",
    "a card loader does not build the concept version chain");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);