"use client";

import { useEffect, useRef, useState } from "react";
import { DEMO_VIDEO_CONFIG } from "@/lib/demoConfig";
import { useReduceEffects } from "@/lib/useReduceEffects";

interface DemoVideoProps {
  className?: string;
}

export function DemoVideo({ className = "" }: DemoVideoProps) {
  const { reduced } = useReduceEffects();
  const [saveData, setSaveData] = useState(false);
  const [videoAvailable, setVideoAvailable] = useState(false);
  const [inView, setInView] = useState(false);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const connection = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection;
    setSaveData(Boolean(connection?.saveData));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const urls = [DEMO_VIDEO_CONFIG.mp4, DEMO_VIDEO_CONFIG.webm];
    void (async () => {
      for (const url of urls) {
        try {
          const res = await fetch(url, { method: "HEAD", cache: "no-store" });
          if (res.ok) {
            if (!cancelled) setVideoAvailable(true);
            return;
          }
        } catch {
          // Missing/unreachable video: poster-only fallback.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const node = frameRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setInView(Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.25));
      },
      { threshold: [0, 0.25, 0.6] },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (videoAvailable && inView && !reduced && !saveData) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [inView, reduced, saveData, videoAvailable]);

  const canPlayVideo = videoAvailable && !reduced && !saveData;

  return (
    <section className={`demo-section${className ? ` ${className}` : ""}`} aria-labelledby="demo-title">
      <div className="demo-copy">
        <p className="eyebrow">Demo</p>
        <h2 id="demo-title">{DEMO_VIDEO_CONFIG.title}</h2>
        <p>{DEMO_VIDEO_CONFIG.caption}</p>
        <p className="demo-hint">
          {reduced || saveData
            ? "Reduced effects / Save-Data is on — showing the poster only."
            : videoAvailable
              ? "Plays muted in view. Scroll away to pause."
              : "Real recording not added yet — showing the poster only."}
        </p>
      </div>
      <div
        ref={frameRef}
        className={`phone-frame${canPlayVideo && inView ? " is-playing" : ""}`}
        data-demo-state={canPlayVideo ? (inView ? "playing" : "paused") : "poster"}
      >
        <span className="phone-speaker" aria-hidden="true" />
        {canPlayVideo ? (
          <video
            ref={videoRef}
            className="demo-video"
            poster={DEMO_VIDEO_CONFIG.poster}
            muted
            playsInline
            loop
            preload={inView ? "metadata" : "none"}
            aria-label={DEMO_VIDEO_CONFIG.title}
            onError={() => setVideoAvailable(false)}
          >
            <source src={DEMO_VIDEO_CONFIG.mp4} type="video/mp4" />
            <source src={DEMO_VIDEO_CONFIG.webm} type="video/webm" />
          </video>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="demo-poster"
            src={DEMO_VIDEO_CONFIG.poster}
            alt="Twiggy Genie demo poster"
            width={720}
            height={1280}
            loading="lazy"
            decoding="async"
          />
        )}
      </div>
    </section>
  );
}
