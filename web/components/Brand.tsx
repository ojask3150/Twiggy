import Link from "next/link";

interface BrandProps {
  href?: string | null;
  compact?: boolean;
}

export function Brand({ href = "/", compact = false }: BrandProps) {
  const content = (
    <>
      <span className="brand-mark" aria-hidden="true">
        <span className="brand-mark-letter">t</span>
        <span className="brand-mark-dot" />
      </span>
      <span className="brand-word">
        twiggy<span className="brand-word-accent">genie</span>
      </span>
    </>
  );

  const className = `brand${compact ? " brand-compact" : ""}`;
  if (href) {
    return (
      <Link href={href} className={className} aria-label="Twiggy Genie home">
        {content}
      </Link>
    );
  }
  return <span className={className}>{content}</span>;
}
