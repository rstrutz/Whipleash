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
    const maxScroll = el.scrollWidth - el.clientWidth;
    const nextLeft = el.scrollLeft > 2;
    const nextRight = maxScroll > 2 && el.scrollLeft < maxScroll - 2;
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
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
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
