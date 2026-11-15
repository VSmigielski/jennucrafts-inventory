# JennuCrafts Inventory — v1

A single-page React + TypeScript app on Supabase for tracking PLA spools and reserving filament for print jobs.

- **Add a spool:** brand, color, grams. Each brand + color is one total: adding Elegoo Black again adds the grams to the existing Elegoo Black row (spools of the same brand and color are interchangeable).
- **Edit and search spools:** search by brand or color; *Edit* on a row changes its brand, color or remaining grams (never below what's reserved, never into a duplicate brand + color).
- **Prices:** each spool row has a regular and a paid price per kg; restocking averages them by weight, and every
  purchase is logged (`stock_purchases`). The Spools tab shows the discount and the stock value.
- **COGS:** a model can use several filaments (parts with grams + a default filament). Filament cost per print is
  Σ grams × paid price / 1000 (`model_costs`). Reserving a model reserves every part in one transaction
  (`reserve_model`, spools locked in a fixed order so concurrent orders can't deadlock) and stores the cost on each
  reservation. Parts can be switched to another filament per order.
- **Print time:** each model can store the slicer's print-time estimate (type `1h25m`, `1:25` or `85`); the reserve
  form, cost-by-color table and assistant show the total for an order (items printed one after another).
- **Plates:** a model can be printed as several plates (e.g. Base + Shade), each with its own print time and
  filaments. Grams, COGS and print time add up over the plates; reserving takes everything at once.
- **Models:** the things you print, with grams per print from Elegoo Slicer. Reserving by model + quantity lets the server work out the grams. Each model can hold a photo (shown as a thumbnail) and its 3MF / STL files, stored in a private Supabase Storage bucket (`model-files`, 50 MB per file).
- **After printing:** *Printed* records the actual grams used, deducts them and closes the reservation; *Failed* deducts the grams but keeps the reservation open for a reprint; *Cancel* frees the grams. Every attempt is kept in a print log.
- **Assistant:** ask in plain English ("Can I print three black card stands?"). It looks up the model and spools, shows a proposal card with the numbers, and reserves only when you click **Approve**.
- **Reserve grams for a print job:** pick a spool, enter grams and a job name.
- **See stock per spool:** remaining, reserved, and available (remaining − reserved).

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

Files:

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
| `src/lib/inventory.ts` | Data access: list stock, add spool, call `reserve_filament`, turn errors into readable messages |
| `src/components/*` | Add-spool form, reserve form, spool table, active reservations |
| `scripts/race-test.mjs` | Fires 5 parallel 300 g reservations at a 1000 g spool; expects 3 to succeed |

## Run it locally

You need **Node.js 20+**. The commands below are for PowerShell on Windows; they work the same in any terminal.

```powershell
cd "D:\JennuCrafts Inventory"
npm install
```

Then pick **one** database option. (The hosted project is already set up; this is for a fresh copy.)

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

```
Browser ──"Can I print three black card stands?"──▶ Edge Function `assistant` (runs as the signed-in user)
                                                     │  Claude (tool use), read-only tools:
                                                     │   find_models · find_spools · propose_reservation
                                                     ▼
                                    proposal card (numbers from Postgres) ──Approve──▶ reserve_product
                                                                                      (same transaction + row lock
                                                                                       as the Reserve button)
```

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

## Deployment

Hosted on Netlify (project **jennucrafts-inventory**), building from this GitHub repo:
every push to `main` rebuilds and publishes the site. Build settings live in `netlify.toml`.

## Next steps (not in v1)

- Mark a reservation as printed (consumed, deducting grams) or cancelled (released).
- Log actual usage, including failed prints.
- Products with saved Elegoo Slicer estimates, quotes, and draft orders.
- The assistant that turns "Can I print three black card stands?" into these database calls.
