import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryKeys';
import type { Fabric } from '@/types';

export function useFabrics() {
  return useQuery({
    queryKey: qk.fabrics,
    queryFn: async () => (await api.get('/fabrics')).data.data as Fabric[],
  });
}

export function useCreateFabric() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { name: string }) => (await api.post('/fabrics', body)).data.data as Fabric,
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.fabrics }),
  });
}

export function useUpdateFabric(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { name: string }) => (await api.patch(`/fabrics/${id}`, body)).data.data as Fabric,
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.fabrics }),
  });
}

export function useDeleteFabric() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await api.delete(`/fabrics/${id}`)).data.data as Fabric,
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.fabrics }),
  });
}
