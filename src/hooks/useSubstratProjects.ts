import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, type ImportSubstratProjectInput } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";

/**
 * The apps the signed-in account has on Substrat, and which of them Dyad
 * already has. Each read asks the platform, so it refreshes on demand.
 */
export function useSubstratProjects(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.substrat.projects,
    queryFn: () => ipc.substrat.listProjects(),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
}

export function useSubstratProjectsSignIn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => ipc.substrat.signInForProjects(),
    onSuccess: (list) =>
      queryClient.setQueryData(queryKeys.substrat.projects, list),
  });
}

export function useImportSubstratProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ImportSubstratProjectInput) =>
      ipc.substrat.importProject(input),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.substrat.projects }),
  });
}
