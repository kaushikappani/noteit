import React, { useState } from 'react';
import { Link, useHistory } from 'react-router-dom';
import { BoxArrowRight, Newspaper } from 'react-bootstrap-icons';
import { isAdmin } from '../marketdesk/AdminGate';
import { logout } from '../utils/logout';
import './css/sessions.css';

/**
 * Account actions on the Profile page. On phones the header (and its avatar menu) is hidden
 * behind the bottom tab bar, so this is where you log out — and reach MarketDesk, if you own it.
 */
const AccountCard = ({ user }) => {
    const history = useHistory();
    const [leaving, setLeaving] = useState(false);

    const handleLogout = async () => {
        setLeaving(true);
        const left = await logout(history);
        if (!left) setLeaving(false);
    };

    return (
        <section className="ss-card nit-account" aria-labelledby="nit-account-title">
            <h3 id="nit-account-title" className="ss-title">Account</h3>
            <p className="ss-sub">Signed in as {user && user.email}</p>
            <div className="nit-account-actions">
                {/* MarketDesk is owner-only; the server 403s for anyone else. */}
                {isAdmin(user) && (
                    <Link to="/marketdesk" className="ss-btn nit-account-btn">
                        <Newspaper aria-hidden="true" /> MarketDesk
                    </Link>
                )}
                <button type="button" className="ss-btn danger nit-account-btn" onClick={handleLogout} disabled={leaving}>
                    <BoxArrowRight aria-hidden="true" /> {leaving ? 'Logging out…' : 'Log out'}
                </button>
            </div>
        </section>
    );
};

export default AccountCard;
