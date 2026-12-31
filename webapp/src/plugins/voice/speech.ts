/**
 * Tells speech from silence in a stream of samples, without asking anybody: the noise of the room is learned as it goes, and
 * what stands clearly above it for long enough is speech. A pause ends the sentence. Everything here is plain arithmetic, so
 * it can be tried without a microphone.
 */
export const RATE = 16_000;
/** Samples of one step: 32 ms. */
export const STEP = 512;
const STEP_MS = STEP / RATE * 1000;
/** Decibels above the room, and the least that counts at all. */
const ABOVE = 9, STAY = 5, FLOOR = -52;
/** Loud for this long is a beginning; quiet for this long is the end; shorter than this in all was a cough. */
const BEGIN_MS = 96, PAUSE_MS = 720, LEAST_MS = 280, BEFORE_MS = 320, MOST_MS = 55_000;
/** The room is taken in before anything counts as speech. A voice dips between syllables; what does not for this long is a fan. */
const ROOM_MS = 256, STEADY_MS = 1600, LOUDEST_ROOM = -35;

export type SpeechEvent = { kind: "start" } | { kind: "end"; samples: Int16Array } | { kind: "nothing" };
export const loudness = (samples: Float32Array): number => { let sum = 0; for (const value of samples) sum += value * value; return 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-10); };

export class Listener {
  /** How loud the room is when nobody speaks. */
  private room = -60;
  private speaking = false;
  private loudMs = 0;
  private quietMs = 0;
  private voicedMs = 0;
  private kept: Float32Array[] = [];
  /** How loud the last steps were, and how many there have been. */
  private lately: number[] = [];
  private steps = 0;
  /** The last step's loudness, 0 to 1, for the picture. */
  level = 0;
  /** A pause ends nothing: the person says when they have finished, by letting a key go. */
  patient = false;

  /** One step of samples; at most one thing happens in it. */
  feed(step: Float32Array): SpeechEvent | null {
    const loud = loudness(step);
    this.steps += 1;
    this.lately.push(loud); if (this.lately.length > STEADY_MS / STEP_MS) this.lately.shift();
    if (this.steps * STEP_MS <= ROOM_MS) this.room = Math.max(-75, Math.min(LOUDEST_ROOM, ...this.lately));
    else if (this.speaking && this.lately.length >= Math.floor(STEADY_MS / STEP_MS)) this.room = Math.max(this.room, Math.min(-25, ...this.lately));
    const over = loud - this.room;
    this.level = Math.max(0, Math.min(1, (loud + 60) / 50));
    this.kept.push(step.slice());
    if (!this.speaking) {
      // The room is learned quickly when it gets quieter and slowly when it gets louder, so a sentence is not taken for it.
      this.room += (loud - this.room) * (loud < this.room ? 0.3 : 0.02);
      this.room = Math.max(-75, Math.min(-25, this.room));
      this.loudMs = over > ABOVE && loud > FLOOR ? this.loudMs + STEP_MS : 0;
      const most = Math.ceil((BEFORE_MS + BEGIN_MS) / STEP_MS);
      if (this.kept.length > most) this.kept.splice(0, this.kept.length - most);
      if (this.loudMs < BEGIN_MS || this.steps * STEP_MS <= ROOM_MS) return null;
      this.speaking = true; this.quietMs = 0; this.voicedMs = this.loudMs;
      return { kind: "start" };
    }
    if (over > STAY && loud > FLOOR) { this.quietMs = 0; this.voicedMs += STEP_MS; } else this.quietMs += STEP_MS;
    if ((this.patient || this.quietMs < PAUSE_MS) && this.kept.length * STEP_MS < MOST_MS) return null;
    return this.finish();
  }
  /** How long nobody has spoken, while a sentence is going on. */
  get pausedMs(): number { return this.speaking ? this.quietMs : 0; }
  /** Grows with every bit of voice: the same number means that nothing was said since. */
  get voice(): number { return this.voicedMs; }
  /** What was said so far, while it is still going on. */
  soFar(): Int16Array | null { return this.speaking && this.voicedMs >= LEAST_MS ? pcm(this.kept) : null; }
  /** Ends the sentence now, also without a pause. */
  finish(): SpeechEvent | null {
    if (!this.speaking) return null;
    const samples = this.voicedMs >= LEAST_MS ? pcm(this.kept) : null;
    this.speaking = false; this.loudMs = 0; this.quietMs = 0; this.voicedMs = 0; this.kept = [];
    return samples ? { kind: "end", samples } : { kind: "nothing" };
  }
}

export function pcm(steps: readonly Float32Array[]): Int16Array {
  const out = new Int16Array(steps.reduce((sum, step) => sum + step.length, 0));
  let at = 0;
  for (const step of steps) for (const value of step) { out[at] = Math.max(-32768, Math.min(32767, Math.round(value * 32767))); at += 1; }
  return out;
}
/** From the microphone's own rate to 16,000 a second, by averaging what falls on each sample. */
export function resample(samples: Float32Array, from: number): Float32Array {
  if (from === RATE) return samples;
  const ratio = from / RATE, out = new Float32Array(Math.floor(samples.length / ratio));
  for (let at = 0; at < out.length; at += 1) {
    const begin = Math.floor(at * ratio), end = Math.max(begin + 1, Math.min(samples.length, Math.floor((at + 1) * ratio)));
    let sum = 0;
    for (let i = begin; i < end; i += 1) sum += samples[i]!;
    out[at] = sum / (end - begin);
  }
  return out;
}
/** A WAV file, as base64. */
export function wav(samples: Int16Array): string {
  const bytes = new Uint8Array(44 + samples.length * 2), view = new DataView(bytes.buffer), mark = (at: number, text: string): void => { for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i); };
  mark(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); mark(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); mark(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let at = 0; at < samples.length; at += 1) view.setInt16(44 + at * 2, samples[at]!, true);
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}
