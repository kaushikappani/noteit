import axios from 'axios';
import React, { useEffect, useRef, useState } from 'react';
import { useHistory } from 'react-router';
import {
    CameraFill,
    CheckCircleFill,
    ExclamationCircleFill,
    Eye,
    EyeSlash,
    Key,
    LockFill,
} from 'react-bootstrap-icons';
import Header from '../components/Header';
import SessionsCard from '../components/SessionsCard';
import GmailLinkCard from '../components/GmailLinkCard';
import TelegramLinkCard from '../components/TelegramLinkCard';
import AccountCard from '../components/AccountCard';
import AppLockCard from '../components/AppLockCard';
import ShortcutsCard from '../components/ShortcutsCard';
import { prepareReceiptImage } from '../components/expenses/ReceiptImage';
import './profile.css';

const config = { withCredentials: true };
const jsonConfig = { withCredentials: true, headers: { 'Content-Type': 'application/json' } };
const errorText = (e, fallback) => (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || fallback;
const MIN_PASSWORD = 6; // the server's rule

const initials = (name, email) => {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (words.length) return words.slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    return String(email || '?')[0].toUpperCase();
};

/** A short line under a section: what just happened. */
const Status = ({ status }) => {
    if (!status) return null;
    const Icon = status.type === 'ok' ? CheckCircleFill : ExclamationCircleFill;
    return (
        <p className={`pf-status ${status.type}`} role={status.type === 'ok' ? 'status' : 'alert'}>
            <Icon aria-hidden="true" /> {status.text}
        </p>
    );
};

/** The photo, or the user's initials when there isn't one (or it fails to load). */
const Avatar = ({ src, name, email }) => {
    const [broken, setBroken] = useState(false);
    useEffect(() => setBroken(false), [src]);
    if (!src || broken) return <span className="pf-avatar-initials" aria-hidden="true">{initials(name, email)}</span>;
    return <img src={src} alt="" onError={() => setBroken(true)} />;
};

const Profile = () => {
    const history = useHistory();
    const [user, setUser] = useState(null); // as the server has it — also feeds the header
    const [loadError, setLoadError] = useState(null);

    // details
    const [name, setName] = useState('');
    const [savingName, setSavingName] = useState(false);
    const [detailsStatus, setDetailsStatus] = useState(null);

    // password
    const [pwOpen, setPwOpen] = useState(false);
    const [pw, setPw] = useState({ next: '', confirm: '' });
    const [showPw, setShowPw] = useState(false);
    const [savingPw, setSavingPw] = useState(false);
    const [pwStatus, setPwStatus] = useState(null);

    // photo
    const fileInput = useRef(null);
    const [photo, setPhoto] = useState(null); // { blob, url } waiting for "Save photo"
    const [photoBusy, setPhotoBusy] = useState(false);
    const [photoStatus, setPhotoStatus] = useState(null);

    // verification
    const [verifyBusy, setVerifyBusy] = useState(false);
    const [verifyStatus, setVerifyStatus] = useState(null);

    const fetchUser = async () => {
        try {
            const { data } = await axios.get('/api/users/info', config);
            setUser(data);
            setName(data.name || '');
            setLoadError(null);
        } catch (e) {
            if (e.response && e.response.status === 401) {
                history.push('/');
                return;
            }
            setLoadError(errorText(e, "Couldn't load your profile"));
        }
    };

    useEffect(() => {
        fetchUser();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The picked photo's preview URL is released when it's replaced or the page closes.
    useEffect(() => () => photo && URL.revokeObjectURL(photo.url), [photo]);

    const nameChanged = user && name.trim() && name.trim() !== (user.name || '');

    const saveName = async (e) => {
        e.preventDefault();
        if (!nameChanged || savingName) return;
        setSavingName(true);
        setDetailsStatus(null);
        try {
            const { data } = await axios.put('/api/users/info', { name: name.trim() }, jsonConfig);
            const saved = (data.user && data.user.name) || name.trim();
            setUser((u) => ({ ...u, name: saved }));
            setName(saved);
            setDetailsStatus({ type: 'ok', text: 'Name saved' });
        } catch (err) {
            setDetailsStatus({ type: 'error', text: errorText(err, "Couldn't save your name") });
        } finally {
            setSavingName(false);
        }
    };

    const pwProblem =
        pw.next && pw.next.length < MIN_PASSWORD
            ? `At least ${MIN_PASSWORD} characters`
            : pw.confirm && pw.next !== pw.confirm
                ? "Passwords don't match"
                : null;
    const pwReady = pw.next.length >= MIN_PASSWORD && pw.next === pw.confirm;

    const savePassword = async (e) => {
        e.preventDefault();
        if (!pwReady || savingPw) return;
        setSavingPw(true);
        setPwStatus(null);
        try {
            await axios.put('/api/users/info', { password: pw.next, conformPassword: pw.confirm }, jsonConfig);
            setPw({ next: '', confirm: '' });
            setShowPw(false);
            setPwOpen(false);
            setPwStatus({ type: 'ok', text: 'Password updated' });
        } catch (err) {
            setPwStatus({ type: 'error', text: errorText(err, "Couldn't update your password") });
        } finally {
            setSavingPw(false);
        }
    };

    const pickPhoto = async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = ''; // picking the same file again still fires
        if (!file) return;
        setPhotoStatus(null);
        try {
            const blob = await prepareReceiptImage(file, { maxSide: 640 });
            setPhoto({ blob, url: URL.createObjectURL(blob) });
        } catch (err) {
            setPhotoStatus({ type: 'error', text: err.message });
        }
    };

    const savePhoto = async () => {
        if (!photo || photoBusy) return;
        setPhotoBusy(true);
        setPhotoStatus(null);
        try {
            const formData = new FormData();
            formData.append('profilePicture', photo.blob, 'profile.jpg');
            const { data } = await axios.post('/api/users/upload/profile/pic', formData, config);
            setUser((u) => ({ ...u, pic: data.pic || u.pic }));
            setPhoto(null);
            setPhotoStatus({ type: 'ok', text: 'Photo updated' });
        } catch (err) {
            setPhotoStatus({ type: 'error', text: errorText(err, "Couldn't upload the photo") });
        } finally {
            setPhotoBusy(false);
        }
    };

    const sendVerificationLink = async () => {
        setVerifyBusy(true);
        setVerifyStatus(null);
        try {
            const { data } = await axios.post('/api/users/verification/link', {}, jsonConfig);
            setVerifyStatus({ type: 'ok', text: data.message || 'Verification email sent' });
        } catch (err) {
            setVerifyStatus({ type: 'error', text: errorText(err, "Couldn't send the link") });
        } finally {
            setVerifyBusy(false);
        }
    };

    return (
        <div className="pf-page">
            <Header user={user} />

            <main className="pf-main">
                {!user && !loadError && (
                    <div className="pf-hero pf-skeleton" aria-busy="true" aria-label="Loading your profile">
                        <span className="pf-avatar" />
                        <div className="pf-hero-text">
                            <span className="pf-skel-line wide" />
                            <span className="pf-skel-line" />
                        </div>
                    </div>
                )}

                {loadError && (
                    <section className="pf-card">
                        <Status status={{ type: 'error', text: loadError }} />
                        <button type="button" className="pf-btn" onClick={fetchUser}>Try again</button>
                    </section>
                )}

                {user && (
                    <>
                        {/* ---------------------------------------------------------- who */}
                        <section className="pf-hero" aria-label="Your profile">
                            <button
                                type="button"
                                className="pf-avatar"
                                onClick={() => fileInput.current && fileInput.current.click()}
                                aria-label="Change profile photo"
                                disabled={photoBusy}
                            >
                                {photo ? <img src={photo.url} alt="" /> : <Avatar src={user.pic} name={user.name} email={user.email} />}
                                <span className="pf-avatar-cam" aria-hidden="true"><CameraFill /></span>
                            </button>
                            <input ref={fileInput} type="file" accept="image/*" onChange={pickPhoto} hidden />

                            <div className="pf-hero-text">
                                <h1 className="pf-name">{user.name}</h1>
                                <p className="pf-email">{user.email}</p>
                                {user.verified ? (
                                    <span className="pf-badge ok"><CheckCircleFill aria-hidden="true" /> Verified</span>
                                ) : (
                                    <span className="pf-badge warn"><ExclamationCircleFill aria-hidden="true" /> Not verified</span>
                                )}
                            </div>
                        </section>

                        {photo && (
                            <div className="pf-photo-bar">
                                <span>Use this photo?</span>
                                <div className="pf-actions">
                                    <button type="button" className="pf-btn" onClick={() => setPhoto(null)} disabled={photoBusy}>Cancel</button>
                                    <button type="button" className="pf-btn primary" onClick={savePhoto} disabled={photoBusy}>
                                        {photoBusy ? 'Uploading…' : 'Save photo'}
                                    </button>
                                </div>
                            </div>
                        )}
                        <Status status={photoStatus} />

                        {!user.verified && (
                            <section className="pf-card pf-verify">
                                <div>
                                    <h2 className="pf-title">Verify your email</h2>
                                    <p className="pf-sub">You need a verified email to create notes. We'll send a link to {user.email}.</p>
                                </div>
                                <button type="button" className="pf-btn primary" onClick={sendVerificationLink} disabled={verifyBusy}>
                                    {verifyBusy ? 'Sending…' : 'Send link'}
                                </button>
                                <Status status={verifyStatus} />
                            </section>
                        )}

                        {/* ---------------------------------------------------------- details */}
                        <form className="pf-card" onSubmit={saveName} noValidate>
                            <h2 className="pf-title">Your details</h2>
                            <label className="pf-field">
                                <span className="pf-label">Name</span>
                                <input
                                    className="pf-input"
                                    type="text"
                                    value={name}
                                    onChange={(e) => {
                                        setName(e.target.value);
                                        setDetailsStatus(null);
                                    }}
                                    maxLength={80}
                                    autoComplete="name"
                                    enterKeyHint="done"
                                />
                            </label>
                            <div className="pf-field">
                                <span className="pf-label">Email</span>
                                <div className="pf-input pf-readonly">
                                    <span>{user.email}</span>
                                    <LockFill aria-hidden="true" />
                                </div>
                                <span className="pf-hint">Your email can't be changed.</span>
                            </div>
                            <div className="pf-actions">
                                <button type="submit" className="pf-btn primary" disabled={!nameChanged || savingName}>
                                    {savingName ? 'Saving…' : 'Save'}
                                </button>
                            </div>
                            <Status status={detailsStatus} />
                        </form>

                        {/* ---------------------------------------------------------- password */}
                        <section className="pf-card">
                            <div className="pf-row-head">
                                <div>
                                    <h2 className="pf-title">Password</h2>
                                    <p className="pf-sub">Use at least {MIN_PASSWORD} characters.</p>
                                </div>
                                {!pwOpen && (
                                    <button type="button" className="pf-btn" onClick={() => { setPwOpen(true); setPwStatus(null); }}>
                                        <Key aria-hidden="true" /> Change
                                    </button>
                                )}
                            </div>
                            {pwOpen && (
                                <form onSubmit={savePassword} noValidate>
                                    <label className="pf-field">
                                        <span className="pf-label">New password</span>
                                        <div className="pf-input-wrap">
                                            <input
                                                className="pf-input"
                                                type={showPw ? 'text' : 'password'}
                                                value={pw.next}
                                                onChange={(e) => setPw((p) => ({ ...p, next: e.target.value }))}
                                                autoComplete="new-password"
                                                autoFocus
                                            />
                                            <button
                                                type="button"
                                                className="pf-eye"
                                                onClick={() => setShowPw((v) => !v)}
                                                aria-label={showPw ? 'Hide passwords' : 'Show passwords'}
                                            >
                                                {showPw ? <EyeSlash /> : <Eye />}
                                            </button>
                                        </div>
                                    </label>
                                    <label className="pf-field">
                                        <span className="pf-label">Confirm new password</span>
                                        <input
                                            className="pf-input"
                                            type={showPw ? 'text' : 'password'}
                                            value={pw.confirm}
                                            onChange={(e) => setPw((p) => ({ ...p, confirm: e.target.value }))}
                                            autoComplete="new-password"
                                        />
                                    </label>
                                    {pwProblem && <p className="pf-hint bad">{pwProblem}</p>}
                                    <div className="pf-actions">
                                        <button
                                            type="button"
                                            className="pf-btn"
                                            onClick={() => { setPwOpen(false); setPw({ next: '', confirm: '' }); setShowPw(false); }}
                                            disabled={savingPw}
                                        >
                                            Cancel
                                        </button>
                                        <button type="submit" className="pf-btn primary" disabled={!pwReady || savingPw}>
                                            {savingPw ? 'Updating…' : 'Update password'}
                                        </button>
                                    </div>
                                </form>
                            )}
                            <Status status={pwStatus} />
                        </section>

                        {/* ---------------------------------------------------------- the rest */}
                        <h2 className="pf-group">Connections</h2>
                        <GmailLinkCard />
                        <TelegramLinkCard />

                        <h2 className="pf-group">On your phone</h2>
                        <ShortcutsCard />

                        <h2 className="pf-group">Security</h2>
                        <AppLockCard user={user} />
                        <SessionsCard />

                        <AccountCard user={user} />
                    </>
                )}
            </main>
        </div>
    );
};

export default Profile;
