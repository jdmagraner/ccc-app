# Cross Company Crew App — standalone build (Phase 1 scaffold)

This is the groundwork for the standalone CCC app from the approved rebuild
plan: its own web address, a real database, and private logins for David and
Matthew, replacing the spreadsheet-powered dashboard. The old dashboard and
the Muse-hosted app are untouched and keep running until this one is proven
in a parallel run and David calls the cutover.

## What's in this folder

| File | What it is |
|---|---|
| `supabase/schema.sql` | The whole database in one script: tables, privacy rules, and the private "clips" storage bucket. Run once in Supabase. |
| `index.html` | The app shell: sign-in screen, top bar, and the six-tab bottom dock (Home, Clips, Calendar, Decisions, Chat, More). |
| `app.js` | The app logic, wired to Supabase: magic-link sign-in, sessions, and every tab reading and writing the database. Config placeholders sit at the top. |
| `styles.css` | Mobile-first styling, light theme by default, matching the current app's look. |

## Architecture, in plain terms

- **Frontend:** three plain files (HTML, CSS, JS), no build step. It can be
  hosted free as static files from David's GitHub repo and added to a phone
  home screen so it opens like a real app.
- **Backend: Supabase** (free tier). It provides the parts a real app needs:
  - **Postgres database** — profiles, songs, slots, clips, decisions,
    actions, messages (Brother Talk), and live numbers. Records can be
    edited and completed in place, unlike the append-only Sheet.
  - **Auth** — magic-link sign-in. Each person gets a one-tap link by email;
    no passwords exist. Every action is stamped with who really did it.
  - **Storage** — a private `clips` bucket, so clip previews play inside the
    app for signed-in users only. No public links, no Drive detour.
  - **Row Level Security** — every table is locked so only signed-in users
    (in practice: David and Matthew) can read or write anything.
- **Muse's connection:** Muse uses a separate **service role key** that
  bypasses the user rules. That is how Muse reads a request the moment it
  is tapped and writes results back instantly — no 2-minute polling watcher,
  no Sheet bridge. The service role key is a master key: it stays with Muse
  and never goes in the frontend code, in GitHub, or in chat.

## David's steps (about 10 minutes, at a computer)

1. **Create a free Supabase account** at supabase.com using your email, and
   confirm it.
2. **Create a new project** (name it anything, e.g. `ccc-app`). Pick a region
   in the western US, set a database password when asked, and save that
   password in your password manager (Muse does not need it).
3. **Run the schema:** in the project, open **SQL Editor → New query**, paste
   the entire contents of `supabase/schema.sql`, and click **Run**. It should
   finish with no errors.
4. **Set the sign-in redirect:** open **Authentication → URL Configuration**
   and set the **Site URL** to the app's web address once it is deployed
   (Muse will tell you the exact address; until then this step can wait).
5. **Copy three values** from **Project Settings → API**:
   - the **Project URL**,
   - the **anon / public key**,
   - the **service_role key** (marked secret on that page).

### How the keys reach Muse — securely, never in chat

Do **not** paste any key into a chat message. Instead:

- Save all three values in the **Secure Vault** when Muse prompts you with
  its capture page (the same way the YouTube and DistroKid logins were
  saved), labeled "Supabase CCC app". Muse reads them from the vault.
- The Project URL and anon key are not really secrets (the anon key ships in
  the public frontend, protected by the privacy rules), but send them through
  the vault too so everything arrives in one place.
- The **service_role key is the one true secret.** Vault only, never chat,
  never email, never in the GitHub repo.

## Deploy outline (after the keys are in)

1. Muse puts `SUPABASE_URL` and `SUPABASE_ANON_KEY` into `app.js`
   (top of file, clearly marked).
2. The three frontend files go into David's GitHub repo (e.g. a new
   `ccc-app` repo) and are served as a static site (GitHub Pages or
   equivalent) — that becomes the app's own web address.
3. That address goes into Supabase's **Site URL** setting (step 4 above) so
   magic links land back in the app.
4. David and Matthew each sign in once with their email; the magic link
   registers who is who automatically, and their phones stay signed in.
   David adds the app to his home screen for one-tap opening.
5. Muse connects with the service role key and verifies the full loop:
   a request tapped in the app is visible to Muse instantly.
6. **Parallel run, then cutover** — per the plan: both apps live for a few
   days, the new one is used for real work and verified against the old one,
   and only then does Matthew's link switch over. The old dashboard is
   frozen as a backup, never deleted.

## Batch 6 data conventions (Dec 7, 2026)

Three data contracts the app now depends on. Muse's daily runs maintain all three;
nothing here needs a new table.

**All-time post record (`live_numbers`).** Beside the newest-6 `Post · <Platform> · <Title>`
rows (which still rotate and get deleted as they age out), every post ever measured also
lives permanently under `AllTime · <Platform> · <Title>` with the same metric names. The
analytics runs upsert the AllTime rows with the latest values every time they write a
post's Post rows, and never delete an AllTime row. Home's Top Clips and the Wall of Fame
rank from the merged record. This exists because Home Is Her Name (103 TikTok views) fell
off the podium when its Post row aged out.

**Daily winner (`live_numbers`).** When the morning analytics run picks a day's TikTok
winner, it also writes `Winner · <Day ISO> · <Platform> · <Title>` rows (Views, Saves,
Shares, Comments, Likes as read for the winning post). Home's Yesterday's Winner card
reads the pick for yesterday's posts; no rows for a day, no card.

**Verse of the Day schedule (`actions`).** The verse gate's schedule lives in the actions
table: one row per day with `verb = "verse"`, `card_type = "verse"`, actor = Muse, and
`body` a JSON string `{"date": "YYYY-MM-DD", "ref": "Isaiah 41:10", "text": "..."}`
(NIV). The Social Media Manager's daily flow keeps verses loaded at least a day ahead
(the same verse the 8 AM story will use); seeded Dec 7-20, 2026. A user's read is an
actions row `verb = "verse_read"`, `card_type = "verse"`, `body` = the app-day ISO date
(the app day starts at 5:00 AM local). If a day has no scheduled verse, the app falls
back to a built-in verse list, so the gate always shows a verse.

**Pre-approval (`actions`).** A clip card's pre-approval checkbox writes
`verb = "preapprove"` (or `"preapprove_clear"` to undo), `card_type = "clip"`,
`card_id` = the clip id. The check only counts while it is newer than the card's latest
`edit` / `concept_edit` action. Muse's runs check this before asking David for any
scheduling or posting approval on that card.

## Not in this scaffold (later phases)

- Seeding the 47-song catalog and migrating history from the Sheet.
- Wiring Muse's twice-daily analytics to write Live Numbers here.
- Full Catalog and Creative Hub screens under More.
- Realtime push (Supabase supports it; polling-free reads come first).
