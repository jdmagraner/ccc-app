// CCC app regression tests: one check per bug that already bit us.
// Plain Node, no dependencies. Run: node tests/run-tests.mjs
// Every test names the incident it guards so a future failure explains
// itself. Static checks only; live data checks live in smoke.mjs.
import { readFileSync } from "node:fs";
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

test("Request clip button only on planned slots with no clip", "Dec 4 (v-07): the button rendered on a card that already had a clip and tapping it reset Crater after its concept approval", () => {
  includes(app, '!clip && s.status === "planned"', "render guard for the Request button is gone or changed");
  includes(app, 'if (!s || s.status !== "planned") return;', "tap-handler guard for clip requests is gone or changed");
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

test("status bar carries the seven true stages", "Dec 3: cards claimed states the workflow was not in; the stage list is the contract", () => {
  includes(app, 'const STAGES = ["Concept requested", "Concept review", "Building", "Clip review", "Approved", "Scheduled", "Posted"]',
    "the stage list changed; if that is deliberate, update this test in the same commit");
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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
