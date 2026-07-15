import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as api from '@/api/api-tokens'

export function useApiTokens() {
  return useQuery({ queryKey: ['api-tokens'], queryFn: api.listTokens })
}

export function useCreateApiToken() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.createToken,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-tokens'] }),
  })
}

export function useRevokeApiToken() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.revokeToken,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-tokens'] }),
  })
}
