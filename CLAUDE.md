# Spend Analytics

A personal app for one user. It reads Revolut and BCR (George) PDF statements and CSV exports, adds every imported account together, and shows where the money goes: spending by category (donut), by destination (merchant or person), per month, and the largest payments. **It runs entirely in the browser**: a static site, deployed on Vercel (`vercel.json`) or served locally by `npm start` at http://localhost:5180.

## Decisions the user made (don't change without asking)

- **Everything runs in the browser and is session-only; nothing is uploaded or kept.** There is no server (since Dec 2026; it used to be a local Fastify server). Statements are read in the tab (`File.arrayBuffer`), parsed there (pdfjs in a worker) and kept in a SQLite database compiled to WebAssembly (sql.js) in the tab's memory (`core/src/session.ts`, `core/src/db.ts`). Closing or reloading the tab ends the session, data and all (a page restored from the back/forward cache reloads). **Starting an import is a new session**: `importFiles` drops the previous data, settings and corrections first, so all statements must be imported in one go. No smart sessions: no restore, no persistence, nothing in localStorage except the theme.
- **The page may only talk to itself and the exchange-rate API**: the build writes a Content-Security-Policy `<meta>` tag first in the page's `<head>` (`CONTENT_SECURITY_POLICY` in `web/vite.config.ts`: `connect-src 'self' https://api.frankfurter.dev`, no inline scripts, `wasm-unsafe-eval` for SQLite), so it holds on any host without relying on its header settings (Vercel did not apply `vercel.json` in Dec 2026). `vercel.json` adds what a meta tag can't (X-Frame-Options, nosniff, …) when honored. Keep the policy that strict; the theme script is a file (`web/public/theme.js`) for that reason. Dev (`npm run dev`) has no policy, since React's refresh script is inline.
- **Nothing personal goes into the repo.** `.gitignore` covers statements in every format (pdf, csv, xls…), `samples/`, `data/`, databases, screenshots, `personal.json` and `core/test/private/` (the fixture made from a real statement). Tests and docs use made-up names and no real figures.
- **Input is PDF statements (Revolut, BCR George) or CSV exports.** Every imported statement is aggregated; there is no per-bank view. `importFile` tells them apart by content (`%PDF`). Other PDF layouts plug in as a `StatementParser` (`PARSERS`), CSV layouts as a `CsvParser` (`CSV_PARSERS`), both in `importer.ts`. Excel files are refused with "save as CSV".
- **The app is generic; the user's own rules live in a `personal.json` they keep themselves** (git-ignored at the repo root; `personal.example.json` is the tracked template; `core/src/personal.ts`). A static site can't read their disk, so they drop it in with the statements on the Import page or load it in Settings; it stays in the tab's memory only (applied to the current data and every import after, until the tab closes) and is stored in the session database as the `personal` setting, so the importer reads it from there. It holds `categories` (category slug or name → words, seeded as 'user' rules), `incomeSources`, `ownAccounts`, `exclude` (name words, applied to existing and new destinations), `netPersonTransfers`, `countOwnTransfers` and `mainCurrency`. Built-in rules hold only well-known brands and generic words, never local businesses.
- **Moves between the user's own accounts are shown and counted like any row by default; the user can leave them out.** The user asked (Dec 2026) that everything in the statements be there, with the choice to exclude. They are found generically (`core/src/transfers/ownTransfers.ts`): money out of one imported account paired with money in to another, same currency, within 3 days, amounts within max(1.00, 2%), and a sign it is the user's own (a top-up, an `internal` row, the other bank's name in the text, or the statement owner's name as counterparty; a named stranger never pairs; a card payment pairs only with a top-up or when it names the other bank). Pairs are stored in `own_pair_id` and badged "between your accounts"; the money-out side goes to the category "Your other accounts" (slug `own-accounts`); the money-in side is a top-up, which never counts anyway. Switch "Count moves between your own accounts" (`count_own_transfers` setting, on by default; Dashboard and Settings): off, both sides become `internal`. Single rows are excluded with the usual "In analytics" select, a whole destination (e.g. "Revolut") on the Destinations page. ✕ on the badge says it isn't a move (`own_pair_dismissed`). A destination flagged "Your account" (Destinations page, or `ownAccounts`) never counts. BCR transfers whose counterparty is the statement's owner are `internal` at parse time.
- **Income is shown, never counted as spending.** What is income is chosen per payer in the Income card ("Choose what is income": Automatic / Income / Never income, `merchants.income`), per transaction (selection bar, `income_override`), or by keywords (`income_keywords` setting, default salary words in several languages, edited in Settings). Precedence: transaction, then payer, then keywords. Only `transfer_in` and `other` money in can be income (never top-ups). Dashboard card "Income" (total, per month, sources, left after spending); Transactions `?income=only`. Income is never "paid back" money, even with the switch below on.
- **Only money spent matters.** Money in only matters when it is income, part of a round trip (below), a refund, or paid back (switch below).
- **Round trips are simplified.** "1000 out to X, 1000 back from X" counts as 0. Exact pairs (same destination, currency and amount within the window, default 3 days) are found automatically and listed under Round trips, with Undo. Any other set of rows can be netted by hand (Transactions page, select, "Simplify into one"): it counts `max(0, out − in)` on the largest outflow's destination and category.
- **Split payments count only the user's share.** A transaction can carry `share_percent` (1-100; e.g. 50 for a hotel paid 50/50 with someone). Set from the Transactions page selection bar ("Split 50/50", "Other share…", "Remove split") or `POST /api/transactions/share`. Split is per transaction, not per destination.
- **Global switch "Subtract money people sent back"** (`net_person_transfers` setting, off by default; Dashboard and Settings). Most transfers the user receives are others paying back their part of something the user paid, so when on, every `transfer_in` is negative spending on that person, category People unless the transfer was given another category. Top-ups and bank payments in never count.
- **Destinations can be excluded** from analytics; a transaction can override its destination either way.
- **Categories come from built-in keyword rules plus the user's corrections**, remembered per destination for the session. Fully offline, no AI.
- **Several currencies are converted to one main currency** with the ECB rate of each transaction's date (Frankfurter API, cached in the session's database). Original amounts stay visible. Default main currency: that of the imported statement with the most rows (or `mainCurrency` in personal.json).
- **In-browser SQLite** (sql.js, WebAssembly), a new in-memory database per session; the same build runs the tests in Node.
- Never send statement contents to an outside service. Exchange-rate requests carry only dates and currency codes.
- Out of scope: Excel import, PDF layouts other than Revolut and BCR, budgets, AI categorization. Income is limited to the Income card (salary sources), no income analytics beyond it.

## What counts as spending

`core/src/analytics/effective.ts` is the single definition; every total and chart aggregates its items:

0. Every amount is first scaled to the user's share (`ownAmount`: `share_percent` of the base amount, rounding the size so money out and money in round alike).
1. Money out of `card_payment`, `transfer_out`, `atm`, `fee`, `other` is spending. Revolut's row amount already includes the fee ("Fee:" line), so the fee is never added again.
2. `topup`, `exchange`, `internal` and other money in are ignored.
3. A `refund` is negative spending for its destination and category. With the `net_person_transfers` switch on, so is a `transfer_in` (item flagged `paidBack`), unless it is income (`analytics/income.ts`).
4. An active round-trip group becomes one item: `max(0, out − in)` over its members' shares, dated, placed and categorized as its largest outflow.
5. Exclusion: the transaction's override, else the destination's flag.
6. Category: the transaction's override, else the destination's category, else rules (`core/src/categorize/categorize.ts`: user rules, then the kind's fixed category for transfers/ATM/fees, then built-in rules, then Uncategorized). Built-in rules match whole words and never apply to transfers, so a person's name can't hit a shop keyword.

## The Revolut PDF (checked against a real English RON statement, Dec 2026)

- Page header "RON Statement"; "Balance summary" with a `Total` row (opening, money out, money in, closing); then "Account transactions from … to …" with columns Date, Description, Money out, Money in, Balance. The table header repeats on every page; a footer starts at "Report lost or stolen card".
- Each row is one line; detail lines follow: `Transaction Id:`, `To:`, `From:`, `Card:`, `Reference:`, `Fee: X RON` (+ the net amount in the Money out column), `Revolut Rate … ` (+ the original amount, e.g. `£1,067.24`), the own IBAN, or a line with only an amount (what an exchange received). Detail-line amounts are never a second transaction.
- Money out vs money in is told apart **by x position** (amounts are left aligned at the column header's x; Balance is right aligned).
- The description is Revolut's cleaned merchant name (the brand, while `To:` has the station and city), so destinations key on the description; transfers key on the person (`person:<name>`) so "Transfer to X" and "Transfer from X" share a destination.
- "Reverted from … to …" (and any other section) is skipped and counted in the import report; it has no Balance column.
- Kind is inferred from wording (`inferKind` in `revolutPdf.ts`): "Apple Pay top-up by *1234" → topup; "Payment from X" → topup when X is the statement holder (name read from the page header, `owner`), else `other` (`payerOf`; a bank payment never counts as paid back); "Exchanged to EUR" → exchange, "Transfer to/from" → transfers, "Metal plan fee" → fee, a `Card:` line → card payment (money out) or refund (money in). Wizz Air rows have no card line and come out as `other`, which still counts.
- **Reconciliation guards the parse**: every row must satisfy previous balance + amount = balance, and the sums must equal the Balance summary. A real statement reconciles exactly.
- Fingerprint for duplicates: `<currency>:id:<Transaction Id>`, so overlapping statements import without duplicates. The same file twice is refused (sha256 per currency).
- Only English labels exist in `labels.ts`; a Romanian-language statement would need its labels added there after checking a real one.

## The BCR George PDF (checked against real RON statements, Dec 2026)

- English layout: "ACCOUNT STATEMENT #…" and "BANCA COMERCIALA ROMANA"; "Owner", "Product currency", a "period:" line, then the table header "Operation Date … Debit … Credit". Every page starts with the bank's header block, so the body restarts at "period:".
- Rows start with `MM/DD/YYYY HH:MM` at the date column; debit and credit are told apart by right edge; the 10+ digit reference is the Transaction Id. Text wraps over lines and across pages (`joinWrapped` glues "06-01-" + "2026").
- Kinds by wording: "Retragere numerar" → atm; "Tranzactie comerciant" → card payment / refund, merchant cleaned by `cleanMerchant` (processor prefixes, cities, legal suffixes, store numbers); card payments to Revolut stay card payments (the own-transfer pairing catches them); transfers read Platitor / Beneficiar / Detalii, and the owner as counterparty → internal.
- **Reconciliation**: per day (initial − debits + credits = final, and the "Final transactions" totals), the period totals, opening and closing. Real statements reconcile exactly.
- People match across banks by `nameWords` (`merchants/normalize.ts`: sorted words, no honorifics, initials or "persoana fizica"), so "IONESCU M MARIA-ELENA PERSOANA FIZICA" lands on Revolut's "Maria-Elena Ionescu".
- BCR shows a saved beneficiary's nickname (e.g. only a first name); those stay separate destinations until merged by hand.

## CSV import

- `csv.ts`: decoding (UTF-8/BOM, UTF-16, else Windows-1250), RFC 4180 rows with the delimiter detected (`,` `;` tab), amounts and dates whose format (decimal comma; day- or month-first) is decided once per file.
- `revolutCsv.ts`: the Revolut app export (Type, Product, Started Date, Completed Date, Description, Amount, Fee, Currency, State, Balance). One statement per currency; only COMPLETED rows of product Current (others are listed as skipped); the fee is folded into the amount like the PDF (which way is decided by the balances); "To X" becomes "Transfer to X" so destinations match the PDF. Checked against the running balance.
- `genericCsv.ts`: any bank's CSV whose header row (within the first 40 rows) names a date, an amount or debit + credit, and a description or counterparty, in English or Romanian (`NAMES`). Kind from wording (`genericKind`): ATM, card/POS, transfers; otherwise money out is a payment and money in a transfer (so income keywords and the paid-back switch work). Bank label "CSV". A file naming no currency uses the main currency and says so; without a Balance column the rows can't be checked, so the import shows "Check report".
- **The same row from another format is skipped** (`sameRowFinder` in `importer.ts`): same currency and amount and the same balance within 3 days, or with no balance on either side the same day and a word in common. So a CSV of a month already imported as PDF adds nothing. Identical rows within one CSV are kept (`occurrence` in the fingerprint).
- Not checked against a real CSV yet (none was available, Dec 2026): if a bank's export is read wrong, add its header names to `NAMES` or give it its own `CsvParser`.

## Commands

```
npm start          # build, then serve it on :5180 with the production security headers and open the browser (start.cmd does the same)
npm run dev        # Vite dev server on :5174 (no CSP in dev: React's refresh script is inline)
npm run build      # static site in dist/ at the repo root (what Vercel serves; its default for Vite)
npm test           # vitest (core/test), with the same sql.js as the browser
npm run typecheck  # tsc for core and web (web also checks that core uses no Node API)
npm run dump-pdf -- ../samples/x.pdf          # positioned text lines of a PDF (parser work)
npm run scrub-fixture -w core -- <pdf> test/private/<name>.json  # fixture with names, IBANs, cards, ids, references replaced; still real amounts, so keep it in test/private/
npx vite preview --port 5181 --strictPort     # (in web/, after a build) a second copy for trials; tabs share nothing anyway
```

## Deploying (Vercel)

Import the repository in Vercel with the root directory left at the repo root (framework Vite or Other). The build is `npm run build` and the output `dist/` at the repo root, which are Vercel's defaults for Vite, and `vercel.json` says the same; nothing else needs setting. No environment variables, no server, no functions. Routes are hash routes (`#/…`), so no rewrites are needed. Vercel's build may not see the repo's `vercel.json` (it saw a rewritten one in Dec 2026), so the build must not depend on reading it.

## Layout

- `core/` (`@spend/core`): everything the app does with statements, as plain TypeScript that runs in the browser (and in Node for tests and scripts): zod, `pdfjs-dist` (legacy build), sql.js. No Node APIs in `src/` (web's typecheck fails if one creeps in); hashing uses Web Crypto.
  - `src/index.ts`: what the web app imports. `src/api.ts`: `createApi(session)`, the functions the pages call (formerly the HTTP routes), errors as `ApiError`. `src/session.ts`: the tab's `Session` (database, personal rules, restart on import).
  - `src/db.ts`: sql.js behind the small node:sqlite-like API the code uses (`prepare` → `get/all/run`, `exec`, `close`; compiled statements are cached per SQL text and freed on close). `initSqlite(wasmUrl)` once, then `openDb()`. Schema as numbered migrations (`PRAGMA user_version`); append, never edit a shipped one.
  - `src/money.ts`: amounts are integers in hundredths for every currency (Revolut prints two decimals everywhere, even HUF).
  - `src/import/`: `pdfText.ts` (pdfjs → lines of positioned items), `labels.ts`, `revolutPdf.ts` (parser + reconciliation), `georgePdf.ts` (BCR), `importer.ts` (dedupe, store, then detect round trips and convert currencies). The file's sha256 is taken before pdfjs reads the bytes (pdfjs detaches the buffer).
  - `src/merchants/normalize.ts`: destination keys. Merging destinations adds `merchant_aliases`, so later imports land in the merged one.
  - `src/categorize/`: `builtinRules.ts` (seeded categories by stable `slug`, keyword lists), `categorize.ts`. Categories and built-in rules are seeded into each new session.
  - `src/simplify/`: `detect.ts` (pure pairing), `groups.ts` (storage). A dismissed group is kept so its pair isn't detected again; a transaction is in at most one group.
  - `src/transfers/ownTransfers.ts`: pairs moves between the user's own accounts (see above).
  - `src/personal.ts`: parses a `personal.json` and applies it to a session.
  - `src/fx/rates.ts`: Frankfurter `https://api.frankfurter.dev/v1/{from}..{to}?base=EUR&symbols=…`, rates per EUR, latest earlier rate (up to 10 days) for weekends. Failed fetches leave `base_amount_minor` NULL; those rows are left out of totals and counted (banner with Retry).
  - `src/analytics/queries.ts`: loads everything per request (a few thousand rows) and aggregates; `chartSlots` gives the all-time top 7 categories a color slot.
- `web/`: React 19 + Vite + Tailwind v4 + Recharts 3. Hash routes: dashboard, destinations, transactions, simplify (Round trips), import, settings. `src/api.ts` loads SQLite and the pdfjs worker (Vite `?url` imports), holds the tab's `Session` and wraps `createApi` in promises.
  - `src/types.ts` mirrors what `core/src/api.ts` returns; keep in sync.
  - Charts follow the dataviz skill: the validated reference palette (8 slots, separate light/dark steps in `src/index.css`), a category keeps its color in every period, at most 7 colored categories + Uncategorized + "Other" (gray), 2px surface gaps, tooltips, ranked list beside the donut for names and figures.

## Environment notes

- Node 26 on this machine. In Git Bash, prefix commands that pass `#/…` or `x=/…` arguments with `MSYS_NO_PATHCONV=1`.
- tsx scripts outside the repo need `.mts` and `file:///D:/…` import URLs.
- Screenshots: drive headless Edge (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`) over the DevTools protocol and wait for "Loading…" to disappear; set `prefers-color-scheme` with `Emulation.setEmulatedMedia` for dark mode.
- npm skipped the esbuild postinstall scripts (allow-scripts). Vite and tsx still work.
- Screenshot scripts run from Git Bash need `MSYS_NO_PATHCONV=1` (else `#/settings` becomes a Windows path) and then Windows-style paths for the script and output folder.

## Verifying changes

- `npm test` and `npm run typecheck`.
- Real statements: import them all at once on the Import page; every report must say the balances match. Never write real totals, names or merchants into this file or the tests.
- Tests that need real data run only where it exists: `importer` needs `core/test/private/revolut-ron-2026.json`, and the real-figure checks of the Revolut parser live beside it in `core/test/private/revolutPdf.private.test.ts` (git-ignored: real amounts never go in a tracked test), the "real BCR statements" block in `georgePdf.test.ts` needs a `george` folder somewhere under `samples/`. Tests never read `personal.json`.
- In the browser: `npm start`, import all the real statements at once (with `personal.json`), check the reports and the pages, and watch the network: the only requests leaving the page go to api.frankfurter.dev, and the console shows no CSP violations. Reloading the tab must leave nothing.
