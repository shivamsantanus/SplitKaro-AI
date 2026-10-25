import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
  type ExpoSpeechRecognitionErrorCode,
} from 'expo-speech-recognition';
import { useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';

import { useLanguage } from '@/i18n/language-context';
import type { Language, TranslationKey } from '@/i18n/translations';

// The phone's recogniser in the app's language; Indian English when it doesn't know that one.
const LOCALES: Record<Language, string> = { en: 'en-IN', hi: 'hi-IN', or: 'or-IN' };
const FALLBACK_LOCALE = 'en-IN';

const ERROR_KEYS: Partial<Record<ExpoSpeechRecognitionErrorCode, TranslationKey>> = {
  'no-speech': 'voiceModal.errors.noSpeech',
  'speech-timeout': 'voiceModal.errors.noSpeech',
  network: 'voiceModal.errors.networkError',
  'not-allowed': 'voiceModal.errors.micPermission',
  'service-not-allowed': 'mobile.voice.unavailable',
  'language-not-supported': 'mobile.voice.unavailable',
};

export type VoiceProblem = { message: string; openSettings: boolean };

type Options = {
  // The field's limit: longer speech is cut to it and isn't sent on.
  maxLength: number;
  // Every partial and final transcript, already cut to maxLength; the first one replaces the field.
  onText: (text: string) => void;
  // Once, when the user stops or goes quiet, with the whole transcript.
  onDone: (text: string) => void;
};

// One recogniser serves the whole app, so each hook only reacts to the sessions it started itself.
export function useVoiceInput({ maxLength, onText, onDone }: Options) {
  const { t, language } = useLanguage();
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<VoiceProblem | null>(null);
  const session = useRef<{ transcript: string; failed: boolean; locale: string; retry: boolean } | null>(null);

  const begin = (locale: string) => {
    session.current = { transcript: '', failed: false, locale, retry: false };
    setListening(true);
    // Not continuous: Android 12 and older can't, and one sentence is all a form needs.
    ExpoSpeechRecognitionModule.start({ lang: locale, interimResults: true, continuous: false, maxAlternatives: 1 });
  };

  useSpeechRecognitionEvent('result', (event) => {
    const current = session.current;
    if (!current) return;
    current.transcript = event.results[0]?.transcript ?? current.transcript;
    onText(Array.from(current.transcript).slice(0, maxLength).join(''));
  });

  useSpeechRecognitionEvent('nomatch', () => {
    const current = session.current;
    if (!current || current.failed || current.transcript.trim()) return;
    current.failed = true;
    setProblem({ message: t('voiceModal.errors.noSpeech'), openSettings: false });
  });

  useSpeechRecognitionEvent('error', (event) => {
    const current = session.current;
    if (!current) return;
    current.failed = true;
    // Aborted (left the screen or the app): an English retry still pending must not start in the background.
    if (event.error === 'aborted') {
      current.retry = false;
      return;
    }
    // Hindi and Odia models aren't on every phone: try once more in English rather than give up.
    if (event.error === 'language-not-supported' && current.locale !== FALLBACK_LOCALE) {
      current.retry = true;
      return;
    }
    setProblem({ message: t(ERROR_KEYS[event.error] ?? 'mobile.voice.failed'), openSettings: false });
  });

  // Always the last event of a session, after errors too.
  useSpeechRecognitionEvent('end', () => {
    const current = session.current;
    if (!current) return;
    if (current.retry) {
      begin(FALLBACK_LOCALE);
      return;
    }
    session.current = null;
    setListening(false);
    const text = current.transcript.trim();
    if (current.failed || !text) return;
    if (Array.from(text).length > maxLength) {
      setProblem({ message: t('aiParse.tooLong', { max: maxLength }), openSettings: false });
      return;
    }
    onDone(text);
  });

  useEffect(() => {
    // Leaving the screen or the app ends the session without sending anything on.
    const appState = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && session.current) ExpoSpeechRecognitionModule.abort();
    });
    return () => {
      appState.remove();
      if (session.current) {
        session.current = null;
        ExpoSpeechRecognitionModule.abort();
      }
    };
  }, []);

  const start = async () => {
    if (session.current) return;
    setProblem(null);
    if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
      setProblem({ message: t('mobile.voice.unavailable'), openSettings: false });
      return;
    }
    const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!permission.granted) {
      setProblem(
        permission.canAskAgain
          ? { message: t('voiceModal.errors.micPermission'), openSettings: false }
          : { message: t('mobile.voice.blocked'), openSettings: true },
      );
      return;
    }
    // A second tap while the permission dialog was up.
    if (session.current) return;
    // The field keeps what it had (typed or shared text) until speech actually replaces it.
    begin(LOCALES[language]);
  };

  // Stopping still delivers what was heard so far.
  const stop = () => {
    if (session.current) ExpoSpeechRecognitionModule.stop();
  };

  return {
    listening,
    problem,
    toggle: () => (listening ? stop() : void start()),
    openSettings: () => void Linking.openSettings(),
  };
}
