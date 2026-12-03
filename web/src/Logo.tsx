/* TailDrop mark: an original drawing of a curled gecko tail with its tip dropping away
   (geckos shed their tails to escape: autotomy). Same geometry as web/public/favicon.svg. */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" aria-hidden focusable="false">
      <rect width="32" height="32" rx="9" className="logo-bg" />
      <path
        d="M6.5 9.5C13.5 6 21.5 9 21.8 15.6c.2 4.4-2.9 7.4-6.6 7.4-3 0-5-2-5-4.4 0-2.1 1.6-3.6 3.6-3.6 1.5 0 2.6 1 2.6 2.3"
        className="logo-tail" fill="none" strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round"
      />
      <ellipse cx="7.2" cy="9.4" rx="3.4" ry="2.5" transform="rotate(-18 7.2 9.4)" className="logo-head" />
      <circle cx="6.2" cy="8.8" r="0.8" className="logo-bg" />
      <path d="M25.2 19.2c1.9 2.3 2.8 3.8 2.8 5.1a2.8 2.8 0 0 1-5.6 0c0-1.3.9-2.8 2.8-5.1z" className="logo-drop" />
    </svg>
  );
}

export function Wordmark() {
  return <span className="wordmark">Tail<span>Drop</span></span>;
}
