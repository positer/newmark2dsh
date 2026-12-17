/**
 * Bridge to DSH's native `speechToText` Cordis service (`@deepseek-ai/dsh-experimental-speech-to-text`).
 *
 * Strictly optional: `speechToText` is never added to `inject`, and always read defensively via
 * `ctx.get?.('speechToText')` so hosts without the experimental speech service degrade cleanly.
 */

export const STT_MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const STT_MAX_DURATION_SECONDS = 120;

const RECORDABLE_PHASES = new Set(['ready', 'standby', 'waking']);
const REFUSING_PHASES = new Set(['unavailable', 'failed']);

/**
 * Validate a canonical 16 kHz mono PCM16 WAV buffer (matching DSH `wave.ts`).
 * Returns recording duration in seconds.
 */
export function validateCanonicalWave(audio, maxDurationSeconds = STT_MAX_DURATION_SECONDS) {
  const data = Buffer.isBuffer(audio)
    ? audio
    : audio instanceof Uint8Array
      ? Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)
      : null;
  if (!data || data.length < 46) {
    throw Object.assign(new Error('Audio must be a canonical 16 kHz mono PCM16 WAV recording'), { code: 'invalid_audio' });
  }
  if (
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WAVE' ||
    data.toString('ascii', 12, 16) !== 'fmt ' ||
    data.readUInt32LE(16) !== 16 ||
    data.readUInt16LE(20) !== 1 ||
    data.readUInt16LE(22) !== 1 ||
    data.readUInt32LE(24) !== 16000 ||
    data.readUInt32LE(28) !== 32000 ||
    data.readUInt16LE(32) !== 2 ||
    data.readUInt16LE(34) !== 16 ||
    data.toString('ascii', 36, 40) !== 'data' ||
    data.readUInt32LE(4) !== data.length - 8 ||
    data.readUInt32LE(40) !== data.length - 44 ||
    (data.length - 44) % 2 !== 0
  ) {
    throw Object.assign(new Error('Audio must be a canonical 16 kHz mono PCM16 WAV recording'), { code: 'invalid_audio' });
  }
  const seconds = (data.length - 44) / 32000;
  if (seconds > maxDurationSeconds) {
    throw Object.assign(new Error(`Audio exceeds ${maxDurationSeconds} seconds`), { code: 'audio_too_long' });
  }
  return seconds;
}

function getSpeechService(ctx) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get('speechToText') : ctx?.speechToText;
  } catch {
    return undefined;
  }
}

export function createSttBridge({ ctx, logger, maxAudioBytes = STT_MAX_AUDIO_BYTES, maxDurationSeconds = STT_MAX_DURATION_SECONDS } = {}) {
  function status() {
    const service = getSpeechService(ctx);
    if (!service || typeof service.snapshot !== 'function') {
      return {
        ok: true,
        available: false,
        ready: false,
        reason: 'speech_service_unavailable',
        providers: [],
        selection: null,
        maxAudioBytes,
        maxDurationSeconds,
      };
    }
    try {
      const snap = service.snapshot();
      const providers = Array.isArray(snap?.providers) ? snap.providers : [];
      const selection = snap?.selection ?? null;
      const active = providers.find((p) => p?.id === selection?.providerId) || providers[0] || null;
      const phase = active?.preparation?.phase ?? 'ready';
      const ready = Boolean(active) && (RECORDABLE_PHASES.has(phase) || !REFUSING_PHASES.has(phase));
      return {
        ok: true,
        available: providers.length > 0,
        ready: providers.length > 0 && RECORDABLE_PHASES.has(phase),
        canPrepare: Boolean(active) && !REFUSING_PHASES.has(phase),
        phase,
        providers,
        selection,
        maxAudioBytes,
        maxDurationSeconds,
        ...(ready ? {} : { reason: active?.preparation?.reason || active?.preparation?.message || phase }),
      };
    } catch (error) {
      return {
        ok: false,
        available: false,
        ready: false,
        reason: String(error?.message || error),
        providers: [],
        selection: null,
        maxAudioBytes,
        maxDurationSeconds,
      };
    }
  }

  function prepare({ providerId, options } = {}) {
    const service = getSpeechService(ctx);
    if (!service || typeof service.prepare !== 'function') {
      return { ok: false, code: 'speech_service_unavailable', error: 'DSH speechToText service is unavailable' };
    }
    const snap = service.snapshot?.();
    const targetId = providerId || snap?.selection?.providerId || snap?.providers?.[0]?.id;
    if (!targetId) {
      return { ok: false, code: 'no_speech_provider', error: 'No speech-to-text provider is registered in DSH' };
    }
    try {
      service.prepare(targetId, options);
      return { ok: true, providerId: targetId, ...status() };
    } catch (error) {
      return { ok: false, code: error?.code || 'prepare_failed', error: String(error?.message || error) };
    }
  }

  async function transcribe({ audio, audioBase64, providerId, language } = {}, signal) {
    signal?.throwIfAborted?.();
    const service = getSpeechService(ctx);
    if (!service || typeof service.resolve !== 'function' || typeof service.transcribe !== 'function') {
      return { ok: false, code: 'speech_service_unavailable', error: 'DSH native speechToText service is unavailable' };
    }

    let wavBuffer;
    if (audio !== undefined) {
      wavBuffer = Buffer.isBuffer(audio) ? audio : Buffer.from(audio);
    } else if (typeof audioBase64 === 'string' && audioBase64.length > 0) {
      if (audioBase64.length > Math.ceil(maxAudioBytes / 3) * 4) {
        return { ok: false, code: 'invalid_audio', error: 'Audio exceeds maximum byte limit' };
      }
      wavBuffer = Buffer.from(audioBase64, 'base64');
      if (wavBuffer.toString('base64') !== audioBase64) {
        return { ok: false, code: 'invalid_audio', error: 'Audio must use canonical base64 encoding' };
      }
    } else {
      return { ok: false, code: 'invalid_audio', error: 'Audio recording is empty' };
    }

    if (wavBuffer.length > maxAudioBytes) {
      return { ok: false, code: 'invalid_audio', error: 'Audio exceeds maximum byte limit' };
    }

    try {
      const durationSeconds = validateCanonicalWave(wavBuffer, maxDurationSeconds);
      const spec = service.resolve({
        audio: wavBuffer,
        ...(providerId ? { providerId } : {}),
        ...(language ? { language } : {}),
      });
      const transcript = await service.transcribe(spec, signal ?? new AbortController().signal);
      signal?.throwIfAborted?.();
      return {
        ok: true,
        text: String(transcript?.text ?? '').trim(),
        audioSeconds: Number(transcript?.audioSeconds ?? durationSeconds),
        inferenceSeconds: Number(transcript?.inferenceSeconds ?? 0),
        providerId: spec?.provider?.info?.id ?? providerId ?? null,
        language: spec?.language ?? language ?? 'auto',
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      const code = String(error?.code || 'transcription_failed');
      const message = String(error?.message || error);
      logger?.warn?.(`newmate/stt: ${code}: ${message}`);
      return { ok: false, code, error: message };
    }
  }

  return { status, prepare, transcribe };
}
