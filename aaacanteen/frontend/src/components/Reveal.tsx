import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

/** Wraps any content and fades it up when it scrolls into view. */
export function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useRevealAll({ current: ref.current } as RefObject<HTMLElement>, true, '.reveal-self');
  return <div ref={ref} className={`reveal reveal-self ${className}`}>{children}</div>;
}

/**
 * Marks every matching element inside `rootRef` with the "reveal" class and
 * adds "is-visible" when it enters the viewport. Watches for new content
 * (data loads, tab changes) so new cards animate too.
 */
export function useRevealAll(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  selector = '.card, .ordercard, .food, .kcard, .stat, .table-wrap',
) {
  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              entries.forEach((e) => {
                if (e.isIntersecting) {
                  e.target.classList.add('is-visible');
                  io?.unobserve(e.target);
                }
              });
            },
            { threshold: 0.08 },
          )
        : null;
    const seen = new WeakSet<Element>();
    const scan = () => {
      root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        el.classList.add('reveal');
        if (reduce || !io) el.classList.add('is-visible');
        else io.observe(el);
      });
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(root, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io?.disconnect();
    };
  }, [rootRef, enabled, selector]);
}