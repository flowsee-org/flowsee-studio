import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { studio } from "@/api/studioClient";

/**
 * Shared React Query helper backed by Studio entity polling subscriptions.
 * Automatically invalidates cached entity lists when the server reports changes
 * (using ETag/304 conditional requests in studioClient.subscribe).
 */
export function studioEntityQueryKey(entityName, params = undefined) {
  return params === undefined
    ? ["studio-entity", entityName]
    : ["studio-entity", entityName, params];
}

export function useStudioQuery(entityName, options = {}) {
  const {
    enabled = true,
    params = undefined,
    subscribe = true,
    select = undefined,
    staleTime = 10_000,
  } = options;
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || !subscribe || !entityName) return undefined;
    const unsubscribe = studio.entities[entityName].subscribe(() => {
      queryClient.invalidateQueries({ queryKey: ["studio-entity", entityName] });
    });
    return () => unsubscribe?.();
  }, [enabled, subscribe, entityName, queryClient]);

  return useQuery({
    queryKey: studioEntityQueryKey(entityName, params),
    queryFn: () => studio.entities[entityName].list(params),
    enabled: Boolean(enabled && entityName),
    select,
    staleTime,
  });
}
