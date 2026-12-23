"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface RoomConnection<T> {
  view: T | null;
  fatal: string | null;
  toast: string | null;
  act: (action: string, payload?: Record<string, unknown>) => Promise<boolean>;
  clockOffset: number;
}

/** Subscribe to the room's SSE stream and expose an action poster. */
export function useRoom<T extends { serverNow: number }>(
  code: string | null,
  token: string | null
): RoomConnection<T> {
  const [view, setView] = useState<T | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!code || !token) return;
    let es: EventSource | null = null;
    let stopped = false;
    let failures = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    // the server has ended this seat or room, so nothing should reconnect
    const end = (message: string) => {
      stopped = true;
      es?.close();
      setFatal(message);
    };

    const connect = () => {
      if (stopped) return;
      clearTimeout(retryTimer);
      es?.close();
      const source = new EventSource(`/api/room/${code}/stream?token=${encodeURIComponent(token)}`);
      es = source;
      source.onopen = () => {
        failures = 0;
        setFatal(null);
      };
      source.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.error === "expired") {
            end("This court has dissolved — the room expired.");
            return;
          }
          if (data.error === "kicked") {
            end(
              "The Game Master has removed you from the court. Maybe reflect on why you were kicked..."
            );
            return;
          }
          offsetRef.current = data.serverNow - Date.now();
          setView(data as T);
        } catch {}
      };
      source.onerror = () => {
        // EventSource retries transient errors itself; a CLOSED stream (403/404) will not
        if (source.readyState === EventSource.CLOSED) {
          failures++;
          if (failures > 4) {
            setFatal("Lost the court — the room may have expired.");
            return;
          }
          retryTimer = setTimeout(connect, 700 * failures);
        }
      };
    };

    // A suspended phone can wake holding a dead stream that still reports OPEN and never
    // errors, so readyState can't be trusted here. A new stream always starts with the
    // current view.
    const reconnect = () => {
      failures = 0;
      connect();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reconnect();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) reconnect();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", reconnect);

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      es?.close();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", reconnect);
    };
  }, [code, token]);

  const act = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!code || !token) return false;
      try {
        const res = await fetch(`/api/room/${code}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, action, ...payload }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (toastTimer.current) clearTimeout(toastTimer.current);
          setToast(body.error ?? "The court refused that");
          toastTimer.current = setTimeout(() => setToast(null), 2600);
          return false;
        }
        return true;
      } catch {
        setToast("Connection faltered — try again");
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 2600);
        return false;
      }
    },
    [code, token]
  );

  return { view, fatal, toast, act, clockOffset: offsetRef.current };
}
