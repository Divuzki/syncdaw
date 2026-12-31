import type { Me, ServerInfo } from "@syncdaw/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ApiFailure, api } from "../api";

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/me").catch((err) => (err instanceof ApiFailure && err.status === 401 ? null : Promise.reject(err))), staleTime: 60_000 });
export const useInfo = () => useQuery({ queryKey: ["info"], queryFn: () => api<ServerInfo>("/info"), staleTime: Infinity });

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === "SyncDAW" ? title : `${title} - SyncDAW`;
  }, [title]);
}

/** Runs something that can fail, shows the reason if it does, and says whether it's still running. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const go = useNavigate();
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, done?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const out = await fn();
        if (done) toast.success(done);
        return out;
      } catch (err) {
        const e = err as ApiFailure;
        if (e.name === "NotAllowedError" || e.name === "AbortError") return undefined;
        toast.error(e.message, e.code === "plan_limit" ? { action: { label: "See plans", onClick: () => void go("/plans") } } : undefined);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [go],
  );
  return [run, busy] as const;
}

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
