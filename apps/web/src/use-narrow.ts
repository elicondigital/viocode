import { useEffect, useState } from "react";

export const NARROW_QUERY = "(max-width: 1099px)";

export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => (typeof window === "undefined" ? false : window.matchMedia(NARROW_QUERY).matches));

  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY);
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  return narrow;
}

const PINCH_SCALE = 1.05;

export function bindAppViewport(): () => void {
  const media = window.matchMedia(NARROW_QUERY);
  const apply = () => {
    const root = document.documentElement;
    if (!media.matches) {
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--app-offset");
      return;
    }
    const viewport = window.visualViewport;
    if (viewport && viewport.scale > PINCH_SCALE) return;
    const height = Math.round(viewport?.height ?? window.innerHeight);
    const offset = Math.round(viewport?.offsetTop ?? 0);
    root.style.setProperty("--app-height", `${height}px`);
    root.style.setProperty("--app-offset", `${offset}px`);
  };
  apply();
  media.addEventListener("change", apply);
  window.visualViewport?.addEventListener("resize", apply);
  window.visualViewport?.addEventListener("scroll", apply);
  window.addEventListener("resize", apply);
  window.addEventListener("orientationchange", apply);
  return () => {
    media.removeEventListener("change", apply);
    window.visualViewport?.removeEventListener("resize", apply);
    window.visualViewport?.removeEventListener("scroll", apply);
    window.removeEventListener("resize", apply);
    window.removeEventListener("orientationchange", apply);
  };
}
