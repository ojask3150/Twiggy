"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Brand } from "@/components/Brand";
import { EffectsToggle } from "@/components/EffectsToggle";
import { ArrowLeftIcon } from "@/components/Icons";
import { ProfileSkeleton } from "@/components/LoadingSkeleton";
import { apiJson, ApiError } from "@/lib/api";
import { ALLERGENS, CITIES, DIETS } from "@/lib/constants";
import { formatInr } from "@/lib/format";
import {
  friendlyError,
  friendlyProfileValidation,
  isAuthError,
} from "@/lib/messages";
import { clearAuth, loadAuth, type StoredAuth } from "@/lib/storage";
import type { Allergen, Cart, City, Diet, Profile } from "@/lib/types";

type BootState = "loading" | "ready" | "error";

export function ProfileScreen() {
  const router = useRouter();
  const [bootState, setBootState] = useState<BootState>("loading");
  const [bootError, setBootError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);

  const [name, setName] = useState("");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [city, setCity] = useState<City>("Bengaluru");
  const [budget, setBudget] = useState("");
  const [address, setAddress] = useState("");

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function applyProfile(next: Profile) {
    setProfile(next);
    setName(next.name ?? "");
    setDiet(next.diet);
    setAllergens([...(next.allergens ?? [])]);
    setCity(next.city as City);
    setBudget(next.budget != null ? String(next.budget) : "");
    setAddress(next.address ?? "");
  }

  async function loadProfile(stored: StoredAuth) {
    setBootState("loading");
    setBootError(null);
    setToken(stored.token);
    try {
      const [nextProfile, nextCart] = await Promise.all([
        apiJson<Profile>("/api/profile", { token: stored.token }),
        apiJson<Cart>("/api/cart", { token: stored.token }).catch(() => null),
      ]);
      if (!mountedRef.current) return;
      applyProfile(nextProfile);
      setCart(nextCart);
      setBootState("ready");
    } catch (caught) {
      if (!mountedRef.current) return;
      if (isAuthError(caught)) {
        clearAuth();
        router.replace("/?expired=1");
        return;
      }
      setBootError(friendlyError(caught, "Could not open your profile. Please try again."));
      setBootState("error");
    }
  }

  useEffect(() => {
    const stored = loadAuth();
    if (!stored) {
      router.replace("/");
      return;
    }
    void loadProfile(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  function toggleAllergen(value: Allergen) {
    setAllergens((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !token || !profile) return;

    setSaveError(null);
    setSavedNotice(null);
    setBudgetError(null);
    setAddressError(null);

    const trimmedBudget = budget.trim();
    let budgetValue: number | null = null;
    if (trimmedBudget) {
      if (!/^\d+$/.test(trimmedBudget) || Number(trimmedBudget) <= 0) {
        setBudgetError("Enter a whole rupee amount above 0, or leave it blank for no cap.");
        document.getElementById("profile-budget")?.focus();
        return;
      }
      budgetValue = Number(trimmedBudget);
    }
    const trimmedAddress = address.trim();
    if (!trimmedAddress) {
      setAddressError("Add a delivery address.");
      document.getElementById("profile-address")?.focus();
      return;
    }

    const payload: Record<string, unknown> = {
      diet,
      allergens,
      city,
      budget: budgetValue,
      address: trimmedAddress,
    };
    const trimmedName = name.trim();
    if (trimmedName !== (profile.name ?? "").trim()) {
      payload.name = trimmedName;
    }

    setSaving(true);
    try {
      const updated = await apiJson<Profile>("/api/profile", {
        method: "PUT",
        token,
        body: payload,
      });
      if (!mountedRef.current) return;
      applyProfile(updated);
      setSavedNotice(
        "Profile saved. Next suggestions will use these settings — current chat stays as is.",
      );

      try {
        const nextCart = await apiJson<Cart>("/api/cart", { token });
        if (mountedRef.current) setCart(nextCart);
      } catch {
        if (mountedRef.current) setCart(null);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      if (isAuthError(caught)) {
        clearAuth();
        router.replace("/?expired=1");
        return;
      }
      if (caught instanceof ApiError && caught.code === "VALIDATION_ERROR") {
        const message = friendlyProfileValidation(caught);
        setSaveError(message);
        if (message.toLowerCase().includes("budget")) {
          setBudgetError(message);
          document.getElementById("profile-budget")?.focus();
        }
      } else {
        setSaveError(friendlyError(caught, "Could not save your profile. Please try again."));
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  if (bootState === "error" && token) {
    const stored = loadAuth();
    return (
      <main className="chat-splash" id="main-content">
        <div className="splash-card">
          <Brand href={null} />
          <h1 className="splash-title">Could not open profile</h1>
          <p className="splash-copy" role="alert">
            {bootError}
          </p>
          <div className="splash-actions">
            {stored ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void loadProfile(stored)}
              >
                Try again
              </button>
            ) : null}
            <Link href="/" className="btn btn-ghost">
              Home
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (bootState !== "ready" || !profile) {
    return <ProfileSkeleton />;
  }

  const violations = cart?.violations ?? [];
  const cartItems = cart?.items ?? [];
  const tableName = profile.name?.trim() || "Guest table";

  return (
    <div className="profile-shell" data-hydrated="true">
      <header className="topbar">
        <div className="topbar-left">
          <Brand href="/home" />
          <span className="topbar-note">{tableName}</span>
        </div>
        <div className="topbar-actions">
          <Link href="/chat" className="btn btn-secondary btn-compact">
            <ArrowLeftIcon width={18} height={18} />
            <span className="btn-label">Back to chat</span>
          </Link>
        </div>
      </header>

      <main className="profile-layout" id="main-content">
        <section className="profile-main" aria-labelledby="profile-title">
          <div className="profile-head">
            <p className="eyebrow">Your table</p>
            <h1 id="profile-title">Profile</h1>
            <p className="profile-sub">
              Diet, allergens, city, budget and address. Genie checks these before every
              suggestion and before placing an order.
            </p>
          </div>

          {saveError ? (
            <div className="form-error profile-alert" role="alert">
              <span>{saveError}</span>
            </div>
          ) : null}

          {savedNotice ? (
            <div className="profile-saved" role="status">
              <span>{savedNotice}</span>
            </div>
          ) : null}

          <form className="profile-form" onSubmit={handleSubmit} noValidate aria-busy={saving}>
            <fieldset className="field-group">
              <legend>Diet</legend>
              <div className="chip-grid">
                {DIETS.map((option) => (
                  <label className="chip" key={option.value}>
                    <input
                      type="radio"
                      name="diet"
                      value={option.value}
                      checked={diet === option.value}
                      onChange={() => setDiet(option.value)}
                      className="sr-only"
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="field-group">
              <legend>Allergens</legend>
              <p className="field-hint">Pick every one that applies. Leave blank if none.</p>
              <div className="chip-grid">
                {ALLERGENS.map((option) => (
                  <label className="chip" key={option.value}>
                    <input
                      type="checkbox"
                      name="allergens"
                      value={option.value}
                      checked={allergens.includes(option.value)}
                      onChange={() => toggleAllergen(option.value)}
                      className="sr-only"
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="profile-city">City</label>
                <div className="select-wrap">
                  <select
                    id="profile-city"
                    name="city"
                    value={city}
                    onChange={(event) => setCity(event.target.value as City)}
                    className="input select"
                  >
                    {CITIES.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                  <span className="select-chevron" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </span>
                </div>
              </div>

              <div className="field">
                <label htmlFor="profile-budget">
                  Budget <span className="label-optional">optional</span>
                </label>
                <div className="input-affix">
                  <span aria-hidden="true">₹</span>
                  <input
                    id="profile-budget"
                    name="budget"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder="No cap"
                    value={budget}
                    onChange={(event) =>
                      setBudget(event.target.value.replace(/[^\d]/g, "").slice(0, 6))
                    }
                    className="input"
                    aria-invalid={budgetError ? true : undefined}
                    aria-describedby={budgetError ? "profile-budget-error" : undefined}
                  />
                </div>
                {budgetError ? (
                  <p className="field-error" id="profile-budget-error">
                    {budgetError}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="field">
              <label htmlFor="profile-address">Delivery address</label>
              <input
                id="profile-address"
                name="address"
                type="text"
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value);
                  if (addressError) setAddressError(null);
                }}
                className="input"
                placeholder="Flat, street, area"
                maxLength={240}
                aria-invalid={addressError ? true : undefined}
                aria-describedby={addressError ? "profile-address-error" : undefined}
              />
              {addressError ? (
                <p className="field-error" id="profile-address-error">
                  {addressError}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor="profile-name">
                Name <span className="label-optional">optional</span>
              </label>
              <input
                id="profile-name"
                name="name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="input"
                placeholder="What should Genie call you?"
                maxLength={80}
              />
            </div>

            <div className="profile-actions">
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    Saving...
                  </>
                ) : (
                  "Save profile"
                )}
              </button>
              <Link href="/chat" className="btn btn-secondary">
                Back to chat
              </Link>
            </div>
          </form>
        </section>

        <aside className="profile-side" aria-label="Profile notes and cart checks">
          <section className="side-card profile-note" aria-labelledby="profile-note-title">
            <p className="eyebrow">Good to know</p>
            <h2 id="profile-note-title">When changes apply</h2>
            <p>
              <strong>Profile changes apply to your next suggestions.</strong> Your current
              chat won&apos;t rewrite itself, but the next message and every new cart check will
              use the updated preferences. Bas itna hi — no surprises.
            </p>
            <EffectsToggle className="effects-toggle-side" />
          </section>

          <section className="side-card profile-cart" aria-labelledby="profile-cart-title">
            <p className="eyebrow">Cart check</p>
            <h2 id="profile-cart-title">Your current cart</h2>
            {cartItems.length > 0 ? (
              <>
                <div className="profile-cart-summary">
                  <span>
                    {cartItems.length} item{cartItems.length === 1 ? "" : "s"}
                  </span>
                  <strong>{formatInr(cart?.total ?? 0)}</strong>
                </div>
                {violations.length > 0 ? (
                  <div className="profile-violations" role="alert">
                    <strong>This cart needs a look</strong>
                    <p>
                      The updated profile conflicts with what&apos;s in the cart. Remove or
                      replace these items in chat before ordering.
                    </p>
                    <ul>
                      {violations.map((violation, index) => {
                        const dish = cartItems.find(
                          (item) => item.dish_id === violation.dish_id,
                        );
                        const reason =
                          violation.reason || violation.message || violation.code || "Cart issue";
                        return (
                          <li key={`${violation.code ?? "issue"}-${violation.dish_id ?? index}`}>
                            {dish?.name ? `${dish.name}: ` : ""}
                            {reason}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : (
                  <p className="profile-cart-ok" role="status">
                    Cart still fits your profile. Nothing to fix right now.
                  </p>
                )}
              </>
            ) : (
              <p className="profile-cart-empty">
                Your cart is empty right now. Kuch add karo — any profile conflicts will show up
                here.
              </p>
            )}
          </section>
        </aside>
      </main>
    </div>
  );
}
