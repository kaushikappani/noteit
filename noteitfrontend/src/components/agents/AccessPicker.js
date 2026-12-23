import React from "react";
import "../../pages/hub.css";

/* What a connected AI app may do. Enforced by the MCP server (mcp-server/src/access.js). */
export const ACCESS_LEVELS = [
    ["read", "Can read", "Looks things up; changes nothing"],
    ["write", "Can add and edit", "Also adds and edits; can't delete or share"],
    ["full", "Everything", "Also deletes things and shares notes"],
];

const AccessPicker = ({ value, onChange, disabled }) => (
    <div className="hub-access" role="radiogroup" aria-label="What it may do">
        {ACCESS_LEVELS.map(([level, name, about]) => (
            <label key={level} className={value === level ? "on" : ""}>
                <input type="radio" name="access" value={level} checked={value === level} disabled={disabled} onChange={() => onChange(level)} />
                <span><strong>{name}</strong>{about}</span>
            </label>
        ))}
    </div>
);

export default AccessPicker;
