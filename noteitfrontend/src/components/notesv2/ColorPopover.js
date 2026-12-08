import React from "react";
import Popover from "@mui/material/Popover";
import { Check2, SlashLg } from "react-bootstrap-icons";
import { NOTE_COLORS, isDefaultColor } from "./noteUtils";

/** Colour picker for a note, anchored to the button that opened it. */
const ColorPopover = ({ anchorEl, onClose, value, onPick }) => {
    const current = isDefaultColor(value) ? NOTE_COLORS[0].code : String(value).toLowerCase();
    return (
        <Popover
            open={!!anchorEl}
            anchorEl={anchorEl}
            onClose={onClose}
            anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
            transformOrigin={{ vertical: "top", horizontal: "right" }}
            PaperProps={{ className: "nv2-menu nv2-colors" }}
        >
            <p className="nv2-colors-title" id="nv2-colors-title">
                Note colour
            </p>
            <div className="nv2-colors-grid" role="radiogroup" aria-labelledby="nv2-colors-title">
                {NOTE_COLORS.map((c, i) => {
                    const active = c.code.toLowerCase() === current;
                    return (
                        <button
                            key={c.code}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`nv2-swatch ${active ? "active" : ""}`}
                            title={c.name}
                            aria-label={c.name}
                            onClick={() => {
                                onClose();
                                if (!active) onPick(c.code);
                            }}
                        >
                            <span style={{ backgroundColor: i === 0 ? "transparent" : c.code }}>
                                {active ? <Check2 aria-hidden="true" /> : i === 0 ? <SlashLg aria-hidden="true" /> : null}
                            </span>
                        </button>
                    );
                })}
            </div>
        </Popover>
    );
};

export default ColorPopover;
