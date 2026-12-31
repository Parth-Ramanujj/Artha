/** Icon paths in a 24x24 box, drawn as lines in the platform's colour. */
const ICONS: Record<string, { color: string; shape: React.ReactNode }> = {
  instagram: {
    color: '#ec4899',
    shape: (
      <>
        <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
        <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
        <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
      </>
    ),
  },
  facebook: {
    color: '#1877f2',
    shape: <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />,
  },
  telegram: {
    color: '#229ed9',
    shape: <path d="M21.5 3.5 2.5 11l7 2.5m12-10L9.5 13.5m12-10-4 17-8-7m0 0V20l3-3.5" />,
  },
  youtube: {
    color: '#ff0000',
    shape: (
      <>
        <rect x="2" y="5" width="20" height="14" rx="4" />
        <path d="m10 9 5 3-5 3z" fill="#ff0000" />
      </>
    ),
  },
  x: { color: 'currentColor', shape: <path d="M4 4l16 16M20 4 4 20" /> },
  linkedin: {
    color: '#0a66c2',
    shape: (
      <>
        <rect x="2" y="2" width="20" height="20" rx="3" />
        <path d="M7 10v7M7 7v.01M11 17v-7m0 3a3 3 0 0 1 6 0v4" />
      </>
    ),
  },
};

/** The small logo shown next to an account, post or rule. The platform's name is always written beside it. */
export function PlatformIcon({ platform, size = 12 }: { platform: string; size?: number }) {
  const icon = ICONS[platform];
  if (!icon) return null;
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={icon.color}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icon.shape}
    </svg>
  );
}
