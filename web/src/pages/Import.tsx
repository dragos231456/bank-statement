import { useRef, useState } from 'react';
import { api } from '../api';
import { useApp } from '../App';
import { Banner, Card, useAsync } from '../components/ui';
import { money, shortDate } from '../format';
import type { ImportReport } from '../types';

export function Import() {
  const { changed, version } = useApp();
  const history = useAsync(() => api.imports(), [version]);
  const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<ImportReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function upload(files: File[]) {
    // Excel files go too, so the import can say to save them as CSV; a .json is the user's personal.json.
    const statements = files.filter((f) => /\.(pdf|csv|txt|xlsx?|json)$/i.test(f.name));
    if (!statements.length) {
      setError('Choose one or more statements: PDF or CSV files (and, if you have one, your personal.json).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.upload(statements);
      setReports(r.reports);
      changed();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number, name: string) {
    if (!confirm(`Delete the import of ${name}? Its transactions and any round trips that used them are removed. Destination settings are kept.`)) return;
    try {
      await api.deleteImport(id);
      changed();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">Import statements</h1>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          upload([...e.dataTransfer.files]);
        }}
        className={`card flex flex-col items-center gap-3 border-2 border-dashed p-10 text-center ${drag ? 'border-accent' : ''}`}
      >
        <p className="font-medium">Drop all your statements here at once: PDF or CSV</p>
        <p className="max-w-md text-sm text-ink-2">
          PDFs from Revolut and BCR (George); CSV exports from Revolut or any bank whose CSV names its columns (date, description, amount or debit/credit, currency, balance).
          The files of one import are added up together, and a month that is in both a PDF and a CSV counts once. Add your <code>personal.json</code> to apply your own rules.
          <strong className="mt-2 block font-medium text-ink">Everything is read here in your browser: nothing is uploaded. Each import starts over, and nothing is kept after this tab closes.</strong>
        </p>
        <button className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Importing…' : 'Choose files'}
        </button>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf,text/csv,.csv,text/plain,.txt,application/json,.json"
          multiple
          hidden
          onChange={(e) => {
            upload([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>

      {error && <Banner tone="error">{error}</Banner>}
      {reports.map((r, i) => (
        <ReportCard key={i} report={r} />
      ))}

      <Card title="Statements in this session">
        {history.error && <Banner tone="error">{history.error}</Banner>}
        {history.data && history.data.length === 0 && <p className="text-sm text-ink-2">Nothing imported in this tab yet.</p>}
        {history.data && history.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="data">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Account</th>
                  <th>Period</th>
                  <th className="text-right">Rows</th>
                  <th className="text-right">Money out</th>
                  <th>Check</th>
                  <th>Imported</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {history.data.map((h) => (
                  <tr key={h.id}>
                    <td className="max-w-64 truncate" title={h.filename}>
                      {h.filename}
                    </td>
                    <td className="whitespace-nowrap">
                      {h.bank} {h.currency}
                    </td>
                    <td className="whitespace-nowrap">{h.periodFrom && h.periodTo ? `${shortDate(h.periodFrom)} – ${shortDate(h.periodTo)}` : '—'}</td>
                    <td className="num text-right">{h.transactions}</td>
                    <td className="num text-right">{h.outTotalMinor !== null ? money(h.outTotalMinor, h.currency) : '—'}</td>
                    <td>{h.reconciled ? <span className="text-good">✓ Balances match</span> : <span className="text-bad">⚠ Check report</span>}</td>
                    <td className="whitespace-nowrap text-ink-2">{shortDate(h.importedAt.slice(0, 10))}</td>
                    <td>
                      <button className="btn py-1 text-xs" onClick={() => remove(h.id, h.filename)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function ReportCard({ report }: { report: ImportReport }) {
  if (report.error) return <Banner tone="error">{`${report.filename}: ${report.error}`}</Banner>;
  if (/\.json$/i.test(report.filename)) return <Banner tone="info">{`${report.filename}: your personal rules are applied, here and to the imports after, until this tab closes.`}</Banner>;
  return (
    <Card title={report.filename}>
      <div className="space-y-3 text-sm">
        {report.statements.map((s, i) => (
          <div key={i} className="space-y-1">
            <p className="font-medium">
              {s.bank} {s.currency} account{s.periodFrom && s.periodTo ? `, ${shortDate(s.periodFrom)} – ${shortDate(s.periodTo)}` : ''}
            </p>
            {s.alreadyImported ? (
              <p className="text-ink-2">This statement was already imported; nothing changed.</p>
            ) : (
              <p>
                {s.added} transactions added{s.duplicates ? `, ${s.duplicates} already imported (skipped)` : ''}.
                {s.skipped.map((k) => ` ${k.rows} ${k.section.toLowerCase()} row(s) not imported.`).join('')}
              </p>
            )}
            {s.reconciliation.ok ? (
              <p className="text-good">✓ Every balance matches, and the totals equal the statement’s summary.</p>
            ) : (
              <div className="text-bad">
                <p>⚠ The statement didn’t add up. The rows were imported; please check them:</p>
                <ul className="ml-5 list-disc">
                  {s.reconciliation.messages.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                  {s.flagged.slice(0, 10).map((f, j) => (
                    <li key={j}>
                      {shortDate(f.date)} {f.description}: {f.flag}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ))}
        {report.ownTransfersFound > 0 && (
          <p>{report.ownTransfersFound} move(s) between your own accounts found (e.g. topping up one account from another): marked “between your accounts”; switch them off on the Dashboard to leave both sides out.</p>
        )}
        {report.roundTripsFound > 0 && <p>{report.roundTripsFound} round trip(s) found and netted out. Review them under Round trips.</p>}
        {report.fx?.error && <p className="text-bad">{report.fx.error}</p>}
      </div>
    </Card>
  );
}
