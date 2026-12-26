# Demo video

Recorded from the real app with `web/scripts/record-demo.mjs` (Playwright mobile
recording at 390x844, deviceScaleFactor 2, then cut/encoded with ffmpeg).

- `twiggy-demo.mp4` — H.264, 540px wide, crf 28, faststart, no audio
- `twiggy-demo.webm` — VP9, crf 36, no audio
- `twiggy-demo-poster.jpg` — real frame from the order-confirmed moment

Paths live in `web/lib/demoConfig.ts`. The demo video is muted, loops, and only
plays while in view unless reduced-effects or Save-Data is on.

## Recording notes

- The main flow was recorded against the live site with a throwaway guest
  (Non-veg, shellfish allergy, Chennai) and placed one order.
- The tracker segment (PLACED → DELIVERED with confetti) was recorded on a
  local stack run with an accelerated order simulator (`SIM_SPEED` env var),
  then spliced in after the PLACED moment. No events were fabricated; the
  on-screen "Tracker sped up (simulator)" tag marks the spliced clip.
- Long LLM waits in the main flow are sped up (2–6x) or trimmed in post and
  marked with the on-screen "Sped up" tag; UI interactions are paced at ~1.4x.
- Raw recordings stay in `web/raw-demo/` (gitignored). Rebuild with:
  `node scripts/record-demo.mjs` (uses `ffmpeg-static` when installed, else a
  system `ffmpeg`).
