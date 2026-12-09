// Keeps a bottom-pinned element above the on-screen keyboard.
//
// iOS Safari and Chrome on Android (108+) shrink only the *visual* viewport when the
// keyboard opens, so `position: fixed; bottom: 0` ends up behind the keyboard. This
// measures the covered strip and exposes it as --nit-ask-kb (plus .nit-ask-kb-open) on
// the given element. Browsers that resize the layout instead report ~0 and nothing changes.
import { useEffect } from 'react';

// Smaller differences are the URL bar sliding in and out, not a keyboard.
const MIN_KEYBOARD_PX = 80;

export default function useKeyboardInset(ref) {
    useEffect(() => {
        const vv = window.visualViewport;
        const el = ref.current;
        if (!vv || !el) return undefined;

        let frame = 0;
        const update = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                // Pinch-zoom also shrinks the visual viewport; that isn't a keyboard either.
                const zoomed = Math.abs((vv.scale || 1) - 1) > 0.01;
                const inset = zoomed ? 0 : Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
                const open = inset >= MIN_KEYBOARD_PX;
                el.style.setProperty('--nit-ask-kb', open ? `${inset}px` : '0px');
                el.classList.toggle('nit-ask-kb-open', open);
            });
        };

        update();
        vv.addEventListener('resize', update);
        vv.addEventListener('scroll', update);
        return () => {
            cancelAnimationFrame(frame);
            vv.removeEventListener('resize', update);
            vv.removeEventListener('scroll', update);
        };
    }, [ref]);
}
