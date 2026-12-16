import { useEffect, useRef, useState, type AnimationEvent } from "react";

const prefersReducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

export function useExitAnimation(onExited: () => void, fallbackMs = 400) {
  const [exiting, setExiting] = useState(false);
  const settled = useRef(false);
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;

  const settle = () => {
    if (settled.current) return;
    settled.current = true;
    onExitedRef.current();
  };

  useEffect(() => {
    if (!exiting) return;
    const timer = window.setTimeout(settle, fallbackMs);
    return () => window.clearTimeout(timer);
  }, [exiting, fallbackMs]);

  const exit = () => (prefersReducedMotion() ? settle() : setExiting(true));

  const onAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
    if (exiting && event.target === event.currentTarget) settle();
  };

  return { exiting, exit, onAnimationEnd };
}
