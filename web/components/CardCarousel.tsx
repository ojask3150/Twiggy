"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowRightIcon } from "@/components/Icons";
import { useReduceEffects } from "@/lib/useReduceEffects";

export interface CarouselItem {
  key: string;
  content: ReactNode;
}

interface CardCarouselProps {
  label: string;
  items: CarouselItem[];
  slideClassName?: string;
}

export function CardCarousel({ label, items, slideClassName = "" }: CardCarouselProps) {
  const { reduced } = useReduceEffects();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLUListElement | null>(null);
  const [active, setActive] = useState(0);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const sync = useCallback(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;
    const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    const slides = Array.from(track.children) as HTMLElement[];
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    slides.forEach((slide, index) => {
      const target = Math.min(slide.offsetLeft, max);
      const distance = Math.abs(target - viewport.scrollLeft);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    setActive(bestIndex);
    setCanPrev(viewport.scrollLeft > 1);
    setCanNext(viewport.scrollLeft < max - 1);
  }, []);

  useEffect(() => {
    sync();
    const viewport = viewportRef.current;
    viewport?.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync);
    return () => {
      viewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
    };
  }, [items.length, sync]);

  const scrollToIndex = (index: number) => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;
    const clamped = Math.max(0, Math.min(items.length - 1, index));
    const slide = track.children[clamped] as HTMLElement | undefined;
    if (!slide) return;
    const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    viewport.scrollTo({
      left: Math.min(slide.offsetLeft, max),
      behavior: reduced ? "auto" : "smooth",
    });
    setActive(clamped);
  };

  if (items.length === 0) return null;

  return (
    <div className="card-carousel">
      <div
        ref={viewportRef}
        className="carousel-viewport"
        tabIndex={0}
        role="region"
        aria-label={`${label} carousel. Scroll or use the arrow buttons.`}
      >
        <ul ref={trackRef} className="carousel-track">
          {items.map((item) => (
            <li key={item.key} className={`carousel-slide ${slideClassName}`.trim()}>
              {item.content}
            </li>
          ))}
        </ul>
      </div>
      <div className="carousel-controls">
        <button
          type="button"
          className="carousel-arrow"
          aria-label={`Previous ${label}`}
          onClick={() => scrollToIndex(active - 1)}
          disabled={!canPrev}
        >
          <ArrowLeftIcon width={16} height={16} />
        </button>
        <div className="carousel-dots" role="group" aria-label={`${label} pages`}>
          {items.map((item, index) => (
            <button
              key={item.key}
              type="button"
              className={`carousel-dot${index === active ? " is-active" : ""}`}
              aria-label={`Show ${label} ${index + 1} of ${items.length}`}
              aria-current={index === active ? "true" : undefined}
              onClick={() => scrollToIndex(index)}
            />
          ))}
        </div>
        <button
          type="button"
          className="carousel-arrow"
          aria-label={`Next ${label}`}
          onClick={() => scrollToIndex(active + 1)}
          disabled={!canNext}
        >
          <ArrowRightIcon width={16} height={16} />
        </button>
      </div>
    </div>
  );
}
