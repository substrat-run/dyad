import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, type SubstratPublishState } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";

/**
 * Who the Substrat CLI is signed in as, and where the app stands on
 * Substrat. Each read asks the platform, so it only refreshes on demand.
 */
export function useSubstratPublishState(appId: number, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.substrat.publish({ appId }),
    queryFn: () => ipc.substrat.getPublishState({ appId }),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
}

function useStoreState(appId: number) {
  const queryClient = useQueryClient();
  return (state: SubstratPublishState) =>
    queryClient.setQueryData(queryKeys.substrat.publish({ appId }), state);
}

export function useSubstratSignIn(appId: number) {
  const store = useStoreState(appId);
  return useMutation({
    mutationFn: () => ipc.substrat.signIn({ appId }),
    onSuccess: store,
  });
}

export function useSubstratPublish(appId: number) {
  const store = useStoreState(appId);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { workspace: string; slug?: string }) =>
      ipc.substrat.publish({ appId, ...input }),
    onSuccess: (result) => store(result.state),
    onSettled: () => {
      // The workspace pin and the worker entry are committed.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions.list({ appId }),
      });
    },
  });
}

export function useSubstratAcknowledge(appId: number) {
  const store = useStoreState(appId);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { versionId: string; review: string }) =>
      ipc.substrat.acknowledge({ appId, ...input }),
    onSuccess: (result) => store(result.state),
    onError: () => {
      // Most likely what is waiting changed: show the new diff.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.substrat.publish({ appId }),
      });
    },
  });
}

export type SubstratDomainRequest =
  | { kind: "add"; domain: string }
  | { kind: "check"; hostname: string }
  | { kind: "remove"; hostname: string };

/** Add, re-check or remove one of the installed app's own domains. */
export function useSubstratDomain(appId: number) {
  const store = useStoreState(appId);
  return useMutation({
    mutationFn: (request: SubstratDomainRequest) =>
      request.kind === "add"
        ? ipc.substrat.addDomain({ appId, domain: request.domain })
        : request.kind === "check"
          ? ipc.substrat.checkDomain({ appId, hostname: request.hostname })
          : ipc.substrat.removeDomain({ appId, hostname: request.hostname }),
    onSuccess: (result) => store(result.state),
  });
}
