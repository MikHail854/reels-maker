/** Inline SVG icons of the primitives (decorative: `aria-hidden`, colour = `currentColor`). */
const SVG = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

export function SunIcon() {
  return (
    <svg {...SVG}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

export function MoonIcon() {
  return (
    <svg {...SVG}>
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
    </svg>
  );
}

export function MinusIcon() {
  return (
    <svg {...SVG}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg {...SVG}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg {...SVG}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** Six-dot drag handle (prd 3.22.6.6). */
export function GripIcon() {
  return (
    <svg {...SVG} fill="currentColor" stroke="none">
      <circle cx="9" cy="6" r="1.5" />
      <circle cx="15" cy="6" r="1.5" />
      <circle cx="9" cy="12" r="1.5" />
      <circle cx="15" cy="12" r="1.5" />
      <circle cx="9" cy="18" r="1.5" />
      <circle cx="15" cy="18" r="1.5" />
    </svg>
  );
}

export function DownloadIcon() {
  return (
    <svg {...SVG}>
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </svg>
  );
}

export function SlidersIcon() {
  return (
    <svg {...SVG}>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </svg>
  );
}

export function ChevronRightIcon() {
  return (
    <svg {...SVG}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** Circular arrow: «Другой вариант» of a caption (prd 3.22.8). */
export function RefreshIcon() {
  return (
    <svg {...SVG}>
      <path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7" />
    </svg>
  );
}

/** Arrow bending back to the left: «Отменить» (prd 3.24.1.6). */
export function UndoIcon() {
  return (
    <svg {...SVG}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

/** Arrow bending forward to the right: «Повторить» (prd 3.24.1.6). */
export function RedoIcon() {
  return (
    <svg {...SVG}>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </svg>
  );
}
