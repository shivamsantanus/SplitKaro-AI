import { useCallback, useRef } from 'react';

import { newIdempotencyKey } from '@/api/client';

// One Idempotency-Key per logical submission (API_CONTRACT §1.10): every retry of the same save reuses it, so a
// lost response can't create a second row. The server releases the key when it refuses a request, so a corrected
// resend may keep it too. Only a success starts a new one: a 422 KEY_REUSED means an earlier attempt with this key
// already went through, so keeping the key makes every further tap on that form harmless too.
export function useSubmitKey() {
  const key = useRef<string | null>(null);
  const current = useCallback(() => (key.current ??= newIdempotencyKey()), []);
  const reset = useCallback(() => {
    key.current = null;
  }, []);
  return { current, reset };
}
