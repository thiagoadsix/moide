interface IconProps {
  className?: string;
}

const base = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export function FolderIcon({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M3 6.5C3 5.67 3.67 5 4.5 5h4.4c.5 0 .96.24 1.25.65l.9 1.25c.3.4.75.65 1.25.65H19.5c.83 0 1.5.67 1.5 1.5V17.5c0 .83-.67 1.5-1.5 1.5h-15C3.67 19 3 18.33 3 17.5V6.5Z" />
    </svg>
  );
}

export function PanelLeftIcon({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="3.5" width="18" height="17" rx="2" />
      <line x1="9.5" y1="3.5" x2="9.5" y2="20.5" />
    </svg>
  );
}

export function RestoreIcon({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="8" y="3" width="13" height="13" rx="1.5" />
      <path d="M16 8H4.5A1.5 1.5 0 0 0 3 9.5V19a1.5 1.5 0 0 0 1.5 1.5H14a1.5 1.5 0 0 0 1.5-1.5V16" />
    </svg>
  );
}

export function PencilIcon({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M14.5 4.5 19 9l-10 10H4.5v-4.5Z" />
      <line x1="13" y1="6" x2="17.5" y2="10.5" />
    </svg>
  );
}

export function SplitHorizontalIcon({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="12" y1="4" x2="12" y2="20" />
    </svg>
  );
}

export function SplitVerticalIcon({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="3" y1="12" x2="21" y2="12" />
    </svg>
  );
}
