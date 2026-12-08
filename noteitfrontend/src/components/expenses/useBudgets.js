import { useCallback, useEffect, useState } from 'react';

// Monthly per-category budgets, kept in this browser only (localStorage) - no backend involved.
// Shape: { Needs: 15000, Food: 8000, ... }
const storageKey = (userKey) => `noteit.expenseBudgets.${userKey || 'default'}`;

const read = (key) => {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(key));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
        return {};
    }
};

const useBudgets = (userKey) => {
    const key = storageKey(userKey);
    const [budgets, setBudgets] = useState(() => read(key));

    useEffect(() => {
        setBudgets(read(key));
    }, [key]);

    const saveBudgets = useCallback((next) => {
        const clean = {};
        Object.entries(next).forEach(([category, value]) => {
            const amount = Number(value);
            if (amount > 0) clean[category] = Math.round(amount);
        });
        setBudgets(clean);
        try {
            window.localStorage.setItem(key, JSON.stringify(clean));
        } catch (e) {
            // Storage full or disabled: budgets still apply for this session.
        }
    }, [key]);

    return [budgets, saveBudgets];
};

export default useBudgets;
