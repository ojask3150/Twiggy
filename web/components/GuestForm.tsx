"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiJson } from "@/lib/api";
import { ALLERGENS, CITIES, DIETS } from "@/lib/constants";
import { saveGuestPrefs, type GuestPrefs } from "@/lib/intent";
import { friendlyError } from "@/lib/messages";
import type { Allergen, City, Diet, EvalTokenRequest, EvalTokenResponse } from "@/lib/types";

interface GuestFormProps {
  onSuccess: (token: string) => void;
  initial?: GuestPrefs | null;
}

export function GuestForm({ onSuccess, initial = null }: GuestFormProps) {
  const [diet, setDiet] = useState<Diet>(initial?.diet ?? "veg");
  const [allergens, setAllergens] = useState<Allergen[]>(initial?.allergens ?? []);
  const [city, setCity] = useState<City>(initial?.city ?? "Bengaluru");
  const [budget, setBudget] = useState(
    initial?.budget != null ? String(initial.budget) : "",
  );
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slow, setSlow] = useState(false);
  const slowTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (slowTimer.current !== null) window.clearTimeout(slowTimer.current);
    };
  }, []);

  function toggleAllergen(value: Allergen) {
    setAllergens((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    setBudgetError(null);

    const trimmedBudget = budget.trim();
    let budgetValue: number | undefined;
    if (trimmedBudget) {
      if (!/^\d+$/.test(trimmedBudget) || Number(trimmedBudget) <= 0) {
        setBudgetError("Enter a whole rupee amount above 0, or leave it blank for no cap.");
        return;
      }
      budgetValue = Number(trimmedBudget);
    }

    const payload: EvalTokenRequest = {
      diet,
      allergens,
      city,
      ...(budgetValue !== undefined ? { budget: budgetValue } : {}),
    };

    setSubmitting(true);
    setSlow(false);
    slowTimer.current = window.setTimeout(() => setSlow(true), 2500);

    try {
      const result = await apiJson<EvalTokenResponse>("/api/eval/token", {
        method: "POST",
        body: payload,
      });
      saveGuestPrefs({
        diet,
        allergens,
        city,
        budget: budgetValue ?? null,
      });
      onSuccess(result.token);
    } catch (caught) {
      setError(friendlyError(caught, "Could not start your table. Please try again."));
    } finally {
      if (slowTimer.current !== null) {
        window.clearTimeout(slowTimer.current);
        slowTimer.current = null;
      }
      setSubmitting(false);
      setSlow(false);
    }
  }

  return (
    <form className="entry-form" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
      {error ? (
        <div className="form-error" role="alert">
          <span>{error}</span>
        </div>
      ) : null}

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
          <label htmlFor="guest-city">City</label>
          <div className="select-wrap">
            <select
              id="guest-city"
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
          <label htmlFor="guest-budget">
            Budget <span className="label-optional">optional</span>
          </label>
          <div className="input-affix">
            <span aria-hidden="true">₹</span>
            <input
              id="guest-budget"
              name="budget"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder="No cap"
              value={budget}
              onChange={(event) => setBudget(event.target.value.replace(/[^\d]/g, "").slice(0, 6))}
              className="input"
              aria-invalid={budgetError ? true : undefined}
              aria-describedby={budgetError ? "guest-budget-error" : undefined}
            />
          </div>
          {budgetError ? (
            <p className="field-error" id="guest-budget-error">
              {budgetError}
            </p>
          ) : null}
        </div>
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? (
          <>
            <span className="spinner" aria-hidden="true" />
            Setting your table...
          </>
        ) : (
          <>
            Start chatting
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14" />
              <path d="m13 6 6 6-6 6" />
            </svg>
          </>
        )}
      </button>

      {submitting && slow ? (
        <p className="slow-hint" role="status">
          Waking up the server — the first request can take up to a minute.
        </p>
      ) : (
        <p className="form-note">No account needed. Your preferences shape every suggestion.</p>
      )}
    </form>
  );
}
