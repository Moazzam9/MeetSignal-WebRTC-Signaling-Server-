import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultItem {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionResultList {
  length: number;
  [index: number]: SpeechRecognitionResultItem;
}

interface SpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface LiveCaptionsState {
  supported: boolean;
  listening: boolean;
  transcript: string;
  error: string | null;
  start: () => void;
  stop: () => void;
}

const MAX_FINAL_SEGMENTS = 3;
const TRANSCRIPT_CLEAR_MS = 8000;

export function useLiveCaptions(): LiveCaptionsState {
  const [supported] = useState(() => getSpeechRecognitionConstructor() !== null);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const finalsRef = useRef<string[]>([]);
  const interimRef = useRef('');
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const scheduleClear = useCallback(() => {
    clearTimer();
    clearTimerRef.current = setTimeout(() => {
      interimRef.current = '';
      setTranscript('');
      clearTimerRef.current = null;
    }, TRANSCRIPT_CLEAR_MS);
  }, [clearTimer]);

  const composeTranscript = useCallback(() => {
    const parts = [...finalsRef.current.slice(-MAX_FINAL_SEGMENTS), interimRef.current].filter(
      (part) => part.length > 0,
    );
    setTranscript(parts.join(' ').trim());
  }, []);

  const teardown = useCallback(() => {
    restartRef.current = false;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // Recognition may already be stopped
      }
    }
    finalsRef.current = [];
    interimRef.current = '';
    setTranscript('');
    setListening(false);
    clearTimer();
  }, [clearTimer]);

  const start = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor || recognitionRef.current) {
      return;
    }
    setError(null);
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || 'en-US';

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result?.[0]?.transcript ?? '';
        if (result?.isFinal) {
          finalsRef.current.push(text.trim());
        } else {
          interim += text;
        }
      }
      interimRef.current = interim.trim();
      composeTranscript();
      scheduleClear();
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone permission was denied for live captions.');
        teardown();
        return;
      }
      if (event.error === 'no-speech' || event.error === 'aborted') {
        return;
      }
      setError('Live captions encountered an error.');
    };

    recognition.onend = () => {
      // Browsers stop recognition during silence; restart while still enabled.
      if (restartRef.current) {
        try {
          recognition.start();
        } catch {
          teardown();
        }
      }
    };

    recognitionRef.current = recognition;
    restartRef.current = true;
    try {
      recognition.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      restartRef.current = false;
      setError('Live captions could not be started.');
    }
  }, [composeTranscript, scheduleClear, teardown]);

  const stop = useCallback(() => {
    teardown();
    setError(null);
  }, [teardown]);

  useEffect(() => {
    return () => {
      teardown();
    };
  }, [teardown]);

  return { supported, listening, transcript, error, start, stop };
}
