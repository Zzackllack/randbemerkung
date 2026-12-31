import { queryOptions } from '@tanstack/react-query'
import {
  getAuditPage,
  getModels,
  getOverview,
  getRepositoryModels,
  getRun,
  getSettings,
  getSetupStatus,
  listInstallations,
  listRuns,
} from '@/server/functions'

export const setupQueryOptions = () =>
  queryOptions({
    queryKey: ['setup'],
    queryFn: () => getSetupStatus(),
    staleTime: 5_000,
    retry: false,
  })

export const overviewQueryOptions = () =>
  queryOptions({
    queryKey: ['overview'],
    queryFn: () => getOverview(),
    staleTime: 5_000,
  })

export const auditQueryOptions = (before?: number) =>
  queryOptions({
    queryKey: ['audit', before ?? null],
    staleTime: 0,
    refetchOnMount: false,
    queryFn: () =>
      getAuditPage({ data: before === undefined ? {} : { before } }),
  })

export const runsQueryOptions = () =>
  queryOptions({
    queryKey: ['runs'],
    queryFn: () => listRuns(),
    staleTime: 5_000,
    refetchInterval: (query) =>
      query.state.data?.some(
        (run) => run.status === 'queued' || run.status === 'running',
      )
        ? 1500
        : false,
  })

export const runQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['runs', id],
    queryFn: () => getRun({ data: { id } }),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' || status === 'running' ? 1200 : false
    },
  })

export const installationsQueryOptions = () =>
  queryOptions({
    queryKey: ['installations'],
    queryFn: () => listInstallations(),
  })

export const settingsQueryOptions = () =>
  queryOptions({
    queryKey: ['settings'],
    queryFn: () => getSettings(),
  })

export const modelsQueryOptions = () =>
  queryOptions({
    queryKey: ['models'],
    queryFn: () => getModels(),
  })

export const repositoryModelsQueryOptions = () =>
  queryOptions({
    queryKey: ['repository-models'],
    queryFn: () => getRepositoryModels(),
  })
