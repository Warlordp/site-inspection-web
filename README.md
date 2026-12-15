# Site Inspection (shared web app)

Structural site inspection app for the team. Everyone signed in sees the same inspections.

- `site/`: the website published to GitHub Pages on every push to `main`
- `site/config.js`: Supabase project URL and public anon key
- `setup.sql`: run once in the Supabase SQL editor to create tables, access rules and the photo bucket
- `src/supa.js`: entry used to bundle the Supabase client into `site/supa.js`

Access: anyone whose email domain is in `allowed_domains`, or whose email is in `allowed_emails`. Admins manage both from the app's Menu › Team access.
