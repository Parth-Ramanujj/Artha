import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Loader2, Mic, Play, Square, Trash2, Upload } from 'lucide-react';
import { aiCallingApi, type VoiceAgent } from '../../services/api';
import { useToast } from '../Toast';
import { playPhoneSound, toPhoneSound } from './browserCall';
import { errorText } from './callMeta';

/** The server takes no longer voice than this. */
const MAX_SECONDS = 180;

/** Who speaks on the calls: the AI, or a voice the user uploads or records here. Saved at once. */
export function RecordedVoice({ agent, onSaved }: { agent: VoiceAgent; onSaved: (a: VoiceAgent) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null);
  const [stopPlaying, setStopPlaying] = useState<(() => void) | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const recorded = agent.recordingSeconds != null;

  useEffect(() => () => stopPlaying?.(), [stopPlaying]);
  // Leaving the page while recording switches the microphone off and keeps nothing.
  useEffect(
    () => () => {
      if (!recorder || recorder.state === 'inactive') return;
      recorder.onstop = null;
      recorder.stop();
      recorder.stream.getTracks().forEach(track => track.stop());
    },
    [recorder],
  );

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.agent.saveFailed')));
    } finally {
      setBusy(false);
    }
  };

  const save = (sound: Blob, name: string) =>
    run(async () => {
      const voice = await toPhoneSound(sound).catch(() => null);
      if (!voice) toast.error(t('aiCalling.agent.voiceUnreadable'));
      else if (voice.seconds < 1 || voice.seconds > MAX_SECONDS) toast.error(t('aiCalling.agent.voiceLength'));
      else onSaved(await aiCallingApi.setRecording(agent.id, { name: name.slice(0, 120), audio: voice.audio }));
    });

  const record = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
    if (!stream) {
      toast.error(t('aiCalling.agent.allowMicrophone'));
      return;
    }
    const parts: Blob[] = [];
    const next = new MediaRecorder(stream);
    next.ondataavailable = e => parts.push(e.data);
    next.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      setRecorder(null);
      void save(new Blob(parts, { type: next.mimeType }), t('aiCalling.agent.myRecording'));
    };
    next.start();
    setRecorder(next);
  };

  const play = () =>
    run(async () => {
      const { audio } = await aiCallingApi.recording(agent.id);
      const stop = playPhoneSound(audio, () => setStopPlaying(null));
      setStopPlaying(() => stop);
    });

  const remove = () => {
    if (window.confirm(t('aiCalling.agent.confirmRemoveVoice'))) {
      void run(async () => onSaved(await aiCallingApi.deleteRecording(agent.id)));
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginBottom: 8 }}>
        {recorded ? <Mic size={16} /> : <Bot size={16} />}
        {recorded
          ? t('aiCalling.agent.recordedSpeaks', { name: agent.recordingName, seconds: agent.recordingSeconds })
          : t('aiCalling.agent.aiSpeaks')}
        {busy && <Loader2 size={15} className="animate-spin" />}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {recorder ? (
          <button className="btn-primary" onClick={() => recorder.stop()}>
            <Square size={15} /> {t('aiCalling.agent.stopRecording')}
          </button>
        ) : (
          <>
            {recorded && (
              <button className="btn-secondary" disabled={busy} onClick={() => (stopPlaying ?? (() => void play()))()}>
                {stopPlaying ? <Square size={15} /> : <Play size={15} />}{' '}
                {t(stopPlaying ? 'aiCalling.agent.stopVoice' : 'aiCalling.agent.playVoice')}
              </button>
            )}
            <button className="btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
              <Upload size={15} /> {t('aiCalling.agent.uploadVoice')}
            </button>
            <button className="btn-secondary" disabled={busy} onClick={() => void record()}>
              <Mic size={15} /> {t('aiCalling.agent.recordVoice')}
            </button>
            {recorded && (
              <button className="btn-secondary" disabled={busy} onClick={remove}>
                <Trash2 size={15} /> {t('aiCalling.agent.removeVoice')}
              </button>
            )}
          </>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="audio/*"
        aria-label={t('aiCalling.agent.uploadVoice')}
        style={{ display: 'none' }}
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void save(file, file.name);
        }}
      />
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
        {t('aiCalling.agent.recordedHint')}
      </div>
    </div>
  );
}
