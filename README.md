# JennuCrafts Inventory

**Filament inventory, print reservations and cost of goods for a small 3D-printing shop — with an AI assistant that
turns “Can I print three black card stands?” into a reservation you approve.**

**[Try the live demo →](https://jennucrafts-inventory.netlify.app/demo/)** (sample data, nothing to install; resets on refresh)

![The assistant proposing a reservation for 3 card stands, with per-filament grams, availability, print time and cost](docs/assistant.png)

## What it does

- **Stock per filament** — one row per brand + color with remaining, reserved and available grams, a regular and a
  paid price per kg (restocking averages prices by weight) and the value of the stock on hand.
- **Models with plates** — each model is one or more build plates; each plate has a print time from the slicer and the
  filaments it uses (grams + default color). Grams, print time and **filament cost (COGS)** add up automatically, and
  *Cost by color* lists the COGS for every color in stock — handy for Etsy color variations.
- **Reservations that can't overbook** — reserve a model × quantity (swapping colors per order if needed); every
  filament of every plate is reserved in one database transaction. After printing, record the actual grams
  (*Printed* or *Failed*, kept in a print log).
- **Assistant** — plain-English requests become a proposal card with the numbers from the database. Nothing is
  reserved until you click **Approve**.
- **Model files** — a photo plus 3MF/STL files per model in private storage.
- **Private by default** — email sign-in; only allow-listed accounts can read or change anything.

## Architecture

```mermaid
flowchart LR
  UI["React + TypeScript (Vite)<br/>Netlify"] -->|"supabase-js (user JWT)"| PG[("Postgres<br/>row-level security")]
  UI -->|"Ask"| EF["Edge Function: assistant"]
  EF -->|"Claude tool use"| C["Claude API"]
  EF -->|"read-only tools, as the user"| PG
  UI -->|"Approve → reserve_model()"| PG
  UI -->|"photos, 3MF, STL"| ST[("Storage<br/>private bucket")]
```

## Key decisions

1. **The database enforces the rules, not the browser.** Stock checks and reservations are Postgres functions that
   run in one transaction and lock the spool rows (in a fixed order, so concurrent multi-filament orders can't
   deadlock). Ten simultaneous requests for the last grams → exactly the ones that fit succeed.
2. **The AI proposes, a person approves.** The assistant only has read-only tools; quantities, grams, availability and
   costs are computed by `propose_model` in SQL, never by the language model. **Approve** calls the same
   `reserve_model` function as the form, so the stock is re-checked under a lock.
3. **One source of truth, enforced by row-level security.** The browser can't write reservations or stock directly;
   every change goes through a function that checks the caller is on the allow-list. The assistant runs as the
   signed-in user, so the same rules apply to it. Every assistant request is logged (`assistant_runs`).

**Stack:** React 19, TypeScript, Vite · Supabase (Postgres, Auth, Storage, Edge Functions/Deno) · Claude API
(tool use) · Netlify (deploys from GitHub).

## How overbooking is prevented

The browser never decides whether there is enough filament. It calls the Postgres function
`reserve_filament(spool_id, grams, job_name)`. That function runs in **one transaction**:

1. `SELECT … FOR UPDATE` locks the spool's row.
2. It sums active reservations and computes available grams.
3. If the request is too big, it raises `insufficient_filament` with the number of grams you're short.
4. Otherwise it inserts the reservation and commits, which releases the lock.

A second request for the same spool waits at step 1 until the first commits, then sees the new reservation.
The app's key can't insert into `reservations` or `spools` directly, so `reserve_filament`, `add_spool_stock` and `update_spool` are the only ways in.
A trigger also stops anyone lowering a spool's remaining grams below what is already reserved.

## Run it locally

You need **Node.js 20+**. Commands are shown for PowerShell; they work the same in any terminal.

```powershell
npm install
npm run dev:demo   # the demo, no database needed → http://localhost:5173
```

For the real app you need a Supabase project:

### Option A — a hosted Supabase project (simplest)

1. Create a project at <https://supabase.com/dashboard> (e.g. name it *JennuCrafts Inventory*).
2. Apply the migrations (every file, oldest first), either:
   - **Dashboard:** open *SQL Editor*, paste the contents of
     each file in `supabase/migrations` in order, and click *Run*; or
   - **CLI:**
     ```powershell
     npx supabase login
     npx supabase link --project-ref YOUR-PROJECT-REF
     npx supabase db push
     ```
3. Copy `.env.example` to `.env.local` and fill in the values from
   *Project Settings → API*: the Project URL and the **publishable** key (`sb_publishable_…`).
   ```powershell
   Copy-Item .env.example .env.local
   notepad .env.local
   ```

### Option B — Supabase running on your machine (needs Docker Desktop)

```powershell
npx supabase init          # once; answer "N" to the VS Code / Deno prompts
npx supabase start         # first run downloads the containers
npx supabase db reset      # applies everything in supabase/migrations
npx supabase status        # shows API URL and publishable key
```

Put the `API URL` and publishable key from `supabase status` into `.env.local`.
`npx supabase init` keeps the existing `supabase/migrations` folder.

### Start the app

```powershell
npm run dev
```

Open <http://localhost:5173>.

### Prove there's no overbooking (optional)

```powershell
npm run test:race
```

Expected output ends with `PASS: no overbooking.` It leaves a spool labelled *Race test* in the table.

## The assistant

- **The model never writes and never does arithmetic.** Its tools are read-only; `propose_model` computes
  quantity × grams per part, whether it fits and the filament cost. Nothing changes until a person clicks **Approve**.
- **One source of truth.** Approve calls `reserve_model`, the same transactional function as the form, so stock is
  re-checked under a row lock and overbooking is impossible even if stock changed since the proposal.
- **Runs as the user.** The function forwards the user's JWT, so row-level security and the owner list apply.
- **Logged.** Every request is stored in `assistant_runs` (prompt, tool calls, proposals, tokens, and the reservation
  an approval created).

Setup: add `ANTHROPIC_API_KEY` under Supabase → Edge Functions → Secrets. Optional `ASSISTANT_MODEL` overrides the
model (default `claude-sonnet-5-5`). Source: `supabase/functions/assistant/index.ts`.

## Sign-in and access

The app requires sign-in (Supabase Auth, email + password). Only accounts listed in
`private.app_users` can read or change stock; anyone else who signs in sees a "No access" screen,
and the database refuses their requests.

To give an account access:

1. Supabase dashboard → **Authentication → Users → Add user → Create new user** (tick *Auto Confirm User*).
2. SQL Editor:
   ```sql
   insert into private.app_users (user_id)
   select id from auth.users where email = 'you@example.com';
   ```

The race test signs in too:
```powershell
$env:JC_EMAIL="you@example.com"; $env:JC_PASSWORD="your-password"; npm run test:race
```

## Project layout

| Path | What it is |
| --- | --- |
| `supabase/migrations/20261111000000_spools_and_reservations.sql` | Tables, `spool_stock` view, `reserve_filament` function, RLS and grants |
| `supabase/migrations/20261111190000_one_stock_row_per_brand_color.sql` | One row per brand + color; `add_spool_stock` adds grams to the existing total |
| `supabase/migrations/20261111200000_edit_spool.sql` | `update_spool`: edit brand, color and remaining grams |
| `supabase/migrations/20261111210000_owner_only_access.sql` | Sign-in required; only accounts in `private.app_users` can read or change stock |
| `supabase/migrations/20261111220000_record_prints.sql` | `record_print` (printed / failed) and `cancel_reservation`, `print_logs` table |
| `supabase/migrations/20261111230000_products.sql` | Models (`products`) with grams per print; `reserve_product` |
| `supabase/migrations/20261111240000_model_files.sql` | Private `model-files` bucket, `model_files` table, storage access rules |
| `supabase/migrations/20261112000000_assistant.sql` | Read-only `propose_reservation`, `assistant_runs` log |
| `supabase/migrations/20261115000000_spool_prices.sql` | Regular / paid price per kg, weighted average on restock, `stock_purchases` |
| `supabase/migrations/20261115010000_model_parts_cogs.sql` | Model filament parts, `model_costs`, `propose_model`, `reserve_model`, `create_model` |
| `supabase/migrations/20261115020000_print_time.sql` | Print time per model (slicer estimate); `propose_model` returns per-item and total time |
| `supabase/migrations/20261115030000_model_plates.sql` | Plates per model (name + print time); filament parts belong to a plate; model time = sum of plates |
| `supabase/functions/assistant/index.ts` | Edge Function: Claude with read-only tools |
| `netlify.toml` | Netlify build settings (public Supabase URL + publishable key) |
| `src/lib/inventory.ts` | Data access: stock, models, plates, reservations; turns database errors into readable messages |
| `src/lib/demo/` | In-browser stand-in for the backend used by the public demo (sample data, same rules) |
| `src/components/*` | Tabs: Reservations (assistant, reserve form, active reservations, print log), Spools, Models (plates, filaments, files, cost by color) |
| `scripts/race-test.mjs` | Fires 5 parallel 300 g reservations at a 1000 g spool; expects 3 to succeed |

## Deployment

Netlify (project **jennucrafts-inventory**) builds from this repo on every push to `main`
(`npm run build:all`): the app at `/` and the public demo at `/demo/` (`VITE_DEMO=true`, see `.env.demo`). The
demo runs entirely in the browser on sample data (`src/lib/demo/`), with a simulated assistant, and never contacts
the real database.
