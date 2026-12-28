import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from 'react';

interface ScrollEdges {
  left: boolean;
  right: boolean;
}

/**
 * Computes a dynamic CSS horizontal edge fade mask only when the container overflows.
 */
export function useHorizontalScrollMask(
  ref: RefObject<HTMLElement | null>,
  depsKey?: string | number,
): { maskStyle: CSSProperties | undefined; handleScroll: () => void } {
  const [edges, setEdges] = useState<ScrollEdges>({ left: false, right: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const scrollLeft = el.scrollLeft;
    const nextLeft = scrollLeft > 0.5;
    const nextRight = maxScroll > 0.5 && scrollLeft < maxScroll - 0.5;
    setEdges((prev) =>
      prev.left === nextLeft && prev.right === nextRight
        ? prev
        : { left: nextLeft, right: nextRight },
    );
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    const rafId = window.requestAnimationFrame(update);
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [ref, update, depsKey]);

  let maskImage: string | undefined;
  if (edges.left && edges.right) {
    maskImage = 'linear-gradient(to right, transparent 0, black 16px, black calc(100% - 16px), transparent 100%)';
  } else if (edges.left) {
    maskImage = 'linear-gradient(to right, transparent 0, black 16px, black 100%)';
  } else if (edges.right) {
    maskImage = 'linear-gradient(to right, black 0, black calc(100% - 16px), transparent 100%)';
  }

  const maskStyle: CSSProperties | undefined = maskImage
    ? { maskImage, WebkitMaskImage: maskImage }
    : undefined;

  return { maskStyle, handleScroll: update };
}
