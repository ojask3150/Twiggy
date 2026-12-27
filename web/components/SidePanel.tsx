"use client";

import Link from "next/link";
import { CartPanel } from "@/components/CartPanel";
import { EffectsToggle } from "@/components/EffectsToggle";
import { GenieGraph } from "@/components/GenieGraph";
import { SafetyLog } from "@/components/SafetyLog";
import { allergenLabel, dietLabel } from "@/lib/constants";
import { formatInr } from "@/lib/format";
import type { GraphNodeId } from "@/lib/graph";
import type { SafetyLogEntry } from "@/lib/safety";
import type { Cart, Profile } from "@/lib/types";

interface SidePanelProps {
  profile: Profile;
  cart: Cart | null;
  safetyLog?: SafetyLogEntry[];
  liveNode?: GraphNodeId | null;
  liveVisited?: GraphNodeId[];
  drawerOpen?: boolean;
  onClose?: () => void;
}

export function SidePanel({
  profile,
  cart,
  safetyLog = [],
  liveNode = null,
  liveVisited = [],
  drawerOpen = false,
  onClose,
}: SidePanelProps) {
  const allergens = profile.allergens ?? [];
  const tableName = profile.name?.trim() || "Guest";

  return (
    <aside
      id="side-panel"
      className={`side-stack${drawerOpen ? " is-open" : ""}`}
      aria-label="Your order desk"
    >
      <div className="side-drawer-head">
        <span>Cart &amp; profile</span>
        <button
          type="button"
          className="side-drawer-close"
          onClick={onClose}
          aria-label="Close cart and profile"
        >
          Close
        </button>
      </div>
      <CartPanel cart={cart} />

      <section className="side-card" aria-labelledby="prefs-title">
        <p className="eyebrow">Your table</p>
        <h2 id="prefs-title">How Genie sees you</h2>
        <dl className="prefs-list">
          <div className="pref-row">
            <dt className="pref-label">Name</dt>
            <dd className="pref-value">{tableName}</dd>
          </div>
          <div className="pref-row">
            <dt className="pref-label">Diet</dt>
            <dd className="pref-value">{dietLabel(profile.diet)}</dd>
          </div>
          <div className="pref-row">
            <dt className="pref-label">City</dt>
            <dd className="pref-value">{profile.city}</dd>
          </div>
          <div className="pref-row">
            <dt className="pref-label">Budget</dt>
            <dd className="pref-value">
              {profile.budget != null ? formatInr(profile.budget) : "No cap"}
            </dd>
          </div>
          <div className="pref-row">
            <dt className="pref-label">Allergens</dt>
            <dd className="pref-value">
              {allergens.length === 0 ? (
                "None"
              ) : (
                <span className="mini-chips">
                  {allergens.map((item) => (
                    <span className="mini-chip" key={item}>
                      {allergenLabel(item)}
                    </span>
                  ))}
                </span>
              )}
            </dd>
          </div>
        </dl>
        <Link href="/profile" className="btn btn-secondary btn-small side-profile-link">
          Edit profile
        </Link>
        <EffectsToggle className="effects-toggle-side" />
      </section>

      <section className="side-card mini-graph-card" aria-labelledby="mini-graph-title">
        <div className="mini-graph-head">
          <div>
            <p className="eyebrow">Live graph</p>
            <h2 id="mini-graph-title">Genie&apos;s path</h2>
          </div>
          <Link href="/how-it-works" className="mini-graph-link">
            Full map →
          </Link>
        </div>
        <GenieGraph compact activeNode={liveNode} visitedNodes={liveVisited} />
      </section>

      <SafetyLog entries={safetyLog} />

      <section className="side-card" aria-labelledby="steps-title">
        <p className="eyebrow">How it works</p>
        <h2 id="steps-title">Three steps to dinner</h2>
        <ol className="steps">
          <li className="step">
            <span className="step-num" aria-hidden="true">
              1
            </span>
            <span className="step-text">
              <strong>Tell Genie the vibe.</strong> A dish, a cuisine, a budget, or “something
              spicy”.
            </span>
          </li>
          <li className="step">
            <span className="step-num" aria-hidden="true">
              2
            </span>
            <span className="step-text">
              <strong>Pick from the cards.</strong> Every dish shows allergens, spice and prep
              time.
            </span>
          </li>
          <li className="step">
            <span className="step-num" aria-hidden="true">
              3
            </span>
            <span className="step-text">
              <strong>Confirm with a yes.</strong> Genie never places an order until you agree.
            </span>
          </li>
        </ol>
        <p className="side-note">
          Your token stays in this browser. Nothing is ordered until you confirm in chat.
        </p>
      </section>
    </aside>
  );
}
