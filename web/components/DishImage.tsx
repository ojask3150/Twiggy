import { dishVisual } from "@/lib/dishImages";

interface DishImageProps {
  name: string;
  cuisine?: string | null;
  className?: string;
  decorative?: boolean;
  priority?: boolean;
}

export function DishImage({
  name,
  cuisine,
  className = "",
  decorative = false,
  priority = false,
}: DishImageProps) {
  const visual = dishVisual(name, cuisine);
  const alt = decorative ? "" : name;

  if (visual.image) {
    return (
      <span
        className={`dish-image ${className}`.trim()}
        style={{ backgroundColor: visual.bg }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="dish-img"
          src={visual.image}
          alt={alt}
          width={600}
          height={450}
          loading={priority ? "eager" : "lazy"}
          decoding="async"
        />
      </span>
    );
  }

  return (
    <span
      className={`dish-image dish-fallback ${className}`.trim()}
      style={{ backgroundColor: visual.bg, color: visual.ink }}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : `${name} illustration`}
      aria-hidden={decorative ? true : undefined}
    >
      <span className="dish-fallback-emoji" aria-hidden="true">
        {visual.emoji}
      </span>
    </span>
  );
}
