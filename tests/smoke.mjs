// CCC app live smoke checks: read-only questions about the real data,
// run by hand (or by Muse before a deploy), NOT in CI: a data anomaly
// should be seen and judged, not block an unrelated UI fix.
// Uses the publishable key, which is public by design (it ships in
// app.js). Run: node tests/smoke.mjs
const BASE = "https://isryysmhmxaurhgjwjdd.supabase.co/rest/v1";
const KEY = "sb_publishable_tda-SDg3tVfXwqyPTzcDGA_YzU51WD1";
const ALLOWED = ["requested", "building", "ready", "approved", "scheduled", "posted", "declined"];

let failed = 0;
async function get(path) {
  const r = await fetch(`${BASE}${path}`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`${path} -> HTTP ${r.status}`);
  return r.json();
}
function check(name, cond, detail = "") {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${cond ? "" : " " + detail}`);
  if (!cond) failed++;
}

const clips = await get("/clips?select=id,status,storage_path,result_url");
check("clips endpoint answers", Array.isArray(clips), `got ${typeof clips}`);
check("every clip status is a known status",
  clips.every((c) => ALLOWED.includes(c.status)),
  `unknown: ${clips.filter((c) => !ALLOWED.includes(c.status)).map((c) => c.status).join(",")}`);
const needsFile = clips.filter((c) => ["ready", "approved", "scheduled", "posted"].includes(c.status) && !c.storage_path);
check("no reviewable clip is missing its uploaded file (build-to-app rule)",
  needsFile.length === 0, `${needsFile.length} clips: ${needsFile.map((c) => c.id).join(", ")}`);

// Profiles are only readable by signed-in users under RLS, so the
// publishable key sees zero rows even though both brothers' profiles
// exist; this check can only prove the endpoint answers.
const profiles = await get("/profiles?select=id");
check("profiles endpoint answers (rows are RLS-gated to signed-in users)", Array.isArray(profiles));

for (const t of ["decisions", "messages", "actions", "outreach_items", "community_comments"]) {
  const rows = await get(`/${t}?select=id&limit=1`);
  check(`${t} endpoint answers`, Array.isArray(rows));
}

console.log(failed ? `\n${failed} smoke check(s) failed` : "\nall smoke checks passed");
process.exit(failed ? 1 : 0);
