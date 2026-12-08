import { useEffect, useState } from "react";

/**
 * Keep a bottom sheet above the on-screen keyboard. Mobile browsers no longer shrink the
 * layout viewport when the keyboard opens, so a `bottom: 0` sheet would hide its buttons
 * under it; the visual viewport says how much is covered. Returns CSS custom properties
 * (`--nv2-kb`: covered height, `--nv2-vh`: usable height) for the sheet's style.
 */
export default function useKeyboardInset(active) {
    const [vars, setVars] = useState({});
    useEffect(() => {
        const vv = window.visualViewport;
        if (!active || !vv) return undefined;
        const update = () => {
            const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
            setVars({ "--nv2-kb": `${Math.round(covered)}px`, "--nv2-vh": `${Math.round(vv.height * 0.94)}px` });
        };
        update();
        vv.addEventListener("resize", update);
        vv.addEventListener("scroll", update);
        return () => {
            vv.removeEventListener("resize", update);
            vv.removeEventListener("scroll", update);
        };
    }, [active]);
    return vars;
}
