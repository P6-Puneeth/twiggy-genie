import { useEffect, useRef, useState } from 'react';

/** Voice in and out with the browser's own speech engine. `supported` is false where there is none (Firefox). */
export function useVoice(onText: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState('');
  const [speaks, setSpeaks] = useState(false);
  const [lang, setLang] = useState('en-IN');
  const recognition = useRef<any>(null);
  useEffect(() => {
    setSupported('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
    return () => { recognition.current?.abort(); window.speechSynthesis?.cancel(); };
  }, []);

  function toggleListening() {
    if (listening) { recognition.current?.stop(); return; }
    const Engine = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    const r = new Engine();
    recognition.current = r;
    r.lang = lang;
    r.onresult = (e: any) => { setSpeaks(true); onText(e.results[0][0].transcript); }; // asked by voice, so answer by voice
    r.onerror = (e: any) => setProblem(e.error === 'not-allowed' ? 'Allow the microphone in your browser to talk to Genie.' : e.error === 'no-speech' ? "I didn't hear anything. Try again." : 'Voice is not working right now. You can type instead.');
    r.onend = () => setListening(false);
    setProblem('');
    window.speechSynthesis?.cancel();
    r.start();
    setListening(true);
  }
  function say(text: string) {
    if (!speaks || !window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(text.replace(/₹\s?(\d+)/g, '$1 rupees'));
    u.lang = lang;
    window.speechSynthesis.speak(u);
  }
  function toggleSpeaks() { if (speaks) window.speechSynthesis?.cancel(); setSpeaks(!speaks); }
  return { supported, listening, problem, speaks, lang, setLang, toggleListening, toggleSpeaks, say };
}
