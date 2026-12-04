import { api, toBase64 } from "./api";
import { useStore } from "./store";

let recording = false;
export const isRecording = () => recording;

export async function startRecording() {
  await api.recStart();
  recording = true;
}

export async function cancelRecording() {
  recording = false;
  await api.recCancel();
}

/** Stops the mic and returns the transcript. */
export async function stopAndTranscribe(): Promise<string> {
  recording = false;
  const wav = await api.recStop();
  const st = useStore.getState();
  if (!st.settings.asrModel) throw new Error(st.settings.lang === "de" ? "Kein Spracherkennungs-Modell (Modelle → Add-ons)" : "No speech model set (Models → Add-ons)");
  const port = await st.ensureAux("asr");
  const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [
        {
          role: "user",
          content: [{ type: "input_audio", input_audio: { data: toBase64(wav), format: "wav" } }],
        },
      ],
      temperature: 0,
      max_tokens: 1024,
    }),
  });
  if (!r.ok) throw new Error(`ASR HTTP ${r.status}`);
  const j = await r.json();
  let text: string = j.choices?.[0]?.message?.content ?? "";
  // Qwen3-ASR answers like "language English<asr_text>hello world"
  if (text.includes("<asr_text>")) text = text.split("<asr_text>").pop() ?? text;
  return text.replace(/<\/?asr_text>/g, "").replace(/^language \w+\s*/i, "").trim();
}

function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " (code) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>|]+/g, "")
    .replace(/\[\d+\]/g, "")
    .replace(/\$\$?[^$]*\$\$?/g, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s+/g, " ")
    .trim();
}

const looksGerman = (t: string) => /\b(und|der|die|das|ist|nicht|ich|ein|eine|mit|für|auch)\b/i.test(t) && /[äöüß]|\b(und|nicht)\b/i.test(t);

let speakToken = 0;

export async function speak(markdown: string) {
  const st = useStore.getState();
  const text = plainText(markdown).slice(0, 4000);
  if (!text) return;
  const my = ++speakToken;
  const lang = st.settings.ttsLang === "auto" ? (looksGerman(text) ? "de" : "en") : st.settings.ttsLang;
  if (st.settings.ttsEngine === "neural" && st.settings.ttsModel) {
    const port = await st.ensureAux("tts");
    // Speak sentence groups so audio starts sooner
    const parts = text.match(/[^.!?]+[.!?]+|\S[^.!?]*$/g) ?? [text];
    const groups: string[] = [];
    let cur = "";
    for (const p of parts) {
      if ((cur + p).length > 280 && cur) {
        groups.push(cur);
        cur = p;
      } else cur += p;
    }
    if (cur.trim()) groups.push(cur);
    let speakerRef: string | undefined;
    if (st.settings.ttsSpeakerRef) {
      try {
        speakerRef = toBase64(await api.readBinary(st.settings.ttsSpeakerRef));
      } catch {
        /* none */
      }
    }
    let next: Promise<ArrayBuffer> | null = null;
    const synth = (g: string) =>
      fetch(`http://127.0.0.1:${port}/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: g.trim(), lang, speaker_ref_b64: speakerRef, n_predict: 2048 }),
      }).then((r) => {
        if (!r.ok) throw new Error(`TTS HTTP ${r.status}`);
        return r.arrayBuffer();
      });
    for (let i = 0; i < groups.length; i++) {
      if (my !== speakToken) return;
      const wav = await (next ?? synth(groups[i]));
      next = i + 1 < groups.length ? synth(groups[i + 1]) : null;
      if (my !== speakToken) return;
      await api.playAudio(new Uint8Array(wav));
      while (await api.audioPlaying()) {
        if (my !== speakToken) return;
        await new Promise((r) => setTimeout(r, 120));
      }
    }
  } else {
    const wav = await api.espeakWav(text, lang, 170);
    if (my !== speakToken) return;
    await api.playAudio(new Uint8Array(wav));
  }
}

export async function stopSpeaking() {
  speakToken++;
  await api.stopAudio();
}
