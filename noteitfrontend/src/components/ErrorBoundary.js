import React from "react";

/**
 * Catches a render error anywhere in the app. Without it React 17 unmounts the whole tree and
 * the user sees an empty page with no way back; with it they see what went wrong, can reload,
 * and can tell us the message. The error also goes to the console as before.
 */
class ErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error, info) {
        // eslint-disable-next-line no-console
        console.error("NoteIt crashed:", error, info && info.componentStack);
    }

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;
        // A part that can be done without (the phone formatting bar, say) just disappears.
        if (this.props.fallback !== undefined) return this.props.fallback;
        const message = (error && (error.message || String(error))) || "Unknown error";
        return (
            <div className="nit-crash" role="alert">
                <div className="nit-crash-card">
                    <h1>Something went wrong</h1>
                    <p>NoteIt hit an error on this screen. Reloading usually fixes it; nothing you saved is lost.</p>
                    <pre className="nit-crash-detail">{message}</pre>
                    <div className="nit-crash-actions">
                        <button type="button" className="nit-crash-btn primary" onClick={() => window.location.reload()}>
                            Reload
                        </button>
                        <button type="button" className="nit-crash-btn" onClick={() => window.location.assign("/home")}>
                            Go to Home
                        </button>
                    </div>
                </div>
            </div>
        );
    }
}

export default ErrorBoundary;
