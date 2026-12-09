import { useEffect, useRef, useState } from 'react';
import { errorMessage, getRecurring } from './expensesApi';

// Recurring charges from GET /api/expenses/recurring. Loads only while `enabled` (the card is on
// screen) and again whenever `version` changes (expenses were added or removed). The last result
// stays on screen while it reloads.
const useRecurring = (tz, enabled, version) => {
    const [state, setState] = useState({ data: null, loading: false, error: null });
    const loadedVersion = useRef(null);

    useEffect(() => {
        if (!enabled || loadedVersion.current === version) return undefined;
        loadedVersion.current = version;
        let settled = false;
        let cancelled = false;
        setState((s) => ({ ...s, loading: true, error: null }));
        getRecurring(tz).then(
            (data) => {
                settled = true;
                if (!cancelled) setState({ data: data && Array.isArray(data.items) ? data : null, loading: false, error: null });
            },
            (e) => {
                settled = true;
                if (cancelled) return;
                loadedVersion.current = null;
                setState((s) => ({ ...s, loading: false, error: errorMessage(e) }));
            }
        );
        return () => {
            cancelled = true;
            // Hidden before the answer came: load again next time the card shows.
            if (!settled) loadedVersion.current = null;
        };
    }, [tz, enabled, version]);

    return state;
};

export default useRecurring;
