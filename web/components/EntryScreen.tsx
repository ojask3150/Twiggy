"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Brand } from "@/components/Brand";
import { CuisineChips } from "@/components/CuisineChips";
import { EffectsToggle } from "@/components/EffectsToggle";
import { HeroPhotoCards } from "@/components/HeroPhotoCards";
import { DemoVideo } from "@/components/DemoVideo";
import { OnboardingSheet, type EntryTab } from "@/components/OnboardingSheet";
import Link from "next/link";
import type { Cuisine, HeroDishChoice } from "@/lib/constants";
import {
  intentLabel,
  loadGuestPrefs,
  loadIntent,
  saveIntent,
  type DiscoveryIntent,
  type GuestPrefs,
} from "@/lib/intent";
import { loadAuth, startAuth } from "@/lib/storage";

export function EntryScreen() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [expired, setExpired] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tab, setTab] = useState<EntryTab>("guest");
  const [selectedIntent, setSelectedIntent] = useState<DiscoveryIntent | null>(null);
  const [guestPrefs, setGuestPrefs] = useState<GuestPrefs | null>(null);

  useEffect(() => {
    setHydrated(true);
    const params = new URLSearchParams(window.location.search);
    if (params.get("expired") === "1") setExpired(true);
    if (loadAuth()) {
      router.replace("/home");
      return;
    }
    setSelectedIntent(loadIntent());
    setGuestPrefs(loadGuestPrefs());
  }, [router]);

  function handleSuccess(token: string) {
    startAuth(token);
    router.replace("/home");
  }

  function openSheet(nextTab: EntryTab = "guest") {
    setTab(nextTab);
    setSheetOpen(true);
  }

  function pickCuisine(cuisine: Cuisine | "All") {
    const intent = { kind: "cuisine" as const, cuisine };
    const saved = saveIntent(intent);
    setSelectedIntent(saved ?? { ...intent, savedAt: Date.now() });
    openSheet("guest");
  }

  function pickDish(dish: HeroDishChoice) {
    const intent = { kind: "dish" as const, dishName: dish.name, cuisine: dish.cuisine };
    const saved = saveIntent(intent);
    setSelectedIntent(saved ?? { ...intent, savedAt: Date.now() });
    openSheet("guest");
  }

  const selectedCuisine: Cuisine | "All" =
    selectedIntent?.kind === "cuisine"
      ? selectedIntent.cuisine
      : selectedIntent?.cuisine ?? "All";
  const selectedDish = selectedIntent?.kind === "dish" ? selectedIntent.dishName : null;

  return (
    <main className="entry-shell" id="main-content" data-hydrated={hydrated ? "true" : "false"}>
      <div className="entry-grid">
        <section className="entry-hero" aria-labelledby="entry-title">
          <Brand />

          <div className="hero-copy">
            <p className="eyebrow">Your food-ordering genie</p>
            <h1 id="entry-title" className="hero-title">
              Hungry?
              <span className="hero-title-accent">Just say it.</span>
            </h1>
            <p className="hero-lede">
              Pick a cuisine or a dish photo to browse real menus, or ask Genie to order for you.
              It respects your diet and allergies, and only places an order after you say yes.
            </p>
          </div>

          <CuisineChips
            selected={selectedCuisine}
            onSelect={pickCuisine}
            ariaLabel="Pick a cuisine to start"
          />

          <HeroPhotoCards onPick={pickDish} activeDish={selectedDish} />

          <ul className="hero-points">
            <li>
              <span className="point-dot" />
              Respects your diet and allergens
            </li>
            <li>
              <span className="point-dot" />
              Browse menus without the chat
            </li>
            <li>
              <span className="point-dot" />
              Never places an order without your yes
            </li>
          </ul>
        </section>

        <section className="entry-panel" aria-labelledby="entry-form-title">
          <div className="form-card landing-start-card">
            <div className="form-head">
              <p className="eyebrow">Start here</p>
              <h2 id="entry-form-title">Pick a vibe.</h2>
              <p>
                Tap a cuisine or a dish photo to start. We&apos;ll set your table and take you
                straight to Home with your pick ready.
              </p>
            </div>

            {selectedIntent ? (
              <div className="landing-intent" role="status">
                <span>Selected</span>
                <strong>{intentLabel(selectedIntent)}</strong>
              </div>
            ) : null}

            <div className="landing-actions">
              <button
                type="button"
                className="btn btn-primary btn-block"
                onClick={() => openSheet("guest")}
              >
                Continue as guest
              </button>
              <div className="landing-alt-row">
                <button type="button" className="btn btn-secondary" onClick={() => openSheet("login")}>
                  Log in
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => openSheet("signup")}>
                  Sign up
                </button>
              </div>
            </div>

            <p className="form-note">
              No account needed. Guest mode unlocks the same menus, cart and Home feed.
            </p>
          </div>

          <p className="fineprint">
            Genie only orders after you confirm. No surprise checkout, ever.
          </p>
          <Link href="/how-it-works" className="btn btn-secondary btn-compact landing-how-link">
            How Genie works →
          </Link>
          <EffectsToggle className="effects-toggle-entry" />
        </section>
      </div>

      <OnboardingSheet
        open={sheetOpen}
        tab={tab}
        onTabChange={setTab}
        onClose={() => setSheetOpen(false)}
        onSuccess={handleSuccess}
        selectedIntent={selectedIntent}
        expired={expired}
        guestPrefs={guestPrefs}
      />

      <DemoVideo className="demo-section-landing" />
    </main>
  );
}
