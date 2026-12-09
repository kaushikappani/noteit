import { useCallback, useEffect, useRef, useState } from 'react';
import { BUDGET_CATEGORIES, formatINR, MAX_AMOUNT } from './expenseUtils';
import { errorMessage, getBudgets, putBudgets } from './expensesApi';

// Monthly per-category budgets, kept on the server so they follow the account to every device and
// drive the 80% / over-budget alerts. Shape: { Needs: 15000, Food: 8000, ... }
//
// Returns [budgets, saveBudgets]. saveBudgets(next) resolves to null when saved, or to a message
// to show the user (nothing is saved then).

// Budgets used to live in this browser's localStorage. 'default' was the key used before the
// user had loaded.
const legacyKeys = (userKey) => Array.from(new Set([`noteit.expenseBudgets.${userKey}`, 'noteit.expenseBudgets.default']));

const readLegacy = (key) => {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(key));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (e) {
        return null;
    }
};

const removeLegacy = (userKey) => {
    legacyKeys(userKey).forEach((key) => {
        try {
            window.localStorage.removeItem(key);
        } catch (e) {
            // storage disabled: nothing to remove
        }
    });
};

const toBudgets = (input) => {
    const clean = {};
    Object.entries(input || {}).forEach(([category, value]) => {
        if (!BUDGET_CATEGORIES.includes(category)) return;
        const amount = Math.round(Number(value));
        if (Number.isFinite(amount) && amount > 0 && amount <= MAX_AMOUNT) clean[category] = amount;
    });
    return clean;
};

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';

const useBudgets = (userKey) => {
    const [budgets, setBudgets] = useState({});
    // True once the server's budgets have been read successfully.
    const [loaded, setLoaded] = useState(false);
    const status = useRef('loading'); // 'loading' | 'ready' | 'error'
    const migrated = useRef(false);
    const mounted = useRef(true);
    const userKeyRef = useRef(userKey);
    userKeyRef.current = userKey;

    const load = useCallback(async () => {
        status.current = 'loading';
        try {
            const limits = toBudgets(await getBudgets());
            if (!mounted.current) return null;
            status.current = 'ready';
            setBudgets(limits);
            setLoaded(true);
            return limits;
        } catch (e) {
            status.current = 'error';
            return null;
        }
    }, []);

    useEffect(() => {
        mounted.current = true;
        load();
        return () => {
            mounted.current = false;
        };
    }, [load]);

    // One-time move of this browser's old local budgets to the account, when it has none yet.
    useEffect(() => {
        if (!loaded || !userKey || migrated.current) return;
        migrated.current = true;
        if (Object.keys(budgets).length) {
            removeLegacy(userKey); // the account already has budgets; the local copy is stale
            return;
        }
        const local = legacyKeys(userKey).map(readLegacy).map(toBudgets).find((b) => Object.keys(b).length);
        if (!local) return;
        putBudgets(local)
            .then((limits) => {
                removeLegacy(userKey);
                if (mounted.current) setBudgets(toBudgets(limits));
            })
            .catch(() => {
                // Keep the local copy for the next visit; show it meanwhile so nothing seems lost.
                if (mounted.current) setBudgets(local);
            });
    }, [loaded, userKey, budgets]);

    const saveBudgets = useCallback(async (next) => {
        if (status.current === 'loading') return 'Budgets are still loading. Try again in a moment.';
        if (status.current === 'error') {
            // Saving replaces every budget: never do that over ones we couldn't load.
            const limits = await load();
            if (!limits) return "Couldn't reach the server to load your budgets. Check your connection and try again.";
            if (Object.keys(limits).length) return 'Your saved budgets just loaded. Check them and save again.';
        }

        const invalid = Object.entries(next || {}).find(([, value]) => {
            if (isBlank(value)) return false;
            const amount = Number(value);
            return !Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT;
        });
        if (invalid) return `${invalid[0]}: enter an amount up to ${formatINR(MAX_AMOUNT)}.`;

        // An explicit save supersedes whatever old budgets this browser still holds locally.
        migrated.current = true;
        try {
            const limits = await putBudgets(toBudgets(next));
            if (userKeyRef.current) removeLegacy(userKeyRef.current);
            if (mounted.current) setBudgets(toBudgets(limits));
            return null;
        } catch (e) {
            return `Couldn't save budgets: ${errorMessage(e)}`;
        }
    }, [load]);

    return [budgets, saveBudgets];
};

export default useBudgets;
