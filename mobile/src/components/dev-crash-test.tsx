import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { sendTestError } from '@/monitoring/crash-reporting';

// Dev diagnostics (Me tab): checks the Sentry setup end to end. A dev build reports only with
// EXPO_PUBLIC_SENTRY_DEV=1 and a DSN in .env.local (README section 15).
export function DevCrashTest() {
  const { t } = useLanguage();
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    const id = await sendTestError();
    setOutput(id ? t('mobile.dev.sentrySent', { id }) : t('mobile.dev.sentryOff'));
    setBusy(false);
  };

  return (
    <>
      <Button testID="dev-sentry-test" title={t('mobile.dev.sendTestError')} variant="secondary" onPress={send} loading={busy} />
      {output ? <Text testID="dev-sentry-output">{output}</Text> : null}
    </>
  );
}
