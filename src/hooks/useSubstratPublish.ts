import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, type SubstratPublishState } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";
import { useVersions } from "./useVersions";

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

/**
 * What the app has that `versionId` (else the version Dyad last published)
 * doesn't. Read from the app's git history, again whenever it gets a commit.
 */
export function useSubstratPublishChanges(
  appId: number,
  versionId: string | null,
  enabled: boolean,
) {
  const { versions } = useVersions(enabled ? appId : null);
  const head = versions?.[0]?.oid ?? null;
  return useQuery({
    queryKey: queryKeys.substrat.publishChanges({ appId, versionId, head }),
    queryFn: () =>
      ipc.substrat.getPublishChanges({
        appId,
        ...(versionId ? { versionId } : {}),
      }),
    enabled,
    retry: false,
    // Uncommitted edits don't move the head: read again on focus.
    refetchOnWindowFocus: true,
    staleTime: 0,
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
      // The workspace pin and the worker entry are committed, and the
      // pushed version's commit recorded.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions.list({ appId }),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.substrat.publishChangesAll({ appId }),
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
