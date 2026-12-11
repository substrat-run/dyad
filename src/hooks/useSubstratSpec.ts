import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, type ApproveSubstratDesignInput } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";

/**
 * The Spec tab's view of a Substrat app. Reading it regenerates the app's
 * artifacts and runs `substrat plan`, so it takes seconds, and minutes the
 * first time (the CLI's dependencies get installed).
 */
export function useSubstratSpec(appId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.substrat.spec({ appId: appId ?? -1 }),
    queryFn: () => ipc.substrat.getSpec({ appId: appId! }),
    enabled: enabled && appId !== null,
    // Local CLI work: it must not pause while the network is down.
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useApproveSubstratDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ApproveSubstratDesignInput) =>
      ipc.substrat.approveDesign(input),
    onSettled: (_result, _error, input) => {
      // Approved or refused, the delta the user saw is out of date.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.substrat.spec({ appId: input.appId }),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.apps.detail({ appId: input.appId }),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions.list({ appId: input.appId }),
      });
    },
  });
}
