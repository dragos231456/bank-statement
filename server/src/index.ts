import { exec } from 'node:child_process';
import fs from 'node:fs';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply } from 'fastify';
import { z } from 'zod';
import { analytics, chartSlots, groupsList, loadState, merchantsList, transactionsList } from './analytics/queries';
import { HOST, PORT, WEB_DIST } from './config';
import { type Db, getSetting, setSetting, transaction } from './db';
import { incomeKeywords, setIncomeKeywords } from './analytics/income';
import { baseCurrency, fillBaseAmounts, setBaseCurrency } from './fx/rates';
import { deleteImport, importFile } from './import/importer';
import { TX_KINDS } from './import/types';
import { normalizeText } from './merchants/normalize';
import { connected, disconnected, endSession, restartSession, session, SESSION_ID } from './session';
import { dismissOwnPair } from './transfers/ownTransfers';
import { personalSummary } from './personal';
import { createManualGroup, GroupError, runDetection, setGroupStatus, windowDays } from './simplify/groups';

const OPEN_BROWSER = !process.argv.includes('--no-open');

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 1024 * 1024 });
await app.register(fastifyMultipart, { limits: { fileSize: 50 * 1024 * 1024, files: 20 } });

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.coerce.number().int().positive();
const idParams = z.object({ id });
const range = z.object({ from: date.optional(), to: date.optional() });
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

function bad(reply: FastifyReply, message: string, code = 400) {
  return reply.code(code).send({ error: message });
}

// --- sessions ------------------------------------------------------------------------
// Nothing is kept on disk: every tab has its own database in memory (see session.ts).

declare module 'fastify' {
  interface FastifyRequest {
    db: Db;
    sessionId: string;
  }
}
app.decorateRequest('db', null as unknown as Db);
app.decorateRequest('sessionId', '');

app.addHook('onRequest', async (req, reply) => {
  if (!req.url.startsWith('/api/')) return;
  // Statement data must never land in the browser's disk cache.
  reply.header('Cache-Control', 'no-store');
  if (req.url.startsWith('/api/session/')) return;
  const sid = req.headers['x-session'];
  if (typeof sid !== 'string' || !SESSION_ID.test(sid)) return bad(reply, 'No session: reload the page.', 400);
  req.sessionId = sid;
  req.db = session(sid).db;
});

/** The tab's live connection: while it is open the session lives; when it closes (tab closed or reloaded) the session is deleted. */
app.get('/api/session/:sid/live', (req, reply) => {
  const { sid } = z.object({ sid: z.string().regex(SESSION_ID) }).parse(req.params);
  connected(sid);
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write('event: ready\ndata: {}\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
  res.on('close', () => {
    clearInterval(ping);
    disconnected(sid);
  });
});

/** Sent by the page as it closes, in case the live connection lingers. */
app.post('/api/session/:sid/end', async (req) => {
  const { sid } = z.object({ sid: z.string().regex(SESSION_ID) }).parse(req.params);
  return { ended: endSession(sid) };
});

app.setErrorHandler((err: Error, _req, reply) => {
  if (err instanceof z.ZodError) return bad(reply, err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  if (err instanceof GroupError) return bad(reply, err.message, 409);
  if ((err as { code?: string }).code === 'ERR_SQLITE_ERROR' && /UNIQUE/.test(err.message)) return bad(reply, 'That name is already used.', 409);
  app.log.error(err.message); // the message only: no request details, no statement data
  return reply.code((err as { statusCode?: number }).statusCode ?? 500).send({ error: err.message });
});

// --- meta ---------------------------------------------------------------------

app.get('/api/meta', async (req) => {
  const state = loadState(req.db);
  const slots = chartSlots(state);
  const categories = state.categories.map((c) => ({ ...c, slot: slots[c.id] ?? null }));
  const currencies = (req.db.prepare('SELECT DISTINCT currency FROM transactions ORDER BY currency').all() as { currency: string }[]).map((r) => r.currency);
  const counts = req.db.prepare('SELECT COUNT(*) AS transactions, MIN(date) AS firstDate, MAX(date) AS lastDate FROM transactions').get();
  return { categories, currencies, kinds: TX_KINDS, baseCurrency: baseCurrency(req.db), roundTripWindowDays: windowDays(req.db), netPersonTransfers: getSetting(req.db, 'net_person_transfers') === '1', incomeKeywords: incomeKeywords(req.db), personal: personalSummary(), ...(counts as object) };
});

// --- imports --------------------------------------------------------------------

app.post('/api/imports', async (req, reply) => {
  if (!req.isMultipart()) return bad(reply, 'Send the files as multipart/form-data.');
  // Importing starts a new session: everything from the previous one is deleted first.
  req.db = restartSession(req.sessionId).db;
  const reports = [];
  for await (const part of req.files()) {
    const bytes = new Uint8Array(await part.toBuffer());
    reports.push(await importFile(req.db, part.filename, bytes));
  }
  if (!reports.length) return bad(reply, 'No file received.');
  return { reports };
});

app.get('/api/imports', async (req) => {
  const rows = req.db
    .prepare(
      `SELECT i.id, i.filename, i.bank, i.currency, i.period_from AS periodFrom, i.period_to AS periodTo, i.reconciled, i.report, i.imported_at AS importedAt,
              i.out_total_minor AS outTotalMinor, i.in_total_minor AS inTotalMinor, (SELECT COUNT(*) FROM transactions t WHERE t.import_id = i.id) AS transactions
       FROM imports i ORDER BY i.imported_at DESC`,
    )
    .all() as { report: string; reconciled: number }[];
  return rows.map((r) => ({ ...r, reconciled: r.reconciled === 1, report: JSON.parse(r.report) }));
});

app.delete('/api/imports/:id', async (req, reply) => {
  const { id: importId } = idParams.parse(req.params);
  if (!deleteImport(req.db, importId)) return bad(reply, 'Import not found.', 404);
  return { ok: true };
});

// --- analytics --------------------------------------------------------------------

app.get('/api/analytics', async (req) => {
  const { from, to } = range.parse(req.query);
  return analytics(loadState(req.db), from, to);
});

// --- transactions -------------------------------------------------------------------

const txQuery = range.extend({
  categoryId: id.optional(),
  merchantId: id.optional(),
  kind: z.enum(TX_KINDS as [string, ...string[]]).optional(),
  q: z.string().max(200).optional(),
  excluded: z.enum(['only', 'hide']).optional(),
  counted: z.enum(['only']).optional(),
  income: z.enum(['only']).optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

app.get('/api/transactions', async (req) => transactionsList(loadState(req.db), txQuery.parse(req.query)));

const sharePercent = z.number().int().min(1).max(100).nullable();

const txPatch = z.object({
  categoryOverrideId: id.nullable().optional(),
  /** The user's share of a split payment; null (or 100) = all of it. */
  sharePercent: sharePercent.optional(),
  excludedOverride: z.union([z.literal(0), z.literal(1), z.null()]).optional(),
});

app.patch('/api/transactions/:id', async (req, reply) => {
  const { id: txId } = idParams.parse(req.params);
  const body = txPatch.parse(req.body);
  const sets: string[] = [];
  const args: (number | null)[] = [];
  if (body.categoryOverrideId !== undefined) sets.push('category_override_id = ?'), args.push(body.categoryOverrideId);
  if (body.excludedOverride !== undefined) sets.push('excluded_override = ?'), args.push(body.excludedOverride);
  if (body.sharePercent !== undefined) sets.push('share_percent = ?'), args.push(body.sharePercent === 100 ? null : body.sharePercent);
  if (!sets.length) return bad(reply, 'Nothing to change.');
  const r = req.db.prepare(`UPDATE transactions SET ${sets.join(', ')} WHERE id = ?`).run(...args, txId);
  if (!r.changes) return bad(reply, 'Transaction not found.', 404);
  return { ok: true };
});

/** Splits (or un-splits) several transactions at once, e.g. everything from a shared trip. */
app.post('/api/transactions/share', async (req) => {
  const body = z.object({ transactionIds: z.array(id).min(1).max(1000), sharePercent }).parse(req.body);
  const value = body.sharePercent === 100 ? null : body.sharePercent;
  const update = req.db.prepare('UPDATE transactions SET share_percent = ? WHERE id = ?');
  const changed = transaction(req.db, () => body.transactionIds.reduce((n, t) => n + Number(update.run(value, t).changes), 0));
  return { ok: true, changed };
});

/** Marks transactions as income (true), not income (false), or back to their payer's choice (null). */
app.post('/api/transactions/income', async (req) => {
  const body = z.object({ transactionIds: z.array(id).min(1).max(1000), income: z.boolean().nullable() }).parse(req.body);
  const value = body.income === null ? null : body.income ? 1 : 0;
  const update = req.db.prepare('UPDATE transactions SET income_override = ? WHERE id = ?');
  const changed = transaction(req.db, () => body.transactionIds.reduce((n, t) => n + Number(update.run(value, t).changes), 0));
  return { ok: true, changed };
});

/** "Not a move between my accounts": both sides count again and are not paired again. */
app.delete('/api/transactions/:id/own-pair', async (req, reply) => {
  const { id: txId } = idParams.parse(req.params);
  if (!dismissOwnPair(req.db, txId)) return bad(reply, 'This transaction is not paired.', 404);
  return { ok: true, roundTripsFound: runDetection(req.db) };
});

// --- destinations (merchants) -----------------------------------------------------

app.get('/api/merchants', async (req) => {
  const { from, to } = range.parse(req.query);
  return merchantsList(loadState(req.db), from, to);
});

const merchantPatch = z.object({
  categoryId: id.nullable().optional(),
  excluded: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
  /** The user's own account (e.g. their account at a bank they didn't import): never spending, never income. */
  ownAccount: z.boolean().optional(),
  /** Money in from it: true income, false never income, null decided by the keywords. */
  income: z.boolean().nullable().optional(),
});

app.patch('/api/merchants/:id', async (req, reply) => {
  const { id: merchantId } = idParams.parse(req.params);
  const body = merchantPatch.parse(req.body);
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  if (body.categoryId !== undefined) sets.push('category_id = ?'), args.push(body.categoryId);
  if (body.excluded !== undefined) sets.push('excluded = ?'), args.push(body.excluded ? 1 : 0);
  if (body.displayName !== undefined) sets.push('display_name = ?'), args.push(body.displayName);
  if (body.ownAccount !== undefined) sets.push('own_account = ?'), args.push(body.ownAccount ? 1 : 0);
  if (body.income !== undefined) sets.push('income = ?'), args.push(body.income === null ? null : body.income ? 1 : 0);
  if (!sets.length) return bad(reply, 'Nothing to change.');
  const r = req.db.prepare(`UPDATE merchants SET ${sets.join(', ')} WHERE id = ?`).run(...args, merchantId);
  if (!r.changes) return bad(reply, 'Destination not found.', 404);
  return { ok: true };
});

/** Moves the sources' transactions into the target; later imports of the sources land there too (aliases). */
app.post('/api/merchants/merge', async (req, reply) => {
  const { targetId, sourceIds } = z.object({ targetId: id, sourceIds: z.array(id).min(1).max(200) }).parse(req.body);
  const sources = sourceIds.filter((s) => s !== targetId);
  if (!req.db.prepare('SELECT 1 FROM merchants WHERE id = ?').get(targetId)) return bad(reply, 'Destination not found.', 404);
  transaction(req.db, () => {
    for (const s of sources) {
      const m = req.db.prepare('SELECT key FROM merchants WHERE id = ?').get(s) as { key: string } | undefined;
      if (!m) continue;
      req.db.prepare('UPDATE transactions SET merchant_id = ? WHERE merchant_id = ?').run(targetId, s);
      req.db.prepare('UPDATE merchant_aliases SET merchant_id = ? WHERE merchant_id = ?').run(targetId, s);
      req.db.prepare('INSERT OR REPLACE INTO merchant_aliases(key, merchant_id) VALUES (?, ?)').run(m.key, targetId);
      req.db.prepare('DELETE FROM merchants WHERE id = ?').run(s);
    }
  });
  const roundTripsFound = runDetection(req.db);
  return { ok: true, roundTripsFound };
});

// --- round trips (offset groups) ---------------------------------------------------

app.get('/api/groups', async (req) => groupsList(loadState(req.db)));

app.post('/api/groups', async (req) => {
  const { transactionIds } = z.object({ transactionIds: z.array(id).min(2).max(100) }).parse(req.body);
  return { id: createManualGroup(req.db, transactionIds) };
});

app.delete('/api/groups/:id', async (req, reply) => {
  const { id: groupId } = idParams.parse(req.params);
  if (!setGroupStatus(req.db, groupId, 'dismissed')) return bad(reply, 'Group not found.', 404);
  return { ok: true };
});

app.post('/api/groups/:id/restore', async (req, reply) => {
  const { id: groupId } = idParams.parse(req.params);
  if (!setGroupStatus(req.db, groupId, 'active')) return bad(reply, 'Group not found.', 404);
  return { ok: true };
});

// --- categories and rules ---------------------------------------------------------

app.get('/api/categories', async (req) => req.db.prepare('SELECT id, slug, name, color, sort FROM categories ORDER BY sort, name').all());

app.post('/api/categories', async (req) => {
  const { name, color: c } = z.object({ name: z.string().trim().min(1).max(60), color }).parse(req.body);
  const sort = (req.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM categories').get() as { s: number }).s;
  return { id: Number(req.db.prepare('INSERT INTO categories(name, color, sort) VALUES (?, ?, ?)').run(name, c, sort).lastInsertRowid) };
});

app.patch('/api/categories/:id', async (req, reply) => {
  const { id: catId } = idParams.parse(req.params);
  const body = z.object({ name: z.string().trim().min(1).max(60).optional(), color: color.optional() }).parse(req.body);
  const r = req.db
    .prepare('UPDATE categories SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?')
    .run(body.name ?? null, body.color ?? null, catId);
  if (!r.changes) return bad(reply, 'Category not found.', 404);
  return { ok: true };
});

app.delete('/api/categories/:id', async (req, reply) => {
  const { id: catId } = idParams.parse(req.params);
  const cat = req.db.prepare('SELECT slug FROM categories WHERE id = ?').get(catId) as { slug: string | null } | undefined;
  if (!cat) return bad(reply, 'Category not found.', 404);
  if (cat.slug === 'uncategorized') return bad(reply, 'Uncategorized can’t be deleted.', 409);
  req.db.prepare('DELETE FROM categories WHERE id = ?').run(catId);
  return { ok: true };
});

app.get('/api/rules', async (req) =>
  req.db.prepare('SELECT r.id, r.pattern, r.category_id AS categoryId, r.source FROM category_rules r ORDER BY r.source DESC, r.pattern').all(),
);

app.post('/api/rules', async (req) => {
  const { pattern, categoryId } = z.object({ pattern: z.string().trim().min(2).max(80), categoryId: id }).parse(req.body);
  const r = req.db
    .prepare("INSERT INTO category_rules(pattern, category_id, source) VALUES (?, ?, 'user') ON CONFLICT(pattern, source) DO UPDATE SET category_id = excluded.category_id")
    .run(normalizeText(pattern), categoryId);
  return { id: Number(r.lastInsertRowid) };
});

app.patch('/api/rules/:id', async (req, reply) => {
  const { id: ruleId } = idParams.parse(req.params);
  const body = z.object({ pattern: z.string().trim().min(2).max(80).optional(), categoryId: id.optional() }).parse(req.body);
  const r = req.db
    .prepare("UPDATE category_rules SET pattern = COALESCE(?, pattern), category_id = COALESCE(?, category_id) WHERE id = ? AND source = 'user'")
    .run(body.pattern ? normalizeText(body.pattern) : null, body.categoryId ?? null, ruleId);
  if (!r.changes) return bad(reply, 'Rule not found (built-in rules can’t be edited).', 404);
  return { ok: true };
});

app.delete('/api/rules/:id', async (req, reply) => {
  const { id: ruleId } = idParams.parse(req.params);
  const r = req.db.prepare("DELETE FROM category_rules WHERE id = ? AND source = 'user'").run(ruleId);
  if (!r.changes) return bad(reply, 'Rule not found (built-in rules can’t be deleted).', 404);
  return { ok: true };
});

// --- settings and exchange rates ----------------------------------------------------

app.get('/api/settings', async (req) => ({
  baseCurrency: baseCurrency(req.db),
  roundTripWindowDays: windowDays(req.db),
  netPersonTransfers: getSetting(req.db, 'net_person_transfers') === '1',
  incomeKeywords: incomeKeywords(req.db),
}));

app.put('/api/settings', async (req) => {
  const body = z
    .object({
      baseCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
      roundTripWindowDays: z.number().int().min(0).max(31).optional(),
      /** Money received from people counts as paid back (subtracted from spending). */
      netPersonTransfers: z.boolean().optional(),
      /** Words that mark money in as income (e.g. "salary", or an employer's name). */
      incomeKeywords: z.array(z.string().trim().max(60)).max(50).optional(),
    })
    .parse(req.body);
  if (body.netPersonTransfers !== undefined) setSetting(req.db, 'net_person_transfers', body.netPersonTransfers ? '1' : '0');
  if (body.incomeKeywords !== undefined) setIncomeKeywords(req.db, body.incomeKeywords);
  let fx = null;
  let roundTripsFound = 0;
  if (body.roundTripWindowDays !== undefined) {
    setSetting(req.db, 'round_trip_window_days', String(body.roundTripWindowDays));
    roundTripsFound = runDetection(req.db);
  }
  if (body.baseCurrency && body.baseCurrency !== getSetting(req.db, 'base_currency')) fx = await setBaseCurrency(req.db, body.baseCurrency);
  return { ok: true, fx, roundTripsFound };
});

app.post('/api/fx/refresh', async (req) => fillBaseAmounts(req.db));

// --- web app --------------------------------------------------------------------------

if (fs.existsSync(WEB_DIST)) {
  await app.register(fastifyStatic, { root: WEB_DIST });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return bad(reply, 'Not found.', 404);
    return reply.sendFile('index.html');
  });
}

await app.listen({ host: HOST, port: PORT });
const url = `http://localhost:${PORT}`;
console.log(`Spend Analytics running at ${url}`);
if (OPEN_BROWSER && fs.existsSync(WEB_DIST)) exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`);
