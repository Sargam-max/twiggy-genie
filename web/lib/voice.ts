/** Browser speech APIs: recognition works in Chrome, Edge and Safari; speech output almost everywhere. */
export const canListen = () =>
  typeof window !== 'undefined' && !!((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition);

export function listen(lang: string, onText: (text: string, final: boolean) => void, onEnd: () => void) {
  const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  const rec = new Recognition();
  rec.lang = lang;
  rec.interimResults = true;
  rec.onresult = (e: any) => {
    const results = Array.from(e.results) as any[];
    onText(results.map((r) => r[0].transcript).join(' '), results.every((r) => r.isFinal));
  };
  rec.onend = onEnd;
  rec.onerror = onEnd;
  rec.start();
  return () => rec.stop();
}

export function speak(text: string, lang: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, '').replace(/₹\s?(\d+)/g, '$1 rupees'));
  u.lang = lang;
  speechSynthesis.speak(u);
}
