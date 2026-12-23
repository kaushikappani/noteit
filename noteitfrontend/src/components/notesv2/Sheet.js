import React, { useRef } from "react";
import Modal from "@mui/material/Modal";
import { XLg } from "react-bootstrap-icons";
import useKeyboardInset from "../../hooks/useKeyboardInset";
import useBackClose from "../../hooks/useBackClose";

let sheetCount = 0;

/**
 * Bottom sheet on phones, centred dialog from 576px (same pattern as the add-expense sheet).
 * Rendered in a MUI portal outside the page, so its styles (.nv2-sheet in NotesV2.css) are not
 * scoped to the page.
 */
const Sheet = ({ open, onClose, title, subtitle, children, footer, busy = false, className = "", initialFocusRef }) => {
    const idRef = useRef(null);
    if (!idRef.current) idRef.current = `nv2-sheet-${++sheetCount}`;
    const keyboardVars = useKeyboardInset(open);

    const close = () => {
        if (!busy) onClose();
    };
    useBackClose(open, close);

    return (
        <Modal
            open={open}
            onClose={close}
            disableAutoFocus={!!initialFocusRef}
            aria-labelledby={idRef.current}
        >
            <div
                className={`nv2-sheet ${className}`}
                style={keyboardVars}
                role="dialog"
                aria-modal="true"
                aria-labelledby={idRef.current}
                tabIndex={-1}
            >
                <div className="nv2-sheet-handle" aria-hidden="true" />
                <div className="nv2-sheet-head">
                    <div className="nv2-sheet-titles">
                        <h2 id={idRef.current}>{title}</h2>
                        {subtitle && <p className="nv2-sheet-sub">{subtitle}</p>}
                    </div>
                    <button type="button" className="nv2-sheet-close" onClick={close} aria-label="Close">
                        <XLg aria-hidden="true" />
                    </button>
                </div>
                <div className="nv2-sheet-body">{children}</div>
                {footer && <div className="nv2-sheet-foot">{footer}</div>}
            </div>
        </Modal>
    );
};

export default Sheet;
