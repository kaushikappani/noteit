import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ArrowClockwise, Camera, Images, Receipt, X } from 'react-bootstrap-icons';
import { prepareReceiptImage } from './ReceiptImage';
import { KNOWN_CATEGORIES, localISODate, MAX_AMOUNT } from './expenseUtils';

/**
 * "Scan receipt" for the add-expense sheet: pick or take a photo, shrink it, send it to
 * /api/expenses/receipt/scan, and hand the cleaned fields to onScanned. The parent prefills
 * its form; onRemove asks it to undo that. Remount (change `key`) to reset.
 */

const SCAN_URL = '/api/expenses/receipt/scan';
// The server tries a second model when the first fails, each with its own 30s limit.
const SCAN_TIMEOUT_MS = 75000;

// On phones, "Scan receipt" goes straight to the rear camera and "Gallery" picks an existing
// photo. With a mouse the capture hint does nothing, so a single button opens the file picker.
const hasTouchCamera = () => {
    try {
        return window.matchMedia('(pointer: coarse)').matches;
    } catch (_) {
        return false;
    }
};

const scanErrorMessage = (e) => {
    const res = e && e.response;
    if (!res) {
        return e && (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT')
            ? 'Scanning took too long. Try again.'
            : "Couldn't reach the server. Check your connection and try again.";
    }
    if (res.status === 429) {
        const seconds = Number(res.data && res.data.retryAfterSeconds) || 3600;
        return `You've scanned a lot of receipts this hour. Try again in ${Math.max(1, Math.ceil(seconds / 60))} min, or enter this one by hand.`;
    }
    if (res.status === 413) return 'That photo is too large. Try a smaller one.';
    return (res.data && res.data.message) || 'Scanning failed. Try again.';
};

// Worth sending the same photo again: the network, the server or the AI, not the photo.
const isRetryable = (e) => !e.response || e.response.status >= 500 || e.response.status === 429 || e.response.status === 408;

/** The server already validated; this only keeps the form from ever getting junk. */
const cleanResult = (data) => {
    const d = data && typeof data === 'object' ? data : {};
    const warnings = Array.isArray(d.warnings) ? d.warnings.filter((w) => typeof w === 'string' && w).slice(0, 5) : [];
    let date = typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null;
    // The server allows a day of slack for time zones; the user's own calendar decides.
    if (date && date > localISODate(new Date())) {
        date = null;
        warnings.push('The receipt date is after today, so today is used.');
    }
    return {
        cost: typeof d.cost === 'number' && Number.isFinite(d.cost) && d.cost > 0 && d.cost <= MAX_AMOUNT ? d.cost : null,
        description: typeof d.description === 'string' ? d.description.trim().slice(0, 80) : '',
        merchant: typeof d.merchant === 'string' ? d.merchant.trim().slice(0, 80) : '',
        category: KNOWN_CATEGORIES.includes(d.category) ? d.category : null,
        date,
        warnings,
    };
};

const ReceiptScan = ({ onScanned, onRemove, disabled }) => {
    const [touchCamera] = useState(hasTouchCamera);
    const [phase, setPhase] = useState('idle'); // idle | preparing | scanning | done | error
    const [image, setImage] = useState(null); // the prepared upload, kept for "Try again"
    const [preview, setPreview] = useState(null);
    const [previewBroken, setPreviewBroken] = useState(false);
    const [error, setError] = useState(null); // { message, canRetry }
    const [result, setResult] = useState(null);
    const cameraRef = useRef(null);
    const galleryRef = useRef(null);
    const controllerRef = useRef(null);
    // Bumped by every new photo, retry and cancel: a slower, older attempt that finishes
    // late must not overwrite what the user is looking at now.
    const runRef = useRef(0);
    const onScannedRef = useRef(onScanned);
    onScannedRef.current = onScanned;

    useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
    useEffect(
        () => () => {
            runRef.current += 1;
            if (controllerRef.current) controllerRef.current.abort();
        },
        [],
    );

    const abortInFlight = () => {
        if (controllerRef.current) controllerRef.current.abort();
        controllerRef.current = null;
    };

    const scan = async (upload) => {
        abortInFlight();
        const run = ++runRef.current;
        const controller = new AbortController();
        controllerRef.current = controller;
        setPhase('scanning');
        setError(null);
        try {
            const body = new FormData();
            body.append('receipt', upload, upload.name || 'receipt.jpg');
            // No Content-Type here: the browser adds the multipart boundary itself.
            const { data } = await axios.post(SCAN_URL, body, { withCredentials: true, signal: controller.signal, timeout: SCAN_TIMEOUT_MS });
            if (run !== runRef.current) return;
            const clean = cleanResult(data);
            setResult(clean);
            setPhase('done');
            onScannedRef.current(clean);
        } catch (e) {
            if (run !== runRef.current || axios.isCancel(e)) return;
            setError({ message: scanErrorMessage(e), canRetry: isRetryable(e) });
            setPhase('error');
        }
    };

    const handleFile = async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = ''; // so picking the same photo again still fires onChange
        if (!file) return;
        abortInFlight();
        const run = ++runRef.current;
        setPhase('preparing');
        setError(null);
        setResult(null);
        setImage(null);
        setPreview(null);
        setPreviewBroken(false);
        let upload;
        try {
            upload = await prepareReceiptImage(file);
        } catch (err) {
            if (run !== runRef.current) return;
            setError({ message: err.message, canRetry: false });
            setPhase('error');
            return;
        }
        if (run !== runRef.current) return;
        setImage(upload);
        setPreview(URL.createObjectURL(upload));
        scan(upload);
    };

    const reset = () => {
        runRef.current += 1;
        abortInFlight();
        setPhase('idle');
        setImage(null);
        setPreview(null);
        setError(null);
        setResult(null);
    };

    const remove = () => {
        reset();
        onRemove();
    };

    const openCamera = () => cameraRef.current && cameraRef.current.click();
    const openGallery = () => galleryRef.current && galleryRef.current.click();
    const busy = phase === 'preparing' || phase === 'scanning';

    const thumb = (
        <span className={`xp-rc-thumb ${busy ? 'scanning' : ''}`} aria-hidden="true">
            {preview && !previewBroken ? <img src={preview} alt="" onError={() => setPreviewBroken(true)} /> : <Receipt size={20} />}
        </span>
    );

    return (
        <div className="xp-rc">
            {/* Off-screen rather than display:none, which some mobile browsers won't open from click(). */}
            <input ref={cameraRef} className="xp-rc-file" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" onChange={handleFile} />
            <input ref={galleryRef} className="xp-rc-file" type="file" accept="image/*" tabIndex={-1} aria-hidden="true" onChange={handleFile} />

            {phase === 'idle' && (
                <div className="xp-rc-actions">
                    {touchCamera ? (
                        <>
                            <button type="button" className="xp-rc-btn primary" disabled={disabled} onClick={openCamera}>
                                <Camera size={18} aria-hidden="true" /> Scan receipt
                            </button>
                            <button type="button" className="xp-rc-btn" disabled={disabled} onClick={openGallery} aria-label="Scan a receipt from the gallery">
                                <Images size={18} aria-hidden="true" /> Gallery
                            </button>
                        </>
                    ) : (
                        <button type="button" className="xp-rc-btn primary" disabled={disabled} onClick={openGallery}>
                            <Receipt size={18} aria-hidden="true" /> Scan a receipt photo
                        </button>
                    )}
                </div>
            )}

            {busy && (
                <div className="xp-rc-card" role="status" aria-busy="true">
                    {thumb}
                    <div className="xp-rc-text">
                        <strong>{phase === 'preparing' ? 'Preparing photo…' : 'Reading receipt…'}</strong>
                        <span>Usually a few seconds</span>
                    </div>
                    <button type="button" className="xp-rc-link" onClick={reset}>Cancel</button>
                </div>
            )}

            {phase === 'done' && result && (
                <>
                    <div className="xp-rc-card done" role="status">
                        {thumb}
                        <div className="xp-rc-text">
                            <strong>Filled from receipt{result.merchant ? ` · ${result.merchant}` : ''}</strong>
                            <span>Check the highlighted fields, then save</span>
                        </div>
                        <button type="button" className="xp-rc-x" disabled={disabled} onClick={remove} aria-label="Remove receipt and clear what it filled">
                            <X size={24} aria-hidden="true" />
                        </button>
                    </div>
                    {result.warnings.length > 0 && (
                        <ul className="xp-rc-warn" aria-live="polite">
                            {result.warnings.map((w) => <li key={w}>{w}</li>)}
                        </ul>
                    )}
                </>
            )}

            {phase === 'error' && error && (
                <>
                    <div className="xp-rc-card bad" role="alert">
                        {thumb}
                        <div className="xp-rc-text"><strong>{error.message}</strong></div>
                        <button type="button" className="xp-rc-x" onClick={reset} aria-label="Dismiss">
                            <X size={24} aria-hidden="true" />
                        </button>
                    </div>
                    <div className="xp-rc-actions">
                        {error.canRetry && image && (
                            <button type="button" className="xp-rc-btn primary" disabled={disabled} onClick={() => scan(image)}>
                                <ArrowClockwise size={16} aria-hidden="true" /> Try again
                            </button>
                        )}
                        <button type="button" className="xp-rc-btn" disabled={disabled} onClick={touchCamera ? openCamera : openGallery}>
                            {touchCamera ? <Camera size={18} aria-hidden="true" /> : <Receipt size={18} aria-hidden="true" />} New photo
                        </button>
                        {touchCamera && (
                            <button type="button" className="xp-rc-btn" disabled={disabled} onClick={openGallery} aria-label="Pick a receipt from the gallery">
                                <Images size={18} aria-hidden="true" /> Gallery
                            </button>
                        )}
                    </div>
                </>
            )}
        </div>
    );
};

export default ReceiptScan;
