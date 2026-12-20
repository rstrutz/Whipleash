interface WhipleashMarkSvgProps {
  className?: string;
}

/**
 * Variant B ("Waveform / Snap W") vector mark.
 * Zero glow, zero blur, zero inner border, zero LED dot, zero runtime dependencies.
 */
export function WhipleashMarkSvg({ className = 'h-6 w-6' }: WhipleashMarkSvgProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M7 14H16L22 38L31 14H37.5L25.5 50H16.5L7 14Z"
        fill="var(--brand-mark)"
      />
      <path
        d="M38.5 25L42.5 38L48 14H57L47.5 50H38.5L34.5 37L38.5 25Z"
        fill="var(--brand-mark)"
      />
    </svg>
  );
}
