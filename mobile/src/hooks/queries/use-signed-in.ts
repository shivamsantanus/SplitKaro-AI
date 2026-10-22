import { useAuth } from '@/auth/auth-context';

// Screens stay mounted for a frame after sign-out; queries must not refetch into a dead session.
export function useSignedIn() {
  return useAuth().status === 'signedIn';
}
