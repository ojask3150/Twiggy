"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiJson } from "@/lib/api";
import { friendlyError } from "@/lib/messages";
import type { AuthResponse } from "@/lib/types";

interface AuthFormProps {
  mode: "login" | "signup";
  onSuccess: (token: string) => void;
}

interface FieldErrors {
  email?: string;
  password?: string;
}

export function AuthForm({ mode, onSuccess }: AuthFormProps) {
  const isSignup = mode === "signup";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slow, setSlow] = useState(false);
  const slowTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (slowTimer.current !== null) window.clearTimeout(slowTimer.current);
    };
  }, []);

  function validate(): FieldErrors {
    const next: FieldErrors = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      next.email = "Enter a valid email address.";
    }
    if (password.length < 6) {
      next.password = "Use at least 6 characters.";
    }
    return next;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    const nextErrors = validate();
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      const firstId = nextErrors.email ? "auth-email" : "auth-password";
      document.getElementById(firstId)?.focus();
      return;
    }

    setSubmitting(true);
    setSlow(false);
    slowTimer.current = window.setTimeout(() => setSlow(true), 2500);

    try {
      const body = isSignup
        ? {
            email: email.trim(),
            password,
            ...(name.trim() ? { name: name.trim() } : {}),
          }
        : { email: email.trim(), password };
      const result = await apiJson<AuthResponse>(
        isSignup ? "/api/auth/signup" : "/api/auth/login",
        { method: "POST", body },
      );
      onSuccess(result.token);
    } catch (caught) {
      setError(friendlyError(caught, "Could not open your table. Please try again."));
    } finally {
      if (slowTimer.current !== null) {
        window.clearTimeout(slowTimer.current);
        slowTimer.current = null;
      }
      setSubmitting(false);
      setSlow(false);
    }
  }

  const emailErrorId = "auth-email-error";
  const passwordErrorId = "auth-password-error";

  return (
    <form className="entry-form" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
      {error ? (
        <div className="form-error" role="alert">
          <span>{error}</span>
        </div>
      ) : null}

      {isSignup ? (
        <div className="field">
          <label htmlFor="auth-name">
            Name <span className="label-optional">optional</span>
          </label>
          <input
            id="auth-name"
            name="name"
            type="text"
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="input"
            placeholder="What should Genie call you?"
            maxLength={80}
          />
        </div>
      ) : null}

      <div className="field">
        <label htmlFor="auth-email">Email</label>
        <input
          id="auth-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (fieldErrors.email) setFieldErrors((current) => ({ ...current, email: undefined }));
          }}
          className="input"
          placeholder="you@example.com"
          aria-invalid={fieldErrors.email ? true : undefined}
          aria-describedby={fieldErrors.email ? emailErrorId : undefined}
        />
        {fieldErrors.email ? (
          <p className="field-error" id={emailErrorId}>
            {fieldErrors.email}
          </p>
        ) : null}
      </div>

      <div className="field">
        <label htmlFor="auth-password">Password</label>
        <input
          id="auth-password"
          name="password"
          type="password"
          autoComplete={isSignup ? "new-password" : "current-password"}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            if (fieldErrors.password) {
              setFieldErrors((current) => ({ ...current, password: undefined }));
            }
          }}
          className="input"
          placeholder={isSignup ? "At least 6 characters" : "Your password"}
          aria-invalid={fieldErrors.password ? true : undefined}
          aria-describedby={fieldErrors.password ? passwordErrorId : undefined}
        />
        {fieldErrors.password ? (
          <p className="field-error" id={passwordErrorId}>
            {fieldErrors.password}
          </p>
        ) : null}
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? (
          <>
            <span className="spinner" aria-hidden="true" />
            {isSignup ? "Creating your table..." : "Opening your table..."}
          </>
        ) : (
          <>
            {isSignup ? "Create account" : "Log in"}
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
        <p className="form-note">
          {isSignup
            ? "Your diet, allergens and city can be edited later in your profile."
            : "Welcome back. Your preferences and order history are waiting."}
        </p>
      )}
    </form>
  );
}
