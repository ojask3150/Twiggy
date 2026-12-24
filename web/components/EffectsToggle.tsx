"use client";

import { useReduceEffects } from "@/lib/useReduceEffects";

interface EffectsToggleProps {
  className?: string;
}

export function EffectsToggle({ className = "" }: EffectsToggleProps) {
  const { reduced, stored, system, setStored } = useReduceEffects();
  const title = system
    ? "Your device has reduced motion enabled."
    : "Turns off the cursor glow, card tilt and photo motion.";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={reduced}
      aria-label="Reduce effects"
      className={`effects-toggle${reduced ? " is-on" : ""}${className ? ` ${className}` : ""}`}
      onClick={() => setStored(!stored)}
      disabled={system}
      title={title}
    >
      <span className="effects-toggle-track" aria-hidden="true">
        <span className="effects-toggle-knob" />
      </span>
      <span className="effects-toggle-label">Reduce effects</span>
    </button>
  );
}
