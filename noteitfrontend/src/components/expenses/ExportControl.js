import React, { useEffect, useRef, useState } from 'react';
import { Download, FileEarmarkSpreadsheet, FileEarmarkText, X } from 'react-bootstrap-icons';
import { Segmented } from './ui';
import { fetchExport, saveFile } from './expensesApi';

// Export button for the view bar, and the panel it opens. Returns both as siblings: the bar is a
// grid, the button sits in its last column and the panel spans the full width underneath.
const ExportControl = ({ year, tz }) => {
    const [open, setOpen] = useState(false);
    const [scope, setScope] = useState('year'); // 'year' | 'all'
    const [busy, setBusy] = useState(null); // format being prepared
    // { kind: 'done' | 'error' | 'ready', text, file? }
    const [status, setStatus] = useState(null);
    const mounted = useRef(true);

    useEffect(() => () => {
        mounted.current = false;
    }, []);

    // A message about another year or scope would be misleading.
    useEffect(() => {
        setStatus(null);
    }, [year, scope]);

    const report = (outcome, file) => {
        if (outcome === 'needs-tap') setStatus({ kind: 'ready', text: `${file.name} is ready.`, file });
        else if (outcome === 'cancelled') setStatus(null);
        else setStatus({ kind: 'done', text: outcome === 'shared' ? `Shared ${file.name}` : `Downloading ${file.name}` });
    };

    const run = async (format) => {
        if (busy) return;
        setBusy(format);
        setStatus(null);
        try {
            const file = await fetchExport({ format, year: scope === 'year' ? year : null, tz });
            const outcome = await saveFile(file);
            if (mounted.current) report(outcome, file);
        } catch (e) {
            if (mounted.current) setStatus({ kind: 'error', text: (e && e.message) || 'Export failed' });
        } finally {
            if (mounted.current) setBusy(null);
        }
    };

    // The second tap some phones need before they'll show the share sheet.
    const saveReady = async () => {
        const { file } = status;
        try {
            const outcome = await saveFile(file, { fromTap: true });
            if (mounted.current) report(outcome, file);
        } catch (e) {
            if (mounted.current) setStatus({ kind: 'error', text: (e && e.message) || 'Could not save the file' });
        }
    };

    const what = scope === 'year' ? String(year) : 'every year';

    return (
        <>
            <button
                type="button"
                className={`xp-export-btn ${open ? 'active' : ''}`}
                aria-expanded={open}
                aria-controls="xp-export-panel"
                aria-label="Export expenses"
                title="Export expenses"
                onClick={() => setOpen((v) => !v)}
            >
                <Download size={17} aria-hidden="true" />
                <span className="xp-export-label">Export</span>
            </button>

            {open && (
                <div className="xp-export-panel" id="xp-export-panel" role="region" aria-label="Export expenses">
                    <div className="xp-export-head">
                        <div>
                            <div className="xp-card-title">Export expenses</div>
                            <div className="xp-card-sub">Date, description, category, amount and source for {what}.</div>
                        </div>
                        <button type="button" className="xp-icon-btn xp-export-close" aria-label="Close export" onClick={() => setOpen(false)}>
                            <X size={22} />
                        </button>
                    </div>

                    <Segmented
                        label="What to export"
                        value={scope}
                        onChange={setScope}
                        options={[{ value: 'year', label: String(year) }, { value: 'all', label: 'All years' }]}
                    />

                    <div className="xp-export-actions">
                        <button type="button" className="xp-export-action" onClick={() => run('xlsx')} disabled={!!busy} aria-busy={busy === 'xlsx'}>
                            <FileEarmarkSpreadsheet size={22} aria-hidden="true" />
                            <span className="xp-export-action-text">
                                <strong>{busy === 'xlsx' ? 'Preparing…' : 'Excel'}</strong>
                                <small>with totals</small>
                            </span>
                        </button>
                        <button type="button" className="xp-export-action" onClick={() => run('csv')} disabled={!!busy} aria-busy={busy === 'csv'}>
                            <FileEarmarkText size={22} aria-hidden="true" />
                            <span className="xp-export-action-text">
                                <strong>{busy === 'csv' ? 'Preparing…' : 'CSV'}</strong>
                                <small>any app</small>
                            </span>
                        </button>
                    </div>

                    <div className={`xp-export-status ${status ? status.kind : ''}`} aria-live="polite">
                        {status && status.text}
                        {status && status.kind === 'ready' && (
                            <button type="button" className="xp-chip xp-chip-lg active" onClick={saveReady}>Save file</button>
                        )}
                    </div>
                </div>
            )}
        </>
    );
};

export default ExportControl;
