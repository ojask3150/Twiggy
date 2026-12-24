import { allergenLabel } from "@/lib/constants";

export function VegMark({ vegType }: { vegType?: string }) {
  const value = (vegType || "veg").toLowerCase();
  const kind = value === "nonveg" ? "nonveg" : value === "egg" ? "egg" : "veg";
  const label = kind === "nonveg" ? "Non-veg" : kind === "egg" ? "Contains egg" : "Veg";
  return (
    <span className={`veg-mark veg-mark-${kind}`} role="img" aria-label={label} title={label}>
      <span className="veg-mark-dot" aria-hidden="true" />
    </span>
  );
}

export function SpiceMeter({ level }: { level?: number }) {
  const value = Math.max(0, Math.min(5, Math.round(level ?? 0)));
  return (
    <span className="spice-wrap" title={`Spice level ${value} of 5`}>
      <span className="spice-meter" role="img" aria-label={`Spice level ${value} out of 5`}>
        {[1, 2, 3, 4, 5].map((step) => (
          <span key={step} className={step <= value ? "is-on" : ""} aria-hidden="true" />
        ))}
      </span>
      <span className="spice-label" aria-hidden="true">
        {value === 0 ? "Mild" : `Spice ${value}`}
      </span>
    </span>
  );
}

export function AllergenChips({ allergens }: { allergens?: string[] }) {
  if (!allergens || allergens.length === 0) return null;
  return (
    <span className="allergen-chips" aria-label="Allergens">
      {allergens.map((item) => (
        <span className="allergen-chip" key={item}>
          {allergenLabel(item)}
        </span>
      ))}
    </span>
  );
}
