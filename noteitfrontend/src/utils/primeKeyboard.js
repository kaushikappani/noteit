/**
 * An iPhone only raises the keyboard for a focus that happens during a tap. When a tap opens a
 * screen that has to load before its text field exists, call this in the tap: an invisible field
 * takes the focus (and brings up the keyboard) until the real one is focused.
 */
export default function primeKeyboard() {
    if (!window.matchMedia || !window.matchMedia("(pointer: coarse)").matches) return;
    const el = document.createElement("input");
    el.setAttribute("aria-hidden", "true");
    el.tabIndex = -1;
    // 16px: smaller text would make the iPhone zoom in on it.
    el.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none";
    const remove = () => el.remove();
    el.addEventListener("blur", remove, { once: true });
    document.body.appendChild(el);
    el.focus({ preventScroll: true });
    setTimeout(remove, 5000); // the screen never came: put the keyboard away
}
