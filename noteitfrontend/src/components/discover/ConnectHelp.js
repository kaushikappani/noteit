import React, { useState } from "react";
import { CheckLg, Files } from "react-bootstrap-icons";
import { copyText } from "../chat/chatApi";

const CopyRow = ({ text, label }) => {
    const [copied, setCopied] = useState(false);
    const copy = () =>
        copyText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        }).catch(() => {});
    return (
        <span className="dsc-copy">
            <span>{text}</span>
            <button type="button" className="hub-icon-btn" aria-label={copied ? "Copied" : `Copy ${label}`} onClick={copy}>{copied ? <CheckLg /> : <Files />}</button>
        </span>
    );
};

/** How to have Muse, ChatGPT, Claude or another AI app write the page. */
const ConnectHelp = () => (
    <ol className="dsc-steps">
        <li>
            Ask Muse, ChatGPT, Claude or another AI app to add NoteIt as a connector, with this address:
            <CopyRow text={`${window.location.origin}/mcp`} label="the address" />
        </li>
        <li>
            Then tell it:
            <CopyRow text="Every morning at 7, write my NoteIt Discover page." label="what to say" />
        </li>
    </ol>
);

export default ConnectHelp;
